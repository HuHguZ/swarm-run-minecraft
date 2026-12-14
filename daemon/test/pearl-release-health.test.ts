import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRecovery } from '../src/pvp/recovery'
import { install, testClock } from './tick-plugins-fixture'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as projectiles from '../src/throw'
const registry = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const resistanceId = registry.effectsByName.Resistance.id
const fireResistanceId = registry.effectsByName.FireResistance.id

function fixture(hp = 7, name = 'ender_pearl', bot: any = new EventEmitter()) {
  const item = { name, type: 2, slot: 36, count: 1 }
  bot.health = hp
  bot.registry = registry
  bot.game = { gameMode: 'survival' }
  bot.entity = { ...bot.entity, type: 'player', position: bot.entity?.position?.set(0, 20, 0) || new Vec3(0, 20, 0), onGround: false, metadata: [], effects: {} }
  bot.inventory = { slots: [], items: () => [item] }
  bot.heldItem = item
  bot.look = async () => {}
  bot.world = { raycast: () => null }
  const releases: number[] = []
  bot.activateItem = () => { releases.push(bot.health); item.count-- }
  const pick = () => ({ yaw: 1, pitch: 0, ticks: 10 })
  const ctx: Record<string, any> = { bot, entity: { position: new Vec3(2, 20, 0) }, aim: 'target',
    findItem: (_bot, predicate) => predicate(item) ? item : null, ready: () => true, rest() {},
    holdItem: async () => true, holdWeapon: async () => {}, used() {}, sleep: async () => {},
    tt: { threats: () => [] }, throwMod: { ...projectiles, escapePick: () => pick } }
  const aim = async () => { await Promise.resolve(); bot.emit('physicsTick'); bot.emit('physicsTick') }
  const release = () => bot.emit('ndMovementSent')
  return { bot, ctx, item, releases, pick, aim, release,
    throw: () => projectiles.throwAt(bot, null, { item, pick }), recovery: () => createRecovery(ctx).escapePearl() }
}

test('pearl release rejects damage received after aim, before the movement packet is sent', async () => {
  const f = fixture()
  const work = f.throw()
  await f.aim()
  assert.equal(f.releases.length, 0)
  f.bot.health = 4
  f.release()
  assert.equal((await work).thrown, false)
  assert.equal(f.item.count, 1)
  assert.deepEqual(f.releases, [])
})

test('the actual recovery caller refuses lethal HP learned while equipping its pearl', async () => {
  const f = fixture()
  f.ctx.holdItem = async () => { await Promise.resolve(); f.bot.health = 4; return true }
  const work = f.recovery()
  await Promise.resolve(); await f.aim()
  f.release()
  assert.equal(await work, null)
  assert.equal(f.ctx.aim, 'target')
  assert.equal(f.item.count, 1)
  assert.deepEqual(f.releases, [])
})

test('recovery prices actual pearl damage, including own enchantments and absorption', async () => {
  for (const state of [
    { hp: 6, expected: true }, { hp: 5, expected: false },
    { hp: 4, feather: 4, expected: true }, { hp: 4, absorption: 2, expected: true },
    { hp: 4, absorption: 1, expected: false }, { hp: 4.5, resistance: true, expected: true },
    { hp: 4.5, fireResistance: true, expected: false }
  ]) {
    const f = fixture(state.hp)
    f.bot.entity.metadata[17] = state.absorption || 0
    if (state.feather) f.bot.inventory.slots[8] = { name: 'diamond_boots', enchants: [{ name: 'feather_falling', lvl: state.feather }] }
    if (state.resistance) f.bot.entity.effects[resistanceId] = { id: resistanceId, amplifier: 0 }
    if (state.fireResistance) f.bot.entity.effects[fireResistanceId] = { id: fireResistanceId, amplifier: 0 }
    const work = f.recovery()
    await f.aim(); f.release()
    assert.equal(!!(await work)?.thrown, state.expected, JSON.stringify(state))
    assert.equal(f.releases.length, Number(state.expected), JSON.stringify(state))
  }
})

test('release rechecks absorption, worn enchantments and Resistance lost during aim', async () => {
  for (const kind of ['absorption', 'boots', 'resistance']) {
    const f = fixture(kind === 'resistance' ? 4.5 : 4)
    if (kind === 'absorption') f.bot.entity.metadata[17] = 2
    if (kind === 'boots') f.bot.inventory.slots[8] = { name: 'diamond_boots', enchants: [{ name: 'feather_falling', lvl: 4 }] }
    if (kind === 'resistance') f.bot.entity.effects[resistanceId] = { id: resistanceId, amplifier: 0 }
    const work = f.throw()
    await f.aim()
    f.bot.entity.metadata[17] = 0; f.bot.inventory.slots[8] = null; f.bot.entity.effects = {}
    f.release()
    assert.equal((await work).thrown, false, kind)
    assert.deepEqual(f.releases, [], kind)
  }
})

test('native FireResistance id cannot make a lethal pearl affordable', async () => {
  const f = fixture(4.5)
  f.bot.entity.effects[fireResistanceId] = { id: fireResistanceId, amplifier: 0 }
  const work = f.throw()
  await f.aim(); f.release()
  assert.equal((await work).thrown, false)
  assert.deepEqual(f.releases, [])
})

test('damage after a valid pearl release cannot retroactively cancel the projectile', async () => {
  const f = fixture()
  const work = f.throw()
  await f.aim(); f.release()
  assert.deepEqual(f.releases, [7])
  f.bot.health = 4
  assert.equal((await work).thrown, true)
  assert.equal(f.item.count, 0)
})

test('the pearl health guard leaves other throwables and creative use unchanged', async () => {
  for (const [name, gameMode] of [['snowball', 'survival'], ['ender_pearl', 'creative']]) {
    const f = fixture(1, name)
    f.bot.game.gameMode = gameMode
    const work = f.throw()
    await f.aim(); f.release()
    assert.equal((await work).thrown, true)
    assert.deepEqual(f.releases, [1])
  }
})

test('short rescue confirms the native self-teleport packet, while walking and no teleport cannot confirm it', async () => {
  for (const mode of ['teleport', 'walk', 'still']) {
    const f = fixture(20, 'ender_pearl', install(testClock()))
    const listeners = f.bot.listenerCount('forcedMove')
    let elapsed = 0
    f.ctx.gameClock = { now: () => elapsed }; f.ctx.TICK_MS = 50; f.ctx.ctl = { aborted: false }
    // Fix only the trajectory fixture; receipt still passes through the native position handler.
    f.ctx.throwMod.throwAt = async (bot, target, options) => ({ ...await projectiles.throwAt(bot, target, options), land: { x: 1.5, y: 20, z: 0 } })
    f.ctx.sleep = async ms => {
      elapsed += ms
      if (elapsed !== 50) return
      if (mode === 'teleport') f.bot._client.emit('position', {
        teleportId: 2, x: 1.5, y: 20, z: 0, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {}
      })
      if (mode === 'walk') { f.bot.entity.position.set(1.5, 20, 0); f.bot.emit('move') }
    }
    try {
      const work = createRecovery(f.ctx).escapePearl({ jump: false, rescue: true })
      await f.aim(); f.release()
      const out = await work
      assert.equal(out?.thrown, true, mode)
      assert.equal(out?.clear, mode === 'teleport', mode)
      if (mode === 'teleport') assert.equal(elapsed, 50, 'a server-confirmed short TP must not wait out the flight budget')
      assert.equal(f.bot.listenerCount('forcedMove'), listeners, 'each completed attempt releases its teleport observer')
    } finally { f.bot.emit('end') }
  }
})

// W132/8: бросок жемчуга во время explore не логировался — инициатор не восстанавливался.
test('pearl throw telemetry is logged before activateItem with initiator, eyes reserve and landing', async () => {
  const f = fixture(7)
  const logs: string[] = []
  const origLog = console.log
  console.log = (line: string) => { logs.push(String(line)) }
  try {
    const work = projectiles.throwAt(f.bot, null, { item: f.item, pick: f.pick, who: 'explore/test', skill: 'campaign-loop' })
    await f.aim(); f.release()
    assert.equal((await work).thrown, true)
    const line = logs.find(l => l.startsWith('[throw] '))
    assert.ok(line, 'a [throw] telemetry line must be logged before activateItem')
    const t = JSON.parse(line.slice('[throw] '.length))
    assert.equal(t.who, 'explore/test')
    assert.equal(t.skill, 'campaign-loop')
    assert.equal(t.item, 'ender_pearl')
    assert.equal(t.pearls, 1)
    assert.equal(t.eyes, 0)
    assert.equal(t.eyesNeed, 12)
    assert.equal(t.reserve, 12)
    assert.equal(t.reserveBreak, true, 'one pearl below the 12-eye reserve is a flagged draw')
    assert.equal(t.hp, 7)
    assert.equal(t.pearlDamage, 5)
    assert.ok(t.aim && typeof t.aim.yawDeg === 'number' && typeof t.aim.pitchDeg === 'number')
    assert.ok(t.land && typeof t.land.ticks === 'number')
    assert.ok('mobAtLand' in t, 'enemy-at-landing must be part of the telemetry')
  } finally { console.log = origLog }
})

test('non-pearl throws do not emit pearl telemetry', async () => {
  const f = fixture(7, 'snowball')
  const logs: string[] = []
  const origLog = console.log
  console.log = (line: string) => { logs.push(String(line)) }
  try {
    const work = f.throw()
    await f.aim(); f.release()
    assert.equal((await work).thrown, true)
    assert.equal(logs.filter(l => l.startsWith('[throw]')).length, 0)
  } finally { console.log = origLog }
})

test('escapePick refuses a landing cell with a visible enemy and picks another direction (W132/8)', () => {
  const bot: any = {
    entity: { position: new Vec3(0, 10, 0) }, health: 20,
    blockAt: (p: any) => p.y < 10 ? { name: 'stone', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p },
    entities: { 7: { id: 7, name: 'piglin_brute', position: new Vec3(12.5, 10.5, 0.5) } }
  }
  const chosen = projectiles.escapePick(bot, () => 0)({ from: bot.entity.position,
    landing: yaw => ({ tp: new Vec3(yaw === 0 ? 12.5 : 20.5, 10, .5), ticks: 5 }) })
  assert.equal(chosen?.at.x, 20.5, 'the cell with the enemy must be refused, another direction taken')
  const allEnemy = projectiles.escapePick(bot, () => 0)({ from: bot.entity.position,
    landing: () => ({ tp: new Vec3(12.5, 10, .5), ticks: 5 }) })
  assert.equal(allEnemy, null, 'no direction without an enemy — no throw')
})

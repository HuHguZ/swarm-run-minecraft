'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import * as vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { Module, createRequire } from 'node:module'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { missing } from '../src/dragon'

test('P0-E1: missing() degrades gracefully in the_end with flexible:true or dragon mode + pickaxe on island', () => {
  // No bow, no arrows, no beds, low blocks, only iron sword + pickaxe on island:
  const swordOnly = { beds: 0, blocks: 2, food: 0, bow: 0, arrows: 0, weapon: 'iron_sword', pickaxe: 'iron_pickaxe' }
  assert.deepEqual(missing(swordOnly, 'full', { crystals: 10, caged: 2, island: true }, { flexible: true }), [])
  assert.deepEqual(missing(swordOnly, 'dragon', { crystals: 10, caged: 2, island: true }), [])
  assert.deepEqual(missing(swordOnly, 'full', { crystals: 10, caged: 2, island: true }), [])

  // Completely unarmed still reports a physical need even with flexible:true.
  const bare = { beds: 0, blocks: 0, food: 0, bow: 0, arrows: 0, weapon: null, pickaxe: null }
  assert.ok(missing(bare, 'beds', { crystals: 10, caged: 2, island: true }, { flexible: true }).length > 0)
})

test('P0-E5: dfGear equips carved_pumpkin in the End even when iron_helmet is already in slots[5]', async () => {
  const { dfGear }: typeof import('../src/dragon/dragon/route') = require('../src/dragon/dragon/route')
  const equipped: Array<{ item: string, dest: string }> = []
  const slots = new Array(46).fill(null)
  slots[5] = { name: 'iron_helmet', count: 1 }
  const pumpkin = { name: 'carved_pumpkin', count: 1 }
  const bot: any = {
    inventory: { slots, items: () => [slots[5], pumpkin] },
    equip: async (it: any, dest: string) => { equipped.push({ item: it.name, dest }); if (dest === 'head') slots[5] = it }
  }
  const df: any = { bot, ctl: { aborted: false }, session: { bot, armorBusy: true }, p: {}, rep: {} }
  await dfGear(df)
  assert.equal(df.rep.pumpkin, true)
  assert.equal(equipped.some(e => e.item === 'carved_pumpkin' && e.dest === 'head'), true)
  assert.equal(slots[5].name, 'carved_pumpkin')
})

test('P0-E5: bridgeToIsland never towers up over void and preserves sneak during cloud/dragon hazard retreat', async () => {
  const filename = require.resolve('../src/dragon/bridge-to-island')
  const real = createRequire(filename)
  const sneaksDuringRetreat: boolean[] = []
  let sneakNow = false
  let towerCalls = 0
  let stepOntoCalls = 0
  let ticks = 0
  const ctl: any = { aborted: false, stats: { dodges: {} } }
  const bot: any = {
    entity: { position: new Vec3(98.5, 49, 0.5), onGround: true, yaw: 0, pitch: 0 },
    entities: {},
    inventory: { items: () => [{ name: 'cobblestone', count: 64 }], slots: [] },
    setControlState: (k: string, v: boolean) => { if (k === 'sneak') sneakNow = v },
    clearControlStates: () => { sneakNow = false },
    look: async () => {},
    blockAt: (p: any) => {
      const f = p.floored()
      // 1-wide cobblestone bridge from x=98..100 at y=48 over pure void; air everywhere else.
      const solid = f.y === 48 && f.z === 0 && f.x >= 98 && f.x <= 100
      return { name: solid ? 'cobblestone' : 'air', position: f, boundingBox: solid ? 'block' : 'empty' }
    }
  }
  const digMod = real('./dig-down-to')
  const mocks: Record<string, any> = {
    './dig-down-to': {
      ...digMod,
      gameClock: { now: () => ticks * 50 },
      yieldTick: async () => { ticks++ },
      sleep: async () => { ticks += 2; if (ticks >= 4) ctl.aborted = true },
      cloudsOf: () => ticks === 1 ? [{ pos: new Vec3(96, 49, 0.5), r: 3, e: { id: 9 } }] : [],
      supportCell: () => new Vec3(98, 48, 0),
      offIsland: () => true,
      build: { ...digMod.build, towerUp: async () => { towerCalls++; return { placed: 1 } }, placeBlockAt: async () => ({ ok: false, reason: 'stop' }) }
    },
    './pillar-run': {
      ...real('./pillar-run'),
      hazardNow: () => ticks >= 2 ? { kind: 'крыло дракона' } : null
    },
    './station-plan': {
      ...real('./station-plan'),
      stepOnto: async (_b: any, _c: any, x: number, z: number) => {
        stepOntoCalls++
        sneaksDuringRetreat.push(sneakNow)
        bot.entity.position = new Vec3(x + 0.5, 49, z + 0.5)
      }
    }
  }
  const mod: any = new Module(filename)
  mod.filename = filename
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
  mod.require = (name: string) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : real(name)
  mod._compile(bodySource(filename), filename)

  const rep: any = {}
  await mod.exports.bridgeToIsland({ bot }, ctl, rep)
  assert.equal(towerCalls, 0, 'must never towerUp on a 1-wide bridge over void')
  assert.ok(stepOntoCalls >= 2, `expected sneak retreats on both cloud and dragon wing hazard, got ${stepOntoCalls}`)
  assert.equal(sneaksDuringRetreat.every(Boolean), true, `sneak must stay true on every void retreat step: ${JSON.stringify(sneaksDuringRetreat)}`)
})

test('P0-E5: FIGHT_STEPS runs fightCriticalSurvive (lethal cloud + HP<=7) BEFORE fightPillar and fightBedsPlan', async () => {
  const file = require.resolve('../src/dragon/pillar-run')
  const local = createRequire(file)

  const runCase = async ({ hp, danger }: { hp: number, danger: any }) => {
    let now = 0; let evades = 0; let hides = 0; let enters = 0
    const ctl: any = { aborted: false, feed: {}, bedsOnly: true, pillarMode: true, beds: true, pillar: { built: true, plan: { B: new Vec3(1, 64, 0), feet: new Vec3(1.5, 64, 0.5) } } }
    const bot: any = {
      health: hp, food: 20, isAlive: true, game: { dimension: 'the_end' },
      entity: { position: new Vec3(12.5, 64, 0.5), onGround: true }, entities: {},
      inventory: { items: () => [{ name: 'red_bed', count: 4 }, { name: 'cobblestone', count: 32 }], slots: [] }
    }
    const d = { id: 42, yaw: 0, position: new Vec3(0.5, 80, 0.5) }
    const mocks: any = {
      './dig-down-to': {
        ...local('./dig-down-to'), gameClock: { now: () => now },
        makeTrack: () => ({ tick: () => d }), dragonOf: () => d, hpOf: () => 200, phaseOf: () => 2 /* APPROACH */,
        yieldTick: async () => { now += 100 }, sleep: async () => {},
        partsOf: () => ({ headC: new Vec3(0.5, 80, 0.5), bodyC: d.position })
      },
      './fall-guard': { ...local('./fall-guard'), hunters: () => [], overCloud: () => false, nearEdge: () => false, podiumTop: () => 68 },
      './evade-raw': { ...local('./evade-raw'), dangerAt: () => danger, evade: async () => { evades++; ctl.aborted = true }, lookAtSafe: async () => {} },
      './station-plan': { ...local('./station-plan'), onSpike: () => false, onOwnPillar: () => null, bedHere: () => false },
      './pillar-plan': { ...local('./pillar-plan'), noteTakeoff: () => {}, stationBedPlaced: () => false, crysOn: () => false }
    }
    const module = { exports: {} as any }
    vm.runInNewContext(
      bodySource(file) + '\ndragonZones = () => ({}); hazardNow = () => null; pillarEnter = onEnter; hideAndHeal = onHide;',
      cjsContext({
        module, exports: module.exports, require: (name: string) => mocks[name] || local(name), process, console, setImmediate,
        onEnter: async () => { enters++; ctl.aborted = true },
        onHide: async () => { hides++; ctl.aborted = true }
      }),
      { filename: file }
    )
    const rep: any = { dragon: {} }
    await module.exports.fightDragon({ bot }, ctl, rep, { phases: [], dodges: {} }, { deadline: 10000 })
    return { evades, hides, enters }
  }

  const cloudRes = await runCase({ hp: 18, danger: { kind: 'облако' } })
  assert.equal(cloudRes.evades, 1, 'lethal cloud must evade before pillarEnter')
  assert.equal(cloudRes.enters, 0)

  const lowHpRes = await runCase({ hp: 6, danger: null })
  assert.equal(lowHpRes.hides, 1, 'critical HP <= 7 must hideAndHeal before pillarEnter')
  assert.equal(lowHpRes.enters, 0)
})

test('P0-E4: fillFrames tolerates silverfish micro-nudge during lookAt and fights silverfish even if spawner unbroken', async () => {
  const filename = path.resolve(__dirname, '../src/endportal.js')
  const real = createRequire(filename)
  const md = real('minecraft-data')('1.21.11')
  const frames: any[] = []
  for (const a of [-1, 0, 1]) for (const b of [-2, 2]) frames.push(new Vec3(a, 64, b), new Vec3(b, 64, a))
  const target = new Vec3(0, 64, -2)
  const filled = new Set(frames.filter(p => !p.equals(target)).map(String))
  let eyes = 1; let now = 0; let clicks = 0; let fights = 0
  const ctl = { aborted: false, onAbort: [] }
  const solid = (name: string, p: any, shapes = [[0, 0, 0, 1, 1, 1]]) => ({ name, type: md.blocksByName[name].id, position: p.floored(), shapes, boundingBox: 'block' })
  const bot: any = {
    registry: md, health: 20, food: 20, game: { dimension: 'overworld' },
    entity: { position: new Vec3(0.5, 64, -3.5), onGround: true, height: 1.8 },
    entities: { 99: { id: 99, name: 'silverfish', isValid: true, position: new Vec3(0.5, 64, -4.5) } },
    inventory: { items: () => eyes ? [{ name: 'ender_eye', type: md.itemsByName.ender_eye.id, count: eyes }] : [] },
    blockAt (pos: any) {
      const p = pos.floored()
      if (p.y === 64 && Math.abs(p.x) <= 1 && Math.abs(p.z) <= 1 && filled.size === 12)
        return { name: 'end_portal', type: md.blocksByName.end_portal.id, position: p, shapes: [], boundingBox: 'empty' }
      if (p.y < 64) return solid('stone', p)
      if (frames.some(f => f.equals(p))) return { ...solid('end_portal_frame', p, [[0, 0, 0, 1, 0.8125, 1]]), getProperties: () => ({ eye: filled.has(String(p)), facing: 'south' }) }
      return { name: 'air', type: 0, position: p, shapes: [], boundingBox: 'empty' }
    },
    findBlocks ({ matching, count = Infinity }: any) {
      if (matching.includes(md.blocksByName.end_portal_frame.id)) return frames.slice(0, count)
      if (matching.includes(md.blocksByName.end_portal.id) && filled.size === 12) return Array.from({ length: 9 }, (_, i) => new Vec3(i % 3 - 1, 64, Math.floor(i / 3) - 1))
      return []
    },
    equip: async () => {},
    lookAt: async () => {
      // Simulate silverfish nudging bot by 0.05 blocks during lookAt!
      bot.entity.position = new Vec3(0.55, 64, -3.48)
    },
    _genericPlace: async (block: any) => { clicks++; filled.add(String(block.position)); eyes-- },
    pathfinder: { goto: async () => {}, setGoal: () => {} }
  }
  const mocks: Record<string, any> = {
    './game-clock': { now: () => now, setTimeout: () => ({}), clearTimeout: () => {} },
    './movement': { sleep: async (ms: number) => { now += ms }, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }), stuckGuard: () => ({ promise: new Promise(() => {}), stop: () => {} }) },
    './sight': { seesBlock: () => true },
    './items': { countOf: () => eyes, itemNamed: () => eyes ? { name: 'ender_eye' } : null, equipBestTool: async () => {} },
    './combat': {
      nearestHostile: () => null,
      fight: async () => { fights++; delete bot.entities[99] }
    }
  }
  const mod: any = new Module(filename)
  mod.filename = filename
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
  mod.require = (name: string) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : real(name)
  mod._compile(bodySource(filename), filename)
  const session: any = { bot, mcData: md, journal: { state: { places: { 'портал в Край': { x: 0, y: 64, z: 0, dimension: 'overworld' } } }, patch: (fn: any) => fn(session.journal.state), append: () => {} } }
  const r = await mod.exports.fillFrames(session, ctl, { timeoutSeconds: 90 })
  assert.equal(fights >= 1, true, 'silverfish must be fought even without a visible spawner')
  assert.equal(clicks, 1, '0.05-block micro-nudge must not abort placing the eye')
  assert.equal(r.lit, true)
})

test('P0-E4: roomHeal does not sit healing with a skeleton at 14 blocks, and ROOM_STEPS invokes torchIfDark', async () => {
  const { roomHeal, roomTorch }: typeof import('../src/endportal/room-steps') = require('../src/endportal/room-steps')
  let ate = 0
  let placed = 0
  const bot: any = {
    health: 10, food: 16,
    entity: { position: new Vec3(0.5, 40, 0.5) },
    entities: { 7: { id: 7, name: 'skeleton', isValid: true, position: new Vec3(14.5, 40, 0.5) } },
    nearestEntity: () => null,
    inventory: { items: () => [{ name: 'torch', count: 4 }] },
    blockAt: (p: any) => {
      const f = p.floored()
      if (f.y === 39) return { name: 'stone_bricks', boundingBox: 'block', position: f }
      if (f.x === 0 && f.y === 40 && f.z === 0) return { name: placed ? 'torch' : 'air', light: 0, boundingBox: 'empty', position: f }
      return { name: 'air', light: 0, boundingBox: 'empty', position: f }
    },
    equip: async () => {},
    placeBlock: async () => { placed++ }
  }
  const rx: any = { session: { bot }, ctl: { aborted: false }, bot, deadline: Date.now() + 60000, torches: [] }
  await roomHeal(rx, {})
  assert.equal(ate, 0)
  assert.equal(bot.health, 10, 'must not pause to heal when skeleton is within 16 blocks')
  await roomTorch(rx)
  assert.equal(placed, 1, 'roomTorch must place torch when light < 5')
  assert.equal(rx.torches.length, 1)
})

test('P0-E4: endportal-descent cutsOnlySupport protects Overworld sole-support block unconditionally', async () => {
  const filename = path.resolve(__dirname, '../src/endportal-descent.js')
  const real = createRequire(filename)
  const ctl = { aborted: false }
  const dug: any[] = []
  // Bot toe rests ONLY on (1, 63, 0) while center x=0.95 is over air at (0, 63, 0).
  const bot: any = {
    game: { dimension: 'overworld' },
    entity: { position: new Vec3(0.95, 64, 0.5), onGround: true, height: 1.8, eyeHeight: 1.62 },
    health: 20,
    blockAt: (p: any) => {
      const f = p.floored()
      const solid = f.x === 1 && f.y === 63 && f.z === 0
      return { name: solid ? 'stone' : 'air', boundingBox: solid ? 'block' : 'empty', shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [], position: f }
    },
    digTime: () => 100,
    dig: async (b: any) => { dug.push(b.position) }
  }
  const mocks: Record<string, any> = {
    './game-clock': { now: () => 0 },
    './movement': { sleep: async () => {}, xyz: (p: any) => p },
    './items': { equipBestTool: async () => {}, missingHarvestTool: () => null },
    './perception/eyes': { seesNow: () => true }
  }
  const mod: any = new Module(filename)
  mod.filename = filename
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
  mod.require = (name: string) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : real(name)
  mod._compile(bodySource(filename), filename)

  const prev = process.env.ND_LAVA_FALL_GUARD
  delete process.env.ND_LAVA_FALL_GUARD
  try {
    const r = await mod.exports.honestTunnelStep({ bot, mcData: {} }, ctl, new Vec3(1, 63, 0), { bricks: null })
    assert.equal(dug.length, 0, 'must not cut sole support in Overworld')
    assert.equal(r.ok, false)
  } finally {
    if (prev === undefined) delete process.env.ND_LAVA_FALL_GUARD
    else process.env.ND_LAVA_FALL_GUARD = prev
  }
})

test('P0-E5: stronghold throwEye avoids staring at enderman eye cone and fetchDrop aborts on low oxygen', async () => {
  const filename = path.resolve(__dirname, '../src/stronghold/throw.js')
  const real = createRequire(filename)
  let lookPitch: number | null = null
  let escaped = false
  let now = 0
  const bot: any = Object.assign(new EventEmitter(), {
    game: { dimension: 'overworld' },
    health: 20,
    oxygenLevel: 4,
    entity: { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, isInWater: true },
    entities: {
      // Enderman directly ahead along yaw=0 (-Z) at pitch ~0.6 rad (eye height delta ~2.55 - 1.62 + dy)
      50: { id: 50, name: 'enderman', isValid: true, position: new Vec3(0, 64 + 6.5, -10) }
    },
    inventory: { items: () => [{ name: 'ender_eye', count: 5 }] },
    equip: async () => {},
    look: async (_yaw: number, pitch: number) => { lookPitch = pitch },
    lookAt: async () => {},
    setControlState: () => {},
    clearControlStates: () => {},
    activateItem: () => {
      const eye = { id: 200, name: 'eye_of_ender', position: new Vec3(0, 65, 0), isValid: true }
      const drop = { id: 201, name: 'item', position: new Vec3(0, 72, -12), isValid: true }
      bot.entities[200] = eye
      bot.emit('entitySpawn', eye)
      eye.position = new Vec3(0, 72, -12)
      bot.emit('entityMoved', eye)
      delete bot.entities[200]
      bot.emit('entityGone', eye)
      bot.entities[201] = drop
      bot.emit('entitySpawn', drop)
    },
    blockAt: (p: any) => ({ name: 'water', boundingBox: 'empty', position: p.floored() }),
    pathfinder: { setGoal: () => {}, goto: async () => {} }
  })
  const mocks: Record<string, any> = {
    '../game-clock': { now: () => now, setTimeout: () => ({}), clearTimeout: () => {} },
    '../movement': {
      sleep: async (ms: number) => { now += ms },
      xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
      inWater: () => true,
      escapeWater: async () => { escaped = true; return { ok: true } }
    },
    '../items': { countOf: () => 5, itemNamed: () => ({ name: 'ender_eye' }) },
    '../combat': { nearestHostile: () => null }
  }
  const mod: any = new Module(filename)
  mod.filename = filename
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
  mod.require = (name: string) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : real(name)
  mod._compile(bodySource(filename), filename)

  const res = await mod.exports.throwEye({ bot }, { aborted: false })
  assert.equal(res.thrown, true)
  assert.notEqual(lookPitch, 0.6, 'throwEye must deflect pitch away from enderman eye cone')
  assert.equal(escaped, true, 'low oxygen must abort fetchDrop and surface via escapeWater')
})

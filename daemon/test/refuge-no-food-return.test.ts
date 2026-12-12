import { campaignSocket, campaignTs, campaignVm, daemonReply, withSetters } from './campaign-source'
import { withClockFixture } from './clock-fixture'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import { cjsContext } from './cjs-context'
import { transformSync } from 'esbuild'
import { bodySource } from './source-fixture'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
// refuge-body — ES-модуль: bodySource превращает импорты в require (заглушки ниже — по spec).
const source = bodySource(path.join(__dirname, '../src/survival/refuge-body.ts'))

function fixture({ kind = 'box', mode = 'speedrun', held = 'no_food', sealed = true, pocket = 2, untilDawn = false,
  dimension = 'overworld', hp = 12 } = {}) {
  let now = 1000
  const calls: string[] = []
  const cell = new Vec3(8, 53, 8)
  const bot = { health: hp, food: 10, game: { dimension }, entity: { position: cell.offset(.5, 0, .5) } }
  const session = { bot, playPolicy: { mode }, journal: { append() {} } }
  const look = () => ({ blocks: 64, cell: { cell, blocks: 2 }, canBreakOut: true, pocket, foes: 1 })
  const hold = { ate: [], why: held }
  const exported: any = { exports: {} }
  const context: any = { module: exported, console: { log() {} }, process: { env: {} }, require: (name: string) => {
    if (name === './hold-out') return { refugeLook: look, lookLine: () => 'sealed with shooter outside', chooseRefuge: () => ({ how: kind }),
      outrun: () => false, takeBox: async () => ({ cell, placed: 2 }), holdOut: async () => hold,
      sitTight: async () => { calls.push('sit'); now += 180000; return { sat: 180000 } },
      waitClear: async () => { calls.push('wait-clear'); return false },
      leaveBox: async () => { calls.push('leave'); return { ok: true } } }
    if (name === './surface-body') return {}
    if (name === './enter-shelter') return { xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }), sitOn: () => true, gameClock: { now: () => now } }
    if (name === '.././items') return { bestWeapon: () => null }
    if (name === '.././flee') return { hostilesAround: () => [] }
    if (name === '.././fortify') return { landed: async () => {}, enclosure: () => ({ sealed }) }
    throw new Error('Unexpected dependency ' + name)
  } }
  vm.runInNewContext(source, cjsContext(context))
  return { calls, run: () => exported.exports.refugeBody(session, { aborted: false }, { t0: 1000, minHp: 16, deadline: 121000,
    out: { how: 'none', code: 'OK', hp0: hp, steps: [], untilDawn }, step: () => {}, hurts: [] }) }
}

test('W130/s5: при 17 HP в закрытом кармане Ада можно продолжать штрек без 180 с ожидания', async () => {
  const cfg = { kind: 'pocket', hp: 17, held: 'healed', dimension: 'the_nether' }
  const f = fixture(cfg)
  const result = await f.run()
  assert.equal(result.stayed, true)
  assert.equal(result.seconds, 0)
  assert.deepEqual(f.calls, [])
  for (const other of [{ pocket: 0 }, { held: 'breached' }, { mode: 'casual' }, { dimension: 'overworld' }]) {
    const r = await fixture({ ...cfg, ...other }).run()
    assert.notEqual(r.stayed, true)
  }
})

for (const kind of ['box', 'pocket']) test(`speedrun ${kind} returns its actual no-food receipt while preserving cover`, async () => {
  const f = fixture({ kind })
  const r = await f.run()
  assert.equal(r.code, 'NO_FOOD')
  assert.equal(r.stayed, true)
  assert.equal(r.healed, false)
  assert.equal(r.seconds, 0)
  assert.deepEqual(f.calls, [], 'no passive 180-second wait or unsafe exit')
})

for (const kind of ['box', 'pocket']) test(`casual ${kind} retains the existing wait`, async () => {
  const f = fixture({ kind, mode: 'casual' })
  await f.run()
  assert.equal(f.calls.includes('sit'), true)
})

test('a breached box cannot claim that it stayed behind sealed cover', async () => {
  const f = fixture({ sealed: false, held: 'breached' })
  const r = await f.run()
  assert.equal(r.stayed, undefined)
  assert.deepEqual(f.calls, ['leave'])
})

test('a pocket no longer proven empty/closed cannot claim cover', async () => {
  const f = fixture({ kind: 'pocket', pocket: 0 })
  const r = await f.run()
  assert.equal(r.stayed, undefined)
  assert.equal(f.calls.includes('sit'), true)
})

test('an explicit untilDawn request keeps its wait', async () => {
  const f = fixture({ untilDawn: true })
  await f.run()
  assert.equal(f.calls.includes('sit'), true)
})

test('a healed refuge keeps the existing clearance decision', async () => {
  const f = fixture({ held: 'healed' })
  const r = await f.run()
  assert.equal(r.stayed, true)
  assert.deepEqual(f.calls, ['sit', 'wait-clear'])
})

function callerFixture({ code = 'NO_FOOD', surface = false, inWater = false, foes = 1 } = {}) {
  const campaign = campaignTs()
  const names = ['refugeRun', 'tunnelAway', 'tunnelAwayBody']
  const functions = names.map(name => {
    const start = campaign.indexOf(`async function ${name} (`)
    assert.ok(start >= 0, name)
    return campaign.slice(start, campaign.indexOf('\n}', start) + 2)
  }).join('\n')
  const calls: string[] = []
  const detail = { code, stayed: true, healed: false, how: 'pocket', hp: 12 }
  const context: any = { state: { health: 12, food: 10 }, sit: { surface, inWater, foes }, died: false, fighting: false,
    tunnelingAway: false, process: { env: {} }, log() {}, sense: async () => {}, dim: () => 'overworld',
    nearWalkers: async () => 0, afterRefuge: async () => { calls.push('after-refuge') },
    act: async (method: string) => { calls.push(method); return method === 'refuge' ? { detail } : { detail: { walked: 5 } } } }
  vm.runInNewContext(transformSync(functions + '\nthis.run = refugeRun', { loader: 'ts' }).code, cjsContext(withSetters(context)))
  return { calls, detail, run: () => context.run('actual no-food receipt') }
}

test('the actual refuge caller hands a no-food underground receipt to the existing tunnel route', async () => {
  const f = callerFixture()
  const r = await f.run()
  assert.equal(r.detail, f.detail)
  assert.deepEqual(f.calls, ['refuge', 'tunnel'])
})

for (const blocked of ['rock', 'attack', 'open']) {
  test(`W133/s11: an underground retreat only retries directions from the same safe cell (${blocked})`, async () => {
    const state = { health: 12, food: 13, dimension: 'overworld', pos: { x: 5, y: -27, z: -130 },
      inventory: { iron_pickaxe: 1, cobblestone: 71 }, playPolicy: { mode: 'speedrun' } }
    const sit = { surface: false, foes: 1, work: { sealed: blocked !== 'open', roof: true, walls: blocked === 'open' ? 2 : 4 } }
    const directions: string[] = []
    let responses = 0
    const socket = campaignSocket(daemonReply(state, sit, (method, p) => {
      if (method !== 'tunnel') return {}
      directions.push(p.direction)
      if (p.direction !== 'north') return { walked: 10 }
      return { stopped: 'zombie в 4.5 блоках впереди на 6,-27,-134', walked: 0,
        threat: { rockBetween: blocked !== 'attack', inPath: true } }
    }))
    const c = campaignVm(`
      state = testState; sit = testSit
      answerThreat = async () => { relocate(); await sense() }
      module.exports = { tunnelAway }
    `, { socket, wrap: withClockFixture, globals: { testState: state, testSit: sit, relocate: () => {
      responses++
      state.pos = { x: 33, y: -17, z: -178 }
      state.health = 9
      sit.foes = 0
      sit.work.sealed = true
    } } }).module.exports
    assert.equal(await c.tunnelAway('NO_FOOD', { how: 'box', hp: 12, stayed: true }), true)
    assert.equal(responses, blocked === 'rock' ? 0 : 1)
    assert.deepEqual(directions, blocked === 'rock' ? ['north', 'east'] : ['north'])
  })
}

for (const options of [{ surface: true }, { inWater: true }, { foes: 0 }, { code: 'OK' }]) {
  test(`the refuge caller preserves its other response for ${JSON.stringify(options)}`, async () => {
    const f = callerFixture(options)
    await f.run()
    assert.deepEqual(f.calls, ['refuge', 'after-refuge'])
  })
}

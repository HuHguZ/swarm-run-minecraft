import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { cjsContext } from './cjs-context'

import { Vec3 } from 'vec3'
import { bodySource } from './source-fixture'

function searchFixture (walkable = false) {
  const file = path.resolve(__dirname, '../src/fortress.js')
  const bot = { game: { dimension: 'the_nether' }, health: 20, entity: { position: new Vec3(60, 26, -128) } }
  let now = 0
  let cancelNext = false
  const calls: any[] = []
  const realRequire = createRequire(file)
  const context: any = { module: { exports: {} }, console: { log () {} }, process,
    require: name => name === './game-clock' ? { now: () => now } : realRequire(name),
    leg: async (_session, ctl, x, z) => {
      calls.push({ x, z })
      now += 75000 // Existing walkLeg + bore caps can exhaust one call before all side attempts.
      if (cancelNext) { ctl.aborted = true; cancelNext = false }
      if (walkable) { bot.entity.position = new Vec3(x, bot.entity.position.y, z); return { ok: true } }
      return { ok: false, error: 'застрял; штрек: у забоя lava' }
    }
  }
  vm.runInNewContext(bodySource(file) + `
    keepBlocks = async () => null;
    legTo = (...args) => leg(...args);
    module.exports.sweepForTest = sweep;
  `, cjsContext(context))
  const state: any = { fortressSearch: { world: 'the_nether', origin: { x: 6, z: -11 }, region: [0, -1], done: [],
    wps: [{ x: -16, z: -128 }, { x: 384, z: -128 }, { x: 384, z: -256 },
      { x: -16, z: -256 }, { x: -16, z: -384 }, { x: 384, z: -384 }], i: 2 } }
  const session = { bot, journal: { state, patch: fn => fn(state) } }
  const run = (ctl = { aborted: false }, glance = () => ({ seen: 0 }), high = false) => context.module.exports.sweepForTest(session, ctl,
    { deadline: now + 300000, glance, legs: [], v: glance(), high })
  return { session, calls, run, cancel: () => { cancelNext = true } }
}

test('a timed out fortress search resumes actual failed side attempts instead of repeating its first target', async () => {
  const f = searchFixture()
  await f.run()
  const first = f.calls[0]
  const mark = f.calls.length
  assert.equal(f.session.journal.state.fortressSearch.i, 2, 'unseen area must not be counted as visited')
  await f.run()
  assert.notDeepEqual(f.calls[mark], first, 'the next call must continue the physical detour')
  assert.equal(new Set(f.calls.slice(0, 6).map(p => `${p.x},${p.z}`)).size, 6, 'each failed lateral approach is tried once')
})

test('a tactical cancellation does not count as a failed fortress detour', async () => {
  const f = searchFixture()
  f.cancel()
  const ctl = { aborted: false }
  await f.run(ctl)
  assert.equal(ctl.aborted, true)
  assert.equal(f.calls.length, 1)
  await f.run()
  assert.deepEqual(f.calls[1], f.calls[0], 'a new owner may retry the interrupted physical approach')
})

test('exhausting all lateral approaches continues to another search axis across calls', async () => {
  const f = searchFixture()
  for (let i = 0; i < 4; i++) await f.run()
  assert.ok(f.calls.some(p => p.x !== 76), 'closing the east approach must allow a different route')
  assert.ok(f.calls.some(p => p.z === -144), 'the next axis is attempted from the actual body')
})

test('actual arrival on the pending axis starts the other axis from the current body', async () => {
  const f = searchFixture()
  await f.run()
  f.session.bot.entity.position.x = 384
  const mark = f.calls.length
  await f.run()
  assert.deepEqual(f.calls[mark], { x: 384, z: -144 }, 'the obsolete east line must not override a new north line')
})

test('a bastion visible behind the bot does not complete the next fortress region before the bot enters it', async () => {
  const f = searchFixture(true)
  const { bot, journal } = f.session
  bot.entity.position = new Vec3(399, 64, 16)
  Object.assign(journal.state.fortressSearch, {
    region: [1, 0], done: [[0, 0]], wps: [{ x: 480, z: 16 }], i: 0
  })
  const glance = () => ({ seen: bot.entity.position.x >= 432 ? 1 : 0, bastion: { nearest: { x: 380, z: 16 } } })
  const result = await f.run({ aborted: false }, glance)
  assert.ok(result.v.seen)
  assert.deepEqual(f.calls.map(p => p.x), [415, 431, 447])
  assert.equal(journal.state.fortressSearch.done.length, 1)
})

test('repeated long tactical interruptions of the last ring allow regional search to start', async () => {
  const f = searchFixture()
  const plan = f.session.journal.state.fortressSearch
  plan.rings = { wps: [{ x: 200, z: -128 }], i: 0 }
  for (let i = 0; i < 3; i++) {
    f.cancel()
    await f.run({ aborted: false }, undefined, true)
    if (i < 2) assert.equal(f.session.journal.state.fortressSearch.rings.i, 0)
  }
  assert.equal(f.session.journal.state.fortressSearch.rings.i, 1)
  assert.equal(f.session.journal.state.fortressSearch.done.length, 0)
  f.cancel()
  const mark = f.calls.length
  await f.run({ aborted: false }, undefined, true)
  assert.equal(f.session.journal.state.fortressSearch.walk.to, '384,-256')
  assert.equal(f.calls.length, mark + 1)
})

test('a tactical interruption after moving keeps the physical distance and the same productive ring', async () => {
  const f = searchFixture(true)
  f.session.journal.state.fortressSearch.rings = { wps: [{ x: 200, z: -128 }], i: 0 }
  for (let i = 0; i < 4; i++) {
    f.cancel()
    await f.run({ aborted: false }, undefined, true)
  }
  assert.deepEqual(f.calls.map(p => p.x), [76, 92, 108, 124])
  assert.equal(f.session.journal.state.fortressSearch.rings.i, 0)
})

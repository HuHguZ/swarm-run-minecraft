import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { Vec3 } from 'vec3'
import { bodySource } from './source-fixture'

function scene({ visible = true, floor = true, boreY = 62, abort = false, landed = false } = {}) {
  const top = new Vec3(0, 63, 0)
  const bot: any = { entity: { position: landed ? new Vec3(.5, 64, .5) : new Vec3(-1.5, 62, .5) },
    pathfinder: { thinkTimeout: 5000, setGoal() {} },
    blockAt: p => ({ name: floor ? 'nether_bricks' : 'air', position: p.floored(), boundingBox: floor ? 'block' : 'empty', shapes: floor ? [[0, 0, 0, 1, 1, 1]] : [] }) }
  const ctl = { aborted: abort }, goals: any[] = [], bores: any[] = []
  const file = path.resolve(__dirname, '../src/fortress.ts'), native = createRequire(file)
  const context: any = { module: { exports: {} }, console, process, require: name =>
    name === './game-clock' ? { now: () => 0, setTimeout: () => 0, clearTimeout() {} } :
    name === './pick' ? { blockSeen: () => visible } :
    name === './movement' ? {
      ...native(name), stuckGuard: () => ({ promise: new Promise(() => {}), stop() {} }),
      gotoPath: (_bot, goal) => {
        goals.push(goal)
        // Only path completion is doubled. Both goals and their arrival
        // predicates are the installed native library, at the actual low pose.
        return goal.isEnd(bot.entity.position.floored()) ? Promise.resolve() : Promise.reject(new Error('deck not reached'))
      }
    } : name === './nether' ? {
      guarded: (_session, child, run) => run(child),
      bore: async (_session, _ctl, _target, options) => {
        bores.push(options)
        if (boreY === 64) bot.entity.position = new Vec3(.5, 64, .5)
        return { dug: 0, why: 'no physical ascent' }
      }
    } : native(name) }
  vm.runInNewContext(transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code, cjsContext(context))
  return { bot, ctl, top, goals, bores, run: () => context.module.exports.climbTo({ bot }, ctl, top, 100000) }
}

test('a seen deck cannot be reached by stopping two blocks below its walking floor', async () => {
  const s = scene()
  const r = await s.run()
  assert.equal(r.ok, false)
  assert.equal(s.goals[0].constructor.name, 'GoalBlock')
  assert.equal(s.goals[0].isEnd({ x: -2, y: 62, z: 0 }), false)
})

test('an actual landing on the seen deck is accepted', async () => {
  const s = scene({ landed: true })
  assert.equal((await s.run()).ok, true)
  assert.equal(s.bores.length, 0)
})

for (const options of [{ visible: false }, { floor: false }]) test(`an inferred or occluded target retains its existing near approach ${JSON.stringify(options)}`, async () => {
  const s = scene(options)
  assert.equal((await s.run()).ok, true)
  assert.equal(s.goals[0].constructor.name, 'GoalNear')
})

test('a partial upward bore still below a confirmed deck cannot claim arrival', async () => {
  const s = scene()
  assert.equal((await s.run()).ok, false)
  assert.equal(s.bores.length, 1, 'the remaining physical two-block ascent can use the existing bore')
})

test('the existing bore can complete the exact remaining deck ascent', async () => {
  const s = scene({ boreY: 64 })
  assert.equal((await s.run()).ok, true)
  assert.equal(s.bores[0].maxY, 64)
})

test('a cancelled deck approach never begins another excavation', async () => {
  const s = scene({ abort: true })
  assert.equal((await s.run()).ok, false)
  assert.equal(s.bores.length, 0)
})

for (const spacing of [1, 2]) test(`home trail at spacing ${spacing} walks around a wall in local steps`, async () => {
  const trail = [new Vec3(0, 64, 0)]
  for (let z = 1; z <= 10; z++) trail.push(new Vec3(0, 64, z))
  for (let x = 1; x <= 20; x++) trail.push(new Vec3(x, 64, 10))
  for (let z = 9; z >= 0; z--) trail.push(new Vec3(20, 64, z))
  for (let x = 19; x >= 10; x--) trail.push(new Vec3(x, 64, 0))
  for (const p of trail) { p.x *= spacing; p.z *= spacing }
  const start = trail.at(-1)!
  const bot = { game: { dimension: 'the_nether' }, entity: { position: start.offset(.5, 0, .5) } }
  const session = { bot, journal: { state: { places: { 'портал (ад)': { x: 0, y: 64, z: 0, dimension: 'the_nether' } } } } }
  const steps: Vec3[] = []
  const file = path.resolve(__dirname, '../src/fortress.ts'), native = createRequire(file)
  const context: any = { module: { exports: {} }, console, process: { env: { ND_BLZ_RETRACE: '1' } },
    require: name => name === './nether-no-giveup' ? { returnRoute: () => ({ steps: trail, cursor: trail.length - 1 }), clearReturnRoute() {} } : native(name),
    move: top => {
      const pos = top.offset(0, 1, 0)
      const start = trail.findIndex(p => p.equals(bot.entity.position.floored())), end = trail.findIndex(p => p.equals(pos))
      if (end < 0 || start - end > 10 || end >= start) return { ok: false }
      steps.push(pos)
      bot.entity.position = pos.offset(.5, 0, .5)
      return { ok: true }
    } }
  const source = transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code
  vm.runInNewContext(source + '\nclimbWalk = async (_s, _ctl, top) => move(top); module.exports.home = retraceHome', cjsContext(context))
  const result = await context.module.exports.home(session, { aborted: false }, { stopNear: 1, deadline: Infinity })
  assert.equal(result.ok, true)
  assert.ok(steps[0].x > start.x && steps[0].z === start.z, 'the first leg goes around the wall away from the portal')
  assert.ok(steps.every((p, i) => p.distanceTo(i ? steps[i - 1] : start) <= 14), 'sparse observations do not make a single long diagonal through the wall')
  assert.ok(bot.entity.position.floored().equals(trail[0]))
})

test('a disconnected body keeps its own footsteps for a nearby reconnect and clears them on death', t => {
  const { trackNetherBody, netherTrail, returnRoute } = require('../src/nether-no-giveup')
  const prev = process.env.ND_NE_NO_GIVEUP
  process.env.ND_NE_NO_GIVEUP = '1'
  t.after(() => { if (prev === undefined) delete process.env.ND_NE_NO_GIVEUP; else process.env.ND_NE_NO_GIVEUP = prev })
  const make = x => Object.assign(new EventEmitter(), { game: { dimension: 'the_nether' },
    entity: { onGround: true, position: new Vec3(x + .5, 65, .5) }, blockAt: () => null })
  const journal = { state: {} as any, patch: update => update(journal.state) }
  const original = make(0)
  trackNetherBody(original, journal)
  for (let x = 1; x <= 10; x++) { original.entity.position.x = x + .5; original.emit('physicsTick') }
  original.emit('end')
  assert.equal(journal.state.netherFootsteps.length, 11)
  const different = make(200)
  trackNetherBody(different, journal)
  assert.equal(netherTrail(different).length, 1)
  const same = make(10)
  trackNetherBody(same, journal)
  assert.deepEqual(netherTrail(same), netherTrail(original))
  const outbound = returnRoute(same)
  outbound.cursor = 8
  same.entity.position.z += 5; same.emit('physicsTick')
  assert.equal(netherTrail(same).length, 12, 'still records the actual evasive movement')
  assert.equal(returnRoute(same).steps.length, 11, 'the detour does not become an outbound waypoint')
  assert.equal(returnRoute(same).cursor, 8)
  same.emit('death')
  assert.equal(journal.state.netherFootsteps, undefined)
  assert.equal(netherTrail(same).length, 0)
  assert.equal(returnRoute(same), null)
})

test('a sealed refuge extends its existing covered passage toward the recorded route before opening its roof', async () => {
  const trail = Array.from({ length: 11 }, (_, x) => new Vec3(x, 64, 0))
  const bot = { entity: { position: new Vec3(10.5, 64, .5), onGround: true }, game: { dimension: 'the_nether' },
    inventory: { items: () => [{ name: 'stone_pickaxe' }] } }
  const route = { steps: trail, cursor: 10 }
  let bores = 0
  const file = path.resolve(__dirname, '../src/fortress.ts'), native = createRequire(file)
  const context: any = { module: { exports: {} }, console, process: { env: { ND_BLZ_RETRACE: '1' } }, require: name =>
    name === './nether-no-giveup' ? { returnRoute: () => route, clearReturnRoute() {} } :
    name === './endportal-descent' ? { seen: () => ({ boundingBox: 'block' }) } :
    name === './nether-cover' ? { closedBore: async (_s, _c, target) => {
      bores++
      assert.equal(target.x, 0)
      bot.entity.position = target.offset(.5, 0, .5)
      return { moved: 10 }
    } } : native(name) }
  const source = transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code
  vm.runInNewContext(source + '\nclimbWalk = () => { throw Error("opened a sealed refuge") }; module.exports.home = retraceHome', cjsContext(context))
  const session = { bot, journal: { state: { places: { 'портал (ад)': { x: 0, y: 64, z: 0, dimension: 'the_nether' } } } } }
  const r = await context.module.exports.home(session, { aborted: false }, { stopNear: 1, deadline: Infinity })
  assert.equal(bores, 1)
  assert.equal(r.covered, 10)
  assert.equal(r.ok, true)
})

test('guided retreat can throw a spare pearl to a visible footprint and walks when the pearl is needed for an eye', async () => {
  const file = path.resolve(__dirname, '../src/session/combat.ts')
  const native = createRequire(file)
  let eyes = 11, hops = 0, walks = 0, blocked = false
  const floor = { x: 14.5, y: 65, z: 2.5 }
  const across = { x: 17.5, y: 65, z: 4.5 }
  const bot = { health: 16, game: { dimension: 'the_nether' } }
  const context: any = { module: { exports: {} }, console, require: name =>
    name === '../nether-no-giveup' ? { returnTrailSteps: () => [floor], visibleRetreatLandings: (_b, toward) => { assert.equal(toward, floor); return [across] } } :
    name === '../items' ? { countOf: (_b, item) => item === 'ender_eye' ? eyes : 1 } :
    name === '../swarm-position' ? { pearlToPosition: async (_s, _c, { to }) => { hops++; return { ok: blocked ? to === across : to === floor } } } :
    name === '../flee' ? { smartFlee: async (_s, _c, p) => { assert.equal(p.goals[0], floor); assert.equal(p.walkOnly, true); walks++ } } : native(name) }
  const source = transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code
  vm.runInNewContext(source, cjsContext(context))
  const session = { bot, require() {}, runIntent: (_n, run) => run({ aborted: false }) }
  const run = () => context.module.exports.flee.call(session, { portalTrail: true, frameEyes: 12 })
  await run()
  assert.equal(walks, 1)
  assert.equal(hops, 0)
  eyes = 12
  assert.equal((await run()).ok, true)
  assert.equal(hops, 1)
  assert.equal(walks, 1)
  blocked = true
  assert.equal((await run()).to, across)
  assert.equal(hops, 3, 'a visible landing is tried only after the actual route footprint was unreachable')
})

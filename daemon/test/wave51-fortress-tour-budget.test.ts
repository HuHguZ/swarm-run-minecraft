'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'
import { RaycastIterator } from 'prismarine-world/src/iterators'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'

function makeFortressVm (opts: {
  pos?: Vec3
  cells?: Map<string, string>
  env?: Record<string, string>
  extraCode?: string
  requireHook?: (name: string, orig: NodeRequire) => any
} = {}) {
  const cells = opts.cells || new Map<string, string>()
  const bot: any = {
    game: { dimension: 'the_nether' },
    health: 20,
    food: 20,
    entities: {},
    entity: { position: (opts.pos || new Vec3(0.5, 64, 0.5)).clone(), height: 1.8, eyeHeight: 1.62 },
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 1, durabilityUsed: 0 }] },
    blockAt: (p: any) => {
      const q = p.floored()
      const name = cells.get(`${q.x},${q.y},${q.z}`) || 'air'
      const empty = /^(air|lava|water|fire)$/.test(name)
      return {
        name,
        position: q,
        boundingBox: empty ? 'empty' : 'block',
        shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]],
        stateId: name
      }
    },
    findBlocks: ({ matching, maxDistance }: any) => [...cells.keys()]
      .map(k => new Vec3(...(k.split(',').map(Number) as [number, number, number])))
      .filter(p => p.distanceTo(bot.entity.position) <= maxDistance && matching(bot.blockAt(p)))
  }
  bot.world = {
    raycast: (from: any, direction: any, distance: number, match: any) => {
      const ray = new RaycastIterator(from, direction, distance)
      let p = from
      while (p) {
        const b = bot.blockAt(new Vec3(p.x, p.y, p.z))
        if (match ? match(b, ray) : ray.intersect(b.shapes, b.position)) return b
        p = ray.next()
      }
      return null
    }
  }
  const file = path.resolve(__dirname, '../src/fortress.ts')
  const native = createRequire(file)
  const req = opts.requireHook ? (name: string) => opts.requireHook!(name, native) : native
  const context: any = {
    module: { exports: {} },
    require: req,
    console: { log () {} },
    process: { env: opts.env || {} },
    fixtureBot: bot
  }
  vm.runInNewContext(
    transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code + '\n' + (opts.extraCode || ''),
    cjsContext(context)
  )
  const jState: any = { places: {} }
  const session: any = {
    bot,
    mcData: { blocksByName: { spawner: { id: 99 } } },
    journal: { state: jState, patch: (fn: any) => fn(jState), append: () => {} }
  }
  return { bot, session, context, mod: context.module.exports }
}

// ============================================================================
// W51-1: swLegs reserves tour time budget (up to 120s / 35%) when within 80 bl.
//        of fortress on a timed call (>=180s) instead of starving swTour!
//        (w50-l25-ne-run slot-2 seq 27 burned 328.9s/332s in swLegs with 0 tour hops)
// ============================================================================

test('W123: an interrupted covered approach tries both flanks from the same spot, then resets after moving', async () => {
  const f = makeFortressVm({
    pos: new Vec3(38, 51, 29),
    requireHook: (name, orig) => name.endsWith('/perception/eyes') ? { locate: () => [] } : orig(name),
    extraCode: `
      globalThis.goals = [];
      legTo = async (session, ctl, x, z) => {
        globalThis.goals.push([x, z]);
        ctl.aborted = true;
        return { ok: false, covered: true };
      };
      module.exports.approach = (session) => swLegs({ session, bot: fixtureBot, ctl: { aborted: false }, deadline: Infinity, legs: [] });
    `
  })
  f.session.journal.state.places['крепость (ад)'] = { x: 134, y: 66, z: 29, dimension: 'the_nether' }
  for (let n = 0; n < 3; n++) await f.mod.approach(f.session)
  f.bot.entity.position.x += 8
  await f.mod.approach(f.session)
  assert.deepEqual(Array.from(f.context.goals, p => Array.from(p as number[])), [[62, 29], [38, 53], [38, 5], [70, 29]])
})

test('W51-1: swLegs hands off to swTour with reserved budget instead of burning full deadline at <=80 bl.', async () => {
  let fakeNow = 1_000_000
  const deadline = fakeNow + 332_000
  const vmObj = makeFortressVm({
    pos: new Vec3(-9.5, 70, 47.5),
    requireHook: (name, orig) => {
      if (name === './perception/eyes' || name === '../perception/eyes') return { locate: () => [] }
      if (name === './game-clock' || name === '../game-clock') {
        return { now: () => fakeNow, setTimeout: (fn: any) => { fn(); return 0 } }
      }
      return orig(name)
    },
    extraCode: `
      globalThis.legCalls = 0;
      globalThis.tourCalls = 0;
      globalThis.tourRemainingMs = 0;
      legTo = async () => {
        globalThis.legCalls++;
        globalThis.advanceClock(60000);
        fixtureBot.entity.position = fixtureBot.entity.position.offset(-8, 0, -6);
        return { ok: true };
      };
      tour = async (_s, _c, opts) => {
        globalThis.tourCalls++;
        globalThis.tourRemainingMs = opts.deadline - globalThis.readClock();
        return { hops: [{ frontier: true }], explored: 2 };
      };
      module.exports.testToSpawnerBody = toSpawnerBody;
    `
  })
  vmObj.context.advanceClock = (ms: number) => { fakeNow += ms }
  vmObj.context.readClock = () => fakeNow
  vmObj.session.journal.state.places['крепость (ад)'] = { x: -67, y: 58, z: 21, dimension: 'the_nether' }

  await vmObj.mod.testToSpawnerBody(vmObj.session, { aborted: false }, { deadline })
  assert.ok(vmObj.context.legCalls >= 1 && vmObj.context.legCalls <= 4, `expected bounded swLegs, got ${vmObj.context.legCalls}`)
  assert.equal(vmObj.context.tourCalls, 1, 'swTour must run with reserved budget instead of being starved by swLegs')
  assert.ok(vmObj.context.tourRemainingMs >= 80_000, `expected >=80s left for swTour, got ${vmObj.context.tourRemainingMs}ms`)
})

// ============================================================================
// W51-2: tour() caps activeFrontier to 3 viewpoint steps in !advance mode even
//        when v.seenList is empty, then escalates to climbTo/legTo toward the
//        remembered fortress instead of shuffling 20 hops on a 16-bl. ledge!
//        (w50-l25-ne-run slot-2 seq 43/185: 40 hops stuck in 20-bl. patch)
// ============================================================================

test('W51-2: tour() caps activeFrontier at 4 steps in !advance mode when bricks are occluded and bridges/digs toward remembered fortress', async () => {
  const cells = new Map<string, string>()
  for (let x = -12; x <= 12; x++) {
    for (let z = -12; z <= 12; z++) cells.set(`${x},63,${z}`, 'netherrack')
  }
  const vmObj = makeFortressVm({
    pos: new Vec3(0.5, 64, 0.5),
    cells,
    env: {},
    extraCode: `
      globalThis.frontierSteps = 0;
      globalThis.climbCalls = [];
      look = () => ({ seen: 0, seenList: [] });
      keepBlocks = async () => null;
      spawnerHint = () => null;
      climbWalk = async (_s, _c, top) => {
        globalThis.frontierSteps++;
        fixtureBot.entity.position = top.offset(0.5, 1, 0.5);
        return { ok: true };
      };
      climbTo = async (_s, _c, to) => {
        globalThis.climbCalls.push({ x: to.x, y: to.y, z: to.z });
        fixtureBot.entity.position = new (require('vec3').Vec3)(to.x + 0.5, to.y + 1, to.z + 0.5);
        return { ok: true };
      };
      legTo = async () => ({ ok: true });
    `
  })
  vmObj.session.journal.state.places['крепость (ад)'] = { x: -45, y: 64, z: 0, dimension: 'the_nether' }

  const r = await vmObj.mod.tour(vmObj.session, { aborted: false }, { deadline: Infinity, hops: 7, pie: true, advance: false })
  assert.equal(vmObj.context.frontierSteps, 4, `expected activeFrontier capped at 4 steps, got ${vmObj.context.frontierSteps}`)
  assert.ok(vmObj.context.climbCalls.length >= 1, 'after 4 frontier steps, tour must escalate to climbTo toward remembered fortress')
  assert.equal(vmObj.context.climbCalls[0].x, -45, 'must target remembered fortress position')
  assert.ok(r.hops.some((h: any) => h.frontier), 'initial 4 frontier hops preserved')
})

// ============================================================================
// W51-3: tour() enables far-brick leap by default (ND_BLZ_SEEK2 unset) after 3
//        frontier hops and blacklists unreachable far bricks in badPicks so it
//        tries the next visible fortress wing instead of repeating the same one.
// ============================================================================

test('W51-3: tour() takes far-brick leap after 3 frontier hops by default and blacklists unreachable far bricks', async () => {
  const cells = new Map<string, string>()
  for (let x = -10; x <= 10; x++) {
    for (let z = -3; z <= 3; z++) cells.set(`${x},63,${z}`, 'netherrack')
  }
  const vmObj = makeFortressVm({
    pos: new Vec3(0.5, 64, 0.5),
    cells,
    env: {}, // ND_BLZ_SEEK2 unset
    extraCode: `
      const Vec3C = require('vec3');
      globalThis.farTargets = [];
      look = () => ({
        seen: 2,
        seenList: [new Vec3C(40, 64, 0), new Vec3C(-35, 64, 0)]
      });
      keepBlocks = async () => null;
      spawnerHint = () => null;
      climbWalk = async (_s, _c, top) => {
        fixtureBot.entity.position = top.offset(0.5, 1, 0.5);
        return { ok: true };
      };
      climbTo = async (_s, _c, to) => {
        globalThis.farTargets.push(to.x);
        if (to.x === 40) return { ok: false, error: 'chasm' };
        fixtureBot.entity.position = to.offset(0.5, 1, 0.5);
        return { ok: true };
      };
      legTo = async (_s, _c, tx) => ({ ok: false, error: 'blocked ' + tx });
    `
  })
  vmObj.session.journal.state.places['портал (ад)'] = { x: 0, y: 64, z: 0, dimension: 'the_nether' }

  const r = await vmObj.mod.tour(vmObj.session, { aborted: false }, { deadline: Infinity, hops: 8, pie: true, advance: false })
  assert.ok(r.hops.some((h: any) => h.far), 'must trigger far-brick leap by default after 4 frontier steps')
  assert.ok(vmObj.context.farTargets.includes(40), 'first tries farthest brick from portal (x=40)')
  assert.ok(vmObj.context.farTargets.includes(-35), 'after blacklisting unreachable x=40, switches to next far brick (x=-35)')
})

test('W106/s25: a sideways climb at z=31 does not justify another dig toward the same span at z=94', async () => {
  const cells = new Map<string, string>()
  for (let x = -24; x <= -5; x++) cells.set(`${x},47,31`, 'netherrack')
  const f = makeFortressVm({
    pos: new Vec3(-17, 48, 31), cells, env: { ND_BLZ_SEEK2: '1' },
    extraCode: `
      const V = require('vec3').Vec3;
      look = () => ({ seen: 2, seenList: [new V(-13, 54, 94), new V(-17, 54, 94)] });
      keepBlocks = async () => null;
      spawnerHint = () => null;
      climbTo = async () => {
        fixtureBot.entity.position = new V(-13, 50, 31);
        return { ok: false, error: 'cannot place floor' };
      };
      climbWalk = async (_s, _c, top) => {
        fixtureBot.entity.position = top.offset(.5, 1, .5);
        return { ok: true };
      };
    `
  })
  f.session.journal.state.places['портал (ад)'] = { x: -40, y: 64, z: 0, dimension: 'the_nether' }
  const r = await f.mod.tour(f.session, { aborted: false }, { deadline: Infinity, hops: 2, pie: true })
  assert.ok(r.hops[0].far && r.hops[0].moved >= 4 && r.hops[0].gain < 2)
  assert.ok(r.hops[1].frontier && r.hops[1].ok, 'use a visible foothold before retrying the same span')
})

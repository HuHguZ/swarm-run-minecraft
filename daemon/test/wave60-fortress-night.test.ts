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
import { bodySource, declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'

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
    entity: { position: (opts.pos || new Vec3(7.5, 70, 78.5)).clone(), height: 1.8, eyeHeight: 1.62 },
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 2, durabilityUsed: 0 }] },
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
// W60-1: tour() yields activeFrontier when still >= 2 (BEFORE still >= 3
//        aborts the whole tour with 0 movement!) so climbTo/legTo breaks out
//        toward the remembered fortress! (w59-l25-ne-run slot-2: 4x 4-hop 0-move)
// ============================================================================

test('W60-1: tour() yields stalled activeFrontier at still>=2 and escalates to climbTo/legTo before still>=3 kills tour', async () => {
  const cells = new Map<string, string>()
  for (let x = 5; x <= 10; x++) for (let z = 76; z <= 80; z++) cells.set(`${x},69,${z}`, 'netherrack')
  const vmObj = makeFortressVm({
    pos: new Vec3(7.5, 70, 78.5),
    cells,
    env: {},
    extraCode: `
      globalThis.frontierTries = 0;
      globalThis.escapeTargets = [];
      look = () => ({ seen: 0, seenList: [] });
      keepBlocks = async () => null;
      spawnerHint = () => null;
      climbWalk = async () => { globalThis.frontierTries++; return { ok: false, error: 'noPath' }; };
      climbTo = async (_s, _c, to) => {
        if (to.x !== -67) return { ok: false, error: 'blocked ledge' };
        globalThis.escapeTargets.push({ x: to.x, y: to.y, z: to.z });
        fixtureBot.entity.position = new (require('vec3').Vec3)(to.x + 0.5, to.y + 1, to.z + 0.5);
        return { ok: true };
      };
      legTo = async () => ({ ok: true });
    `
  })
  vmObj.session.journal.state.places['крепость (ад)'] = { x: -67, y: 41, z: 35, dimension: 'the_nether' }

  const r = await vmObj.mod.tour(vmObj.session, { aborted: false }, { deadline: Infinity, hops: 5, pie: true, advance: false })
  const frontierHops = r.hops.filter((h: any) => h.frontier).length
  assert.equal(frontierHops, 2, `expected activeFrontier to yield at still>=2 (2 frontier hops), got ${frontierHops}`)
  assert.ok(vmObj.context.escapeTargets.length >= 1, 'must escalate to climbTo toward remembered fortress instead of aborting on still>=3')
  assert.equal(vmObj.context.escapeTargets[0].x, -67)
  assert.equal(r.hops.some((h: any) => h.stuck), false, 'must NOT die on stuck:true after breaking out')
})

// ============================================================================
// W60-2: legTo with preserveIron:false (spawner/fortress legs) does NOT stay
//        paralyzed by _ndCoverStall on a boxed cell, falling through to open
//        walkLeg/bore while preserving default preserveIron:true stall contract!
// ============================================================================

test('W60-2: legTo(preserveIron:false) bypasses _ndCoverStall paralysis and falls through to walkLeg/bore', async () => {
  const file = path.resolve(__dirname, '../src/fortress.ts')
  const native = createRequire(file)
  let walkCalled = 0
  let boreCalled = 0
  const bot: any = {
    game: { dimension: 'the_nether' },
    health: 20,
    entity: { position: new Vec3(7.5, 70, 78.5) },
    inventory: { slots: [], items: () => [{ name: 'stone_pickaxe', count: 2 }] },
    _ndCoverStall: { key: '7,70,78', n: 2 }
  }
  const req = (name: string) => {
    if (name === './nether' || name === '../nether') {
      return {
        guarded: async (_s: any, _c: any, fn: any) => fn(_c),
        bore: async () => { boreCalled++; return { ok: true, moved: 12, dug: 24 } }
      }
    }
    if (name === './bastion/take-gold-block' || name === '../bastion/take-gold-block') return { goldWorn: () => false }
    if (name === './perception/eyes' || name === '../perception/eyes') return { entities: () => [] }
    if (name === './perception/senses' || name === '../perception/senses') return { heard: () => [] }
    return native(name)
  }
  const context: any = {
    module: { exports: {} },
    require: req,
    console: { log () {} },
    process: { env: { ND_GRAPH2_COVER_STALL: '1', ND_NE_COVER: '1' } }
  }
  vm.runInNewContext(
    transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code + '\n' +
    'walkLeg = async () => { globalThis.wCalls++; return { ok: false, error: "blocked" }; }; module.exports.testLegTo = legTo;',
    cjsContext(context)
  )
  context.wCalls = 0
  const session: any = { bot, mcData: {}, journal: { state: { places: {} } } }

  // preserveIron:false (spawner approach) -> bypasses _ndCoverStall and runs walkLeg + bore!
  const r = await context.module.exports.testLegTo(session, { aborted: false }, -17, 78, Date.now() + 60000, { preserveIron: false })
  walkCalled = context.wCalls
  assert.equal(r.ok, true, 'spawner legTo must break out of _ndCoverStall via walkLeg/bore')
  assert.equal(walkCalled, 1)
  assert.equal(boreCalled, 1)
})

// ============================================================================
// W60-3: tour() jumps early to a visible fortress (>=6 seen bricks, >=20 bl.)
//        after 1 frontier step instead of burning 3-4 hops shuffling on netherrack.
// ============================================================================

test('W60-3: tour() triggers early far-brick leap after 1 frontier step when >=6 bricks visible >=20 bl. away', async () => {
  const cells = new Map<string, string>()
  for (let x = -5; x <= 5; x++) for (let z = -3; z <= 3; z++) cells.set(`${x},63,${z}`, 'netherrack')
  const vmObj = makeFortressVm({
    pos: new Vec3(0.5, 64, 0.5),
    cells,
    env: {},
    extraCode: `
      const Vec3C = require('vec3');
      globalThis.frontierCount = 0;
      globalThis.farTargets = [];
      look = () => ({
        seen: 8,
        seenList: [
          new Vec3C(0, 52, 28), new Vec3C(1, 52, 28), new Vec3C(2, 52, 28),
          new Vec3C(0, 52, 30), new Vec3C(1, 52, 30), new Vec3C(2, 52, 30)
        ]
      });
      keepBlocks = async () => null;
      spawnerHint = () => null;
      climbWalk = async (_s, _c, top) => {
        globalThis.frontierCount++;
        fixtureBot.entity.position = top.offset(0.5, 1, 0.5);
        return { ok: true };
      };
      climbTo = async (_s, _c, to) => {
        globalThis.farTargets.push(to.z);
        fixtureBot.entity.position = to.offset(0.5, 1, 0.5);
        return { ok: true };
      };
      legTo = async () => ({ ok: true });
    `
  })
  vmObj.session.journal.state.places['портал (ад)'] = { x: 0, y: 64, z: -20, dimension: 'the_nether' }

  const r = await vmObj.mod.tour(vmObj.session, { aborted: false }, { deadline: Infinity, hops: 2, pie: true, advance: false })
  assert.equal(vmObj.context.frontierCount, 1, 'should only take 1 frontier step before leaping to visible fortress')
  assert.ok(r.hops.some((h: any) => h.far), 'must leap to far fortress brick on hop 1')
  assert.ok(vmObj.context.farTargets.includes(30))
})

// ============================================================================
// W60-4 (P0 #2 — w59-l25-ne-run slot-3: 2,845 lines / 900x zero-ms spin):
//        loopNight throttles repeated 0-ms zero-progress nightWorkStep returns
//        with a clean 15s wait instead of spinning 900x/min!
// ============================================================================

test('W60-4: loopNight throttles repeated 0-ms zero-progress nightWorkStep spin with 15s wait', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'tryNightSurface', 'loopNight')
  const waits: number[] = []
  let nowMs = 100_000
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    nightHeld: true,
    nightWorkEnabled: true,
    lavaSourceKnown: false,
    skyLavaSeen: null,
    knownWater: null,
    nightDigAt: 0,
    nightCastAt: 0,
    nightEnterAt: 0,
    nightWaterAt: 0,
    nightDeepAt: 0,
    nightIronEmpty: 0,
    nightKitEmpty: 0,
    nightLooked: new Set(),
    nightSurfaceStall: null,
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    PICK_STONE: /_pickaxe$/,
    known: { portal: { x: 22, y: 61, z: 12 } },
    state: { playPolicy: { mode: 'speedrun' }, pos: { x: 75, y: 61, z: 12 }, health: 20, food: 20, inventory: { cooked_mutton: 5 } },
    sit: { night: true, surface: true, inWater: false, buried: false, foes: 0, work: { sealed: true, walls: 4 } },
    gameClock: { now: () => nowMs },
    dim: () => 'overworld',
    have: () => 5,
    todNow: () => 15000,
    lighter: () => true,
    portalFar: () => 53,
    portalBuckets: () => 1,
    nightHold: () => true,
    nightDigWood: () => false,
    nightWorkHere: () => false,
    nightWorkStep: async () => ({ progress: false }), // simulates enterNether returning immediately on nightSurfaceFar!
    castNear: () => false,
    near3: () => false,
    READY: { nether: () => true },
    setStage: () => {},
    setNightHeld: () => {},
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    act: async (m: string, p: any = {}) => {
      if (m === 'wait') { waits.push(p.seconds); nowMs += (p.seconds || 0) * 1000 }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopNight = loopNight;`, ctx)

  const loop = { lastProgressAt: 0 }
  // 1st 0-ms noop: streak=1, no wait yet
  await ctx.loopNight(loop)
  assert.equal(waits.length, 0)
  // 2nd 0-ms noop: streak=2 -> throttles with 15s wait!
  await ctx.loopNight(loop)
  assert.deepEqual(waits, [15], '2nd consecutive 0-ms zero-progress nightWorkStep must throttle with wait 15s')
  // 3rd 0-ms noop: throttles with another 15s wait!
  await ctx.loopNight(loop)
  assert.deepEqual(waits, [15, 15])
})

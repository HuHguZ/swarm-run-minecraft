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
// W50-1: Default tour() (ND_BLZ_SEEK2 unset!) runs deckLong bridge strides
//        (>=15 bl. toward F3 pie spawner) instead of 1-block-at-a-time deckLeg
//        DFS, and excludes nether_brick_fence from walkable deck floors.
// ============================================================================

test('W50-1: tour() takes long deckLong bridge stride by default (ND_BLZ_SEEK2 unset) and ignores nether_brick_fence as floor', async () => {
  const cells = new Map<string, string>()
  for (let x = -5; x <= 30; x++) {
    for (let z = -1; z <= 1; z++) cells.set(`${x},63,${z}`, 'nether_bricks')
    cells.set(`${x},63,2`, 'nether_brick_fence')
  }
  const calls: Vec3[] = []
  const { session, mod } = makeFortressVm({
    cells,
    env: {}, // ND_BLZ_SEEK2 intentionally UNSET (production ne-run/l3-fullrun default!)
    extraCode: `
      look = () => ({ seen: 10, seenList: [] });
      keepBlocks = async () => null;
      spawnerHint = () => ({ x: 80, z: 0, by: 'пирог', yaw: -90 });
      climbWalk = async (_s, _c, top) => { globalThis._w50Calls.push(top.clone()); fixtureBot.entity.position = top.offset(0.5, 1, 0.5); return { ok: true }; };
      climbTo = legTo = async () => ({ ok: false });
    `
  })
  ;(mod as any)
  const ctx = (session.bot as any)
  assert.ok(ctx)
  // attach collector
  const vm2 = makeFortressVm({
    cells,
    env: {},
    extraCode: `
      globalThis.moves = [];
      look = () => ({ seen: 10, seenList: [] });
      keepBlocks = async () => null;
      spawnerHint = () => ({ x: 80, z: 0, by: 'пирог', yaw: -90 });
      climbWalk = async (_s, _c, top) => { globalThis.moves.push(top.clone()); fixtureBot.entity.position = top.offset(0.5, 1, 0.5); return { ok: true }; };
      climbTo = legTo = async () => ({ ok: false });
    `
  })
  const r = await vm2.mod.tour(vm2.session, { aborted: false }, { deadline: Infinity, hops: 1, pie: true })
  assert.equal(vm2.context.moves.length, 1)
  assert.ok(vm2.context.moves[0].x >= 15, `expected long bridge stride >=15 bl. with ND_BLZ_SEEK2 unset, got x=${vm2.context.moves[0].x}`)
  assert.notEqual(vm2.context.moves[0].z, 2, 'must NEVER select nether_brick_fence as walkable floor')
  assert.ok(r.hops[0].deckLong, 'hop must use deckLong instead of 1-block deckLeg')
  void calls
})

// ============================================================================
// W50-2: spawnerHint preserves pieArcs all:true (spawner directly above/below)
//        and tour() descends safely when y>=72 instead of pillaring into roof!
// ============================================================================

test('W50-2: spawnerHint handles pieArcs all:true and tour() descends when y>=72 instead of pillaring into ceiling', async () => {
  let downCalls = 0
  let upCalls = 0
  const { session, mod } = makeFortressVm({
    pos: new Vec3(10.5, 76, 10.5),
    requireHook: (name, orig) => {
      if (name === './perception/senses' || name === '../perception/senses') {
        return { pieArcs: () => [{ from: -180, to: 180, center: null, max: 1, all: true }], heard: () => [] }
      }
      if (name === './endportal-descent' || name === '../endportal-descent') {
        return {
          stairStep: async (s: any) => {
            downCalls++
            s.bot.entity.position.y -= 2
            return { moved: true }
          }
        }
      }
      if (name === './build' || name === '../build') {
        return {
          towerUp: async () => { upCalls++; return { ok: true, placed: 4 } },
          digUp: async () => ({ dug: 0 })
        }
      }
      return orig(name)
    },
    extraCode: `
      look = () => ({ seen: 0, seenList: [] });
      keepBlocks = async () => null;
      climbWalk = climbTo = legTo = async () => ({ ok: false });
      module.exports.testSpawnerHint = spawnerHint;
    `
  })
  const h = mod.testSpawnerHint(session.bot)
  assert.ok(h, 'must NOT discard pieArcs all:true signal')
  assert.equal(h.vertical, true)
  assert.equal(h.by, 'пирог')

  const r = await mod.tour(session, { aborted: false }, { deadline: Infinity, hops: 1, pie: true })
  assert.ok(downCalls >= 1, 'at y=76 above fortress deck, vertical spawner hint must descend safely')
  assert.equal(upCalls, 0, 'must NOT pillar UP into Nether ceiling from y=76')
  assert.ok(r.hops.some((x: any) => x.vertical && x.down > 0))
})

// ============================================================================
// W50-3: Unreachable pick brick (w49/slot-1 at -12,65,41) is blacklisted so
//        tour() tries nearest reachable deck brick instead of stalling 3x!
// ============================================================================

test('W50-3: tour() blacklists unreachable far brick and steps onto nearest reachable bridge brick', async () => {
  const climbed: Vec3[] = []
  const { session, mod } = makeFortressVm({
    pos: new Vec3(0.5, 65, 0.5),
    env: { ND_FORTRESS_FRONTIER: '0' },
    extraCode: `
      globalThis.climbed = [];
      const farBad = new Vec3(40, 65, 0);
      const nearOk = new Vec3(8, 65, 0);
      look = () => ({ seen: 2, seenList: [nearOk, farBad] });
      keepBlocks = async () => null;
      spawnerHint = () => null;
      climbTo = async (_s, _c, top) => {
        globalThis.climbed.push(top.clone());
        if (top.x === 8) { fixtureBot.entity.position = top.offset(0.5, 1, 0.5); return { ok: true }; }
        return { ok: false, error: 'noPath across chasm' };
      };
      legTo = async () => ({ ok: false, error: 'blocked' });
    `
  })
  await mod.tour(session, { aborted: false }, { deadline: Infinity, hops: 2, pie: true })
  assert.ok(session._ndFortressBadPicks.set.has('(40, 65, 0)'), 'unreachable chasm brick must be blacklisted')
  assert.ok((session.bot.entity.position.x as number) >= 8, 'must climb onto nearest reachable deck brick after far brick fails')
  void climbed
})

// ============================================================================
// W50-4: Blaze 11..16 bl. away at hp>=16 with F3 pie spawner ahead gets 1
//        peek step to register the spawner; <=10 bl. still stops immediately!
// ============================================================================

test('W50-4: tour() takes 1 peek step for blaze at 13 bl. when hp=20 and F3 pie sees spawner, but stops immediately at <=10 bl.', async () => {
  let looks = 0
  const { session, mod } = makeFortressVm({
    pos: new Vec3(0.5, 65, 0.5),
    env: { ND_FORTRESS_FRONTIER: '0' },
    extraCode: `
      globalThis.lookCount = 0;
      look = () => {
        globalThis.lookCount++;
        if (globalThis.lookCount === 1) return { seen: 4, seenList: [new Vec3(12, 65, 0)], blazes: { seen: 1, nearest: 13 }, blazeList: [new Vec3(13, 66, 0)] };
        return { seen: 4, seenList: [new Vec3(12, 65, 0)], spawners: [{ x: 14, y: 66, z: 0, dist: 6 }], blazes: { seen: 1, nearest: 8 } };
      };
      keepBlocks = async () => null;
      spawnerHint = () => ({ x: 14, z: 0, by: 'пирог', yaw: -90 });
      climbTo = async (_s, _c, top) => { fixtureBot.entity.position = top.offset(0.5, 1, 0.5); return { ok: true }; };
      legTo = async () => ({ ok: true });
    `
  })
  const r = await mod.tour(session, { aborted: false }, { deadline: Infinity, hops: 3, pie: true })
  assert.ok(r.spawners && r.spawners.length === 1, '1 peek step toward F3 pie must discover and return the spawner!')
  void looks

  // At nearest=9 (<=10 bl.): must still hand over immediately to blaze combat!
  const vmClose = makeFortressVm({
    pos: new Vec3(0.5, 65, 0.5),
    env: { ND_FORTRESS_FRONTIER: '0' },
    extraCode: `
      look = () => ({ seen: 4, seenList: [], blazes: { seen: 1, nearest: 9 }, blazeList: [new Vec3(9, 66, 0)] });
      keepBlocks = async () => null;
      spawnerHint = () => ({ x: 10, z: 0, by: 'пирог', yaw: -90 });
      climbTo = legTo = async () => { throw new Error('must not step when blaze <=10 bl.'); };
    `
  })
  const rClose = await vmClose.mod.tour(vmClose.session, { aborted: false }, { deadline: Infinity, hops: 3, pie: true })
  assert.ok(rClose.hops.some((h: any) => h.handover), 'blaze <=10 bl. must hand over immediately without stepping')
})

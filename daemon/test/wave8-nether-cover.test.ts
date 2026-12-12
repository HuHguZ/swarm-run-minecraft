'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'
import * as SL from '../src/sealed'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : local(id), mod, full, path.dirname(full))
  return mod.exports
}

test('W8-1a: sealed.plan uses weighted A* (fast, low nodes) and respects strict maxNodes / maxMs bounds', async () => {
  // 20-block solid netherrack corridor with own pocket at (0,60,0).
  const own = new Set([SL.key(0, 60, 0), SL.key(0, 61, 0)])
  const cls = (x: number, y: number, z: number) => own.has(SL.key(x, y, z)) ? SL.AIR : SL.SOLID
  const t0 = Date.now()
  const ok = await SL.plan({
    cls, dig: () => 0.15, own,
    starts: [{ x: 0, y: 60, z: 0, g: 0 }],
    goal: (x: number, y: number, z: number) => x === 20 && y === 60 && z === 0,
    h: (x: number, y: number, z: number) => Math.abs(20 - x) + Math.abs(60 - y) + Math.abs(0 - z),
    box: { x0: -10, x1: 30, y0: 50, y1: 70, z0: -10, z1: 10 },
    maxNodes: 4000, maxMs: 250
  })
  const elapsed = Date.now() - t0
  assert.equal(ok.ok, true)
  assert.ok(ok.nodes < 1000, `weighted A* should expand <1000 nodes for 20-block path, got ${ok.nodes}`)
  assert.ok(elapsed < 250, `weighted A* should complete in <250ms, took ${elapsed}ms`)

  // Unreachable target must terminate cleanly within maxNodes=600.
  const bounded = await SL.plan({
    cls, dig: () => 0.15, own,
    starts: [{ x: 0, y: 60, z: 0, g: 0 }],
    goal: () => false,
    h: (x: number, y: number, z: number) => Math.abs(25 - x) + Math.abs(60 - y) + Math.abs(0 - z),
    box: { x0: -10, x1: 30, y0: 50, y1: 70, z0: -10, z1: 10 },
    maxNodes: 600, maxMs: 250
  })
  assert.equal(bounded.ok, false)
  assert.ok(bounded.nodes <= 600, `expected nodes <= 600, got ${bounded.nodes}`)
})

test('W8-1b: bastion sealed-gold sgRoute bounds SL.plan (<=4000 nodes, <=250ms) and stops after <=4 pocket bubble stops instead of 142× loop', async () => {
  const pos = new Vec3(13, 75, 53)
  const planCalls: any[] = []
  let execCount = 0
  const mod = loadModuleWithMocks('daemon/src/bastion/sealed-gold/route.ts', {
    '../take-gold-block': {
      log() {}, sleep: async () => {}, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
      mobs: () => [], goals: { GoalBlock: class {} }, gameClock: { now: () => 1000, wall: { now: () => 1000 } },
      angerSet: () => [], Vec3
    },
    '../booth-trade': { walkUnlessBrute: async () => ({ ok: true }) },
    '../defense': { burrow: async () => ({ ok: false }), sealBody: async () => ({}), hunker: async () => ({}) },
    './state': { routeRetryAt: (ms: number) => 1000 + ms },
    '../../nether-cover': { blind: () => false },
    '../../sealed': {
      ...SL,
      worldView: () => ({ cls: () => SL.SOLID, dig: () => 0.15 }),
      bodyCells: () => [pos.floored(), pos.floored().offset(0, 1, 0)],
      fillerCount: () => 64,
      plan: async (o: any) => {
        planCalls.push({ maxNodes: o.maxNodes, maxMs: o.maxMs })
        return { ok: true, start: { x: 13, y: 75, z: 53 }, cost: 10, nodes: 120, path: [{ kind: 'flat', to: { x: 14, y: 75, z: 53 }, clear: [{ x: 14, y: 75, z: 53 }] }] }
      },
      execute: async () => {
        execCount++
        // Distinct opening cell inside the same 3-block pocket (Slot 1 exact pattern).
        return { ok: false, done: 1, why: `новый проём после вскрытия у 13,76,${50 + execCount}; закладка да` }
      }
    }
  })

  const own = new Set([SL.key(13, 75, 53), SL.key(13, 76, 53)])
  const S: any = { own, exposed: false, plans: 0, planMs: 0, walks: 0, fails: [], dug: 0, honest: false }
  const st: any = { skip: new Map(), pred: new Map(), sealedState: S, breach: false }
  const sg: any = {
    bot: { entity: { position: pos, onGround: true }, inventory: { items: () => [{ name: 'netherrack', count: 64 }] } },
    session: {}, ctl: { aborted: false }, st, S, SL: { ...SL, worldView: () => ({ cls: () => SL.SOLID, dig: () => 0.15 }), bodyCells: () => [pos.floored(), pos.floored().offset(0, 1, 0)], fillerCount: () => 64,
      plan: async (o: any) => { planCalls.push({ maxNodes: o.maxNodes, maxMs: o.maxMs }); return { ok: true, start: { x: 13, y: 75, z: 53 }, cost: 10, nodes: 120, path: [{ kind: 'flat', to: { x: 14, y: 75, z: 53 }, clear: [{ x: 14, y: 75, z: 53 }] }] } },
      execute: async () => { execCount++; return { ok: false, done: 1, why: `новый проём после вскрытия у 13,76,${50 + execCount}; закладка да` } } },
    noPlan: 0
  }
  const tk: any = { tg: [{ k: '31,52,35', pos: new Vec3(31, 52, 35) }], minRank: 0 }

  let turn: any = 'next'
  let rounds = 0
  while (turn === 'next' && rounds < 20) {
    rounds++
    turn = await mod.sgRoute(sg, tk)
    const opening = `13,76,${50 + rounds}`
    assert.ok(S.badFloors?.has(opening), 'the next planner must see the newly exposed space as air')
    assert.ok(!S.badDigs?.has(opening), 'an opening cannot serve as a solid wall or floor')
  }
  assert.equal(turn, 'stop', 'sgRoute must stop cleanly on pocket bubble oscillation')
  assert.ok(rounds <= 4, `expected <=4 pocket replans before stopping, got ${rounds}`)
  assert.ok(planCalls.every(c => c.maxNodes <= 4000 && c.maxMs <= 250), `expected bounded maxNodes<=4000 & maxMs<=250, got ${JSON.stringify(planCalls)}`)
  assert.ok(st.skip.has('31,52,35'), 'blocked target must be deferred in st.skip')
})

test('W128/s29: planned gold tunnel retries the opening on failed descent, unplanned detour requires actual progress', async () => {
  for (const { planned, drop, dx, progress } of [
    { planned: true, drop: 0, dx: 0, progress: false },
    { planned: true, drop: 1, dx: 0, progress: true },
    { planned: true, drop: 18, dx: 0, progress: false }, // Fell to Y31 below the bore floor.
    { planned: false, drop: 0, dx: 2, progress: true },
    { planned: false, drop: 0, dx: -2, progress: false }
  ]) {
    const pos = new Vec3(100, 50, 33)
    const gold = new Vec3(134, 35, 43)
    const S: any = {
      own: new Set([SL.keyV(pos)]), honest: true, deadline: 100000, plans: 0, planMs: 0, moves: 0, fills: 0, dug: 0, fails: [],
      infoStops: 15, infoBubble: { x: 100, y: 49, z: 33, bestDist: 38, count: 3 }
    }
    const st = { sealedState: S, breach: planned, pred: new Map(), skip: new Map() }
    let bore: any
    const route = loadModuleWithMocks('daemon/src/bastion/sealed-gold/route.ts', {
      '../take-gold-block': { log() {}, xyz: (p: any) => p, mobs: () => [], gameClock: { now: () => 1000, wall: { now: () => 1000 } }, Vec3 },
      '../booth-trade': {}, '../defense': {}, './state': { routeRetryAt: (ms: number) => ms },
      '../../sealed': { worldView: () => ({ cls: () => SL.SOLID, dig: () => 0.15 }) },
      '../../nether-cover': {
        blind: () => false,
        closedBore: async (_s, _c, _target, options) => {
          bore = options
          if (options.maxSteps) pos.x += dx
          pos.y -= drop
          return { moved: options.maxSteps ? 19 : 1, down: drop }
        }
      }
    })
    const sg = {
      bot: { entity: { position: pos, onGround: true } }, ctl: {}, session: {}, st, S, noPlan: 0,
      SL: {
        ...SL, bodyCells: () => [pos.floored()], fillerCount: () => 64, exposure: () => [],
        plan: async () => ({ ok: planned, start: pos.clone(), path: [{ to: gold.offset(-1, 0, 0), clear: [] }] }),
        execute: async () => {
          pos.y = 49
          return { ok: false, done: 1, why: 'новый проём после вскрытия у 101,49,33; закладка да' }
        }
      }
    }
    assert.equal(await route.sgRoute(sg, { tg: [{ k: SL.keyV(gold), pos: gold }], minRank: 0 }), 'next')
    if (planned) {
      assert.equal(!!S.forceBreach, !progress)
      assert.equal(bore.maxSteps, 0)
      assert.equal(bore.descendFirst, 11, 'use height after tunnel execution')
      assert.equal(S.infoStops, progress ? 12 : 16)
      assert.equal(st.skip.size, 0)
    } else {
      assert.equal(bore.maxSteps, 18)
      assert.equal(sg.noPlan, progress ? 0 : 1)
    }
  }
})

test('W8-1c: nether-cover.coveredTo detects 4-block bubble oscillation and returns { stalled: true }', async () => {
  const pos = new Vec3(13, 75, 53)
  let step = 0
  const bot: any = { entity: { position: pos, onGround: true }, health: 20 }
  // Patch closedBore inside a fresh module instance by oscillating 1 block back and forth in a 2-block pocket.
  const full = path.join(REPO_ROOT, 'daemon/src/nether-cover.ts')
  const local = createRequire(full)
  let src = fs.readFileSync(full, 'utf8')
  src = src.replace('async function closedBore (', 'async function _origClosedBore (')
  src += `\nasync function closedBore (session) { const p = session.bot.entity.position; p.x = (p.x === 13 ? 14 : 13); return { ok: false, moved: 1, dug: 2, placed: 2, why: 'устье' } }\n`
  const code = transformSync(src, { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => id === './game-clock' ? { now: () => step++ * 1000 } : id === './movement' ? { sleep: async () => {}, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }) } : id === './endportal-descent' ? { SPIRAL: [[1,0]] } : id === './lava-nav' ? {} : local(id), mod, full, path.dirname(full))

  const res = await mod.exports.coveredTo({ bot }, { aborted: false }, { x: 31, y: 52, z: 35 }, { deadline: 600000, radius: 2 })
  assert.equal(res.ok, false)
  assert.equal(res.stalled, true)
  assert.ok(res.segs <= 4, `expected <=4 oscillating segments before stall exit, got ${res.segs}`)
  // W95: X/Z inside receipt radius, observed bastion floor still 33 blocks above.
  const upstairs = { x: 14, y: 108, z: 54 }
  const precise = await mod.exports.coveredTo({ bot }, { aborted: false }, upstairs, { deadline: 600000, radius: 20, matchY: true })
  assert.equal(precise.ok, false)
  assert.equal(precise.stalled, true)
  const search = await mod.exports.coveredTo({ bot }, { aborted: false }, { x: 14, z: 54 }, { deadline: 600000, radius: 20 })
  assert.equal(search.ok, true)
})

test('W8-2b: fortress/legs legTo uses open walk when pickBudget < 260 and no piglins/brutes near, preserving closed cover near piglins or high pick budget', async () => {
  const calls: string[] = []
  let seen: any[] = []
  let picks = 200
  const mod = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
    '../game-clock': { now: () => 0, setTimeout: (fn: any) => fn() },
    '../movement': { travelXZ: async () => ({ ok: true }), gotoPath: async () => ({ ok: true }) },
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
    './look': { log() {}, bastionNear: () => false },
    '../nether': { guarded: async () => { calls.push('walk'); return { ok: true } }, bore: async () => { calls.push('bore'); return { ok: true } } },
    '../nether-cover': { closedBore: async () => { calls.push('cover'); return { ok: true, moved: 16, dug: 32 } } },
    '../bastion/take-gold-block': { goldWorn: () => false, armGold: async () => false },
    '../perception/eyes': { entities: () => seen },
    '../perception/senses': { heard: () => [] },
    '../perception': { biomeName: () => 'nether_wastes' },
    '../tunnel': { lowUses: () => picks, pickBudget: () => ({ total: picks }), makeToolFilter: () => () => true, restockPicks: async () => 0 }
  })

  const session: any = { bot: { entity: { position: new Vec3(0, 70, 0) }, inventory: { items: () => [] } }, journal: { state: {} } }
  const old = process.env.ND_GRAPH2_OPEN_WALK
  delete process.env.ND_GRAPH2_OPEN_WALK
  try {
    // Low pickaxe budget (<260) in clear nether_wastes -> open walk saves remaining picks!
    calls.length = 0; picks = 200; seen = []
    await mod.legTo(session, { aborted: false }, 16, 0, 60000)
    assert.deepEqual(calls, ['walk'], 'must walk open when pickBudget < 260 and no threats near')

    // Piglin spotted within 24 blocks -> switches back to closed cover immediately!
    calls.length = 0; picks = 200; seen = [{ seen: true, name: 'piglin', dist: 12 }]
    await mod.legTo(session, { aborted: false }, 16, 0, 60000)
    assert.deepEqual(calls, ['cover'], 'must use closed cover when piglin is nearby even with low picks')

    // High pickaxe budget (>=260) with flag unset -> preserves existing closed cover!
    calls.length = 0; picks = 500; seen = []
    await mod.legTo(session, { aborted: false }, 16, 0, 60000)
    assert.deepEqual(calls, ['cover'], 'must preserve closed cover when pickBudget >= 260 and ND_GRAPH2_OPEN_WALK unset')
  } finally {
    if (old === undefined) delete process.env.ND_GRAPH2_OPEN_WALK
    else process.env.ND_GRAPH2_OPEN_WALK = old
  }
})

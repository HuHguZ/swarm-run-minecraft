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
import { speedrunRegistry } from '../src/core/speedrun'
import { fact, type WorldState } from '../src/core/world-state'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distRel = relPath.replace(/\.ts$/, '.js')
  const distFull = path.join(REPO_ROOT, 'dist', distRel)
  const distLocal = fs.existsSync(distFull) ? createRequire(distFull) : null
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch (e) {
      if (distLocal) return distLocal(id)
      throw e
    }
  }, mod, full, path.dirname(full))
  return mod.exports
}

// ---------------------------------------------------------------------------
// 1. W16-1a: sgRoute blocks open-air Bastion breach when hoglin/zoglin/brute
//    is visible within 12 bl., calling hunker/sealBody BEFORE SL.execute
// ---------------------------------------------------------------------------
test('W16-1a: sgRoute seals/hunkers before SL.execute when a Hoglin is visible within 12 bl. on open-air Bastion entry', async () => {
  const SL = loadModuleWithMocks('daemon/src/sealed.ts', {
    './game-clock': { now: () => 20_000, wall: { now: () => 20_000 }, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} }
  })

  const goldPos = new Vec3(28, 37, 41)
  const blockAt = (p: any) => {
    const f = p.floored ? p.floored() : p
    if (f.equals(goldPos)) return { name: 'gold_block', boundingBox: 'block', position: f, diggable: true }
    if (f.y <= 36) return { name: 'netherrack', boundingBox: 'block', position: f, diggable: true }
    if (f.x >= 25 && f.y <= 41) return { name: 'polished_blackstone_bricks', boundingBox: 'block', position: f, diggable: true }
    return { name: 'air', boundingBox: 'empty', position: f, diggable: false }
  }

  let executeCalls = 0
  let hunkerCalls = 0
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(24.5, 37, 41.5), onGround: true },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'cobblestone', count: 64 }] },
    blockAt,
    entities: { 77: { id: 77, name: 'hoglin', position: new Vec3(24.5, 37, 46.5) } }
  }

  const wrappedSL = {
    ...SL,
    reachCells: () => [{ x: 24, y: 37, z: 41, d: 0 }],
    exposure: () => [],
    execute: async () => { executeCalls++; return { ok: true, done: 1 } }
  }

  const route = loadModuleWithMocks('daemon/src/bastion/sealed-gold/route.ts', {
    '../take-gold-block': {
      log () {}, sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }),
      mobs: () => [], goals: { GoalBlock: function (this: any, x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z } },
      gameClock: { now: () => 20_000, wall: { now: () => 20_000 } }, angerSet: () => [], Vec3
    },
    '../booth-trade': { walkUnlessBrute: async () => ({ ok: true }) },
    '../defense': {
      burrow: async () => ({ ok: false, why: 'test' }),
      sealBody: async () => {},
      hunker: async () => { hunkerCalls++; return true }
    },
    './state': { routeRetryAt: (ms: number) => 20_000 + ms },
    '../../nether-cover': { blind: () => false },
    '../../sealed': wrappedSL,
    '../../perception/eyes': {
      entities: () => [{ id: 77, name: 'hoglin', seen: true, dist: 5.0, pos: new Vec3(24.5, 37, 46.5) }]
    }
  })

  const sg: any = {
    session: { bot },
    ctl: { aborted: false },
    bot,
    SL: wrappedSL,
    st: { breach: true, pred: new Map(), skip: new Map(), goldless: false },
    S: { own: new Set<string>(), exposed: true, plans: 0, planMs: 0, walks: 0, fails: [], dug: 0, honest: false },
    noPlan: 0,
    noPath: 0
  }
  const tk: any = { tg: [{ pos: goldPos, k: SL.keyV(goldPos), chest: false, rank: 1 }], minRank: 1 }

  const out = await route.sgRoute(sg, tk)
  assert.equal(out, 'next', 'sgRoute must defer breach and hunker instead of executing step 0 into a visible Hoglin')
  assert.equal(hunkerCalls, 1, 'must call hunker() when visible Hoglin <= 12 bl. on open-air Bastion entry')
  assert.equal(executeCalls, 0, 'SL.execute must NOT run while Hoglin is within 12 bl. in open air')
})

// ---------------------------------------------------------------------------
// 2. W16-2a: speedrun planner prices ReturnHomeForSupply proactively when
//    pick swings <= 60 (not craftable) OR starving (food===0 && hunger<=10)
// ---------------------------------------------------------------------------
test('W16-2a: speedrun planner makes ReturnHomeForSupply eligible & prices FindFortress/FindBastions steeply on <=60 swings or starving', () => {
  const registry = speedrunRegistry()
  const retHome = registry.get('ReturnHomeForSupply')!
  const findFort = registry.get('FindFortress')!
  const findBast = registry.get('FindBastions')!

  const mkState = (over: Partial<WorldState>): WorldState => ({
    dimension: 'the_nether',
    alive: true,
    health: 20,
    hunger: 18,
    position: { x: 40, y: 60, z: 20 },
    inventory: {},
    resources: {},
    facts: {},
    elapsedMs: 0,
    structureSearchMs: 0,
    threatLevel: 0,
    revision: 0,
    retryContext: '',
    ...over
  })

  // State A: Low pickaxe durability (50 swings left, cannot craft pick locally), portal known, healthy & fed.
  const lowPickState = mkState({
    inventory: { stone_pickaxe: 1, cooked_beef: 4 },
    resources: { food: 4, stone_tool: 1 },
    facts: {
      nether_portal: fact(true, 'observed', 1),
      nether_tools_ready: fact(true, 'observed', 1),
      nether_pick_swings: fact(50, 'observed', 1)
    }
  })

  // Healthy baseline (260 swings, fed) for comparison.
  const healthyState = mkState({
    inventory: { stone_pickaxe: 2, cooked_beef: 4 },
    resources: { food: 4, stone_tool: 2 },
    facts: {
      nether_portal: fact(true, 'observed', 1),
      nether_tools_ready: fact(true, 'observed', 1),
      nether_pick_swings: fact(260, 'observed', 1)
    }
  })

  // State B: Starving (food=0, hunger=8), plenty of picks.
  const starvingState = mkState({
    health: 18,
    hunger: 8,
    inventory: { stone_pickaxe: 2 },
    resources: { food: 0, stone_tool: 2 },
    facts: {
      nether_portal: fact(true, 'observed', 1),
      nether_tools_ready: fact(true, 'observed', 1),
      nether_pick_swings: fact(260, 'observed', 1)
    }
  })

  assert.equal(retHome.preconditions(lowPickState), true, 'ReturnHomeForSupply must be eligible at <=60 swings without craftable pick')
  assert.equal(retHome.preconditions(starvingState), true, 'ReturnHomeForSupply must be eligible when food===0 && hunger<=10')
  assert.ok(findFort.estimateCost(lowPickState) >= findFort.estimateCost(healthyState) + 400 * 20,
    'FindFortress must carry steep proactive low-pick surcharge at <=60 swings')
  assert.ok(findBast.estimateCost(starvingState) >= findBast.estimateCost(healthyState) + 450 * 20,
    'FindBastions must carry steep proactive starving surcharge when food===0 && hunger<=10')
  assert.ok(findFort.estimateRisk(lowPickState) > findFort.estimateRisk(healthyState) + 0.10,
    'FindFortress risk must increase steeply at <=60 swings')
  assert.ok(findBast.estimateRisk(starvingState) > findBast.estimateRisk(healthyState) + 0.10,
    'FindBastions risk must increase steeply when starving')
})

// ---------------------------------------------------------------------------
// 3. W16-2b: sweep triggers breakoutFromEnclosed on "2 отрезка в толще" in
//    BOTH ring search (high=true) and enclosed regional stripes (high=false)
// ---------------------------------------------------------------------------
test('W16-2b: sweep runs breakoutFromEnclosed on "2 отрезка в толще" during ring search and continues into open cavity', async () => {
  let nowMs = 3_000_000
  let boreBreakouts = 0
  let openNow = false
  let legCalls = 0
  const bot: any = {
    entity: { position: new Vec3(10, 62, 10), height: 1.8, eyeHeight: 1.62 },
    inventory: { items: () => [] },
    blockAt: () => ({ name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }),
    pathfinder: { setGoal () {} }
  }

  const session: any = {
    bot,
    mcData: {},
    journal: {
      state: {
        places: { 'портал в Ад (ад)': { x: 0, y: 64, z: 0, dimension: 'the_nether' } },
        fortressSearch: {
          world: 'the_nether',
          origin: { x: 0, z: 0 },
          region: [0, 0],
          done: [],
          wps: [{ x: 100, z: 100 }],
          i: 0,
          rings: {
            axes: false,
            i: 0,
            wps: [{ x: 100, z: 0, R: 100 }]
          }
        }
      },
      patch: (fn: (s: any) => void) => { fn(session.journal.state) }
    }
  }

  const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
    '../game-clock': { now: () => nowMs, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
    '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
    '../worlds': { worldOf: () => 'the_nether', portalKey: () => 'портал в Ад (ад)', worldOfRecord: () => 'the_nether' },
    '../blaze/potions': { drinkable: () => false },
    '../nether': {
      bore: async () => {
        boreBreakouts++
        bot.entity.position = bot.entity.position.offset(10, 0, 0)
        openNow = true
        return { ok: true, moved: 10 }
      }
    },
    '../endportal-descent': { stairStep: async () => ({ moved: false, k: 0 }) },
    '../nether-cover': { onNarrowLedge: () => false },
    '../cast': { hearLava: () => [] },
    './look': {
      PLACE: 'крепость Ада',
      DIRS: { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] },
      WORDS: { north: 'на север', south: 'на юг', east: 'на восток', west: 'на запад' },
      log () {},
      placeOf: (s: any, k: string) => s.journal.state.places[k] || null,
      BASTION_PLACE: 'бастион (ад)',
      BASTION_KEYS_ALL: ['бастион (ад)'],
      bastionSpentNear: () => false,
      highLook: async () => ({ up: 0, skipped: 'test' }),
      openDirections: () => openNow
        ? [{ clear: 14 }, { clear: 14 }, { clear: 14 }]
        : [{ clear: 1 }, { clear: 1 }, { clear: 1 }],
      rayClear: () => 0
    },
    './legs': {
      legTo: async () => {
        legCalls++
        nowMs += 2000
        // First 2 covered legs hit "2 отрезка в толще" in solid netherrack; after breakout, next glance sees fortress!
        if (!openNow) return { ok: true, covered: true }
        return { ok: true, covered: false }
      },
      keepBlocks: async () => {},
      goldOnTheWay: async () => false,
      woodOnTheWay: async () => false,
      stoneOnTheWay: async () => false,
      climbWalk: async () => ({ ok: false })
    }
  })

  const glance = async () => openNow ? { seen: 20, nearest: new Vec3(40, 62, 10), rayChecked: 20 } : { seen: 0, rayChecked: 0 }
  const res = await mod.sweep(session, { aborted: false, onAbort: [] }, { deadline: nowMs + 120_000, glance, legs: [], v: { seen: 0 }, high: true })
  assert.ok(boreBreakouts >= 1, `sweep ring search must trigger breakoutFromEnclosed on "2 отрезка в толще", boreBreakouts=${boreBreakouts}, legCalls=${legCalls}`)
  assert.ok(res.v.seen > 0, 'after breaking out into open Nether cavity, sweep must see and return the fortress')
})

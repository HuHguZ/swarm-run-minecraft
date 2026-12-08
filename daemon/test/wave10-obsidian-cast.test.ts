'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'

import { DEFAULTS, NETHER } from '../src/speedrun-defaults'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { applyCosts } from '../src/core/cost-model'
import { loadCosts } from '../src/environments/cost-data'
import { emptyWorld, fact, knows } from '../src/core/world-state'
import { worldFromObservation } from '../src/environments/mineflayer'
import { statementOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    return fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

// ============================================================================
// W10-2a: MineObsidian scales with partial obsidian >= 4 & Y <= -20 in speedrun.ts
// ============================================================================

test('W10-2a: MineObsidian credits diamond_pick + obsidian>=4 at Y=-54 so planner finishes ObsidianPortal instead of wandering 50m (Slot 4)', () => {
  withEnv({ ...DEFAULTS, ...NETHER }, () => {
    const reg = speedrunRegistry({ eyes: 12, beds: 5, portalBuckets: 1, scoutBudgetMs: 60000, deepLava: true })
    applyCosts(reg, loadCosts())

    // Exact Slot 4 state at Y=-54 with diamond_pickaxe + 7/10 obsidian + water + lighter.
    const deepPartial = worldFromObservation({
      state: {
        dimension: 'overworld',
        pos: { x: 254, y: -54, z: -422 },
        health: 20,
        food: 16,
        inventory: {
          diamond_pickaxe: 1,
          iron_pickaxe: 1,
          stone_pickaxe: 2,
          stone_sword: 1,
          obsidian: 7,
          water_bucket: 1,
          flint_and_steel: 1,
          crafting_table: 1,
          acacia_log: 2,
          stick: 4,
          cooked_beef: 5,
          cobblestone: 128
        }
      },
      known: {},
      facts: { lava_empty_searches: fact(3, 'observed', 0), tod: fact(6000, 'observed', 0) }
    }, 0)

    const mineObs = reg.get('MineObsidian')!
    assert.ok(mineObs.estimateCost(deepPartial) < 4000,
      `3 remaining obsidian at Y=-54 must be priced realistically (< 4000 ticks), got ${mineObs.estimateCost(deepPartial)}`)

    const p = plan(reg, deepPartial, dragonGoal)
    assert.equal(p.reason, 'goal')
    assert.deepEqual(p.steps.slice(0, 3).map(s => s.id), ['MineObsidian', 'ObsidianPortal', 'EnterNether'],
      `must finish last 3 obsidian and build portal instead of abandoning Y=-54; got ${p.steps.slice(0, 4).map(s => s.id).join(' -> ')}`)

    // Contrast: blind surface start with 0 obsidian keeps full 1800s (36,000 ticks) prior and never prefers diamond mining over lava.
    const blindSurface = emptyWorld()
    blindSurface.dimension = 'overworld'
    blindSurface.position = { x: 0, y: 64, z: 0 }
    blindSurface.resources = { stone_tool: 1, bucket: 1, water: 1, lighter: 1, food: 8, diamond_pick: 1 }
    assert.equal(mineObs.estimateCost(blindSurface), 1800 * 20)
    const blindStep0 = plan(reg, blindSurface, s => knows(s, 'portal')).steps[0]?.id
    assert.ok(['ScoutLava', 'DeepLavaPortal'].includes(blindStep0 || ''),
      `blind surface with 0 obsidian must choose lava route (ScoutLava/DeepLavaPortal), not ${blindStep0}`)
    assert.notEqual(blindStep0, 'MineObsidian')
  })
})

// ============================================================================
// W10-2b: obsidian stage digs straight drifts & listens for lava instead of 32x32 empty square loop (Slot 4)
// ============================================================================

test('W10-2b: obsidian stage digs straight 24-block drifts and follows listen:16 instead of looping 32x32 squares (Slot 4)', async () => {
  const source = campaignTs()
  const obsStage = statementOf(source, "defStage('obsidian',") + '\n'
  const inventory: Record<string, number> = { diamond_pickaxe: 1, water_bucket: 1, flint_and_steel: 1, obsidian: 7 }
  const tunnels: Array<{ direction: string; length: number }> = []
  let listens = 0
  const ctx: any = {
    OW_HEAR: true,
    died: false,
    strategyInterrupted: false,
    state: { pos: { x: 254, y: -54, z: -390 }, inventory },
    known: { portal: null, lava: null },
    y: () => ctx.state.pos.y,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    recoverGuard: async () => {},
    unclutter: async () => {},
    smeltAll: async () => {},
    spendIron: async () => {},
    descend: async () => {},
    readMemory: async () => {},
    ensurePreNetherKit: async () => {},
    castForKit: async () => ({ status: 'done', detail: {} }),
    act: async (method: string, params: any = {}) => {
      if (method === 'obsidian') {
        if (ctx.state.pos.z <= -430) {
          inventory.obsidian = 10
          return { status: 'done', detail: { got: 3 } }
        }
        return { status: 'done', detail: { stopped: 'не вижу ни лавы-источника, ни обсидиана, который можно ломать, в 24 блоках' } }
      }
      if (method === 'portal' && params.listen === 16) {
        listens++
        return { status: 'done', detail: { heard: ctx.state.pos.z <= -410 ? [{ dir: 'north', dist: 12 }] : [] } }
      }
      if (method === 'tunnel') {
        tunnels.push({ direction: params.direction, length: params.length })
        const [dx, dz] = params.direction === 'east' ? [1, 0] : params.direction === 'west' ? [-1, 0] : params.direction === 'south' ? [0, 1] : [0, -1]
        ctx.state.pos.x += dx * params.length
        ctx.state.pos.z += dz * params.length
        return { status: 'done', detail: { dug: params.length * 2, walked: params.length } }
      }
      return { status: 'done', detail: {} }
    },
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.obsidian = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(obsStage, { loader: 'ts' }).code, ctx)
  await ctx.obsidian()

  assert.equal(inventory.obsidian, 10, 'must reach aquifer lava 40+ blocks north and finish 10/10 obsidian')
  assert.equal(tunnels.length, 2, `should reach lava in 2 straight 24-block drifts, got ${JSON.stringify(tunnels)}`)
  assert.ok(tunnels.every(t => t.direction === 'north' && t.length === 24),
    `must dig straight north instead of 32x32 square loop, got ${JSON.stringify(tunnels)}`)
  assert.ok(listens >= 1, 'should listen for aquifer lava with listen:16')
})

// ============================================================================
// W10-2c: obsidian stage tries local castForKit when lava is visible but bank won't pour water (Slot 4 lines 802/805)
// ============================================================================

test('W10-2c: obsidian stage tries castForKit right at visible lava when water pour/bank fails instead of walking away', async () => {
  const source = campaignTs()
  const obsStage = statementOf(source, "defStage('obsidian',") + '\n'
  const inventory: Record<string, number> = { diamond_pickaxe: 1, water_bucket: 1, flint_and_steel: 1, obsidian: 7 }
  let castTried = 0
  let preKitChecked = 0
  const ctx: any = {
    OW_HEAR: false,
    died: false,
    strategyInterrupted: false,
    state: { pos: { x: 254, y: -54, z: -422 }, inventory },
    known: { portal: null, lava: null },
    y: () => ctx.state.pos.y,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    recoverGuard: async () => {},
    unclutter: async () => {},
    smeltAll: async () => {},
    spendIron: async () => {},
    descend: async () => {},
    readMemory: async () => {},
    ensurePreNetherKit: async () => { preKitChecked++ },
    castForKit: async () => {
      castTried++
      ctx.known.portal = { x: 255, y: -54, z: -422 }
      return { status: 'done', detail: { built: true } }
    },
    act: async (method: string) => {
      if (method === 'obsidian') return { status: 'done', detail: { stopped: 'не смог вылить воду ни с одного края' } }
      return { status: 'done', detail: {} }
    },
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.obsidian = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(obsStage, { loader: 'ts' }).code, ctx)
  await ctx.obsidian()

  assert.equal(castTried, 1, 'must try local castForKit when lava is right there')
  assert.ok(ctx.known.portal !== null)
  assert.equal(preKitChecked, 1)
})

// ============================================================================
// W10-2d: cast stage at Y=-54 with diamond_pick + obsidian>=4 stays deep via deepCast instead of climbing to stale Y=49 lava
// ============================================================================

test('W10-2d: cast stage at Y=-54 with diamond_pick + obsidian>=4 runs deepCast locally instead of climbing to stale Y=49 lava (Slot 4)', async () => {
  const source = campaignTs()
  const casting = statementOf(source, "defStage('cast',") + '\n'
  let surfaced = 0
  let deepCasted = 0
  const inventory: Record<string, number> = { diamond_pickaxe: 1, obsidian: 7, water_bucket: 1, flint_and_steel: 1 }
  const ctx: any = {
    process: { env: { ND_OW_KIT_LAVA: '1' } },
    OW_DEEP: false,
    NATURAL: false,
    naturalTried: 0,
    castRuns: 0,
    died: false,
    strategyInterrupted: false,
    PICK_DIAMOND: /^(diamond|netherite)_pickaxe$/,
    state: { pos: { x: 251, y: -54, z: -420 }, health: 20, food: 16, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: false },
    known: { portal: null, lava: { x: 255, y: 49, z: -420 } },
    lavaSourceKnown: true,
    skyLavaSeen: null,
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    weakAndHungry: () => false,
    dayLavaStep: async () => false,
    getEmptySurfaceLavaSurveys: () => 0,
    recordEmptySurfaceLavaSurvey: () => 0,
    skyLavaLook: async () => false,
    lavaLookout: async () => {},
    lavaAtSeenRuins: async () => false,
    lootSeenStructures: async () => {},
    ensureFlint: async () => true,
    ensurePreNetherKit: async () => {},
    recoverGuard: async () => {},
    nightGuard: async () => {},
    unclutter: async () => {},
    walkAway: async () => {},
    approachCastLava: async () => false,
    deepBad: [],
    toSurface: async () => { surfaced++; return true },
    goToward: async () => true,
    deepCast: async () => { deepCasted++; ctx.known.portal = { x: 251, y: -54, z: -420 } },
    castForKit: async () => ({ status: 'done', detail: {} }),
    act: async () => ({ status: 'done', detail: {} }),
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(casting, { loader: 'ts' }).code, ctx)
  await ctx.cast()

  assert.equal(surfaced, 0, 'must NOT climb 103 blocks up to stale Y=49 lava when already at Y=-54 with 7 obsidian + diamond_pick')
  assert.equal(deepCasted, 1, 'must finish via deepCast right at Y=-54')
  assert.equal(ctx.known.lava, null, 'stale high-Y known.lava must be cleared')
})

// ============================================================================
// W10-2e: portal stage builds and lights underground at Y=-54 without climbing 118 blocks to surface
// ============================================================================

test('W10-2e: portal stage at Y=-54 with 10 obsidian + flint_and_steel builds underground immediately without toSurface()', async () => {
  const source = campaignTs()
  const portalStage = statementOf(source, "defStage('portal',") + '\n'
  let surfaced = 0
  let built = 0
  let preKit = 0
  const inventory: Record<string, number> = { obsidian: 10, flint_and_steel: 1 }
  const ctx: any = {
    died: false,
    strategyInterrupted: false,
    known: { portal: null },
    y: () => -54,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    toSurface: async () => { surfaced++; return true },
    nightGuard: async () => {},
    readMemory: async () => { ctx.known.portal = { x: 254, y: -54, z: -422 } },
    ensurePreNetherKit: async () => { preKit++ },
    craft: async () => true,
    act: async (method: string, params: any = {}) => {
      if (method === 'portal' && params.mode === 'build') {
        built++
        return { status: 'done', detail: { lit: true } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.portal = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(portalStage, { loader: 'ts' }).code, ctx)
  await ctx.portal()

  assert.equal(built, 1)
  assert.equal(surfaced, 0, 'must build and light 10-obsidian portal right at Y=-54 without climbing 118 blocks up')
  assert.equal(preKit, 1)
})

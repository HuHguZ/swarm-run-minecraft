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
import { emptyWorld, fact } from '../src/core/world-state'
import { worldFromObservation } from '../src/environments/mineflayer'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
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
// W7-1a: Stale zero-successes cost-model inflation & BastionBarter before FindFortress
// ============================================================================

test('W7-1a: applyCosts ignores stale zero-successes failure inflation on BastionBarter while keeping real success models', () => {
  const costs = loadCosts()
  const bare = speedrunRegistry({ eyes: 12, beds: 5 })
  const costed = speedrunRegistry({ eyes: 12, beds: 5 })
  applyCosts(costed, costs)

  const netherState = worldFromObservation({
    state: {
      dimension: 'the_nether',
      pos: { x: 63, y: 71, z: 21 },
      health: 20,
      food: 19,
      inventory: { iron_pickaxe: 1, stone_pickaxe: 4, stone_sword: 1, bread: 7 }
    },
    known: { bastion: { x: 39, y: 47, z: 35 } },
    facts: { nether_tools_ready: fact(true, 'observed', 0), blaze_allowed: fact(true, 'observed', 0) }
  }, 0)

  const bareBastion = bare.get('BastionBarter')!.estimateCost(netherState)
  const costedBastion = costed.get('BastionBarter')!.estimateCost(netherState)
  assert.equal(costedBastion, bareBastion,
    `BastionBarter with 0/173 stale completions must stay at mechanistic prior (${bareBastion}), not inflate to ${costedBastion}`)
  assert.ok(costedBastion < 6000, `BastionBarter cost must stay realistic (< 6000 ticks), got ${costedBastion}`)

  // Real models with successes > 0 (e.g. VillageIron 16/21) still blend with telemetry.
  const owState = emptyWorld()
  assert.notEqual(costed.get('VillageIron')!.estimateCost(owState), bare.get('VillageIron')!.estimateCost(owState))
})

test('W7-1a: Slot 1 +27m exact state with real defaults + strategy-costs.json chooses BastionBarter before FindFortress', () => {
  withEnv({ ...DEFAULTS, ...NETHER, ND_GRAPH_SEARCH_RETURN: undefined }, () => {
    const reg = speedrunRegistry({ eyes: 12, beds: 5, portalBuckets: 1, scoutBudgetMs: 60000, deepLava: true })
    applyCosts(reg, loadCosts())

    const slot1 = worldFromObservation({
      state: {
        dimension: 'the_nether',
        pos: { x: 63, y: 71, z: 21 },
        health: 20,
        food: 19,
        inventory: {
          iron_pickaxe: 1,
          stone_pickaxe: 5,
          stone_sword: 1,
          diamond: 3,
          stick: 3,
          spruce_planks: 12,
          cobblestone: 46,
          bread: 7,
          cooked_mutton: 2,
          flint_and_steel: 1,
          water_bucket: 1
        }
      },
      known: {
        portal: { x: 201, y: 74, z: 33 },
        netherPortal: { x: 25, y: 72, z: 9 },
        bastion: { x: 39, y: 47, z: 35 }
      },
      facts: {
        nether_tools_ready: fact(true, 'observed', 0),
        blaze_allowed: fact(true, 'observed', 0),
        bastions_exhausted: fact(false, 'observed', 0)
      }
    }, 0)

    const p = plan(reg, slot1, dragonGoal)
    assert.equal(p.reason, 'goal')
    assert.equal(p.steps[0]?.id, 'BastionBarter',
      `with Bastion 37 blocks away, planner must work BastionBarter before wandering off to FindFortress; got ${p.steps.slice(0, 4).map(s => s.id).join(' -> ')}`)
    assert.equal(p.steps[1]?.id, 'FindFortress')

    // Return-walk surcharge applies to FindFortress while Bastion is pending, and can be opted out via ND_GRAPH_SEARCH_RETURN=0.
    const withReturn = reg.get('FindFortress')!.estimateCost(slot1)
    const noReturn = withEnv({ ND_GRAPH_SEARCH_RETURN: '0' }, () => speedrunRegistry({ eyes: 12, beds: 5 }).get('FindFortress')!.estimateCost(slot1))
    assert.equal(withReturn - noReturn, 45 * 20)
  })
})

// ============================================================================
// W7-3a: Dawn stay-down at Y < 40 with full portal kit for DeepLavaPortal
// ============================================================================

async function runDawnCase(opts: {
  inventory: Record<string, number>
  y?: number
  skyLavaSeen?: any
  knownLava?: any
  env?: Record<string, string>
}) {
  const source = campaignTs()
  const loopNightCode = declarationsOf(source, 'loopNight')
  const logs: string[] = []
  let surfaced = 0
  let nightHeld = true
  const inventory = opts.inventory
  const have = (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0)
  const ctx: any = {
    process: { env: { ND_OW_DAWN_STAY_DOWN: '1', ND_OW_DEEP_LAVA: '1', ...(opts.env || {}) } },
    died: false,
    nightHeld,
    setNightHeld: (v: boolean) => { nightHeld = v; ctx.nightHeld = v },
    nightIronEmpty: 0,
    nightKitEmpty: 0,
    state: {
      pos: { x: 74, y: opts.y ?? 13, z: 71 },
      health: 20,
      food: 20,
      inventory,
      playPolicy: { mode: 'speedrun' }
    },
    sit: { surface: false, night: false, foes: 0, inWater: false },
    known: { portal: null, lava: opts.knownLava ?? null },
    skyLavaSeen: opts.skyLavaSeen ?? null,
    FOOD: /^cooked_/,
    RAW: /^(porkchop|beef|mutton|chicken)$/,
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    dim: () => 'overworld',
    have,
    portalBuckets: () => 1,
    lighter: () => (inventory.flint_and_steel || 0) > 0 || (inventory.fire_charge || 0) > 0,
    near3: (p: any, r: number) => !!p && Math.hypot(p.x - ctx.state.pos.x, p.y - ctx.state.pos.y, p.z - ctx.state.pos.z) <= r,
    nightHold: () => false,
    sense: async () => {},
    nightWorkHere: () => false,
    nightWorkStep: async () => null,
    setStage: () => {},
    log: (m: string) => logs.push(m),
    tryNightSurface: async () => { surfaced++; return true }
  }
  vm.runInNewContext(transformSync(loopNightCode + '\nthis.loopNight = loopNight', { loader: 'ts' }).code, cjsContext(ctx))
  await ctx.loopNight({ lastProgressAt: 0 })
  return { surfaced, logs }
}

test('W7-3a: loopNight at dawn stays underground at Y=13 with full portal kit ready for DeepLavaPortal (Slot 4)', async () => {
  const res = await runDawnCase({
    y: 13,
    inventory: { stone_pickaxe: 3, water_bucket: 1, flint_and_steel: 2, cooked_porkchop: 5 }
  })
  assert.equal(res.surfaced, 0, `must NOT climb 53 blocks up at dawn when full portal kit is already at Y=13; logs=${JSON.stringify(res.logs)}`)
  assert.ok(res.logs.some(l => /продолжаю спуск к глубокой лаве/.test(l)), `expected stay-down deep-lava log, got ${JSON.stringify(res.logs)}`)
})

test('W7-3a: loopNight at dawn still surfaces if sky lava is already seen or bucket is still empty', async () => {
  const withSkyLava = await runDawnCase({
    y: 13,
    inventory: { stone_pickaxe: 3, water_bucket: 1, flint_and_steel: 1 },
    skyLavaSeen: { x: 100, y: 64, z: 50 }
  })
  assert.equal(withSkyLava.surfaced, 1, 'must surface at dawn when an open sky lava pool is already known')

  const dryBucket = await runDawnCase({
    y: 13,
    inventory: { stone_pickaxe: 3, bucket: 1, flint_and_steel: 1 }
  })
  assert.equal(dryBucket.surfaced, 1, 'must surface at dawn when bucket is empty to fetch surface water')
})

// ============================================================================
// W7 Diamond Pickaxe: kit.ts spares() crafts diamond_pickaxe when diamond >= 3
// ============================================================================

async function runSpares(inventory: Record<string, number>, pickLeft: number, wantSwings = 540) {
  const source = campaignTs()
  const sparesCode = declarationsOf(source, 'spares')
  const sit = { pickLeft, surface: true, night: false }
  const actions: string[] = []
  const have = (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0)
  const ctx: any = {
    sit,
    died: false,
    strategyInterrupted: false,
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    dim: () => 'overworld',
    y: () => 64,
    have,
    planksFor: () => (inventory.oak_log > 0 ? 'oak_planks' : null),
    refresh: async () => {},
    sense: async () => {},
    log: () => {},
    lumber: async (n: number) => {
      actions.push(`lumber:${n}`)
      inventory.oak_log = (inventory.oak_log || 0) + n
    },
    sticks: async (want: number) => {
      actions.push(`sticks:${want}`)
      while ((inventory.stick || 0) < want) {
        if ((inventory.oak_planks || 0) < 2 && (inventory.oak_log || 0) > 0) {
          inventory.oak_log -= 1
          inventory.oak_planks = (inventory.oak_planks || 0) + 4
        }
        if ((inventory.oak_planks || 0) < 2) break
        inventory.oak_planks -= 2
        inventory.stick = (inventory.stick || 0) + 4
      }
    },
    smeltAll: async () => { actions.push('smelt') },
    craft: async (item: string) => {
      actions.push(`craft:${item}`)
      if (item === 'diamond_pickaxe' && (inventory.diamond || 0) >= 3 && (inventory.stick || 0) >= 2) {
        inventory.diamond -= 3
        inventory.stick -= 2
        inventory.diamond_pickaxe = (inventory.diamond_pickaxe || 0) + 1
        sit.pickLeft += 1561
        return true
      }
      if (item === 'stone_pickaxe' && (inventory.cobblestone || 0) >= 3 && (inventory.stick || 0) >= 2) {
        inventory.cobblestone -= 3
        inventory.stick -= 2
        inventory.stone_pickaxe = (inventory.stone_pickaxe || 0) + 1
        sit.pickLeft += 131
        return true
      }
      return false
    }
  }
  vm.runInNewContext(transformSync(sparesCode + '\nthis.spares = spares', { loader: 'ts' }).code, cjsContext(ctx))
  await ctx.spares(wantSwings)
  return { actions, inventory, sit }
}

test('W7: kit.ts spares() immediately crafts diamond_pickaxe from >= 3 village diamonds without redundant lumber or stone picks (Slot 1)', async () => {
  const res = await runSpares({ diamond: 3, stick: 3, crafting_table: 1, stone_pickaxe: 1, cobblestone: 40, raw_iron: 4 }, 100, 540)
  assert.deepEqual(res.actions, ['craft:diamond_pickaxe'], `must forge diamond_pickaxe immediately, got ${JSON.stringify(res.actions)}`)
  assert.equal(res.inventory.diamond_pickaxe, 1)
  assert.equal(res.inventory.diamond, 0)
  assert.ok(res.sit.pickLeft >= 1600)
})

test('W7: kit.ts spares() chops logs when wood/sticks are empty and crafts diamond_pickaxe in the loop', async () => {
  const res = await runSpares({ diamond: 3, crafting_table: 1, stone_pickaxe: 1, cobblestone: 40 }, 100, 540)
  assert.ok(res.actions.some(a => a.startsWith('lumber:')), `expected lumber when sticks/wood empty, got ${JSON.stringify(res.actions)}`)
  assert.ok(res.actions.includes('craft:diamond_pickaxe'), `expected diamond_pickaxe craft after lumber, got ${JSON.stringify(res.actions)}`)
  assert.equal(res.inventory.diamond_pickaxe, 1)
  assert.equal(res.actions.filter(a => a === 'craft:stone_pickaxe').length, 0, 'diamond_pickaxe satisfies wantSwings without extra stone picks')
})

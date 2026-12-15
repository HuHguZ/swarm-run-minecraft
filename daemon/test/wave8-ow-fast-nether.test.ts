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
import { fact } from '../src/core/world-state'
import { spareStickTarget } from '../src/campaign/nether-supply'
import { worldFromObservation } from '../src/environments/mineflayer'
import { runDeepLava } from '../src/campaign/deep-lava'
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
// W8-2a: ensurePreNetherKit guarantees crafting_table (R12 / ownTableBack / craft) & >=4 logs / >=12 planks
// ============================================================================

test('W8-2a: ensurePreNetherKit reclaims crafting_table up to R12 / ownTableBack at Y=-54 and stocks >= 4 logs or >= 12 planks on surface (Slot 3)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'ensurePreNetherKit')

  // Part A: at Y=-54 with crafting_table left 10 blocks away and only 2 planks -> reclaims via mine radius:12 (or ownTableBack).
  {
    const inventory: Record<string, number> = { jungle_planks: 2, stick: 7, iron_pickaxe: 1, stone_pickaxe: 3 }
    const calls: Array<{ method: string; params: any }> = []
    const have = (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0)
    const ctx: any = {
      died: false,
      strategyInterrupted: false,
      LOGS: /_(log|stem)$/,
      PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
      spareStickTarget,
      state: { health: 20, pos: { x: 385, y: -54, z: 29 }, inventory },
      sit: { surface: false, night: false },
      dim: () => 'overworld',
      y: () => -54,
      have,
      refresh: async () => {},
      sense: async () => {},
      log: () => {},
      ensureTable: async () => false,
      lumber: async () => {},
      sticks: async () => {},
      smeltAll: async () => {},
      craft: async () => false,
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'mine' && params.block === 'crafting_table' && params.radius >= 12) {
          return { status: 'failed', error: 'out of LOS' }
        }
        if (method === 'craft' && params.item === 'crafting_table' && params.ownTableBack) {
          inventory.crafting_table = 1
          return { status: 'done', detail: {} }
        }
        return { status: 'done', detail: {} }
      }
    }
    vm.runInNewContext(transformSync(code + '\nthis.ensurePreNetherKit = ensurePreNetherKit', { loader: 'ts' }).code, cjsContext(ctx))
    const res = await ctx.ensurePreNetherKit()
    assert.equal(res.table, true, 'must reclaim crafting_table before Nether entry')
    assert.ok(calls.some(c => c.method === 'mine' && c.params.block === 'crafting_table' && c.params.radius === 12),
      'must search for placed crafting_table up to radius 12')
    assert.ok(calls.some(c => c.method === 'craft' && c.params.ownTableBack === true),
      'must fall back to ownTableBack recovery when R12 LOS mine fails')
  }

  // Part B: on surface with only 8 planks (< 12) and no crafting_table -> chops logs & crafts table.
  {
    const inventory: Record<string, number> = { oak_planks: 8, iron_pickaxe: 1 }
    let lumberCount = 0
    const have = (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0)
    const ctx: any = {
      died: false,
      strategyInterrupted: false,
      LOGS: /_(log|stem)$/,
      PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
      spareStickTarget,
      state: { health: 20, pos: { x: 10, y: 64, z: 10 }, inventory },
      sit: { surface: true, night: false },
      dim: () => 'overworld',
      y: () => 64,
      have,
      refresh: async () => {},
      sense: async () => {},
      log: () => {},
      ensureTable: async () => {
        if ((inventory.oak_planks || 0) >= 4) {
          inventory.oak_planks -= 4
          inventory.crafting_table = 1
          return true
        }
        return false
      },
      lumber: async (n: number) => {
        lumberCount += n
        inventory.oak_log = (inventory.oak_log || 0) + n
      },
      sticks: async () => {},
      smeltAll: async () => {},
      craft: async () => false,
      act: async () => ({ status: 'done', detail: {} })
    }
    vm.runInNewContext(transformSync(code + '\nthis.ensurePreNetherKit = ensurePreNetherKit', { loader: 'ts' }).code, cjsContext(ctx))
    const res = await ctx.ensurePreNetherKit()
    assert.ok(lumberCount >= 4, `must chop >= 4 logs when planks < 12, got ${lumberCount}`)
    assert.equal(res.table, true)
    assert.equal(res.woodOk, true)
  }
})

test('W8-2a / W8-3a: kit.ts spares(540) on surface stocks wood before deep descent when total wood < 12 planks (Slot 3)', async () => {
  const source = campaignTs()
  const sparesCode = declarationsOf(source, 'spares')
  // Exact Slot 3 snapshot at y=80 before DeepLavaPortal descent: jungle_log×1, jungle_planks×2 (6 planks total), stick×7.
  const inventory: Record<string, number> = {
    stone_pickaxe: 2,
    jungle_log: 1,
    jungle_planks: 2,
    stick: 7,
    crafting_table: 1,
    cobblestone: 149
  }
  const sit = { pickLeft: 200, surface: true, night: false }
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
    y: () => 80,
    have,
    planksFor: () => (inventory.jungle_log > 0 ? 'jungle_planks' : null),
    refresh: async () => {},
    sense: async () => {},
    log: () => {},
    ensureTable: async () => true,
    lumber: async (n: number) => {
      actions.push(`lumber:${n}`)
      inventory.jungle_log = (inventory.jungle_log || 0) + n
    },
    sticks: async () => {},
    smeltAll: async () => {},
    craft: async (item: string) => {
      actions.push(`craft:${item}`)
      if (item === 'stone_pickaxe' && (inventory.cobblestone || 0) >= 3 && (inventory.stick || 0) >= 2) {
        inventory.cobblestone -= 3
        inventory.stick -= 2
        inventory.stone_pickaxe += 1
        sit.pickLeft += 131
        return true
      }
      return false
    }
  }
  vm.runInNewContext(transformSync(sparesCode + '\nthis.spares = spares', { loader: 'ts' }).code, cjsContext(ctx))
  await ctx.spares(540)
  assert.ok(actions.some(a => a.startsWith('lumber:')), `must chop logs on surface before deep descent when wood < 12 planks, got ${JSON.stringify(actions)}`)
  assert.ok((inventory.jungle_log || 0) >= 4, `must descend with >= 4 logs to avoid RecoverNetherWood climb, got ${inventory.jungle_log}`)
})

// ============================================================================
// W8-3a: deep-lava.ts solid-footing direction regex (fixes Slot 3 20-minute abort!)
// ============================================================================

test('W8-3a: runDeepLava parses "лесенку с direction=east" instead of re-probing failed "direction=north maxFallHp=2" (Slot 3)', async () => {
  let time = 0
  let at = { x: 350, y: 22, z: 86 }
  let portal = false
  const dirsUsed: string[] = []
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => portal,
    water: () => true,
    prepare: async () => {},
    hear: false,
    act: async (method: string, params: any = {}) => {
      time += 1000
      if (method === 'observe') {
        const blocks = at.y <= 14 ? [{ name: 'lava', nearest: { x: at.x + 2, y: at.y, z: at.z }, remembered: false }] : []
        return { status: 'done', detail: { blocks } }
      }
      if (method === 'dig_down') {
        dirsUsed.push(params.direction)
        if (params.direction === 'north') {
          // Exact Slot 3 line 617 ledgeReport message containing BOTH direction=north (maxFallHp retry) AND direction=east (solid footing)!
          return {
            status: 'done',
            detail: {
              stopped: 'под ступенькой пусто (грань постановки не видна); до пола 5 блоков, прыжок стоит 2 хп из 20 (останется 18); прыгну, если позовёшь mc_dig_down mode=stairs direction=north maxFallHp=2; с другой стороны опора есть — зови лесенку с direction=east; подо мной твёрдый пол: mc_dig_down mode=shaft копает вниз без подпорок'
            }
          }
        }
        at = { ...at, y: at.y - 8, x: at.x + 8 }
        return { status: 'done', detail: { steps: 8 } }
      }
      return { status: 'done', detail: {} }
    },
    cast: async () => { portal = true; return { status: 'done', detail: {} } }
  }

  const prevShaft = process.env.ND_OW_DEEP_SHAFT
  process.env.ND_OW_DEEP_SHAFT = '0'
  try {
    const res = await runDeepLava(port, 120)
    assert.equal(res, 'портал подтверждён', `must continue down east and cast portal instead of aborting on north, got: ${res}`)
    assert.deepEqual(dirsUsed, ['north', 'east'], `must switch straight from north to east, got ${JSON.stringify(dirsUsed)}`)
  } finally {
    if (prevShaft === undefined) delete process.env.ND_OW_DEEP_SHAFT
    else process.env.ND_OW_DEEP_SHAFT = prevShaft
  }
})

// ============================================================================
// W8-3a: RecoverNetherWood deep-portal round-trip pricing (Slot 3 +64m & Slot 1)
// ============================================================================

test('W8-3a: RecoverNetherWood pays round-trip deep ascent from Y=-54 so EnterNether wins immediately while surface still recovers wood', () => {
  withEnv({ ...DEFAULTS, ...NETHER }, () => {
    const reg = speedrunRegistry({ eyes: 12, beds: 5, portalBuckets: 1, scoutBudgetMs: 60000, deepLava: true })
    applyCosts(reg, loadCosts())

    const makeState = (y: number) => worldFromObservation({
      state: {
        dimension: 'overworld',
        pos: { x: 385, y, z: 29 },
        health: 20,
        food: 20,
        inventory: {
          iron_pickaxe: 1,
          stone_pickaxe: 3,
          stone_sword: 1,
          crafting_table: 1,
          jungle_log: 1,
          stick: 5,
          cooked_beef: 3,
          flint_and_steel: 1,
          water_bucket: 1,
          cobblestone: 128
        }
      },
      known: { portal: { x: 385, y, z: 29 } },
      facts: {
        portal: fact(true, 'observed', 0),
        nether_ready: fact(true, 'observed', 0),
        nether_tools_ready: fact(false, 'observed', 0),
        nether_pick_swings: fact(550, 'observed', 0),
        tod: fact(6000, 'observed', 0)
      }
    }, 0)

    const deep = makeState(-54)
    const surface = makeState(64)

    const recover = reg.get('RecoverNetherWood')!
    assert.ok(recover.estimateCost(deep) >= recover.estimateCost(surface) + 10000,
      `RecoverNetherWood at y=-54 (${recover.estimateCost(deep)}) must include round-trip ascent over y=64 (${recover.estimateCost(surface)})`)
    assert.ok(recover.estimateRisk(deep) >= recover.estimateRisk(surface) + 0.15)

    // At Y=-54 right next to the lit deep portal, EnterNether wins immediately (no 15-min climb to surface!).
    const deepPlan = plan(reg, deep, dragonGoal)
    assert.equal(deepPlan.reason, 'goal')
    assert.equal(deepPlan.steps[0]?.id, 'EnterNether',
      `at Y=-54 lit portal, must enter Nether immediately instead of climbing 118 blocks for RecoverNetherWood; got ${deepPlan.steps.slice(0, 3).map(s => s.id).join(' -> ')}`)
  })
})

// ============================================================================
// W8-3a: kit.ts craft() steps laterally instead of calling futile surface() when 0 pickaxes & no table spot (Slot 1)
// ============================================================================

test('W8-3a: kit.ts craft() steps laterally via goto instead of calling futile surface() when 0 pickaxes & no room for crafting_table (Slot 1)', async () => {
  const source = campaignTs()
  const craftCode = declarationsOf(source, 'craft')
  const calls: Array<{ method: string; params: any }> = []
  let craftTries = 0
  const inventory: Record<string, number> = { cobblestone: 122, stick: 9, crafting_table: 1 }
  const have = (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0)
  const ctx: any = {
    TABLE_ITEMS: /_(pickaxe|sword)$/,
    LOGS: /_(log|stem)$/,
    process: { env: {} },
    state: { health: 20, pos: { x: -25, y: -2, z: 113 }, inventory },
    have,
    unclutter: async () => {},
    refresh: async () => {},
    ensureTable: async () => true,
    sleep: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'craft' && params.item === 'stone_pickaxe') {
        craftTries++
        if (craftTries === 1) return { status: 'failed', error: 'некуда поставить crafting_table — вокруг нет свободной опоры' }
        inventory.stone_pickaxe = 1
        return { status: 'done', detail: {} }
      }
      if (method === 'goto') {
        ctx.state.pos = { x: params.x, y: params.y, z: params.z }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(craftCode + '\nthis.craft = craft', { loader: 'ts' }).code, cjsContext(ctx))
  const ok = await ctx.craft('stone_pickaxe', 1)
  assert.equal(ok, true, 'craft must succeed after stepping 2 blocks laterally')
  assert.equal(calls.filter(c => c.method === 'surface').length, 0, 'must NOT call futile surface() when carrying 0 pickaxes')
  assert.ok(calls.some(c => c.method === 'goto'), 'must step laterally via goto to find an open floor block for crafting_table')
})

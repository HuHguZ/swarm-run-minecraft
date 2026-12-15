'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import vm = require('node:vm')
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { hasWoodForNetherPick, spareStickTarget, netherToolsReady, replenishNetherTools, type NetherSupplyState } from '../src/campaign/nether-supply'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { fact, amount } from '../src/core/world-state'
import { worldFromObservation } from '../src/environments/mineflayer'

// ============================================================================
// W28-1 (P0 — w27-l3-fullrun slot-1@16m): healthy bot in Nether with bastion
//        found + wooden_pickaxe×3 + sticks + table chooses AcquireNetherTools
//        (mine 3 blackstone) instead of premature ReturnHomeForSupply!
// ============================================================================

test('W28-1: healthy bot at bastion with table+sticks chooses AcquireNetherTools over ReturnHomeForSupply, while starving/exhausted still returns home', () => {
  const prev = process.env.ND_GRAPH_TOOLS_PRICE
  process.env.ND_GRAPH_TOOLS_PRICE = '1'
  try {
    const s1Bag = {
      wooden_pickaxe: 3, stick: 7, oak_planks: 2, cobblestone: 2,
      crafting_table: 1, stone_sword: 1, bread: 6, water_bucket: 1, netherrack: 75
    }
    assert.equal(hasWoodForNetherPick({ dimension: 'the_nether', health: 20, inventory: s1Bag, pickSwings: 0 }), true)

    const s1 = worldFromObservation({
      state: { dimension: 'the_nether', health: 20, food: 20, inventory: s1Bag, pos: { x: 2, y: 71, z: 51 } },
      known: { netherPortal: { x: -10, y: 70, z: 3 }, bastion: { x: 99, y: 55, z: 32 } },
      facts: {
        portal: fact(true, 'observed', 0),
        nether_portal: fact(true, 'observed', 0),
        bastion: fact(true, 'observed', 0),
        nether_tools_ready: fact(false, 'observed', 0),
        nether_pick_swings: fact(0, 'observed', 0),
        nether_wood_seen: fact(false, 'observed', 0)
      }
    }, 0)
    const reg = speedrunRegistry({ eyes: 12 })
    const p1 = plan(reg, s1, dragonGoal)
    assert.equal(p1.steps[0]?.id, 'AcquireNetherTools', `must mine blackstone locally instead of ReturnHomeForSupply; got ${p1.steps.slice(0, 3).map(x => x.id).join(' -> ')}`)

    // When AcquireNetherTools is actually exhausted (failed), planner must still cleanly fall back to ReturnHomeForSupply!
    const pFallback = plan(reg, s1, dragonGoal, { excluded: new Set(['AcquireNetherTools']), retryStates: new Map([['AcquireNetherTools', s1]]) })
    assert.equal(pFallback.steps[0]?.id, 'ReturnHomeForSupply', `must fall back to ReturnHomeForSupply when AcquireNetherTools exhausted; got ${pFallback.steps.slice(0, 3).map(x => x.id).join(' -> ')}`)

    // When genuinely starving & low HP (hp=8, food=0, hunger=8), ReturnHomeForSupply still wins immediately!
    const sStarve = worldFromObservation({
      state: { dimension: 'the_nether', health: 8, food: 8, inventory: { stone_sword: 1, netherrack: 16 }, pos: { x: 2, y: 71, z: 51 } },
      known: { netherPortal: { x: -10, y: 70, z: 3 } },
      facts: {
        portal: fact(true, 'observed', 0),
        nether_portal: fact(true, 'observed', 0),
        nether_tools_ready: fact(false, 'observed', 0),
        nether_pick_swings: fact(0, 'observed', 0)
      }
    }, 0)
    assert.equal(amount(sStarve, 'food'), 0)
    const pStarve = plan(reg, sStarve, dragonGoal)
    assert.equal(pStarve.steps[0]?.id, 'ReturnHomeForSupply')
  } finally {
    if (prev === undefined) delete process.env.ND_GRAPH_TOOLS_PRICE
    else process.env.ND_GRAPH_TOOLS_PRICE = prev
  }
})

// ============================================================================
// W28-2 (P0 — w27-l25-ne-run s1@18m & w27-l3 s3@65m): replenishNetherTools
//        crafts wooden_pickaxe when carried pick has <12 swings OR shatters
//        mid-mine, retrying blackstone at the same spot before explore!
// ============================================================================

test('W28-2: replenishNetherTools crafts wooden_pickaxe for worn (<12) or mid-mine broken pick and recovers stone_pickaxes locally', async () => {
  // Case A: ne-run s1@18m — iron_pickaxe has only 2 swings left, crimson_planks×8, stick×6, crafting_table×1
  const stateA: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    pickSwings: 2,
    inventory: { iron_pickaxe: 1, crimson_planks: 8, stick: 6, crafting_table: 1 }
  }
  const actionsA: string[] = []
  const resA = await replenishNetherTools({
    observe: async () => stateA,
    now: () => 1000,
    interrupted: () => false,
    log: () => {},
    craft: async (item) => {
      actionsA.push(`craft:${item}`)
      if (item === 'wooden_pickaxe') {
        stateA.inventory.crimson_planks -= 3
        stateA.inventory.stick -= 2
        stateA.inventory.wooden_pickaxe = (stateA.inventory.wooden_pickaxe || 0) + 1
        stateA.pickSwings += 59
        return true
      }
      if (item === 'stone_pickaxe') {
        stateA.inventory.blackstone -= 3
        stateA.inventory.stick -= 2
        stateA.inventory.stone_pickaxe = (stateA.inventory.stone_pickaxe || 0) + 1
        stateA.pickSwings += 131
        return true
      }
      return false
    },
    act: async (method, params) => {
      actionsA.push(`${method}:${String(params.block || '')}`)
      if (method === 'mine') {
        // Requires a fresh wooden_pickaxe (pickSwings >= 12) to succeed!
        if (stateA.pickSwings >= 12) {
          stateA.inventory.blackstone = (stateA.inventory.blackstone || 0) + 6
          return { status: 'done', detail: { dug: 6 } }
        }
        return { status: 'failed', error: 'blackstone голыми руками не ломается' }
      }
      return { status: 'done', detail: {} }
    }
  })
  assert.equal(resA.ready, true, `must craft wooden_pickaxe -> mine blackstone -> 2 stone_pickaxes; actions=${actionsA.join(',')}`)
  assert.equal(actionsA[0], 'craft:wooden_pickaxe', 'must proactively craft wooden_pickaxe when pickSwings < 12')
  assert.equal(actionsA.some(a => a.startsWith('explore:')), false, 'must NOT walk away in explore when blackstone is right here')

  // Case B: pickaxe has 15 swings, shatters on first mine (0 pickaxes left, 0 blackstone) -> craft wooden_pickaxe and retry mine in place!
  const stateB: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    pickSwings: 15,
    inventory: { wooden_pickaxe: 1, crimson_planks: 12, stick: 6, crafting_table: 1 }
  }
  const actionsB: string[] = []
  let mineAttempt = 0
  const resB = await replenishNetherTools({
    observe: async () => stateB,
    now: () => 1000,
    interrupted: () => false,
    log: () => {},
    craft: async (item) => {
      actionsB.push(`craft:${item}`)
      if (item === 'wooden_pickaxe') {
        stateB.inventory.crimson_planks -= 3
        stateB.inventory.stick -= 2
        stateB.inventory.wooden_pickaxe = (stateB.inventory.wooden_pickaxe || 0) + 1
        stateB.pickSwings += 59
        return true
      }
      if (item === 'stone_pickaxe') {
        stateB.inventory.blackstone -= 3
        stateB.inventory.stick -= 2
        stateB.inventory.stone_pickaxe = (stateB.inventory.stone_pickaxe || 0) + 1
        stateB.pickSwings += 131
        return true
      }
      return false
    },
    act: async (method, params) => {
      actionsB.push(`${method}:${String(params.block || '')}`)
      if (method === 'mine') {
        mineAttempt++
        if (mineAttempt === 1) {
          // Pickaxe shatters on first swing!
          stateB.inventory.wooden_pickaxe = 0
          stateB.pickSwings = 0
          return { status: 'failed', error: 'blackstone голыми руками не ломается' }
        }
        stateB.inventory.blackstone = (stateB.inventory.blackstone || 0) + 6
        return { status: 'done', detail: { dug: 6 } }
      }
      return { status: 'done', detail: {} }
    }
  })
  assert.equal(resB.ready, true, `must recover from mid-mine pickaxe shatter; actions=${actionsB.join(',')}`)
  assert.equal(actionsB.some(a => a.startsWith('explore:')), false, 'must retry mine in place after crafting replacement wooden_pickaxe')
})

// ============================================================================
// W28-3 (P0 — w27-l3-fullrun slot-4@63m): replenishNetherTools crafts sticks
//        and 2 stone_pickaxes immediately from carried blackstone×84 +
//        jungle_planks×3 + crafting_table×1 without hunting crimson stems!
// ============================================================================

test('W28-3: replenishNetherTools crafts sticks+stone_pickaxes directly from 3 planks + 84 blackstone + table without stem hunt', async () => {
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    pickSwings: 45,
    inventory: { stone_pickaxe: 1, blackstone: 84, jungle_planks: 3, crafting_table: 1 }
  }
  const actions: string[] = []
  const res = await replenishNetherTools({
    observe: async () => state,
    now: () => 1000,
    interrupted: () => false,
    log: () => {},
    act: async (method, params) => {
      actions.push(`${method}:${String(params.block || '')}`)
      return { status: 'failed', error: 'no stems' }
    },
    craft: async (item, count) => {
      actions.push(`craft:${item}:${count}`)
      if (item === 'stick') {
        state.inventory.jungle_planks -= 2
        state.inventory.stick = (state.inventory.stick || 0) + 4
        return true
      }
      if (item === 'stone_pickaxe') {
        state.inventory.blackstone -= 3
        state.inventory.stick -= 2
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1
        state.pickSwings += 131
        return true
      }
      return false
    }
  })
  assert.equal(res.ready, true)
  assert.equal(netherToolsReady(state), true)
  assert.equal(actions.some(a => a.includes('stem') || a.startsWith('explore:')), false, `must NOT hunt stems when 3 planks + 84 blackstone + table are carried; actions=${actions.join(',')}`)
  assert.ok(state.inventory.stone_pickaxe >= 3, 'must craft 2 fresh stone pickaxes (45 + 262 = 307 >= 260 swings)')
})

// ============================================================================
// W28-4 (P0 — w27-l25-ne-run slot-1@60m TIMEOUT:stone): OW stone stage on
//        Nether return (known.portal=true) asks for 9 cobble (not 24!) and
//        crafts 2 stone_pickaxes for immediate Nether re-entry
// ============================================================================

test('W28-4: OW stone stage with known.portal asks for <=9 cobble (not 24) and crafts 2 stone_pickaxes', async () => {
  const source = campaignTs()
  const stoneBlock = source.slice(source.indexOf("defStage('stone'"), source.indexOf("defStage('food'"))
  const mineCounts: number[] = []
  const crafted: string[] = []
  const inv: Record<string, number> = {
    wooden_pickaxe: 1, stone_sword: 1, furnace: 1, crafting_table: 1,
    birch_planks: 8, stick: 6, cobblestone: 0
  }
  const ctx: any = {
    process: { env: { ND_ROUTE: '1' } },
    OW_DEEP: false,
    died: false,
    known: { portal: { x: -238, y: 66, z: -382 }, lava: null },
    state: { pos: { x: -230, y: 67, z: -382 }, health: 20, food: 20, inventory: inv },
    sit: { surface: true, night: false, inWater: false },
    COBBLE: /^cobblestone$/,
    LOGS: /_log$/,
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    have: (re: any) => typeof re === 'string' ? (inv[re] || 0) : Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0),
    dim: () => 'overworld',
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    leaveWater: async () => {},
    awayFromWater: async () => {},
    awayFrom: async () => {},
    walkAway: async () => {},
    toSurface: async () => true,
    lumber: async () => {},
    sticks: async (n: number) => { inv.stick = Math.max(inv.stick, n) },
    craft: async (item: string) => {
      crafted.push(item)
      if (item === 'stone_pickaxe') {
        inv.cobblestone -= 3
        inv.stick -= 2
        inv.stone_pickaxe = (inv.stone_pickaxe || 0) + 1
        return true
      }
      return true
    },
    act: async (method: string, params: any = {}) => {
      if (method === 'mine' && params.block === 'stone') {
        mineCounts.push(params.count)
        inv.cobblestone += params.count
        return { status: 'done', detail: { dug: params.count } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_name: string, _ready: any, fn: any) => { ctx._fn = fn }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(stoneBlock, { loader: 'ts' }).code, c)

  await c._fn()
  assert.ok(mineCounts.length >= 1 && mineCounts[0] <= 9, `must request <=9 cobble on Nether resupply (not 24!), got ${JSON.stringify(mineCounts)}`)
  assert.equal(crafted.filter(x => x === 'stone_pickaxe').length, 2, `must craft 2 stone_pickaxes (=262 swings) for Nether re-entry, got ${JSON.stringify(crafted)}`)
})

// ============================================================================
// W28-5 (P0 — w27-l3-fullrun slot-1@13m): enterNether crafts up to 2 spare
//        stone_pickaxes from carried cobble+sticks before stepping through portal
// ============================================================================

test('W28-5: enterNether crafts up to 2 stone_pickaxes from carried cobble+sticks before entering Nether', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'enterNether')
  const crafted: string[] = []
  const inv: Record<string, number> = {
    wooden_pickaxe: 1, cobblestone: 9, stick: 8, flint_and_steel: 1, crafting_table: 1
  }
  const ctx: any = {
    process: { env: { ND_OW_NETHER_STICKS: '1' } }, spareStickTarget,
    died: false,
    strategyInterrupted: false,
    ironChestTried: false,
    known: { portal: { x: 10, y: 64, z: 10 }, bastions: [] },
    state: { pos: { x: 10, y: 64, z: 10 }, health: 20, food: 20, inventory: inv },
    sit: { foes: 0, surface: true },
    // W130/5: enterNether prices food before entry (netherFoodNeed) and guards Nether ping-pong with 0 food (FOOD).
    FOOD: /^cooked_/,
    RAW: /^porkchop$/,
    LOGS: /_log$/,
    netherFoodNeed: () => 6,
    have: (re: any) => typeof re === 'string' ? (inv[re] || 0) : Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0),
    dim: () => 'overworld',
    lighter: () => true,
    owFastTrack: () => false,
    shieldOn: () => true,
    goldOn: () => true,
    planksFor: () => null,
    log: () => {},
    refresh: async () => {},
    cook: async () => {},
    goToward: async () => true,
    smeltAll: async () => {},
    wearGold: async () => {},
    sticks: async () => {},
    craft: async (item: string) => {
      crafted.push(item)
      if (item === 'stone_pickaxe') {
        inv.cobblestone -= 3
        inv.stick -= 2
        inv.stone_pickaxe = (inv.stone_pickaxe || 0) + 1
        return true
      }
      return true
    },
    act: async () => ({ status: 'done', detail: { went: true } })
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.enterNether = enterNether', { loader: 'ts' }).code, c)

  await c.enterNether()
  assert.equal(crafted.filter(x => x === 'stone_pickaxe').length, 2, `must craft 2 stone_pickaxes from carried cobble before portal entry; crafted=${JSON.stringify(crafted)}`)
})

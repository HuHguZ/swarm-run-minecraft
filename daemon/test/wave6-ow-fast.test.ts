'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'

import { speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, knows } from '../src/core/world-state'
import { plan } from '../src/core/strategy'
import { deepLavaPrice, runDeepLava } from '../src/campaign/deep-lava'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W6-4a: Surface wood + pickaxe stock before deep descent (kit.ts:spares)
// ============================================================================

test('W87: из семи булыжников деревни делает рабочую кирку, даже если железная одна покрывает весь заказ', async () => {
  const inventory = { iron_pickaxe: 1, wooden_pickaxe: 3, crafting_table: 1, cobblestone: 7, stick: 2, oak_planks: 6 }
  const have = key => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof key === 'string' ? k === key : key.test(k)) ? v : 0), 0)
  const crafted = []
  const ctx: any = cjsContext({
    have, COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/, LOGS: /_log$/, PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    dim: () => 'overworld', sit: { pickLeft: 364, surface: true }, died: false, strategyInterrupted: false,
    refresh: async () => {}, sense: async () => {}, craft: async name => { crafted.push(name); return true }
  })
  vm.runInNewContext(transformSync(declarationsOf(campaignTs(), 'spares'), { loader: 'ts' }).code, ctx)
  await ctx.spares(254)
  assert.deepEqual(crafted, ['stone_pickaxe'])
})

test('W103: spendIron buys only the missing tunnelling swings before the early cast consumes stone', async () => {
  const inv: Record<string, number> = { iron_ingot: 7, fire_charge: 1, crafting_table: 1, cobblestone: 40, dirt: 15,
    oak_log: 3, stripped_oak_log: 4, wooden_pickaxe: 1, stone_pickaxe: 1, stick: 2 }
  const picks = [{ name: 'wooden_pickaxe', left: 44 }, { name: 'stone_pickaxe', left: 72 }]
  const made: string[] = []
  const have = key => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof key === 'string' ? k === key : key.test(k)) ? v : 0), 0)
  const noop = async () => {}
  const ctx: any = cjsContext({ process: { env: { ND_OW_KIT_PICK: '1' } }, state: {}, sit: { picks }, known: {},
    dim: () => 'overworld', COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/, LOGS: /_log$/, PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    have, fillersNow: () => inv.cobblestone + inv.dirt, died: false, strategyInterrupted: false, sense: noop, refresh: noop, log() {},
    earlyShield: async () => { if (!inv.shield) { inv.iron_ingot--; inv.shield = 1 } }, lighter: () => true, portalBuckets: () => 1,
    ARMOR_POINTS: {}, worn: () => true, act: noop, sticks: async n => { if (inv.stick < n) { inv.oak_log--; inv.stick += 8 } },
    craft: async (name, count = 1, opts: { localOnly?: boolean } = {}) => {
      made.push(name)
      if (name === 'iron_pickaxe') { inv.iron_ingot -= 3; inv.stick -= 2; picks.push({ name, left: 250 }) }
      if (name === 'bucket') inv.iron_ingot -= 3
      if (name === 'stone_pickaxe') {
        assert.equal(opts.localOnly, true)
        inv.stick -= 2 * count; inv.cobblestone -= 3 * count
        for (let i = 0; i < count; i++) picks.push({ name, left: 131 })
      }
      inv[name] = (inv[name] || 0) + count
      return true
    } })
  vm.runInNewContext(transformSync(declarationsOf(campaignTs(), 'spendIron', 'spares'), { loader: 'ts' }).code, ctx)
  await ctx.spendIron()
  await ctx.spendIron()
  assert.deepEqual(made, ['bucket', 'iron_pickaxe', 'stone_pickaxe'])
  assert.equal(inv.cobblestone, 34)
  assert.equal(inv.stone_pickaxe, 3)
  assert.equal(picks.filter(p => p.name !== 'iron_pickaxe').reduce((n, p) => n + p.left, 0), 378)
  for (const p of picks) p.left = 1
  inv.cobblestone = 6; inv.dirt = 2
  await ctx.spendIron()
  assert.equal(inv.cobblestone, 6, 'leave the remaining eight building blocks for the cast')
})

test('W6-4a: kit.ts spares(540) on surface chops logs when wood/sticks short for deep descent, smelts raw_iron, and stocks picks (Slot 1)', async () => {
  const source = campaignTs()
  const sparesCode = declarationsOf(source, 'spares')
  // Exact Slot 1 snapshot before DeepLavaPortal descent: stick×3, oak_planks×1, stone_pickaxe×1, raw_iron×4, coal=0.
  const inventory: Record<string, number> = {
    stone_pickaxe: 1,
    stick: 3,
    oak_planks: 1,
    raw_iron: 4,
    cobblestone: 61,
    crafting_table: 1
  }
  const sit = { pickLeft: 100, surface: true, night: false }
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
    y: () => 63,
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
    smeltAll: async (_from: string, _into: string, opts: any) => {
      actions.push(`smelt:${opts.max}`)
      inventory.raw_iron -= opts.max
      inventory.oak_log = Math.max(0, (inventory.oak_log || 0) - 1)
      inventory.iron_ingot = (inventory.iron_ingot || 0) + opts.max
    },
    craft: async (item: string) => {
      actions.push(`craft:${item}`)
      if (item === 'iron_pickaxe' && (inventory.iron_ingot || 0) >= 3 && (inventory.stick || 0) >= 2) {
        inventory.iron_ingot -= 3
        inventory.stick -= 2
        inventory.iron_pickaxe = (inventory.iron_pickaxe || 0) + 1
        sit.pickLeft += 250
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
  await ctx.spares(540)

  const lumberCall = actions.find(a => a.startsWith('lumber:'))
  assert.ok(lumberCall, `must chop logs on surface before descending when sticks/wood insufficient for 540 swings, got: ${JSON.stringify(actions)}`)
  assert.ok(Number(lumberCall.split(':')[1]) >= 4, `must chop at least 4 logs, got ${lumberCall}`)
  assert.equal(inventory.iron_pickaxe, 1, 'must smelt carried raw_iron and craft iron_pickaxe using chopped wood')
  assert.ok(sit.pickLeft >= 540, `must stock pickaxes to cover wantSwings=540, got pickLeft=${sit.pickLeft}`)
  assert.ok((inventory.stone_pickaxe || 0) >= 3, `must craft spare stone pickaxes, got ${inventory.stone_pickaxe}`)
})

// ============================================================================
// W6-4b: GetWater before DeepLavaPortal, no dry surface digging, water/ledge hints
// ============================================================================

test('W6-4b: deepLavaPrice prices underground water above surface GetWater so A* fetches surface water first (Slot 4)', () => {
  const mk = (y: number, water: number) => {
    const s = emptyWorld()
    s.dimension = 'overworld'
    s.position = { x: 200, y, z: -120 }
    s.resources = { bucket: 1, water, lighter: 1, stone_tool: 1, food: 8 }
    s.inventory = {
      stone_pickaxe: 1,
      ...(water ? { water_bucket: 1 } : { bucket: 1 }),
      flint_and_steel: 1,
      oak_log: 4,
      crafting_table: 1,
      cooked_beef: 8
    }
    s.facts.lava = fact(null, 'observed', 0, 0)
    s.facts.lava_empty_searches = fact(8, 'observed', 0)
    return s
  }

  assert.equal(deepLavaPrice(mk(64, 1)).water, 0)
  assert.equal(deepLavaPrice(mk(64, 0)).water, 180)
  assert.equal(deepLavaPrice(mk(16, 0)).water, 120)

  const registry = speedrunRegistry({ deepLava: true })
  const drySurface = mk(64, 0)
  const route = plan(registry, drySurface, q => knows(q, 'portal'))
  assert.equal(route.steps[0]?.id, 'GetWater', `must choose GetWater before DeepLavaPortal at y=64, got ${route.steps.map(s => s.id).join(' -> ')}`)
  assert.equal(route.steps[1]?.id, 'DeepLavaPortal')

  // DeepLavaPortal remains executable as a fallback if GetWater is unavailable (no hard gate).
  assert.equal(registry.get('DeepLavaPortal')!.preconditions(drySurface), true)
})

test('W6-4b: runDeepLava on surface with empty bucket scoops once and returns without digging dry stairs (Slot 4)', async () => {
  let time = 0
  const at = { x: 200, y: 63, z: -120 }
  const calls: Array<{ method: string; params: any }> = []
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => false,
    water: () => false,
    prepare: async () => {},
    hear: true,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      time += 1000
      if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
      return { status: 'done', detail: {} }
    },
    cast: async () => ({ status: 'done', detail: {} })
  }

  const res = await runDeepLava(port, 600)
  assert.match(res, /воды рядом нет/, `expected immediate surface-water return, got: ${res}`)
  assert.equal(calls.filter(c => c.method === 'bucket').length, 1, 'should attempt one surface water scoop')
  assert.equal(calls.filter(c => c.method === 'dig_down' || c.method === 'tunnel').length, 0, 'must not dig dry stairs from surface')
})

test('W6-4b: runDeepLava underground scoops hit waterHint and follows ledgeReport direction= hint', async () => {
  // Part A: hitting water while dry underground opens a window via portal waterHint and fills the bucket.
  {
    let time = 0
    let at = { x: 10, y: 16, z: 20 }
    let water = false
    let portal = false
    const calls: Array<{ method: string; params: any }> = []
    const port = {
      now: () => time,
      stopped: () => false,
      position: () => ({ ...at }),
      portal: () => portal,
      water: () => water,
      prepare: async () => {},
      hear: false,
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        time += 1000
        if (method === 'observe') {
          const blocks = water ? [{ name: 'lava', nearest: { x: at.x + 2, y: at.y, z: at.z }, remembered: false }] : []
          return { status: 'done', detail: { blocks } }
        }
        if (method === 'dig_down') return { status: 'done', detail: { stopped: 'вода у 10,15,19 — дальше не копаю' } }
        if (method === 'portal' && params.waterHint) { water = true; return { status: 'done', detail: {} } }
        return { status: 'done', detail: {} }
      },
      cast: async () => { portal = true; return { status: 'done', detail: {} } }
    }
    const res = await runDeepLava(port, 120)
    assert.equal(res, 'портал подтверждён')
    const hintCall = calls.find(c => c.method === 'portal' && c.params?.waterHint)
    assert.deepEqual(hintCall?.params?.waterHint, { x: 10, y: 15, z: 19 })
  }

  // Part B: ledgeReport direction=west hint switches next dig_down straight to west.
  {
    let time = 0
    let at = { x: 10, y: 16, z: 20 }
    let digCount = 0
    const dirsUsed: string[] = []
    const port = {
      now: () => time,
      stopped: () => false,
      position: () => ({ ...at }),
      portal: () => false,
      water: () => true,
      prepare: async () => {},
      hear: false,
      act: async (method: string, params: any = {}) => {
        time += 1000
        if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
        if (method === 'dig_down') {
          dirsUsed.push(params.direction)
          digCount++
          if (digCount === 1) {
            return { status: 'done', detail: { stopped: 'под ступенькой пусто на 5 бл. (пещера) — опора рядом на западе (direction=west)' } }
          }
          at = { ...at, y: at.y - 8, x: at.x - 8 }
          return { status: 'done', detail: { stopped: 'NIGHT_RISK: stop test' } }
        }
        return { status: 'done', detail: {} }
      },
      cast: async () => ({ status: 'done', detail: {} })
    }
    await runDeepLava(port, 120)
    assert.deepEqual(dirsUsed, ['north', 'west'], `must follow direction=west hint instead of rotating clockwise to east, got ${JSON.stringify(dirsUsed)}`)
  }
})

test('W6-4b: portal-kit.ts kitWaterHere skips 8-block waterHint when goto stopped 23 blocks away (Slot 4)', async () => {
  const source = campaignTs()
  const kitWaterCode = declarationsOf(source, 'kitWaterHere')
  const inventory: Record<string, number> = { bucket: 1 }
  const calls: Array<{ method: string; params: any }> = []
  let rememberedWater: any = { x: 219, y: 22, z: -121 }
  const ctx: any = {
    process: { env: {} },
    OW_HEAR: false,
    died: false,
    strategyInterrupted: false,
    stairEntrance: null,
    surfaceShaft: null,
    knownWater: rememberedWater,
    setKnownWater: (v: any) => { rememberedWater = v; ctx.knownWater = v },
    state: { pos: { x: 217, y: 45, z: -119 }, inventory },
    sit: { surface: false, night: false },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: (k: any) => (typeof k === 'string' ? (inventory[k] || 0) : 0),
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      // goto fails to reach (219, 22, -121) and stays 23 blocks above at y=45.
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(kitWaterCode + '\nthis.kitWaterHere = kitWaterHere', { loader: 'ts' }).code, cjsContext(ctx))
  const got = await ctx.kitWaterHere()
  assert.equal(got, false)
  assert.equal(calls.filter(c => c.method === 'goto').length, 1, 'should attempt goto toward knownWater before checking arrival distance')
  assert.equal(calls.filter(c => c.method === 'portal' && c.params?.waterHint).length, 0,
    'must not call 8-block portal waterHint when 23 blocks away from knownWater')
  assert.ok(rememberedWater !== null, 'must keep knownWater remembered when goto stopped far away')
})

test('W6-4b: kit.ts smeltAll breaks immediately on missing furnace for raw meat instead of retrying 3x (Slot 4)', async () => {
  const source = campaignTs()
  const smeltCode = declarationsOf(source, 'smeltAll')
  const inventory: Record<string, number> = { porkchop: 7, oak_planks: 8, cobblestone: 6 }
  const smeltCalls: any[] = []
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    RAW: /^(porkchop|beef|mutton|chicken|rabbit|cod|salmon)$/,
    state: { inventory },
    dim: () => 'overworld',
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    planksFor: () => null,
    refresh: async () => {},
    unclutter: async () => {},
    ensureTable: async () => {},
    mineSeenAll: async () => {},
    craft: async () => false,
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'smelt') {
        smeltCalls.push(params)
        return { status: 'failed', error: 'печки нет: на крафт не хватает камня (6 из 8)' }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(smeltCode + '\nthis.smeltAll = smeltAll', { loader: 'ts' }).code, cjsContext(ctx))
  await ctx.smeltAll('porkchop', 'cooked_porkchop')
  assert.equal(smeltCalls.length, 1, `must stop after 1 failed smelt when furnace is missing for raw meat, got ${smeltCalls.length}`)
})

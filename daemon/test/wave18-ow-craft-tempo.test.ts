'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import * as vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'

const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const Block = require('prismarine-block')(mcData)

import { statementOf, declarationsOf, bodySource } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W18-1: craft.ts skips wall-occluded crafting table & craft-confirmed uses game-clock + sneak=false
// ============================================================================

test('W18-1a: ensureTable skips wall-occluded crafting_table 2 blocks away and places fresh reachable table (w17c-l2-ow slot-1)', async () => {
  const craftFile = path.join(__dirname, '../src/actions/craft.ts')
  const realRequire = createRequire(craftFile)
  const keyOf = (p: any) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`

  // Bot stands at (21.5, 63, 8.5). Solid stone wall at x=22 (all around y=62..65, z=7..9).
  // Village crafting table sits behind the wall at (23, 63, 8) — distance 2, but 100% occluded!
  const world = new Map<string, string>([
    ['23,63,8', 'crafting_table'],
    ['22,63,8', 'stone'],
    ['22,64,8', 'stone'],
    ['22,63,7', 'stone'],
    ['22,64,7', 'stone'],
    ['22,63,9', 'stone'],
    ['22,64,9', 'stone'],
    ['23,64,8', 'stone'],
    ['23,62,8', 'stone']
  ])
  let placedAt: any = null
  const tableId = mcData.blocksByName.crafting_table.id
  const bot: any = {
    registry: mcData,
    entity: { position: new Vec3(21.5, 63, 8.5), height: 1.8, onGround: true },
    entities: {},
    inventory: {
      items: () => [{ name: 'crafting_table', type: mcData.itemsByName.crafting_table.id, count: 1 }]
    },
    recipesFor: () => [],
    blockAt: (p: any) => {
      const f = p.floored()
      const name = world.get(keyOf(f)) || 'air'
      const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0)
      b.position = f
      b.shapes = b.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []
      return b
    },
    findBlocks: ({ matching, maxDistance }: any) => {
      if (!matching.includes(tableId)) return []
      const out: any[] = []
      for (const [k, v] of world.entries()) {
        if (v !== 'crafting_table') continue
        const [x, y, z] = k.split(',').map(Number)
        const p = new Vec3(x, y, z)
        if (p.distanceTo(bot.entity.position) <= maxDistance) out.push(p)
      }
      // Return the occluded village table FIRST (closer/older) to verify LOS filtering!
      return out.sort((a, b) => (a.x === 23 ? -1 : b.x === 23 ? 1 : 0))
    },
    findBlock: () => bot.blockAt(new Vec3(23, 63, 8)),
    pathfinder: { goto: async () => { throw new Error('should not walk to occluded table when carrying one') }, setGoal: () => {} }
  }
  const context: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === './place') {
        const real = realRequire(name)
        return {
          ...real,
          place: async () => {
            placedAt = { x: 20, y: 63, z: 8 }
            world.set('20,63,8', 'crafting_table')
            return { placed: 'crafting_table', at: placedAt }
          }
        }
      }
      return realRequire(name)
    }
  }
  vm.runInNewContext(bodySource(craftFile), cjsContext(context))
  const tbl = await context.module.exports.ensureTable({ bot, mcData }, { aborted: false, onAbort: [] })
  assert.ok(placedAt, 'must place a fresh crafting_table instead of selecting occluded (23,63,8)')
  assert.equal(keyOf(tbl.position), '20,63,8', `must return the freshly placed table at 20,63,8, got ${keyOf(tbl.position)}`)
})

test('W18-1b: craftConfirmed clears sneak before activateBlock and times out on game-clock (4000ms nominal, not 2 game min at 400 TPS)', async () => {
  const ccFile = path.join(__dirname, '../src/craft-confirmed.ts')
  const realRequire = createRequire(ccFile)
  const bot: any = new EventEmitter()
  const controls: Array<[string, boolean]> = []
  let activated = 0
  bot.currentWindow = null
  bot.registry = mcData
  bot.inventory = { slots: [], selectedItem: null }
  bot.setControlState = (k: string, v: boolean) => { controls.push([k, v]) }
  bot.activateBlock = async () => { activated++ }

  let gameTimeoutMs = 0
  const timers: Array<() => void> = []
  const wallTimers: Array<ReturnType<typeof setTimeout>> = []
  const context: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === './game-clock') {
        const real = realRequire(name)
        return {
          ...real,
          setTimeout: (fn: () => void, ms: number) => { gameTimeoutMs = ms; timers.push(fn); return fn },
          clearTimeout: () => {},
          wall: {
            ...real.wall,
            setTimeout: (fn: () => void, ms: number) => { const t = setTimeout(fn, ms); wallTimers.push(t); return t },
            clearTimeout: (t: any) => clearTimeout(t)
          }
        }
      }
      return realRequire(name)
    }
  }
  vm.runInNewContext(bodySource(ccFile), cjsContext(context))
  try {
    const p = context.module.exports.craftConfirmed(bot, { result: { id: 1, count: 1 }, delta: [] }, 1, { position: new Vec3(0, 64, 0) })
    assert.equal(timers.length, 1, 'openTable must register a game-clock timeout')
    assert.ok(gameTimeoutMs <= 4500, `game-clock timeout must be <= 4500ms, got ${gameTimeoutMs}`)
    timers[0]()
    await assert.rejects(p, /windowOpen: crafting table did not open/)
    assert.equal(activated, 1)
    assert.ok(controls.some(([k, v]) => k === 'sneak' && v === false), 'must clear sneak before activateBlock')
  } finally {
    for (const t of wallTimers) clearTimeout(t)
  }
})

// ============================================================================
// W18-2: strategy-bridge.ts passes ND_OW_SCOUT_MS (60s) into scoutStructures
// ============================================================================

test('W18-2: strategy-bridge scoutStructures honors ND_OW_SCOUT_MS=60000 instead of hardcoding 180s (saves 2 min/seed)', async () => {
  const source = campaignTs()
  const execCode = declarationsOf(source, 'executeStrategy')
  let passedBudget: number | undefined
  const ctx: any = {
    process: { env: { ND_OW_SCOUT_MS: '60000' } },
    require: (id: string) => {
      if (/structure-search/.test(id)) {
        return {
          scoutStructures: async (_port: any, spentMs: number, budgetMs?: number) => {
            passedBudget = budgetMs
            return { spentMs: budgetMs ?? 180000, found: false, blocked: false }
          }
        }
      }
      throw new Error(`unexpected require: ${id}`)
    },
    state: { pos: { x: 0, y: 64, z: 0 }, health: 20, food: 20, inventory: {} },
    sit: { surface: true, night: false },
    known: {},
    died: false,
    strategyInterrupted: false,
    setStrategyExecuting: () => {},
    setStrategyInterrupted: () => {},
    routeStructureSeconds: 0,
    setRouteStructureSeconds: (v: number) => { ctx.routeStructureSeconds = v },
    gameClock: { now: () => 0 },
    structureValue: { NIGHT_SECONDS: 4 },
    dayLeft: () => 500,
    act: async () => ({ status: 'done', detail: {} }),
    quickHunt: async () => {},
    graphFact: () => {},
    log: () => {},
    have: () => 0,
    dim: () => 'overworld',
    y: () => 64,
    sense: async () => {},
    refresh: async () => {},
    setStage: () => {},
    stage: 'iron'
  }
  const vmCtx = cjsContext(withSetters(ctx))
  vmCtx.require = ctx.require
  vm.runInNewContext(
    transformSync(execCode + '\nthis.executeStrategy = executeStrategy', { loader: 'ts' }).code,
    vmCtx
  )
  await ctx.executeStrategy({ skill: 'scoutStructures' }, new AbortController().signal)
  assert.equal(passedBudget, 60000, `scoutStructures must receive ND_OW_SCOUT_MS=60000, got ${passedBudget}`)
  assert.equal(ctx.routeStructureSeconds, 60)
})

// ============================================================================
// W18-3: iron takes 6 logs before descending without coal; cast drops unusable shore in 2 tries -> deepCast
// ============================================================================

test('W18-3a: iron fastKit chops 6 logs when coal < 2 (avoiding slot-2 10m fuel starvation at y=16), and 4 logs when coal >= 2', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")

  const runCase = async (coalCount: number) => {
    const inventory: Record<string, number> = {
      stone_pickaxe: 1, oak_log: 4, flint_and_steel: 1, ...(coalCount ? { coal: coalCount } : {})
    }
    const pos = { x: 0, y: 64, z: 0 }
    const lumberTargets: number[] = []
    const noop = async () => {}
    const ctx: any = {
      process: { env: { ND_OW_FAST_KIT: '1', ND_OW_IRON_MEMORY: '0', ND_OW_IRON_WANDER: '0' } },
      OW_DEEP: true, OW_HEAR: false, castSurfaceFailed: false, fightGearWanted: false,
      known: {}, skyLavaSeen: null,
      state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
      sit: { surface: true, night: false, pickLeft: 120, free: 20 },
      died: false, strategyInterrupted: false, ironRuns: 0, ironLeg: 0, ironBlocked: new Set(), stage: 'iron',
      LOGS: /_(log|stem)$/, COBBLE: /^cobblestone$/, FOOD: /^cooked_/, PICK_IRON: /^(iron|diamond)_pickaxe$/,
      ARMOR_SLOT: {}, ARMOR_COST: {}, FOOD_STOCK: 6,
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
      y: () => pos.y, dim: () => 'overworld', portalBuckets: () => 1, lighter: () => true, rodsNow: () => 0,
      fightReady: () => false, worn: () => true, gearWorth: () => ({ missing: false, take: false, line: '' }),
      weakAndHungry: () => false, owFastTrack: () => true, foodUnits: () => 10,
      woodNow: () => inventory.oak_log || 0,
      goldOn: () => false, shieldOn: () => true,
      sense: noop, refresh: noop, readMemory: noop, cook: noop, recoverGuard: noop, spares: noop,
      lightUp: noop, mineSeenAll: noop, mobInTheWay: async () => false, torches: noop, bucketOnTheWay: noop,
      listenForLava: noop, ironToSmelt: () => 4, smeltAll: noop, spendIron: noop, wearGold: noop,
      fastIronAnchor: async () => true, earlyFlint: async () => true, toSurface: async () => false,
      nightGuard: noop, nightHold: () => false, quickHunt: noop, surfaceLavaSurvey: noop,
      setShaftWaterSeen: () => {}, log: () => {}, unclutter: noop,
      lumber: async (n: number) => { lumberTargets.push(n); inventory.oak_log = n },
      descend: async () => { pos.y = 16; inventory.raw_iron = 4 },
      act: async () => ({ status: 'done', detail: {} }),
      defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
    }
    vm.createContext(cjsContext(withSetters(ctx)))
    vm.runInContext(ironStage, ctx)
    await ctx.iron()
    return lumberTargets
  }

  assert.deepEqual(await runCase(0), [6], 'with 0 coal and 4 logs, fastKit must top up to 6 logs before descending')
  assert.deepEqual(await runCase(3), [], 'with >= 2 coal and 4 logs, fastKit does not chop extra wood')
})

test('W18-3b: cast under OW_DEEP drops unusable shore ("места на берегу нет") after 2 tries and immediately enters deepCast (slot-3)', async () => {
  const source = campaignTs()
  const castStage = statementOf(source, "defStage('cast',")
  const inv: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, cobblestone: 32 }
  let portalCalls = 0
  let deepCastCalls = 0
  const ctx: any = {
    process: { env: { ND_OW_KIT_FRAME: '1', ND_CAST_SAME_FAIL: '0' } },
    OW_DEEP: true,
    castRuns: 0,
    died: false,
    strategyInterrupted: false,
    known: { lava: { x: 198, y: 66, z: 13 }, portal: null },
    deepLava: null,
    lavaBad: () => false,
    lavaSourceKnown: true,
    skyLavaSeen: { x: 198, y: 66, z: 13 },
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    state: { pos: { x: 201, y: 69, z: 9 }, health: 20, food: 20, inventory: inv, playPolicy: { mode: 'speedrun' } },
    sit: { surface: true, night: false },
    have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    lighter: () => true,
    goldOn: () => true,
    sense: async () => {},
    readMemory: async () => {},
    weakAndHungry: () => false,
    owFastTrack: () => true,
    surfaceLavaNear: () => true,
    skyLavaLook: async () => null,
    lavaAtSeenRuins: async () => false,
    dayLavaStep: async () => false,
    ensureFlint: async () => true,
    lootSeenStructures: async () => false,
    recoverGuard: async () => {},
    unclutter: async () => {},
    goToward: async () => {},
    walkAway: async () => { ctx.state.pos.x += 4 },
    setLavaSourceKnown: () => {},
    setSkyLookAt: () => {},
    setSkyLavaSeen: (v: any) => { ctx.skyLavaSeen = v },
    log: () => {},
    deepCast: async () => { deepCastCalls++ },
    castForKit: async () => {
      portalCalls++
      return { status: 'done', detail: { stopped: 'места на берегу нет: берег не твёрдый (31)' } }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(castStage, ctx)
  await ctx.cast()

  assert.equal(portalCalls, 2, `unusable shore under OW_DEEP must drop after 2 tries (not 4), got ${portalCalls}`)
  assert.equal(deepCastCalls, 1, 'must immediately transition into deepCast once unusable shore is dropped')
  assert.equal(ctx.known.lava, null)
})

// ============================================================================
// W18-4: foodRun skips 64-bl wanders with ready kit + >=3 food; cook stops doomed batch without cobble
// ============================================================================

test('W18-4: foodRun skips blind 64-block wanders when kit + >=3 food are held (slot-4), and cook stops doomed smelt loop without cobble (slot-3)', async () => {
  const source = campaignTs()
  const foodCode = declarationsOf(source, 'foodRun', 'cook', 'furnaceBack')

  // Part A: foodRun with bucket + flint_and_steel + cooked_mutton x3 + food=16, 0 visible animals -> 0 walkAway calls!
  {
    const inv: Record<string, number> = { bucket: 1, flint_and_steel: 1, cooked_mutton: 3 }
    let walkCalls = 0
    const ctx: any = {
      process: { env: { ND_OW_FOOD_VISIBLE: '1' } },
      OW_DEEP: true,
      state: { pos: { x: 0, y: 64, z: 0 }, health: 20, food: 16, inventory: inv, playPolicy: { mode: 'speedrun' } },
      sit: { surface: true, night: false, dusk: false, foes: 0 },
      died: false,
      known: { portal: null },
      foodSpentMs: 0,
      huntWool: false,
      wantBeds: 0,
      RAW: /^(beef|porkchop|mutton|chicken|rabbit)$/,
      FOOD: /^cooked_/,
      LOGS: /_log$/,
      COBBLE: /^cobblestone$/,
      FOOD_CAP_MS: 180000,
      gameClock: { now: () => 1000 },
      have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
      y: () => 64,
      dim: () => 'overworld',
      netherFoodHave: () => 3,
      netherFoodNeed: () => 4,
      entrySupplies: () => true,
      foodShort: () => 2,
      weakAndHungry: () => false,
      nightWork: () => false,
      makeBed: async () => {},
      sense: async () => {},
      refresh: async () => {},
      toSurface: async () => true,
      unclutter: async () => {},
      nightGuard: async () => {},
      recoverGuard: async () => {},
      smeltAll: async () => {},
      log: () => {},
      walkAway: async () => { walkCalls++; return { status: 'done' } },
      act: async () => ({ status: 'done', detail: { entities: [], blocks: [] } })
    }
    vm.runInNewContext(
      transformSync(foodCode + '\nthis.foodRun = foodRun', { loader: 'ts' }).code,
      cjsContext(withSetters(ctx))
    )
    await ctx.foodRun()
    assert.equal(walkCalls, 0, 'must NOT wander 64 blocks away from water/portal when carrying kit + >=3 food')
  }

  // Part B: cook with porkchop + mutton + beef, 0 furnace, 0 cobble -> only 1 initial smeltAll attempt before mining stone!
  {
    const inv: Record<string, number> = { porkchop: 5, mutton: 2, beef: 2, oak_planks: 8 }
    const calls: string[] = []
    const ctx: any = {
      process: { env: {} },
      OW_DEEP: true,
      state: { pos: { x: 0, y: 64, z: 0 }, health: 20, food: 18, inventory: inv },
      sit: { surface: true, night: false, dusk: false, foes: 0 },
      died: false,
      known: { portal: null },
      RAW: /^(beef|porkchop|mutton|chicken|rabbit)$/,
      COBBLE: /^cobblestone$/,
      ROUTE_COOKED_HUNGER: { cooked_porkchop: 8, cooked_mutton: 6, cooked_beef: 8 },
      routeCookedHunger: () => 0,
      have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
      dim: () => 'overworld',
      refresh: async () => {},
      sense: async () => {},
      log: () => {},
      smeltAll: async (from: string, to: string) => {
        calls.push(`smelt:${from}:cobble=${inv.cobblestone || 0}`)
        if ((inv.cobblestone || 0) >= 8) {
          inv[to] = (inv[to] || 0) + (inv[from] || 0)
          inv[from] = 0
        }
      },
      act: async (m: string, p: any = {}) => {
        calls.push(`${m}:${p.block || ''}`)
        if (m === 'mine' && p.block === 'stone') inv.cobblestone = 8
        return { status: 'done', detail: {} }
      }
    }
    vm.runInNewContext(
      transformSync(foodCode + '\nthis.cook = cook', { loader: 'ts' }).code,
      cjsContext(withSetters(ctx))
    )
    await ctx.cook()
    const preMineSmelts = calls.slice(0, calls.indexOf('mine:stone')).filter(c => c.startsWith('smelt:'))
    assert.equal(preMineSmelts.length, 1, `must stop doomed initial batch after 1st miss when cobble < 8, got ${JSON.stringify(calls)}`)
    assert.equal(inv.cooked_porkchop, 5)
    assert.equal(inv.cooked_mutton, 2)
    assert.equal(inv.cooked_beef, 2)
  }
})

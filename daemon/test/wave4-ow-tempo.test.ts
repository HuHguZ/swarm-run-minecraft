'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as path from 'node:path'
import * as vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { transformSync } from 'esbuild'
import { conversionFuels, pickFuel } from '../src/containers/fuel'
const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const Item = (require('prismarine-item') as typeof import('prismarine-item').default)(mcData)
const windows = (require('prismarine-windows') as typeof import('prismarine-windows').default)(mcData as any)

import { partSource, statementOf } from './source-fixture'
import { CAMPAIGN, campaignRequire, campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'
import { REPO_ROOT } from '../src/paths'

// ============================================================================
// W4-4a & W4-4c: night-work-step.ts listen:16 throttling & canCraftPick table check
// ============================================================================

function nightWorkFixture (env: Record<string, string> = {}, extraInv: Record<string, number> = {}) {
  const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
  const calls: Array<{ method: string; params: any }> = []
  const logs: string[] = []
  let clockMs = 1000
  const inventory: Record<string, number> = {
    water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 1, cobblestone: 64, crafting_table: 1, ...extraInv
  }
  const ctx: any = {
    process: { env: { ND_NIGHT_WORK_SAFE: '0', ...env } },
    require: campaignRequire,
    path,
    __dirname: path.join(__dirname, '..'),
    state: { pos: { x: -131, y: 20, z: -16 }, health: 20, food: 20, inventory, dimension: 'overworld' },
    sit: { surface: false, night: true, pickLeft: 100, foes: 0, work: { sealed: true, floor: true, walls: 4, roof: true, block: 12, sky: 0 } },
    known: {},
    knownWater: null,
    died: false,
    strategyInterrupted: false,
    stage: '-',
    OW_HEAR: true,
    heardLava: null,
    DEEP_Y: -54,
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    CAVE_FOES: /^(zombie|skeleton|creeper)$/,
    MOB_BLOCKED: /дойдёт до меня|блоках (впереди|позади|снизу|сверху)|бл. (снизу|сверху)|CAST_UNSAFE/,
    FOOD: /cooked_/,
    RAW: /^(beef|porkchop)$/,
    lavaSourceKnown: false,
    stairEntrance: { y: 64 },
    surfaceShaft: null,
    gameClock: { now: () => clockMs },
    log: (line: string) => logs.push(line),
    dim: () => ctx.state.dimension,
    y: () => ctx.state.pos.y,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
    lighter: () => inventory.flint_and_steel || inventory.fire_charge || 0,
    portalBuckets: () => 1,
    READY: { nether: () => true, cast: () => !!ctx.have(/bucket$/) && !!ctx.lighter() },
    portalFar: () => Infinity,
    near3: (q: any, d: number) => !!q && Math.hypot(q.x - ctx.state.pos.x, q.y - ctx.state.pos.y, q.z - ctx.state.pos.z) <= d,
    lavaApproachSeconds: () => 100,
    shieldOn: () => true,
    netherFoodNeed: () => 3,
    readMemory: async () => {},
    refresh: async () => {},
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => true,
    spendIron: async () => {},
    torches: async () => {},
    smeltAll: async () => {},
    cook: async () => {},
    kitWaterHere: async () => false,
    approachCastLava: async () => {},
    castForKit: async () => ({ detail: { stopped: 'нет' } }),
    enterNether: async () => {},
    leaveWater: async () => {},
    intelligence: {
      environment: { observe: async () => ({ health: ctx.state.health }) },
      registry: { get: () => ({ estimateRisk: () => 0.02 }) }
    },
    structureValue: { SECONDS: { iron: 152 } },
    call: async () => ({ detail: { spots: [] } }),
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'dig_down') {
        return { status: 'done', detail: { stopped: 'вода впереди' } }
      }
      if (method === 'tunnel') {
        return { status: 'done', detail: { stopped: 'вода впереди' } }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(
    transformSync(nightWork + '\nthis.work=nightWorkStep', { loader: 'ts' }).code,
    cjsContext(withSetters(ctx))
  )
  return { ctx, calls, inventory, logs, setClock: (ms: number) => { clockMs = ms } }
}

test('W4-4a: nightWorkStep throttles portal cast listen:16 at the same spot and re-listens after >= 8 vertical or >= 12 flat blocks', async () => {
  const f = nightWorkFixture()
  // 4 consecutive steps at the exact same coordinates -> only 1 listen:16 call!
  for (let i = 0; i < 4; i++) await f.ctx.work()
  const listensAtSpot = f.calls.filter(c => c.method === 'portal' && c.params?.listen === 16).length
  assert.equal(listensAtSpot, 1, `expected 1 listen:16 at stationary spot, got ${listensAtSpot}`)

  // Move 3 blocks (still within 12 flat / 8 vertical) -> still cached!
  f.ctx.state.pos.x += 3
  await f.ctx.work()
  assert.equal(f.calls.filter(c => c.method === 'portal' && c.params?.listen === 16).length, 1)

  // Descend 8 blocks vertically -> triggers a fresh listen:16!
  f.ctx.state.pos.y -= 8
  await f.ctx.work()
  assert.equal(f.calls.filter(c => c.method === 'portal' && c.params?.listen === 16).length, 2)

  // Move 12 blocks horizontally -> triggers a 3rd listen:16!
  f.ctx.state.pos.x += 12
  await f.ctx.work()
  assert.equal(f.calls.filter(c => c.method === 'portal' && c.params?.listen === 16).length, 3)
})

test('W4-4c: nightWorkStep does not try 8 dig_down/tunnel directions when pickLeft < 45 and crafting_table + planks are missing (Slot 1 +36m)', async () => {
  const f = nightWorkFixture({}, { crafting_table: 0, stick: 4, cobblestone: 120 })
  f.ctx.sit.pickLeft = 42
  await f.ctx.work()
  const digCalls = f.calls.filter(c => c.method === 'dig_down' || c.method === 'tunnel')
  assert.equal(digCalls.length, 0, 'must not spam 8 dig_down/tunnel directions when no table/planks exist to craft a replacement pick')
})

// ============================================================================
// W4-4a: deep-cast.ts listenForLava throttling
// ============================================================================

test('W4-4a: deep-cast listenForLava throttles empty listen:16 calls within 12 flat / 8 vertical blocks', async () => {
  const deepPart = partSource(CAMPAIGN, 'deep-cast', { ts: true })
  const calls: Array<{ method: string; params: any }> = []
  let nowMs = 5000
  const ctx: any = {
    OW_HEAR: true,
    DEEP_Y: -54,
    state: { pos: { x: 10, y: 16, z: 10 }, inventory: {} },
    sit: { pickLeft: 200 },
    died: false,
    strategyInterrupted: false,
    known: {},
    descendLava: null,
    deepLava: null,
    heardLava: null,
    surfaceShaft: null,
    shaftWaterSeen: null,
    knownWater: null,
    gameClock: { now: () => nowMs },
    log: () => {},
    have: () => 0,
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    lighter: () => true,
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    near3: () => false,
    mobInTheWay: async () => false,
    cavesFoes: () => null,
    recoverGuard: async () => {},
    craft: async () => false,
    spares: async () => {},
    unclutter: async () => {},
    ensurePreNetherKit: async () => {},
    descend: async () => {},
    castForKit: async () => ({ detail: {} }),
    toShaftColumn: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      return { status: 'done', detail: { heard: [] } }
    }
  }
  vm.runInNewContext(
    transformSync(deepPart + '\nthis.listenForLava=listenForLava', { loader: 'ts' }).code,
    cjsContext(withSetters(ctx))
  )
  await ctx.listenForLava('leg1')
  ctx.state.pos.x += 3
  await ctx.listenForLava('leg2')
  ctx.state.pos.x += 3
  await ctx.listenForLava('leg3')
  assert.equal(calls.filter(c => c.method === 'portal' && c.params?.listen === 16).length, 1, 'must throttle repeated empty listen:16 within 12 blocks')
  ctx.state.pos.x += 10
  await ctx.listenForLava('leg4')
  assert.equal(calls.filter(c => c.method === 'portal' && c.params?.listen === 16).length, 2, 'must re-listen once moved >= 12 blocks')
})

// ============================================================================
// W4-4b: actions/craft.ts deferred table reclamation + crafting_table-only drop filter
// ============================================================================

test('W4-4b: craft() defers table reclamation past craftConverted verification and filters drops strictly to crafting_table', async t => {
  const craftMod: typeof import('../src/actions/craft') = require('../src/actions/craft')
  const runtimeMod: typeof import('../src/conversions/runtime') = require('../src/conversions/runtime')
  const dropsMod: typeof import('../src/drops') = require('../src/drops')
  const syncMod: typeof import('../src/invsync') = require('../src/invsync')
  const digReceiptMod: typeof import('../src/environments/dig-receipt') = require('../src/environments/dig-receipt')

  const bot: any = new EventEmitter()
  bot._client = new EventEmitter()
  bot.registry = mcData
  bot.version = '1.21.11'
  bot.entity = { id: 1, position: new Vec3(0.5, 50, 0.5) }
  bot.entities = {}
  bot.inventory = windows.createWindow(0, 'minecraft:inventory', 'inventory')
  // Slot 1 scenario: 2 stone pickaxes in inventory, 3 cobble, 2 sticks, 1 crafting_table.
  bot.inventory.updateSlot(9, new Item(mcData.itemsByName.stone_pickaxe.id, 1))
  bot.inventory.updateSlot(10, new Item(mcData.itemsByName.stone_pickaxe.id, 1))
  bot.inventory.updateSlot(11, new Item(mcData.itemsByName.cobblestone.id, 3))
  bot.inventory.updateSlot(12, new Item(mcData.itemsByName.stick.id, 2))
  bot.inventory.updateSlot(13, new Item(mcData.itemsByName.crafting_table.id, 1))

  const tablePos = new Vec3(1, 50, 0)
  const tableBlock = { name: 'crafting_table', position: tablePos }
  let tableStanding = true
  bot.blockAt = (p: any) => p.equals(tablePos) && tableStanding ? tableBlock : { name: 'air', position: p }
  bot.findBlock = () => tableStanding ? tableBlock : null
  bot.canDigBlock = () => true
  bot.equip = async () => {}
  bot.unequip = async () => {}
  bot.lookAt = async () => {}
  bot.dig = async () => { tableStanding = false }
  bot.pathfinder = { setGoal: () => {}, goto: async () => {} }
  bot.clearControlStates = () => {}

  const session: any = {
    bot,
    mcData,
    _ndOwnTables: new Map([['1,50,0', tablePos.clone()]])
  }

  let verifyOrder: string[] = []
  let capturedMatch: any = null

  t.mock.method(syncMod, 'refresh', async () => true)
  t.mock.method(digReceiptMod, 'watchDigReceipt', () => ({ settle: async () => 'confirmed', close: () => {} }) as any)
  t.mock.method(dropsMod, 'collect', async (_b: any, _ctl: any, opts: any) => {
    verifyOrder.push('reclaim-collect')
    capturedMatch = opts.match
    // Simulate picking up ONLY the crafting_table (and also prove worn stone_pickaxe is rejected by match!).
    bot.inventory.updateSlot(14, new Item(mcData.itemsByName.crafting_table.id, 1))
  })
  t.mock.method(runtimeMod, 'craftConverted', async (sess: any) => {
    // While inside craftConverted, outer craft() MUST have enabled deferred reclamation!
    assert.equal(sess._ndDeferReclaim, true, 'outer craft() must enable _ndDeferReclaim during craftConverted')
    assert.ok(Array.isArray(sess._ndDeferredTables))
    sess._ndDeferredTables.push(tableBlock)
    // Simulate exact confirmed craft delta (2 -> 3 stone_pickaxe) before any table reclamation runs.
    bot.inventory.updateSlot(11, null)
    bot.inventory.updateSlot(12, null)
    bot.inventory.updateSlot(15, new Item(mcData.itemsByName.stone_pickaxe.id, 1))
    verifyOrder.push('craftConverted-verified')
    return { crafted: 'stone_pickaxe', count: 1 }
  })

  const res: any = await craftMod.craft(session, { aborted: false, onAbort: [] }, { item: 'stone_pickaxe', count: 1 })
  assert.equal(res.crafted, 'stone_pickaxe')
  assert.equal(res.tableBack, true)
  assert.deepEqual(verifyOrder, ['craftConverted-verified', 'reclaim-collect'], 'table reclaim must run strictly AFTER craftConverted verification')
  assert.equal(session._ndDeferReclaim, undefined, '_ndDeferReclaim must be restored after craft()')
  assert.ok(typeof capturedMatch === 'function', 'reclaimTable must pass a drop filter to drops.collect')
  assert.equal(capturedMatch({}, { name: 'crafting_table' }), true, 'must accept crafting_table drop')
  assert.equal(capturedMatch({}, { name: 'stone_pickaxe' }), false, 'must reject discarded worn stone_pickaxe drop')
  assert.equal(capturedMatch({}, { name: 'gravel' }), false, 'must reject pack-tidy clutter drops')
})

test('W4-4b: craft-confirmed preserves recipe result item name in putCursorAway', () => {
  const fs = require('node:fs') as typeof import('node:fs')
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'craft-confirmed.ts'), 'utf8')
  assert.match(src, /recipe\.result\.id[\s\S]{0,120}preserve\.add/, 'craftConfirmed must add recipe.result to preserve set')
})

// ============================================================================
test('a spare wooden pick smelts one item only when explicitly requested by smeltAll', () => {
  const bot = { inventory: { items: () => [{ name: 'wooden_pickaxe', count: 1 }, { name: 'stone_pickaxe', count: 1 }] } }
  assert.deepEqual(pickFuel(bot, 4, 'wooden_pickaxe'), { name: 'wooden_pickaxe', items: 1, spare: 1 })
  assert.equal(pickFuel(bot, 4, undefined), null)
  assert.deepEqual(conversionFuels(bot), [])
})

// W4-4c: kit.ts smeltAll coal radius 32 + obsolete wooden_pickaxe fuel & overworld.ts night coal tunnel
// ============================================================================

test('W4-4c: kit.ts smeltAll widens coal_ore search to radius 32 and can burn spare wooden_pickaxe when stone_pickaxe is carried', async () => {
  const source = campaignTs()
  const body = source.slice(source.indexOf('async function smeltAll ('), source.indexOf('async function lightUp ('))
  const calls: Array<{ m: string; p: any }> = []
  const state: any = { inventory: { raw_iron: 1, wooden_pickaxe: 1, stone_pickaxe: 1, oak_planks: 2, crafting_table: 1 }, pos: { x: 0, y: 16, z: 0 } }
  const have = (pat: any) => Object.entries(state.inventory).reduce((n, [k, v]) => n + ((typeof pat === 'string' ? k === pat : pat.test(k)) ? Number(v) : 0), 0)
  const ctx: any = {
    state, have, LOGS: /_(log|stem)$/, COBBLE: /^(cobblestone|cobbled_deepslate)$/, RAW: /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/,
    dim: () => 'overworld', died: false, strategyInterrupted: false,
    refresh: async () => {}, unclutter: async () => {}, ensureTable: async () => true,
    mineSeenAll: async () => {}, planksFor: () => null, craft: async () => false,
    log: () => {},
    act: async (m: string, p: any) => {
      calls.push({ m, p })
      if (m === 'smelt' && p.fuel === 'wooden_pickaxe') {
        state.inventory.raw_iron -= 1
        state.inventory.iron_ingot = (state.inventory.iron_ingot || 0) + 1
        state.inventory.wooden_pickaxe -= 1
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.createContext(cjsContext(ctx))
  vm.runInContext(transformSync(body, { loader: 'ts', format: 'cjs' }).code, ctx)
  await ctx.smeltAll('raw_iron', 'iron_ingot', { fetchCoal: true, max: 1 })
  assert.ok(calls.some(c => c.m === 'mine' && c.p.block === 'coal_ore,deepslate_coal_ore' && c.p.radius === 32), 'fetchCoal should scan radius 32')
  assert.ok(calls.some(c => c.m === 'smelt' && c.p.fuel === 'wooden_pickaxe'), 'should burn obsolete wooden_pickaxe instead of stalling')
  assert.equal(state.inventory.iron_ingot, 1)
})

test('W4-4c: iron stage underground at night digs short tunnel for coal instead of climbing to surface into night mobs (Slot 1 +18m)', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")
  const inventory: Record<string, number> = { raw_iron: 4, stone_pickaxe: 2, cobblestone: 64, flint_and_steel: 1 }
  const calls: Array<{ method: string; params: any }> = []
  let surfaced = 0
  const noop = async () => {}
  const ctx: any = {
    process: { env: {} },
    OW_DEEP: false, OW_HEAR: false, castSurfaceFailed: false, fightGearWanted: false,
    known: {}, state: { inventory, pos: { x: 44, y: 23, z: -89 }, health: 10, food: 9, dimension: 'overworld' },
    sit: { surface: false, night: true, pickLeft: 200, free: 20 },
    died: false, strategyInterrupted: false, ironRuns: 0, ironLeg: 0, ironBlocked: new Set(), stage: 'iron',
    LOGS: /_(log|stem)$/, COBBLE: /^cobblestone$/, FOOD: /^cooked_/, PICK_IRON: /^iron_pickaxe$/,
    ARMOR_SLOT: {}, ARMOR_COST: {}, FOOD_STOCK: 6,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => 23, dim: () => 'overworld', portalBuckets: () => 1, lighter: () => true, rodsNow: () => 0,
    fightReady: () => false, worn: () => true, gearWorth: () => ({ missing: false, take: false, line: '' }),
    weakAndHungry: () => false, owFastTrack: () => true, foodUnits: () => 0, woodNow: () => 0,
    goldOn: () => false, shieldOn: () => true,
    sense: noop, refresh: noop, readMemory: noop, cook: noop, recoverGuard: noop, unclutter: noop, spares: noop,
    lightUp: noop, mineSeenAll: async (blk: string) => { calls.push({ method: 'mineSeenAll', params: { blk } }) },
    mobInTheWay: async () => false, torches: noop, bucketOnTheWay: noop, listenForLava: noop,
    ironToSmelt: () => 3, smeltAll: noop, spendIron: noop, wearGold: noop,
    fastIronAnchor: async () => true, earlyFlint: async () => true, descend: noop,
    toSurface: async () => { surfaced++; return true },
    nightGuard: noop, nightHold: () => true, lumber: noop, quickHunt: noop, surfaceLavaSurvey: noop,
    setShaftWaterSeen: () => {}, log: () => {},
    act: async (method: string, params: any = {}) => { calls.push({ method, params }); return { status: 'done', detail: {} } },
    defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(ironStage, ctx)
  await ctx.iron()
  assert.equal(surfaced, 0, 'must NOT climb to surface at night for fuel when raw_iron is already mined')
  assert.ok(calls.some(c => c.method === 'tunnel' && c.params.length === 12), 'should dig short 12-block underground tunnel for coal')
  assert.ok(calls.some(c => c.method === 'mineSeenAll' && /coal_ore/.test(c.params.blk)), 'should collect exposed coal_ore after tunnel')
})

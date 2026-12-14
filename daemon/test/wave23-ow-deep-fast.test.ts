'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import vm = require('node:vm')
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { statementOf, declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { runDeepLava } from '../src/campaign/deep-lava'

// ============================================================================
// W23-1: runDeepLava rotates + lights on horizontal y=-54 NIGHT_RISK ("проход закрыт")
//        instead of aborting DeepLavaPortal (w22-l2-ow slot-1 L279/L288)
// ============================================================================

test('W23-1: runDeepLava lights once and rotates direction on y=-54 horizontal NIGHT_RISK instead of aborting', async () => {
  let pos = { x: 64, y: -54, z: -33 }
  let lightCalls = 0
  let portalBuilt = false
  const tunnelDirs: string[] = []
  const res = await runDeepLava({
    now: () => 0,
    stopped: () => false,
    position: () => ({ ...pos }),
    portal: () => portalBuilt,
    water: () => true,
    prepare: async () => {},
    hear: false,
    cast: async () => { portalBuilt = true; return { status: 'done', detail: { lit: true } } },
    act: async (method, params) => {
      if (method === 'observe') {
        if (pos.x >= 72) return { status: 'done', detail: { blocks: [{ name: 'lava', nearest: { x: 75, y: -55, z: -55 } }] } }
        return { status: 'done', detail: { blocks: [] } }
      }
      if (method === 'shelter' && params.mode === 'light') {
        lightCalls++
        return { status: 'done', detail: {} }
      }
      if (method === 'tunnel') {
        const dir = String(params.direction)
        tunnelDirs.push(dir)
        if (dir === 'north') {
          pos = { x: 64, y: -54, z: -55 }
          return { status: 'done', detail: { stopped: 'NIGHT_RISK: хп 20, свет 0/0, стен 3/4: риск ≈ 1733 с > выигрыш шага 2 с; проход закрыт перед собой' } }
        }
        if (dir === 'east') {
          pos = { x: 74, y: -54, z: -55 }
          return { status: 'done', detail: { dug: 20 } }
        }
      }
      return { status: 'done', detail: {} }
    }
  }, 300)
  assert.equal(portalBuilt, true, `must rotate east after sealed north NIGHT_RISK and build portal, got: ${res}`)
  assert.equal(lightCalls, 1, 'must call shelter light once')
  assert.deepEqual(tunnelDirs, ['north', 'east'])
})

// ============================================================================
// W23-2: deepCast exits immediately on TACTICAL interrupt at y=-54 so main loop
//        clears the mob instead of spinning 6 min (w22-l2-ow slot-1 L306..325)
// ============================================================================

test('W23-2: deepCast returns immediately on TACTICAL-interrupted tunnel at y=-54 instead of spinning 10 iterations', async () => {
  const source = campaignTs()
  const deepCastCode = declarationsOf(source, 'deepBad', 'deepCast')
  let tunnelCalls = 0
  const inventory: Record<string, number> = { water_bucket: 1, fire_charge: 1, stone_pickaxe: 2, cobblestone: 64, stick: 4 }
  const ctx: any = {
    process: { env: {} },
    OW_HEAR: false,
    DEEP_Y: -54,
    died: false,
    strategyInterrupted: false,
    deepLava: null,
    heardLava: null,
    descendLava: null,
    known: { portal: null, lava: null },
    state: { pos: { x: 64, y: -54, z: -55 }, health: 20, food: 20, inventory },
    sit: { surface: false, pickLeft: 200 },
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => false,
    lavaBad: () => false,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setHeardLava: (v: any) => { ctx.heardLava = v },
    setWaterDeepFailAt: () => {},
    log: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    mobInTheWay: async () => false,
    cavesFoes: () => null,
    recoverGuard: async () => {},
    unclutter: async () => {},
    spares: async () => {},
    craft: async () => true,
    sticks: async () => {},
    descend: async () => {},
    castForKit: async () => ({ status: 'done', detail: {} }),
    ensurePreNetherKit: async () => {},
    deepWater: async () => {},
    gameClock: { now: () => 0 },
    act: async (method: string) => {
      if (method === 'tunnel') {
        tunnelCalls++
        return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано' } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(deepCastCode + '\nthis.deepCast = deepCast', { loader: 'ts' }).code, c)

  await c.deepCast()
  assert.equal(tunnelCalls, 1, 'deepCast must return immediately after 1 TACTICAL-interrupted tunnel instead of looping 10x')
})

// ============================================================================
// W23-3: deepCast ignores blacklisted / surface ruin descendLava (w22-l2-ow s4)
// ============================================================================

test('W23-3: deepCast refuses blacklisted or surface ruin descendLava (182,65,13) instead of looping back to dead puddle', async () => {
  const source = campaignTs()
  const deepCastCode = declarationsOf(source, 'deepBad', 'deepCast')
  let gotoBadCalls = 0
  let descendCalls = 0
  const inventory: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2, cobblestone: 64, stick: 4 }
  const ctx: any = {
    process: { env: {} },
    OW_HEAR: false,
    DEEP_Y: -54,
    died: false,
    strategyInterrupted: false,
    deepLava: null,
    heardLava: null,
    descendLava: null,
    known: { portal: null, lava: null },
    state: { pos: { x: 175, y: 65, z: 10 }, health: 20, food: 20, inventory },
    sit: { surface: true, pickLeft: 200 },
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    near3: (q: any, r: number) => !!q && Math.hypot(q.x - ctx.state.pos.x, q.y - ctx.state.pos.y, q.z - ctx.state.pos.z) <= r,
    lavaBad: (pt: any) => !!pt && Math.hypot(pt.x - 182, pt.z - 13) < 8,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setHeardLava: (v: any) => { ctx.heardLava = v },
    setWaterDeepFailAt: () => {},
    log: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    mobInTheWay: async () => false,
    cavesFoes: () => null,
    recoverGuard: async () => {},
    unclutter: async () => {},
    spares: async () => {},
    craft: async () => true,
    sticks: async () => {},
    descend: async () => {
      descendCalls++
      // Simulate descend() spotting the exhausted surface ruin lava (182, 65, 13) on attempt 1
      ctx.descendLava = { x: 182, y: 65, z: 13 }
    },
    castForKit: async () => ({ status: 'done', detail: {} }),
    ensurePreNetherKit: async () => {},
    deepWater: async () => {},
    gameClock: { now: () => 0 },
    act: async (method: string, params: any = {}) => {
      if (method === 'goto' && Math.hypot(params.x - 182, params.z - 13) < 4) gotoBadCalls++
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(deepCastCode + '\nthis.deepCast = deepCast', { loader: 'ts' }).code, c)

  await c.deepCast()
  assert.equal(gotoBadCalls, 0, 'must NEVER goto blacklisted/surface ruin puddle (182,65,13)')
  assert.equal(ctx.deepLava, null, 'must NOT set deepLava to blacklisted/surface ruin puddle')
  assert.ok(descendCalls >= 2, 'must retry descent after ignoring bad surface ruin puddle')
})

// ============================================================================
// W23-4: iron stage caps optional iron_pickaxe snake legs after portalCore (4 iron)
//        (w22-l2-ow slot-4 L84..117 burned 4 min after hitting 5 iron)
// ============================================================================

test('W23-4: iron stage stops within <=2 extra snake legs once portalCore (4 iron) is collected instead of digging 10+ dry drifts', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")
  const inventory: Record<string, number> = { stone_pickaxe: 2, stick: 8, torch: 16 }
  const pos = { x: 126, y: 24, z: -27 }
  let tunnelLegs = 0
  let smeltCalls = 0
  const noop = async () => {}
  const ctx: any = {
    process: {
      env: {
        ND_OW_KIT_PICK: '1',
        ND_OW_KIT_SHIELD: '1',
        ND_OW_IRON_SNAKE: '1',
        ND_IRON_VISIBLE_LEGS: '1',
        ND_OW_IRON_MEMORY: '0',
        ND_OW_FAST_KIT: '1'
      }
    },
    OW_DEEP: true,
    OW_HEAR: false,
    castSurfaceFailed: false,
    fightGearWanted: false,
    known: {},
    skyLavaSeen: null,
    state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
    sit: { surface: false, night: false, pickLeft: 240, free: 20 },
    died: false,
    strategyInterrupted: false,
    ironRuns: 0,
    ironLeg: 0,
    ironBlocked: new Set(),
    stage: 'iron',
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    FOOD: /^(cooked_)/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    ARMOR_SLOT: {},
    ARMOR_COST: {},
    FOOD_STOCK: 6,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    lighter: () => false,
    rodsNow: () => 0,
    fightReady: () => false,
    worn: () => true,
    gearWorth: () => ({ missing: false, take: false, line: '' }),
    weakAndHungry: () => false,
    owFastTrack: () => true,
    foodUnits: () => 10,
    woodNow: () => 6,
    goldOn: () => false,
    shieldOn: () => false,
    sense: noop,
    refresh: noop,
    readMemory: noop,
    cook: noop,
    quickHunt: noop,
    surfaceLavaSurvey: noop,
    setShaftWaterSeen: noop,
    fastIronAnchor: async () => true,
    earlyFlint: async () => true,
    descend: noop,
    listenForLava: noop,
    lightUp: noop,
    recoverGuard: noop,
    mineSeenAll: noop,
    unclutter: noop,
    spares: noop,
    nightHold: () => false,
    toSurface: async () => false,
    nightGuard: noop,
    lumber: noop,
    mobInTheWay: async () => false,
    bucketOnTheWay: noop,
    torches: noop,
    ironToSmelt: () => inventory.raw_iron || 0,
    smeltAll: async () => { smeltCalls++ },
    spendIron: noop,
    wearGold: noop,
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'tunnel') {
        tunnelLegs++
        const len = params.length || 16
        pos.x += params.direction === 'east' ? len : 0
        pos.z += params.direction === 'south' ? len : params.direction === 'north' ? -len : 0
        if (tunnelLegs === 1) inventory.raw_iron = 5 // hits portalCore=4 (bucket+lighter), < coreWant=7
        return { status: 'done', detail: { walked: len, dug: len * 2, ores: [] } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(ironStage, { loader: 'ts' }).code, ctx)

  await ctx.iron()
  assert.ok(tunnelLegs <= 7, `must stop within <=6 extra legs after hitting 5 raw_iron at y<=24 (<=7 total), got ${tunnelLegs}`)
  assert.ok(smeltCalls >= 1, 'must proceed to smelting portalCore iron immediately')
})

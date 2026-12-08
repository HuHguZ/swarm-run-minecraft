'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import vm = require('node:vm')
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { statementOf, partSource } from './source-fixture'
import { CAMPAIGN, campaignRequire, campaignTs, withSetters } from './campaign-source'

// ============================================================================
// W17-2a: deepCast descends to DEEP_Y=-54 after a high-Y (y=65) deepLava dries up
// ============================================================================

test('W17-2a: deepCast after failed y=65 deepLava descends to DEEP_Y=-54 with 0 horizontal tunnels at y > -42', async () => {
  const source = campaignTs()
  const deepCastCode = statementOf(source, 'async function deepCast (')
  const tunnelsAtY: number[] = []
  let descendCalls = 0
  const st: any = { pos: { x: 184, y: 65, z: 13 }, health: 20, food: 20, inventory: { water_bucket: 1, flint_and_steel: 1, cobblestone: 64 } }
  const sitObj: any = { pickLeft: 200, surface: false }
  const knownObj: any = { portal: null, lava: null }

  const ctx: any = {
    process: { env: { ND_OW_HEAR: '0', ND_OW_KIT_FRAME: '0' } },
    OW_HEAR: false,
    DEEP_Y: -54,
    strategyInterrupted: false,
    state: st,
    sit: sitObj,
    died: false,
    known: knownObj,
    descendLava: null,
    deepLava: { x: 182, y: 65, z: 13 },
    heardLava: null,
    deepBad: [],
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    have: (re: any) => Object.entries(st.inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
    y: () => st.pos.y,
    dim: () => 'overworld',
    lighter: () => 1,
    near3: (p: any, r: number) => !!p && Math.hypot(p.x - st.pos.x, p.y - st.pos.y, p.z - st.pos.z) <= r,
    readMemory: async () => {},
    stopLava: async () => null,
    mobInTheWay: async () => false,
    cavesFoes: () => '',
    recoverGuard: async () => {},
    spares: async () => {},
    unclutter: async () => {},
    ensurePreNetherKit: async () => {},
    setWaterDeepFailAt: () => {},
    log: () => {},
    descend: async (toY: number) => {
      descendCalls++
      st.pos.y = toY
      ctx.descendLava = { x: 184, y: -55, z: 13 }
    },
    castForKit: async () => {
      if (st.pos.y > 0) return { status: 'done', detail: { stopped: 'лава кончилась: зачерпнуть не вышло' } }
      knownObj.portal = { x: 184, y: -54, z: 13 }
      return { status: 'done', detail: { built: true } }
    },
    act: async (skill: string, params: any = {}) => {
      if (skill === 'tunnel') {
        tunnelsAtY.push(st.pos.y)
        return { status: 'done', detail: { walked: params.length, dug: params.length * 2 } }
      }
      if (skill === 'observe') return { status: 'done', detail: { blocks: [] } }
      return { status: 'done', detail: {} }
    }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(deepCastCode + '\nthis.deepCast = deepCast', { loader: 'ts' }).code, ctx)
  await ctx.deepCast()

  assert.equal(descendCalls, 1, 'must descend to DEEP_Y=-54 once y=65 lava pool dries up')
  assert.equal(tunnelsAtY.filter(y => y > -42).length, 0, `must dig 0 horizontal tunnels at y > -42, got ${JSON.stringify(tunnelsAtY)}`)
  assert.ok(knownObj.portal, 'must build portal at y=-54')
})

// ============================================================================
// W17-2b: iron stage re-descends after high-Y abort instead of 28 snake legs at Y=45
// ============================================================================

test('W17-2b: iron stage shifts and re-descends toward y=16 when descend stops at y=45, and caps high-Y legs to <=4', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")
  const inventory: Record<string, number> = { stone_pickaxe: 2, cobblestone: 32, stick: 8, oak_planks: 8, crafting_table: 1 }
  const pos = { x: -92, y: 45, z: 184 }
  let descendCalls = 0
  let highYTunnels = 0
  const ctx: any = {
    process: { env: { ND_OW_IRON_SNAKE: '1', ND_IRON_VISIBLE_LEGS: '1', ND_OW_IRON_MEMORY: '0', ND_OW_FAST_KIT: '1' } },
    OW_DEEP: false,
    ironRuns: 0,
    ironLeg: 0,
    ironBlocked: new Set(),
    stage: 'iron',
    died: false,
    strategyInterrupted: false,
    state: { pos, health: 20, food: 20, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: false, free: 20, pickLeft: 200 },
    known: { portal: null, lava: null, spawnBed: null },
    fightGearWanted: false,
    skyLavaSeen: null,
    castSurfaceFailed: false,
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    ARMOR_SLOT: {},
    ARMOR_COST: {},
    FOOD_STOCK: 8,
    LOGS: /_log$/,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    rodsNow: () => 0,
    lighter: () => 1,
    shieldOn: () => true,
    goldOn: () => false,
    woodNow: () => 4,
    foodUnits: () => 10,
    worn: () => false,
    gearWorth: () => ({ missing: false }),
    weakAndHungry: () => false,
    owFastTrack: () => false,
    nightHold: () => false,
    sense: async () => {},
    readMemory: async () => {},
    cook: async () => {},
    lumber: async () => {},
    quickHunt: async () => {},
    surfaceLavaSurvey: async () => {},
    fastIronAnchor: async () => true,
    earlyFlint: async () => true,
    descend: async () => { descendCalls++ }, // stays stuck at y=45
    listenForLava: async () => {},
    lightUp: async () => {},
    recoverGuard: async () => {},
    unclutter: async () => {},
    spares: async () => {},
    mineSeenAll: async () => {},
    mobInTheWay: async () => false,
    bucketOnTheWay: async () => {},
    torches: async () => {},
    smeltAll: async () => {},
    spendIron: async () => {},
    ironToSmelt: () => 0,
    wearGold: async () => {},
    toSurface: async () => false,
    nightGuard: async () => {},
    setShaftWaterSeen: () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'tunnel') {
        if (pos.y > 28) highYTunnels++
        pos.x += 3
        return { status: 'done', detail: { walked: params.length, dug: params.length * 2, ores: [] } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(ironStage, { loader: 'ts' }).code, ctx)
  await ctx.iron()

  assert.equal(descendCalls, 3, 'must attempt initial descend(16) + 2 lateral shift retries when stuck at y=45')
  assert.ok(highYTunnels <= 6, `must NOT dig 28 strip-mine legs at y=45 (2 shift + <=4 capped legs = <=6), got ${highYTunnels}`)
})

// ============================================================================
// W17-2c: nightWorkStep skips redundant cover inside dry 3-walled corridor with 0 foes
// ============================================================================

test('W17-2c: nightWorkStep skips cover box in dry 3-walled corridor with 0 foes and no stationary work', async () => {
  const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
  const calls: Array<{ method: string; params: any }> = []
  const inventory: Record<string, number> = { stone_pickaxe: 2, water_bucket: 1, flint_and_steel: 1, cobblestone: 64 }
  const ctx: any = {
    process: { env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1', ND_NIGHT_OWN_TUNNEL: '1' } },
    OW_HEAR: false,
    DEEP_Y: -54,
    manualControl: false,
    strategyInterrupted: false,
    died: false,
    state: { pos: { x: 10, y: 24, z: 10 }, health: 20, food: 20, dimension: 'overworld', inventory },
    sit: {
      surface: false, night: true, dusk: false, inWater: false, foes: 0, tod: 14000, pickLeft: 180,
      fight: { order: [] },
      work: { sealed: false, floor: true, walls: 3, roof: true, block: 0, sky: 0, coverSeconds: 1 }
    },
    known: { portal: null, lava: null },
    lavaSourceKnown: false,
    knownWater: null,
    gameClock: { now: () => 1 },
    LOGS: /_log$/, COBBLE: /^cobblestone$/, RAW: /^beef$/, FOOD: /^cooked_beef$/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    CAVE_FOES: /^(zombie|skeleton)$/,
    MOB_BLOCKED: /моб/,
    READY: { nether: () => false, cast: () => true },
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    portalFar: () => 999,
    shieldOn: () => false,
    lighter: () => 1,
    netherFoodNeed: () => 4,
    near3: () => false,
    lavaApproachSeconds: () => 999,
    structureValue: { SECONDS: { iron: 120 } },
    intelligence: { environment: { observe: async () => ({}) }, registry: { get: () => ({ estimateRisk: () => 0 }) } },
    call: async () => ({ detail: { spots: [] } }),
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    setStage: () => {},
    setHeardLava: () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'observe') return { status: 'done', detail: { blocks: [], entities: [] } }
      if (method === 'dig_down') { ctx.state.pos.y -= 6; return { status: 'done', detail: { dug: 12, steps: 6 } } }
      return { status: 'done', detail: {} }
    },
    require: (id: string) => {
      if (id === '../src/night-work') return { price: () => 0 }
      return campaignRequire(id)
    }
  }
  vm.runInNewContext(transformSync(nightWork + '\nthis.work = nightWorkStep', { loader: 'ts' }).code, cjsContext(withSetters(ctx)))
  const res = await ctx.work()
  assert.equal(res.progress, true)
  assert.equal(calls.some(c => c.method === 'shelter' && c.params?.mode === 'box'), false, 'must NOT waste a turn boxing inside a dry 3-walled corridor with 0 foes')
  assert.equal(calls.some(c => c.method === 'dig_down'), true, 'must directly dig down toward deep lava')
})

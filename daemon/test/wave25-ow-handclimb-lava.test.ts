'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import vm = require('node:vm')
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { bodySource, statementOf, declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import * as craftMod from '../src/actions/craft'

const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

// ============================================================================
// W25-1: toSurface never walks back down to from.y on pit:false after climbing
//        +12 bl., and switches to preferPillar:true on follow-up rounds (s1)
// ============================================================================

test('W25-1: toSurface does not walk back down to from.y when hand-climb progressed >=2 bl. and uses preferPillar on round 2', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'SURFACE_LATERAL_DIRS', 'surfaceZeroSpot', 'isSurfaceZeroProgress', 'escapeSurfaceZeroProgress', 'toSurface')
  const surfaceCalls: Array<{ hand?: boolean; preferPillar?: boolean }> = []
  const gotoCalls: Array<{ x: number; y?: number; z: number }> = []
  const pos = { x: 40, y: -43, z: 15 }
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    stairEntrance: null,
    state: { pos, health: 20, food: 12, inventory: { cobblestone: 64 } },
    sit: { surface: false, inWater: false },
    COBBLE: /^cobblestone$/,
    have: (re: any) => (typeof re === 'string' ? (re === 'cobblestone' ? 64 : 0) : re.test('cobblestone') ? 64 : 0),
    y: () => pos.y,
    dim: () => 'overworld',
    fillerCount: () => 64,
    gameClock: { now: () => 1000 },
    log: () => {},
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => false,
    sticks: async () => {},
    craft: async () => false,
    walkAway: async () => {},
    parseDryLedge: () => null,
    act: async (method: string, params: any = {}) => {
      if (method === 'surface') {
        surfaceCalls.push({ hand: params.hand, preferPillar: params.preferPillar })
        if (surfaceCalls.length === 1) {
          pos.x = 52; pos.y = -31; pos.z = 15 // climbed +12 blocks!
          return { status: 'done', detail: { out: false, pit: false, stopped: 'время вышло', climbed: 12 } }
        }
        pos.y = 64
        ctx.sit.surface = true
        return { status: 'done', detail: { out: true, climbed: 95 } }
      }
      if (method === 'goto') {
        gotoCalls.push({ x: params.x, y: params.y, z: params.z })
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.toSurface = toSurface', { loader: 'ts' }).code, c)

  const out = await c.toSurface(4, 1800)
  assert.equal(out, true)
  assert.equal(gotoCalls.length, 0, `must NEVER walk back down to from.y after climbing +12 bl., got ${JSON.stringify(gotoCalls)}`)
  assert.equal(surfaceCalls.length, 2)
  assert.equal(surfaceCalls[0].preferPillar, false, 'round 0 preserves preferPillar:false for overhang walk-out')
  assert.equal(surfaceCalls[1].preferPillar, true, 'round 1+ with >=16 filler blocks switches to faster preferPillar:true')
})

// ============================================================================
// W25-2: craft.ts does not block stick craft with 3 planks when crafting_table
//        is already placed within 6 blocks (w24-l3-fullrun slot-1)
// ============================================================================

test('W25-2: craft allows crafting sticks with 3 planks when a crafting_table is already placed nearby (<=6 bl.)', async () => {
  const stickId = mcData.itemsByName.stick.id
  const plankId = mcData.itemsByName.oak_planks.id
  const tableBlockId = mcData.blocksByName.crafting_table.id

  const makeBot = (hasNearbyTable: boolean) => {
    const inv = [{ name: 'oak_planks', type: plankId, count: 3 }]
    let crafted = false
    const bot: any = {
      version: '1.21.4',
      registry: mcData,
      entity: { position: new Vec3(40, -43, 15), height: 1.8, onGround: true },
      entities: {},
      currentWindow: null,
      inventory: {
        items: () => inv,
        slots: new Array(46).fill(null),
        emptySlotCount: () => 20
      },
      recipesFor: (id: number) => id === stickId ? [{
        result: { id: stickId, count: 4 },
        delta: [{ id: plankId, count: -2 }, { id: stickId, count: 4 }],
        requiresTable: false
      }] : [],
      findBlock: ({ matching }: any) => (hasNearbyTable && matching === tableBlockId ? { position: new Vec3(41, -43, 15), name: 'crafting_table' } : null),
      craft: async () => {
        crafted = true
        inv[0].count -= 2
        inv.push({ name: 'stick', type: stickId, count: 4 })
      }
    }
    return { bot, wasCrafted: () => crafted }
  }

  // Without nearby table and 0 tables in bag: must keep 4-plank reserve and throw.
  const withoutTable = makeBot(false)
  await assert.rejects(
    () => craftMod.craft({ bot: withoutTable.bot, mcData } as any, { aborted: false, onAbort: [] } as any, { item: 'stick', count: 4, conversionStep: true }),
    /не трачу последние доски/
  )

  // With crafting_table placed within 6 bl.: must allow crafting sticks from 3 planks!
  const withTable = makeBot(true)
  await craftMod.craft({ bot: withTable.bot, mcData } as any, { aborted: false, onAbort: [] } as any, { item: 'stick', count: 4, conversionStep: true })
  assert.equal(withTable.wasCrafted(), true)
  assert.equal(withTable.bot.inventory.items().find((i: any) => i.name === 'stick')?.count, 4)
})

// ============================================================================
// W25-3: approachCastLava uses controlled dig_down(maxFallHp:0) first and
//        passes maxFallHp:0 to goto when cave lava is >4 bl. below us (slot-2)
// ============================================================================

test('W25-3: approachCastLava always passes maxFallHp:0 to goto and falls through to controlled dig_down(maxFallHp:0)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'approachCastLava')
  const calls: Array<{ method: string; params: any }> = []
  const pos = { x: 77, y: 18, z: 44 }
  const ctx: any = {
    process: { env: { ND_OW_KIT_LAVA: '1' } },
    died: false,
    strategyInterrupted: false,
    known: { lava: { x: 75, y: 3, z: 34 } },
    state: { pos, inventory: { stone_pickaxe: 1 } },
    sit: { surface: false },
    have: (re: any) => (typeof re === 'string' ? 0 : re.test('stone_pickaxe') ? 1 : 0),
    y: () => pos.y,
    dim: () => 'overworld',
    toSurface: async () => false,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'goto') {
        assert.equal(params.maxFallHp, 0, 'goto toward cave lava must ALWAYS pass maxFallHp: 0')
        if (pos.y <= 8) { pos.x = 75; pos.y = 4; pos.z = 35 }
        return { status: 'done', detail: {} }
      }
      if (method === 'dig_down') {
        pos.y = 6
        pos.z = 38
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.approachCastLava = approachCastLava', { loader: 'ts' }).code, c)

  const ok = await c.approachCastLava()
  assert.equal(ok, true)
  const digCall = calls.find(x => x.method === 'dig_down')
  assert.ok(digCall, 'must fall through to controlled dig_down when maxFallHp:0 goto cannot drop 14 bl.')
  assert.equal(digCall.params.maxFallHp, 0)
})

// ============================================================================
// W25-4: loopNight builds portal immediately when >=10 obsidian + lighter are
//        already in hand instead of running 45m of cast (w24-l3-fullrun s4)
// ============================================================================

test('W25-4: loopNight runs portal stage immediately at night underground when carrying >=10 obsidian + lighter', async () => {
  const nightFile = path.join(__dirname, '../campaign/loop/night.ts')
  const nightReq = createRequire(nightFile)
  const ranStages: string[] = []
  const inv: Record<string, number> = { obsidian: 10, flint_and_steel: 1, water_bucket: 1, stone_pickaxe: 1 }
  const knownObj: any = { portal: null, lava: { x: 367, y: -55, z: -249 } }
  const st: any = { pos: { x: 368, y: -55, z: -246 }, health: 20, food: 20, dimension: 'overworld', inventory: inv, playPolicy: { mode: 'speedrun' } }
  const sitObj: any = { surface: false, night: true, inWater: false, buried: false, foes: 0, tod: 14000 }
  const nightCtx: any = {
    module: { exports: {} },
    process: { env: { ND_OW_NIGHT_KIT: '1', ND_OW_NIGHT_DEEP: '1' } },
    require (name: string) {
      if (name === '../state') return {
        died: false, state: st, sit: sitObj, known: knownObj, nightHeld: false, lavaSourceKnown: false,
        nearEmptySkySurvey: () => true, setNightHeld () {}, setStage () {}, skyLavaSeen: null,
        setLavaSourceKnown () {}, knownWater: null, setSkyLookAt () {}, setSkyLavaSeen () {}
      }
      if (name === '../log') return { log () {} }
      if (name === '../queries') return {
        have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
        dim: () => 'overworld', PICK_STONE: /stone_pickaxe/, portalFar: () => 0, portalBuckets: () => 1,
        todNow: () => 14000, lighter: () => true, FOOD: /cooked/, RAW: /raw/
      }
      if (name === '../observe') return { sense: async () => {}, refresh: async () => {} }
      if (name === '../stages/table') return {
        castNear: () => false, nightHold: () => true, nightDigWood: () => false, READY: {},
        stageProgress: () => ({}),
        stageRun: (name: string) => async () => {
          ranStages.push(name)
          if (name === 'portal') knownObj.portal = { x: 368, y: -55, z: -246 }
        },
        near3: () => true
      }
      if (name === '../act') return { act: async () => ({ status: 'done', detail: {} }), setNightTrip () {} }
      if (name === '../danger') return { leaveWater: async () => {}, waitDugOut: async () => {} }
      if (name === '../underground') return { toSurface: async () => false }
      if (name === '../scout') return { structureValue: {}, lavaLookout: async () => {} }
      if (name === '../nether-trip') return { enterNether: async () => {} }
      if (name === '../night-work-step') return { nightWorkEnabled: true, nightWorkHere: () => false, nightWorkStep: async () => null }
      if (name === '../../src/game-clock') return { now: () => 1000 }
      return nightReq(name)
    }
  }
  vm.runInNewContext(bodySource(nightFile), cjsContext(nightCtx))
  const { loopNight } = nightCtx.module.exports
  const loop: any = { lastProgressAt: 0 }
  await loopNight(loop)
  assert.deepEqual(ranStages, ['portal'], 'must build portal immediately with 10 obsidian + lighter instead of running cast')
})

// ============================================================================
// W25-5: cast stage passes windows:true to castForKit when underground (slot-4)
// ============================================================================

test('W25-5: cast stage passes windows:true to castForKit when underground (!sit.surface)', async () => {
  const source = campaignTs()
  const castStage = statementOf(source, "defStage('cast',")
  const castParams: any[] = []
  const inventory: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2 }
  const ctx: any = {
    process: { env: {} },
    OW_DEEP: false,
    NATURAL: false,
    castRuns: 0,
    naturalTried: 0,
    died: false,
    strategyInterrupted: false,
    lavaSourceKnown: true,
    skyLavaSeen: null,
    deepLava: null,
    deepBad: [],
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    state: { pos: { x: 368, y: -54, z: -246 }, health: 20, food: 20, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: false, inWater: false },
    known: { portal: null, lava: { x: 367, y: -55, z: -249 } },
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    goldOn: () => true,
    weakAndHungry: () => false,
    sense: async () => {},
    readMemory: async () => {},
    refresh: async () => {},
    dayLavaStep: async () => false,
    skyLavaLook: async () => false,
    lavaLookout: async () => {},
    getEmptySurfaceLavaSurveys: () => 0,
    setSkyLookAt: () => {},
    setLavaSourceKnown: () => {},
    setSkyLavaSeen: () => {},
    ensureFlint: async () => true,
    unclutter: async () => {},
    recoverGuard: async () => {},
    ensurePreNetherKit: async () => {},
    castForKit: async (p: any) => {
      castParams.push(p)
      ctx.known.portal = { x: 368, y: -54, z: -246 }
      return { status: 'done', detail: { lit: true } }
    },
    act: async () => ({ status: 'done', detail: {} }),
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(castStage, { loader: 'ts' }).code, ctx)

  await ctx.cast()
  assert.equal(castParams.length, 1)
  assert.equal(castParams[0].windows, true, 'underground cast must pass windows:true to carve solid banks at y=-54')
})

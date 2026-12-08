'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'

import { runDeepLava } from '../src/campaign/deep-lava'
import { speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld } from '../src/core/world-state'
import { statementOf, declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W11-1a: Blacklisting failed lava clears skyLavaSeen so night/dawn never resurrects dead pool (Slot 3 +11m..+44m)
// ============================================================================

test('W11-1a: cast blacklisting dead ruined-portal lava clears skyLavaSeen (including перемычка failure)', async () => {
  const source = campaignTs()
  const casting = statementOf(source, "defStage('cast',") + '\n'
  let castCalls = 0
  const inventory: Record<string, number> = { water_bucket: 1, fire_charge: 1, cobblestone: 32, stone_pickaxe: 2 }
  const ctx: any = {
    process: { env: { ND_CAST_SAME_FAIL: '1', ND_OW_KIT_FRAME: '1' } },
    OW_DEEP: false,
    NATURAL: false,
    naturalTried: 0,
    castRuns: 0,
    died: false,
    strategyInterrupted: false,
    state: { pos: { x: 23, y: 65, z: 13 }, health: 20, food: 18, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: true, night: false },
    known: { portal: null, lava: { x: 20, y: 63, z: 10 } },
    lavaSourceKnown: true,
    skyLavaSeen: { x: 20, y: 63, z: 10, kind: 'rp', open: 12 },
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    goldOn: () => true,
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
    goToward: async () => true,
    walkAway: async () => {},
    approachCastLava: async () => false,
    deepBad: [],
    deepCast: async () => {},
    castForKit: async () => {
      castCalls++
      return { status: 'done', detail: { built: false, cast: [], stopped: 'перемычка 24,63,16 не встала — вода уйдёт' } }
    },
    act: async () => ({ status: 'done', detail: {} }),
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(casting, { loader: 'ts' }).code, ctx)
  await ctx.cast()

  assert.equal(castCalls, 2, 'same-place перемычка failure should blacklist site on 2nd refusal')
  assert.equal(ctx.known.lava, null, 'known.lava must be cleared')
  assert.equal(ctx.skyLavaSeen, null, 'skyLavaSeen must be cleared when matching site is blacklisted (prevents +12m/+20m/+36m resurrections!)')
  assert.equal(ctx.lavaBadSites.length, 1)
})

// ============================================================================
// W11-1b: Ready-to-cast bot skips structure detour & returns to lava if moved away (Slot 3 +8m/+43m)
// ============================================================================

test('W11-1b: cast skips lootSeenStructures when water+lighter+gold ready, and returns to lava if moved away', async () => {
  const source = campaignTs()
  const casting = statementOf(source, "defStage('cast',") + '\n'
  const runCase = async (hasGold: boolean) => {
    const order: string[] = []
    const inventory: Record<string, number> = { water_bucket: 1, fire_charge: 1, cobblestone: 32 }
    const ctx: any = {
      process: { env: {} },
      OW_DEEP: false,
      NATURAL: false,
      naturalTried: 0,
      castRuns: 0,
      died: false,
      strategyInterrupted: false,
      state: { pos: { x: 19, y: 63, z: 8 }, health: 20, food: 19, inventory, playPolicy: { mode: 'speedrun' } },
      sit: { surface: true, night: false },
      known: { portal: null, lava: { x: 20, y: 63, z: 10 } },
      lavaSourceKnown: true,
      skyLavaSeen: null,
      lavaBadSites: [],
      castSiteFails: new Map(),
      castSiteFailAt: new Map(),
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
      lighter: () => 1,
      goldOn: () => hasGold,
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
      lootSeenStructures: async () => {
        order.push('loot')
        ctx.state.pos = { x: 46, y: 64, z: 6 } // simulate 26 bl. village detour
      },
      ensureFlint: async () => true,
      ensurePreNetherKit: async () => {},
      recoverGuard: async () => {},
      nightGuard: async () => {},
      unclutter: async () => {},
      goToward: async (p: any) => {
        order.push(`goToward:${p.x},${p.z}`)
        ctx.state.pos = { x: p.x, y: p.y, z: p.z }
        return true
      },
      walkAway: async () => {},
      approachCastLava: async () => false,
      deepBad: [],
      deepCast: async () => {},
      castForKit: async () => {
        order.push(`cast@${ctx.state.pos.x},${ctx.state.pos.z}`)
        ctx.known.portal = { x: 20, y: 63, z: 10 }
        return { status: 'done', detail: { built: true } }
      },
      act: async () => ({ status: 'done', detail: {} }),
      log: () => {},
      defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
    }
    vm.createContext(cjsContext(withSetters(ctx)))
    vm.runInContext(transformSync(casting, { loader: 'ts' }).code, ctx)
    await ctx.cast()
    return order
  }

  const readyOrder = await runCase(true)
  assert.equal(readyOrder.includes('loot'), false, `ready kit (water+lighter+gold) must NOT detour to structures; order=${JSON.stringify(readyOrder)}`)
  assert.ok(readyOrder.includes('cast@19,8'))

  const noGoldOrder = await runCase(false)
  assert.ok(noGoldOrder.includes('loot'), 'without gold armor, nearby RP/structure loot may run')
  assert.ok(noGoldOrder.includes('goToward:20,10'), `after detouring 26 bl. away, must walk back to lava before cast; order=${JSON.stringify(noGoldOrder)}`)
  assert.ok(noGoldOrder.includes('cast@20,10'))
})

// ============================================================================
// W11-1c: lavaAtSeenRuins skips blacklisted ruins; structureNeeds wants 1 bed pre-portal
// ============================================================================

test('W11-1c: lavaAtSeenRuins ignores blacklisted ruined portal; structureNeeds caps beds to 1 before portal', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'lavaAtSeenRuins', 'structureNeeds')
  let walked = false
  const ctx: any = {
    lavaSourceKnown: false,
    ruinsLavaTried: false,
    BEDS_END: 5,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    dim: () => 'overworld',
    state: { pos: { x: 43, y: 62, z: 14 }, inventory: { water_bucket: 1, fire_charge: 1, yellow_bed: 1 } },
    known: { portal: null },
    died: false,
    pearlsNow: () => 0, eyesWant: () => 12, rodsShort: () => 7,
    have: (re: any) => Object.entries(ctx.state.inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
    lighter: () => 1,
    goldOn: () => true,
    shieldOn: () => false,
    foodUnits: () => 4,
    lavaBad: (p: any) => Math.hypot(p.x - 20, p.z - 10) < 24,
    goToward: async () => { walked = true; return true },
    lootSeenStructures: async () => {},
    skyLavaLook: async () => null,
    setSkyLookAt: () => {},
    log: () => {},
    act: async (method: string, params: any) => {
      if (method === 'structure' && params.mode === 'list') {
        return { detail: { known: [{ kind: 'ruined_portal', at: { x: 19, y: 64, z: 11 } }] } }
      }
      return { detail: {} }
    }
  }
  vm.runInNewContext(transformSync(code + '\nthis.lavaAtSeenRuins = lavaAtSeenRuins; this.structureNeeds = structureNeeds', { loader: 'ts' }).code, cjsContext(ctx))

  const res = await ctx.lavaAtSeenRuins()
  assert.equal(res, false)
  assert.equal(walked, false, 'must NOT walk back to a ruined portal whose lava site is already in lavaBad')

  const prePortal = ctx.structureNeeds()
  assert.equal(prePortal.beds, 0, 'with 1 bed pre-portal, must NOT demand 4 extra End beds yet')
  ctx.known.portal = { x: 0, y: 64, z: 0 }
  const postPortal = ctx.structureNeeds()
  assert.equal(postPortal.beds, 4, 'after portal is built, End beds (BEDS_END=5) are valued normally')
})

// ============================================================================
// W11-2a: runDeepLava steps up 1 block at Y=-54 over floor lava ("в 1 впереди снизу") to expose cavern honestly (Slot 3 +36m)
// ============================================================================

test('W11-2a: runDeepLava steps up to Y=-53 and probes forward when Y=-54 tunnel stops on floor lava ("в 1 впереди снизу")', async () => {
  let time = 0
  let at = { x: -61, y: -54, z: 24 }
  let portal = false
  let wallOpened = false
  const calls: Array<{ method: string; params: any; y: number }> = []
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => portal,
    water: () => true,
    prepare: async () => {},
    hear: true,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params, y: at.y })
      time += 1000
      if (method === 'observe') {
        // Honest LOS: lava at -61,-55,19 is hidden behind solid deepslate until tunnel opens wall at Y=-53!
        const blocks = wallOpened ? [{ name: 'lava', nearest: { x: -61, y: -55, z: 19 }, remembered: false }] : []
        return { status: 'done', detail: { blocks } }
      }
      if (method === 'portal' && params.listen) {
        return { status: 'done', detail: { heard: [{ dir: 'north', flat: 5, dist: 5 }] } }
      }
      if (method === 'tunnel' && params.direction === 'north' && at.y === -54) {
        at = { x: -61, y: -54, z: 20 }
        return { status: 'done', detail: { walked: 4, dug: 8, stopped: 'лава на -61,-55,19 (в 1 впереди снизу) — не копаю, обходи другим направлением или на 3 блока в сторону' } }
      }
      if (method === 'tunnel' && params.direction === 'up') {
        at = { ...at, y: at.y + params.length }
        return { status: 'done', detail: { walked: 1, dug: 1 } }
      }
      if (method === 'tunnel' && params.direction === 'north' && at.y === -53) {
        at = { x: -61, y: -53, z: 19 }
        wallOpened = true
        return { status: 'done', detail: { walked: 1, dug: 2 } }
      }
      return { status: 'done', detail: {} }
    },
    cast: async (params: any) => {
      calls.push({ method: 'cast', params, y: at.y })
      time += 1000
      portal = true
      return { status: 'done', detail: { built: true } }
    }
  }

  const res = await runDeepLava(port, 120)
  assert.equal(res, 'портал подтверждён', `must step up to Y=-53, expose Y=-55 lava cavern honestly, and cast; got ${res}`)
  assert.ok(calls.some(c => c.method === 'tunnel' && c.params.direction === 'up' && c.params.length === 1), 'must step up 1 block to Y=-53')
  assert.ok(calls.some(c => c.method === 'tunnel' && c.params.direction === 'north' && c.y === -53), 'must probe forward at Y=-53')
  assert.equal(calls.filter(c => c.method === 'cast').length, 1)
})

// ============================================================================
// W11-2b: runDeepLava suppresses re-listening & rotates past a 0-progress blocked heard direction (Slot 3 west 2x!)
// ============================================================================

test('W11-2b: runDeepLava does not repeat the same blocked heard direction twice in a row (Slot 3 -61,-54,20)', async () => {
  let time = 0
  let at = { x: -61, y: -54, z: 20 }
  let portal = false
  const tunnelDirs: string[] = []
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => portal,
    water: () => true,
    prepare: async () => {},
    hear: true,
    act: async (method: string, params: any = {}) => {
      time += 1000
      if (method === 'observe') {
        const blocks = at.z <= 12 ? [{ name: 'lava', nearest: { x: at.x, y: -55, z: at.z - 2 }, remembered: false }] : []
        return { status: 'done', detail: { blocks } }
      }
      if (method === 'portal' && params.listen) {
        return { status: 'done', detail: { heard: [{ dir: 'west', flat: 2, dist: 3 }] } }
      }
      if (method === 'tunnel') {
        tunnelDirs.push(params.direction)
        if (params.direction === 'west') {
          return { status: 'done', detail: { walked: 0, dug: 0, stopped: 'лава на -62,-54,20 (в 1 впереди) — не копаю' } }
        }
        if (params.direction === 'north') {
          at = { ...at, z: at.z - 8 }
          return { status: 'done', detail: { walked: 8, dug: 16 } }
        }
      }
      return { status: 'done', detail: {} }
    },
    cast: async () => { portal = true; return { status: 'done', detail: {} } }
  }

  const res = await runDeepLava(port, 120)
  assert.equal(res, 'портал подтверждён', `must rotate off blocked heard west to north instead of repeating west 2x; got ${res}, dirs=${JSON.stringify(tunnelDirs)}`)
  assert.equal(tunnelDirs[0], 'west')
  assert.equal(tunnelDirs[1], 'north', `must immediately rotate past blocked west; got ${JSON.stringify(tunnelDirs)}`)
})

// ============================================================================
// W11-2c: runDeepLava relocates 24 bl. inland when all 4 cardinal directions hit sea-level surface water (Slot 3 +23m/+24m)
// ============================================================================

test('W11-2c: runDeepLava relocates inland on surface water surround instead of aborting on shoreline', async () => {
  let time = 0
  let at = { x: 46, y: 62, z: -2 }
  let portal = false
  let relocated = false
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
        if (at.y <= 54) return { status: 'done', detail: { blocks: [{ name: 'lava', nearest: { x: at.x, y: at.y, z: at.z + 2 }, remembered: false }] } }
        return { status: 'done', detail: { blocks: [{ name: 'water', nearest: { x: 44, y: 62, z: -2 }, remembered: false }] } }
      }
      if (method === 'dig_down') {
        if (!relocated) return { status: 'done', detail: { stopped: 'вода у 46,62,-3 — дальше не копаю' } }
        at = { ...at, y: at.y - 8 }
        return { status: 'done', detail: { steps: 8 } }
      }
      if (method === 'goto' && params.surface === 'strict') {
        relocated = true
        at = { x: params.x, y: 65, z: params.z }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    },
    cast: async () => { portal = true; return { status: 'done', detail: {} } }
  }

  const res = await runDeepLava(port, 120)
  assert.equal(res, 'портал подтверждён', `must relocate inland off sea-level water and descend; got ${res}`)
  assert.equal(relocated, true)
  assert.ok(at.x > 60, `must relocate away from water at x=44 toward +x inland; x=${at.x}`)
})

// ============================================================================
// W11-2d: DeepLavaPortal.progressCondition credits horizontal drifts at aquifer depth (y <= -50)
// ============================================================================

test('W11-2d: DeepLavaPortal progressCondition recognizes >=8 bl. horizontal drift at y=-54', () => {
  const deep = speedrunRegistry({ deepLava: true }).get('DeepLavaPortal')!
  const before = emptyWorld(); before.dimension = 'overworld'; before.position = { x: 0, y: -54, z: 0 }
  const drifted = emptyWorld(); drifted.dimension = 'overworld'; drifted.position = { x: 16, y: -54, z: 0 }
  const stalled = emptyWorld(); stalled.dimension = 'overworld'; stalled.position = { x: 2, y: -54, z: 0 }
  assert.equal(deep.progressCondition!(before, drifted), true)
  assert.equal(deep.progressCondition!(before, stalled), false)
})

// ============================================================================
// W11-3a/b: Flooded cavern dry-ledge parsing & escape in danger.ts leaveWater() (Slot 1 +15m)
// ============================================================================

test('W11-3a: leaveWater parses exact Slot 1 dry-ledge coordinate from interrupted surface note and swims there via goto(surface:false)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'parseDryLedge', 'leaveWater')
  const calls: Array<{ method: string; params: any }> = []
  const ctx: any = {
    process: { env: { ND_REFUGE_SHORE: '1' } },
    died: false,
    fighting: false,
    undergroundShoreFail: null,
    undergroundWaterLateralIdx: 0,
    gameClock: { now: () => 10000 },
    state: { pos: { x: 160, y: 19, z: -97 } },
    sit: { inWater: true, surface: false },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    setFighting: (v: boolean) => { ctx.fighting = v },
    sense: async () => {},
    walkAway: async () => { calls.push({ method: 'walkAway', params: {} }) },
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'refuge') return { status: 'done', detail: { code: 'IN_WATER' } }
      if (method === 'surface') {
        return {
          status: 'interrupted',
          code: 'TACTICAL',
          detail: {
            stopped: 'прервано',
            note: 'поднялся на -1, дальше не полезу: прервано. Я всё ещё в воде на 161,19,-97, голова под водой, и сама она с меня не сойдёт: ближайшее сухое место 152,31,-88 — уведи меня туда mc_goto x=152 y=31 z=-88 и зови подъём оттуда'
          }
        }
      }
      if (method === 'goto' && params.x === 152 && params.y === 31 && params.z === -88 && params.surface === false) {
        ctx.state.pos = { x: 152, y: 31, z: -88 }
        ctx.sit.inWater = false
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(code + '\nthis.parseDryLedge = parseDryLedge; this.leaveWater = leaveWater', { loader: 'ts' }).code, cjsContext(ctx))

  assert.deepEqual(JSON.parse(JSON.stringify(ctx.parseDryLedge({ detail: { note: 'ближайшее сухое место 152,31,-88 — уведи меня туда mc_goto x=152 y=31 z=-88 и' } }))), { x: 152, y: 31, z: -88 })
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.parseDryLedge({ detail: { note: 'ближайшее сухое место -10,25,40 без команды' } }))), { x: -10, y: 25, z: 40 })
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.parseDryLedge({ detail: { dryAt: { x: 5, y: 30, z: -4 } } }))), { x: 5, y: 30, z: -4 })

  const ok = await ctx.leaveWater()
  assert.equal(ok, true, 'must escape flooded cavern via reported dry ledge')
  const gotoCall = calls.find(c => c.method === 'goto')
  assert.ok(gotoCall, `expected goto to dry ledge; calls=${JSON.stringify(calls)}`)
  assert.equal(gotoCall.params.x, 152)
  assert.equal(gotoCall.params.y, 31)
  assert.equal(gotoCall.params.z, -88)
  assert.equal(gotoCall.params.surface, false)
  assert.equal(calls.some(c => c.method === 'tunnel'), false, 'no need to tunnel up once dry ledge succeeded')
})

test('W11-3b: leaveWater moves laterally out from under overhead water when surface has no dry ledge and tunnel up hits water/NIGHT_RISK', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'parseDryLedge', 'leaveWater')
  const calls: Array<{ method: string; params: any }> = []
  const ctx: any = {
    process: { env: { ND_REFUGE_SHORE: '1' } },
    died: false,
    fighting: false,
    undergroundShoreFail: null,
    undergroundWaterLateralIdx: 0,
    gameClock: { now: () => 20000 },
    state: { pos: { x: 160, y: 20, z: -97 } },
    sit: { inWater: true, surface: false },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    setFighting: (v: boolean) => { ctx.fighting = v },
    sense: async () => {},
    walkAway: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'refuge') return { status: 'done', detail: { code: 'IN_WATER' } }
      if (method === 'surface') return { status: 'interrupted', detail: { stopped: 'прервано', note: 'вверх ни на блок' } }
      if (method === 'tunnel' && params.direction === 'up') return { status: 'done', detail: { stopped: 'сверху water — не копаю' } }
      if (method === 'goto' && params.surface === false) {
        ctx.state.pos = { x: params.x, y: params.y, z: params.z }
        ctx.sit.inWater = false
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(code + '\nthis.leaveWater = leaveWater', { loader: 'ts' }).code, cjsContext(ctx))

  const ok = await ctx.leaveWater()
  assert.equal(ok, true, 'must escape via lateral move out from under overhead water')
  const latGoto = calls.find(c => c.method === 'goto' && c.params.surface === false)
  assert.ok(latGoto, `expected lateral goto(surface:false) after tunnel up hit water; calls=${JSON.stringify(calls)}`)
  assert.equal(latGoto.params.x, 166)
  assert.equal(latGoto.params.y, 22)
})

// ============================================================================
// W11-3c: toSurface follows dry-ledge coordinate reported by interrupted surface call (Slot 1)
// ============================================================================

test('W11-3c: toSurface follows dry-ledge coordinate from interrupted surface note via goto(surface:false)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'parseDryLedge', 'toSurface')
  const calls: Array<{ method: string; params: any }> = []
  let surfCalls = 0
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    stairEntrance: null,
    owStairNoProgress: '',
    surfaceZeroSpot: null,
    COBBLE: /^cobblestone$/,
    gameClock: { now: () => 0 },
    state: { pos: { x: 160, y: 20, z: -97 } },
    sit: { surface: false, inWater: false },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: () => 1,
    fillerCount: () => 32,
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => true,
    leaveWater: async () => true,
    shaftHome: async () => false,
    sticks: async () => {},
    craft: async () => false,
    walkAway: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'surface') {
        surfCalls++
        if (surfCalls === 1) {
          return {
            status: 'interrupted',
            detail: { note: 'ближайшее сухое место 152,31,-88 — уведи меня туда mc_goto x=152 y=31 z=-88 и зови подъём оттуда' }
          }
        }
        ctx.sit.surface = true
        return { status: 'done', detail: { out: true } }
      }
      if (method === 'goto' && params.x === 152 && params.y === 31 && params.z === -88 && params.surface === false) {
        ctx.state.pos = { x: 152, y: 31, z: -88 }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(code + '\nthis.toSurface = toSurface', { loader: 'ts' }).code, cjsContext(ctx))

  const ok = await ctx.toSurface(3)
  assert.equal(ok, true, `toSurface must follow dry ledge and retry surface from there; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.method === 'goto' && c.params.x === 152 && c.params.y === 31 && c.params.z === -88 && c.params.surface === false))
  assert.equal(surfCalls, 2)
})

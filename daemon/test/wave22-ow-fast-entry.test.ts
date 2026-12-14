'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import vm = require('node:vm')
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { statementOf, declarationsOf, partSource } from './source-fixture'
import { CAMPAIGN, campaignTs, withSetters } from './campaign-source'
import { replenishNetherTools, type NetherSupplyState } from '../src/campaign/nether-supply'
import { runDeepLava } from '../src/campaign/deep-lava'

// ============================================================================
// W22-1: nether-supply strips `stripped_` prefix before crafting *_planks
//        (w21-l2-ow slot-1 L220: `craft stripped_oak_planks` failed)
// ============================================================================

test('W22-1: replenishNetherTools crafts oak_planks / crimson_planks from stripped_oak_log / stripped_crimson_stem', async () => {
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    inventory: {
      stripped_oak_log: 2,
      stripped_crimson_stem: 1,
      cobblestone: 12,
      crafting_table: 1,
      stone_pickaxe: 1
    },
    pickSwings: 120
  }
  const crafted: Array<{ item: string; count: number }> = []
  const res = await replenishNetherTools({
    observe: async () => ({ ...state, inventory: { ...state.inventory } }),
    act: async () => ({ status: 'done', detail: {} }),
    craft: async (item, count) => {
      crafted.push({ item, count })
      assert.ok(!/^stripped_/.test(item), `must NEVER craft stripped planks: ${item}`)
      if (item === 'oak_planks') {
        state.inventory.stripped_oak_log = 0
        state.inventory.oak_planks = (state.inventory.oak_planks || 0) + count
        return true
      }
      if (item === 'crimson_planks') {
        state.inventory.stripped_crimson_stem = 0
        state.inventory.crimson_planks = (state.inventory.crimson_planks || 0) + count
        return true
      }
      if (item === 'stick') {
        state.inventory.oak_planks -= 2
        state.inventory.stick = (state.inventory.stick || 0) + count
        return true
      }
      if (item === 'stone_pickaxe') {
        state.inventory.cobblestone -= 3
        state.inventory.stick -= 2
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1
        state.pickSwings += 131
        return true
      }
      return false
    },
    now: () => 0,
    interrupted: () => false,
    log: () => {}
  })
  assert.equal(res.ready, true, 'should craft picks cleanly from stripped logs')
  assert.ok(crafted.some(c => c.item === 'oak_planks'), 'must craft oak_planks from stripped_oak_log')
  assert.ok(!crafted.some(c => /^stripped_/.test(c.item)), 'must never request stripped_*_planks')
})

// ============================================================================
// W22-2: wood blacklists coastal goto target EVEN when act('goto') THROWS
//        STRATEGY_INTERRUPTED (w21-l2-ow slot-2 L16..90: 8x goto(-77, 40) = 5m)
// ============================================================================

test('W22-2: wood records woodBlockedTargets on thrown STRATEGY_INTERRUPTED and sprints inland on 2nd turn', async () => {
  const source = campaignTs()
  const woodStage = statementOf(source, "defStage('wood',")
  const sprintFn = declarationsOf(source, 'WOOD_CARDINALS', 'scoreInlandWoodDirection', 'sprintInlandForWood')
  const gotoTargets: Array<{ x: number; y?: number; z: number }> = []
  const inventory: Record<string, number> = {}
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    woodRoofed: 0,
    woodEmptySearches: 0,
    woodInlandHeadingIdx: 0,
    woodBlockedTargets: new Map<string, number>(),
    state: { pos: { x: -7, y: 64, z: 13 }, health: 20, food: 20, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: true, night: false, inWater: false },
    known: { portal: null, lava: null },
    LOGS: /_log$/,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    dim: () => 'overworld',
    rodsNow: () => 0,
    woodNow: () => ctx.have(ctx.LOGS),
    shieldOn: () => false,
    planksFor: () => (inventory.oak_log ? 'oak_planks' : null),
    canWorkAtNight: () => true,
    owFastTrack: () => false,
    inlandWaterOrigin: () => ({ x: -20, z: 15 }),
    sense: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    leaveWater: async () => true,
    awayFromWater: async () => {},
    toSurface: async () => true,
    walkAway: async () => {},
    craft: async () => {},
    sticks: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'mine') {
        if (Math.hypot(ctx.state.pos.x + 7, ctx.state.pos.z - 13) > 50) {
          inventory.oak_log = 6
          inventory.wooden_pickaxe = 1
          return { status: 'done', detail: { dug: 6 } }
        }
        return { status: 'failed', error: 'не вижу any_log в радиусе 48', detail: {} }
      }
      if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
      if (method === 'perceive') return { status: 'done', detail: { surface: { name: 'grass_block', pos: { y: 70 } } } }
      if (method === 'explore') return { status: 'done', detail: { found: true, at: { x: -77, y: 65, z: 40 } } }
      if (method === 'goto') {
        gotoTargets.push({ x: params.x, y: params.y, z: params.z })
        if (params.x === -77 && params.z === 40) {
          ctx.strategyInterrupted = true
          throw Object.assign(new Error('STRATEGY_INTERRUPTED'), { strategyInterrupted: true })
        }
        ctx.state.pos = { x: params.x, y: 66, z: params.z }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.wood = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(`${sprintFn}\n${woodStage}`, { loader: 'ts' }).code, ctx)

  // Turn 1: act('goto', {-77, 40}) throws STRATEGY_INTERRUPTED (exact real act.ts:206 behavior)
  await assert.rejects(() => ctx.wood(5), /STRATEGY_INTERRUPTED/)
  assert.equal(gotoTargets.length, 1)
  assert.deepEqual(gotoTargets[0], { x: -77, y: 65, z: 40 })
  assert.ok(ctx.woodBlockedTargets.size >= 1, 'must record blocked target BEFORE rethrowing STRATEGY_INTERRUPTED')

  // Turn 2: strategy resets after refuge(shore); explore STILL returns (-77, 40) — must skip it and sprint inland!
  ctx.strategyInterrupted = false
  await ctx.wood(5)
  assert.equal(gotoTargets.filter(t => t.x === -77 && t.z === 40).length, 1,
    'must NEVER walk toward (-77, 40) a 2nd time after thrown STRATEGY_INTERRUPTED')
  assert.ok(gotoTargets.length >= 2, 'must sprint inland to new coordinates')
})

// ============================================================================
// W22-3: cast on surface pivots straight to deepCast instead of walking >48 bl.
//        toward distant unconfirmed deep cave lava (w21-l2-ow slot-2 L504..515)
// ============================================================================

test('high wood in the badlands builds the approach from locally mined red sand, while level wood needs no scaffold', async () => {
  const code = declarationsOf(campaignTs(), 'harvestHighWood')
  const bag: Record<string, number> = {}
  const calls: string[] = []
  const ctx: any = cjsContext({
    state: { pos: { x: 7, y: 64, z: -6 } }, sit: { surface: true }, died: false, strategyInterrupted: false,
    gameClock: { now: () => 0 },
    have: (item: string | RegExp) => typeof item === 'string' ? bag[item] || 0 : 0,
    fillerCount: () => bag.red_sandstone || 0,
    act: async (method: string, p: any) => {
      calls.push(p.item || p.block || method)
      if (method === 'goto') {
        assert.deepEqual({ ...p }, { x: -45, y: 102, z: -25, range: 4, surface: true, timeoutSeconds: 90 })
        assert.ok(bag.red_sandstone > 0)
      }
      if (p.block === 'sand,red_sand') bag.red_sand = (bag.red_sand || 0) + Math.min(p.count, 90)
      if (method === 'craft') {
        assert.ok(bag.red_sand >= 4 * p.count)
        bag.red_sand -= 4 * p.count
        bag.red_sandstone = p.count
      }
      if (p.block === 'any_log') {
        assert.ok(bag.red_sandstone > 0)
        assert.ok(p.radius >= 65)
        return { detail: { dug: 3 } }
      }
      return { detail: {} }
    }
  })
  vm.createContext(ctx)
  vm.runInContext(transformSync(code, { loader: 'ts' }).code, ctx)
  assert.equal(await ctx.harvestHighWood({ x: -45, y: 65, z: -25 }, 3), false)
  assert.equal(calls.length, 0)
  assert.equal(await ctx.harvestHighWood({ x: -45, y: 102, z: -25 }, 3), true)
  assert.deepEqual(calls, ['dirt,coarse_dirt', 'sand,red_sand', 'sand,red_sand', 'red_sandstone', 'goto', 'any_log'])
})

function surfaceCastFixture() {
  const source = campaignTs()
  const castStage = statementOf(source, "defStage('cast',")
  let deepCastCalls = 0
  const walks: any[] = []
  const depths: number[] = []
  const inventory: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2 }
  const ctx: any = {
    process: { env: { ND_OW_DEEP_LAVA: '1' } },
    OW_DEEP: false,
    NATURAL: false,
    castRuns: 0,
    naturalTried: 0,
    died: false,
    strategyInterrupted: false,
    lavaSourceKnown: false,
    skyLavaSeen: null,
    deepLava: null,
    deepBad: [],
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    state: { pos: { x: -63, y: 67, z: 81 }, health: 20, food: 20, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: true, night: false, inWater: false },
    known: { portal: null, lava: { x: 74, y: 10, z: 42 } },
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    goldOn: () => false,
    weakAndHungry: () => false,
    sense: async () => {},
    readMemory: async () => {},
    refresh: async () => {},
    dayLavaStep: async () => false,
    skyLavaLook: async () => false,
    lavaLookout: async () => {},
    getEmptySurfaceLavaSurveys: () => 1,
    setSkyLookAt: () => {},
    setLavaSourceKnown: (v: boolean) => { ctx.lavaSourceKnown = v },
    setSkyLavaSeen: (v: any) => { ctx.skyLavaSeen = v },
    goToward: async (target: any) => { walks.push({ ...target }); return true },
    descend: async (toY: number) => { depths.push(toY); ctx.strategyInterrupted = true },
    deepCast: async () => { deepCastCalls++ },
    act: async () => ({ status: 'done', detail: {} }),
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(castStage, { loader: 'ts' }).code, ctx)
  return { ctx, walks, depths, deepCalls: () => deepCastCalls }
}

test('W22-3: cast pivots to deepCast when surface kit is ready and known.lava is distant unconfirmed cave lava (y=10)', async () => {
  const { ctx, walks, deepCalls } = surfaceCastFixture()
  await ctx.cast()
  assert.equal(deepCalls(), 1, 'must pivot directly to deepCast instead of walking 142 bl. across surface to y=10 cave lava')
  assert.equal(walks.length, 0, 'must NOT call goToward toward distant unconfirmed cave lava')
  assert.equal(ctx.known.lava, null, 'must clear stale distant cave lava memory')
})

test('W87: return to remembered deep lava on foot before descending through observed terrain', async () => {
  const { ctx, walks, depths } = surfaceCastFixture()
  ctx.state.pos = { x: 235, y: 65, z: -291 }
  ctx.known.lava = { x: 253, y: -55, z: -311 }
  await ctx.cast()
  assert.deepEqual(walks, [{ x: 253, z: -311 }])
  assert.deepEqual(depths, [-53])
  assert.equal(ctx.known.lava.y, -55)
})

// ============================================================================
// W22-4: flintBelow caps underground gravel drifts across repeated ensureFlint
//        calls so CraftPortalKit surfaces instead of digging 16 dry tunnels (s3)
// ============================================================================

test('W22-4: flintBelow caps underground drifts at 4 legs across repeated ensureFlint calls', async () => {
  const code = transformSync(declarationsOf(campaignTs(), 'flintSearchSeen', 'flintSearchViews', 'flintBelow', 'ensureFlint'), { loader: 'ts' }).code
  const inventory: Record<string, number> = { iron_ingot: 1 }
  let tunnelCalls = 0
  let exploreCalls = 0
  const ctx: any = cjsContext({
    process: { env: { ND_OW_FLINT_BELOW: '1' } },
    state: { inventory, pos: { x: 243, y: 16, z: -136 }, health: 20 },
    sit: { surface: false },
    died: false,
    strategyInterrupted: false,
    known: {},
    gameClock: { now: () => 0 },
    log () {},
    graphFact () {},
    portalFar: () => 0,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    dim: () => 'overworld',
    y: () => 16,
    refresh: async () => {},
    sense: async () => {},
    craft: async () => false,
    act: async (method: string) => {
      if (method === 'tunnel') tunnelCalls++
      if (method === 'explore') { exploreCalls++; return { status: 'done', detail: { found: false } } }
      return { status: 'failed', error: 'не вижу gravel', detail: {} }
    }
  })
  vm.createContext(ctx)
  vm.runInContext(code + '\nthis.ensureFlint = ensureFlint', ctx)

  // Call 1: digs 4 underground legs, finds no gravel, tries surface explore once.
  await ctx.ensureFlint()
  assert.equal(tunnelCalls, 4, 'first call digs 4 underground legs')
  assert.ok(exploreCalls >= 1, 'falls through to surface explore')

  // Call 2 & Call 3 in same underground area: must NOT dig 4 more underground legs each time!
  await ctx.ensureFlint()
  await ctx.ensureFlint()
  assert.equal(tunnelCalls, 4, 'must cap underground flint drifts at 4 legs total in the same area')
})

// ============================================================================
// W22-5: nightWorkStep blacklists unreachable gravel across 8-bl. moves (s3)
//        and does not re-enable failed cover when cobble count drops 97 -> 96 (s4)
// ============================================================================

test('W22-5: nightWorkStep stops gravel<->water ping-pong (s3) and cover cobble-spend retry loop (s4)', async () => {
  const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
  const inventory: Record<string, number> = {
    cobblestone: 97, stone_pickaxe: 1, bucket: 1, iron_ingot: 1
  }
  let gravelMines = 0
  let coverTries = 0
  const ctx: any = {
    process: { env: { ND_NIGHT_WORK_SAFE: '1', ND_NIGHT_FAIL_KEY: '1' } },
    require: (id: string) => (id.includes('night-work') ? { price: () => 0 } : { FILLER: ['cobblestone', 'dirt'] }),
    OW_HEAR: false,
    DEEP_Y: -54,
    manualControl: false,
    strategyInterrupted: false,
    died: false,
    state: { pos: { x: 255, y: 8, z: -171 }, health: 20, food: 20, inventory },
    sit: {
      surface: false, night: true, inWater: false, buried: false, foes: 0, tod: 14000, pickLeft: 100,
      work: { block: 0, sky: 0, walls: 2, roof: true, sealed: false, floor: true, coverSeconds: 3 }
    },
    known: { portal: null, lava: null },
    lavaSourceKnown: false,
    knownWater: null,
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    RAW: /^beef$/,
    FOOD: /^bread$/,
    PICK_IRON: /^iron_pickaxe$/,
    MOB_BLOCKED: /моб/,
    CAVE_FOES: /zombie|skeleton/,
    READY: { nether: () => false, cast: () => false },
    intelligence: {
      environment: { observe: async () => ({}) },
      registry: { get: () => ({ estimateRisk: () => 0 }) }
    },
    structureValue: { SECONDS: { iron: 120 } },
    gameClock: { now: () => 1000 },
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    portalFar: () => 0,
    portalBuckets: () => 1,
    shieldOn: () => false,
    lighter: () => false,
    netherFoodNeed: () => 6,
    near3: (q: any, r: number) => !!q && Math.hypot(q.x - ctx.state.pos.x, q.y - ctx.state.pos.y, q.z - ctx.state.pos.z) <= r,
    lavaApproachSeconds: () => 100,
    stageRun: () => async () => {},
    setHeardLava: () => {},
    setStage: () => {},
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    leaveWater: async () => {},
    awayFromWater: async () => {},
    waitDugOut: async () => {},
    waterNear: async () => false, // W154 (#7): водный гейт копки норы — в этом сценарии воды нет
    spares: async () => {},
    smeltAll: async () => {},
    torches: async () => {},
    ensurePreNetherKit: async () => {},
    lumber: async () => {},
    toSurface: async () => false,
    spendIron: async () => {},
    cook: async () => {},
    castForKit: async () => ({ status: 'done', detail: {} }),
    kitWaterHere: async () => {},
    approachCastLava: async () => {},
    enterNether: async () => {},
    call: async () => ({ detail: { spots: [] } }),
    act: async (method: string, params: any = {}) => {
      if (method === 'observe') {
        return {
          status: 'done',
          detail: {
            entities: [],
            blocks: [{ name: 'gravel', nearest: { x: 256, y: 8, z: -171 } }]
          }
        }
      }
      if (method === 'shelter' && params.mode === 'box') {
        coverTries++
        inventory.cobblestone-- // failed box attempt spends 1 cobble (97 -> 96)
        return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } }
      }
      if (method === 'mine' && params.block === 'gravel') {
        gravelMines++
        return { status: 'failed', error: 'не вижу gravel в радиусе 4', detail: {} }
      }
      if (method === 'bucket') return { status: 'done', detail: { stopped: 'не вижу источника воды' } }
      return { status: 'done', detail: { stopped: 'NIGHT_RISK' } }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(nightWork + '\nthis.work = nightWorkStep; this.blocked = nightWorkBlocked; this.failures = nightWorkFailures', { loader: 'ts' }).code, c)

  // Step 1: tries cover (fails, cobble 97 -> 96) and gravel (fails near 256,8,-171).
  await c.work()
  assert.equal(coverTries, 1)
  assert.equal(gravelMines, 1)
  assert.equal(inventory.cobblestone, 96)

  // Step 2 at same cell: cover MUST remain blocked despite cobble dropping 97 -> 96!
  assert.equal(c.blocked('cover', JSON.stringify(ctx.sit.work)), true,
    'cover must stay blocked when cobble drops 97 -> 96 without geometry change')

  // Now move 8 blocks west (like water tunnel west in s3!) and run again:
  // gravel at (256, 8, -171) MUST stay blacklisted instead of walking 8 bl. east back!
  ctx.state.pos = { x: 247, y: 8, z: -171 }
  await c.work()
  assert.equal(gravelMines, 1, 'must NOT re-chase failed gravel (256,8,-171) after walking 8 bl. west')
})

// ============================================================================
// W22-6: deep-lava lights torch once when lateral cave bypass hits NIGHT_RISK
//        before moving >= 3 bl. (w21-l2-ow slot-4 L545)
// ============================================================================

test('W22-6: runDeepLava places light when lateral cave bypass hits NIGHT_RISK with <3 bl. moved', async () => {
  const prevShaft = process.env.ND_OW_DEEP_SHAFT
  process.env.ND_OW_DEEP_SHAFT = '1'
  try {
    let pos = { x: 552, y: 0, z: -213 }
    let lit = false
    let lightCalls = 0
    let resumedDown = false
    let portalBuilt = false
    const result = await runDeepLava({
      now: () => 0,
      stopped: () => false,
      position: () => ({ ...pos }),
      portal: () => portalBuilt,
      water: () => true,
      prepare: async () => {},
      hear: false,
      cast: async () => { portalBuilt = true; return { status: 'done', detail: { lit: true } } },
      act: async (method, params) => {
        if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
        if (method === 'shelter' && params.mode === 'light') {
          lightCalls++
          lit = true
          return { status: 'done', detail: {} }
        }
        if (method === 'tunnel' && params.direction === 'down') {
          if (pos.x === 552 && pos.z === -213) {
            pos = { x: 552, y: -2, z: -213 }
            return { status: 'done', detail: { stopped: 'под ногами пустота (пещера) глубже 3' } }
          }
          resumedDown = true
          pos = { ...pos, y: -54 }
          portalBuilt = true
          return { status: 'done', detail: {} }
        }
        if (method === 'tunnel' && params.direction !== 'down') {
          if (!lit) {
            pos = { ...pos, z: pos.z - 1 } // only 1 bl. moved (<3) before NIGHT_RISK
            return { status: 'done', detail: { stopped: 'NIGHT_RISK: свет 0/0' } }
          }
          pos = { ...pos, x: pos.x + 5 } // >= 3 bl. moved once lit!
          return { status: 'done', detail: {} }
        }
        return { status: 'done', detail: {} }
      }
    }, 300)
    assert.equal(lightCalls, 1, 'must call shelter light once after NIGHT_RISK stops lateral bypass <3 bl.')
    assert.equal(resumedDown, true, 'must resume downward shaft after lit lateral bypass succeeds')
    assert.ok(portalBuilt || typeof result === 'string')
  } finally {
    if (prevShaft === undefined) delete process.env.ND_OW_DEEP_SHAFT
    else process.env.ND_OW_DEEP_SHAFT = prevShaft
  }
})

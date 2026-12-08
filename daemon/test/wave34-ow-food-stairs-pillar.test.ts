'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W34-1 (P0 — w33-l3-fullrun slot-3@77.3m WATCHDOG:food):
//        persist walkAway origin + badPrey chunks across TACTICAL-interrupted
//        foodRun calls so returning to the same shore turns +90 deg inland.
// ============================================================================

test('W34-1a: foodRun rotates walkAway by +90 deg on repeat call from the same spot after TACTICAL interrupt', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'foodRun')
  const turns: number[] = []
  let now = 10000
  let callIdx = 0
  const ctx: any = cjsContext({
    process: { env: {} },
    OW_DEEP: false,
    died: false,
    foodSpentMs: 0,
    huntWool: false,
    wantBeds: 1,
    FOOD_CAP_MS: 180000,
    known: { portal: null },
    state: { playPolicy: { mode: 'speedrun' }, pos: { x: 309, y: 63, z: 14 }, health: 20, food: 14, inventory: { stone_pickaxe: 1 } },
    sit: { surface: true, night: false, dusk: false, foes: 0 },
    LOGS: /_log$/,
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    gameClock: { now: () => now },
    dim: () => 'overworld',
    y: () => 63,
    have: () => 0,
    foodShort: () => 6,
    entrySupplies: () => true,
    weakAndHungry: () => false,
    netherFoodHave: () => 0,
    netherFoodNeed: () => 6,
    nightWork: () => false,
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    cook: async () => {},
    makeBed: async () => {},
    unclutter: async () => {},
    ensurePick: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    toSurface: async () => true,
    walkAway: async (_dist: number, turn: number) => {
      turns.push(turn)
      callIdx++
      if (callIdx === 1) throw Object.assign(new Error('TACTICAL'), { strategyInterrupted: true })
      now += 200000
      return { status: 'done' }
    },
    act: async (method: string) => {
      if (method === 'observe') return { status: 'done', detail: { entities: [], blocks: [] } }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.foodRun = foodRun;`, ctx)

  // Call 1: walks straight (turn=0) and gets TACTICAL-interrupted (fell in water, returned to 309,63,14)
  await assert.rejects(ctx.foodRun(), /TACTICAL/)
  // Call 2: starts fresh from the exact same shore (309,63,14) -> MUST turn +90 deg inland!
  await ctx.foodRun()
  assert.equal(turns[0], 0, 'first walkAway uses base heading')
  assert.equal(turns[1], Math.PI / 2, 'repeat foodRun from same shore after TACTICAL must rotate +90 deg')
})

test('W34-1b: foodRun blacklists prey chunk whose goto was TACTICAL-interrupted', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'foodRun')
  const gotos: Array<{ x: number; z: number }> = []
  let now = 10000
  const ctx: any = cjsContext({
    process: { env: {} },
    OW_DEEP: false,
    died: false,
    foodSpentMs: 0,
    huntWool: false,
    wantBeds: 1,
    FOOD_CAP_MS: 180000,
    known: { portal: null },
    state: { playPolicy: { mode: 'speedrun' }, pos: { x: 309, y: 63, z: 14 }, health: 20, food: 14, inventory: { stone_pickaxe: 1 } },
    sit: { surface: true, night: false, dusk: false, foes: 0 },
    LOGS: /_log$/,
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    gameClock: { now: () => now },
    dim: () => 'overworld',
    y: () => 63,
    have: () => 0,
    foodShort: () => 6,
    entrySupplies: () => true,
    weakAndHungry: () => false,
    netherFoodHave: () => 0,
    netherFoodNeed: () => 6,
    nightWork: () => false,
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    cook: async () => {},
    makeBed: async () => {},
    unclutter: async () => {},
    ensurePick: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    toSurface: async () => true,
    walkAway: async () => { now += 200000; return { status: 'done' } },
    act: async (method: string, params: any = {}) => {
      if (method === 'observe') {
        return {
          status: 'done',
          detail: { entities: [{ name: 'cow', dist: 35, pos: { x: 329, y: 63, z: 75 } }], blocks: [] }
        }
      }
      if (method === 'goto') {
        gotos.push({ x: params.x, z: params.z })
        throw Object.assign(new Error('TACTICAL'), { strategyInterrupted: true })
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.foodRun = foodRun;`, ctx)

  await assert.rejects(ctx.foodRun(), /TACTICAL/)
  await ctx.foodRun()
  assert.equal(gotos.length, 1, 'must blacklist TACTICAL-interrupted prey chunk instead of retrying same goto forever')
})

// ============================================================================
// W34-2 (P0 — w33-l3-fullrun slot-4@131..138m): deepCast blacklists dead 8/10
//        frame on «лавы со столба не достать» (castProgress=0) immediately.
// ============================================================================

test('W34-2: deepCast blacklists unreachable pillar lava frame on castProgress=0 and tunnels onward', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'deepBad', 'deepCast')
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = { stone_pickaxe: 2, cobblestone: 32, water_bucket: 1, flint_and_steel: 1 }
  let castCalls = 0
  const ctx: any = cjsContext({
    process: { env: {} },
    OW_HEAR: true,
    DEEP_Y: -54,
    strategyInterrupted: false,
    died: false,
    state: { pos: { x: 164, y: -54, z: -366 }, health: 12, inventory: inv },
    sit: { surface: false, pickLeft: 200 },
    known: { portal: null, lava: null },
    descendLava: null,
    deepLava: { x: 164, y: -54, z: -368 },
    heardLava: null,
    surfaceShaft: null,
    shaftWaterSeen: null,
    knownWater: null,
    LOGS: /_log$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    gameClock: { now: () => 50000 },
    log: () => {},
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    y: () => -54,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => true,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setHeardLava: () => {},
    setKnownWater: () => {},
    setSurfaceShaft: () => {},
    setWaterDeepFailAt: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    lavaBad: () => false,
    mobInTheWay: async () => false,
    cavesFoes: () => null,
    recoverGuard: async () => {},
    sticks: async () => {},
    spares: async () => {},
    unclutter: async () => {},
    ensurePreNetherKit: async () => {},
    descend: async () => {},
    toSurface: async () => true,
    toShaftColumn: async () => {},
    craft: async () => true,
    castForKit: async () => {
      castCalls++
      return { status: 'done', detail: { cast: [], stopped: 'клетка 164,-51,-368: лавы со столба не достать (ox.h 2)' } }
    },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'tunnel') {
        ctx.known.portal = { x: 180, y: -54, z: -366 }
        return { status: 'done', detail: { walked: 12, dug: 24 } }
      }
      return { status: 'done', detail: { blocks: [] } }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.deepCast = deepCast;`, ctx)

  await ctx.deepCast()
  assert.equal(castCalls, 1, 'must blacklist dead 8/10 frame after first zero-progress pillar reach failure')
  assert.equal(ctx.deepLava, null)
  assert.ok(calls.some(c => c.method === 'tunnel'), 'must tunnel to next lava pool instead of retrying dead frame')
})

// ============================================================================
// W34-3 (P0 — w33-l3-fullrun slot-2@20.7m suffocated + slot-4 own stairs):
//        toSurface avoids vertical preferPillar at low HP (<=10) and skips far
//        deep ROUTE_BLOCKED stairEntrance immediately after 1st failure.
// ============================================================================

test('W34-3: toSurface uses preferPillar:false at low HP (<=10) and fast-skips far deep ROUTE_BLOCKED stairs', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'toSurface')
  const gotoCalls: any[] = []
  const surfaceCalls: any[] = []
  const ctx: any = cjsContext({
    process: { env: { ND_OW_BURIAL_STEP: '1', ND_OW_STAIR_HOME: '1' } },
    died: false,
    owStairNoProgress: '',
    handPillarCarry: false,
    owStairBlocked: null,
    surfaceZeroSpot: null,
    stairEntrance: { dim: 'overworld', x: 77, y: 38, z: -356 },
    state: { pos: { x: 159, y: -52, z: -361 }, health: 8, food: 12, inventory: { stone_pickaxe: 1, cobblestone: 64 } },
    sit: { surface: false, inWater: false },
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: (q: any) => typeof q === 'string'
      ? (ctx.state.inventory[q] || 0)
      : Object.entries(ctx.state.inventory).reduce((s, [k, v]: any) => s + (q.test(k) ? v : 0), 0),
    fillerCount: () => 64,
    log: () => {},
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => false,
    shaftHome: async () => false,
    sticks: async () => {},
    craft: async () => false,
    walkAway: async () => {},
    leaveWater: async () => {},
    parseDryLedge: () => null,
    isSurfaceZeroProgress: () => false,
    act: async (method: string, params: any = {}) => {
      if (method === 'goto') {
        gotoCalls.push(params)
        return { status: 'done', detail: { code: 'ROUTE_BLOCKED', stopped: 'No path to the goal!' } }
      }
      if (method === 'surface') {
        surfaceCalls.push(params)
        return { status: 'interrupted', code: 'TACTICAL', detail: { out: false } }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.toSurface = toSurface;`, ctx)

  // Call 1: far/deep stairEntrance (82 bl. horiz, 90 bl. vertical) hits ROUTE_BLOCKED -> immediately marked fails=2;
  // surface climb at hp=8 MUST use preferPillar:false (staircase, safer against overhead gravel suffocation)!
  await ctx.toSurface(1)
  assert.equal(gotoCalls.length, 1)
  assert.equal(surfaceCalls[0].preferPillar, false, 'at low HP (<=10), toSurface must climb by staircase (preferPillar:false)')

  // Call 2: far/deep blocked stairEntrance is immediately skipped without retrying goto(walkOnly)!
  await ctx.toSurface(1)
  assert.equal(gotoCalls.length, 1, 'far/deep ROUTE_BLOCKED stairEntrance must be skipped immediately on next call')
})

// ============================================================================
// W34-4 (P0 — #316, w33-l3-fullrun slot-1@114m): standing directly above Nether
//        portal (horiz<=16, dy=71) must descend safely via dig_down/tunnel down
//        instead of looping goto(descent:false) for 114 minutes!
// ============================================================================

test('W34-4: goToward in Nether descends safely when directly above portal (horiz<=16, dy>12)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'netherDetourState', 'bastionWalkRefusals', 'goToward')
  const calls: Array<{ method: string; params: any }> = []
  let pos = { x: 11, y: 111, z: 5 }
  const ctx: any = cjsContext({
    process: { env: { ND_NE_ROUTE: '1' } },
    died: false,
    tacticalRevision: 1,
    state: { get pos () { return pos }, health: 16, inventory: { stone_pickaxe: 2 } },
    sit: { inLava: false, onFire: false, surface: false, night: false },
    known: { netherPortal: { x: 8, y: 40, z: 8 } },
    nextBastion: () => null,
    dim: () => 'the_nether',
    goldOn: () => true,
    have: (q: any) => typeof q === 'string'
      ? (ctx.state.inventory[q] || 0)
      : Object.entries(ctx.state.inventory).reduce((s, [k, v]: any) => s + (q.test(k) ? v : 0), 0),
    log: () => {},
    refresh: async () => {},
    sense: async () => {},
    ensurePick: async () => {},
    nightGuard: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'dig_down') {
        pos = { x: 9, y: Math.max(42, pos.y - (params.depth || 16)), z: 7 }
        return { status: 'done', detail: { steps: 16 } }
      }
      if (method === 'goto') {
        pos = { x: 8, y: 40, z: 8 }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.goToward = goToward;`, ctx)

  const ok = await ctx.goToward({ x: 8, y: 40, z: 8 }, 4)
  assert.equal(ok, true, 'must reach portal below after staged descent')
  assert.ok(
    calls.some(c => c.method === 'dig_down' && c.params.mode === 'stairs' && c.params.maxFallHp === 0),
    'must descend via lava/void-safe dig_down stairs when directly above Nether portal'
  )
  assert.equal(
    calls.filter(c => c.method === 'goto' && c.params.descent === false).length <= 1,
    true,
    'must NOT loop goto(descent:false) from y=111 above y=40 portal'
  )
})

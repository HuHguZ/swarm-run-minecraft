'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W35-1 (P0 — w34-l3-fullrun slot-1@62.1m suffocated in gravel column):
//        loopIdle steps sideways out from under a falling gravel column when
//        still buried after waitDugOut; approachCastLava steps sideways if buried.
// ============================================================================

test('W35-1: loopIdle tunnels 2 bl. sideways out of falling gravel column when still buried after waitDugOut', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'loopIdle')
  const calls: Array<{ method: string; params: any }> = []
  let waitDugCalls = 0
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    only: null,
    NIGHT_DOWN2: () => false,
    STAGES: [],
    OTHER_WORLD: new Set(),
    known: { portal: null },
    state: { pos: { x: 22, y: 7, z: 72 }, health: 14, food: 13, inventory: { stone_pickaxe: 2 } },
    sit: { surface: false, inWater: false, inLava: false, buried: true, night: false, dusk: false, foes: 0 },
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    y: () => 7,
    have: () => 1,
    log: () => {},
    setStage: () => {},
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    waitDugOut: async () => { waitDugCalls++ }, // stays buried because gravel keeps dropping on head!
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'tunnel' && params.length === 2) {
        ctx.sit.buried = false
        return { status: 'done', detail: { walked: 1, dug: 2 } }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopIdle = loopIdle;`, ctx)

  const loopObj = { fails: new Map(), failureKey: (s: string) => s, cooling: () => false, resetPauses: () => {} }
  // Tick 1: waitDugOut digs 1 block above head, gravel falls back down -> still buried
  const res1 = await ctx.loopIdle(loopObj, [], 50000)
  assert.equal(res1, 'continue')
  assert.equal(waitDugCalls, 1)
  assert.equal(calls.length, 0, 'first buried tick must only call waitDugOut')
  // Tick 2: still buried at the same cell (falling gravel column) -> tunnel 2 bl. sideways!
  const res2 = await ctx.loopIdle(loopObj, [], 51000)
  assert.equal(res2, 'continue')
  assert.equal(waitDugCalls, 2)
  assert.ok(calls.some(c => c.method === 'tunnel' && c.params.length === 2), 'must tunnel 2 bl. sideways out from under falling gravel column')
  assert.equal(ctx.sit.buried, false)
})

// ============================================================================
// W35-2 (P0 — w34-l3-fullrun slot-3@18.4m Zombie in nightWork + slot-4@120.9m
//        Zombie in food at hp=1):
//        loopNight seals depth:2 when box fails at hp<=10 even if sit.foes
//        flickers to 0; toSurface refuses 28-block cave walk at hp<=4; foodRun
//        skips dark night hunt at hp<=10 after Nether return.
// ============================================================================

test('W35-2a: loopNight digs shelter enter depth:2 when unsealed at hp<=10 even if sit.foes flickers to 0', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'tryNightSurface', 'loopNight')
  const calls: Array<{ method: string; params: any }> = []
  let nightWorkCalled = false
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    nightHeld: true,
    nightDigAt: 0,
    nightCastAt: 0,
    nightEnterAt: 0,
    nightWaterAt: 0,
    nightDeepAt: 0,
    nightIronEmpty: 0,
    nightKitEmpty: 0,
    nightLooked: new Set(),
    nightSurfaceStall: null,
    lavaSourceKnown: false,
    nearEmptySkySurvey: false,
    skyLavaSeen: null,
    knownWater: null,
    nightWorkEnabled: true,
    state: { pos: { x: 270, y: 69, z: -87 }, health: 6, food: 17, inventory: { stone_pickaxe: 1 } },
    sit: { surface: false, night: true, inWater: false, buried: false, foes: 1, work: { sealed: false, walls: 3 } },
    known: { portal: null, lava: null },
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    READY: { nether: () => false },
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    have: (q: any) => (typeof q === 'object' && q.test('stone_pickaxe') ? 1 : 0),
    lighter: () => false,
    portalBuckets: () => 1,
    portalFar: () => 999,
    todNow: () => 15000,
    near3: () => false,
    nightHold: () => true,
    nightDigWood: () => false,
    nightWorkHere: () => false,
    nightWorkStep: async () => { nightWorkCalled = true; return null },
    setNightHeld: () => {},
    setStage: () => {},
    setNightTrip: () => {},
    log: () => {},
    sense: async () => { ctx.sit.foes = 0 }, // simulates zombie flickering behind block at 5.1 bl. above
    refresh: async () => {},
    answerThreat: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'shelter' && params.mode === 'box') return { status: 'interrupted', code: 'TACTICAL', detail: { sealed: false } }
      if (method === 'shelter' && params.mode === 'enter') {
        ctx.sit.work.sealed = true
        return { status: 'done', detail: { sealed: true } }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopNight = loopNight;`, ctx)

  const res = await ctx.loopNight({ lastProgressAt: 0 })
  assert.equal(res, 'continue')
  assert.ok(calls.some(c => c.method === 'shelter' && c.params.mode === 'enter' && c.params.depth === 2), 'must dig depth:2 shelter at hp=6 even when sit.foes flickers to 0')
  assert.equal(nightWorkCalled, false, 'must NOT fall through to nightWorkStep/dig_down while unsealed at hp=6')
})

test('W35-2b: toSurface refuses 28-block dark cave lateral walk at hp<=4 and foodRun skips night hunt at hp<=10 with portal', async () => {
  const source = campaignTs()
  const surfCode = declarationsOf(source, 'toSurface')
  const surfCalls: Array<{ method: string; params: any }> = []
  let escapedSideways = false
  const surfCtx: any = cjsContext({
    process: { env: {} },
    died: false,
    owStairNoProgress: '',
    handPillarCarry: false,
    owStairBlocked: null,
    surfaceZeroSpot: null,
    stairEntrance: null,
    state: { pos: { x: 215, y: -53, z: -33 }, health: 1, food: 0, inventory: {} },
    sit: { surface: false, inWater: false },
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    y: () => -53,
    have: () => 0,
    fillerCount: () => 0,
    log: () => {},
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => false,
    shaftHome: async () => false,
    leaveWater: async () => {},
    parseDryLedge: () => null,
    isSurfaceZeroProgress: () => true,
    escapeSurfaceZeroProgress: async () => { escapedSideways = true; return false },
    act: async (method: string, params: any = {}) => {
      surfCalls.push({ method, params })
      if (method === 'surface') return { status: 'done', detail: { out: false, pit: false, stopped: 'здоровья 1 — критически мало, дальше не лезу' } }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(surfCode, { loader: 'ts' }).code}\nthis.toSurface = toSurface;`, surfCtx)

  const ok = await surfCtx.toSurface(2)
  assert.equal(ok, false)
  assert.equal(escapedSideways, false, 'must NOT walk 28 blocks sideways into dark cave at hp=1')
  assert.equal(surfCalls.some(c => c.method === 'goto'), false, 'must NOT call lateral goto into dark cave at hp=1')

  // foodRun after Nether return at night with hp<=10 skips dark night hunting
  const foodCode = declarationsOf(source, 'foodRun')
  const foodCalls: string[] = []
  const foodCtx: any = cjsContext({
    process: { env: {} },
    OW_DEEP: false,
    died: false,
    foodSpentMs: 0,
    huntWool: false,
    wantBeds: 1,
    FOOD_CAP_MS: 180000,
    known: { portal: { x: 216, y: -54, z: -31 } },
    state: { playPolicy: { mode: 'speedrun' }, pos: { x: 215, y: -53, z: -33 }, health: 6, food: 0, inventory: {} },
    sit: { surface: false, night: true, dusk: false, foes: 0 },
    LOGS: /_log$/,
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    y: () => -53,
    have: () => 0,
    foodShort: () => 8,
    entrySupplies: () => true,
    weakAndHungry: () => true,
    netherFoodHave: () => 0,
    netherFoodNeed: () => 6,
    log: () => {},
    sense: async () => {},
    cook: async () => {},
    makeBed: async () => {},
    toSurface: async () => { foodCalls.push('toSurface'); return true },
    act: async (m: string) => { foodCalls.push(m); return { status: 'done', detail: {} } }
  })
  vm.runInNewContext(`${transformSync(foodCode, { loader: 'ts' }).code}\nthis.foodRun = foodRun;`, foodCtx)
  await foodCtx.foodRun()
  assert.deepEqual(foodCalls, [], 'must NOT leave cover to hunt at night on hp<=10 after Nether return')
})

// ============================================================================
// W35-3 (P0 — w34-l3-fullrun slot-4 entered Nether without iron_pickaxe):
//        enterNether mines nearby visible cave iron_ore (if <3 iron) and crafts
//        a fresh iron_pickaxe BEFORE stepping into the Nether even on 1st entry.
// ============================================================================

test('W35-3: enterNether opportunistically mines visible cave iron_ore and crafts iron_pickaxe on 1st Nether entry', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'enterNether')
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = {
    stone_pickaxe: 2,
    raw_iron: 1,
    stick: 6,
    water_bucket: 1,
    flint_and_steel: 1
  }
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    ironChestTried: false,
    state: { pos: { x: 216, y: -54, z: -33 }, health: 20, inventory: inv },
    sit: { surface: false, foes: 0, pickLeft: 180 },
    known: { portal: { x: 216, y: -54, z: -31 }, bastions: [] },
    RAW: /^(beef|porkchop|mutton)/,
    LOGS: /_log$/,
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    lighter: () => true,
    goldOn: () => false,
    shieldOn: () => false,
    owFastTrack: () => true,
    planksFor: () => null,
    log: () => {},
    refresh: async () => {},
    cook: async () => {},
    wearGold: async () => {},
    goToward: async () => true,
    sticks: async (n: number) => { inv.stick = (inv.stick || 0) + n },
    smeltAll: async (_from: string, to: string, opts: any = {}) => {
      const amt = Math.min(inv.raw_iron || 0, opts.max || 3)
      inv.raw_iron -= amt
      inv[to] = (inv[to] || 0) + amt
      calls.push({ method: 'smeltAll', params: { to, amt } })
    },
    craft: async (item: string) => {
      calls.push({ method: 'craft', params: { item } })
      if (item === 'iron_pickaxe' && (inv.iron_ingot || 0) >= 3 && (inv.stick || 0) >= 2) {
        inv.iron_ingot -= 3
        inv.stick -= 2
        inv.iron_pickaxe = (inv.iron_pickaxe || 0) + 1
        return true
      }
      return false
    },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'mine' && /iron_ore/.test(params.block || '')) {
        inv.raw_iron = (inv.raw_iron || 0) + 2
        return { status: 'done', detail: { dug: 2 } }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.enterNether = enterNether;`, ctx)

  await ctx.enterNether()
  assert.ok(calls.some(c => c.method === 'mine' && /iron_ore/.test(c.params.block)), 'must check visible cave iron_ore when <3 iron and 0 iron_pickaxe')
  assert.ok(calls.some(c => c.method === 'craft' && c.params.item === 'iron_pickaxe'), 'must craft iron_pickaxe on 1st Nether entry before portal enter')
  assert.equal(inv.iron_pickaxe, 1)
})

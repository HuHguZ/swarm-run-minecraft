'use strict'
import test from 'node:test'
import { spareStickTarget } from '../src/campaign/nether-supply'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W37-1a (P0 — w36-l3-fullrun slot-2@56..57m):
//         loopNight does NOT jump into freshly cast deep portal with 0 food and
//         hunger<=10 (which caused instant ReturnHomeForSupply back to y=-54),
//         while still entering immediately when fed.
// ============================================================================

test('W37-1a: loopNight skips immediate portal entry at dawn/night when 0 food and hungry (hp15 food10), enters when fed', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'tryNightSurface', 'loopNight')

  async function runDawn (health: number, food: number, hasFoodItem: boolean) {
    const calls: string[] = []
    const ctx: any = cjsContext({
      process: { env: { ND_OW_DAWN_STAY_DOWN: '1' } },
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
      nightWorkEnabled: false,
      state: { pos: { x: -128, y: -54, z: -49 }, health, food, inventory: {} },
      sit: { surface: false, night: false, inWater: false, buried: false, foes: 0, work: { sealed: false } },
      known: { portal: { x: -127, y: -54, z: -49 }, lava: null },
      PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
      FOOD: /^cooked_/,
      RAW: /^beef$/,
      READY: { nether: () => true },
      gameClock: { now: () => 50000 },
      dim: () => 'overworld',
      have: (q: any) => {
        if (q instanceof RegExp && (q.test('cooked_beef') || q.test('beef'))) return hasFoodItem ? 4 : 0
        return 1
      },
      lighter: () => true,
      portalBuckets: () => 1,
      portalFar: () => 2,
      todNow: () => 23500,
      near3: () => true,
      nightHold: () => false,
      nightDigWood: () => false,
      nightWorkHere: () => false,
      nightWorkStep: async () => null,
      setNightHeld: (v: boolean) => { ctx.nightHeld = v },
      setStage: () => {},
      setNightTrip: () => {},
      setLavaSourceKnown: () => {},
      setSkyLookAt: () => {},
      setSkyLavaSeen: () => {},
      log: () => {},
      sense: async () => {},
      refresh: async () => {},
      toSurface: async () => { calls.push('toSurface'); return true },
      enterNether: async () => { calls.push('enterNether'); return { status: 'done' } },
      act: async (m: string) => { calls.push(m); return { status: 'done', detail: {} } }
    })
    vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopNight = loopNight;`, ctx)
    await ctx.loopNight({ lastProgressAt: 0 })
    return calls
  }

  // Hungry with 0 food (slot-2: hp15, food10): climbs to surface for food instead of instant bounce!
  const hungryCalls = await runDawn(15, 10, false)
  assert.deepEqual(hungryCalls, ['toSurface'], 'must climb for food at dawn instead of bouncing into Nether with 0 food and hunger 10')

  // Fed (has food items): enters Nether immediately without climbing 116 bl.!
  const fedCalls = await runDawn(15, 10, true)
  assert.deepEqual(fedCalls, ['enterNether'], 'must still enter immediately when carrying food')
})

// ============================================================================
// W37-1b (P0 — w36-l3-fullrun slot-4@113..115m):
//         enterNether crafts fresh stone_pickaxe(s) + sticks when total pick
//         swings < 260 (even with 5 worn-out stone_pickaxes totaling 42 swings
//         and ND_OW_NETHER_STICKS unset!) and cooks carried raw meat.
// ============================================================================

test('W37-1b: enterNether crafts fresh stone_pickaxes when worn picks total 42/260 swings even with ND_OW_NETHER_STICKS unset', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'enterNether')
  const inv: Record<string, number> = {
    stone_pickaxe: 5,
    cobblestone: 18,
    oak_log: 2,
    beef: 4,
    water_bucket: 1,
    flint_and_steel: 1
  }
  let swings = 42
  const calls: string[] = []
  const ctx: any = cjsContext({
    process: { env: {} }, // ND_OW_NETHER_STICKS & ND_NETHER_COOK unset, matching try-lab-fresh!
    died: false,
    strategyInterrupted: false,
    ironChestTried: false,
    state: { pos: { x: 365, y: -54, z: -81 }, health: 20, food: 18, inventory: inv },
    sit: { surface: false, night: false, dusk: false, foes: 0, pickLeft: 10 },
    known: { portal: { x: 365, y: -54, z: -81 }, bastions: [] },
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    LOGS: /_log$/,
    gameClock: { now: () => 100000 },
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    netherSupplyState: () => ({ pickSwings: swings }), spareStickTarget,
    lighter: () => true,
    goldOn: () => false,
    shieldOn: () => false,
    owFastTrack: () => false,
    planksFor: () => null,
    log: () => {},
    refresh: async () => {},
    cook: async () => { calls.push('cook'); inv.cooked_beef = (inv.cooked_beef || 0) + inv.beef; inv.beef = 0 },
    wearGold: async () => {},
    sticks: async (n: number) => { calls.push(`sticks:${n}`); inv.stick = Math.max(inv.stick || 0, n); inv.oak_log = Math.max(0, (inv.oak_log || 0) - 1) },
    craft: async (item: string) => {
      calls.push(`craft:${item}`)
      if (item === 'stone_pickaxe') { inv.cobblestone -= 3; inv.stick -= 2; inv.stone_pickaxe++; swings += 131; return true }
      return false
    },
    smeltAll: async () => {},
    goToward: async () => true,
    walkAway: async () => ({ status: 'done' }),
    act: async (m: string) => { calls.push(m); return { status: 'done', detail: { went: true } } }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.enterNether = enterNether;`, ctx)

  await ctx.enterNether()
  assert.ok(calls.includes('cook'), 'must cook carried raw meat before Nether entry')
  assert.ok(calls.includes('sticks:8'), 'must craft reserve sticks from carried wood')
  assert.equal(calls.filter(c => c === 'craft:stone_pickaxe').length, 2, 'must craft 2 fresh stone_pickaxes to reach >=260 swings')
  assert.ok(swings >= 260, `expected >=260 swings, got ${swings}`)
  assert.ok(calls.includes('portal'), 'must still enter portal after prep')
})

// ============================================================================
// W37-2a (P0 — w36-l3-fullrun slot-3@80..86m):
//         enterNether blocks 17x portal ping-pong when re-called within 180s
//         of a 0-food Nether entry with 0 food still in bag, walking 64 bl.
//         away on daytime surface to find animals instead of re-entering portal.
// ============================================================================

test('W37-2a: enterNether breaks 17x portal ping-pong after immediate 0-food return and walks 64 bl. to hunt', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'enterNether')
  let now = 500000
  let curDim = 'overworld'
  const calls: string[] = []
  const inv: Record<string, number> = { stone_pickaxe: 2, flint_and_steel: 1 }
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    ironChestTried: false,
    state: { pos: { x: 377, y: 63, z: -167 }, health: 14, food: 13, inventory: inv },
    sit: { surface: true, night: false, dusk: false, foes: 0 },
    known: { portal: { x: 377, y: 63, z: -167 }, bastions: [] },
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    LOGS: /_log$/,
    gameClock: { now: () => now },
    dim: () => curDim,
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    netherSupplyState: () => ({ pickSwings: 262 }),
    lighter: () => true,
    goldOn: () => false,
    shieldOn: () => false,
    owFastTrack: () => true,
    planksFor: () => null,
    log: () => {},
    refresh: async () => {},
    cook: async () => {},
    wearGold: async () => {},
    sticks: async () => {},
    craft: async () => false,
    smeltAll: async () => {},
    goToward: async () => true,
    walkAway: async (dist: number) => { calls.push(`walkAway:${dist}`); return { status: 'done' } },
    act: async (m: string) => {
      calls.push(m)
      if (m === 'portal') curDim = 'the_nether'
      return { status: 'done', detail: { went: true } }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.enterNether = enterNether;`, ctx)

  // Entry 1: enters Nether normally with 0 food
  await ctx.enterNether()
  assert.equal(curDim, 'the_nether')
  assert.equal(calls.filter(c => c === 'portal').length, 1)

  // ReturnHomeForSupply immediately bounces bot back to OW 15s later with exact same 0 food, hp14, food13
  curDim = 'overworld'
  now += 15000
  calls.length = 0
  const res2 = await ctx.enterNether()
  assert.equal(res2.detail?.pingPongBlocked, true, 'must block immediate 0-food re-entry ping-pong')
  assert.equal(calls.includes('portal'), false, 'must NOT step back into the portal on ping-pong')
  assert.ok(calls.includes('walkAway:64'), 'must walk 64 bl. away from barren portal chunk on daytime surface')
  ctx.sit.night = true
  ctx.routeHunt = async (radius, seconds) => { calls.push(`hunt:${radius}:${seconds}`) }
  ctx.routeFood = async () => { calls.push('bread') }
  calls.length = 0
  await ctx.enterNether()
  assert.deepEqual(calls, ['hunt:12:25'])
  inv.hay_block = 1
  calls.length = 0
  await ctx.enterNether()
  assert.deepEqual(calls, ['bread'])
})

// ============================================================================
// W37-2b (P0 — w36-l3-fullrun slot-3@80..86m):
//         loopSelect intercepts EnterNether when FindFood just paused empty at
//         a daytime surface portal with 0 food (hp<=15 / hunger<=14), walks 64 bl.
//         away and reopens FindFood instead of bouncing through the portal.
// ============================================================================

test('W37-2b: loopSelect walks 64 bl. and reopens FindFood instead of bouncing into EnterNether with 0 food', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'loopSelect')
  const fails = new Map<string, any>([['FindFood', { owPause: true }]])
  const calls: string[] = []
  const netherStage = { name: 'nether', pauseKey: 'EnterNether', needed: () => true, ready: () => true, defer: () => false }
  const ctx: any = cjsContext({
    process: { env: {} },
    only: null,
    EYES_NEED: 12,
    OW_DEEP: true,
    died: false,
    fightGearWanted: false,
    homeForGearState: null,
    skyLavaSeen: null,
    state: { pos: { x: 377, y: 63, z: -167 }, health: 14, food: 13, inventory: {}, tactics: { threatLevel: 0 } },
    sit: { surface: true, night: false, dusk: false, inLava: false, foes: 0 },
    known: { portal: { x: 377, y: 63, z: -167 } },
    STAGES: [netherStage],
    OTHER_WORLD: new Set(),
    gameClock: { now: () => 200000 },
    dim: () => 'overworld',
    have: () => 0,
    foodUnits: () => 0,
    goldOn: () => false,
    lighter: () => true,
    pearlsNow: () => 0,
    weakAndHungry: () => false,
    READY: { nether: () => true },
    setStage: () => {},
    log: () => {},
    continueFortressChoice: async () => false,
    intelligence: { select: async () => ({ stage: netherStage, strategy: { id: 'EnterNether' } }) },
    walkAway: async (dist: number) => { calls.push(`walkAway:${dist}`); return { status: 'done' } }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopSelect = loopSelect;`, ctx)

  const loop = {
    fails,
    failureKey: (n: string) => n,
    cooling: (s: any) => fails.has(s.name),
    netherThreatWaits: 0
  }
  const flow = await ctx.loopSelect(loop)
  assert.equal(flow, 'continue', 'must intercept EnterNether and return continue after walking to fresh hunting ground')
  assert.deepEqual(calls, ['walkAway:64'])
  assert.equal(fails.has('FindFood'), false, 'must clear FindFood pause so bot hunts in the new sector')
})

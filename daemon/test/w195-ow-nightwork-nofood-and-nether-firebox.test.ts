'use strict'
// Wave 195 Overworld / guards / loop regression tests (pure behavioral, 0 source-regex):
// - W195-1: nightWorkStep + loopNight after NO_FOOD at hp<=8 never break shelter for gravel/ore/water/tunnel or exit to surface FindFood (w194-l3/s2@15.4m)
// - W195-2: rest() in Nether when ne_burrow refuses in dry fire with >=6 blocks seals shelter(box) instead of open refugeRun (w194-l3/s1@77.1m)
// - W195-3: loopSelect() at hp=1, foes=0, threat=3, y=77 does not loop escape_fire on same cell — seals shelter(box) on repeat tick (w194-l25/s3@67.4m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { CAMPAIGN, campaignRequire, campaignVm, withSetters } from './campaign-source'
import { partSource, declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W195-1 (w194-l3/s2@15.4m Zombie after fight + refuge:NO_FOOD at hp=5, food=12):
//   A) nightWorkStep skips gravel, ore, water, lava-path, down, and tunnel when
//      wounded at night without food (hp<=8, 0 food) and returns stationaryOnly=true.
//      (Control: at hp=17, foes=0, gravel still runs normally.)
//   B) loopNight at night with hp=5, food=12, 0 food, foes=0 stays in shelter
//      (returns 'continue' with wait) instead of dropping to surface FindFood!
// ============================================================================

test('W195-1: nightWorkStep & loopNight do not open shelter for gravel/tunnels or exit to FindFood at night with hp<=8 and 0 food', async () => {
  const runNightWork = async (hp: number, foes: number) => {
    const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
    const calls: Array<{ method: string; params: any }> = []
    const inventory: Record<string, number> = {
      stone_pickaxe: 2, cobblestone: 12, dirt: 60, bucket: 1, crafting_table: 1
    }
    const ctx: any = {
      process: { env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1' } },
      require: campaignRequire,
      state: {
        dimension: 'overworld', health: hp, food: 12, pos: { x: 23, y: 80, z: 6 },
        inventory, offHand: null, armor: {}, playPolicy: { mode: 'speedrun' }
      },
      sit: {
        surface: false, night: true, dusk: false, inWater: false, buried: false, foes, pickLeft: 180,
        work: { block: 0, sky: 15, walls: 4, roof: true, floor: true, sealed: true, coverSeconds: 0.66 },
        fight: { order: [] }
      },
      known: {}, knownWater: { x: 40, y: 80, z: 6 }, died: false, strategyInterrupted: false, stage: '-',
      OW_HEAR: false, heardLava: null, DEEP_Y: -54,
      LOGS: /_log$/, COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
      PICK_STONE: /^(stone|iron|diamond)_pickaxe$/, PICK_IRON: /^iron_pickaxe$/,
      CAVE_FOES: /^(zombie|skeleton|creeper)$/, MOB_BLOCKED: /дойдёт до меня/,
      FOOD: /cooked_/, RAW: /^(beef|porkchop|chicken)$/,
      lavaSourceKnown: false, stairEntrance: { y: 80 }, surfaceShaft: null,
      gameClock: { now: () => 500000 }, log: () => {},
      dim: () => ctx.state.dimension, y: () => ctx.state.pos.y,
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
      lighter: () => 0, portalBuckets: () => 1,
      READY: { nether: () => false, cast: () => false },
      portalFar: () => 999, near3: (q: any, d: number) => !!q && Math.hypot(q.x - ctx.state.pos.x, q.y - ctx.state.pos.y, q.z - ctx.state.pos.z) <= d,
      lavaApproachSeconds: () => 999, shieldOn: () => false, netherFoodNeed: () => 3,
      readMemory: async () => {}, refresh: async () => {}, sense: async () => {},
      spares: async () => {}, ensurePick: async () => true, spendIron: async () => {},
      torches: async () => {}, smeltAll: async () => {}, cook: async () => {},
      kitWaterHere: async () => false, approachCastLava: async () => {}, castForKit: async () => ({ detail: {} }),
      enterNether: async () => {}, leaveWater: async () => {}, waterNear: async () => false,
      foodReturnOffer: () => ({ repeat: 0, forage: 90 }),
      stageRun: () => async () => {},
      intelligence: {
        environment: { observe: async () => ({ health: hp }) },
        registry: { get: () => ({ estimateRisk: () => 0.04 }) }
      },
      structureValue: { SECONDS: { iron: 152 } },
      call: async () => ({ detail: { spots: [{ name: 'iron_ore', at: { x: 25, y: 80, z: 6 }, fromMe: 2 }] } }),
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'observe') {
          return { status: 'done', detail: { blocks: [{ name: 'gravel', nearest: { x: 24, y: 80, z: 6 }, count: 4 }], entities: [] } }
        }
        return { status: 'done', detail: {} }
      }
    }
    vm.createContext(cjsContext(withSetters(ctx)))
    vm.runInContext(transformSync(`${nightWork}\nthis.nightWorkStep = nightWorkStep`, { loader: 'ts', format: 'cjs' }).code, ctx)
    const res = await ctx.nightWorkStep()
    return { calls, res }
  }

  // Part A: hp=5, 0 food at night inside sealed box -> NO mine(gravel), NO mine_seen, NO bucket, NO tunnel/dig_down!
  const wounded = await runNightWork(5, 0)
  const breakoutMethods = wounded.calls.filter(c => ['mine', 'mine_seen', 'bucket', 'tunnel', 'dig_down'].includes(c.method))
  assert.deepEqual(breakoutMethods, [], `hp=5/0 food must NOT run breakout jobs in nightWork; calls=${JSON.stringify(wounded.calls)}`)
  assert.equal(wounded.res?.stationaryOnly, true, `sealed box at hp=5/0 food must report stationaryOnly=true; res=${JSON.stringify(wounded.res)}`)

  // Control: hp=17, foes=0 -> gravel/ore still eligible normally
  const healthy = await runNightWork(17, 0)
  const healthyWork = healthy.calls.filter(c => ['mine', 'mine_seen', 'tunnel', 'dig_down'].includes(c.method))
  assert.ok(healthyWork.length >= 1, `control hp=17/foes=0 must still perform night mining; calls=${JSON.stringify(healthy.calls)}`)

  // Part B: loopNight at hp=5, food=12, 0 food, foes=0 after 2 no-op nightWorkStep calls MUST stay in loopNight ('continue'), not drop to graph!
  const nightSrc = declSource(require.resolve('../campaign/loop/night'), 'loopNight')
  let nowT = 500000
  const nightCalls: string[] = []
  const nCtx = cjsContext({
    process: { env: {} },
    state: {
      dimension: 'overworld', health: 5, food: 12, pos: { x: 23, y: 80, z: 6 },
      inventory: { stone_pickaxe: 2, cobblestone: 12 }, playPolicy: { mode: 'speedrun' }
    },
    sit: {
      surface: false, night: true, dusk: false, inWater: false, buried: false, foes: 0,
      work: { block: 0, sky: 15, walls: 4, roof: true, floor: true, sealed: true }
    },
    known: {}, died: false, nightHeld: true, lavaSourceKnown: false, skyLavaSeen: null, knownWater: null,
    FOOD: /cooked_/, RAW: /^(beef|porkchop|chicken)$/, PICK_STONE: /^(stone|iron|diamond)_pickaxe$/,
    gameClock: { now: () => nowT },
    dim: () => 'overworld',
    have: (re: any) => (typeof re === 'string' ? re === 'stone_pickaxe' : re.test('stone_pickaxe')) ? 2 : 0,
    todNow: () => 19400,
    lighter: () => 0, portalBuckets: () => 1, portalFar: () => 999, near3: () => false,
    nightHold: () => true, nightWorkEnabled: true, nightDigWood: () => false,
    READY: { nether: () => false, cast: () => false },
    setNightHeld () {}, setStage () {}, log () {},
    sense: async () => {}, refresh: async () => {},
    nightWorkStep: async () => { nowT += 400; return { progress: false, stationaryOnly: true } },
    act: async (m: string) => { nightCalls.push(m); nowT += 1000; return { status: 'done', detail: {} } }
  })
  const loopNight = vm.runInNewContext(`${nightSrc}; loopNight`, nCtx)
  const flow1 = await loopNight({ lastProgressAt: 0 })
  const flow2 = await loopNight({ lastProgressAt: 0 })
  assert.equal(flow1, 'continue', `1st no-op must continue inside loopNight; flow=${String(flow1)}`)
  assert.equal(flow2, 'continue', `2nd no-op at hp=5/0 food must NOT return undefined to surface FindFood; flow=${String(flow2)}`)
  assert.ok(nightCalls.includes('wait'), `must wait safely inside sealed shelter until dawn; calls=${JSON.stringify(nightCalls)}`)
  assert.equal(nightCalls.includes('unstuck'), false, `must never run unstuck at hp=5 inside shelter; calls=${JSON.stringify(nightCalls)}`)
})

// ============================================================================
// W195-2 (w194-l3/s1@77.1m: recentDryEscapeFire skipped escape_fire at hp=8,
//   ne_burrow refused "тело в огне при малом хп", then rest() fell into open
//   refugeRun "бегство" hp 8->1->0!):
//   When ne_burrow refuses in Nether dry fire with >=6 building blocks,
//   rest() MUST seal via shelter({ mode: 'box' }) and heal inside — NEVER open refugeRun!
// ============================================================================

test('W195-2: rest() in Nether seals shelter(box) when ne_burrow refuses in dry fire instead of open refugeRun', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let refugeCalled = false
  let markedBurrow = false
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 8, food: 20, fireResistance: false, onFire: true,
      pos: { x: 122, y: 52, z: 31 },
      inventory: {
        stone_pickaxe: 2, iron_pickaxe: 1, cobblestone: 34, basalt: 18,
        netherrack: 7, cooked_beef: 1
      },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false,
      onFire: true, buried: false, foes: 0, work: { sealed: false }
    };
    known.netherPortal = { x: 10, y: 70, z: 10 };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    setRestIdleUntil = () => {};
    recentDryEscapeFire = () => true;
    markSealedBurrow = () => { onMarkBurrow(); };
    inSealedBurrow = () => false;
    refugeRun = async () => { onRefuge(); return { status: 'done', detail: {} }; };
    act = async (m, p) => {
      onAct(m, p || {});
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: false, why: 'тело в огне при малом хп — сначала выход из огня' } };
      if (m === 'shelter' && p && p.mode === 'box') {
        sit.work = { sealed: true };
        sit.onFire = false;
        state.onFire = false;
        return { status: 'done', detail: { sealed: true } };
      }
      if (m === 'wait') {
        state.health = 18;
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, {
    globals: {
      onAct: (m: string, p: any) => calls.push({ m, p }),
      onRefuge: () => { refugeCalled = true },
      onMarkBurrow: () => { markedBurrow = true }
    }
  })

  await ctx.module.exports.rest(16)
  assert.equal(calls.some(c => c.m === 'escape_fire'), false, `must NOT repeat dry escape_fire within 12s; calls=${JSON.stringify(calls)}`)
  assert.equal(refugeCalled, false, `must NOT fall back to open refugeRun after ne_burrow fire refusal; calls=${JSON.stringify(calls)}`)
  const boxCall = calls.find(c => c.m === 'shelter' && c.p?.mode === 'box')
  assert.ok(boxCall, `must seal with shelter({ mode: 'box' }) when ne_burrow refuses in dry fire; calls=${JSON.stringify(calls)}`)
  assert.equal(markedBurrow, true, 'must call markSealedBurrow() after sealing box')
  assert.ok(calls.some(c => c.m === 'wait'), `must heal inside sealed box with wait; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W195-3 (w194-l25/s3@67.4m: hp=1, food=9, foes=0, threat=3, y=77 ran 3x
//   escape_fire in place on (71,77,63) with 206 netherrack in bag):
//   1st tick may run escape_fire ONCE; 2nd tick within 12s on the same cell
//   with foes=0 and blocks>=4 MUST NOT repeat escape_fire — seals shelter(box)!
// ============================================================================

test('W195-3: loopSelect does not loop escape_fire at hp=1, foes=0, threat=3 on same cell — seals shelter(box) on repeat tick', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  let nowT = 2_000_000
  let dryMarkedAt = -Infinity
  const calls: Array<{ m: string; p: any }> = []
  const st: any = {
    dimension: 'the_nether',
    health: 1,
    food: 9,
    pos: { x: 71, y: 77, z: 63 },
    fireResistance: false,
    tactics: { threatLevel: 3, state: { fireResistance: false, contact: false } }
  }
  const sit: any = { inLava: false, onFire: true, foes: 0, inWater: false, surface: true }
  const ctx = cjsContext({
    only: null,
    state: st,
    sit,
    died: false,
    known: { fortress: { x: 57, y: 74, z: 25 } },
    memorySnapshot: { places: {} },
    FOOD: /cooked_/,
    gameClock: { now: () => nowT },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 206 : 0),
    fireResNow: () => 0,
    sense: async () => {},
    leaveBlazeFire: async () => false,
    markSealedBurrow: () => {},
    markDryEscapeFire: () => { dryMarkedAt = nowT },
    recentDryEscapeFire: (ms = 12000) => (nowT - dryMarkedAt) < ms,
    act: async (method: string, params: any = {}) => {
      calls.push({ m: method, p: params })
      if (method === 'shelter' && params.mode === 'box') {
        return { status: 'done', detail: { sealed: true } }
      }
      return { status: 'done', detail: {} }
    }
  })
  const loopSelect = vm.runInNewContext(`${src}; loopSelect`, ctx)

  // Tick 1: first dry burn tick -> single escape_fire (and NO flee since foes===0)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  nowT += 200
  // Tick 2: still onFire on same cell (71,77,63) 200ms later -> MUST NOT repeat escape_fire, seals shelter(box) + wait(3)!
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })

  const escCount = calls.filter(c => c.m === 'escape_fire').length
  assert.equal(escCount, 1, `must run escape_fire at most ONCE on same cell at hp=1/foes=0, got ${escCount}; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `repeat dry burn tick must seal with shelter(box); calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'refuge'), false, `sealed box at hp=1/0 food/foes=0 must wait inside, not launch refuge; calls=${JSON.stringify(calls)}`)
})

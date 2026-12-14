'use strict'
// Wave 205 Overworld / loopSelect / loopNight regression tests (pure behavioral, 0 source-regex):
// - W205-1: runDeepLava survives <=80 bl. LavaPoolPortal drift between budgets and surfaces + relocates 96 bl.
//   after 4 budgets without casting a portal even when unreachable lava sound resets dryBudgets (w204-l3/s2,s3,s4 112-115m)
// - W205-2: runDeepLava handles shaftLeg NIGHT_RISK with moved=false by lighting + 4-bl. sidestep instead of
//   immediately aborting with NIGHT_RISK (w204-l3/s3@84..86m)
// - W205-3: loopSelect (hp=3 Nether ReturnHomeForSupply) and loopNight (hp=4 OW cave unclosable box)
//   step 3 bl. (maxFallHp:0) + retry shelter(box) / flee instead of standing exposed or calling NO_FOOD refuge
//   (w204-l25/s1@68.2m + w204-l3/s3@136m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { runDeepLava, resetDeepLavaMemory, type DeepLavaPort } from '../src/campaign/deep-lava'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

test('W205-1: runDeepLava relocates to surface + 96 bl. after 4 no-cast budgets with unreachable lava sound and 40-bl. drift between calls', async () => {
  resetDeepLavaMemory()
  let clockMs = 100_000
  const pos = { x: 227, y: -54, z: -25 }
  const acts: Array<{ m: string; p: any }> = []
  let surfLeg = 0
  const makePort = (initialTurn?: number): DeepLavaPort => ({
    now: () => clockMs,
    stopped: () => false,
    position: () => ({ ...pos }),
    portal: () => false,
    water: () => true,
    hear: true,
    ...(initialTurn !== undefined ? { initialTurn } : {}),
    prepare: async () => {},
    cast: async () => ({ status: 'done', detail: {} }),
    act: async (m, p = {}) => {
      acts.push({ m, p })
      clockMs += 1000
      if (m === 'observe') return { status: 'done', detail: { blocks: [] } }
      if (m === 'portal' && p.listen) {
        // Unreachable popping lava sound behind a wall — used to reset dryBudgets=0 forever!
        return { status: 'done', detail: { heard: [{ dir: 'east', dist: 10, flat: 10 }] } }
      }
      if (m === 'tunnel') {
        const step = Number(p.length) || 8
        if (p.direction === 'north') pos.z -= step
        else if (p.direction === 'east') pos.x += step
        else if (p.direction === 'south') pos.z += step
        else if (p.direction === 'west') pos.x -= step
        clockMs += 25_000
        return { status: 'done', detail: { walked: step, dug: step * 2 } }
      }
      if (m === 'surface') {
        surfLeg++
        pos.y = surfLeg === 1 ? 12 : 64
        return { status: 'done', detail: { stopped: surfLeg === 1 ? 'время вышло' : undefined } }
      }
      if (m === 'goto') {
        pos.x = Number(p.x ?? pos.x)
        pos.z = Number(p.z ?? pos.z)
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  })

  // Budget #1: hears lava, drifts >=16 bl., budget ends (noCastBudgets=1)
  const r1 = await runDeepLava(makePort(0), 60)
  assert.equal(r1, 'бюджет глубокого пути исчерпан')
  // Simulate LavaPoolPortal walking 41 bl. between budgets (previously wiped <=16 memo!)
  pos.x += 41
  clockMs += 65_000
  const r2 = await runDeepLava(makePort(), 60)
  assert.equal(r2, 'бюджет глубокого пути исчерпан')
  clockMs += 65_000
  const r3 = await runDeepLava(makePort(), 60)
  assert.equal(r3, 'бюджет глубокого пути исчерпан')
  assert.equal(acts.some(a => a.m === 'surface'), false, 'must NOT surface before 4th no-cast budget when lava sounded')

  // Budget #4: 4th budget without casting a portal -> climbs to surface (y>=58) and relocates 96 bl.!
  clockMs += 65_000
  const r4 = await runDeepLava(makePort(), 60)
  assert.match(r4, /выхожу наверх/)
  assert.equal(acts.filter(a => a.m === 'surface').length, 2, 'must complete multi-leg climb to y>=58')
  const reloc = acts.find(a => a.m === 'goto' && a.p?.surface === 'strict')
  assert.ok(reloc, 'must relocate horizontally on surface after 4 no-cast budgets')
  const surfBeforeReloc = acts.filter(a => a.m === 'surface')
  assert.ok(surfBeforeReloc.length >= 2 && pos.y >= 58, `must be on surface; pos=${JSON.stringify(pos)}`)
})

test('W205-2: runDeepLava handles shaftLeg NIGHT_RISK with moved=false by lighting and sidestepping 4 bl.', async () => {
  resetDeepLavaMemory()
  const prevShaft = process.env.ND_OW_DEEP_SHAFT
  process.env.ND_OW_DEEP_SHAFT = '1'
  try {
    let clockMs = 200_000
    const pos = { x: 100, y: 14, z: -20 }
    const acts: Array<{ m: string; p: any }> = []
    let downCalls = 0
    const port: DeepLavaPort = {
      now: () => clockMs,
      stopped: () => false,
      position: () => ({ ...pos }),
      portal: () => false,
      water: () => true,
      hear: false,
      initialTurn: 0,
      prepare: async () => {},
      cast: async () => ({ status: 'done', detail: {} }),
      act: async (m, p = {}) => {
        acts.push({ m, p })
        clockMs += 1000
        if (m === 'observe') return { status: 'done', detail: { blocks: [] } }
        if (m === 'shelter' && p.mode === 'light') return { status: 'done', detail: { placed: 1 } }
        if (m === 'tunnel' && p.direction === 'down') {
          downCalls++
          if (downCalls === 1) {
            // Exact w204-l3/s3@84m failure: 0 blocks moved + NIGHT_RISK
            return { status: 'done', detail: { walked: 0, dug: 0, stopped: 'NIGHT_RISK: открытый или опасный колодец' } }
          }
          pos.y = -54
          clockMs += 60_000
          return { status: 'done', detail: { walked: 68, dug: 68 } }
        }
        if (m === 'tunnel' && p.direction !== 'down') {
          pos.z -= 4
          return { status: 'done', detail: { walked: 4, dug: 8 } }
        }
        return { status: 'done', detail: {} }
      }
    }
    const res = await runDeepLava(port, 60)
    assert.notEqual(res, 'NIGHT_RISK', `must light + sidestep on !moved shaft NIGHT_RISK instead of aborting; acts=${JSON.stringify(acts)}`)
    assert.ok(acts.some(a => a.m === 'shelter' && a.p?.mode === 'light'), 'must light open shaft once')
    assert.ok(acts.some(a => a.m === 'tunnel' && a.p?.direction !== 'down' && a.p?.length === 4), 'must sidestep 4 bl.')
    assert.ok(downCalls >= 2, `must resume shaft descent after sidestep; downCalls=${downCalls}`)
  } finally {
    if (prevShaft === undefined) delete process.env.ND_OW_DEEP_SHAFT
    else process.env.ND_OW_DEEP_SHAFT = prevShaft
  }
})

test('W205-3: loopSelect (hp=3 Nether) and loopNight (hp=4 OW cave) step 3 bl. + retry box / flee on unclosable shelter(box)', async () => {
  // Part A: loopSelect hp=3 in Nether ReturnHomeForSupply with 0 food & unclosable shelter(box)
  const selectSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const selCalls: Array<{ m: string; p: any }> = []
  let boxTry = 0
  const returnStage = { name: 'ReturnHomeForSupply', pauseKey: 'ReturnHomeForSupply', needed: () => true, ready: () => true, defer: () => false }
  const selCtx: any = {
    Math, Date, Number, String, Array, Object, RegExp, JSON, Promise, setTimeout,
    process: { env: {} },
    state: {
      health: 3, food: 6, pos: { x: 20, y: 70, z: -15 },
      tactics: { threatLevel: 1 },
      inventory: {}
    },
    sit: { foes: 0, onFire: false, inLava: false, surface: false, first: null, fight: { order: [] } },
    died: false,
    only: null,
    OW_DEEP: true,
    fightGearWanted: false,
    homeForGearState: null,
    skyLavaSeen: null,
    known: { dragonWon: false, netherReturn: null },
    STAGES: [returnStage],
    OTHER_WORLD: new Set(),
    netherHomeAt: 0,
    EYES_NEED: 12,
    dim: () => 'the_nether',
    hasFireResistance: () => false,
    fireResReady: () => false,
    inSealedBurrow: () => false,
    lighter: () => true,
    have: () => 20,
    foodUnits: () => 0,
    goldOn: () => false,
    pearlsNow: () => 0,
    weakAndHungry: () => false,
    READY: { ReturnHomeForSupply: () => true },
    gameClock: { now: () => 100_000 },
    fails: new Map(),
    failureKey: (x: string) => x,
    setStage: () => {},
    log: () => {},
    continueFortressChoice: async () => false,
    intelligence: { select: async () => ({ stage: returnStage, strategy: { id: 'ReturnHomeForSupply' } }) },
    needNetherGear: () => false,
    needNetherFightGear: () => false,
    homeForGearHeld: () => false,
    shouldBurrowInNether: () => ({ allow: false, reason: 'no-threat' }),
    markSealedBurrow: () => {},
    act: async (m: string, p: any = {}) => {
      selCalls.push({ m, p })
      if (m === 'shelter' && p.mode === 'box') {
        boxTry++
        if (boxTry === 1) return { status: 'done', detail: { stopped: 'клетка не закрывается целыми стенами' } }
        return { status: 'done', detail: { ok: true, sealed: true } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const runSelect = vm.runInNewContext(
    `(async () => { ${selectSrc}; return await loopSelect({ fails: new Map(), failureKey: (n) => n, cooling: () => false, netherThreatWaits: 0 }) })`,
    cjsContext(selCtx)
  )
  const selRes = await runSelect()
  assert.equal(selRes, 'continue')
  const stepGoto = selCalls.find(c => c.m === 'goto' && c.p?.descent === false && c.p?.maxFallHp === 0)
  assert.ok(stepGoto, `must step 3 bl. (maxFallHp:0) on unclosable shelter(box) at hp=3; calls=${JSON.stringify(selCalls)}`)
  assert.equal(selCalls.filter(c => c.m === 'shelter' && c.p?.mode === 'box').length, 2, 'must retry shelter(box) after 3-bl. step')
  assert.equal(selCalls.some(c => c.m === 'refuge'), false, 'must NOT call NO_FOOD refuge when food=0 and unclosable resolved')

  // Part B: loopNight hp=4 underground OW with unclosable shelter(box) & 0 foes -> steps 3 bl. + retries box
  const nightCalls: Array<{ m: string; p: any }> = []
  let nightBoxTry = 0
  let sealedNow = false
  const nightCtx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 4,
      food: 12,
      pos: { x: 10, y: -6, z: 10 },
      timeOfDay: 15000,
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 1, cobblestone: 32, bread: 2 }
    };
    sit = {
      surface: false, night: true, dusk: false, inWater: false, inLava: false, onFire: false,
      buried: false, foes: 0,
      work: { sealed: false, walls: 1, roof: false }
    };
    died = false;
    log = () => {};
    refresh = async () => {};
    waterNear = async () => false;
    sense = async () => { sit.work.sealed = isSealed(); };
    boxOrDigDown = async () => false;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') {
        const n = nextBox();
        if (n === 1) return { status: 'done', detail: { stopped: 'клетка не закрывается целыми стенами' } };
        setSealed();
        return { status: 'done', detail: { ok: true, sealed: true } };
      }
      return { status: 'done', detail: {} };
    };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: {
      onAct: (m: string, p: any) => nightCalls.push({ m, p }),
      nextBox: () => ++nightBoxTry,
      setSealed: () => { sealedNow = true },
      isSealed: () => sealedNow
    }
  })
  const nightRes = await nightCtx.loopNight({ fails: new Map(), failureKey: (n: string) => n, cooling: () => false, netherThreatWaits: 0 })
  assert.equal(nightRes, 'continue')
  assert.ok(nightCalls.some(c => c.m === 'goto' && c.p?.descent === false && c.p?.maxFallHp === 0),
    `loopNight at hp=4 must step 3 bl. (maxFallHp:0) after unclosable box; calls=${JSON.stringify(nightCalls)}`)
  assert.equal(nightCalls.filter(c => c.m === 'shelter' && c.p?.mode === 'box').length, 2,
    `loopNight at hp=4 must retry shelter(box) after stepping off unclosable cell; calls=${JSON.stringify(nightCalls)}`)
})

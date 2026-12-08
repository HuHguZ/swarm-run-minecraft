'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { runDeepLava, type DeepLavaPort } from '../src/campaign/deep-lava'

const read = (name: string) => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8')

function loadLoopSelect (opts: {
  state: any
  sit: any
  selectedId: string
  needStages?: any[]
  owDeep?: boolean
  skyLavaSeen?: any
}) {
  let deepCastCalls = 0
  const fails = new Map<string, any>([['DeepLavaPortal', { owPause: true }]])
  const logs: string[] = []
  const inv = opts.state.inventory || {}
  const haveFn = (pat: any) => Object.entries(inv).reduce((n, [k, v]: any) => n + ((typeof pat === 'string' ? k === pat : pat.test(k)) ? Number(v) : 0), 0)
  const selectedStage = { name: opts.selectedId === 'ScoutLava' || opts.selectedId === 'DeepLavaPortal' ? 'cast' : 'water', pauseKey: opts.selectedId, needed: () => true, ready: () => true, defer: () => false, done: () => false, run: async () => {} }
  const waterStage = { name: 'water', pauseKey: 'GetWater', needed: () => true, ready: () => true, defer: () => false, done: () => false, run: async () => {} }
  const stages = opts.needStages || [waterStage, selectedStage]
  const loop: any = {
    fails,
    failureKey: (n: string) => n,
    cooling: () => false,
    netherThreatWaits: 0
  }
  const context: any = {
    process: { env: { ND_OW_DEEP_LAVA: opts.owDeep ? '1' : '0' } },
    only: null,
    EYES_NEED: 12,
    OW_DEEP: !!opts.owDeep,
    state: opts.state,
    sit: opts.sit,
    memorySnapshot: {},
    died: false,
    known: {},
    fightGearWanted: false,
    homeForGearState: null,
    blazeDugInAt: -Infinity,
    skyLavaSeen: opts.skyLavaSeen ?? null,
    setBlazeDugInAt: () => {},
    setHomeForGearState: () => {},
    setStage: () => {},
    log: (m: string) => logs.push(m),
    refresh: async () => {},
    sense: async () => {},
    have: haveFn,
    y: () => opts.state.pos?.y ?? 64,
    dim: () => opts.state.dimension || 'overworld',
    pearlsNow: () => 0,
    foodUnits: () => 8,
    goldOn: () => false,
    lighter: () => !!(inv.flint_and_steel || inv.fire_charge),
    STAGES: stages,
    OTHER_WORLD: new Set(),
    weakAndHungry: () => false,
    READY: { nether: () => false },
    netherLack: () => '',
    fightReady: () => false,
    fightLack: () => '',
    stageRun: () => async () => {},
    eyesWant: () => 12,
    bastionPearlsPending: () => false,
    rodsWanted: () => false,
    netherRetryState: () => '',
    act: async () => ({ status: 'done' }),
    leaveWater: async () => true,
    boxAndDown: async () => false,
    markSealedBurrow: () => {},
    inSealedBurrow: () => false,
    returnFromNether: async () => {},
    craft: async () => false,
    ensurePick: async () => true,
    deepCast: async () => { deepCastCalls++ },
    continueFortressChoice: async () => false,
    replenishNetherSupply: async () => ({ ready: false }),
    goldUp: async () => {},
    ensureNearGoldBoots: async () => {},
    shouldBurrowInNether: () => ({ allow: false }),
    tryNetherPickRecovery: async () => ({ recovered: false }),
    intelligence: {
      select: async () => ({ strategy: { id: opts.selectedId }, stage: selectedStage }),
      wrap: (x: any) => x
    },
    gameClock: { now: () => 1000 },
    loopNetherThreat: async () => {}
  }
  vm.runInNewContext(
    transformSync(
      'let homeWaits=0,goldUpAt=-Infinity;\n' +
      declarationsOf(read('campaign/loop/select.ts'), 'loopSelect') + ';this.run=loopSelect',
      { loader: 'ts' }
    ).code,
    context
  )
  return {
    run: () => context.run(loop),
    get deepCastCalls () { return deepCastCalls },
    fails,
    logs
  }
}

test('W21-1: loopSelect underground (y=4) with water_bucket+lighter redirects ScoutLava straight to deepCast (w20-l2-ow slot-3)', async () => {
  const f = loadLoopSelect({
    state: { dimension: 'overworld', pos: { x: 277, y: 4, z: -218 }, inventory: { water_bucket: 1, flint_and_steel: 1 }, tactics: { threatLevel: 0 } },
    sit: { surface: false, inLava: false, foes: 0 },
    selectedId: 'ScoutLava',
    owDeep: true
  })
  const flow = await f.run()
  assert.equal(flow, 'continue')
  assert.equal(f.deepCastCalls, 1, 'must run deepCast instead of climbing 61 blocks to surface for ScoutLava')
  assert.equal(f.fails.has('DeepLavaPortal'), false, 'must clear DeepLavaPortal pause when pivoting from ScoutLava underground')
})

test('W21-2a: loopSelect redirects DeepLavaPortal to GetWater when bucket is empty (w20-l2-ow slot-4)', async () => {
  const f = loadLoopSelect({
    state: { dimension: 'overworld', pos: { x: 164, y: 22, z: -41 }, inventory: { bucket: 1, flint_and_steel: 1 }, tactics: { threatLevel: 0 } },
    sit: { surface: false, inLava: false, foes: 0 },
    selectedId: 'DeepLavaPortal',
    owDeep: true
  })
  const res = await f.run()
  assert.equal(typeof res, 'object')
  assert.equal(res.s.name, 'water', 'must fetch water (GetWater) before running DeepLavaPortal with an empty bucket')
})

test('W21-2b: runDeepLava under ND_OW_DEEP_SHAFT with empty bucket and no visible/heard water returns immediately without digging down to -54 (w20-l2-ow slot-4)', async () => {
  const prev = process.env.ND_OW_DEEP_SHAFT
  process.env.ND_OW_DEEP_SHAFT = '1'
  try {
    let t = 0
    const calls: string[] = []
    const port: DeepLavaPort = {
      now: () => t,
      stopped: () => false,
      position: () => ({ x: 164, y: 22, z: -41 }),
      portal: () => false,
      water: () => false,
      hear: true,
      prepare: async () => {},
      cast: async () => ({ status: 'done' }),
      act: async (method, params) => {
        t += 1000
        calls.push(`${method}:${params.direction || params.fluid || params.mode || ''}`)
        if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
        if (method === 'portal') return { status: 'done', detail: { heard: [] } }
        if (method === 'bucket') return { status: 'done', detail: { stopped: 'не вижу источника воды' } }
        return { status: 'done', detail: {} }
      }
    }
    const res = await runDeepLava(port, 600)
    assert.match(res, /воды под землёй нет/, 'must exit cleanly to fetch water')
    assert.equal(calls.some(c => c.startsWith('tunnel:') || c.startsWith('dig_down:')), false, 'must NOT dig downward with empty bucket when no water is seen or heard')
  } finally {
    if (prev === undefined) delete process.env.ND_OW_DEEP_SHAFT
    else process.env.ND_OW_DEEP_SHAFT = prev
  }
})

test('W21-3: runDeepLava bypasses 4 consecutive cave voids (up to 6) and loopStage treats downward DeepLavaPortal progress as non-empty (w20-l2-ow slot-3)', async () => {
  const prev = process.env.ND_OW_DEEP_SHAFT
  process.env.ND_OW_DEEP_SHAFT = '1'
  try {
    let t = 0
    let pos = { x: 271, y: 18, z: -218 }
    let portal = false
    let voidsLeft = 4
    const port: DeepLavaPort = {
      now: () => t,
      stopped: () => false,
      position: () => ({ ...pos }),
      portal: () => portal,
      water: () => true,
      hear: false,
      prepare: async () => {},
      cast: async () => { portal = true; return { status: 'done', detail: {} } },
      act: async (method, params) => {
        t += 1000
        if (method === 'observe') {
          return { status: 'done', detail: { blocks: pos.y <= -54 ? [{ name: 'lava', nearest: { x: pos.x + 2, y: -55, z: pos.z }, remembered: false }] : [] } }
        }
        if (method === 'tunnel' && params.direction === 'down') {
          if (voidsLeft > 0) {
            voidsLeft--
            return { status: 'done', detail: { stopped: 'под ногами пустота (пещера) глубже 3' } }
          }
          pos.y = -54
          return { status: 'done', detail: {} }
        }
        if (method === 'tunnel' && params.direction !== 'down') {
          pos.x += 8
          return { status: 'done', detail: { walked: 8, dug: 16 } }
        }
        return { status: 'done', detail: {} }
      }
    }
    const res = await runDeepLava(port, 600)
    assert.equal(res, 'портал подтверждён', 'must clear 4 consecutive cave voids (bypass cap=6) and finish portal')
  } finally {
    if (prev === undefined) delete process.env.ND_OW_DEEP_SHAFT
    else process.env.ND_OW_DEEP_SHAFT = prev
  }

  // Also verify loopStage downward progress in DeepLavaPortal does not pause on TACTICAL
  const failCalls: string[] = []
  const st: any = { dimension: 'overworld', pos: { x: 271, y: 18, z: -218 }, tactics: { threatLevel: 0 } }
  const ctx: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    dim: () => 'overworld',
    setStage: () => {},
    state: st,
    sit: { surface: false, foes: 0 },
    bag: () => '',
    log: () => {},
    stageProgress: () => ({}),
    telemetry: { on: () => false },
    gameClock: { now: () => 1000, wall: { now: () => 1000 } },
    strategyExecuting: false,
    manualControl: false,
    died: false,
    only: null,
    refresh: async () => {},
    sense: async () => {},
    readMemory: async () => {}
  }
  vm.runInNewContext(transformSync(declarationsOf(read('campaign/loop/stage.ts'), 'loopStage') + ';this.run=loopStage', { loader: 'ts' }).code, ctx)
  await ctx.run(
    { fails: new Map(), failureKey: (n: string) => n, failStage: (n: string) => failCalls.push(n), resetPauses: () => {} },
    {
      name: 'cast',
      pauseKey: 'DeepLavaPortal',
      needed: () => true,
      done: () => false,
      defer: () => false,
      interrupted: () => true,
      run: async () => { st.pos.y = 17 }
    },
    49
  )
  assert.deepEqual(failCalls, [], 'descending 1 block in DeepLavaPortal before TACTICAL must not pause stage')
})

test('W21-4: loopNight uses shelter box or flees wet surface pit instead of repeating 25x at same spot (w20-l2-ow slot-1)', async () => {
  const calls: string[] = []
  const state: any = { dimension: 'overworld', health: 20, food: 15, pos: { x: 19, y: 63, z: 8 }, inventory: { stone_pickaxe: 1 } }
  const sit: any = { surface: true, night: true, dusk: false, inWater: false, buried: false, foes: 0 }
  const context: any = {
    process: { env: {} },
    died: false,
    state,
    sit,
    known: {},
    nightHeld: true,
    lavaSourceKnown: false,
    nearEmptySkySurvey: () => true,
    setNightHeld: () => {},
    setStage: () => {},
    skyLavaSeen: null,
    setLavaSourceKnown: () => {},
    knownWater: null,
    setSkyLookAt: () => {},
    setSkyLavaSeen: () => {},
    log: () => {},
    have: () => 1,
    dim: () => 'overworld',
    PICK_STONE: /stone_pickaxe/,
    portalFar: () => Infinity,
    portalBuckets: () => 1,
    todNow: () => 14000,
    lighter: () => false,
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    sense: async () => {},
    refresh: async () => {},
    castNear: () => false,
    nightHold: () => true,
    nightDigWood: () => true,
    READY: { nether: () => false },
    stageProgress: () => ({}),
    stageRun: () => async () => {},
    near3: () => false,
    act: async (m: string, p: any) => {
      calls.push(`${m}:${p?.mode || p?.seconds || p?.timeoutSeconds || ''}`)
      if (m === 'shelter' && p?.mode === 'enter') return { detail: { sealed: false, depth: 1, stopped: 'вода в стенке ямы — тут не копаю', note: 'ПОТОЛОК ОТКРЫТ (не к чему прислонить)' } }
      if (m === 'shelter' && p?.mode === 'box') return { detail: { sealed: false, stopped: 'не удалось закрыться на месте' } }
      if (m === 'refuge') return { detail: { stayed: false, how: 'flee' } }
      return { status: 'done', detail: {} }
    },
    setNightTrip: () => {},
    leaveWater: async () => true,
    waitDugOut: async () => {},
    toSurface: async () => true,
    structureValue: { NIGHT_SECONDS: 2 },
    lavaLookout: async () => {},
    enterNether: async () => {},
    nightWorkEnabled: false,
    nightWorkHere: () => false,
    nightWorkStep: async () => null,
    gameClock: { now: () => 10000 }
  }
  vm.runInNewContext(
    transformSync(
      'let nightDigAt=0,nightCastAt=0,nightEnterAt=0,nightWaterAt=0,nightDeepAt=0,nightIronEmpty=0,nightKitEmpty=0,nightSurfaceStall=null;const nightLooked=new Set();\n' +
      declarationsOf(read('campaign/loop/night.ts'), 'loopNight') + ';this.run=loopNight',
      { loader: 'ts' }
    ).code,
    context
  )
  await context.run({ lastProgressAt: 0 })
  assert.ok(calls.includes('shelter:box'), 'must try direct shelter:box when shelter:enter leaves open pit')
  assert.ok(calls.includes('flee:4'), 'must step away from wet pit (flee 4s) instead of waiting 5s on same cell')
  assert.equal(calls.includes('wait:5'), false, 'must NOT wait 5s on the same open wet pit')
})

test('W21-5: loopIdle immediately escapes sit.buried and TACTICAL-interrupted wait with 0 foes in sealed enclosure (w20-l2-ow slot-2)', async () => {
  let dugOut = 0
  const calls: string[] = []
  const state: any = { health: 4, food: 11, dimension: 'overworld', pos: { x: 80, y: 93, z: 38 }, inventory: { stone_pickaxe: 1 }, tactics: { threatLevel: 2 } }
  const sit: any = { night: false, dusk: false, surface: false, inWater: false, inLava: false, buried: false, foes: 0, work: { walls: 4, roof: true, floor: true, sealed: true } }
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, resetPauses: () => {} }
  const context: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    state,
    sit,
    died: false,
    only: null,
    known: {},
    setStage: () => {},
    dim: () => 'overworld',
    have: () => 1,
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    STAGES: [],
    OTHER_WORLD: new Set(),
    continueFortressChoice: async () => false,
    log: () => {},
    NIGHT_DOWN2: () => false,
    gameClock: { now: () => 0 },
    nightGuard: async () => {},
    leaveWater: async () => {},
    answerThreat: async () => {},
    waitDugOut: async () => { dugOut++; calls.push('waitDugOut') },
    act: async (name: string) => { calls.push(name); return { status: 'interrupted', code: 'TACTICAL' } },
    walkAway: async () => {},
    toSurface: async () => false,
    refresh: async () => {},
    sense: async () => {},
    readMemory: async () => {}
  }
  vm.runInNewContext(
    transformSync(declarationsOf(read('campaign/loop/idle.ts'), 'loopIdle') + ';this.run=loopIdle', { loader: 'ts' }).code,
    context
  )
  // Case 1: wait interrupted by TACTICAL with 0 foes in 4-wall+roof enclosure (suffocation)
  await context.run(loop, [{ name: 'food', defer: () => true, ready: () => true }], 0)
  assert.equal(dugOut, 1, 'TACTICAL-interrupted wait with 0 foes in 4-wall+roof enclosure must call waitDugOut immediately')
  // Case 2: sit.buried === true at top of loopIdle must call waitDugOut before wait
  sit.buried = true
  calls.length = 0
  await context.run(loop, [{ name: 'food', defer: () => true, ready: () => true }], 0)
  assert.deepEqual(calls, ['waitDugOut'], 'sit.buried in loopIdle must escape immediately without calling wait')
})

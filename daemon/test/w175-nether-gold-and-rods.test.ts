'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'

test('W175-1: stageNether refreshes spawner memory after TACTICAL fortress(spawner) and launches blaze directly at <=40 bl. (w174-l25 s3@33m)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places: Record<string, any> = {
    'портал (ад)': { x: 7, y: 64, z: 9, dimension: 'the_nether' },
    'крепость (ад)': { x: 85, y: 76, z: 15, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 78, y: 80, z: -8 }, // 23 bl. from spawner (85,76,15)
    health: 20,
    food: 20,
    inventory: { iron_sword: 1, shield: 1, iron_pickaxe: 1, stone_pickaxe: 2, netherrack: 128, cooked_mutton: 6 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  let spawnerCalls = 0
  const c = campaign(st, { foes: 0, pickLeft: 260, inLava: false, onFire: false, food: 6 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'fortress' && params?.mode === 'spawner') {
      spawnerCalls++
      // Daemon wrote spawner into memory right before TACTICAL interrupt!
      places['спавнер блейзов'] = { x: 85, y: 76, z: 15, dimension: 'the_nether' }
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'до спавнера 22 блоков, по высоте 3' }, state: st, events: [] } }
    }
    if (method === 'blaze') {
      st.inventory.blaze_rod = 7
      return { rpcResult: { status: 'done', detail: { rods: 7, kills: 10, stopped: 'набрал' }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0' } })
  c.known.fortress = { x: 85, y: 76, z: 15 }
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })

  await c.readMemory()
  // Turn 1: fortress(spawner) discovers spawner and gets TACTICAL -> must refresh memory immediately!
  await c.runStage('nether').catch(() => null)
  assert.equal(spawnerCalls, 1, 'first turn calls fortress(spawner) once')
  assert.ok(calls.filter(x => x.method === 'recall').length >= 2, 'must re-read memory after TACTICAL fortress(spawner)')

  // Turn 2: now memory has 'спавнер блейзов' at 23 bl. (<=40 bl.) -> must launch blaze directly with 0 extra fortress(spawner)!
  const callsBefore2 = calls.length
  await c.runStage('nether')
  const turn2Calls = calls.slice(callsBefore2)
  assert.equal(turn2Calls.filter(x => x.method === 'fortress' && x.params?.mode === 'spawner').length, 0,
    'turn 2 must NOT repeat fortress(spawner) when spawner is already in memory within 40 bl.')
  assert.ok(turn2Calls.some(x => x.method === 'blaze'), 'turn 2 must launch blaze directly')
  assert.equal(st.inventory.blaze_rod, 7)
})

test('W175-2: sgRoute goldless mode plans directly from me and allows safe floor-breach only when 0 piglins/brutes visible (w174-l3 s4@70..71m)', async () => {
  const routeSrc = declSource(require.resolve('../src/bastion/sealed-gold/route'), 'sgRoute')
  const pos = new Vec3(88, 36, 39)
  let planStarts: any[] = []
  let piglinVisible = false
  const bot: any = {
    health: 20,
    entity: { position: pos, onGround: true },
    entities: {},
    blockAt: () => ({ name: 'polished_blackstone_bricks', boundingBox: 'block' }),
    inventory: { items: () => [{ name: 'netherrack', count: 64 }, { name: 'iron_pickaxe', count: 1 }] }
  }
  const SLStub: any = {
    AIR: 0, HARD: 3, UNKNOWN: 4,
    key: (x: number, y: number, z: number) => `${x},${y},${z}`,
    keyV: (v: any) => `${v.x},${v.y},${v.z}`,
    bodyCells: () => [pos, pos.offset(0, 1, 0)],
    reachCells: () => [{ x: 95, y: 36, z: 45, d: 10 }], // remote open-air start that would fail goldless!
    adjacentGoal: () => () => true,
    manhattan: () => () => 4,
    fillerCount: () => 64,
    plan: async (opts: any) => {
      planStarts = opts.starts
      return { ok: true, cost: 8, nodes: 8, start: opts.starts[0], path: [{ kind: 'step', to: pos.offset(1, 0, 0), clear: [] }] }
    },
    execute: async () => ({ ok: false, done: 0, why: 'после копки пол хода 88,34,40 ненадёжен' })
  }
  const ctx = cjsContext({
    Vec3,
    gameClock: { now: () => 100000, wall: { now: () => 100000 } },
    planView: () => ({ cls: () => 1, dig: () => 1, forget () {} }),
    mobs: (_b: any, name: string) => (name === 'piglin' && piglinVisible ? [{ id: 1, name: 'piglin', position: new Vec3(92, 36, 39) }] : []),
    seesMob: () => piglinVisible,
    angerSet: () => [],
    log () {},
    xyz: (p: any) => p,
    sleep: async () => {},
    sealBody: async () => {},
    hunker: async () => {},
    downPillar: async () => false,
    noteRouteStop () {},
    routeRetryAt: () => 200000,
    lowY: () => 33,
    walkUnlessBrute: async () => ({ ok: true })
  })
  const sgRoute = vm.runInNewContext(`${routeSrc}; sgRoute`, ctx)

  // Case A: goldless (breach:false), 0 piglins visible -> plans strictly from me (not reachCells!) and promotes floor-breach!
  const stA: any = {
    breach: false, goldless: true, gold: new Map(), pred: new Map([['90,36,39', { pos: new Vec3(90, 36, 39), rank: 1 }]]),
    skip: new Map(), lastBreak: 0
  }
  const SA: any = {
    honest: true, own: new Set(), exposed: true, fails: [], badFloorStops: 2, openBreachPromos: 0,
    deadline: 500000, dug: 0, placed: 0, steps: 0
  }
  const tk: any = { tg: [{ k: '90,36,39', pos: new Vec3(90, 36, 39), rank: 1 }], minRank: 1 }
  const turnA = await sgRoute({ bot, session: { bot }, ctl: { aborted: false }, st: stA, S: SA, SL: SLStub }, tk)
  assert.equal(planStarts.length, 1, 'goldless mode must plan strictly from current cell me (never remote open-air reachCells)')
  assert.equal(planStarts[0].x, pos.x)
  assert.equal(turnA, 'next')
  assert.equal(SA.forceBreach, true, 'goldless with 0 visible piglins/brutes must promote unstable floor to safe breach')
  assert.equal(SA.allowMidBreach, true)

  // Case B: piglin IS visible -> goldless must NOT promote floor-breach!
  piglinVisible = true
  const SB: any = {
    honest: true, own: new Set(), exposed: true, fails: [], badFloorStops: 2, openBreachPromos: 0,
    deadline: 500000, dug: 0, placed: 0, steps: 0
  }
  await sgRoute({ bot, session: { bot }, ctl: { aborted: false }, st: stA, S: SB, SL: SLStub }, tk)
  assert.equal(SB.forceBreach, undefined, 'goldless MUST NOT breach when a piglin is visible within 12 bl.')
})

test('W175-3: sgVitals stops blind hypothesis burn after >=120 digs and >=180s with 0 gold/chests so sealedSurvey runs (w174-l25 s4@20m)', async () => {
  const vitalsSrc = declSource(require.resolve('../src/bastion/sealed-gold/steps'), 'sgVitals')
  let fakeNow = 300000
  const bot: any = {
    health: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(44, 67, 15), onGround: true },
    entities: {},
    inventory: { emptySlotCount: () => 10, items: () => [] }
  }
  const ctx = cjsContext({
    gameClock: { now: () => fakeNow, sleep: async () => {} },
    inLava: () => false,
    answerAttack: async () => false,
    bruteDefense: async () => false,
    mobs: () => [],
    seesMob: () => false,
    inOwnTunnel: () => true,
    foesNear: () => [],
    FOES_RE: /piglin_brute/,
    hunker: async () => false,
    eatIfHungry: async () => {},
    freeBastionBag: async () => 0,
    sealBody: async () => {},
    armGold: async () => false,
    countOf: () => 0,
    GOLD_ARMOR_RE: /golden_/,
    HF: { on: () => true },
    log () {}
  })
  const sgVitals = vm.runInNewContext(`${vitalsSrc}; sgVitals`, ctx)

  const stDry: any = { blocks: 0, gold: new Map(), chests: [], pred: new Map([['1,1,1', {}]]), probes: 0 }
  const SDry: any = { honest: true, dug: 125, startedAt: 100000, deadline: 500000, own: new Set(), fails: [] }
  const resDry = await sgVitals({ bot, session: { bot }, ctl: { aborted: false }, st: stDry, S: SDry, dimension: 'the_nether', SL: { exposure: () => [] } })
  assert.equal(resDry, 'stop', 'must stop blind hypothesis burn at >=120 digs / >=180s with 0 gold so sealedSurvey can re-orient')

  // If gold WAS seen or dug, must continue mining!
  const stGold: any = { blocks: 1, gold: new Map(), chests: [], pred: new Map(), probes: 0 }
  const resGold = await sgVitals({ bot, session: { bot }, ctl: { aborted: false }, st: stGold, S: SDry, dimension: 'the_nether', SL: { exposure: () => [] } })
  assert.notEqual(resGold, 'stop', 'must NOT stop when gold was already dug/seen')
})

test('W175-4: loopSelect skips refuge on unsealable bridge at hp=15 (w174-l25 s3@33m) and stageBastion aborts ceiling tunnel after lava dig_down (w174-l25 s2@31.3m)', async () => {
  // Part A: w174-l25 s3@33m — hp=15 before AND after failed shelter(box), foes=1, no blaze in sit.fight yet
  const selSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const selCalls: string[] = []
  const stSel: any = {
    dimension: 'the_nether', health: 15, food: 20, pos: { x: 78, y: 80, z: -8 },
    fireResistance: false, tactics: { threatLevel: 1, state: {} }
  }
  const selCtx = cjsContext({
    only: null, state: stSel, sit: { inLava: false, onFire: true, foes: 1, inWater: false }, died: false,
    known: { fortress: { x: 85, y: 76, z: 15 } }, memorySnapshot: { places: { 'спавнер блейзов': { x: 85, y: 76, z: 15 } } },
    gameClock: { now: () => 500000 }, dim: () => 'the_nether', setStage () {}, log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 64 : 0),
    fireResNow: () => 0, sense: async () => {}, leaveBlazeFire: async () => false,
    act: async (method: string) => {
      selCalls.push(method)
      if (method === 'shelter') return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } }
      return { status: 'done', detail: {} }
    }
  })
  const loopSelect = vm.runInNewContext(`${selSrc}; loopSelect`, selCtx)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(selCalls.includes('refuge'), false, 'must NOT call refuge(stayIn:true) at hp=15 on unsealable fortress bridge!')
  assert.ok(selCalls.includes('escape_fire'), 'must immediately run escape_fire when box cannot seal at hp=15 under fire')

  // Part B: w174-l25 s2@31.3m — ceiling dig_down hits lava -> must NOT run nether_tunnel from that lava cell!
  const bastCalls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 0, y: 70, z: 0, dimension: 'the_nether' },
    'бастион (ад)': { x: 6, y: 68, z: 91, dimension: 'the_nether' }
  }
  const stBast: any = {
    dimension: 'the_nether', pos: { x: -23, y: 95, z: 25 }, health: 20, food: 20,
    inventory: { iron_pickaxe: 1, stone_pickaxe: 2, cobblestone: 32, netherrack: 64, cooked_mutton: 6 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  const c = campaign(stBast, { foes: 0, pickLeft: 260, inLava: false, onFire: false, food: 6 }, (method, params) => {
    bastCalls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'dig_down') {
      return { rpcResult: { status: 'done', detail: { steps: 0, stopped: 'лава у -23,92,25 — вниз не копаю' }, state: stBast, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_NE_SEALED_APPROACH: '1' } })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })
  await c.readMemory()
  await c.runStage('bastion')
  assert.ok(bastCalls.some(x => x.method === 'dig_down'), 'ceiling descend runs dig_down')
  assert.equal(bastCalls.some(x => x.method === 'nether_tunnel'), false, 'must NOT launch nether_tunnel straight into lava after dig_down stopped on lava!')
})

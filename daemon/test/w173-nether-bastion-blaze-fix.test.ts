'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'

test('W173-1: goToward exits immediately on BASTION_SEARCH_SUPPLY and bastion stage crafts stone_pickaxe before retrying (w172-l3 s1@51m)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 0, y: 40, z: 0, dimension: 'the_nether' },
    'бастион (ад)': { x: 99, y: 43, z: 48, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 25, y: 43, z: 67 },
    health: 20,
    food: 18,
    inventory: { iron_pickaxe: 1, cobblestone: 98, stick: 8, oak_planks: 8, crafting_table: 1, bread: 6 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  const c = campaign(st, { foes: 0, pickLeft: 180, inLava: false, onFire: false, food: 6 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'nether_tunnel') {
      if ((st.inventory.stone_pickaxe || 0) === 0) {
        return { rpcResult: { status: 'done', detail: { ok: false, why: 'не сломал netherrack: BASTION_SEARCH_SUPPLY: no expendable tool' }, state: st, events: [] } }
      }
      st.pos = { x: 80, y: 43, z: 48 }
      return { rpcResult: { status: 'done', detail: { ok: true, moved: 55 }, state: st, events: [] } }
    }
    if (method === 'craft' && params?.item === 'stone_pickaxe') {
      st.inventory.stone_pickaxe = (st.inventory.stone_pickaxe || 0) + (params.count || 1)
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    }
    if (method === 'bastion') {
      return { rpcResult: { status: 'done', detail: { goldBlocksDug: 0, ingotsTraded: 0, stopped: 'ok' }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_SEALED_APPROACH: '1', ND_NE_ROUTE: '0' } })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })

  await c.readMemory()
  // Direct goToward test: must exit immediately on BASTION_SEARCH_SUPPLY without wasting 5 goto calls!
  const ok = await c.goToward({ x: 99, y: 43, z: 48 }, 20, 1, 16)
  assert.equal(ok, false)
  assert.equal(calls.filter(x => x.method === 'goto').length, 0, 'goToward must NOT spam goto legs after BASTION_SEARCH_SUPPLY')

  // Full bastion stage: crafts stone_pickaxe right after goToward BASTION_SEARCH_SUPPLY!
  calls.length = 0
  await c.runStage('bastion')
  assert.ok(calls.some(x => x.method === 'craft' && x.params?.item === 'stone_pickaxe'),
    `bastion stage must craft stone_pickaxe on the spot after BASTION_SEARCH_SUPPLY; calls=${JSON.stringify(calls.map(x => [x.method, x.params?.item]))}`)
})

test('W173-2: coverHere skips descent and seals the face closest to Piglin Brute FIRST (w172-l25 s1@22.4m)', async () => {
  const sealSrc = declSource(require.resolve('../src/nether-cover'), 'seal')
  const meleeSrc = declSource(require.resolve('../src/nether-cover'), 'nearestCloseMelee')
  const coverSrc = declSource(require.resolve('../src/nether-cover'), 'coverHere')
  const placedOrder: string[] = []
  let descendCalls = 0
  let digDownCalls = 0
  const F = new Vec3(-97, 63, 22)
  const brutePos = new Vec3(-95, 63, 22) // 2 blocks EAST (+X) of bot!
  const openCells = [
    F.offset(-1, 0, 0), // west (far from brute)
    F.offset(0, 0, 1),  // south
    F.offset(0, 0, -1), // north
    F.offset(1, 0, 0),  // east (BETWEEN bot and brute!)
    F.offset(1, 1, 0),  // east head (BETWEEN bot and brute!)
    F.offset(0, 2, 0)   // roof
  ]
  const placed = new Set<string>()
  const bot: any = {
    health: 8,
    registry: { effectsByName: { fire_resistance: { id: 12 } } },
    entity: { position: new Vec3(-96.5, 63, 22.5), onGround: true, isOnFire: false, metadata: [0], effects: {} },
    entities: {
      99: { id: 99, name: 'piglin_brute', position: brutePos, isValid: true }
    },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' })
  }
  const ctx = cjsContext({
    gameClock: { now: () => 100000 },
    feetCell: (b: any) => b.entity.position.floored(),
    lavaBelow: () => false,
    onNarrowLedge: () => false,
    around: () => ({ open: openCells.filter(c => !placed.has(`${c.x},${c.y},${c.z}`)), wet: [] }),
    bodyOf: (f: any) => [f, f.offset(0, 1, 0)],
    descend: async () => { descendCalls++; return 0 },
    digDownInPlace: async () => { digDownCalls++; return 0 },
    D: {
      seen: () => ({ name: 'netherrack', boundingBox: 'block' }),
      placeAt: async (_b: any, q: any) => {
        const k = `${q.x},${q.y},${q.z}`
        placed.add(k)
        placedOrder.push(k)
        return true
      }
    },
    airish: () => false,
    LIQUID: /lava|water/,
    xyz: (p: any) => p,
    require: (id: string) => id.includes('lava-escape') ? { inLava: () => false } : {}
  })
  const coverHere = vm.runInNewContext(`${sealSrc}\n${meleeSrc}\n${coverSrc}\ncoverHere`, ctx)
  await coverHere({ bot }, { aborted: false })

  assert.equal(descendCalls, 0, 'must NOT spend 2s digging down while Piglin Brute is within 8 bl.')
  assert.equal(digDownCalls, 0, 'must NOT digDownInPlace while Piglin Brute is within 8 bl.')
  assert.ok(placedOrder.length >= 2, 'must seal open cells around bot')
  const firstTwo = placedOrder.slice(0, 2)
  assert.ok(firstTwo.includes('-96,63,22') && firstTwo.includes('-96,64,22'),
    `first 2 placed blocks MUST be the east barrier between bot and Piglin Brute, got order=${JSON.stringify(placedOrder)}`)
})

test('W173-3: blaze-melee avoids repeating failed boxRest at same cell and bails under shield after 3 low-HP hold ticks without FR (w172-l25 s3@25.6m)', async () => {
  const src = declSource(require.resolve('../src/blaze-melee'), 'meleeCamp')
  const blazePos = new Vec3(85, 76, 16)
  const blazeEntity: any = { id: 50, name: 'blaze', position: blazePos, height: 1.8, isValid: true }
  let fakeNow = 500000
  let boxCalls = 0
  let shieldRaisedCount = 0
  const bot: any = {
    health: 6,
    food: 20,
    isOnFire: false,
    registry: { effectsByName: { fire_resistance: { id: 12 }, wither: { id: 20 } }, blocksByName: { spawner: { id: 52 } } },
    entity: { position: new Vec3(85.5, 76, 22.5), onGround: true, isOnFire: false, metadata: [0], effects: {} },
    entities: { 50: blazeEntity },
    inventory: {
      items: () => [
        { name: 'iron_sword', count: 1, slot: 36 },
        { name: 'netherrack', count: 64, slot: 37 },
        { name: 'cooked_mutton', count: 6, slot: 38 }
      ],
      slots: Object.assign(new Array(46).fill(null), { 45: { name: 'shield', count: 1 } })
    },
    pathfinder: { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false },
    setControlState () {},
    look: async () => {},
    lookAt: async () => {},
    equip: async () => {},
    activateItem () {},
    deactivateItem () {},
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    on () {},
    removeListener () {}
  }
  const BStub: any = {
    makeRadar: () => ({ charged: () => true, quietFor: () => 500, incoming: () => [], stop () {}, stats: { balls: 0, offMax: 0, offN: 0, offSum: 0, lagN: 0, lagSum: 0 } }),
    hasEffect: () => false,
    liveBlazes: () => [blazeEntity],
    seesMe: () => true,
    reachTo: () => 6.5,
    blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
    sweepRisk: () => false,
    frCount: () => 0,
    frSpendOk: () => false,
    drinkable: () => false,
    droppedRods: () => 0,
    fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
    boxRest: async () => { boxCalls++; return { rested: false, why: 'клетка не закрывается' } }
  }
  const ctx = cjsContext({
    Vec3,
    REACH: 2.95,
    OTHER_FOES: new Set(),
    gameClock: { now: () => fakeNow },
    goals: { GoalNear: class GoalNear {} },
    sleep: async (ms: number) => { fakeNow += ms },
    xyz: (p: any) => p,
    countOf: () => 0,
    knownEntities: () => [],
    isWeapon: (it: any) => !!it && /sword|axe/.test(it.name),
    flat: (a: any, b: any) => Math.hypot(a.x - b.x, a.z - b.z),
    plinthCells: () => [],
    onPlinth: () => false,
    climbCell: () => null,
    require: (id: string) => {
      if (id === './blaze') return BStub
      if (id === './blaze/wall') return { placeBlazeScreen: async () => ({ placed: 0 }) }
      if (id === './blaze/dodge') return { attachReflex: () => ({ active: () => false, dir: () => null, stop () {}, stats: {} }) }
      if (id === './pick') return { eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0), canHit: () => false }
      if (id === './combat') return { makeShield: () => ({ wear: async () => {}, raise: async (v: boolean) => { if (v) shieldRaisedCount++ }, stats: { worn: true, raisedMs: 0 } }) }
      if (id === './items') return { bestWeapon: () => ({ name: 'iron_sword' }) }
      if (id === './actions') return {}
      return {}
    }
  })
  const meleeCamp = vm.runInNewContext(`${src}; meleeCamp`, ctx)
  const res = await meleeCamp({ bot }, { aborted: false }, {
    spawner: new Vec3(85, 76, 15),
    want: 6,
    deadline: fakeNow + 15000,
    dead: new Set()
  })
  assert.equal(res.bail, true, `meleeCamp without FR at hp=6 when boxRest fails must bail safely instead of looping to hp=0; got ${JSON.stringify(res)}`)
  assert.equal(boxCalls, 1, `boxRest must NOT be retried at the same cell while boxOffUntil is active, got ${boxCalls} calls`)
  assert.ok(shieldRaisedCount >= 1 && /отступаю|хп критически мало/.test(String(res.stopped || '')), `expected safe shielded bail reason, got ${res.stopped} (shieldRaised=${shieldRaisedCount})`)
})

test('W173-4: loopSelect exits rapid refuge:TACTICAL fire spin via escape_fire (w172-l3 s1@72m)', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  let fakeNow = 300000
  const st: any = { dimension: 'the_nether', health: 9, food: 20, pos: { x: 122, y: 52, z: 29 }, fireResistance: false, tactics: { threatLevel: 1, state: {} } }
  const ctx = cjsContext({
    only: null,
    state: st,
    sit: { inLava: false, onFire: true, foes: 2, inWater: false },
    died: false,
    gameClock: { now: () => fakeNow },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 32 : 0),
    fireResNow: () => 0,
    sense: async () => {},
    leaveBlazeFire: async () => false,
    act: async (method: string) => {
      calls.push(method)
      if (method === 'shelter') return { status: 'done', detail: {} }
      if (method === 'refuge') {
        st.health = 8 // dropped HP during rapid TACTICAL interrupt!
        return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' } }
      }
      return { status: 'done', detail: {} }
    }
  })
  const loopSelect = vm.runInNewContext(`${src}; loopSelect`, ctx)

  // Tick 1: box + refuge interrupted by TACTICAL with HP drop (9 -> 8) -> marks _fireBoxCor!
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.ok(calls.includes('refuge'))

  // Tick 2 (1s later): breaks out into escape_fire instead of spinning 12x refuge(0.3s)!
  fakeNow += 1000
  calls.length = 0
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(calls.includes('refuge'), false, 'must NOT spin in refuge:TACTICAL again on the same fire cell')
  assert.equal(calls.includes('escape_fire'), true, 'must break out via escape_fire on next tick')
})

'use strict'
// Wave 187 behavioral tests (0 source-regex, LF, dist/-compatible):
// - W187-1: coveredTo({ matchY: true }) without explicit minY (bastion/run-approach & nether_tunnel to y=79 roof)
//   does NOT clamp closedBore minY to 75 (keeps freedom to descend to y=40), while explicit minY (portal enter)
//   clamps closedBore minY near portal y (w185-w186 L2.5 s1/s2/s4 0-gold unlock!);
// - W187-2: blaze-melee without FR bails cleanly under shield at hp=10.0 when burning (entity.isOnFire=true)
//   instead of dropping to hp=4 (w186-l25 s3@36.1m);
// - W187-3: travel goToward (home:true) at hp=11 without FR on 'устье в пещеру' descends 4 bl. under the cave
//   mouth and retries nether_tunnel instead of marching openly into Blaze fire via goto (w186-l25 s3@36.1m);
// - W187-4: loopSelect with 0 building blocks at hp<=6 under Ghast threat immediately flees instead of
//   running shelter(box)+refuge(stayIn:true) NO_BLOCKS (w186-l3 s1@93.5m).
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'

test('W187-1: coveredTo(matchY:true) preserves default y=40 descent for bastion/tunnel while honoring explicit minY for portal enter (w185-w186 L2.5 0-gold fix)', async () => {
  const src = declSource(require.resolve('../src/nether-cover'), 'coveredTo')
  const boreCalls: Array<any> = []
  let fakeNow = 100_000
  const bot: any = { entity: { position: new Vec3(6, 73, 62) } }
  const ctx = cjsContext({
    gameClock: { now: () => fakeNow },
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    closedBore: async (_s: any, _c: any, target: any, opts: any) => {
      boreCalls.push({ ...opts })
      bot.entity.position = target.clone ? target.clone() : new Vec3(target.x, target.y, target.z)
      return { ok: true, moved: 10, dug: 20, placed: 4 }
    }
  })
  const coveredTo = vm.runInNewContext(`${src}; coveredTo`, ctx)

  // Case A: bastion/run-approach or nether_tunnel targeting bastion roof y=79 with matchY:true -> minY must stay UNDEFINED (default 40 in closedBore)!
  await coveredTo({ bot }, { aborted: false }, new Vec3(7, 79, 91), { deadline: fakeNow + 60000, radius: 16, matchY: true })
  assert.equal(boreCalls.length, 1)
  assert.equal(boreCalls[0].minY, undefined, `bastion/tunnel coveredTo(matchY:true) MUST NOT clamp minY to 75 (breaks bastion descent!); got minY=${boreCalls[0].minY}`)

  // Case B: portal(mode:'enter') passing explicit minY=61 -> forwarded to closedBore so portal never drops 24 bl. over lava!
  await coveredTo({ bot }, { aborted: false }, new Vec3(-33, 65, -56), { deadline: fakeNow + 60000, radius: 2, matchY: true, minY: 61 })
  assert.equal(boreCalls.length, 2)
  assert.equal(boreCalls[1].minY, 61, `portal enter explicit minY must be forwarded to closedBore; got ${boreCalls[1].minY}`)
})

test('W187-2: blaze-melee without FR bails cleanly under shield at hp=10.0 when burning instead of waiting until hp=4 (w186-l25 s3@36.1m)', async () => {
  const src = declSource(require.resolve('../src/blaze-melee'), 'meleeCamp')
  let fakeNow = 600_000
  let sleepTicks = 0
  let shieldRaised = 0
  const blazeEntity = { id: 7, name: 'blaze', position: new Vec3(84, 79, 0), isValid: true }
  const bot: any = {
    entity: { position: new Vec3(84, 79, -6), onGround: true, isOnFire: true, metadata: [1], yaw: 0, pitch: 0 },
    health: 10,
    food: 20,
    heldItem: { name: 'iron_sword' },
    registry: { blocksByName: {}, effectsByName: { fire_resistance: { id: 12 } } },
    entities: { 7: blazeEntity },
    inventory: {
      items: () => [
        { name: 'iron_sword', count: 1 },
        { name: 'netherrack', count: 64 },
        { name: 'cooked_mutton', count: 2 }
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
    reachTo: () => 6.0,
    blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
    sweepRisk: () => false,
    frCount: () => 0,
    frSpendOk: () => false,
    drinkable: () => false,
    droppedRods: () => 0,
    fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
    boxRest: async () => ({ rested: false, why: 'клетка не закрывается' })
  }
  const ctx = cjsContext({
    Vec3,
    REACH: 2.95,
    OTHER_FOES: new Set(),
    gameClock: { now: () => fakeNow },
    goals: { GoalNear: class GoalNear {} },
    sleep: async (ms: number) => { sleepTicks++; fakeNow += ms },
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
      if (id === './combat') return { makeShield: () => ({ wear: async () => {}, raise: async (v: boolean) => { if (v) shieldRaised++ }, stats: { worn: true, raisedMs: 0 } }) }
      if (id === './items') return { bestWeapon: () => ({ name: 'iron_sword' }) }
      if (id === './actions') return { eat: async () => {} }
      return {}
    }
  })

  const meleeCamp = vm.runInNewContext(`${src}; meleeCamp`, ctx)
  const res = await meleeCamp({ bot }, { aborted: false }, { spawner: new Vec3(84, 79, 0), want: 6, deadline: fakeNow + 60000, dead: new Set() })

  assert.equal(res.bail, true, `meleeCamp without FR must bail immediately when burning at hp=10; res=${JSON.stringify(res)}`)
  assert.ok(shieldRaised >= 1, 'must raise shield before bailing')
  assert.ok(sleepTicks <= 2, `must bail promptly at hp=10 instead of soaking fire; sleepTicks=${sleepTicks}`)
})

test('W187-3: returnFromNether at hp=11 without FR descends 4 bl. under cave mouth and retries nether_tunnel instead of marching openly via goto (w186-l25 s3@36.1m)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 84, y: 79, z: -6 },
    health: 11,
    food: 17,
    fireResistance: false,
    inventory: { stone_pickaxe: 3, netherrack: 200, iron_sword: 1 },
    tactics: { threatLevel: 1, state: {} }
  }
  const sit: any = { foes: 1, inLava: false, onFire: false, pickLeft: 300, surface: false }
  let tunnelN = 0
  const c = campaign(st, sit, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') {
      return { state: { places: { 'портал (ад)': { x: 7, y: 64, z: 9, dimension: 'the_nether' } } } }
    }
    if (method === 'nether_tunnel') {
      tunnelN++
      if (tunnelN <= 2) {
        return { rpcResult: { status: 'done', detail: { ok: false, why: 'устье в пещеру (проёмов 7)' }, state: st, events: [] } }
      }
      // After descending 4 bl. below the cave mouth, closed tunnel reaches portal safely!
      st.pos = { x: 9, y: 64, z: 9 }
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    if (method === 'dig_down') {
      st.pos = { x: 84, y: 75, z: -6 }
      return { rpcResult: { status: 'done', detail: { steps: 4 }, state: st, events: [] } }
    }
    if (method === 'portal') {
      st.dimension = 'overworld'
      return { rpcResult: { status: 'done', detail: { entered: true }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_BLZ_RETRACE: '0', ND_NE_SEALED_APPROACH: '1', ND_EXIT_LOCAL: '0' } })

  await c.readMemory()
  const ok = await c.returnFromNether()

  assert.equal(ok, true, 'must safely reach Overworld via under-cave descent + closed tunnel')
  assert.ok(calls.some(x => x.method === 'dig_down'), `must descend under cave mouth instead of walking openly at hp=11 without FR; calls=${JSON.stringify(calls.map(x => x.method))}`)
  assert.equal(calls.some(x => x.method === 'goto'), false, `must NOT march openly via goto across exposed cave mouth at hp=11 without FR; calls=${JSON.stringify(calls.map(x => x.method))}`)
})

test('W187-4: loopSelect with 0 building blocks at hp=6 under Ghast threat immediately flees instead of shelter(box)+refuge(stayIn) NO_BLOCKS (w186-l3 s1@93.5m)', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  const st: any = {
    dimension: 'the_nether',
    health: 6,
    food: 16,
    pos: { x: 63, y: 66, z: 5 },
    fireResistance: false,
    tactics: { threatLevel: 1, state: {} }
  }
  const sit: any = { inLava: false, onFire: false, foes: 2, inWater: false, surface: false }
  const ctx = cjsContext({
    only: null,
    state: st,
    sit,
    died: false,
    known: { netherPortal: { x: 0, y: 65, z: 0 } },
    memorySnapshot: { places: {} },
    gameClock: { now: () => 5_000_000 },
    dim: () => 'the_nether',
    goldOn: () => true,
    setStage () {},
    log () {},
    have: () => 0, // 0 building blocks, 0 pickaxes!
    fireResNow: () => 0,
    STAGES: [{ name: 'nether', needed: () => true }],
    OTHER_WORLD: new Set(['nether']),
    READY: { nether: () => false },
    fightGearWanted: false,
    fightReady: () => false,
    homeForGearState: null,
    bastionPearlsPending: () => false,
    netherRetryState: () => 'x',
    intelligence: { select: async () => null },
    continueFortressChoice: async () => false,
    sense: async () => {},
    act: async (method: string) => { calls.push(method); return { status: 'done', detail: {} } }
  })

  const loopSelect = vm.runInNewContext(`${src}; loopSelect`, ctx)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })

  assert.equal(calls.includes('shelter'), false, `must NOT call shelter(box) with 0 blocks; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.includes('refuge'), false, `must NOT call refuge(stayIn:true) NO_BLOCKS with 0 blocks; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.includes('flee'), `must immediately flee with 0 blocks at hp=6 under threat; calls=${JSON.stringify(calls)}`)
})

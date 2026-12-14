'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'

test('W174-1: bastion approach crosses outer ridge (>48 bl.) in gold, closes in from 28..56 bl. even after blindApproach>=3, and skips repeat far bastion() (w173-l25 s1/s2)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: -34, y: 63, z: -55, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 63, z: 40, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: -17, y: 63, z: 40 }, // 77 bl. east of bastion (-94,63,40), on exposed ledge!
    health: 20,
    food: 20,
    inventory: { iron_pickaxe: 1, stone_pickaxe: 2, cobblestone: 32, netherrack: 64, cooked_mutton: 6 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  let ridgeStep = 0
  const c = campaign(st, { foes: 0, pickLeft: 260, inLava: false, onFire: false, food: 6 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'perceive') return { detail: { seen: [{ name: 'polished_blackstone_bricks' }], entities: [] } }
    if (method === 'nether_tunnel') {
      // Exposed ledge at x=-17 fails closed tunnel; once at x=-54 (40 bl. from bastion), close-in tunnel reaches x=-74 (20 bl.)!
      if (st.pos.x > -45) {
        return { rpcResult: { status: 'done', detail: { ok: false, segs: 0, dug: 0, why: 'на открытом: ни вниз (сторона закрыта), ни в стену' }, state: st, events: [] } }
      }
      st.pos = { x: -74, y: 58, z: 40 }
      return { rpcResult: { status: 'done', detail: { ok: true, moved: 20, dug: 40 }, state: st, events: [] } }
    }
    if (method === 'goto') {
      ridgeStep++
      // Outer ridge walk moves bot from 77 bl. to 40 bl. (outside brute perimeter!), never inside bastion
      st.pos = { x: -54, y: 63, z: 40 }
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    if (method === 'bastion') {
      const d = Math.hypot(-94 - st.pos.x, 40 - st.pos.z)
      if (d <= 28) {
        return { rpcResult: { status: 'done', detail: { goldBlocksDug: 7, ingotsTraded: 63, bag: { gold_ingot: 0, gold_block: 0, ender_pearl: 9 }, stopped: 'ok' }, state: st, events: [] } }
      }
      return { rpcResult: { status: 'done', detail: { goldBlocksDug: 0, ingotsTraded: 0, stopped: `до бастиона не дошёл: ${Math.round(d)} блоков` }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_SEALED_APPROACH: '1', ND_NE_ROUTE: '0', ND_BURROW: '0' } })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })

  await c.readMemory()
  await c.runStage('bastion')

  assert.ok(ridgeStep >= 1, 'outer-ridge approach in gold armor (>48 bl.) must cross exposed ledge via goto instead of stranding at 77 bl.')
  const bastionCall = calls.find(x => x.method === 'bastion')
  assert.ok(bastionCall, 'must reach bastion and execute bastion()')
  assert.ok(Math.hypot(-94 - st.pos.x, 40 - st.pos.z) <= 28, `bastion() must start within <=28 bl. after ridge+close-in tunnel, ended at (${st.pos.x},${st.pos.z})`)
})

test('W174-2: sgRoute promotes unstable-floor stops up to 8 breach promos (2 stops after 1st) without burning S.fails quota (w173-l25 s4@31m)', async () => {
  const routeSrc = declSource(require.resolve('../src/bastion/sealed-gold/route'), 'sgRoute')
  const pos = new Vec3(40, 45, 8)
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
    adjacentGoal: () => () => true,
    manhattan: () => () => 5,
    fillerCount: () => 64,
    plan: async () => ({ ok: true, cost: 10, nodes: 10, start: pos, path: [{ kind: 'step', to: pos.offset(1, 0, 0), clear: [] }] }),
    execute: async () => ({ ok: false, done: 0, why: 'после копки пол хода 45,69,26 ненадёжен' })
  }
  const ctx = cjsContext({
    Vec3,
    gameClock: { now: () => 100000, wall: { now: () => 100000 } },
    planView: () => ({ cls: () => 1, dig: () => 1, forget () {} }),
    mobs: () => [],
    seesMob: () => false,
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
  const st: any = {
    breach: true, goldless: false, gold: new Map(), pred: new Map([['48,45,26', { pos: new Vec3(48, 45, 26), rank: 1 }]]),
    skip: new Map(), lastBreak: 0
  }
  const S: any = {
    honest: true, own: new Set(['40,45,8']), fails: [], badFloorStops: 1, openBreachPromos: 4,
    deadline: 500000, dug: 0, placed: 0, steps: 0
  }
  const tk: any = { tg: [{ k: '48,45,26', pos: new Vec3(48, 45, 26), rank: 1 }], minRank: 1 }
  const turn = await sgRoute({ bot, session: { bot }, ctl: { aborted: false }, st, S, SL: SLStub }, tk)

  assert.equal(turn, 'next')
  assert.equal(S.openBreachPromos, 5, 'must allow >4 floor-breach promotions (up to 8) in confirmed thin bastion walls')
  assert.equal(S.forceBreach, true, '2nd unstable-floor stop after prior promo must immediately promote to safeFloorBreach')
  assert.equal(S.fails.length, 0, 'promoted floor-breach stop must NOT burn S.fails quota')
})

test('W174-3: returnFromNether crafts pickaxe and closes final 7 bl. to portal; enThreshold tries walkToward even when |dy|<=3 (w173-l3 s1@78..96m)', async () => {
  // Part A: returnFromNether with 0 picks + planks+sticks crafts pickaxe and reaches portal instead of looping 8x!
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' },
    'портал': { x: 26, y: 64, z: 14, dimension: 'overworld' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 8, y: 74, z: 4 }, // 7.6 bl. from portal (1,74,7), same Y!
    health: 8,
    food: 12,
    inventory: { oak_planks: 8, stick: 7, crafting_table: 1, netherrack: 200 },
    armor: { head: 'golden_helmet', torso: null, legs: null, feet: null }
  }
  let portalCalls = 0
  let pickCrafted = false
  const c = campaign(st, { foes: 0, pickLeft: 0, inLava: false, onFire: false, food: 0 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'nether_tunnel') {
      st.pos = { x: 2, y: 74, z: 7 }
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    if (method === 'goto') {
      return { rpcResult: { status: 'done', detail: { stopped: 'не дошёл' }, state: st, events: [] } }
    }
    if (method === 'portal' && params?.mode === 'enter') {
      portalCalls++
      if (portalCalls === 1) {
        return { rpcResult: { status: 'done', detail: { went: false, stopped: 'до порога портала не дошёл ни с одной стороны' }, state: st, events: [] } }
      }
      st.dimension = 'overworld'
      st.pos = { x: 26, y: 64, z: 14 }
      return { rpcResult: { status: 'done', detail: { went: true }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_BLZ_RETRACE: '0' } })
  c.hooks({
    ensurePick: async () => {
      pickCrafted = true
      st.inventory.wooden_pickaxe = 1
      return true
    }
  })

  await c.readMemory()
  const ok = await c.returnFromNether()
  assert.equal(ok, true, 'returnFromNether must craft pickaxe, tunnel/goto final 7 bl. and enter portal')
  assert.equal(pickCrafted, true, 'must call ensurePick() when 0 pickaxes remain near portal')
  assert.ok(calls.some(x => x.method === 'nether_tunnel'), 'must punch short tunnel to portal after crafting pickaxe')

  // Part B: enThreshold calls walkToward even when |dy| <= 3 (same Y level, 7 bl. away!)
  const enSrc = declSource(require.resolve('../src/nether/enter'), 'enThreshold')
  let walkTowardCalls = 0
  const bot: any = {
    health: 8,
    entity: { position: new Vec3(8.5, 74, 4.5), onGround: true },
    entities: {},
    inventory: { items: () => [{ name: 'netherrack', count: 64 }] },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' })
  }
  const doorSpot = { pos: new Vec3(1, 74, 6), cell: new Vec3(1, 74, 7), side: -1 }
  const ctx = cjsContext({
    Vec3,
    gameClock: { now: () => 100000 },
    REACH: 4.5,
    xyz: (p: any) => p,
    eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
    centre: (p: any) => p.offset(0.5, 0.5, 0.5),
    insidePortal: () => false,
    doorways: () => [doorSpot],
    clearStand: () => true,
    doorwayPlan: () => null,
    prepareDoorway: async () => ({ ok: false }),
    sameCell: (a: any, b: any) => Math.floor(a.x) === b.x && Math.floor(a.y) === b.y && Math.floor(a.z) === b.z,
    walkNear: async () => ({ ok: false }),
    walkToward: async () => {
      walkTowardCalls++
      bot.entity.position = new Vec3(1.5, 74, 6.5) // walked onto doorway on same Y!
      return { ok: true }
    },
    placeBlockAt: async () => ({ ok: false }),
    pickFiller: () => null,
    sleep: async () => {},
    stepTo: async () => {},
    isFluid: () => false,
    PROTECTED: /obsidian/,
    FRAME_BLOCK: 'obsidian',
    neighbours: () => [],
    require: () => ({})
  })
  const enThreshold = vm.runInNewContext(`${enSrc}; enThreshold`, ctx)
  const en: any = {
    bot, session: { bot }, ctl: { aborted: false }, from: 'the_nether',
    deadline: 200000, base: {}, door: { bottom: [new Vec3(1, 74, 7)], axis: 'x', origin: new Vec3(1, 74, 7), cells: [] },
    read: () => ({ name: 'air', boundingBox: 'empty' }), spot: null
  }
  const failRes = await enThreshold(en)
  assert.equal(failRes, undefined, 'enThreshold must succeed once walkToward reaches doorway on same Y level')
  assert.ok(walkTowardCalls >= 1, 'enThreshold must invoke walkToward even when |dy| <= 3')
  assert.ok(en.spot, 'en.spot must be set after reaching doorway')
})

test('W174-4: loopSelect skips suicidal refuge(stayIn:true) and runs escape_fire when shelter(box) fails under Blaze fire (w173-l25 s3@23.9m)', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  const fakeNow = 400000
  const st: any = {
    dimension: 'the_nether',
    health: 20,
    food: 19,
    pos: { x: 85, y: 77, z: 16 },
    fireResistance: false,
    tactics: { threatLevel: 1, state: { enemies: [{ kind: 'blaze', threatening: true }] } }
  }
  const ctx = cjsContext({
    only: null,
    state: st,
    sit: { inLava: false, onFire: true, foes: 2, inWater: false, fight: { order: [{ name: 'blaze' }] } },
    died: false,
    gameClock: { now: () => fakeNow },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 64 : 0),
    fireResNow: () => 0,
    sense: async () => {},
    leaveBlazeFire: async () => false,
    act: async (method: string) => {
      calls.push(method)
      if (method === 'shelter') {
        st.health = 15 // took 5 fireball damage while box failed to seal!
        return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } }
      }
      return { status: 'done', detail: {} }
    }
  })
  const loopSelect = vm.runInNewContext(`${src}; loopSelect`, ctx)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })

  assert.ok(calls.includes('shelter'), 'tries shelter(box) once')
  assert.equal(calls.includes('refuge'), false, 'must NOT call suicidal refuge(stayIn:true) on unsealable spawner platform after taking Blaze damage!')
  assert.ok(calls.includes('escape_fire'), 'must immediately retreat via escape_fire instead of dying in refuge')
})

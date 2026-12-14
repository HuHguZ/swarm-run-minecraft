'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'

test('W176-1: sgVitals/sgWindow lock in >=72..81 ingots and seal before angry piglins instead of risking 11th exposed block; coverHere prioritizes hostile piglin (w175-l2-bastion s1@12.5m)', async () => {
  // Part A: sgVitals with 10 gold blocks (=90 ingots) + angry piglins nearby -> seals & returns 'stop' (even when fastSafe=false!)
  const vitalsSrc = declSource(require.resolve('../src/bastion/sealed-gold/steps'), 'sgVitals')
  let hunkerCalls = 0
  let sealCalls = 0
  const bot: any = {
    health: 18,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(-97, 41, 42), onGround: true },
    entities: {},
    inventory: { emptySlotCount: () => 8, items: () => [{ name: 'gold_block', count: 10 }] }
  }
  const vCtx = cjsContext({
    gameClock: { now: () => 200000, sleep: async () => {} },
    inLava: () => false,
    answerAttack: async () => false,
    bruteDefense: async () => false,
    mobs: (_b: any, name: string) => name === 'piglin' ? [{ id: 1, name: 'piglin', position: new Vec3(-94, 41, 42) }] : [],
    seesMob: () => false,
    inOwnTunnel: () => true,
    foesNear: () => [],
    FOES_RE: /piglin_brute/,
    hunker: async () => { hunkerCalls++; return true },
    eatIfHungry: async () => {},
    freeBastionBag: async () => 0,
    sealBody: async () => { sealCalls++ },
    armGold: async () => false,
    countOf: (_b: any, name: string) => name === 'gold_block' ? 10 : 0,
    GOLD_ARMOR_RE: /golden_/,
    HF: { on: () => true },
    log () {}
  })
  const sgVitals = vm.runInNewContext(`${vitalsSrc}; sgVitals`, vCtx)
  const resV = await sgVitals({
    bot, session: { bot }, ctl: { aborted: false },
    st: { fastSafe: false, lastBreak: 195000, blocks: 10, gold: new Map(), chests: [] },
    S: { honest: true, exposed: true, own: new Set(), fails: [], dug: 40, deadline: 500000 },
    dimension: 'the_nether',
    SL: { exposure: () => [new Vec3(-96, 41, 42)] }
  })
  assert.equal(resV, 'stop', 'must lock in >=81 ingots and stop cleanly for barter when angry piglins are near')
  assert.ok(hunkerCalls >= 1 && sealCalls >= 1, 'must hunker + sealBody open breach before leaving for barter')

  // Part B: nearestCloseMelee recognizes hostile angry piglin within 8 bl. so coverHere seals piglin face FIRST
  const meleeSrc = declSource(require.resolve('../src/nether-cover'), 'nearestCloseMelee')
  const piglinEnt = { id: 7, name: 'piglin', aggressive: true, position: new Vec3(-94, 41, 42), isValid: true }
  const mCtx = cjsContext({
    piglinHostileNow: (_b: any, e: any) => !!e.aggressive
  })
  const nearestCloseMelee = vm.runInNewContext(`${meleeSrc}; nearestCloseMelee`, mCtx)
  const found = nearestCloseMelee({ entity: { position: new Vec3(-97, 41, 42) }, entities: { 7: piglinEnt } }, 8)
  assert.equal(found?.id, 7, 'nearestCloseMelee must prioritize hostile piglin within 8 bl. for immediate barrier seal')
})

test('W176-2: loopSelect runs escape_fire immediately instead of shelter(box) when burning at critical hp<=8 without FR (w175-l25 s1@5m)', async () => {
  const selSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  const ctx = cjsContext({
    only: null,
    state: { dimension: 'the_nether', health: 6, food: 17, pos: { x: -47, y: 61, z: -51 }, fireResistance: false, tactics: { threatLevel: 1, state: {} } },
    sit: { inLava: false, onFire: true, foes: 1, inWater: false },
    died: false,
    gameClock: { now: () => 300000 },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 64 : 0),
    fireResNow: () => 0,
    sense: async () => {},
    leaveBlazeFire: async () => false,
    act: async (method: string) => { calls.push(method); return { status: 'done', detail: {} } }
  })
  const loopSelect = vm.runInNewContext(`${selSrc}; loopSelect`, ctx)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(calls.includes('shelter'), false, 'must NOT waste 1-2s on shelter(box) while burning at critical hp=6')
  assert.equal(calls.includes('refuge'), false, 'must NOT call refuge at critical hp=6 in fire')
  assert.equal(calls[0], 'escape_fire', 'must immediately run escape_fire at hp<=8 without FR')
})

test('W176-3: returnFromNether executes shielded flee toward portal after repeated TACTICAL tunnel interrupts on fortress bridge (w175-l25 s3@21.6m)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 6, y: 64, z: 9, dimension: 'the_nether' },
    'крепость (ад)': { x: 85, y: 76, z: 15, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 82, y: 78, z: -2 },
    health: 5,
    food: 17,
    inventory: { stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, netherrack: 52 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' },
    tactics: { threatLevel: 1, state: {} }
  }
  const c = campaign(st, { foes: 1, pickLeft: 260, inLava: false, onFire: false, food: 0 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'nether_tunnel') {
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' }, state: st, events: [] } }
    }
    if (method === 'flee') {
      st.pos = { x: 66, y: 78, z: 0 } // escaped 16 bl. toward portal under shield!
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_BLZ_RETRACE: '0' } })
  await c.readMemory()

  // Turn 1: nether_tunnel gets TACTICAL at (82,78,-2)
  await c.returnFromNether()
  // Turn 2: immediately runs shielded flee toward portal instead of spinning 8x nether_tunnel:TACTICAL!
  await c.returnFromNether()
  assert.ok(calls.some(x => x.method === 'flee'), `expected shielded flee toward portal after TACTICAL interrupt at hp=5; got ${JSON.stringify(calls.map(x => x.method))}`)
})

test('W176-4: stageBastion closeInTries detours laterally at y>=40 when blocked by piglin opening at 36 bl. before bastion() (w175-l3 s2)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 0, y: 40, z: 0, dimension: 'the_nether' },
    'бастион (ад)': { x: 19, y: 39, z: 3, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 7, y: 40, z: 37 }, // 36 bl. from bastion (19,39,3), no gold armor (breach:false)
    health: 20,
    food: 20,
    inventory: { iron_pickaxe: 1, stone_pickaxe: 2, cobblestone: 32, netherrack: 64, cooked_mutton: 6 },
    armor: { head: null, torso: null, legs: null, feet: null }
  }
  let tunCalls = 0
  const c = campaign(st, { foes: 0, pickLeft: 260, inLava: false, onFire: false, food: 6 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'nether_tunnel') {
      tunCalls++
      // Direct tunnel stops on piglin opening; lateral detour moves 20 bl. sideways, then approachWall closes into 16 bl.!
      if (params?.approachWall && Math.hypot(19 - st.pos.x, 3 - st.pos.z) > 28 && tunCalls <= 2) {
        return { rpcResult: { status: 'done', detail: { ok: false, why: 'piglin: stopped at a newly visible opening' }, state: st, events: [] } }
      }
      if (!params?.approachWall) {
        st.pos = { x: params.x, y: params.y, z: params.z }
        return { rpcResult: { status: 'done', detail: { ok: true, moved: 20 }, state: st, events: [] } }
      }
      st.pos = { x: 19, y: 40, z: 19 } // 16 bl. from bastion!
      return { rpcResult: { status: 'done', detail: { ok: true, moved: 20 }, state: st, events: [] } }
    }
    if (method === 'bastion') {
      return { rpcResult: { status: 'done', detail: { goldBlocksDug: 4, ingotsTraded: 0, bag: { gold_block: 4, gold_ingot: 0 }, stopped: 'ok' }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_NE_SEALED_APPROACH: '1', ND_BAST_GOLD_ON: '0' } })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {}, netherGold: async () => {} })

  await c.readMemory()
  await c.runStage('bastion')

  const tunnelCalls = calls.filter(x => x.method === 'nether_tunnel')
  assert.ok(tunnelCalls.some(x => !x.params?.approachWall && (x.params?.y ?? 40) >= 40),
    `must dig lateral detour at y>=40 on piglin opening; tunnels=${JSON.stringify(tunnelCalls.map(x => x.params))}`)
  assert.ok(Math.hypot(19 - st.pos.x, 3 - st.pos.z) <= 28, `must close within <=28 bl. of bastion before bastion(), ended at (${st.pos.x},${st.pos.z})`)
})

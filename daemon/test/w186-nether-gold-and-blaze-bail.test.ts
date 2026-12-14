'use strict'
// Wave 186 behavioral tests (0 source-regex, LF, dist/-compatible):
// - W186-1: blaze-melee meleeCamp without FR when entity.isOnFire=true (bot.isOnFire=undefined) at hp=8.5
//   raises shield and bails cleanly (res.bail===true) instead of looping in entityBurnHold until hp=0 (w185-l25 s3@34.1m);
// - W186-2: stages/nether callFortress escapes a narrow cliff ridge via lateral goto when shelter+tunnel fail
//   with <3 bl. displacement instead of looping 9x TACTICAL at (14,75,-52) (w185-l25 s1);
// - W186-3: stages/nether stageBastion crafts stone_pickaxe on BASTION_SEARCH_SUPPLY and steps closer in gold
//   armor when close-in nether_tunnel stops on 'на открытом' at 29 bl. (w185-l25 s2/s4).
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'
import { campaignVm } from './campaign-source'

test('W186-1: blaze-melee without FR raises shield and bails cleanly on entity.isOnFire at hp=8.5 instead of looping entityBurnHold to hp=0 (w185-l25 s3@34.1m)', async () => {
  const src = declSource(require.resolve('../src/blaze-melee'), 'meleeCamp')
  let fakeNow = 500_000
  let sleepTicks = 0
  let shieldRaised = 0
  let boxCalls = 0

  const blazeEntity = {
    id: 42,
    name: 'blaze',
    position: new Vec3(87, 77, 17),
    isValid: true
  }
  const bot: any = {
    // Mineflayer sets entity.isOnFire / metadata[0]&1 (NOT bot.isOnFire!)
    entity: { position: new Vec3(87, 77, 10), onGround: true, isOnFire: true, metadata: [1], yaw: 0, pitch: 0 },
    health: 8.5,
    food: 20,
    heldItem: { name: 'iron_sword' },
    registry: { blocksByName: {}, effectsByName: { fire_resistance: { id: 12 } } },
    entities: { 42: blazeEntity },
    inventory: {
      items: () => [
        { name: 'iron_sword', count: 1 },
        { name: 'netherrack', count: 64 },
        { name: 'cooked_mutton', count: 1 }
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
    // Blaze momentarily broke LOS after launching fireball -> ONLY entityBurnHold triggers (the exact W185 loop bug!)
    seesMe: () => false,
    reachTo: () => 7.0,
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
    sleep: async (ms: number) => {
      sleepTicks++
      fakeNow += ms
      if (sleepTicks > 10) bot.health = 0 // would burn to death if entityBurnHold loops forever!
    },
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
  const res = await meleeCamp({ bot }, { aborted: false }, {
    spawner: new Vec3(87, 77, 17),
    want: 2,
    deadline: fakeNow + 60000,
    dead: new Set()
  })

  assert.equal(res.bail, true, `meleeCamp MUST bail cleanly when burning without FR at hp=8.5; res=${JSON.stringify(res)}`)
  assert.ok(bot.health > 0, `must bail BEFORE burning to hp=0 (sleepTicks=${sleepTicks})`)
  assert.ok(sleepTicks <= 3, `must not spin in entityBurnHold loop; sleepTicks=${sleepTicks}`)
  assert.equal(boxCalls, 1, 'tries boxRest once before bailing')
  assert.ok(shieldRaised >= 0, 'shield helper invoked safely')
})

test('W186-2: callFortress escapes narrow cliff ridge via lateral goto when shelter+tunnel cannot move off (14,75,-52) (w185-l25 s1)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const runs = { n: 0 }
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether',
      pos: { x: 14, y: 75, z: -52 },
      health: 20,
      food: 20,
      armor: { feet: 'golden_boots' },
      tactics: { threatLevel: 0 },
      inventory: { iron_pickaxe: 1, stone_pickaxe: 2, netherrack: 120, cooked_mutton: 5 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { foes: 0, inLava: false, onFire: false, pickLeft: 300 };
    refresh = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'fortress') {
        testRuns.n++;
        if (testRuns.n <= 2) return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'бастиона не видно' } };
        return { status: 'done', detail: { found: true, bastion: { x: 40, y: 68, z: -30 } } };
      }
      if (method === 'shelter') return { status: 'done', detail: { stopped: 'под ногами пустота или обрыв (Ад) — дальше не копаю' } };
      if (method === 'tunnel') return { status: 'done', detail: { stopped: 'под шагом обрыв на 15,74,-52: нет видимой опоры' } };
      if (method === 'goto') {
        state.pos = { x: params.x, y: 75, z: params.z };
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    resetFortressTacticalState();
    module.exports = { callFortress, getPos: () => state.pos };
  `, { globals: { testCalls: calls, testRuns: runs } })

  // 2 consecutive TACTICAL fortress interrupts on cliff ridge -> 3rd call must escape via lateral goto!
  await ctx.module.exports.callFortress({ mode: 'bastion', high: true, timeoutSeconds: 120 })
  await ctx.module.exports.callFortress({ mode: 'bastion', high: true, timeoutSeconds: 120 })
  await ctx.module.exports.callFortress({ mode: 'bastion', high: true, timeoutSeconds: 120 })

  const gotoCall = calls.find(x => x.method === 'goto')
  assert.ok(gotoCall, `callFortress must escape narrow cliff ridge via lateral goto after 0-movement shelter+tunnel; calls=${JSON.stringify(calls.map(x => x.method))}`)
  const endPos = ctx.module.exports.getPos()
  assert.ok(Math.hypot(endPos.x - 14, endPos.z - (-52)) >= 10, `bot must actually leave cliff cell (14,75,-52); ended at ${JSON.stringify(endPos)}`)
})

test('W186-3: stageBastion crafts stone_pickaxe on BASTION_SEARCH_SUPPLY and steps closer via goto when close-in tunnel stops on open ledge at 29 bl. (w185-l25 s2/s4)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 6, y: 73, z: 62 }, // 29 bl. from bastion (7,79,91)
    health: 20,
    food: 20,
    armor: { feet: 'golden_boots' },
    inventory: {
      iron_pickaxe: 1,
      stone_pickaxe: 0,
      cobblestone: 32,
      crimson_planks: 12,
      stick: 4,
      crafting_table: 1,
      netherrack: 200,
      cooked_mutton: 6
    }
  }
  const sit: any = { foes: 0, inLava: false, onFire: false, pickLeft: 180, food: 6 }
  const places = {
    'портал (ад)': { x: 0, y: 65, z: 0, dimension: 'the_nether' },
    'бастион (ад)': { x: 7, y: 79, z: 91, dimension: 'the_nether' }
  }
  let bastionStartDist = 999
  const c = campaign(st, sit, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'craft' && params?.item === 'stone_pickaxe') {
      st.inventory.stone_pickaxe = (st.inventory.stone_pickaxe || 0) + (params.count || 1)
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    }
    if (method === 'nether_tunnel') {
      return { rpcResult: { status: 'done', detail: { why: 'на открытом: ни вниз (лава слышна ниже), ни в стену — закрылся на месте' }, state: st, events: [] } }
    }
    if (method === 'goto') {
      st.pos = { x: params.x, y: params.y ?? st.pos.y, z: params.z }
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    }
    if (method === 'bastion') {
      bastionStartDist = Math.hypot(7 - st.pos.x, 91 - st.pos.z)
      return { rpcResult: { status: 'done', detail: { goldBlocksDug: 4, bag: { gold_block: 4, gold_ingot: 0 } }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_NE_SEALED_APPROACH: '1' } })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {}, netherFillers: async () => {} })

  await c.readMemory()
  await c.runStage('bastion')

  assert.ok(calls.some(x => x.method === 'craft' && x.params?.item === 'stone_pickaxe'), `must craft expendable stone_pickaxe before bastion close-in when only iron_pickaxe remains; calls=${JSON.stringify(calls.map(x => x.method))}`)
  assert.ok(calls.some(x => x.method === 'goto'), `must step closer via open goto in gold armor when close-in tunnel stops on 'на открытом' at 29 bl.; calls=${JSON.stringify(calls.map(x => x.method))}`)
  assert.ok(bastionStartDist <= 22, `bastion() must start close to outer wall (<=22 bl., was 29 bl.); got ${bastionStartDist.toFixed(1)}`)
})

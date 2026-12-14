'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'
import {
  replenishNetherTools,
  resetFailedMaterialExplores,
  type NetherSupplyPort,
  type NetherSupplyState
} from '../src/campaign/nether-supply'

const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

test('W169-1: replenishNetherTools skips doomed open explore after TACTICAL interrupt and crafts 4 wooden_pickaxe (w168-l3 s3@101m)', async () => {
  resetFailedMaterialExplores()
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    inventory: { crimson_planks: 39, stick: 3, crafting_table: 1, wooden_pickaxe: 1 },
    pickSwings: 49,
    pos: { x: 42, y: 40, z: -73 }
  }
  let now = 100000
  let interrupted = false
  let exploreCalls = 0
  let failExplore = true
  const crafted: string[] = []
  const port: NetherSupplyPort = {
    observe: async () => state,
    now: () => now,
    interrupted: () => interrupted,
    log () {},
    async act (method) {
      now += 1000
      if (method === 'explore') {
        exploreCalls++
        if (failExplore) interrupted = true
      }
      return { status: interrupted ? 'interrupted' : 'ok' }
    },
    async craft (item, count) {
      crafted.push(`${item}:${count}`)
      if (item === 'stick') {
        if ((state.inventory.crimson_planks || 0) < 2) return false
        state.inventory.crimson_planks -= 2
        state.inventory.stick = (state.inventory.stick || 0) + 4
        return true
      }
      if (item === 'wooden_pickaxe') {
        if ((state.inventory.crimson_planks || 0) < 3 || (state.inventory.stick || 0) < 2) return false
        state.inventory.crimson_planks -= 3
        state.inventory.stick -= 2
        state.inventory.wooden_pickaxe = (state.inventory.wooden_pickaxe || 0) + 1
        state.pickSwings += mcData.itemsByName.wooden_pickaxe.maxDurability
        return true
      }
      return false
    }
  }

  // Call 1: open explore(blackstone) gets TACTICAL-interrupted -> returns interrupted=true, records sector
  const r1 = await replenishNetherTools(port)
  assert.equal(r1.ready, false)
  assert.equal(r1.interrupted, true)
  assert.equal(exploreCalls, 1)

  // Call 2 (10s later at same spot, TACTICAL cleared): skips doomed explore, crafts wooden picks to >=260 swings
  interrupted = false
  failExplore = false
  now += 10000
  exploreCalls = 0
  const r2 = await replenishNetherTools(port)
  assert.equal(r2.ready, true, 'must reach >=260 pickSwings via wooden_pickaxe fallback without re-running doomed explore')
  assert.equal(r2.interrupted, false)
  assert.equal(exploreCalls, 0, 'must NOT re-run open explore at the same TACTICAL-interrupted sector')
  assert.ok(state.pickSwings >= 260, `expected pickSwings>=260, got ${state.pickSwings}`)
  assert.equal(crafted.filter(x => x.startsWith('wooden_pickaxe')).length, 4)

  // Different sector (far away) still tries explore normally
  state.pos = { x: 140, y: 40, z: -73 }
  state.pickSwings = 49
  exploreCalls = 0
  const r3 = await replenishNetherTools(port)
  assert.equal(exploreCalls, 1, 'different sector must still try explore once')
  assert.equal(r3.ready, true)
  resetFailedMaterialExplores()
})

test('W169-2a: enThreshold closeApproach retries bridge placement with honest sneak-to-edge step and falls back to coveredTo with pickaxe', async () => {
  const src = declSource(require.resolve('../src/nether/enter'), 'enThreshold')
  const gameClock = require('../src/game-clock')

  // Part A: 0 pickaxes + cobblestone×52 across 1-block gap -> sneak-edge retry places bridge & reaches portal doorway!
  let pos = new Vec3(13.5, 39, -1.5)
  const placed = new Set<string>()
  const sneakHistory: boolean[] = []
  let sneaking = false
  let placeAttempts = 0
  const solid = { name: 'netherrack', boundingBox: 'block' }
  const air = { name: 'air', boundingBox: 'empty' }
  const readA = (p: any) => {
    const k = `${p.x},${p.y},${p.z}`
    if (placed.has(k)) return solid
    if (p.y <= 38) {
      // 1-cell air gap at (14,38,-2) between bot (13,39,-2) and portal doorway (15,39,-2)
      if (p.x === 14 && p.y === 38 && p.z === -2) return air
      return solid
    }
    return air
  }
  const botA: any = {
    health: 20,
    entity: { position: pos, onGround: true },
    entities: {},
    blockAt: readA,
    inventory: { items: () => [{ name: 'cobblestone', count: 52 }] },
    setControlState: (k: string, v: boolean) => {
      if (k === 'sneak') { sneaking = v; sneakHistory.push(v) }
    },
    look: async () => {}
  }
  const doorA = {
    origin: new Vec3(16, 39, -2),
    axis: 'z',
    bottom: [new Vec3(16, 39, -2)],
    cells: [new Vec3(16, 39, -2)],
    keys: new Set(['16,39,-2'])
  }
  const makeCtx = (bot: any, read: any, onCoveredTo: (goal: any, opts: any) => Promise<void>) => cjsContext({
    Vec3,
    gameClock,
    REACH: 4.5,
    SOFT_FILL: new Set(['cobblestone', 'netherrack', 'blackstone']),
    floorVec: (v: any) => v.floored(),
    pickFiller: (b: any) => (b.inventory?.items?.() || []).find((i: any) => /^(cobblestone|netherrack|blackstone)$/.test(i.name)) || null,
    isEmpty: (b: any) => !b || b.boundingBox === 'empty',
    isHazard: () => false,
    clearStand: (r: any, p: any) => {
      const f = r(p.offset(0, -1, 0))
      return !!f && f.boundingBox === 'block' && r(p).boundingBox === 'empty' && r(p.offset(0, 1, 0)).boundingBox === 'empty'
    },
    insidePortal: () => false,
    doorways: () => [
      { pos: new Vec3(15, 39, -2), cell: new Vec3(16, 39, -2), side: -1 },
      { pos: new Vec3(17, 39, -2), cell: new Vec3(16, 39, -2), side: 1 }
    ],
    doorwayPlan: () => true,
    prepareDoorway: async () => null,
    sameCell: (a: any, b: any) => Math.floor(a.x) === b.x && Math.floor(a.y) === b.y && Math.floor(a.z) === b.z,
    eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
    centre: (p: any) => p.offset(0.5, 0.5, 0.5),
    xyz: (p: any) => p,
    sleep: async () => {},
    walkNear: async () => ({ ok: false }),
    walkToward: async () => ({ ok: false }),
    stepTo: async (_b: any, _c: any, target: any) => {
      bot.entity.position = new Vec3(target.x, Math.floor(target.y), target.z)
      return true
    },
    placeBlockAt: async (_b: any, cell: any) => {
      placeAttempts++
      // 1st attempt from cell center cannot see side face -> fails; 2nd attempt while sneaking at edge -> succeeds!
      if (!sneaking) return { ok: false }
      placed.add(`${cell.x},${cell.y},${cell.z}`)
      return { ok: true }
    },
    require: (id: string) => {
      if (id.includes('perception')) return { canSeeBlock: () => true, canSeePoint: () => true }
      if (id.includes('combat')) return { HOSTILES: new Set() }
      if (id.includes('nether-cover')) return { coveredTo: async (_s: any, _c: any, goal: any, opts: any) => onCoveredTo(goal, opts) }
      return {}
    }
  })

  const ctxA = makeCtx(botA, readA, async () => {})
  const enThresholdA = vm.runInNewContext(`${src}; enThreshold`, ctxA)
  const enA: any = {
    bot: botA, session: { bot: botA }, ctl: { aborted: false }, mcData,
    read: readA, from: 'the_nether', door: doorA, deadline: gameClock.now() + 90000, base: {}
  }
  const resA = await enThresholdA(enA)
  assert.equal(resA, undefined, 'must succeed instead of returning stopped error')
  assert.ok(enA.spot && enA.spot.pos.equals(new Vec3(15, 39, -2)), 'bot must cross 1-block gap via sneak-edge bridge onto doorway')
  assert.ok(placeAttempts >= 2, `expected retry after initial placeBlockAt failure, got ${placeAttempts}`)
  assert.equal(sneakHistory.includes(true), true, 'must engage sneak for edge step')
  assert.equal(sneaking, false, 'must release sneak after placing bridge block')

  // Part B: 14 bl. away in Nether with stone_pickaxe and unwalkable solid wall -> falls back to NC.coveredTo(radius:2, matchY:true)
  const readB = (p: any) => {
    if ((p.x === 15 || p.x === 17) && p.z === -2 && (p.y === 39 || p.y === 40)) return air
    if ((p.x === 15 || p.x === 17) && p.z === -2 && p.y === 38) return solid
    // Solid obsidian wall blocks closeApproach, forcing coveredTo fallback
    return { name: 'obsidian', boundingBox: 'block' }
  }
  const botB: any = {
    health: 20,
    entity: { position: new Vec3(2, 39, -2), onGround: true },
    entities: {},
    blockAt: readB,
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] },
    setControlState () {},
    look: async () => {},
    dig: async () => { throw new Error('hard wall') }
  }
  let coveredCall: any = null
  const ctxB = makeCtx(botB, readB, async (goal, opts) => {
    coveredCall = { goal, opts }
    botB.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
  })
  const enThresholdB = vm.runInNewContext(`${src}; enThreshold`, ctxB)
  const enB: any = {
    bot: botB, session: { bot: botB }, ctl: { aborted: false }, mcData,
    read: readB, from: 'the_nether', door: doorA, deadline: gameClock.now() + 90000, base: {}
  }
  const resB = await enThresholdB(enB)
  assert.equal(resB, undefined, 'coveredTo fallback must bring bot to doorway without error')
  assert.ok(coveredCall, 'must invoke NC.coveredTo when closeApproach fails within 24 bl. in Nether with pickaxe')
  assert.equal(coveredCall.opts.radius, 2)
  assert.equal(coveredCall.opts.matchY, true)
  assert.ok(enB.spot, 'en.spot must be set after coveredTo reaches doorway')
})

test('W169-2b: returnFromNether runs nether_tunnel(radius:2, matchY:true) and retries portal(enter) when doorway stalls within 32 bl.', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = { 'портал (ад)': { x: 16, y: 39, z: -2, dimension: 'the_nether' } }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 30, y: 39, z: -2 },
    health: 20,
    food: 18,
    inventory: { stone_pickaxe: 1, cobblestone: 32 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  let portalCalls = 0
  const c = campaign(st, { foes: 0, pickLeft: 90, inLava: false, onFire: false }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'goto') {
      return { rpcResult: { status: 'failed', error: 'No path', state: st, events: [] } }
    }
    if (method === 'portal') {
      portalCalls++
      if (portalCalls === 1) {
        return {
          rpcResult: {
            status: 'ok',
            detail: { went: false, stopped: 'до порога портала не дошёл ни с одной стороны — позови ещё раз' },
            state: st,
            events: []
          }
        }
      }
      st.dimension = 'overworld'
      return { rpcResult: { status: 'ok', detail: { went: true }, state: st, events: [] } }
    }
    if (method === 'nether_tunnel') {
      st.pos = { x: 17, y: 39, z: -2 }
      return { rpcResult: { status: 'ok', detail: { ok: true }, state: st, events: [] } }
    }
    return {}
  })

  await c.readMemory()
  const ok = await c.returnFromNether()
  assert.equal(ok, true, 'must exit to overworld after nether_tunnel + portal retry')
  const nt = calls.find(x => x.method === 'nether_tunnel')
  assert.ok(nt, 'must invoke nether_tunnel when portal(enter) stalls at <=32 bl. with pickaxe')
  assert.equal(nt!.params.radius, 2)
  assert.equal(nt!.params.matchY, true)
  assert.equal(portalCalls, 2, 'must retry portal(enter) immediately after tunnel')
})

test('W169-3: sgRoute accelerates thin-wall breach promotion to 2 stops after 1st promo (up to 8) and promotes repeated foreign-air stops when safe', async () => {
  const src = declSource(require.resolve('../src/bastion/sealed-gold/route'), 'sgRoute')
  const pos = new Vec3(9, 65, 127)
  const bot: any = {
    health: 20,
    entity: { position: pos, onGround: true },
    entities: {},
    blockAt: () => ({ name: 'polished_blackstone_bricks', boundingBox: 'block' }),
    inventory: { items: () => [] }
  }
  const SL: any = {
    AIR: 0, PARTIAL: 1, SOLID: 2, HARD: 3, GUARD: 4, FLUID: 5, UNKNOWN: 6,
    key: (x: number, y: number, z: number) => `${x},${y},${z}`,
    keyV: (v: any) => `${v.x},${v.y},${v.z}`,
    bodyCells: () => [pos.floored(), pos.floored().offset(0, 1, 0)],
    adjacentGoal: (t: any) => (x: number, y: number, z: number) => Math.abs(x - t.x) + Math.abs(z - t.z) <= 1 && Math.abs(y - t.y) <= 1,
    manhattan: (t: any) => (x: number, y: number, z: number) => Math.abs(x - t.x) + Math.abs(y - t.y) + Math.abs(z - t.z),
    fillerCount: () => 32,
    reachCells: () => [],
    localAir: () => new Set(),
    exposure: () => [],
    plan: async () => ({
      ok: true, start: { x: 9, y: 65, z: 127 }, cost: 20, nodes: 12,
      path: [{ kind: 'flat', to: { x: 10, y: 65, z: 127 }, clear: [{ x: 10, y: 65, z: 127 }] }]
    }),
    execute: async () => ({ ok: false, done: 0, why: executeWhy })
  }
  let executeWhy = 'новый проём после вскрытия у 8,65,131; закладка да'
  const ctx = cjsContext({
    process: { env: { ND_BASTION_HYP_FOCUS: '1' } },
    planView: () => ({ cls: () => SL.SOLID, dig: () => 0.4, forget () {} }),
    lowY: () => 33,
    downPillar: async () => false,
    noteRouteStop () {},
    routeRetryAt: (ms: number) => 100000 + ms,
    log () {},
    sleep: async () => {},
    xyz: (p: any) => p,
    mobs: () => [],
    seesMob: () => false,
    goals: {},
    gameClock: { now: () => 100000, wall: { now: () => 100000 } },
    angerSet: () => [],
    Vec3,
    walkUnlessBrute: async () => ({ ok: true }),
    burrow: async () => ({ ok: false }),
    sealBody: async () => {},
    hunker: async () => false,
    require: (id: string) => {
      if (id.includes('nether-cover')) return { blind: () => true, closedBore: async () => ({ ok: false }) }
      if (id.includes('sealed')) return SL
      return {}
    }
  })
  const sgRoute = vm.runInNewContext(`${src}; sgRoute`, ctx)

  const S: any = {
    own: new Set(['9,65,127', '9,66,127']), exposed: false, honest: true,
    dug: 0, moves: 0, fills: 0, plans: 0, fails: [], planMs: 0, walks: 0, deadline: 600000
  }
  const st: any = {
    breach: true, goldless: false, chestsOnly: false,
    pred: new Map([['20,65,127', { pos: new Vec3(20, 65, 127), piece: 'x', rank: 1 }]]),
    gold: new Map(), skip: new Map(), sealedState: S
  }
  const tk: any = { tg: [{ k: '20,65,127', pos: new Vec3(20, 65, 127) }], minRank: 1 }
  const sg = { bot, session: { bot }, ctl: { aborted: false }, st, S, SL, noPlan: 0 }

  // 1st promo still needs 3 stops (W163-2 compatibility)
  for (let i = 0; i < 3; i++) await sgRoute(sg, tk)
  assert.equal(S.openBreachPromos, 1)
  assert.equal(S.allowMidBreach, true)

  // Consume 1st promo (call 4 also hits open stop -> openBreachStops=1), then ONLY 1 more stop (total 2) triggers 2nd promo!
  await sgRoute(sg, tk)
  assert.equal(S.openBreachPromos, 1)
  await sgRoute(sg, tk)
  assert.equal(S.openBreachPromos, 2, '2nd thin-wall promo must trigger after only 2 fresh-opening stops')
  assert.equal(S.allowMidBreach, true)

  // Promos continue beyond the old cap of 4 (up to 8)
  S.openBreachPromos = 5
  S.allowMidBreach = false
  S.forceBreach = false
  S.openBreachStops = 1
  await sgRoute(sg, tk)
  assert.equal(S.openBreachPromos, 6, 'thin-wall promo cap must allow up to 8 promotions instead of stopping at 4')
  assert.equal(S.allowMidBreach, true)

  // Repeated «вскрою чужой воздух» after bubbleBreachUsed also promotes to mid-breach on 3rd stop
  executeWhy = 'вскрою чужой воздух 8,65,131'
  S.bubbleBreachUsed = true
  S.allowMidBreach = false
  S.forceBreach = false
  S.foreignAirStops = 2
  S.openBreachPromos = 6
  await sgRoute(sg, tk)
  assert.equal(S.openBreachPromos, 7, '3rd foreign-air stop after bubbleBreachUsed must promote safe mid-breach')
  assert.equal(S.allowMidBreach, true)
})

test('W169-4: bastion sideSwitch escapes exposed chasm rim laterally via safe goto before retrying nether_tunnel (w168-l25 s2)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 0, y: 64, z: 0, dimension: 'the_nether' },
    'бастион (ад)': { x: 14, y: 70, z: 91, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 11, y: 62, z: 56 },
    health: 20,
    food: 18,
    inventory: { stone_pickaxe: 2, netherrack: 64, golden_boots: 1, bread: 6 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  let sideNtCalls = 0
  const c = campaign(st, { foes: 0, pickLeft: 180, inLava: false, onFire: false, food: 6 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'bastion') {
      return { stopped: 'бастион не узнан', goldBlocksDug: 0, ingotsTraded: 0 }
    }
    if (method === 'nether_tunnel') {
      if (params?.radius === 6) {
        sideNtCalls++
        if (st.pos.x === 11 && st.pos.z === 56) {
          return { rpcResult: { status: 'ok', detail: { ok: false, why: 'на открытом: ни вниз, ни в стену' }, state: st, events: [] } }
        }
        return { rpcResult: { status: 'ok', detail: { ok: true, moved: 14 }, state: st, events: [] } }
      }
      return { rpcResult: { status: 'ok', detail: { ok: false, why: 'на открытом: ни вниз, ни в стену' }, state: st, events: [] } }
    }
    if (method === 'dig_down') {
      // Lava chasm below -> cannot descend
      return { rpcResult: { status: 'failed', error: 'под ногами пустота/лава', state: st, events: [] } }
    }
    if (method === 'goto') {
      if (params?.descent === false && params?.maxFallHp === 0) {
        st.pos = { x: params.x, y: params.y, z: params.z }
        return { rpcResult: { status: 'ok', state: st, events: [] } }
      }
      return { rpcResult: { status: 'failed', error: 'No path', state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_BARTER_FLOW: '1', ND_BASTION_FIRST: '1', ND_NE_ROUTE: '1' } })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })

  await c.readMemory()
  // Trigger dry bastion attempts so sideSwitch fires (sideTriggerAt=2 when stalledAtSpot)
  for (let i = 0; i < 3; i++) {
    await c.runStage('bastion')
    if (calls.some(x => x.method === 'goto' && x.params?.descent === false && x.params?.maxFallHp === 0)) break
  }

  const rimGoto = calls.find(x => x.method === 'goto' && x.params?.descent === false && x.params?.maxFallHp === 0)
  assert.ok(rimGoto, `expected safe lateral goto (descent:false, maxFallHp:0) along chasm rim after failed dig_down; calls=${JSON.stringify(calls.map(x => [x.method, x.params]))}`)
  assert.ok(sideNtCalls >= 2, `expected sideSwitch nether_tunnel retry after lateral rim escape, got ${sideNtCalls}`)
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'
import { declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'
import { chooseBurrowSealBlock, shouldBurrowInNether } from '../campaign/nether-trip'
import { replenishNetherTools, type NetherSupplyState } from '../src/campaign/nether-supply'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { fact } from '../src/core/world-state'
import { worldFromObservation } from '../src/environments/mineflayer'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, 'daemon', rel), 'utf8')

// ============================================================================
// W30-1 (P0 — w29-l25-ne-run slot-4): 0-pickaxe burrow prefers hand-breakable
//        soul_soil/dirt over netherrack and refuses netherrack tomb on 'домой не вышло'.
// ============================================================================

test('W30-1: chooseBurrowSealBlock prefers soul_soil over netherrack at 0 picks and refuses netherrack tomb on failed return', () => {
  // Slot-4 exact bag: soul_soil + soul_sand + netherrack, 0 picks -> must choose hand-breakable soul_soil!
  assert.equal(chooseBurrowSealBlock({ netherrack: 121, soul_soil: 23, soul_sand: 25 }, 0), 'soul_soil')
  // With healthy pickaxe (>=15 swings), netherrack stays first choice
  assert.equal(chooseBurrowSealBlock({ netherrack: 121, soul_soil: 23 }, 120), 'netherrack')

  // On failed return home ('домой не вышло') with 0 picks and ONLY netherrack -> refuse self-entombment!
  const blocked = shouldBurrowInNether({
    why: 'домой не вышло',
    requireThreat: true,
    threat: true,
    inventory: { netherrack: 121, cobbled_deepslate: 53 },
    pickSwings: 0
  })
  assert.equal(blocked.allow, false, 'must NOT seal into netherrack box on failed return with 0 picks')
  assert.equal(blocked.reason, 'no-soft-seal-block')

  // With soul_soil in bag, failed return CAN still shelter safely (breaks out by hand in 0.75s)
  const okSoft = shouldBurrowInNether({
    why: 'домой не вышло',
    requireThreat: true,
    threat: true,
    inventory: { netherrack: 121, soul_soil: 23 },
    pickSwings: 0
  })
  assert.equal(okSoft.allow, true)
  assert.equal(okSoft.sealBlock, 'soul_soil')
})

// ============================================================================
// W30-2 (P0 — w29-l25-ne-run slot-1,2,4): emergency wooden_pickaxe without +4
//        plank reserve + no-pickaxe far-portal surcharge on ReturnHomeForSupply.
// ============================================================================

test('W30-2a: replenishNetherTools crafts emergency wooden_pickaxe with only 3 planks + 2 sticks + table (no +4 RESERVE gate)', async () => {
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    pickSwings: 0,
    inventory: { crafting_table: 1, stick: 2, oak_planks: 3, blackstone: 2 }
  }
  const actions: string[] = []
  const res = await replenishNetherTools({
    observe: async () => state,
    now: () => 1000,
    interrupted: () => false,
    log: () => {},
    craft: async (item) => {
      actions.push(`craft:${item}`)
      if (item === 'wooden_pickaxe' && (state.inventory.oak_planks || 0) >= 3 && (state.inventory.stick || 0) >= 2) {
        state.inventory.oak_planks -= 3
        state.inventory.stick -= 2
        state.inventory.wooden_pickaxe = (state.inventory.wooden_pickaxe || 0) + 1
        state.pickSwings += 59
        return true
      }
      if (item === 'stone_pickaxe' && (state.inventory.blackstone || 0) >= 3 && (state.inventory.stick || 0) >= 2) {
        state.inventory.blackstone -= 3
        state.inventory.stick -= 2
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1
        state.pickSwings += 131
        return true
      }
      return false
    },
    act: async (method, params) => {
      actions.push(`${method}:${String(params.block || '')}`)
      if (method === 'mine' && String(params.block || '').includes('blackstone') && state.pickSwings >= 12) {
        state.inventory.blackstone = (state.inventory.blackstone || 0) + 6
        state.inventory.stick = (state.inventory.stick || 0) + 4 // assume sticks crafted/carried for 2 stone picks
        return { status: 'done', detail: { dug: 6 } }
      }
      return { status: 'failed' }
    }
  })
  assert.equal(actions[0], 'craft:wooden_pickaxe', `must craft emergency wooden_pickaxe immediately with 3 planks; got ${actions.join(',')}`)
  assert.equal(res.ready, true, 'must mine blackstone with wooden_pickaxe and reach stone_pickaxe readiness')
})

test('W30-2b: healthy fed bot with 0 pickaxes 95 bl. from portal tries AcquireNetherTools before ReturnHomeForSupply', () => {
  const prev = process.env.ND_GRAPH_TOOLS_PRICE
  process.env.ND_GRAPH_TOOLS_PRICE = '1'
  try {
    const s = worldFromObservation({
      state: {
        dimension: 'the_nether',
        health: 20,
        food: 20,
        pos: { x: -113, y: 56, z: 2 },
        inventory: { cooked_mutton: 8, stone_sword: 1, crimson_planks: 2, netherrack: 64 }
      },
      known: { netherPortal: { x: -35, y: 65, z: -55 }, bastion: { x: -94, y: 71, z: 4 } },
      facts: {
        portal: fact(true, 'observed', 0),
        nether_portal: fact(true, 'observed', 0),
        bastion: fact(true, 'observed', 0),
        nether_tools_ready: fact(false, 'observed', 0),
        nether_pick_swings: fact(0, 'observed', 0),
        nether_wood_seen: fact(false, 'observed', 0)
      }
    }, 0)
    const reg = speedrunRegistry({ eyes: 12 })
    const p = plan(reg, s, dragonGoal)
    assert.equal(
      p.steps[0]?.id,
      'AcquireNetherTools',
      `healthy fed bot 95 bl. from portal at 0 picks must try AcquireNetherTools first; got ${p.steps.slice(0, 3).map(x => x.id).join(' -> ')}`
    )

    // Starving/low-HP still retreats home immediately
    const sLow = worldFromObservation({
      state: {
        dimension: 'the_nether',
        health: 9,
        food: 6,
        pos: { x: -113, y: 56, z: 2 },
        inventory: { stone_sword: 1, netherrack: 64 }
      },
      known: { netherPortal: { x: -35, y: 65, z: -55 }, bastion: { x: -94, y: 71, z: 4 } },
      facts: {
        portal: fact(true, 'observed', 0),
        nether_portal: fact(true, 'observed', 0),
        bastion: fact(true, 'observed', 0),
        nether_tools_ready: fact(false, 'observed', 0),
        nether_pick_swings: fact(0, 'observed', 0)
      }
    }, 0)
    const pLow = plan(reg, sLow, dragonGoal)
    assert.equal(pLow.steps[0]?.id, 'ReturnHomeForSupply', 'low-HP starving bot must still pick ReturnHomeForSupply immediately')
  } finally {
    if (prev === undefined) delete process.env.ND_GRAPH_TOOLS_PRICE
    else process.env.ND_GRAPH_TOOLS_PRICE = prev
  }
})

// ============================================================================
// W30-3 (P0 — w29-l25-ne-run slot-1,4): travel.ts lateral closed nether_tunnel
//        detour on cave opening + cross-call goto detour rotation on TACTICAL.
// ============================================================================

test('W30-3a: goToward digs lateral closed nether_tunnel detour on cave opening instead of walking into bastion', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'netherVia', 'goToward')
  const calls: Array<{ method: string; params: any }> = []
  let tunnelCall = 0
  const ctx: any = {
    process: { env: { ND_NE_ROUTE: '0', ND_BURROW: '0' } },
    died: false,
    tacticalRevision: 0,
    bastionWalkRefusals: 0,
    netherDetourState: null,
    state: { pos: { x: -112, y: 57, z: 5 }, health: 20, food: 20, dimension: 'the_nether' },
    sit: { surface: false, foes: 0 },
    known: { bastions: [{ x: -94, y: 71, z: 4 }], netherPortal: { x: -35, y: 65, z: -55 } },
    dim: () => 'the_nether',
    have: (re: any) => (typeof re === 'string' ? 0 : re.test('wooden_pickaxe') ? 1 : 0),
    goldOn: () => true,
    nearBastion: () => true,
    nextBastion: () => ({ x: -94, y: 71, z: 4 }),
    pearlsNow: () => 0,
    eyesWant: () => 12,
    log: () => {},
    refresh: async () => {},
    sense: async () => {},
    ensurePick: async () => true,
    nightGuard: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'nether_tunnel') {
        tunnelCall++
        if (tunnelCall === 1) {
          return { status: 'done', detail: { ok: false, segs: 0, dug: 0, why: 'устье в пещеру (проёмов 3)' } }
        }
        if (tunnelCall === 2) {
          // Lateral 24-block detour moves body >= 6 bl. away from opening
          ctx.state.pos = { x: params.x, y: params.y, z: params.z }
          return { status: 'done', detail: { ok: true, segs: 1, dug: 24 } }
        }
        // Retry main tunnel reaches portal
        ctx.state.pos = { x: -35, y: 65, z: -55 }
        return { status: 'done', detail: { ok: true, segs: 1, dug: 80 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.goToward = goToward', { loader: 'ts' }).code, c)

  const ok = await c.goToward({ x: -35, y: 65, z: -55 }, 4)
  assert.equal(ok, true, 'must reach portal via lateral closed tunnel detour + retry')
  assert.equal(calls.filter(x => x.method === 'nether_tunnel').length, 3, 'main -> lateral detour -> main retry')
  assert.equal(calls.filter(x => x.method === 'goto').length, 0, 'must NOT walk on foot into bastion brutes')
})

test('W30-3b: goToward persists detour angle across TACTICAL-interrupted calls from the same Nether cell', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'netherVia', 'goToward')
  const gotoTargets: Array<{ x: number; z: number }> = []
  const ctx: any = {
    process: { env: { ND_NE_ROUTE: '0' } },
    died: false,
    tacticalRevision: 0,
    bastionWalkRefusals: 0,
    netherDetourState: null,
    state: { pos: { x: 88, y: 76, z: 23 }, health: 20, food: 18, dimension: 'the_nether' },
    sit: { surface: false, foes: 0 },
    known: { bastions: [], netherPortal: { x: 5, y: 70, z: 13 } },
    dim: () => 'the_nether',
    have: () => 0, // 0 pickaxes -> uses goto legs
    goldOn: () => true,
    nearBastion: () => false,
    nextBastion: () => null,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    log: () => {},
    refresh: async () => {},
    sense: async () => {},
    ensurePick: async () => false,
    nightGuard: async () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'goto') {
        gotoTargets.push({ x: params.x, z: params.z })
        return { status: 'interrupted', code: 'TACTICAL', by: { type: 'tactical' } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.goToward = goToward', { loader: 'ts' }).code, c)

  await c.goToward({ x: 5, y: 70, z: 13 }, 4)
  await c.goToward({ x: 5, y: 70, z: 13 }, 4)
  assert.equal(gotoTargets.length, 2)
  assert.notDeepEqual(
    gotoTargets[0],
    gotoTargets[1],
    `second goToward after TACTICAL interrupt must rotate detour angle instead of slamming into ${JSON.stringify(gotoTargets[0])} again`
  )
})

// ============================================================================
// W30-4 (P1 — w29-l3-fullrun slot-2 Zombie CORNERED & slot-3 Piglin pack):
//        loopNight digs 2-deep pit after box fails; afterRefuge digs 2-deep pit
//        on CORNERED instead of fleeing into 5 zombies; answerThreat uses
//        stayIn:true when surrounded at hp<=8; netherArrival detects Piglins <=24 bl.
// ============================================================================

test('W30-4a: loopNight tries shelter enter depth:2 when box fails with pickaxe; afterRefuge digs pit on CORNERED; answerThreat uses stayIn:true vs 6 Piglins', async () => {
  // 1) loopNight tries box -> enter depth:2 before answerThreat
  const nightCalls: string[] = []
  const nightCtx: any = {
    process: { env: {} },
    died: false,
    nightHeld: true,
    lavaSourceKnown: false,
    skyLavaSeen: null,
    knownWater: null,
    known: { portal: null, lava: null },
    state: { pos: { x: 209, y: 64, z: -40 }, health: 17, food: 9, dimension: 'overworld', playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: true, dusk: false, inWater: false, buried: false, foes: 2, work: { walls: 3, roof: false, sealed: false } },
    FOOD: /^cooked_/,
    RAW: /^porkchop$/,
    PICK_STONE: /stone_pickaxe/,
    dim: () => 'overworld',
    have: (re: any) => (typeof re === 'string' ? 0 : re.test('diamond_pickaxe') ? 1 : 0),
    portalFar: () => Infinity,
    portalBuckets: () => 1,
    todNow: () => 18000,
    lighter: () => true,
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    setNightHeld: () => {},
    setStage: () => {},
    setLavaSourceKnown: () => {},
    setSkyLookAt: () => {},
    setSkyLavaSeen: () => {},
    setNightTrip: () => {},
    castNear: () => false,
    nightHold: () => true,
    nightDigWood: () => false,
    READY: { nether: () => false },
    stageProgress: () => ({}),
    stageRun: () => async () => {},
    near3: () => false,
    leaveWater: async () => {},
    waitDugOut: async () => {},
    toSurface: async () => false,
    structureValue: { NIGHT_SECONDS: 2 },
    lavaLookout: async () => {},
    enterNether: async () => {},
    nearEmptySkySurvey: () => false,
    nightWorkEnabled: true,
    nightWorkHere: () => false,
    nightWorkStep: async () => { nightCalls.push('nightWorkStep'); return { progress: true } },
    answerThreat: async () => { nightCalls.push('answerThreat') },
    act: async (method: string, params: any = {}) => {
      nightCalls.push(`${method}:${params.mode || ''}:${params.depth || ''}`)
      if (method === 'shelter' && params.mode === 'enter') {
        nightCtx.sit.work.sealed = true
        return { status: 'done', detail: { sealed: true } }
      }
      return { status: 'done', detail: { sealed: false } }
    },
    gameClock: { now: () => 1000 }
  }
  vm.runInNewContext(
    transformSync(declarationsOf(read('campaign/loop/night.ts'), 'loopNight') + ';this.run=loopNight', { loader: 'ts' }).code,
    cjsContext(nightCtx)
  )
  await nightCtx.run({ lastProgressAt: 0 })
  assert.deepEqual(nightCalls, ['shelter:box:', 'shelter:enter:2'], 'must dig 2-deep pit when box fails with pickaxe instead of fleeing into zombies')

  // 2) afterRefuge(CORNERED) digs shelter enter depth:2 instead of fleeing into 5 zombies;
  //    answerThreat at hp=6 with 6 Piglins in Nether passes stayIn:true!
  const source = campaignTs()
  const code = declarationsOf(source, 'markSealedBurrow', 'resetSealedBurrow', 'inSealedBurrow', 'afterRefuge', 'refugeRun', 'defenseOwnsBody', 'respondToThreat', 'answerThreat')
  const dangerCalls: Array<{ method: string; params: any }> = []
  const dCtx: any = {
    process: { env: {} },
    died: false,
    fighting: false,
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    state: { pos: { x: 208, y: 64, z: -40 }, health: 5, food: 9, offHand: [] },
    sit: {
      surface: true,
      inWater: false,
      inLava: false,
      foes: 5,
      armed: true,
      verdict: 'уходить',
      first: { name: 'zombie', dist: 2, ranged: false, swelling: false },
      fight: { first: { name: 'zombie', dist: 2, ranged: false }, order: [{ name: 'zombie', dist: 2 }] },
      work: { sealed: false }
    },
    FOOD: /^cooked_/,
    RAW: /^porkchop$/,
    ENV_DAMAGE: new Set(['fall', 'drown', 'lava']),
    have: (re: any) => (typeof re === 'string' ? 0 : re.test('diamond_pickaxe') || re.test('cooked_mutton') ? 1 : 0),
    dim: () => 'overworld',
    y: () => 64,
    log: () => {},
    sense: async () => {},
    setFighting: (v: boolean) => { dCtx.fighting = v },
    tunnelAway: async () => false,
    nearWalkers: async () => 5,
    boxAndDown: async () => false,
    fightOrLeave: async () => {},
    awayFromWater: async () => {},
    closedShelter: (r: any) => !!(r && r.detail && r.detail.sealed),
    gameClock: { now: () => 1000 },
    act: async (method: string, params: any = {}) => {
      dangerCalls.push({ method, params })
      if (method === 'shelter') return { status: 'done', detail: { sealed: true } }
      if (method === 'refuge') return { status: 'done', detail: { stayed: !!params.stayIn, how: 'box', hp: dCtx.state.health, box: { sealed: true } } }
      return { status: 'done', detail: {} }
    }
  }
  const dc = cjsContext(withSetters(dCtx))
  vm.createContext(dc)
  vm.runInContext(transformSync(code + '\nthis.afterRefuge = afterRefuge; this.answerThreat = answerThreat', { loader: 'ts' }).code, dc)

  await dc.afterRefuge(false, true)
  assert.ok(dangerCalls.some(x => x.method === 'shelter' && x.params.mode === 'enter' && x.params.depth === 2), 'CORNERED must dig 2-deep pit')
  assert.equal(dangerCalls.some(x => x.method === 'flee'), false, 'CORNERED with sealed pit must NOT flee into 5 zombies')

  // Nether slot-3@31m: hp=6, foes=6 (Piglins), has cooked_mutton -> must pass stayIn:true!
  dangerCalls.length = 0
  dCtx.lastSealedBurrowAt = -Infinity
  dCtx.dim = () => 'the_nether'
  dCtx.state.health = 6
  dCtx.sit.foes = 6
  dCtx.sit.first = { name: 'piglin', dist: 3, ranged: false, swelling: false }
  await dc.answerThreat('mob_attack', 'piglin')
  const ref = dangerCalls.find(x => x.method === 'refuge')
  const safeNetherEscape = dangerCalls.some(x => (x.method === 'shelter' && x.params?.mode === 'box') || x.method === 'flee')
  assert.ok(safeNetherEscape || (ref && ref.params.stayIn === true), `must seal shelter(box), flee, or refuge(stayIn:true) at hp=6 vs 6 Piglins; calls=${JSON.stringify(dangerCalls)}`)
  assert.equal(dangerCalls.some(x => x.method === 'fight'), false, 'must NEVER fight at hp=6 vs 6 Piglins')
})

test('W30-4b: netherArrival detects unarmored Piglin pack within 24 bl. and tunnels away BEFORE goldFirstStep', async () => {
  const source = campaignTs()
  // W138/10: netherArrival now calls the extracted helper arrivalThreat — pull it into the slice too.
  const code = declarationsOf(source, 'netherArrival', 'arrivalThreat')
  const calls: string[] = []
  const ctx: any = {
    process: { env: { ND_NE_GOLD_FIRST: '1', ND_NE_COVER: '1' } },
    died: false,
    state: { pos: { x: 43, y: 69, z: -27 }, health: 20, food: 20, dimension: 'the_nether', inventory: { dirt: 8 } },
    sit: { inLava: false, onFire: false, foes: 0 },
    dim: () => 'the_nether',
    goldOn: () => false,
    log: () => {},
    refresh: async () => {},
    shouldBurrowInNether: () => ({ allow: true, reason: 'ok', sealBlock: 'dirt' }),
    goldFirstStep: async () => { calls.push('goldFirstStep') },
    act: async (method: string, params: any = {}) => {
      calls.push(`${method}:${params.look ? 'look' : params.direction || ''}`)
      if (method === 'observe') {
        return { status: 'done', detail: { entities: [{ name: 'piglin', dist: 20, pos: { x: 38, y: 58, z: -20 } }] } }
      }
      return { status: 'done', detail: { ok: true } }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.netherArrival = netherArrival', { loader: 'ts' }).code, c)

  await c.netherArrival()
  const tunnelIdx = calls.findIndex(x => x.startsWith('nether_tunnel:'))
  const goldIdx = calls.indexOf('goldFirstStep')
  assert.ok(tunnelIdx >= 0, `must dig escape nether_tunnel away from unarmored Piglin pack at d=20; calls=${JSON.stringify(calls)}`)
  assert.ok(tunnelIdx < goldIdx, 'escape tunnel must run BEFORE goldFirstStep')
})

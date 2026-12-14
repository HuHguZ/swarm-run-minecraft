'use strict'
// Wave 192 offline behavioral simulator for dry-fire ne_burrow TACTICAL ownership,
// starving OW mountain-peak controlled descent, and low-HP ReturnHomeForSupply eat-first guard
// (purely behavioral, zero source-regex assertions):
// 1) Real TacticalSystem replay (w191-l25/slot-3 & w191-l3/slot-3): active ne_burrow under L3 dry Nether fire
//    (burning=true, hp=6, 2 blazes) or low-HP Piglin contact (hp=4) MUST NOT be aborted by TACTICAL;
//    controls: ne_burrow MUST still be preempted immediately on L4 lava or explosion;
// 2) Real commandedEscape() matrix for ne_burrow (tactics/minecraft/observe.ts);
// 3) Exact w191-l3/slot-2@88m replay (real strategy-bridge.ts via campaignVm): starving on mountain peak y=121
//    (hp=1, food=0, 0 foodUnits, day, foes=0) -> 0-progress FindFood/AcquireWood triggers controlled descent
//    goto(descent:true, sprint:false, sprintJump:false) with rotating directions; control at y=64 issues 0 goto;
// 4) Low-HP ReturnHomeForSupply (real strategy-bridge.ts via campaignVm): at hp=6, food=12 with carried food
//    (dry, not burning), eats BEFORE calling returnFromNether(); control at hp=20 skips eat.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { commandedEscape } from '../src/tactics/minecraft/observe'
import type { TacticalState } from '../src/tactics/state'
import * as locks from '../src/reflex-lock'
import * as clock from '../src/game-clock'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function makeNetherTacticalState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 6,
    food: 18,
    armor: 2,
    weapon: true,
    shield: true,
    enemies: [
      { id: 10, kind: 'blaze', distance: 9, player: false, threatening: true },
      { id: 11, kind: 'blaze', distance: 12, player: false, threatening: true }
    ],
    incomingProjectiles: 1,
    burning: true,
    hotFloor: false,
    wither: false,
    poison: false,
    hungry: false,
    lava: false,
    lavaAhead: false,
    fireResistance: false,
    explosion: false,
    blast: null,
    dangerousFall: false,
    emergencyController: false,
    waterEmergency: false,
    inWater: false,
    oxygenLevel: 20,
    waterCeilingBlocked: false,
    drowning: false,
    criticalAir: false,
    waterEscape: false,
    inWeb: false,
    inCloud: false,
    endermanExposed: false,
    piglinWitnesses: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 73,
    water: false,
    edible: true,
    canFight: false,
    contact: true,
    niche: false,
    netherHide: false,
    ghastEdge: false,
    buildCostHp: 0,
    shelter: undefined,
    digDownCostHp: 0,
    protectedEncounter: false,
    embedded: false,
    airborne: false,
    aerialCombat: false,
    flightEscape: false,
    pearlEscape: false,
    fireResistancePotion: false,
    lavaClimb: false,
    lavaEscapePending: false,
    webBoatEscape: false,
    boatLavaHop: false,
    ...overrides
  }
}

function makeCtl () {
  const ctl: any = {
    aborted: false,
    onAbort: [] as Array<() => void>,
    interruptedBy: null,
    abort () {
      if (ctl.aborted) return
      ctl.aborted = true
      for (const fn of ctl.onAbort) fn()
    }
  }
  return ctl
}

test('W192-1: real TacticalSystem protects active ne_burrow under L3 dry Nether fire and low-HP Piglin contact, while still preempting on L4 lava/explosion', () => {
  const timer = new clock.GameClock({ manual: true, epoch: 2000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 6,
    food: 18,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(91.5, 73, 21.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const tacticalActions: string[] = []
  let obs: TacticalState = makeNetherTacticalState()
  const session: any = {
    bot,
    current: null,
    reflex: null,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }
  const sys = new TacticalSystem(session, {
    observe: () => ({ ...obs, at: clock.now() }),
    record: () => {},
    execute: async (action) => { tacticalActions.push(action.id); return { ok: true } }
  })
  sys.attach(bot)

  try {
    // 1a) L3 dry fire + 2 blazes at hp=6 -> ne_burrow MUST NOT be aborted
    const burrowCtl = makeCtl()
    session.current = { name: 'ne_burrow', ctl: burrowCtl, params: { why: 'в Аду мало хп' } }
    sys.update(true)
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(burrowCtl.aborted, false, 'TacticalSystem must NEVER abort dry ne_burrow under L3 blaze fire')
    assert.equal(tacticalActions.length, 0)

    // 1b) L3 low-HP Piglin contact (hp=4, w191-l3/slot-3) -> ne_burrow MUST NOT be aborted
    obs = makeNetherTacticalState({
      health: 4,
      burning: false,
      incomingProjectiles: 0,
      enemies: [{ id: 12, kind: 'piglin', distance: 5, player: false, threatening: true }]
    })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(burrowCtl.aborted, false, 'TacticalSystem must NEVER abort dry ne_burrow under L3 low-HP Piglin contact')

    // 1c) Control A: L4 lava -> ne_burrow MUST yield immediately
    obs = makeNetherTacticalState({ lava: true, health: 10 })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(burrowCtl.aborted, true, 'ne_burrow MUST yield immediately on L4 lava')

    // 1d) Control B: L4 explosion -> ne_burrow MUST yield immediately
    const burrowCtl2 = makeCtl()
    session.current = { name: 'ne_burrow', ctl: burrowCtl2, params: {} }
    obs = makeNetherTacticalState({ explosion: true, blast: 'tnt', burning: false, health: 12 })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(burrowCtl2.aborted, true, 'ne_burrow MUST yield immediately on L4 explosion')
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W192-2: commandedEscape() protects dry ne_burrow and rejects lava, lavaAhead, explosion, embedded, criticalAir, waterEmergency', () => {
  const session = { current: { name: 'ne_burrow', ctl: { aborted: false }, params: {} }, bot: { entity: {} } }
  assert.equal(commandedEscape(session, makeNetherTacticalState()), true)
  assert.equal(commandedEscape(session, makeNetherTacticalState({ lava: true })), false)
  assert.equal(commandedEscape(session, makeNetherTacticalState({ lavaAhead: true })), false)
  assert.equal(commandedEscape(session, makeNetherTacticalState({ explosion: true })), false)
  assert.equal(commandedEscape(session, makeNetherTacticalState({ embedded: true })), false)
  assert.equal(commandedEscape(session, makeNetherTacticalState({ criticalAir: true })), false)
  assert.equal(commandedEscape(session, makeNetherTacticalState({ waterEmergency: true })), false)
})

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any,
  opts: { sitOverrides?: Record<string, any>, initScript?: string } = {}
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const sitBase = { foes: 0, surface: true, night: false, inLava: false, onFire: false, timeOfDay: 4000, pickLeft: 0, armed: true, work: { sealed: false }, verdict: 'ок', ...(opts.sitOverrides || {}) }
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation' ? sitBase : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = ${JSON.stringify(sitBase)};
    ${opts.initScript || ''}
    module.exports = {
      calls: testCalls,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W192-3: w191-l3/slot-2@88m starving on OW mountain peak y=121 triggers controlled descent goto(descent:true) after 0-progress FindFood; normal y=64 skips it', async () => {
  // 3a) Starving on peak y=121 (hp=1, food=0, 0 foodUnits, day, foes=0)
  const stPeak: any = ready({
    stone_sword: 1,
    bucket: 1,
    flint_and_steel: 1
  })
  for (const k of Object.keys(stPeak.inventory)) {
    if (/bread|mutton|beef|pork|chicken|apple|carrot|potato|melon|berry|berries|kelp|pickaxe|log|planks/.test(k)) delete stPeak.inventory[k]
  }
  stPeak.dimension = 'overworld'
  stPeak.pos = { x: 65, y: 121, z: 10 }
  stPeak.health = 1
  stPeak.food = 0

  const bridgePeak = loadBridge(stPeak, () => ({ ok: true }), {
    initScript: `
      const foodStage = STAGES.find(s => s.name === 'food');
      foodStage.run = async () => {};
    `
  })

  await bridgePeak.observe()
  await bridgePeak.runStrategy('FindFood', 'food', {})
  await bridgePeak.runStrategy('FindFood', 'food', {})
  const descentGotos = bridgePeak.calls.filter((c: any) => c.method === 'goto' && c.params?.descent === true)
  assert.equal(descentGotos.length, 2, 'must attempt controlled descent goto(descent:true) off peak y=121 when starving with 0 progress')
  assert.equal(descentGotos[0].params.sprint, false)
  assert.equal(descentGotos[0].params.sprintJump, false)
  assert.notEqual(
    `${descentGotos[0].params.x},${descentGotos[0].params.z}`,
    `${descentGotos[1].params.x},${descentGotos[1].params.z}`,
    'subsequent peak descent attempts must rotate direction'
  )

  // 3b) Control: normal lowland y=64 -> 0 descent goto calls
  const stLow: any = ready({ stone_sword: 1 })
  for (const k of Object.keys(stLow.inventory)) {
    if (/bread|mutton|beef|pork|chicken|apple|carrot|potato|melon|berry|berries|kelp/.test(k)) delete stLow.inventory[k]
  }
  stLow.dimension = 'overworld'
  stLow.pos = { x: 65, y: 64, z: 10 }
  stLow.health = 1
  stLow.food = 0

  const bridgeLow = loadBridge(stLow, () => ({ ok: true }), {
    initScript: `
      const foodStage = STAGES.find(s => s.name === 'food');
      foodStage.run = async () => {};
    `
  })
  await bridgeLow.observe()
  await bridgeLow.runStrategy('FindFood', 'food', {})
  assert.equal(
    bridgeLow.calls.filter((c: any) => c.method === 'goto' && c.params?.descent === true).length,
    0,
    'normal elevation y=64 must not trigger peak descent goto'
  )
})

test('W192-4: low-HP ReturnHomeForSupply eats carried food BEFORE calling returnFromNether(); healthy hp=20 skips eat', async () => {
  // 4a) hp=6, food=12, cooked_mutton=3, dry -> eats first, then calls returnFromNether
  const order: string[] = []
  const stHurt: any = ready({ cooked_mutton: 3, iron_pickaxe: 1 })
  stHurt.dimension = 'the_nether'
  stHurt.pos = { x: 29, y: 50, z: 9 }
  stHurt.health = 6
  stHurt.food = 12

  const bridgeHurt = loadBridge(stHurt, (method) => {
    if (method === 'eat') {
      order.push('eat')
      stHurt.food = 20
      return { ok: true }
    }
    return { ok: true }
  }, {
    sitOverrides: { surface: false, inLava: false, onFire: false },
    initScript: `
      returnFromNether = async () => {
        testState._order.push('returnFromNether');
        testState.dimension = 'overworld';
        state.dimension = 'overworld';
      };
    `
  })
  stHurt._order = order
  await bridgeHurt.observe()
  const r1 = await bridgeHurt.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r1.outcome, 'SUCCESS')
  assert.deepEqual(order, ['eat', 'returnFromNether'], 'low-HP ReturnHomeForSupply with food must eat BEFORE leaving cover')

  // 4b) Control: hp=20, food=16 -> goes straight to returnFromNether without extra eat
  const orderHealthy: string[] = []
  const stHealthy: any = ready({ cooked_mutton: 3, iron_pickaxe: 1 })
  stHealthy.dimension = 'the_nether'
  stHealthy.pos = { x: 29, y: 50, z: 9 }
  stHealthy.health = 20
  stHealthy.food = 16
  stHealthy._order = orderHealthy

  const bridgeHealthy = loadBridge(stHealthy, (method) => {
    if (method === 'eat') { orderHealthy.push('eat'); return { ok: true } }
    return { ok: true }
  }, {
    sitOverrides: { surface: false, inLava: false, onFire: false },
    initScript: `
      returnFromNether = async () => {
        testState._order.push('returnFromNether');
        testState.dimension = 'overworld';
        state.dimension = 'overworld';
      };
    `
  })
  await bridgeHealthy.observe()
  const r2 = await bridgeHealthy.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r2.outcome, 'SUCCESS')
  assert.deepEqual(orderHealthy, ['returnFromNether'], 'healthy hp=20 ReturnHomeForSupply must skip eat-first guard')
})

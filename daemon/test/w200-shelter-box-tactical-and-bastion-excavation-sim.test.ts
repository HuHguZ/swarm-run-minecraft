'use strict'
// Wave 200 offline behavioral E2E simulator for:
// 1) w199-l3/slot-4@80.7m (blaze_rod x3, hp=8 burning under blazes): commandedEscape() and real TacticalSystem
//    protect active shelter({ mode: 'box' }) from L3 dry-fire/ranged preemption so guards.ts can seal the box
//    and heal, while still yielding to lava, explosion, embedded, criticalAir, close melee (<=3.5 bl), and non-box shelter;
// 2) w199-l25/slot-4@6..17m (37->20 bl approach -17 bl + 25.6 bl interior excavation): strategy-bridge does NOT
//    prematurely defer an actively approached/excavated bastion after 2 runs -> Run 3 mines gold cleanly;
// 3) Hard anti-livelock cap: 4 consecutive 0-gain runs inside a genuinely empty bastion still defer for 10 min,
//    while 2 stationary empty runs still defer on Run 2;
// 4) Full StrategicDirector E2E from w199-l3/slot-4@80m (3 blaze rods, hp=8) through Heal -> GetBlazeRods (6/6) ->
//    pearls -> CraftEyes -> LeaveNether (netherPass) -> FindStronghold -> EnterEnd -> KillDragon.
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
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function makeBlazeBoxState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 8,
    food: 20,
    armor: 1,
    weapon: true,
    shield: true,
    enemies: [{ id: 11, kind: 'blaze', distance: 9, player: false, threatening: true }],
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
    blocks: 200,
    water: false,
    edible: true,
    canFight: true,
    contact: false,
    niche: false,
    netherHide: true,
    ghastEdge: false,
    buildCostHp: 0,
    shelter: 'BlockOff',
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

function loadBridge (state: any, handle: (method: string, params: any) => any, initScript = '') {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${initScript}
    module.exports = {
      calls: testCalls,
      known,
      activeBastion,
      nextBastion,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W200-1: real TacticalSystem protects shelter({ mode: "box" }) at hp=8 burning under blazes while yielding to lava, explosion, close melee, and non-box shelter', () => {
  const timer = new clock.GameClock({ manual: true, epoch: 5000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 8,
    food: 20,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(50.5, 55, -169.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  let obs: TacticalState = makeBlazeBoxState()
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
    execute: async () => ({ ok: true })
  })
  sys.attach(bot)

  try {
    // 1a) Exact w199-l3/slot-4@80.7m: shelter(box) at hp=8 burning under blazes -> MUST NOT be preempted!
    const boxCtl = makeCtl()
    session.current = { name: 'shelter', ctl: boxCtl, params: { mode: 'box' } }
    assert.equal(commandedEscape(session, obs), true, 'commandedEscape must protect shelter(box) against ranged blaze/dry fire')
    sys.update(true)
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(boxCtl.aborted, false, 'TacticalSystem must let shelter(box) finish sealing at hp=8 under blaze fire')

    // 1b) Control A: non-box shelter (mode:'enter') MUST still be preempted
    const enterCtl = makeCtl()
    session.current = { name: 'shelter', ctl: enterCtl, params: { mode: 'enter' } }
    assert.equal(commandedEscape(session, obs), false, 'shelter(enter) must NOT be treated as instant box escape')
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(enterCtl.aborted, true, 'shelter(enter) at hp=8 burning under blazes must be preempted')

    // 1c) Control B: shelter(box) under close melee <=3.5 bl at hp=8 while !cover -> MUST yield!
    const meleeCtl = makeCtl()
    session.current = { name: 'shelter', ctl: meleeCtl, params: { mode: 'box' } }
    obs = makeBlazeBoxState({
      enemies: [{ id: 12, kind: 'piglin_brute', distance: 2.5, player: false, threatening: true }],
      contact: true
    })
    assert.equal(commandedEscape(session, obs), false, 'unsealed shelter(box) must yield to close melee (<=3.5 bl) at hp<=10')
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(meleeCtl.aborted, true, 'TacticalSystem must preempt unsealed shelter(box) on close brute melee')

    // 1d) Control C: shelter(box) in lava or explosion -> MUST yield!
    assert.equal(commandedEscape(session, makeBlazeBoxState({ lava: true })), false)
    assert.equal(commandedEscape(session, makeBlazeBoxState({ explosion: true })), false)
    assert.equal(commandedEscape(session, makeBlazeBoxState({ embedded: true })), false)
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W200-2: w199-l25/slot-4@6..17m active approach (-17 bl) and interior excavation (25.6 bl) never prematurely defer bastion before gold is mined', async () => {
  const st: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, cooked_mutton: 8, netherrack: 200 })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: 36, y: 64, z: 1 } // 36.8 bl from bastion (64, 79, 25)

  const places: Record<string, any> = {
    'портал (ад)': { x: 6, y: 85, z: -8, dimension: 'the_nether' },
    'бастион (ад)': { x: 64, y: 79, z: 25, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:43:00Z', places: { ...places }, deaths: [] } }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 64, y: 79, z: 25, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    let runNo = 0;
    const bStage = STAGES.find(entry => entry.name === 'bastion');
    bStage.run = async () => {
      runNo++;
      if (runNo === 1) {
        // Exact s4 L20: 36.8 -> 20.0 bl (-16.8 bl closer!)
        testState.pos = { x: 44, y: 62, z: 24 };
        state.pos = { ...testState.pos };
      } else if (runNo === 2) {
        // Exact s4 L27: 25.6 bl interior excavation across bastion (44,62,24) -> (60,61,4)
        testState.pos = { x: 60, y: 61, z: 4 };
        state.pos = { ...testState.pos };
      } else {
        // Run 3 finds gold blocks!
        testState.inventory.gold_block = 4;
        state.inventory.gold_block = 4;
      }
    };
  `)

  await bridge.observe()
  const r1 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r1.outcome, 'SUCCESS', 'Run 1 (-17 bl approach) must succeed without defer')
  const r2 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r2.outcome, 'SUCCESS', 'Run 2 (25.6 bl interior excavation) must NOT prematurely defer bastion')
  assert.ok(bridge.activeBastion(), 'bastion must remain active after approach + interior excavation')
  const obsMid = await bridge.observe()
  assert.equal(obsMid.facts.bastion?.value, true, 'bastion fact must stay true while actively excavating')

  const r3 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r3.outcome, 'SUCCESS')
  assert.equal(st.inventory.gold_block, 4, 'Run 3 must stay in the bastion and mine the gold blocks')
})

test('W200-3: hard anti-livelock defers bastion after 4 dry interior runs even while moving, while 2 stationary empty runs still defer on Run 2', async () => {
  // 3a) 4 moving 0-gain runs inside bastion (<=48 bl) -> defers on Run 4!
  const stMove: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, netherrack: 200 })
  delete stMove.inventory.ender_eye
  delete stMove.inventory.ender_pearl
  stMove.armor = { feet: 'golden_boots' }
  stMove.dimension = 'the_nether'
  stMove.pos = { x: 44, y: 62, z: 24 }

  const places: Record<string, any> = {
    'портал (ад)': { x: 6, y: 85, z: -8, dimension: 'the_nether' },
    'бастион (ад)': { x: 64, y: 79, z: 25, dimension: 'the_nether' }
  }
  const bridgeMove = loadBridge(stMove, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:43:00Z', places: { ...places }, deaths: [] } }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 64, y: 79, z: 25, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    const pts = [
      { x: 60, y: 61, z: 4 },
      { x: 80, y: 61, z: 24 },
      { x: 60, y: 61, z: 42 },
      { x: 44, y: 61, z: 24 }
    ];
    let idx = 0;
    const bStage = STAGES.find(entry => entry.name === 'bastion');
    bStage.run = async () => {
      const p = pts[idx++ % pts.length];
      testState.pos = { ...p };
      state.pos = { ...p };
    };
  `)

  await bridgeMove.observe()
  assert.equal((await bridgeMove.runStrategy('BastionBarter', 'bastion', {})).outcome, 'SUCCESS')
  assert.equal((await bridgeMove.runStrategy('BastionBarter', 'bastion', {})).outcome, 'SUCCESS')
  assert.equal((await bridgeMove.runStrategy('BastionBarter', 'bastion', {})).outcome, 'SUCCESS')
  const r4 = await bridgeMove.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r4.outcome, 'FAILURE', '4th consecutive 0-gain interior run must hit anti-livelock cap and defer')
  assert.equal(bridgeMove.activeBastion(), null, 'deferred dry bastion must leave activeBastion()')

  // 3b) Control: 2 stationary empty runs still defer on Run 2
  const stStay: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, netherrack: 200 })
  delete stStay.inventory.ender_eye
  delete stStay.inventory.ender_pearl
  stStay.armor = { feet: 'golden_boots' }
  stStay.dimension = 'the_nether'
  stStay.pos = { x: 44, y: 62, z: 24 }

  const bridgeStay = loadBridge(stStay, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:43:00Z', places: { ...places }, deaths: [] } }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 64, y: 79, z: 25, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    const bStage = STAGES.find(entry => entry.name === 'bastion');
    bStage.run = async () => {};
  `)

  await bridgeStay.observe()
  assert.equal((await bridgeStay.runStrategy('BastionBarter', 'bastion', {})).outcome, 'SUCCESS')
  const rStay2 = await bridgeStay.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(rStay2.outcome, 'FAILURE', '2 stationary empty runs must still defer on Run 2')
})

test('W200-4: StrategicDirector E2E from w199-l3/slot-4@80m (3 blaze rods, hp=8) survives box heal -> finishes 6/6 rods -> pearls -> LeaveNether -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 50, y: 55, z: -169 }
  s.health = 8
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 48, y: 70, z: 0 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 6, y: 65, z: 0 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(260, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: 50, y: 55, z: -169 }, 'observed', 0)
  s.facts.spawner = fact(true, 'observed', 0)
  s.facts.spawner_position = fact({ x: 50, y: 55, z: -169 }, 'observed', 0)
  s.facts.spawner_distance = fact(6, 'observed', 0)
  s.facts.blaze_farm_hot = fact(true, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(180, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 4, stone_tool: 3, iron: 3, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 6, food_points: 24, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 1, pearls: 0, rods: 3, powder: 0, eyes: 0, gold: 0, blocks: 235, shield: 1
  }
  s.inventory = {
    blaze_rod: 3, stone_pickaxe: 3, iron_sword: 1, melon_slice: 6,
    flint_and_steel: 1, water_bucket: 1, shield: 1, netherrack: 235
  }

  const cur = cloneWorld(s)
  let now = 0
  let leftNetherOk = false
  const history: string[] = []
  const env: Environment = {
    observe: async () => cloneWorld(cur),
    now: () => now,
    sleep: async (ms: number) => { now += ms },
    cancel: async () => {},
    execute: async (cmd: SkillCommand): Promise<ExecutionResult> => {
      history.push(cmd.strategy)
      now += 10000
      if (cmd.strategy === 'Heal' || cmd.strategy === 'EatFood') {
        cur.health = 20
        cur.hunger = 20
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'GetBlazeRods') {
        cur.resources.rods = 7
        cur.inventory.blaze_rod = 7
        cur.facts.blaze_farm_hot = fact(false, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'FindBastions') {
        cur.facts.bastion = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'BastionBarter' || cmd.strategy === 'HuntEndermen') {
        cur.resources.pearls = 14
        cur.inventory.ender_pearl = 14
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'CraftEyes') {
        cur.resources.eyes = 14
        cur.inventory.ender_eye = 14
        cur.resources.pearls = 0
        cur.inventory.ender_pearl = 0
        cur.resources.rods = 0
        cur.inventory.blaze_rod = 0
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'LeaveNether') {
        cur.dimension = 'overworld'
        cur.position = { x: 48, y: 70, z: 0 }
        leftNetherOk = netherPass({ dimension: cur.dimension, health: cur.health, deaths: 0, inventory: cur.inventory, eyesNeed: 12 })
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'PrepareEnd') {
        cur.facts.end_ready = fact(true, 'observed', now)
        cur.resources.beds = 5
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'FindStronghold') {
        cur.facts.stronghold = fact(true, 'observed', now)
        cur.facts.end_portal = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'EnterEnd') {
        cur.dimension = 'the_end'
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'KillDragon') {
        cur.facts.dragon_dead = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }

  const director = new StrategicDirector(speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true }), env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 35; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  assert.equal(stopped, 'goal', `E2E must finish 6/6 rods and kill dragon; stopped=${stopped} history=${history.join('->')}`)
  assert.ok(history.includes('Heal'), `must heal from hp=8 before resuming blaze fight; history=${history.join('->')}`)
  assert.ok(history.includes('GetBlazeRods'), 'must finish 6/6 rods after box heal')
  assert.equal(leftNetherOk, true, 'must pass honest netherPass on LeaveNether')
})

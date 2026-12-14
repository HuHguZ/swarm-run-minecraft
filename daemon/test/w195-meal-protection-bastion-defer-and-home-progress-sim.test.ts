'use strict'
// Wave 195 offline behavioral E2E simulator for:
// 1) w194-l25/slot-1@37.9m (daemon/skills.jsonl seq 112): TacticalSystem MUST NOT launch BlockOff/DigDown/Hide/Fight
//    while session.eating === true (preventing cooked_mutton -> stone_pickaxe -> netherrack hand theft mid-bite);
//    controls: once session.eating === false, BlockOff fires; during lava/explosion/close-melee@hp<=6, tactics still preempts;
// 2) w194-l25/slot-2 (40m 4x empty BastionBarter loop on deferred B1): 2 consecutive 0-gain BastionBarter runs defer B1
//    (miningDeferredUntil + FAILURE), and intelligenceObservation() clears fact bastion=false when !activeBastion() and <8 gold
//    (never keeping stale bastion=true for a deferred site in blind RSG); control: carried >=8 gold keeps bastion=true;
// 3) w194-l3/slot-4 (80m 38x ReturnHomeForSupply circling sideways at 53..90 bl from portal): 2 consecutive failures
//    without closing distance to portal by >=8 bl activate 90s cooldown even if bot moved sideways >8 bl; moving >=12 bl
//    closer to portal or crafting a pickaxe lifts cooldown immediately;
// 4) Full StrategicDirector E2E from w194-l25/slot-2 (deferred B1, known fortress): pivots to GetBlazeRods -> pearls ->
//    CraftEyes -> LeaveNether (netherPass === true) -> KillDragon without looping BastionBarter.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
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

function makeMealTacticalState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 9,
    food: 17,
    armor: 1,
    weapon: true,
    shield: true,
    enemies: [{ id: 2, kind: 'ghast', distance: 20, threatening: true, hit: 6, player: false }],
    incomingProjectiles: 0,
    burning: false,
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
    blocks: 280,
    water: false,
    edible: true,
    canFight: false,
    contact: true,
    niche: false,
    netherHide: false,
    ghastEdge: true,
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

function makeFakeSession (opts: { eating?: boolean } = {}) {
  const bot: any = Object.assign(new EventEmitter(), {
    health: 9,
    maxHealth: 20,
    food: 17,
    oxygenLevel: 20,
    game: { dimension: 'minecraft:the_nether', gameMode: 'survival' },
    entity: {
      id: 1,
      position: new Vec3(-28, 66, -59),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      onGround: true,
      isInWater: false,
      isInLava: false,
      metadata: [0]
    },
    entities: {
      2: { id: 2, name: 'ghast', isValid: true, position: new Vec3(-28, 72, -39) },
      3: { id: 3, name: 'piglin', isValid: true, position: new Vec3(-26, 66, -59) }
    },
    heldItem: { name: 'cooked_mutton' },
    inventory: {
      items: () => [{ name: 'cooked_mutton', count: 1 }, { name: 'stone_pickaxe', count: 2 }, { name: 'netherrack', count: 280 }],
      slots: { 45: { name: 'shield', count: 1 } }
    },
    blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
    setControlState: () => {},
    clearControlStates: () => {},
    pathfinder: { isMoving: () => false, setGoal: () => {} },
    _client: new EventEmitter()
  })
  const session: any = {
    bot,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    eating: !!opts.eating,
    current: null,
    replanRevision: 0
  }
  locks.install(session)
  return { session, bot }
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
      bState,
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

test('W195-1: w194-l25/slot-1@37.9m TacticalSystem protects active session.eating from non-L4 BlockOff hand theft while yielding to L4 hazards', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 300000 })
  clock.activate(timer)
  try {
    const { session, bot } = makeFakeSession({ eating: true })
    const selected: string[] = []
    session.bus.on('tactical_selected', (ev: any) => selected.push(ev.action))

    let obsOverrides: Partial<TacticalState> = {}
    const sys = new TacticalSystem(session, {
      observe: () => makeMealTacticalState({ at: clock.now(), ...obsOverrides }),
      record: () => {},
      execute: async () => ({ ok: true })
    })
    sys.attach(bot)

    // 1) Active meal at hp=9, contact=true, ghastEdge+BlockOff (exact w194-l25/s1 seq 112) -> MUST NOT launch BlockOff!
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.equal(selected.length, 0, `active session.eating must NOT be interrupted by L2/L3 BlockOff; selected=${selected.join(',')}`)

    // 2) Control A: once meal finishes (session.eating=false), BlockOff fires immediately!
    session.eating = false
    timer.advanceTicks(4)
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(selected[0], 'BlockOff', `after meal ends, BlockOff must fire cleanly; selected=${selected.join(',')}`)

    // 3) Control B: L4 lava emergency mid-eat DOES preempt immediately!
    session.eating = true
    obsOverrides = { lava: true, burning: true, shelter: undefined, ghastEdge: false }
    timer.advanceTicks(4)
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(selected.length, 2, `L4 lava emergency must preempt even while session.eating=true; selected=${selected.join(',')}`)

    // 4) Control C: imminent lethal melee (<=3.5 bl at hp<=6) mid-eat DOES preempt immediately!
    obsOverrides = {
      health: 5,
      lava: false,
      burning: false,
      ghastEdge: false,
      shelter: 'BlockOff',
      enemies: [{ id: 3, kind: 'piglin', distance: 2.5, threatening: true, hit: 5, player: false }]
    }
    timer.advanceTicks(45)
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(selected.length, 3, `melee foe at d<=3.5 with hp<=6 must preempt even while session.eating=true; selected=${selected.join(',')}`)

    sys.detach()
  } finally {
    clock.activate(null)
  }
})

test('W195-2: w194-l25/slot-2 two consecutive 0-gain BastionBarter runs defer dead bastion and clear fact bastion=false in blind RSG', async () => {
  const st: any = ready({
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    iron_sword: 1,
    cooked_mutton: 6,
    netherrack: 120,
    flint_and_steel: 2
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: 2, y: 68, z: 47 }

  const places: Record<string, any> = {
    'портал (ад)': { x: 0, y: 70, z: 0, dimension: 'the_nether' },
    'бастион (ад)': { x: 10, y: 79, z: 91, dimension: 'the_nether' },
    'крепость (ад)': { x: -25, y: 59, z: -52, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T05:58:00Z', places: { ...places }, deaths: [] } }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 10, y: 79, z: 91, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    known.fortress = { x: -25, y: 59, z: -52, dimension: 'the_nether' };
    testState._bastionCalls = 0;
    const bStage = STAGES.find(entry => entry.name === 'bastion');
    bStage.run = async () => { testState._bastionCalls++; };
  `)

  const obs0 = await bridge.observe()
  assert.equal(obs0.facts.bastion.value, true, 'active untouched bastion starts as fact bastion=true')

  // Round 1: 0-gain bastion run
  const r1 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r1.outcome, 'SUCCESS')
  assert.equal(st._bastionCalls, 1)

  // Round 2: 2nd consecutive 0-gain bastion run -> defers B1 (10 min) and returns FAILURE!
  const r2 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r2.outcome, 'FAILURE', `2nd consecutive 0-gain bastion run must return FAILURE; got ${JSON.stringify(r2)}`)
  assert.equal(bridge.activeBastion(), null, 'deferred bastion must no longer be activeBastion()')

  // Crucial blind-RSG fix: intelligenceObservation() MUST clear fact bastion (status=unknown, value!=true) when bridge-deferred and <8 gold,
  // so BastionBarter stops looping while FindBastions (unknown(s,'bastion')) & GetBlazeRods remain eligible!
  const obsAfter = await bridge.observe()
  assert.notEqual(obsAfter.facts.bastion?.value, true, 'deferred bastion with <8 gold must NOT keep stale fact bastion=true in blind RSG')
  assert.equal(obsAfter.facts.bastion?.status, 'unknown', 'blind RSG deferred bastion must stay unknown so FindBastions remains eligible')
  assert.equal(obsAfter.facts.bastion_position?.status, 'unknown', 'deferred bastion must clear stale bastion_position')

  // Control: carrying >=8 gold ingots keeps fact bastion=true so carried-gold barter still runs!
  st.inventory.gold_ingot = 12
  const obsGold = await bridge.observe()
  assert.equal(obsGold.facts.bastion.value, true, 'carrying >=8 gold ingots must keep fact bastion=true for barter')
})

test('W195-3: w194-l3/slot-4 ReturnHomeForSupply circling sideways without closing portal distance triggers 90s cooldown and lifts on portal progress or pick craft', async () => {
  const st: any = ready({
    cobblestone: 122,
    stick: 1,
    oak_planks: 1,
    crafting_table: 1,
    netherrack: 300
  })
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  delete st.inventory.diamond_pickaxe
  st.dimension = 'the_nether'
  st.pos = { x: 43, y: 50, z: -85 } // dist ~70 bl from portal (19,79,-19)

  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') {
      return { state: { updatedAt: '2026-12-14T06:04:00Z', places: { 'портал (ад)': { x: 19, y: 79, z: -19, dimension: 'the_nether' } }, deaths: [] } }
    }
    return { ok: true }
  }, `
    known.netherPortal = { x: 19, y: 79, z: -19 };
    testState._homeCalls = 0;
    const hops = [
      { x: 82, y: 41, z: -58 }, // moved 48 bl sideways, dist to portal 70 -> 74 (NO progress!)
      { x: 88, y: 42, z: -55 }  // moved 7 bl sideways, dist to portal 74 -> 78 (NO progress!)
    ];
    returnFromNether = async () => {
      const idx = testState._homeCalls++;
      if (testState._allowExit) {
        testState.dimension = 'overworld'; state.dimension = 'overworld';
        return;
      }
      if (hops[idx]) {
        testState.pos = { ...hops[idx] };
        state.pos = { ...hops[idx] };
      }
    };
  `)

  await bridge.observe()
  // Rounds 1 & 2: sideways wandering (dist 70 -> 74 -> 78 bl from portal)
  const r1 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  const r2 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r1.outcome, 'FAILURE')
  assert.equal(r2.outcome, 'FAILURE')
  assert.equal(st._homeCalls, 2)

  // Round 3: hits 90s cooldown with 0 returnFromNether calls (kills 38x 80-min ReturnHome loop!)
  const r3 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r3.outcome, 'FAILURE')
  assert.equal(st._homeCalls, 2, 'must NOT call returnFromNether again during 90s no-portal-progress cooldown')

  // Control: getting >=12 bl closer to portal lifts cooldown immediately!
  st.pos = { x: 30, y: 65, z: -38 } // dist ~22 bl (52 bl closer than bestDist=74!)
  st._allowExit = true
  await bridge.observe()
  const r4 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r4.outcome, 'SUCCESS', 'closing distance to portal by >=12 bl must lift ReturnHomeForSupply cooldown')
  assert.equal(st._homeCalls, 3)
  assert.equal(st.dimension, 'overworld')
})

test('W195-4: StrategicDirector E2E from w194-l25/slot-2 (deferred B1, known fortress) pivots to GetBlazeRods -> pearls -> LeaveNether (netherPass) -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 2, y: 68, z: 47 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 0, y: 64, z: 0 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 0, y: 70, z: 0 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(360, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  // Exact post-W195 observation after B1 is deferred in blind RSG: bastion=false, fortress=true!
  s.facts.bastion = fact(false, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: -25, y: 59, z: -52 }, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 8, stone_tool: 2, iron: 1, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 6, food_points: 36, bucket: 1, water: 1, lighter: 2, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 160, shield: 1
  }
  s.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 6,
    golden_boots: 1, flint_and_steel: 2, water_bucket: 1, white_bed: 4, shield: 1, netherrack: 160
  }

  let cur = cloneWorld(s)
  let now = 0
  let leftNetherOk = false
  const executed: string[] = []
  const env: Environment = {
    observe: async () => cloneWorld(cur),
    now: () => now,
    sleep: async (ms: number) => { now += ms },
    cancel: async () => {},
    execute: async (cmd: SkillCommand): Promise<ExecutionResult> => {
      executed.push(cmd.strategy)
      now += 2000
      if (cmd.strategy === 'FindBastions') {
        cur.facts.bastions_exhausted = fact(true, 'observed', now)
        return { outcome: 'FAILURE', reason: 'no second bastion nearby', events: [] }
      }
      if (cmd.strategy === 'GetBlazeRods') {
        cur.resources.rods = 7
        cur.inventory.blaze_rod = 7
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'HuntEndermen') {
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
        cur.position = { x: 0, y: 64, z: 0 }
        leftNetherOk = netherPass({ dimension: cur.dimension, health: cur.health, deaths: 0, inventory: cur.inventory, eyesNeed: 12 })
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
  for (let i = 0; i < 30; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  assert.equal(stopped, 'goal', `expected dragon goal achieved; stopped=${stopped} executed=${executed.join('->')}`)
  assert.equal(executed.includes('BastionBarter'), false, `must NOT re-select BastionBarter on deferred B1; executed=${executed.join('->')}`)
  assert.equal(executed.includes('GetBlazeRods'), true, `must execute GetBlazeRods; executed=${executed.join('->')}`)
  assert.equal(leftNetherOk, true, 'must pass honest netherPass on LeaveNether')
})

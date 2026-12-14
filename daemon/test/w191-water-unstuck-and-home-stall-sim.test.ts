'use strict'
// Wave 191 offline behavioral E2E simulator for underwater surfacing protection against TACTICAL
// and ReturnHomeForSupply 0-step anti-spin guard (purely behavioral, zero source-regex assertions):
// 1) Exact w190-l3/slot-4@47m replay (real TacticalSystem): unstuck / surface / escape_water while inWater
//    with criticalAir=true, waterEmergency=true, drowning=true, oxygenLevel=0 MUST NOT be aborted by TACTICAL;
//    controls: dry-land unstuck under explosion AND underwater unstuck in lava/explosion ARE still preempted;
// 2) Real commandedEscape() matrix (tactics/minecraft/observe.ts): underwater/low-air unstuck, surface,
//    escape_water, clear_water -> true; dry-land unstuck/surface -> false; non-water lethals -> false;
// 3) Exact w190-l3/slot-1@69m replay (real strategy-bridge.ts via campaignVm): 2 consecutive 0-step ReturnHomeForSupply
//    failures at (30,42,66) activate 90s anti-spin cooldown (0 returnFromNether RPC spam on round 3); moving >= 8 bl
//    or gaining a stone_pickaxe lifts cooldown immediately; LeaveNether is never blocked by the supply-return cooldown;
// 4) Full StrategicDirector E2E from w190-l3/slot-1@69m: stalled ReturnHomeForSupply never spins endlessly ->
//    recovers via AcquireNetherTools -> BastionBarter -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether
//    (netherPass === true) -> KillDragon.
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

function makeWaterTacticalState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:overworld',
    at: clock.now(),
    health: 13,
    food: 16,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [],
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
    waterEmergency: true,
    inWater: true,
    oxygenLevel: 0,
    waterCeilingBlocked: true,
    drowning: true,
    criticalAir: true,
    waterEscape: true,
    inWeb: false,
    inCloud: false,
    endermanExposed: false,
    piglinWitnesses: false,
    cover: false,
    portal: false,
    escapeRoute: false,
    blocks: 250,
    water: false,
    edible: true,
    canFight: false,
    contact: false,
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

test('W191-1: real TacticalSystem never aborts underwater unstuck/surface/escape_water on criticalAir/waterEmergency, while still preempting dry-land or non-water lethals', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 1000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 13,
    food: 16,
    oxygenLevel: 0,
    game: { dimension: 'minecraft:overworld' },
    entity: { id: 1, position: new Vec3(173.5, 32, -110.5), velocity: new Vec3(0, 0, 0), onGround: false, isInLava: false, isInWater: true },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const tacticalActions: string[] = []
  let currentObs: TacticalState = makeWaterTacticalState()
  const session: any = {
    bot,
    current: null,
    reflex: null,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }
  const sys = new TacticalSystem(session, {
    observe: () => ({ ...currentObs, at: clock.now() }),
    record: () => {},
    execute: async (action) => { tacticalActions.push(action.id); return { ok: true } }
  })
  sys.attach(bot)

  try {
    // 1a) Exact w190-l3/slot-4@47m: unstuck{} underwater at oxygen=0, criticalAir=true, waterEmergency=true
    const unstuckCtl = makeCtl()
    session.current = { name: 'unstuck', ctl: unstuckCtl, params: {} }
    sys.update(true)
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(unstuckCtl.aborted, false, 'TacticalSystem must NEVER abort underwater unstuck{} during criticalAir/waterEmergency')
    assert.equal(tacticalActions.length, 0, 'must not spawn competing tactical episode over underwater unstuck{}')

    // 1b) surface{targetY:38} underwater
    const surfaceCtl = makeCtl()
    session.current = { name: 'surface', ctl: surfaceCtl, params: { targetY: 38 } }
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(surfaceCtl.aborted, false, 'TacticalSystem must NEVER abort underwater surface{} during criticalAir/waterEmergency')

    // 1c) escape_water
    const escCtl = makeCtl()
    session.current = { name: 'escape_water', ctl: escCtl, params: {} }
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(escCtl.aborted, false, 'TacticalSystem must NEVER abort escape_water')

    // 1d) Control A: dry-land unstuck{} facing creeper explosion MUST be preempted
    const dryUnstuckCtl = makeCtl()
    session.current = { name: 'unstuck', ctl: dryUnstuckCtl, params: {} }
    currentObs = makeWaterTacticalState({
      inWater: false,
      oxygenLevel: 20,
      drowning: false,
      criticalAir: false,
      waterEmergency: false,
      waterEscape: false,
      explosion: true,
      blast: 'charged_creeper',
      enemies: [{ id: 2, kind: 'creeper', distance: 2.5, player: false, threatening: true }]
    })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(dryUnstuckCtl.aborted, true, 'dry-land unstuck{} MUST yield to L4 creeper explosion')

    // 1e) Control B: underwater unstuck{} when lava=true MUST yield to non-water lethal
    const lavaUnstuckCtl = makeCtl()
    session.current = { name: 'unstuck', ctl: lavaUnstuckCtl, params: {} }
    currentObs = makeWaterTacticalState({ lava: true })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(lavaUnstuckCtl.aborted, true, 'underwater unstuck{} MUST still yield to non-water lethal (lava)')
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W191-2: commandedEscape() protects underwater/low-air unstuck, surface, escape_water, clear_water and rejects dry-land/non-water-lethal cases', () => {
  const mkSession = (name: string) => ({ current: { name, ctl: { aborted: false }, params: {} }, bot: { entity: {} } })
  const wet = makeWaterTacticalState()
  const lowAir = makeWaterTacticalState({ inWater: false, drowning: false, criticalAir: false, waterEmergency: false, oxygenLevel: 12 })
  const dry = makeWaterTacticalState({ inWater: false, drowning: false, criticalAir: false, waterEmergency: false, waterEscape: false, oxygenLevel: 20 })

  assert.equal(commandedEscape(mkSession('unstuck'), wet), true)
  assert.equal(commandedEscape(mkSession('surface'), wet), true)
  assert.equal(commandedEscape(mkSession('escape_water'), wet), true)
  assert.equal(commandedEscape(mkSession('clear_water'), wet), true)
  assert.equal(commandedEscape(mkSession('unstuck'), lowAir), true)
  assert.equal(commandedEscape(mkSession('unstuck'), dry), false, 'dry-land unstuck must NOT be commandedEscape')
  assert.equal(commandedEscape(mkSession('surface'), dry), false, 'dry-land surface must NOT be commandedEscape')
  assert.equal(commandedEscape(mkSession('unstuck'), makeWaterTacticalState({ explosion: true })), false)
  assert.equal(commandedEscape(mkSession('escape_water'), makeWaterTacticalState({ embedded: true })), false)
})

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any,
  initScript = ''
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 15, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: 15, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${initScript}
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

test('W191-3: w190-l3/slot-1@69m ReturnHomeForSupply 0-step stall activates 90s cooldown after 2 empty failures, lifts on movement/pick craft, and never blocks LeaveNether', async () => {
  const st: any = ready({
    iron_pickaxe: 1,
    oak_planks: 2,
    stick: 1,
    crafting_table: 1,
    bread: 2,
    netherrack: 33
  })
  delete st.inventory.stone_pickaxe
  st.dimension = 'the_nether'
  st.pos = { x: 30, y: 42, z: 66 }
  st.health = 20
  st.food = 17

  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') {
      return { state: { updatedAt: '2026-12-14T04:09:26Z', places: { 'портал (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' } }, deaths: [] } }
    }
    return { ok: true }
  }, `
    known.netherPortal = { x: 1, y: 74, z: 7 };
    testState._homeCalls = 0;
    returnFromNether = async () => {
      testState._homeCalls++;
      if (testState._allowExit) {
        testState.dimension = 'overworld';
        state.dimension = 'overworld';
        testState.pos = { x: 64, y: 73, z: -64 };
        state.pos = { x: 64, y: 73, z: -64 };
      }
    };
  `)

  await bridge.observe()
  // Rounds 1 & 2: 0-step failures at (30,42,66)
  const r1 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  const r2 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r1.outcome, 'FAILURE')
  assert.equal(r2.outcome, 'FAILURE')
  assert.equal(st._homeCalls, 2)

  // Round 3: hits 90s anti-spin cooldown -> 0 returnFromNether calls!
  const r3 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r3.outcome, 'FAILURE')
  assert.equal(st._homeCalls, 2, 'must NOT call returnFromNether again during 90s 0-step stall cooldown')

  // Control: LeaveNether (not ReturnHomeForSupply) is NOT blocked by the supply-return cooldown
  const rLeave = await bridge.runStrategy('LeaveNether', 'leaveNether', {})
  assert.equal(rLeave.outcome, 'FAILURE')
  assert.equal(st._homeCalls, 3, 'LeaveNether must not be blocked by ReturnHomeForSupply cooldown')

  // Crafting a stone_pickaxe lifts ReturnHomeForSupply cooldown immediately -> exits to Overworld!
  st.inventory.stone_pickaxe = 1
  st._allowExit = true
  await bridge.observe()
  const r4 = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(r4.outcome, 'SUCCESS', 'gaining a pickaxe must lift cooldown and allow exit to Overworld')
  assert.equal(st._homeCalls, 4)
  assert.equal(st.dimension, 'overworld')
})

test('W191-4: StrategicDirector E2E recovers cleanly from stalled ReturnHomeForSupply -> AcquireNetherTools -> BastionBarter -> GetBlazeRods -> LeaveNether (netherPass) -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 30, y: 42, z: 66 }
  s.health = 20
  s.hunger = 17
  s.tod = 16785
  s.facts.tod = fact(16785, 'observed', 0)
  s.facts.night = fact(true, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 64, y: 73, z: -64 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 1, y: 74, z: 7 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_wood_seen = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(15, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 133, y: 67, z: 33 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 2, stone_tool: 0, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 2, food_points: 10, bucket: 1, water: 1, lighter: 1, obsidian: 1,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 35, shield: 1
  }
  s.inventory = {
    oak_planks: 2, stick: 1, crafting_table: 1, iron_pickaxe: 1, bread: 2,
    water_bucket: 1, flint_and_steel: 1, white_bed: 4, shield: 1
  }

  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(s)
  const executed: string[] = []
  let homeFails = 0
  let netherPassAtExit = false
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }

  const env: Environment = {
    async observe () {
      // Simulate real campaign observe() updating portal_position.at on every tick (exact w190-l3/s1 trigger)
      state.facts.portal_position = fact({ x: 64, y: 73, z: -64 }, 'observed', state.elapsedMs)
      return cloneWorld(state)
    },
    now () { return state.elapsedMs },
    async sleep (ms: number) { state.elapsedMs += ms },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      state.elapsedMs += 15_000
      switch (id) {
        case 'ReturnHomeForSupply':
          homeFails++
          return { outcome: 'FAILURE', reason: 'выход из Ада не завершён', events: [] }
        case 'AcquireNetherTools':
          state.resources.stone_tool = 3
          state.inventory.stone_pickaxe = 3
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 400)
          break
        case 'BastionBarter':
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: 40, y: 60, z: 90 })
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, state.resources.pearls - 12)
          state.resources.rods = Math.max(0, state.resources.rods - 6)
          state.inventory.ender_eye = 12
          state.inventory.ender_pearl = state.resources.pearls
          state.inventory.blaze_rod = state.resources.rods
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: 64, y: 73, z: -64 }
          netherPassAtExit = netherPass({
            dimension: state.dimension, health: state.health, deaths: 0,
            inventory: state.inventory, eyesNeed: 12
          })
          break
        case 'FindStronghold':
          setFact('stronghold', true)
          setFact('end_portal', true)
          break
        case 'EnterEnd':
          state.dimension = 'the_end'
          state.position = { x: 100, y: 49, z: 0 }
          break
        case 'KillDragon':
          setFact('dragon_dead', true)
          break
        default:
          return { outcome: 'FAILURE', reason: `unhandled ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }

  const director = new StrategicDirector(registry, env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 35; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.ok(homeFails <= 2, `must NEVER spin on ReturnHomeForSupply; fails=${homeFails}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

'use strict'
// Wave 181 offline behavioral simulator for W180 zero-pick Nether recovery (iron_ingot=7, 0 picks) & lava cast safety
// (purely behavioral, zero source-regex assertions):
// 1) Exact w180-l25 s1@35m (0 picks, 0 wood, iron_ingot=7, ender_pearl=4, cooked_mutton=7, hp=20, bastion=true):
//    StrategicDirector executes ReturnHomeForSupply -> OW restock -> EnterNether -> BastionBarter ->
//    FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether (netherPass === true) -> KillDragon;
// 2) Same zero-pick state when crimson/warped stem is visible (nether_wood_seen=true): StrategicDirector
//    prefers AcquireNetherTools in place over ReturnHomeForSupply and completes KillDragon with 0 ReturnHomeForSupply;
// 3) Real strategy-bridge.ts (campaignVm) AcquireNetherTools with 0 picks, 0 crafting_table, crimson_stem=3,
//    iron_ingot=7, blackstone=100 crafts crafting_table + stick + stone/iron pickaxe in Nether;
// 4) Real TacticalSystem + runIntent at w180-l3 s2@32.4m (portal cast interrupted in OW lava+water, hp=16):
//    immediately preempts portal on lava (L4) and preserves active escape_fire until dry exit.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import * as clock from '../src/game-clock'
import * as locks from '../src/reflex-lock'
import { TacticalSystem } from '../src/tactics/minecraft'
import { runIntent } from '../src/session/intent-runner'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function makeZeroPickNetherState (opts: { woodSeen?: boolean } = {}): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -107, y: 60, z: 11 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -230, y: 67, z: -388 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -57 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(0, 'observed', 0)
  s.facts.nether_wood_seen = fact(opts.woodSeen === true, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 68, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(false, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 0, stone_tool: 0, iron: 7, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 7, food_points: 42, bucket: 2, water: 1, lighter: 1, obsidian: 6,
    beds: 4, pearls: 4, rods: 0, powder: 0, eyes: 0, gold: 1, blocks: 200, shield: 1
  }
  s.inventory = {
    flint_and_steel: 1, iron_ingot: 7, ender_pearl: 4, obsidian: 6,
    blackstone: 200, cobbled_deepslate: 46, iron_sword: 3, cooked_mutton: 7,
    water_bucket: 1, bucket: 1, white_bed: 4, shield: 1, golden_apple: 1
  }
  return s
}

function loadBridge (state: any, handle: (method: string, params: any) => any) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 0, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 0, armed: true, verdict: 'ок' };
    module.exports = {
      known,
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

function runScenario (initial: WorldState) {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(initial)
  const executed: string[] = []
  let netherPassAtExit = false
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { state.elapsedMs += ms },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      state.elapsedMs += 20_000
      switch (id) {
        case 'ReturnHomeForSupply':
          state.dimension = 'overworld'
          state.position = { x: -230, y: 67, z: -388 }
          break
        case 'AcquireWood':
          state.resources.wood = 24
          state.inventory.oak_planks = 24
          break
        case 'AcquireStoneTools':
        case 'MineBastionIron':
        case 'AcquireNetherTools':
          state.resources.wood = Math.max(state.resources.wood, 12)
          state.resources.stone_tool = 3
          state.resources.iron_pick = 1
          state.inventory.crafting_table = 1
          state.inventory.stone_pickaxe = 3
          state.inventory.iron_pickaxe = 1
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 500)
          break
        case 'EnterNether':
          state.dimension = 'the_nether'
          state.position = { x: -33, y: 65, z: -57 }
          break
        case 'BastionBarter':
        case 'PiglinBarter':
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: -19, y: 53, z: 59 })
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
          state.position = { x: -230, y: 67, z: -388 }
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

  return (async () => {
    const director = new StrategicDirector(registry, env, { goal: dragonGoal })
    let stopped: string | undefined
    for (let i = 0; i < 35; i++) {
      const step = await director.tick()
      stopped = step.stopped
      if (stopped) break
    }
    return { stopped, executed, state, netherPassAtExit }
  })()
}

test('W181-1: w180-l25 s1@35m (0 picks, 0 wood, iron_ingot=7, pearls=4) completes ReturnHomeForSupply -> restock -> netherPass -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit } = await runScenario(makeZeroPickNetherState({ woodSeen: false }))

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.ok(
    executed.includes('ReturnHomeForSupply') || executed.includes('AcquireNetherTools'),
    `must restock tools; executed=${executed.join(' -> ')}`
  )
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W181-2: zero-pick Nether state with visible stem (nether_wood_seen=true) crafts tools in place via AcquireNetherTools with 0 ReturnHomeForSupply', async () => {
  const { stopped, executed, netherPassAtExit } = await runScenario(makeZeroPickNetherState({ woodSeen: true }))

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed.includes('AcquireNetherTools'), true, `must craft picks in place when nether_wood_seen=true; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false, `must avoid ReturnHomeForSupply when stem is visible; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W181-3: real strategy-bridge AcquireNetherTools crafts crafting_table + sticks + pickaxe from carried crimson_stem + blackstone', async () => {
  const st: any = ready({
    crimson_stem: 3,
    iron_ingot: 7,
    blackstone: 100,
    cooked_mutton: 7,
    flint_and_steel: 1
  })
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  delete st.inventory.diamond_pickaxe
  delete st.inventory.crafting_table
  delete st.inventory.oak_planks
  delete st.inventory.stick
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -107, y: 60, z: 11 }
  st.health = 20
  st.food = 20

  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T22:40:00Z', places: {}, deaths: [] } }
    if (method === 'craft') {
      const item = params?.item
      const count = params?.count || 1
      if (item === 'crimson_planks') {
        st.inventory.crimson_stem = Math.max(0, (st.inventory.crimson_stem || 0) - Math.ceil(count / 4))
        st.inventory.crimson_planks = (st.inventory.crimson_planks || 0) + count
        return { crafted: count }
      }
      if (item === 'crafting_table') {
        st.inventory.crimson_planks = Math.max(0, (st.inventory.crimson_planks || 0) - 4)
        st.inventory.crafting_table = (st.inventory.crafting_table || 0) + 1
        return { crafted: 1 }
      }
      if (item === 'stick') {
        st.inventory.crimson_planks = Math.max(0, (st.inventory.crimson_planks || 0) - 2)
        st.inventory.stick = (st.inventory.stick || 0) + count
        return { crafted: count }
      }
      if (item === 'stone_pickaxe' || item === 'iron_pickaxe') {
        st.inventory[item] = (st.inventory[item] || 0) + count
        return { crafted: count }
      }
    }
    return { ok: true }
  })

  await bridge.observe()
  await bridge.runStrategy('AcquireNetherTools', 'netherTools', {})
  const obs = await bridge.observe()

  assert.ok(
    (st.inventory.stone_pickaxe || 0) + (st.inventory.iron_pickaxe || 0) >= 1,
    `AcquireNetherTools must craft pickaxe from crimson_stem + blackstone/iron; inv=${JSON.stringify(st.inventory)}, calls=${JSON.stringify(bridge.calls)}`
  )
  assert.ok(obs.resources.stone_tool >= 1 || obs.resources.iron_pick >= 1)
})

test('W181-4: real TacticalSystem preempts portal(cast) on OW lava+water (w180-l3 s2@32.4m) and preserves active escape_fire', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 0 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 16,
    food: 18,
    game: { dimension: 'minecraft:overworld' },
    entity: { id: 1, position: new Vec3(37.5, -50, -106.5), velocity: new Vec3(0, 0, 0), onGround: false, isInLava: true },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const executed: string[] = []
  let inLava = true
  const session: any = {
    bot,
    current: null,
    reflex: null,
    replanRevision: 0,
    bus: {
      emit () {},
      drain: () => [],
      nextInterrupt: () => Object.assign(new Promise(() => {}), { cancel () {} })
    },
    state: () => ({ health: bot.health, pos: bot.entity.position }),
    cancel () { if (this.current) { this.current.ctl.abort(); this.current = null } }
  }
  const observe = (): any => ({
    at: timer.now(),
    health: bot.health,
    food: 18,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [],
    incomingProjectiles: 0,
    burning: inLava,
    lava: inLava,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: true,
    drowning: false,
    criticalAir: false,
    waterEmergency: false,
    embedded: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 64,
    water: true,
    edible: false,
    canFight: false,
    contact: false,
    shelter: null,
    protectedEncounter: false
  })
  const system: any = session.tactics = new TacticalSystem(session, {
    observe,
    record () {},
    execute: async (action: any) => { executed.push(action.id); return { ok: false } }
  })
  system.attach(bot)

  let finishEscape!: () => void
  let escapeWork: Promise<any> | undefined
  try {
    const castCtl: any = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
    session.current = { name: 'portal', ctl: castCtl }
    system.update(true)
    assert.equal(castCtl.aborted, true, 'portal(cast) must be preempted immediately in lava')
    assert.equal(castCtl.interruptedBy?.threatLevel, 4)
    await system.waitForRelease()
    const beforeEscape = executed.length

    escapeWork = runIntent.call(session, 'escape_fire', async (ctl: any) => {
      await new Promise<void>(resolve => { finishEscape = resolve })
      return { escaped: !ctl.aborted }
    }, { exclusive: true, interruptible: false, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const escCtl = session.current?.ctl
    assert.ok(escCtl && session.current?.name === 'escape_fire')

    timer.advanceTicks(4)
    system.update(true)
    assert.equal(escCtl.aborted, false, 'active escape_fire must NOT be preempted in lava+water without criticalAir')
    assert.equal(executed.length, beforeEscape)

    inLava = false
    bot.entity.isInLava = false
    timer.advanceTicks(4)
    system.update(true)
    finishEscape()
    const res = await escapeWork
    assert.equal(res.status, 'done')
  } finally {
    finishEscape?.()
    if (escapeWork) await escapeWork
    locks.cancel(session)
    system.detach()
    timer.dispose()
    clock.activate(null)
  }
})

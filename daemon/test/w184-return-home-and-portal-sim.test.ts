'use strict'
// Wave 184 offline behavioral E2E simulator for W183 ReturnHomeForSupply zero-pick pit recovery + sub-10m Nether recovery + portal(enter) lava preemption
// (purely behavioral, zero source-regex assertions):
// 1) Exact w183-l25/slot-4@25..33m snapshot (ender_pearl=3, FR=2, crafting_table=1, cobblestone=45, netherrack=117,
//    0 picks, 0 sticks, bastion=true, bastion_traded=9, hp=20, food=7): when ReturnHomeForSupply fails at (97,86,65)
//    (W183 389-turn pit deadlock), StrategicDirector does NOT loop forever — it recovers pick via AcquireNetherTools
//    -> FR-first FindFortress -> GetBlazeRods(7) -> pearl top-up -> CraftEyes -> LeaveNether (netherPass===true) -> KillDragon;
// 2) Exact w183-l3/slot-1@29..81m low-HP/zero-pick recovery (hp=10, hunger=6, food=0, 0 picks, portal at (1,74,7)):
//    StrategicDirector executes ReturnHomeForSupply -> OW restock (Heal/Food/Wood/Tools) -> EnterNether ->
//    BastionBarter -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether (netherPass===true) -> KillDragon;
// 3) Real strategy-bridge.ts (campaignVm) LeaveNether / ReturnHomeForSupply after pit breakout & pick recovery:
//    exits to overworld cleanly and satisfies real netherPass() === true with 12 eyes;
// 4) Real TacticalSystem + runIntent replay of w183-l25/slot-1@1.8m (portal(mode='enter') hits lava at y=28, hp=16):
//    immediately preempts portal on lava (L4) and protects active escape_fire without preempting it until dry exit.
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

function makeSlot4PitSnapshot (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 97, y: 86, z: 65 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 41, y: 71, z: -61 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 5, y: 70, z: -8 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(0, 'observed', 0)
  s.facts.nether_wood_seen = fact(false, 'observed', 0)
  s.facts.fire_resistance_count = fact(2, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 64, y: 79, z: 28 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_traded = fact(9, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(300, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 0, stone_tool: 0, iron: 1, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 7, food_points: 42, bucket: 2, water: 1, lighter: 2, obsidian: 0,
    beds: 1, pearls: 3, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 221, shield: 0
  }
  s.inventory = {
    flint_and_steel: 2, crafting_table: 1, cobblestone: 45, cobbled_deepslate: 59,
    netherrack: 117, ender_pearl: 3, potion: 1, splash_potion: 1, cooked_mutton: 7,
    iron_sword: 1, iron_ingot: 1, water_bucket: 1, bucket: 1, white_bed: 1
  }
  return s
}

function makeSlot1LowHpZeroPickSnapshot (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -4, y: 59, z: -6 }
  s.health = 10
  s.hunger = 6
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 8, y: 69, z: 56 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 1, y: 74, z: 7 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(0, 'observed', 0)
  s.facts.nether_wood_seen = fact(false, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 139, y: 70, z: 47 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(false, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 0, stone_tool: 0, iron: 0, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 0, food_points: 0, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 1, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 0, shield: 0
  }
  s.inventory = {
    flint_and_steel: 1, stone_sword: 1, water_bucket: 1, white_bed: 1, stick: 3
  }
  return s
}

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any,
  pickLeft = 250
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: ${pickLeft}, armed: true, verdict: 'ок' };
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

function runDirectorScenario (initial: WorldState, opts: { failReturnHome?: boolean } = {}) {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(initial)
  const executed: string[] = []
  let netherPassAtExit = false
  let homeFails = 0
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
          if (opts.failReturnHome) {
            homeFails++
            return { outcome: 'FAILURE', reason: 'NO_PATH at pit (97,86,65)', events: [] }
          }
          state.dimension = 'overworld'
          state.position = { x: 8, y: 69, z: 56 }
          break
        case 'FindFood':
          state.resources.food = 8
          state.resources.food_points = 48
          state.inventory.cooked_mutton = 8
          break
        case 'EatFood':
        case 'Heal':
          state.health = 20
          state.hunger = 20
          if (state.resources.food > 0) {
            state.resources.food = Math.max(0, state.resources.food - 1)
            state.resources.food_points = state.resources.food * 6
          }
          break
        case 'AcquireWood':
        case 'RecoverNetherWood':
          state.resources.wood = 24
          state.inventory.oak_planks = 24
          break
        case 'AcquireStoneTools':
        case 'MineBastionIron':
        case 'PrepareNether':
        case 'AcquireNetherTools':
          state.resources.wood = Math.max(state.resources.wood, 12)
          state.resources.stone_tool = 3
          state.resources.iron_pick = 1
          state.resources.food = Math.max(state.resources.food, 8)
          state.resources.food_points = Math.max(state.resources.food_points, 48)
          state.health = 20
          state.hunger = 20
          state.inventory.crafting_table = 1
          state.inventory.stone_pickaxe = 3
          state.inventory.iron_pickaxe = 1
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 500)
          break
        case 'EnterNether':
          state.dimension = 'the_nether'
          state.position = { x: 1, y: 74, z: 7 }
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: -19, y: 53, z: 59 })
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'BastionBarter':
        case 'PiglinBarter':
        case 'HuntEndermen':
          state.resources.pearls = Math.max(state.resources.pearls + 9, 12)
          state.inventory.ender_pearl = state.resources.pearls
          setFact('fire_resistance_count', Math.max(Number(state.facts.fire_resistance_count?.value) || 0, 2))
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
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
          state.position = { x: 41, y: 71, z: -61 }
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
    for (let i = 0; i < 45; i++) {
      const step = await director.tick()
      stopped = step.stopped
      if (stopped) break
    }
    return { stopped, executed, state, netherPassAtExit, homeFails }
  })()
}

test('W184-1: w183-l25/slot-4@25..33m zero-pick pit never deadlocks on ReturnHomeForSupply — pivots to AcquireNetherTools -> FR-first GetBlazeRods -> netherPass -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit, homeFails } = await runDirectorScenario(makeSlot4PitSnapshot(), { failReturnHome: true })

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.ok(homeFails <= 3, `ReturnHomeForSupply must NOT spin 389 turns when blocked; homeFails=${homeFails}`)
  assert.equal(executed.includes('AcquireNetherTools'), true, `must pivot to AcquireNetherTools; executed=${executed.join(' -> ')}`)
  const iFortress = executed.indexOf('FindFortress')
  const iRods = executed.indexOf('GetBlazeRods')
  const iPearls = executed.findIndex(s => s === 'BastionBarter' || s === 'PiglinBarter' || s === 'HuntEndermen')
  assert.ok(iFortress >= 0 && iRods > iFortress, `must FindFortress -> GetBlazeRods; executed=${executed.join(' -> ')}`)
  assert.ok(iPearls > iRods, `with FR=2, GetBlazeRods must precede pearl top-up; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W184-2: w183-l3/slot-1 low-HP/zero-pick Nether state completes ReturnHomeForSupply -> OW restock -> EnterNether -> netherPass -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit } = await runDirectorScenario(makeSlot1LowHpZeroPickSnapshot())

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[0], 'ReturnHomeForSupply', `starving zero-pick hp=10 must ReturnHomeForSupply first; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('EnterNether'), true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W184-3: real strategy-bridge LeaveNether tunnels home from (97,86,65) after pit breakout and enters home portal -> netherPass === true', async () => {
  const st: any = ready({
    ender_eye: 12,
    ender_pearl: 2,
    blaze_rod: 1,
    stone_pickaxe: 2,
    flint_and_steel: 2,
    cooked_mutton: 6,
    golden_boots: 1,
    netherrack: 117,
    cobblestone: 45
  })
  st.dimension = 'the_nether'
  st.pos = { x: 97, y: 86, z: 65 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: 41, y: 71, z: -61, dimension: 'overworld' },
    'портал (ад)': { x: 5, y: 70, z: -8, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T00:05:00Z', places: { ...places }, deaths: [] } }
    if (method === 'remember') return { ok: true }
    if (method === 'goto') {
      return { rpcResult: { status: 'failed', code: 'NO_PATH', state: st, detail: { error: 'No path to the goal!' }, events: [] } }
    }
    if (method === 'nether_tunnel') {
      st.pos = { x: 6, y: 70, z: -7 }
      return { ok: true, reached: true }
    }
    if (method === 'portal' && params?.mode === 'enter') {
      st.dimension = 'overworld'
      st.pos = { x: 41, y: 71, z: -61 }
      return { went: true, entered: true }
    }
    return { ok: true }
  }, 250)

  await bridge.observe()
  await bridge.runStrategy('LeaveNether', 'leaveNether', {})
  const obs = await bridge.observe()

  assert.equal(
    bridge.calls.some((c: any) => c.method === 'nether_tunnel'),
    true,
    `must fall back to nether_tunnel when goto fails NO_PATH; calls=${JSON.stringify(bridge.calls)}`
  )
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'portal' && c.params?.mode === 'enter'),
    true,
    `must invoke portal(enter) after nether_tunnel reaches portal; calls=${JSON.stringify(bridge.calls)}`
  )
  assert.equal(obs.dimension, 'overworld')
  assert.equal(
    netherPass({ dimension: st.dimension, health: st.health, deaths: 0, inventory: st.inventory, eyesNeed: 12 }),
    true
  )
})

test('W184-4: real TacticalSystem preempts portal(enter) immediately on lava (w183-l25/slot-1@1.8m) and preserves active escape_fire until dry exit', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 0 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 16,
    food: 19,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(-41.5, 28, -54.5), velocity: new Vec3(0, 0, 0), onGround: false, isInLava: true },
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
    food: 19,
    armor: 1,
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
    inWater: false,
    drowning: false,
    criticalAir: false,
    waterEmergency: false,
    embedded: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 122,
    water: false,
    edible: true,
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

  let finishPortal!: () => void
  let finishEscape!: () => void
  let portalWork: Promise<any> | undefined
  let escWork: Promise<any> | undefined
  try {
    // 1) portal(mode='enter') MUST be preempted immediately when hitting lava (L4)
    portalWork = runIntent.call(session, 'portal', async (ctl: any) => {
      await new Promise<void>(resolve => {
        finishPortal = resolve
        ctl.onAbort.push(() => resolve())
      })
      return { aborted: ctl.aborted }
    }, { exclusive: true, interruptible: true, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const portalCtl = session.current?.ctl
    assert.ok(portalCtl && session.current?.name === 'portal')

    timer.advanceTicks(4)
    system.update(true)
    assert.equal(portalCtl.aborted, true, 'portal(enter) must be immediately preempted on lava')
    await portalWork

    // 2) Once escape_fire takes ownership, TacticalSystem must NEVER preempt it until dry exit
    executed.length = 0
    escWork = runIntent.call(session, 'escape_fire', async (ctl: any) => {
      await new Promise<void>(resolve => { finishEscape = resolve })
      return { escaped: !ctl.aborted }
    }, { exclusive: true, interruptible: false, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const escCtl = session.current?.ctl
    assert.ok(escCtl && session.current?.name === 'escape_fire')

    for (const hp of [14, 12, 10]) {
      bot.health = hp
      timer.advanceTicks(4)
      system.update(true)
      assert.equal(escCtl.aborted, false, `escape_fire must NOT be preempted in lava at hp=${hp}`)
      assert.equal(executed.length, 0)
    }

    inLava = false
    bot.entity.isInLava = false
    timer.advanceTicks(4)
    system.update(true)
    finishEscape()
    const res = await escWork
    assert.equal(res.status, 'done')
  } finally {
    finishPortal?.()
    finishEscape?.()
    if (portalWork) await portalWork
    if (escWork) await escWork
    locks.cancel(session)
    system.detach()
    timer.dispose()
    clock.activate(null)
  }
})

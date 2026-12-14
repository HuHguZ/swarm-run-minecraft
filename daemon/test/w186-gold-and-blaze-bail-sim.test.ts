'use strict'
// Wave 186 offline behavioral E2E simulator for pearls portal ping-pong guard + bastion gold-to-dragon E2E + blaze bailout without FR
// (purely behavioral, zero source-regex assertions):
// 1) Exact w185-l3/slot-3@133..134m replay (real stages/end.ts via campaignVm): in overworld at hp=10, hunger=6,
//    0 food after returning from Nether, stageRun('pearls') MUST NOT re-enter the Nether portal (0 portal calls);
//    control: after healing/restocking food (hp=18, hunger=20, cooked_mutton=6), stageRun('pearls') enters cleanly;
// 2) Full StrategicDirector E2E from bastion-ready Nether entry (w185-l25 s2/s4): mines gold & barters -> FindFortress
//    -> GetBlazeRods(7) -> CraftEyes -> LeaveNether (netherPass===true) -> KillDragon with 0 ReturnHomeForSupply;
// 3) Exact w185-l25/slot-3@32..34m blaze bailout without FR: when early GetBlazeRods bails cleanly at hp=10 instead
//    of dying, StrategicDirector heals & pivots to FindBastions -> BastionBarter (FR + pearls) -> GetBlazeRods(7)
//    -> netherPass===true -> KillDragon;
// 4) Real TacticalSystem + runIntent at w185-l25/slot-3@34m (burning at hp=10 under 2 blazes without FR):
//    preempts blaze intent and preserves active escape_fire until fire is cleared.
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

function loadStageBridge (
  state: any,
  handle: (method: string, params: any) => any
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 18000, pickLeft: 500, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 500, armed: true, verdict: 'ок' };
    known.portal = { x: 124, y: -54, z: -138, dimension: 'overworld' };
    module.exports = {
      known,
      calls: testCalls,
      observe: () => intelligence.environment.observe(),
      runPearlsStage: () => stageRun('pearls')()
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

test('W186-1: w185-l3/slot-3@133..134m stagePearls refuses portal ping-pong at hp=10, hunger=6, 0 food; enters cleanly once fed/healed', async () => {
  const st: any = ready({
    flint_and_steel: 1,
    stone_pickaxe: 5,
    iron_pickaxe: 1,
    stone_sword: 1,
    cobbled_deepslate: 320
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.cooked_beef
  delete st.inventory.cooked_mutton
  delete st.inventory.bread
  st.dimension = 'overworld'
  st.pos = { x: 124, y: -54, z: -138 }
  st.health = 10
  st.food = 6

  const places: Record<string, any> = {
    'портал': { x: 124, y: -54, z: -138, dimension: 'overworld' },
    'портал (ад)': { x: 10, y: 44, z: -28, dimension: 'the_nether' }
  }
  const bridge = loadStageBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T01:44:00Z', places: { ...places }, deaths: [] } }
    if (method === 'portal' && params?.mode === 'enter') {
      st.dimension = 'the_nether'
      st.pos = { x: 10, y: 44, z: -28 }
      return { went: true, entered: true }
    }
    if (method === 'explore') return { found: false }
    if (method === 'perceive') return { entities: [] }
    return { ok: true }
  })

  await bridge.observe()
  await bridge.runPearlsStage()

  assert.equal(st.dimension, 'overworld', 'starving hp=10 bot must stay in overworld and NOT bounce back into Nether')
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'portal' && c.params?.mode === 'enter'),
    false,
    `stagePearls must NOT call portal(enter) at hp=10, food=0, hunger=6; calls=${JSON.stringify(bridge.calls)}`
  )

  // Control: once healed & fed, stagePearls enters the Nether portal cleanly
  st.health = 18
  st.food = 20
  st.inventory.cooked_mutton = 6
  await bridge.observe()
  await bridge.runPearlsStage().catch(() => {})
  assert.equal(st.dimension, 'the_nether', `healthy fed bot must enter Nether portal cleanly; calls=${JSON.stringify(bridge.calls)}`)
  assert.equal(bridge.calls.some((c: any) => c.method === 'portal' && c.params?.mode === 'enter'), true)
})

function makeNetherState (opts: { bastionKnown: boolean, fortressKnown: boolean }): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 10, y: 65, z: 10 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 80, y: 68, z: 80 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 10, y: 65, z: 10 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(600, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  if (opts.bastionKnown) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: 43, y: 72, z: 14 }, 'observed', 0)
  }
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  if (opts.fortressKnown) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: 89, y: 72, z: 14 }, 'observed', 0)
  }
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 3, iron: 1, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 8, food_points: 48, bucket: 2, water: 1, lighter: 2, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 160, shield: 1
  }
  s.inventory = {
    flint_and_steel: 2, stone_pickaxe: 3, iron_pickaxe: 1, iron_sword: 1,
    cooked_mutton: 8, golden_boots: 1, water_bucket: 1, bucket: 1, white_bed: 4, shield: 1,
    cobblestone: 64, cobbled_deepslate: 64, crafting_table: 1, oak_planks: 8, stick: 4
  }
  return s
}

function runDirector (initial: WorldState, opts: { bailFirstBlaze?: boolean } = {}) {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(initial)
  const executed: string[] = []
  let netherPassAtExit = false
  let blazeAttempts = 0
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
        case 'EatFood':
        case 'Heal':
          state.health = 20
          state.hunger = 20
          state.resources.food = Math.max(0, state.resources.food - 1)
          state.resources.food_points = state.resources.food * 6
          break
        case 'FindBastions':
          setFact('bastion', true)
          setFact('bastion_position', { x: 43, y: 72, z: 14 })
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
          setFact('fortress_position', { x: 89, y: 72, z: 14 })
          break
        case 'GetBlazeRods':
          blazeAttempts++
          if (opts.bailFirstBlaze && blazeAttempts === 1 && Number(state.facts.fire_resistance_count?.value || 0) === 0) {
            state.health = 10
            return { outcome: 'FAILURE', reason: 'early bail at hp=10 without FR', events: [] }
          }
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
          state.position = { x: 80, y: 68, z: 80 }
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

test('W186-2: bastion-ready Nether entry (w185-l25 s2/s4) mines gold + barters -> FindFortress -> GetBlazeRods -> netherPass -> KillDragon with 0 ReturnHomeForSupply', async () => {
  const { stopped, executed, netherPassAtExit } = await runDirector(makeNetherState({ bastionKnown: true, fortressKnown: false }))

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed.includes('ReturnHomeForSupply'), false)
  assert.ok(executed.indexOf('BastionBarter') < executed.indexOf('GetBlazeRods'), `must barter bastion before blazes; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W186-3: w185-l25/slot-3@34m early blaze bailout without FR pivots to FindBastions -> BastionBarter (FR) -> known fortress GetBlazeRods -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit } = await runDirector(
    makeNetherState({ bastionKnown: false, fortressKnown: true }),
    { bailFirstBlaze: true }
  )

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed.includes('FindBastions'), true)
  assert.equal(executed.includes('BastionBarter'), true)
  assert.ok(executed.indexOf('BastionBarter') < executed.lastIndexOf('GetBlazeRods'),
    `after obtaining FR in bastion must finish GetBlazeRods; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W186-4: real TacticalSystem respects protectedEncounter blaze ownership on L3 fire (hp=10), preempts blaze on L4 lava, and preserves escape_fire', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 0 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 10,
    food: 20,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(87.5, 77, 10.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const executed: string[] = []
  let burning = true
  let inLava = false
  let protectedEnc = true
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
    food: 20,
    armor: 1,
    weapon: true,
    shield: false,
    enemies: [
      { id: 31, kind: 'blaze', threatening: true, distance: 6, hit: 6 },
      { id: 32, kind: 'blaze', threatening: true, distance: 8, hit: 6 }
    ],
    incomingProjectiles: 2,
    burning,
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
    blocks: 96,
    water: false,
    edible: true,
    canFight: false,
    contact: true,
    shelter: null,
    protectedEncounter: protectedEnc
  })
  const system: any = session.tactics = new TacticalSystem(session, {
    observe,
    record () {},
    execute: async (action: any) => { executed.push(action.id); return { ok: false } }
  })
  system.attach(bot)

  let finishBlaze!: () => void
  let finishEscape!: () => void
  let blazeWork: Promise<any> | undefined
  let escWork: Promise<any> | undefined
  try {
    blazeWork = runIntent.call(session, 'blaze', async (ctl: any) => {
      await new Promise<void>(resolve => {
        finishBlaze = resolve
        ctl.onAbort.push(() => resolve())
      })
      return { aborted: ctl.aborted }
    }, { exclusive: true, interruptible: true, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const blazeCtl = session.current?.ctl
    assert.ok(blazeCtl && session.current?.name === 'blaze')

    // 1) During protected blaze encounter without L4 hazard, blaze owns its own shield/bailout
    timer.advanceTicks(4)
    system.update(true)
    assert.equal(blazeCtl.aborted, false, 'protected blaze owns L1-L3 combat without double-owner hijack')

    // 2) On L4 lava hazard, TacticalSystem MUST immediately preempt blaze
    inLava = true
    bot.entity.isInLava = true
    timer.advanceTicks(4)
    system.update(true)
    assert.equal(blazeCtl.aborted, true, 'blaze must be immediately preempted on L4 lava')
    await blazeWork

    // 3) Active escape_fire keeps ownership until dry exit
    protectedEnc = false
    executed.length = 0
    escWork = runIntent.call(session, 'escape_fire', async (ctl: any) => {
      await new Promise<void>(resolve => { finishEscape = resolve })
      return { escaped: !ctl.aborted }
    }, { exclusive: true, interruptible: false, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const escCtl = session.current?.ctl
    assert.ok(escCtl && session.current?.name === 'escape_fire')

    for (const hp of [9, 8]) {
      bot.health = hp
      timer.advanceTicks(4)
      system.update(true)
      assert.equal(escCtl.aborted, false, `escape_fire must NOT be preempted at hp=${hp}`)
      assert.equal(executed.length, 0)
    }

    inLava = false
    burning = false
    bot.entity.isInLava = false
    timer.advanceTicks(4)
    system.update(true)
    finishEscape()
    const res = await escWork
    assert.equal(res.status, 'done')
  } finally {
    finishBlaze?.()
    finishEscape?.()
    if (blazeWork) await blazeWork
    if (escWork) await escWork
    locks.cancel(session)
    system.detach()
    timer.dispose()
    clock.activate(null)
  }
})

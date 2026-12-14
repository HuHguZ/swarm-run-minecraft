'use strict'
// Wave 180 offline behavioral simulator for W179 fortress/spawner/Wither/fire recovery & first Nether exit
// (purely behavioral, zero source-regex assertions):
// 1) Exact w179-l25 s1@25m (7 pearls + 2 FR + bastion_traded=40 + fortress=unknown) with a transient
//    Wither Skeleton TACTICAL interrupt (hp=13) during GetBlazeRods: runs FindFortress -> GetBlazeRods ->
//    Heal -> GetBlazeRods (7 rods) -> 5-pearl top-up -> CraftEyes -> LeaveNether (netherPass === true) -> KillDragon;
// 2) Exact w179-l3 s1@105m (fortress=true, bastion=unknown, pearls=0, FR=0): StrategicDirector stays on
//    FindBastions -> BastionBarter BEFORE GetBlazeRods -> known fortress (0 extra FindFortress) -> KillDragon;
// 3) Real TacticalSystem + runIntent at w179-l3 s4@138m (burning without FR at hp=10 with 2 blazes nearby):
//    escape_fire completes with status='done' without tactical preemption;
// 4) Real strategy-bridge.ts (campaignVm): w179-l25 s1 with 7 pearls + 2 FR + remembered spawner collects
//    7 blaze_rod -> tops up 5 pearls -> CraftEyes -> LeaveNether -> netherPass() === true.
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

function makeSlot1At25mState (opts: {
  pearls?: number
  fr?: number
  fortress?: boolean
  bastion?: boolean
  bastionGoldDug?: number
  bastionTraded?: number
} = {}): WorldState {
  const pearls = opts.pearls ?? 7
  const fr = opts.fr ?? 2
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -81, y: 46, z: 46 }
  s.health = 20
  s.hunger = 20
  s.tod = 12000
  s.facts.tod = fact(12000, 'observed', 0)
  s.facts.night = fact(true, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -230, y: 67, z: -388 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -57 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(1600, 'observed', 0)
  s.facts.fire_resistance_count = fact(fr, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  if (opts.bastion !== false) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: -94, y: 68, z: 4 }, 'observed', 0)
  }
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(opts.bastionGoldDug ?? 5, 'observed', 0)
  s.facts.bastion_traded = fact(opts.bastionTraded ?? 40, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  if (opts.fortress) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: -19, y: 53, z: 59 }, 'observed', 0)
  }
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 3, iron: 4, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 6, food_points: 36, bucket: 2, water: 1, lighter: 5, obsidian: 11,
    beds: 4, pearls, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 120, shield: 1
  }
  s.inventory = {
    crafting_table: 1, flint_and_steel: 2, stone_pickaxe: 2, iron_pickaxe: 1,
    diamond_pickaxe: 1, iron_sword: 2, cooked_mutton: 6, golden_boots: 1,
    obsidian: 11, blackstone: 120, water_bucket: 1, white_bed: 4, shield: 1,
    ...(pearls > 0 ? { ender_pearl: pearls } : {}),
    ...(fr > 0 ? { splash_potion: fr } : {})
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
      ? { foes: 0, surface: false, timeOfDay: 12000, pickLeft: 1600, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 1600, armed: true, verdict: 'ок' };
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

test('W180-1: w179-l25 s1@25m (7 pearls + 2 FR) survives transient Wither TACTICAL at hp=13, farms 7 rods -> netherPass === true -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeSlot1At25mState({ pearls: 7, fr: 2, fortress: false }))
  const executed: string[] = []
  let blazeCalls = 0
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
        case 'Heal':
        case 'EatFood':
          state.health = 20
          state.hunger = 20
          state.resources.food = Math.max(0, state.resources.food - 1)
          state.resources.food_points = state.resources.food * 6
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: -19, y: 53, z: 59 })
          break
        case 'GetBlazeRods':
          blazeCalls++
          if (blazeCalls === 1) {
            // Transient Wither Skeleton TACTICAL interrupt in fortress (hp 20 -> 13)
            state.health = 13
            return { outcome: 'INTERRUPTED', reason: 'tactical', events: [] }
          }
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'BastionBarter':
        case 'HuntEndermen':
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('bastions_exhausted', true)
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

  const director = new StrategicDirector(registry, env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 30; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true, 'must satisfy real netherPass === true on LeaveNether')
  assert.equal(executed.filter(x => x === 'FindFortress').length, 1, `must find fortress once and keep it after Wither TACTICAL; executed=${executed.join(' -> ')}`)
  assert.ok(executed.indexOf('FindFortress') < executed.indexOf('GetBlazeRods'))
  assert.equal(executed.includes('ReturnHomeForSupply'), false)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W180-2: w179-l3 s1@105m (fortress=true, bastion=unknown, pearls=0, FR=0) prioritizes FindBastions -> BastionBarter before GetBlazeRods -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeSlot1At25mState({
    pearls: 0, fr: 0, fortress: true, bastion: false, bastionGoldDug: 0, bastionTraded: 0
  }))
  const executed: string[] = []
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
        case 'FindBastions':
          setFact('bastion', true)
          setFact('bastion_position', { x: -94, y: 68, z: 4 })
          break
        case 'BastionBarter':
          state.resources.pearls = 13
          state.inventory.ender_pearl = 13
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = 1
          state.resources.rods = 1
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: -230, y: 67, z: -388 }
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
  for (let i = 0; i < 25; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.ok(executed.indexOf('FindBastions') >= 0 && executed.indexOf('BastionBarter') >= 0)
  assert.ok(
    executed.indexOf('BastionBarter') < executed.indexOf('GetBlazeRods'),
    `with FR=0 and pearls=0, BastionBarter must precede GetBlazeRods; executed=${executed.join(' -> ')}`
  )
  assert.equal(executed.includes('FindFortress'), false)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W180-3: real TacticalSystem preserves escape_fire while burning at hp=10 under 2 blazes (w179-l3 s4@138m)', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 0 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 10,
    food: 17,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(50.5, 57, -181.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const executed: string[] = []
  let burning = true
  let health = 10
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
    state: () => ({ health, pos: bot.entity.position }),
    cancel () { if (this.current) { this.current.ctl.abort(); this.current = null } }
  }
  const observe = (): any => ({
    at: timer.now(),
    health,
    food: 17,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [
      { id: 10, kind: 'blaze', threatening: true, distance: 7.5, hit: 5 },
      { id: 11, kind: 'blaze', threatening: true, distance: 10.2, hit: 5 }
    ],
    incomingProjectiles: 1,
    burning,
    lava: false,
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
    blocks: 64,
    water: false,
    edible: false,
    canFight: false,
    contact: true,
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
  let work: Promise<any> | undefined
  try {
    work = runIntent.call(session, 'escape_fire', async (ctl: any) => {
      await new Promise<void>(resolve => { finishEscape = resolve })
      return { escaped: !ctl.aborted, how: 'stepped_off_fire' }
    }, { exclusive: true, interruptible: false, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const escCtl = session.current?.ctl
    assert.ok(escCtl && session.current?.name === 'escape_fire')

    for (const hp of [9, 8]) {
      health = hp
      bot.health = hp
      timer.advanceTicks(4)
      system.update(true)
      bot.emit('health')
      assert.equal(escCtl.aborted, false, `escape_fire must NOT be preempted while stepping off fire at hp=${hp}`)
      assert.equal(executed.length, 0, 'TacticalSystem must not preempt active escape_fire with competing actions')
    }

    burning = false
    timer.advanceTicks(4)
    system.update(true)
    finishEscape()
    const res = await work
    assert.equal(res.status, 'done', `escape_fire must complete cleanly, got ${JSON.stringify(res)}`)
    assert.equal(res.detail?.escaped, true)
  } finally {
    finishEscape?.()
    if (work) await work
    locks.cancel(session)
    system.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W180-4: real strategy-bridge turns w179-l25 s1 (7 pearls + 2 FR + remembered spawner) into 7 rods -> 12 eyes -> netherPass === true', async () => {
  const st: any = ready({
    ender_pearl: 7,
    splash_potion: 2,
    obsidian: 11,
    flint_and_steel: 2,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    iron_sword: 2,
    cooked_mutton: 6,
    golden_boots: 1,
    shield: 1
  })
  delete st.inventory.ender_eye
  delete st.inventory.blaze_rod
  st.dimension = 'the_nether'
  st.pos = { x: -19, y: 53, z: 59 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: -230, y: 67, z: -388, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' },
    'крепость (ад)': { x: -19, y: 53, z: 59, dimension: 'the_nether' },
    'спавнер блейзов': { x: -15, y: 55, z: 68, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T22:08:00Z', places: { ...places }, deaths: [] } }
    if (method === 'remember') return { ok: true }
    if (method === 'blaze') {
      st.inventory.blaze_rod = 7
      return { rods: 7, kills: 12 }
    }
    if (method === 'craft' && params?.item === 'blaze_powder') {
      const rodsUsed = Math.min(st.inventory.blaze_rod || 0, Math.ceil((params.count || 2) / 2))
      st.inventory.blaze_rod -= rodsUsed
      if (st.inventory.blaze_rod <= 0) delete st.inventory.blaze_rod
      st.inventory.blaze_powder = (st.inventory.blaze_powder || 0) + rodsUsed * 2
      return { crafted: rodsUsed * 2 }
    }
    if (method === 'craft' && params?.item === 'ender_eye') {
      const n = Math.min(params.count || 1, st.inventory.ender_pearl || 0, st.inventory.blaze_powder || 0)
      st.inventory.ender_pearl -= n
      if (st.inventory.ender_pearl <= 0) delete st.inventory.ender_pearl
      st.inventory.blaze_powder -= n
      if (st.inventory.blaze_powder <= 0) delete st.inventory.blaze_powder
      st.inventory.ender_eye = (st.inventory.ender_eye || 0) + n
      return { crafted: n }
    }
    if (method === 'portal' && (params?.mode === 'enter' || params?.mode === 'build')) {
      st.dimension = 'overworld'
      st.pos = { x: -230, y: 67, z: -388 }
      return { went: true, entered: true }
    }
    return { ok: true }
  })

  await bridge.observe()
  await bridge.runStrategy('GetBlazeRods', 'nether', {})
  const afterRods = await bridge.observe()
  assert.equal(afterRods.resources.rods, 7)

  // Top up final 5 pearls (barter or warped forest) -> CraftEyes -> LeaveNether
  st.inventory.ender_pearl = 12
  await bridge.runStrategy('CraftEyes', 'eyes', {})
  await bridge.runStrategy('LeaveNether', 'leaveNether', {})
  const afterExit = await bridge.observe()

  assert.equal(afterExit.dimension, 'overworld')
  assert.equal(
    netherPass({ dimension: st.dimension, health: st.health, deaths: 0, inventory: st.inventory, eyesNeed: 12 }),
    true,
    `must satisfy real netherPass === true; inv=${JSON.stringify(st.inventory)}`
  )
})

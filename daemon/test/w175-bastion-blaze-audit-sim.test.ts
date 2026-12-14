'use strict'
// Wave 175 offline behavioral Bastion gold + Spawner-to-Blaze handoff simulator
// (purely behavioral, zero source-regex assertions):
// 1) w174-l25 s3@33m: at known spawner (22 bl away, hp=15 after TACTICAL), StrategicDirector runs
//    Heal -> GetBlazeRods (7 rods) -> CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon
//    without detouring into ReturnHomeForSupply or HuntEndermen;
// 2) Real strategy-bridge.ts + stages/nether.ts (campaignVm): when 'спавнер блейзов' is remembered
//    within <= 24 bl ((78,80,-8) vs (78,77,-30)), GetBlazeRods launches blaze directly (0 redundant
//    fortress calls) and observes resources.rods=7;
// 3) Full bastion gold harvest (9 gold_block = 81 ingots) -> PiglinBarter (14 pearls + 2 FR) ->
//    FindFortress -> GetBlazeRods (7 rods) -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon
//    with 0 ReturnHomeForSupply;
// 4) Real strategy-bridge.ts (campaignVm): discovering 'спавнер блейзов' changes nether_search_state
//    immediately so physicalRetry unlocks the next GetBlazeRods attempt without backoff.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadNetherBridge (
  state: any,
  handle: (method: string, params: any) => any,
  env: Record<string, string> = {}
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 1000, pickLeft: 420, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 420, armed: true, verdict: 'ок' };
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
    env: { ND_NE_RECOVER: '1', ...env },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

function makeNetherState (opts: {
  pos?: { x: number, y: number, z: number }
  health?: number
  food?: number
  pearls?: number
  rods?: number
  fr?: number
  bastion?: boolean
  fortress?: boolean
  bastionsExhausted?: boolean
} = {}): WorldState {
  const food = opts.food ?? 8
  const pearls = opts.pearls ?? 0
  const rods = opts.rods ?? 0
  const fr = opts.fr ?? 0
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = opts.pos ?? { x: 44, y: 67, z: 15 }
  s.health = opts.health ?? 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 22, y: 66, z: -6 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 3, y: 75, z: -8 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(393, 'observed', 0)
  s.facts.fire_resistance_count = fact(fr, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  if (opts.bastion) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: 55, y: 67, z: 5 }, 'observed', 0)
  }
  if (opts.fortress) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: 78, y: 77, z: -30 }, 'observed', 0)
  }
  s.facts.blaze_allowed = fact(pearls >= 12 || fr > 0 || opts.bastionsExhausted === true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(opts.bastionsExhausted ?? pearls >= 12, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 24, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food, food_points: food * 6, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls, rods, powder: 0, eyes: 0, gold: 0, blocks: 120, shield: 1
  }
  s.inventory = {
    cobblestone: 120, oak_planks: 24, crafting_table: 1,
    stone_pickaxe: 3, iron_pickaxe: 1, cooked_mutton: food,
    flint_and_steel: 1, water_bucket: 1, shield: 1, white_bed: 4,
    ...(pearls > 0 ? { ender_pearl: pearls } : {}),
    ...(rods > 0 ? { blaze_rod: rods } : {})
  }
  return s
}

test('W175-1: w174-l25 s3@33m at known spawner (hp=15, 22 bl) runs Heal -> GetBlazeRods -> KillDragon with 0 detours', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeNetherState({
    pos: { x: 78, y: 80, z: -8 }, health: 15, food: 6, pearls: 12, rods: 0, fr: 0,
    fortress: true, bastionsExhausted: true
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
        case 'Heal':
          state.health = 20
          state.resources.food = Math.max(0, (state.resources.food ?? 0) - 1)
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: 22, y: 66, z: -6 }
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
  assert.equal(executed.includes('ReturnHomeForSupply'), false, `must NOT detour to ReturnHomeForSupply; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('HuntEndermen'), false, `must NOT detour to HuntEndermen with 12 pearls; executed=${executed.join(' -> ')}`)
  assert.deepEqual(
    executed.filter(x => ['Heal', 'GetBlazeRods', 'CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon'].includes(x)),
    ['Heal', 'GetBlazeRods', 'CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon']
  )
})

test('W175-2: real strategy-bridge + stages/nether.ts launches blaze directly when spawner is remembered <=24 bl away', async () => {
  const state = ready({ ender_pearl: 12, stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 8, shield: 1 })
  delete state.inventory.ender_eye
  delete state.inventory.blaze_rod
  state.dimension = 'the_nether'
  state.pos = { x: 78, y: 80, z: -8 }

  const memoryPlaces: Record<string, any> = {
    'портал': { x: 22, y: 66, z: -6, dimension: 'overworld' },
    'портал (ад)': { x: 3, y: 75, z: -8, dimension: 'the_nether' },
    'крепость (ад)': { x: 84, y: 72, z: 12, dimension: 'the_nether' },
    'спавнер блейзов': { x: 78, y: 77, z: -30, dimension: 'the_nether' }
  }

  const c = loadNetherBridge(state, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T19:45:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'blaze') {
      state.inventory.blaze_rod = 7
      return { rods: 7, kills: 12 }
    }
    return {}
  })

  await c.observe()
  const res = await c.runStrategy('GetBlazeRods', 'nether')
  assert.equal(res.outcome, 'SUCCESS', `expected GetBlazeRods SUCCESS, got ${res.outcome}`)
  assert.ok(c.calls.some((x: any) => x.method === 'blaze'), `must invoke blaze directly; calls=${c.calls.map((x: any) => x.method).join(',')}`)
  assert.equal(c.calls.filter((x: any) => x.method === 'fortress').length, 0,
    'must NOT run redundant fortress(mode=spawner) when spawner is already remembered within <=40 bl')

  const after = await c.observe()
  assert.equal(after.resources.rods, 7)
})

test('W175-3: full bastion gold harvest (9 blocks = 81 ingots) -> PiglinBarter -> 7 rods -> KillDragon with 0 ReturnHome', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeNetherState({ bastion: true, food: 8 }))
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
      state.elapsedMs += 25_000
      switch (id) {
        case 'BastionBarter':
          state.resources.gold = 81
          state.inventory.gold_block = 9
          break
        case 'PiglinBarter':
          state.resources.gold = 0
          state.inventory.gold_block = 0
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: 78, y: 77, z: -30 })
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: 22, y: 66, z: -6 }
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
  for (let i = 0; i < 40; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false)
  assert.equal(state.facts.dragon_dead?.value, true)
})

test('W175-4: real strategy-bridge updates nether_search_state immediately when spawner is discovered', async () => {
  const state = ready({ ender_pearl: 12, stone_pickaxe: 2, cooked_mutton: 8 })
  delete state.inventory.ender_eye
  delete state.inventory.blaze_rod
  state.dimension = 'the_nether'
  state.pos = { x: 78, y: 54, z: 63 }

  const memoryPlaces: Record<string, any> = {
    'портал (ад)': { x: 3, y: 75, z: -8, dimension: 'the_nether' },
    'крепость (ад)': { x: 84, y: 72, z: 12, dimension: 'the_nether' }
  }

  const c = loadNetherBridge(state, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T19:45:00Z', places: { ...memoryPlaces }, deaths: [] } }
    return {}
  })

  const obs1 = await c.observe()
  const beforeSearchState = String(obs1.facts.nether_search_state?.value || '')
  assert.equal(beforeSearchState.includes('78,77,-30'), false)

  // Spawner discovered during fortress(mode='spawner') tour
  memoryPlaces['спавнер блейзов'] = { x: 78, y: 77, z: -30, dimension: 'the_nether' }
  const obs2 = await c.observe()
  const afterSearchState = String(obs2.facts.nether_search_state?.value || '')
  assert.notEqual(afterSearchState, beforeSearchState, 'discovering spawner must mutate nether_search_state for physicalRetry')
  assert.ok(afterSearchState.includes('78,77,-30'), `expected spawner coords in nether_search_state, got ${afterSearchState}`)
})

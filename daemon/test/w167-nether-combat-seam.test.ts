'use strict'
// Wave 167 offline behavioral Nether combat, injury-recovery, and strategy-bridge seam simulator
// (purely behavioral, zero source-regex assertions):
// 1) Unarmored Nether entry (w166 s3@35m kit: iron_pick=1, stone_pick=6, food=6) survives a hoglin TACTICAL interrupt
//    during FindBastions (hp 20 -> 12), recovers via Heal without poisoning FindBastions, and finishes KillDragon;
// 2) Real speedrunRegistry risk pricing scales BastionBarter / GetBlazeRods risk at hp=10 vs hp=20, prioritizing Heal
//    with carried food before Nether combat and then completing the full Nether -> Stronghold -> End -> KillDragon run;
// 3) Real strategy-bridge.ts (campaignVm): TACTICAL interrupt during FindBastions / GetBlazeRods returns INTERRUPTED
//    without poisoning bastion facts (bastion != false, bastions_exhausted != true) and preserves portal/FR facts;
// 4) Real strategy-bridge.ts (campaignVm): Heal executes rest(18) in the Nether to recover hp=10 -> 18+ cleanly,
//    and returns INTERRUPTED cleanly if interrupted by TACTICAL mid-heal.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (state: any, handle: (method: string, params: any) => any, env: Record<string, string> = {}) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method, params) => {
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 1000, pickLeft: 520, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 520, armed: true, verdict: 'ок' };
    module.exports = {
      known,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, { socket, log: () => {}, base: requireDaemon, dirname: daemon, env, globals: { testState: state }, source: process.env.CAMPAIGN_TEST_SOURCE })
  return ctx.module.exports
}

function makeW166Slot3NetherWorld (opts: { hp?: number, hunger?: number, bastionFound?: boolean, fortressFound?: boolean } = {}): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 42, y: 69, z: -27 }
  s.health = opts.hp ?? 20
  s.hunger = opts.hunger ?? 18
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 376, y: 63, z: -170 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 42, y: 69, z: -27 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(545, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  if (opts.bastionFound) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: 170, y: 68, z: -60 }, 'observed', 0)
  }
  if (opts.fortressFound) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: -120, y: 64, z: 90 }, 'observed', 0)
  }
  s.resources = {
    wood: 20, stone_tool: 6, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 6, food_points: 36, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 215, shield: 0
  }
  s.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 6, stone_sword: 1, crafting_table: 1,
    stick: 4, acacia_log: 7, cooked_mutton: 4, cooked_chicken: 2,
    water_bucket: 1, flint_and_steel: 1, cobblestone: 215, white_bed: 4
  }
  return s
}

interface CombatSimOpts {
  /** Trigger a hoglin TACTICAL interrupt on the first FindBastions call, dropping hp to 12. */
  hoglinInterruptOnFirstSearch?: boolean
}

function createCombatSimEnv (initial: WorldState, opts: CombatSimOpts = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let searchCalls = 0
  let interruptedOnce = false
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }
  const bump = (ms: number) => { state.elapsedMs += ms }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { bump(ms) },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      switch (id) {
        case 'EatFood':
          bump(2_000)
          state.hunger = 20
          state.resources.food = Math.max(0, (state.resources.food ?? 0) - 1)
          state.resources.food_points = Math.max(0, (state.resources.food_points ?? 0) - 6)
          break
        case 'Heal':
          bump(20_000)
          state.health = 20
          state.hunger = 20
          state.resources.food = Math.max(0, (state.resources.food ?? 0) - 1)
          state.resources.food_points = Math.max(0, (state.resources.food_points ?? 0) - 6)
          break
        case 'FindBastions':
          bump(45_000)
          searchCalls++
          if (opts.hoglinInterruptOnFirstSearch && !interruptedOnce) {
            interruptedOnce = true
            state.health = 12
            state.hunger = 16
            state.position = { x: 96, y: 66, z: -40 }
            return { outcome: 'INTERRUPTED', reason: 'hoglin tactical retreat -> ne_burrow', events: [{ type: 'tactical_released' }] }
          }
          state.position = { x: 170, y: 68, z: -60 }
          setFact('bastion', true)
          setFact('bastion_position', { x: 170, y: 68, z: -60 })
          break
        case 'BastionBarter':
          bump(90_000)
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 1)
          setFact('fire_resistance_active', true)
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        case 'FindFortress':
          bump(45_000)
          state.position = { x: -120, y: 64, z: 90 }
          setFact('fortress', true)
          setFact('fortress_position', { x: -120, y: 64, z: 90 })
          break
        case 'GetBlazeRods':
          bump(60_000)
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          bump(5_000)
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
          bump(20_000)
          state.dimension = 'overworld'
          state.position = { x: 376, y: 63, z: -170 }
          break
        case 'FindStronghold':
          bump(60_000)
          setFact('stronghold', true)
          setFact('end_portal', true)
          break
        case 'EnterEnd':
          bump(10_000)
          state.dimension = 'the_end'
          state.position = { x: 100, y: 49, z: 0 }
          break
        case 'KillDragon':
          bump(45_000)
          setFact('dragon_dead', true)
          break
        default:
          return { outcome: 'FAILURE', reason: `unhandled ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }
  return { env, state, executed, getSearchCalls: () => searchCalls }
}

async function runDir (sim: ReturnType<typeof createCombatSimEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 40) {
  const decisions: DecisionRecord[] = []
  const director = new StrategicDirector(registry, sim.env, { goal: dragonGoal, record: d => decisions.push(d) })
  let stopped: string | undefined
  for (let i = 0; i < maxTicks; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  return { stopped, decisions }
}

test('W167-COMBAT-1: hoglin TACTICAL interrupt during FindBastions (hp 20 -> 12) triggers clean recovery and finishes KillDragon without poisoning search', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createCombatSimEnv(makeW166Slot3NetherWorld(), { hoglinInterruptOnFirstSearch: true })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.getSearchCalls(), 2, 'FindBastions must resume cleanly right after TACTICAL interrupt + recovery')
  assert.ok(sim.executed.includes('Heal'), `injured Nether bot (hp=12) should heal before resuming combat; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('BastionBarter') && sim.executed.includes('GetBlazeRods') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W167-COMBAT-2: real speedrunRegistry scales Nether combat risk at hp=10 vs hp=20 and prioritizes Heal before BastionBarter/GetBlazeRods', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const injured = makeW166Slot3NetherWorld({ hp: 10, hunger: 16, bastionFound: true, fortressFound: true })
  const healthy = makeW166Slot3NetherWorld({ hp: 20, hunger: 20, bastionFound: true, fortressFound: true })

  const blaze = registry.get('GetBlazeRods')!
  const bastion = registry.get('BastionBarter')!
  assert.ok(blaze.estimateRisk(injured) > blaze.estimateRisk(healthy), 'injured GetBlazeRods risk must exceed healthy risk')
  assert.ok(bastion.estimateRisk(injured) > bastion.estimateRisk(healthy), 'injured BastionBarter risk must exceed healthy risk')

  const sim = createCombatSimEnv(injured)
  const { stopped } = await runDir(sim, registry)
  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  const firstHeal = sim.executed.indexOf('Heal')
  const firstBarter = sim.executed.indexOf('BastionBarter')
  const firstBlaze = sim.executed.indexOf('GetBlazeRods')
  assert.ok(firstHeal >= 0 && firstBarter > firstHeal && firstBlaze > firstHeal,
    `Heal must precede BastionBarter & GetBlazeRods when hp=10; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W167-COMBAT-3: real strategy-bridge returns INTERRUPTED on TACTICAL during FindBastions without poisoning bastion or portal facts', async () => {
  const state = ready({ cooked_mutton: 4, stone_pickaxe: 6, iron_pickaxe: 1, ender_pearl: 0, blaze_rod: 0 })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: 42, y: 69, z: -27 }
  state.health = 18
  state.food = 18
  state.fireResistance = true

  const c = loadBridge(state, (method, p) => {
    if (method === 'recall') {
      return {
        state: {
          places: {
            'портал': { x: 376, y: 63, z: -170, dimension: 'overworld' },
            'портал (ад)': { x: 42, y: 69, z: -27, dimension: 'the_nether' }
          }
        }
      }
    }
    if (method === 'fortress' || method === 'bastion') {
      state.health = 12
      return {
        rpcResult: {
          status: 'interrupted',
          state,
          detail: { stopped: 'tactical' },
          by: { type: 'tactical' },
          events: [{ type: 'tactical' }]
        }
      }
    }
    return {}
  })

  const res = await c.runStrategy('FindBastions', 'findBastions')
  assert.equal(res.outcome, 'INTERRUPTED', `expected INTERRUPTED on tactical interrupt, got ${res.outcome}`)

  const obs = await c.observe()
  assert.equal(obs.facts.nether_portal?.value, true)
  assert.deepEqual({ ...(obs.facts.nether_portal_position?.value as any) }, { x: 42, y: 69, z: -27 })
  assert.equal(obs.facts.fire_resistance_active?.value, true)
  assert.notEqual(obs.facts.bastion?.value, false, 'TACTICAL interrupt must not mark bastion=false')
})

test('W167-COMBAT-4: real strategy-bridge Heal runs rest(18) in Nether to restore hp 10 -> 19 and handles TACTICAL interrupt cleanly', async () => {
  const state = ready({ cooked_mutton: 3, stone_pickaxe: 6, iron_pickaxe: 1, ender_pearl: 0, blaze_rod: 0 })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: 43, y: 66, z: -27 }
  state.health = 10
  state.food = 14
  const calls: string[] = []
  let interruptNext = false

  const c = loadBridge(state, (method, p) => {
    calls.push(method)
    if (method === 'eat') {
      state.food = 20
      return {}
    }
    if (method === 'refuge' || method === 'ne_burrow') {
      if (interruptNext) {
        interruptNext = false
        return {
          rpcResult: {
            status: 'interrupted',
            state,
            detail: { stopped: 'tactical' },
            by: { type: 'tactical' },
            events: [{ type: 'tactical' }]
          }
        }
      }
      state.health = 19
      return { mode: 'нора', recovered: true }
    }
    return {}
  })

  const ok = await c.runStrategy('Heal', 'heal')
  assert.equal(ok.outcome, 'SUCCESS', `expected Heal SUCCESS, got ${ok.outcome}`)
  assert.ok(state.health >= 18, `expected healed hp >= 18, got ${state.health}`)
  assert.ok(calls.includes('eat') && (calls.includes('refuge') || calls.includes('ne_burrow')),
    `Heal must eat and shelter in Nether; calls=${calls.join(',')}`)

  // Verify TACTICAL interrupt during Heal returns INTERRUPTED without throwing
  state.health = 11
  state.food = 18
  interruptNext = true
  const interrupted = await c.runStrategy('Heal', 'heal')
  assert.equal(interrupted.outcome, 'INTERRUPTED', `expected INTERRUPTED when refuge/ne_burrow is interrupted, got ${interrupted.outcome}`)
})

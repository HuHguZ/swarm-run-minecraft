'use strict'
// Wave 169 offline behavioral Nether finish, carried-gold fast-drain, AcquireNetherTools non-loop,
// and strategy-bridge seam simulator (purely behavioral, zero source-regex assertions):
// 1) w168-l25 s1@44m exact kit (gold_ingot=68, ender_pearl=7, fire_res=3, diamond_pick=1): drains carried 68 ingots
//    directly via PiglinBarter to >=12 pearls (no redundant BastionBarter), then FindFortress -> GetBlazeRods ->
//    CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon;
// 2) w168-l3 s3@101m exact kit (crimson_planks=39, 0 blackstone, 49 swings): AcquireNetherTools crafts wooden picks
//    (real netherSupplyProgress === true) in 1 call with zero 48m loop, then finishes Nether -> KillDragon;
// 3) Repeated AcquireNetherTools failure (0 blackstone / blocked) backs off cleanly (<=2 calls) and routes
//    ReturnHomeForSupply -> OW restock -> EnterNether -> KillDragon instead of spinning;
// 4) Real strategy-bridge.ts (campaignVm) with w168-l25 s1@44m bag (gold_ingot=68, ender_pearl=7, 3x FR):
//    PiglinBarter drains via pearls(mode=seek) to 14 pearls, resets barterZero, and observe() unlocks blaze_allowed.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { netherSupplyProgress } from '../src/campaign/nether-progress'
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

function makeSlot1FinishWorld (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -104, y: 45, z: 34 }
  s.health = 20
  s.hunger = 18
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -231, y: 67, z: -392 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -57 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(600, 'observed', 0)
  s.facts.fire_resistance_count = fact(3, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 67, z: 4 }, 'observed', 0)
  s.facts.bastion_gold_dug = fact(108, 'observed', 0)
  s.facts.bastion_traded = fact(37, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 8, stone_tool: 2, iron: 1, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 8, food_points: 48, bucket: 1, water: 1, lighter: 2, obsidian: 5,
    beds: 4, pearls: 7, rods: 0, powder: 0, eyes: 0, gold: 68, blocks: 292, shield: 0
  }
  s.inventory = {
    gold_ingot: 68, ender_pearl: 7, potion: 2, splash_potion: 1,
    iron_pickaxe: 1, diamond_pickaxe: 1, stone_pickaxe: 2, iron_sword: 1,
    crafting_table: 1, cooked_mutton: 8, obsidian: 5, flint_and_steel: 2,
    water_bucket: 1, blackstone: 292, white_bed: 4
  }
  return s
}

function makeSlot3ToolsWorld (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 42, y: 41, z: -72 }
  s.health = 20
  s.hunger = 19
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 373, y: 63, z: -180 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 42, y: 69, z: -27 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(49, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: 77, y: 73, z: -77 }, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(true, 'observed', 0)
  s.facts.bastion = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 39, stone_tool: 0, iron: 0, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 2, food_points: 12, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 33, shield: 0
  }
  s.inventory = {
    wooden_pickaxe: 1, stone_sword: 1, crafting_table: 1, stick: 3,
    crimson_planks: 39, cooked_mutton: 2, water_bucket: 1, flint_and_steel: 1,
    netherrack: 33, white_bed: 4
  }
  return s
}

interface FinishSimOpts {
  /** If true, AcquireNetherTools fails (no blackstone/stems) forcing ReturnHomeForSupply. */
  failNetherTools?: boolean
}

function createFinishSimEnv (initial: WorldState, opts: FinishSimOpts = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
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
        case 'PiglinBarter': {
          bump(60_000)
          const spent = Math.min(state.resources.gold ?? 0, 48)
          state.resources.gold = Math.max(0, (state.resources.gold ?? 0) - spent)
          state.inventory.gold_ingot = state.resources.gold
          state.resources.pearls = (state.resources.pearls ?? 0) + 7
          state.inventory.ender_pearl = state.resources.pearls
          setFact('bastion_traded', Number(state.facts.bastion_traded?.value ?? 0) + spent)
          setFact('bastions_exhausted', true)
          break
        }
        case 'BastionBarter':
          bump(90_000)
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = state.resources.pearls
          setFact('bastions_exhausted', true)
          break
        case 'AcquireNetherTools':
          bump(20_000)
          if (opts.failNetherTools) {
            return { outcome: 'FAILURE', reason: 'no blackstone/stems visible', events: [] }
          }
          // Craft 3 wooden pickaxes from carried crimson_planks (39 -> 27 planks, swings 49 -> 226)
          state.resources.wood = Math.max(0, (state.resources.wood ?? 0) - 12)
          state.inventory.crimson_planks = state.resources.wood
          state.inventory.wooden_pickaxe = (state.inventory.wooden_pickaxe ?? 0) + 3
          setFact('nether_pick_swings', 260)
          setFact('nether_tools_ready', true)
          break
        case 'ReturnHomeForSupply':
          bump(40_000)
          state.dimension = 'overworld'
          state.position = { x: 373, y: 63, z: -180 }
          break
        case 'AcquireStoneTools':
          bump(25_000)
          state.resources.stone_tool = 4
          state.inventory.stone_pickaxe = 4
          setFact('nether_pick_swings', 520)
          setFact('nether_tools_ready', true)
          break
        case 'FindFood':
        case 'PrepareNether':
          bump(25_000)
          state.resources.food = 8
          state.resources.food_points = 48
          state.inventory.cooked_mutton = 8
          state.hunger = 20
          setFact('nether_ready', true)
          break
        case 'EatFood':
          bump(2_000)
          state.hunger = 20
          break
        case 'EnterNether':
          bump(15_000)
          state.dimension = 'the_nether'
          state.position = { x: 42, y: 69, z: -27 }
          setFact('entered_nether', true)
          setFact('food_return_seconds', 0)
          break
        case 'FindFortress':
          bump(45_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: -82, y: 42, z: 45 })
          break
        case 'GetBlazeRods':
          bump(50_000)
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'HuntEndermen':
          bump(60_000)
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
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
          state.position = { x: -231, y: 67, z: -392 }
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
  return { env, state, executed }
}

async function runDir (sim: ReturnType<typeof createFinishSimEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 40) {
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

test('W169-FIN-1: w168-l25 s1@44m (68 gold ingots + 7 pearls + 3x FR) drains gold via PiglinBarter directly -> Fortress -> Blaze -> LeaveNether -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createFinishSimEnv(makeSlot1FinishWorld())
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('PiglinBarter'), `must drain carried 68 ingots via PiglinBarter; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'BastionBarter').length, 0,
    `must NOT re-mine bastion when 68 ingots already carried; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('FindFortress') && sim.executed.includes('GetBlazeRods') && sim.executed.includes('LeaveNether'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W169-FIN-2: w168-l3 s3@101m (crimson_planks=39, 0 blackstone) resolves AcquireNetherTools in 1 call via wooden picks without 48m loop and finishes KillDragon', async () => {
  const before = makeSlot3ToolsWorld()
  const afterWoodPicks = cloneWorld(before)
  afterWoodPicks.inventory.wooden_pickaxe = 4
  afterWoodPicks.facts.nether_pick_swings = fact(260, 'observed', 20_000)
  afterWoodPicks.facts.nether_tools_ready = fact(true, 'observed', 20_000)
  assert.equal(netherSupplyProgress(before, afterWoodPicks), true, 'crafting wooden picks (49 -> 260 swings) must satisfy real netherSupplyProgress')

  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createFinishSimEnv(before)
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'AcquireNetherTools').length, 1,
    `AcquireNetherTools must complete in 1 call with zero loop; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('GetBlazeRods') && sim.executed.includes('HuntEndermen') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W169-FIN-3: failed AcquireNetherTools (0 blackstone/stems) backs off cleanly (<=2 calls) and routes ReturnHomeForSupply -> OW restock -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createFinishSimEnv(makeSlot3ToolsWorld(), { failNetherTools: true })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  const toolAttempts = sim.executed.filter(s => s === 'AcquireNetherTools').length
  assert.ok(toolAttempts <= 2, `failed AcquireNetherTools must back off in <=2 attempts (got ${toolAttempts}); executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('ReturnHomeForSupply') && sim.executed.includes('AcquireStoneTools') && sim.executed.includes('EnterNether'),
    `must pivot cleanly to OW restock and re-enter Nether; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W169-FIN-4: real strategy-bridge PiglinBarter drains 68 carried ingots via pearls(seek) to 14 pearls and unlocks blaze_allowed with 3x FR', async () => {
  const state = ready({
    gold_ingot: 68, ender_pearl: 7, blaze_rod: 0,
    potion: 2, splash_potion: 1, cooked_mutton: 8, obsidian: 5
  })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: -104, y: 45, z: 34 }
  state.armor = { feet: 'golden_boots' }
  state.health = 20
  state.food = 18
  const calls: Array<{ method: string, params: any }> = []

  const c = loadBridge(state, (method, p) => {
    calls.push({ method, params: p })
    if (method === 'recall') {
      return {
        state: {
          places: {
            'портал': { x: -231, y: 67, z: -392, dimension: 'overworld' },
            'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' },
            'бастион (ад)': { x: -94, y: 67, z: 4, dimension: 'the_nether' }
          }
        }
      }
    }
    if (method === 'pearls' && p.mode === 'seek') {
      state.inventory.gold_ingot = 23
      state.inventory.ender_pearl = 14
      return { spent: 45, pearls: 7, stopped: 'цель жемчуга достигнута' }
    }
    return {}
  })

  const res = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(res.outcome, 'SUCCESS', `expected PiglinBarter SUCCESS, got ${res.outcome}`)
  assert.ok(calls.some(x => x.method === 'pearls' && x.params?.mode === 'seek'), 'must call pearls(mode=seek) directly on carried gold')
  assert.ok(!calls.some(x => x.method === 'bastion'), 'must NOT invoke bastion mining when pearls(seek) drains carried gold')
  assert.equal(state.inventory.ender_pearl, 14)

  const obs = await c.observe()
  assert.equal(obs.facts.blaze_allowed?.value, true, '14 pearls must unlock blaze_allowed=true')
  assert.ok(Number(obs.facts.fire_resistance_count?.value ?? 0) >= 3 || (state.inventory.potion + state.inventory.splash_potion) >= 3)
})

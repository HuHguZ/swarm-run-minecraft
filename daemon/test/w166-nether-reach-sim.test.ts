'use strict'
// Wave 166 offline behavioral Nether reach, ReturnHomeForSupply progress, and strategy-bridge simulator
// (purely behavioral, zero source-regex assertions):
// 1) Fed & armored Nether entry -> FindBastions advances >=120 bl to bastion region (135,71,35) ->
//    BastionBarter -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon;
// 2) ReturnHomeForSupply multi-leg approach toward nether_portal_position triggers real netherHomeProgress (partial progress)
//    so the director never prematurely backs off while closing distance, then restocks in OW and finishes KillDragon;
// 3) Exhausted FindBastions (bastion=false, bastions_exhausted=true) cleanly pivots to FindFortress -> GetBlazeRods ->
//    HuntEndermen -> CraftEyes -> LeaveNether -> KillDragon without re-running FindBastions;
// 4) Real strategy-bridge.ts (via campaignVm): intelligenceObservation publishes nether_portal_position + bastion_position,
//    and food-triggered ReturnHomeForSupply records food_return_seconds upon reaching Overworld.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { netherHomeProgress } from '../src/campaign/nether-progress'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (state: any, handle: (method: string, params: any) => any, env: Record<string, string> = {}) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method, params) => {
    const detail = method === 'situation' ? { foes: 0, surface: false, timeOfDay: 1000, pickLeft: 320 } : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 320 };
    module.exports = {
      known,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, { socket, log: () => {}, base: requireDaemon, dirname: daemon, env, globals: { testState: state }, source: process.env.CAMPAIGN_TEST_SOURCE })
  return ctx.module.exports
}

function makeNetherSearchWorld (opts: { food: number, pickSwings: number, startPos?: { x: number, y: number, z: number } }): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = opts.startPos ? { ...opts.startPos } : { x: 1, y: 74, z: 7 }
  s.health = 20
  s.hunger = opts.food > 0 ? 20 : 8
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 25, y: 64, z: 13 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 1, y: 74, z: 7 }, 'observed', 0)
  s.facts.nether_ready = fact(opts.food >= 4, 'observed', 0)
  s.facts.nether_tools_ready = fact(opts.pickSwings >= 100, 'observed', 0)
  s.facts.nether_pick_swings = fact(opts.pickSwings, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 16, stone_tool: opts.pickSwings > 0 ? 4 : 0, iron: 0, raw_iron: 0, iron_pick: opts.pickSwings > 0 ? 1 : 0, diamond_pick: 0,
    food: opts.food, food_points: opts.food * 6, bucket: 1, water: 1, lighter: 1, obsidian: 1,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 128, shield: 1
  }
  s.inventory = {
    ...(opts.pickSwings > 0 ? { stone_pickaxe: 3, iron_pickaxe: 1 } : {}),
    stone_sword: 1, crafting_table: 1, stick: 8, oak_planks: 16,
    ...(opts.food > 0 ? { cooked_beef: opts.food } : {}),
    water_bucket: 1, flint_and_steel: 1, cobblestone: 128, white_bed: 4, shield: 1
  }
  return s
}

interface ReachSimOpts {
  /** Number of FindBastions legs required to travel 120+ bl before sighting bastion (default 2). */
  findBastionLegs?: number
  /** Exhaust FindBastions after findBastionLegs without sighting any bastion. */
  exhaustFindBastions?: boolean
  /** Multi-leg ReturnHomeForSupply distance reduction steps before entering Overworld. */
  returnHomeLegs?: number
}

function createReachSimEnv (initial: WorldState, opts: ReachSimOpts = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let bastionLeg = 0
  let homeLeg = 0
  let maxDistFromPortal = 0
  const portalPos = { x: 1, y: 74, z: 7 }
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }
  const bump = (ms: number) => { state.elapsedMs += ms }
  const trackReach = () => {
    if (state.dimension === 'the_nether' && state.position) {
      const d = Math.hypot(state.position.x - portalPos.x, state.position.z - portalPos.z)
      if (d > maxDistFromPortal) maxDistFromPortal = d
    }
  }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { bump(ms) },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      switch (id) {
        case 'FindBastions': {
          bump(60_000)
          bastionLeg++
          const legsNeeded = opts.findBastionLegs ?? 2
          // Advance ~70 bl per leg toward region (135, 71, 35)
          const frac = Math.min(1, bastionLeg / legsNeeded)
          state.position = {
            x: Math.round(portalPos.x + (135 - portalPos.x) * frac),
            y: 70,
            z: Math.round(portalPos.z + (35 - portalPos.z) * frac)
          }
          trackReach()
          if (bastionLeg >= legsNeeded) {
            if (opts.exhaustFindBastions) {
              setFact('bastion', false)
              setFact('bastions_exhausted', true)
              setFact('blaze_allowed', true)
              return { outcome: 'FAILURE', reason: '900s bastion search exhausted', events: [] }
            }
            setFact('bastion', true)
            setFact('bastion_position', { x: 135, y: 71, z: 35 })
          }
          break
        }
        case 'ReturnHomeForSupply': {
          bump(40_000)
          homeLeg++
          const legs = opts.returnHomeLegs ?? 1
          if (homeLeg < legs && state.position) {
            // Make genuine progress toward portal (halve remaining distance)
            state.position = {
              x: Math.round((state.position.x + portalPos.x) / 2),
              y: 72,
              z: Math.round((state.position.z + portalPos.z) / 2)
            }
            return { outcome: 'PARTIAL', reason: 'retrace leg toward portal', events: [] }
          }
          state.dimension = 'overworld'
          state.position = { x: 25, y: 64, z: 13 }
          break
        }
        case 'FindFood':
          bump(30_000)
          state.resources.food = 10
          state.resources.food_points = 60
          state.inventory.cooked_beef = 10
          state.hunger = 20
          setFact('nether_ready', true)
          break
        case 'EatFood':
          bump(3_000)
          state.hunger = 20
          break
        case 'AcquireStoneTools':
          bump(25_000)
          state.resources.stone_tool = 3
          state.inventory.stone_pickaxe = 3
          setFact('nether_pick_swings', 360)
          setFact('nether_tools_ready', true)
          break
        case 'PrepareNether':
          bump(15_000)
          setFact('nether_ready', true)
          state.resources.food = Math.max(state.resources.food ?? 0, 8)
          state.resources.food_points = Math.max(state.resources.food_points ?? 0, 48)
          break
        case 'EnterNether':
          bump(15_000)
          state.dimension = 'the_nether'
          state.position = { ...portalPos }
          setFact('entered_nether', true)
          setFact('food_return_seconds', 0)
          break
        case 'AcquireNetherTools':
          bump(25_000)
          state.resources.stone_tool = 3
          state.inventory.stone_pickaxe = 3
          setFact('nether_pick_swings', 360)
          setFact('nether_tools_ready', true)
          break
        case 'BastionBarter':
          bump(90_000)
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 1)
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        case 'HuntEndermen':
          bump(60_000)
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          break
        case 'FindFortress':
          bump(45_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: 200, y: 64, z: -80 })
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
          state.position = { x: 25, y: 64, z: 13 }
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
  return { env, state, executed, getMaxDistFromPortal: () => maxDistFromPortal }
}

async function runDir (sim: ReturnType<typeof createReachSimEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 40) {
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

test('W166-REACH-1: fed armored Nether run reaches bastion >=120 bl away and finishes BastionBarter -> Fortress -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createReachSimEnv(makeNetherSearchWorld({ food: 10, pickSwings: 480 }), { findBastionLegs: 2 })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.getMaxDistFromPortal() >= 120, `FindBastions must reach >=120 bl from portal (got ${sim.getMaxDistFromPortal().toFixed(1)})`)
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 0, 'fed & stocked run must not retreat home')
  assert.ok(sim.executed.includes('BastionBarter') && sim.executed.includes('GetBlazeRods') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W166-REACH-2: multi-leg ReturnHomeForSupply progress toward nether_portal_position prevents false backoff, restocks in OW, and finishes KillDragon', async () => {
  // First directly verify real netherHomeProgress detects closing distance to nether_portal_position
  const before = makeNetherSearchWorld({ food: 0, pickSwings: 0, startPos: { x: 130, y: 70, z: 7 } })
  const mid = cloneWorld(before)
  mid.position = { x: 65, y: 72, z: 7 }
  assert.equal(netherHomeProgress(before, mid), true, 'closing 129->64 bl toward nether_portal_position must count as progress')

  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createReachSimEnv(before, { returnHomeLegs: 3, findBastionLegs: 2 })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 3, 'all 3 approaching ReturnHome legs must execute without false backoff')
  assert.ok(
    (sim.executed.includes('FindFood') || sim.executed.includes('PrepareNether')) && sim.executed.includes('AcquireStoneTools'),
    `must restock food + stone picks in OW; executed=${sim.executed.join(' -> ')}`
  )
  assert.ok(sim.executed.includes('EnterNether') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W166-REACH-3: exhausted FindBastions after >=120 bl search pivots cleanly to FindFortress -> GetBlazeRods -> HuntEndermen -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createReachSimEnv(makeNetherSearchWorld({ food: 10, pickSwings: 480 }), {
    findBastionLegs: 2,
    exhaustFindBastions: true
  })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'FindBastions').length, 2, 'must not loop FindBastions after exhaustion')
  assert.ok(sim.executed.includes('FindFortress') && sim.executed.includes('GetBlazeRods'), 'must immediately switch to fortress & blazes')
  assert.ok(sim.executed.includes('HuntEndermen') && sim.executed.includes('LeaveNether') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W166-REACH-4: real strategy-bridge observe publishes nether_portal_position + bastion_position and ReturnHomeForSupply records food_return_seconds', async () => {
  const state = ready({ cooked_beef: 0, ender_pearl: 0, blaze_rod: 0 })
  delete state.inventory.cooked_beef
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: 40, y: 70, z: 10 }
  state.food = 10

  const c = loadBridge(state, (method, p) => {
    if (method === 'recall') {
      return {
        state: {
          places: {
            'портал': { x: 25, y: 64, z: 13, dimension: 'overworld' },
            'портал (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' },
            'бастион (ад)': { x: 135, y: 71, z: 35, dimension: 'the_nether' }
          }
        }
      }
    }
    if (method === 'portal' && p.mode === 'enter') {
      state.dimension = 'overworld'
      state.pos = { x: 25, y: 64, z: 13 }
      return { went: true }
    }
    return {}
  })

  const obs1 = await c.observe()
  assert.equal(obs1.facts.nether_portal?.value, true)
  assert.deepEqual({ ...(obs1.facts.nether_portal_position?.value as any) }, { x: 1, y: 74, z: 7 })
  assert.equal(obs1.facts.bastion?.value, true)
  assert.deepEqual({ ...(obs1.facts.bastion_position?.value as any) }, { x: 135, y: 71, z: 35 })

  const res = await c.runStrategy('ReturnHomeForSupply', 'leaveNether')
  assert.equal(res.outcome, 'SUCCESS', `expected SUCCESS on ReturnHomeForSupply, got ${res.outcome}`)
  assert.equal(state.dimension, 'overworld', 'must have returned to Overworld')
  assert.equal(typeof c.known.foodReturnSeconds, 'number', 'food-triggered ReturnHomeForSupply must record foodReturnSeconds')
})

'use strict'
// Wave 168 offline behavioral Nether gold-extraction, zero-pick pit recovery, portal threshold exit,
// and strategy-bridge seam simulator (purely behavioral, zero source-regex assertions):
// 1) Multi-leg hoglin_stable bastion approach (w167 s1@32..34m: 64 bl -> 24 bl -> gold + barter) verifies real
//    netherStageProgress('bastion') prevents premature backoff while approaching, then completes KillDragon;
// 2) Zero-pick Nether pit recovery (w167 s1@49m: 0 picks, 289 netherrack, 92 bl from portal) verifies real
//    netherHomeProgress lets multi-leg ReturnHomeForSupply climb out & reach portal -> OW restock -> KillDragon;
// 3) Hanging/enclosed Nether portal arrival at dist=0 (w167 s2@51m: (-11,47,-41), 0 food, low picks) cleanly
//    exits via ReturnHomeForSupply, restocks in Overworld, re-enters Nether, and finishes KillDragon;
// 4) Real strategy-bridge.ts (campaignVm): publishes fire_resistance_active + fire_resistance_count +
//    nether_portal_position at (-11,47,-41) and executes ReturnHomeForSupply at dist=0 straight into Overworld.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { netherHomeProgress, netherStageProgress } from '../src/campaign/nether-progress'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (state: any, handle: (method: string, params: any) => any, env: Record<string, string> = {}) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method, params) => {
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 1000, pickLeft: 44, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 44, armed: true, verdict: 'ок' };
    module.exports = {
      known,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, { socket, log: () => {}, base: requireDaemon, dirname: daemon, env, globals: { testState: state }, source: process.env.CAMPAIGN_TEST_SOURCE })
  return ctx.module.exports
}

interface NetherWorldOpts {
  pos: { x: number, y: number, z: number }
  portalPos: { x: number, y: number, z: number }
  food: number
  pickSwings: number
  ironPick: number
  stoneTools: number
  bastionPos?: { x: number, y: number, z: number }
  blocks?: number
}

function makeW168NetherWorld (opts: NetherWorldOpts): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { ...opts.pos }
  s.health = 20
  s.hunger = opts.food > 0 ? 20 : 12
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 25, y: 64, z: 13 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ ...opts.portalPos }, 'observed', 0)
  s.facts.nether_ready = fact(opts.food >= 3 && opts.pickSwings >= 100, 'observed', 0)
  s.facts.nether_tools_ready = fact(opts.pickSwings >= 100, 'observed', 0)
  s.facts.nether_pick_swings = fact(opts.pickSwings, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  if (opts.bastionPos) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ ...opts.bastionPos }, 'observed', 0)
  }
  const blocks = opts.blocks ?? 289
  s.resources = {
    wood: opts.pickSwings > 0 ? 12 : 0,
    stone_tool: opts.stoneTools,
    iron: 0,
    raw_iron: 0,
    iron_pick: opts.ironPick,
    diamond_pick: 0,
    food: opts.food,
    food_points: opts.food * 6,
    bucket: 1,
    water: 1,
    lighter: 1,
    obsidian: 1,
    beds: 4,
    pearls: 0,
    rods: 0,
    powder: 0,
    eyes: 0,
    gold: 0,
    blocks,
    shield: 0
  }
  s.inventory = {
    ...(opts.ironPick > 0 ? { iron_pickaxe: opts.ironPick } : {}),
    ...(opts.stoneTools > 0 ? { stone_pickaxe: opts.stoneTools } : {}),
    crafting_table: 1,
    stick: 6,
    ...(opts.food > 0 ? { cooked_mutton: opts.food } : {}),
    water_bucket: 1,
    flint_and_steel: 1,
    netherrack: blocks,
    white_bed: 4
  }
  return s
}

interface ExtractSimOpts {
  portalPos: { x: number, y: number, z: number }
  bastionPos: { x: number, y: number, z: number }
  /** Bastion approach legs before gold extraction + barter succeeds (default 1). */
  bastionApproachLegs?: number
  /** ReturnHomeForSupply legs before entering Overworld portal (default 1). */
  returnHomeLegs?: number
  /** Simulate no visible crimson/warped stems or blackstone in Nether (forces OW ReturnHomeForSupply). */
  netherToolsUnavailable?: boolean
}

function createExtractSimEnv (initial: WorldState, opts: ExtractSimOpts) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let bastionCalls = 0
  let homeCalls = 0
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
        case 'FindBastions':
          bump(60_000)
          state.position = { x: opts.bastionPos.x - 45, y: opts.bastionPos.y + 4, z: opts.bastionPos.z }
          setFact('bastion', true)
          setFact('bastion_position', { ...opts.bastionPos })
          break
        case 'BastionBarter': {
          bump(70_000)
          bastionCalls++
          const legs = opts.bastionApproachLegs ?? 1
          if (bastionCalls < legs && state.position) {
            // Approach closer & descend toward hoglin_stable gold (real progress)
            state.position = {
              x: Math.round((state.position.x + opts.bastionPos.x) / 2),
              y: Math.round((state.position.y + opts.bastionPos.y) / 2),
              z: Math.round((state.position.z + opts.bastionPos.z) / 2)
            }
            return { outcome: 'PARTIAL', reason: 'sealed approach leg toward bastion gold', events: [] }
          }
          state.position = { ...opts.bastionPos }
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('bastion_gold_dug', 96)
          setFact('bastion_traded', 72)
          setFact('fire_resistance_count', 2)
          setFact('fire_resistance_active', true)
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        }
        case 'ReturnHomeForSupply': {
          bump(35_000)
          homeCalls++
          const legs = opts.returnHomeLegs ?? 1
          if (homeCalls < legs && state.position) {
            // Climb out of pit & halve distance toward nether_portal_position
            state.position = {
              x: Math.round((state.position.x + opts.portalPos.x) / 2),
              y: opts.portalPos.y,
              z: Math.round((state.position.z + opts.portalPos.z) / 2)
            }
            return { outcome: 'PARTIAL', reason: 'climbed pit and moved toward portal', events: [] }
          }
          state.dimension = 'overworld'
          state.position = { x: 25, y: 64, z: 13 }
          break
        }
        case 'AcquireWood':
        case 'RecoverNetherWood':
          bump(25_000)
          state.resources.wood = 16
          state.inventory.oak_planks = 16
          break
        case 'AcquireNetherTools':
          if (opts.netherToolsUnavailable) {
            bump(30_000)
            return { outcome: 'FAILURE', reason: 'no crimson_stem/warped_stem or blackstone visible', events: [] }
          }
          bump(25_000)
          state.resources.stone_tool = 4
          state.inventory.stone_pickaxe = 4
          state.resources.iron_pick = Math.max(state.resources.iron_pick ?? 0, 1)
          state.inventory.iron_pickaxe = Math.max(state.inventory.iron_pickaxe ?? 0, 1)
          setFact('nether_pick_swings', 520)
          setFact('nether_tools_ready', true)
          break
        case 'AcquireStoneTools':
          bump(25_000)
          state.resources.stone_tool = 4
          state.inventory.stone_pickaxe = 4
          state.resources.iron_pick = Math.max(state.resources.iron_pick ?? 0, 1)
          state.inventory.iron_pickaxe = Math.max(state.inventory.iron_pickaxe ?? 0, 1)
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
          state.position = { ...opts.portalPos }
          setFact('entered_nether', true)
          setFact('food_return_seconds', 0)
          break
        case 'FindFortress':
          bump(45_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: -110, y: 60, z: 75 })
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
  return { env, state, executed, getBastionCalls: () => bastionCalls, getHomeCalls: () => homeCalls }
}

async function runDir (sim: ReturnType<typeof createExtractSimEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 45) {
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

test('W168-EXT-1: multi-leg hoglin_stable bastion approach (64 bl -> wall -> gold + barter) advances via netherStageProgress and finishes KillDragon', async () => {
  const portalPos = { x: 1, y: 74, z: 7 }
  const bastionPos = { x: 99, y: 55, z: 32 }
  const before = makeW168NetherWorld({
    pos: { x: 36, y: 65, z: 44 },
    portalPos,
    bastionPos,
    food: 6,
    pickSwings: 420,
    ironPick: 1,
    stoneTools: 3
  })
  const mid = cloneWorld(before)
  mid.position = { x: 68, y: 60, z: 38 }
  assert.equal(netherStageProgress('bastion', before, mid), true, 'closing 64->32 bl toward bastion_position must count as progress')

  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createExtractSimEnv(before, { portalPos, bastionPos, bastionApproachLegs: 2 })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.getBastionCalls(), 2, 'BastionBarter must complete across 2 approaching legs without premature backoff')
  assert.ok(sim.executed.includes('GetBlazeRods') && sim.executed.includes('LeaveNether') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W168-EXT-2: zero-pick Nether pit (w167 s1@49m: 0 picks, 289 netherrack, 92 bl) climbs out via ReturnHomeForSupply, restocks OW, and finishes KillDragon', async () => {
  const portalPos = { x: 1, y: 74, z: 7 }
  const bastionPos = { x: 99, y: 55, z: 32 }
  const pitWorld = makeW168NetherWorld({
    pos: { x: 57, y: 63, z: -65 },
    portalPos,
    bastionPos,
    food: 3,
    pickSwings: 0,
    ironPick: 0,
    stoneTools: 0,
    blocks: 289
  })
  const climbed = cloneWorld(pitWorld)
  climbed.position = { x: 29, y: 74, z: -29 }
  assert.equal(netherHomeProgress(pitWorld, climbed), true, 'climbing pit & halving distance to nether_portal_position must count as progress')

  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createExtractSimEnv(pitWorld, { portalPos, bastionPos, returnHomeLegs: 2, netherToolsUnavailable: true })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.getHomeCalls(), 2, 'multi-leg pit climb + portal return must finish without false backoff')
  assert.ok(sim.executed.includes('AcquireStoneTools') && sim.executed.includes('EnterNether'),
    `must restock tools in OW and re-enter Nether; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W168-EXT-3: Nether arrival at portal threshold dist=0 (w167 s2@51m: low picks, 0 food) exits cleanly via ReturnHomeForSupply, restocks OW, and finishes KillDragon', async () => {
  const portalPos = { x: -11, y: 47, z: -41 }
  const bastionPos = { x: 110, y: 62, z: -20 }
  const atPortal = makeW168NetherWorld({
    pos: { ...portalPos },
    portalPos,
    food: 0,
    pickSwings: 44,
    ironPick: 0,
    stoneTools: 0,
    blocks: 113
  })

  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createExtractSimEnv(atPortal, { portalPos, bastionPos, returnHomeLegs: 1, netherToolsUnavailable: true })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.getHomeCalls(), 1, 'dist=0 arrival portal must exit in 1 clean ReturnHomeForSupply call')
  assert.ok(sim.executed.includes('AcquireStoneTools') && sim.executed.includes('EnterNether') && sim.executed.includes('KillDragon'),
    `expected full restock -> re-enter -> KillDragon; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W168-EXT-4: real strategy-bridge publishes fire_resistance_active + dist=0 portal_position and exits cleanly into Overworld on ReturnHomeForSupply', async () => {
  const state = ready({ cooked_beef: 0, ender_pearl: 0, blaze_rod: 0, cobblestone: 113 })
  delete state.inventory.cooked_beef
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: -11, y: 47, z: -41 }
  state.food = 12
  state.health = 20
  state.fireResistance = true
  state.inventory.potion = 1
  const portalCalls: any[] = []

  const c = loadBridge(state, (method, p) => {
    if (method === 'recall') {
      return {
        state: {
          places: {
            'портал': { x: 16, y: -53, z: -199, dimension: 'overworld' },
            'портал (ад)': { x: -11, y: 47, z: -41, dimension: 'the_nether' }
          }
        }
      }
    }
    if (method === 'portal' && p.mode === 'enter') {
      portalCalls.push(p)
      state.dimension = 'overworld'
      state.pos = { x: 16, y: -53, z: -199 }
      return { went: true }
    }
    return {}
  })

  const obs = await c.observe()
  assert.equal(obs.facts.nether_portal?.value, true)
  assert.deepEqual({ ...(obs.facts.nether_portal_position?.value as any) }, { x: -11, y: 47, z: -41 })
  assert.equal(obs.facts.fire_resistance_active?.value, true)

  const res = await c.runStrategy('ReturnHomeForSupply', 'leaveNether')
  assert.equal(res.outcome, 'SUCCESS', `expected SUCCESS on dist=0 ReturnHomeForSupply, got ${res.outcome}`)
  assert.equal(portalCalls.length, 1, 'must invoke portal(mode=enter) directly at dist=0 without walking away')
  assert.equal(state.dimension, 'overworld', 'must arrive in Overworld')
})

'use strict'
// Wave 170 offline behavioral Nether-to-End finish & bastion-safe pearls exit simulator
// (purely behavioral, zero source-regex assertions):
// 1) w169-l25 s1@18m exact kit (9 pearls, 5x FR, 11 obsidian, fortress known): tops up final 3 pearls +
//    farms 7 blaze rods with FR -> CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon;
// 2) Real stages/end.ts pearls (campaignVm) from w169-l25 s1@21.8m inside bastion (-100,44,39) near (-94,64,3):
//    MUST exit outward via closed nether_tunnel BEFORE open explore(warped_nylium) or goto;
// 3) Real stages/end.ts pearls (campaignVm): TACTICAL interrupt during explore(warped_nylium) aborts cleanly
//    without running open attempt-1 goto(+48,+48) or throwing/poisoning pearlTrips.zero;
// 4) Full endgame handoff with w169-l25 s1 loot (14 pearls, 7 rods, 11 obsidian, 18 string, diamond_pick, 0 beds)
//    completes CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon cleanly.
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

function loadEndStage (state: any, handle: (method: string, params: any) => any, env: Record<string, string> = {}) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 1000, pickLeft: 520, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 520, armed: true, verdict: 'ок' };
    module.exports = {
      known,
      calls: testCalls,
      run: name => STAGES.find(s => s.name === name).run(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, { socket, log: () => {}, base: requireDaemon, dirname: daemon, env, globals: { testState: state, testCalls: calls }, source: process.env.CAMPAIGN_TEST_SOURCE })
  return ctx.module.exports
}

function makeW169Slot1At18m (opts: { pearls?: number, rods?: number, beds?: number } = {}): WorldState {
  const pearls = opts.pearls ?? 9
  const rods = opts.rods ?? 0
  const beds = opts.beds ?? 1
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -100, y: 44, z: 39 }
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -227, y: 76, z: -381 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -56 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(600, 'observed', 0)
  s.facts.fire_resistance_count = fact(5, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 64, z: 3 }, 'observed', 0)
  s.facts.bastion_gold_dug = fact(63, 'observed', 0)
  s.facts.bastion_traded = fact(63, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: -19, y: 53, z: 59 }, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(pearls >= 12, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 6, stone_tool: 2, iron: 7, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 5, food_points: 30, bucket: 1, water: 1, lighter: 2, obsidian: 11,
    beds, pearls, rods, powder: 0, eyes: 0, gold: 0, blocks: 128, shield: 0
  }
  s.inventory = {
    ender_pearl: pearls,
    ...(rods > 0 ? { blaze_rod: rods } : {}),
    potion: 3, splash_potion: 2, obsidian: 11, string: 18,
    iron_pickaxe: 1, diamond_pickaxe: 1, iron_sword: 2, spectral_arrow: 60,
    crafting_table: 1, cooked_mutton: 5, flint_and_steel: 2, water_bucket: 1,
    blackstone: 128, ...(beds > 0 ? { white_bed: beds } : {})
  }
  return s
}

function createEndRunSimEnv (initial: WorldState) {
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
        case 'EatFood':
          bump(2_000)
          state.hunger = 20
          break
        case 'BastionBarter':
          bump(45_000)
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = state.resources.pearls
          setFact('bastions_exhausted', true)
          break
        case 'HuntEndermen':
          bump(40_000)
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = state.resources.pearls
          break
        case 'GetBlazeRods':
          bump(50_000)
          setFact('fire_resistance_active', true)
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          bump(5_000)
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          state.inventory.ender_eye = 12
          state.inventory.ender_pearl = state.resources.pearls
          break
        case 'LeaveNether':
          bump(20_000)
          state.dimension = 'overworld'
          state.position = { x: -227, y: 76, z: -381 }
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

async function runDir (sim: ReturnType<typeof createEndRunSimEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 35) {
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

test('W170-END-1: w169-l25 s1@18m (9 pearls + 5x FR + fortress known) finishes 12+ pearls + 7 rods -> LeaveNether -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createEndRunSimEnv(makeW169Slot1At18m({ pearls: 9, rods: 0, beds: 1 }))
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('GetBlazeRods'), `must farm blaze rods with 5x FR; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('BastionBarter') || sim.executed.includes('HuntEndermen'), 'must top up remaining 3 pearls')
  assert.ok(sim.executed.includes('CraftEyes') && sim.executed.includes('LeaveNether') && sim.executed.includes('FindStronghold') && sim.executed.includes('EnterEnd') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W170-END-2: real stages/end.ts pearls exits bastion (-100,44,39 near -94,64,3) via closed nether_tunnel BEFORE open explore/goto', async () => {
  const state = ready({ ender_pearl: 9, obsidian: 11, iron_pickaxe: 1, diamond_pickaxe: 1 })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: -100, y: 44, z: 39 }

  const c = loadEndStage(state, (method, params) => {
    if (method === 'nether_tunnel') {
      // Simulate closed tunnel exiting 52 bl outward away from bastion (-94, 3)
      state.pos = { x: params.x, y: 44, z: params.z }
      return { reached: true }
    }
    if (method === 'explore') return { found: false }
    if (method === 'perceive') return { entities: [] }
    return {}
  }, { ND_EM_FAIL: '0' })

  c.known.portal = { x: -227, y: 76, z: -381 }
  c.known.bastion = { x: -94, y: 64, z: 3 }
  c.known.bastions = [{ key: 'бастион (ад)', x: -94, y: 64, z: 3, dimension: 'the_nether' }]

  await c.run('pearls')

  const tunnelIdx = c.calls.findIndex((x: any) => x.method === 'nether_tunnel')
  const exploreIdx = c.calls.findIndex((x: any) => x.method === 'explore')
  const gotoIdx = c.calls.findIndex((x: any) => x.method === 'goto')
  assert.ok(tunnelIdx >= 0, `must exit bastion via closed nether_tunnel; calls=${c.calls.map((x: any) => x.method).join(',')}`)
  assert.ok(exploreIdx < 0 || tunnelIdx < exploreIdx, 'nether_tunnel must run BEFORE open explore(warped_nylium)')
  assert.ok(gotoIdx < 0 || tunnelIdx < gotoIdx, 'nether_tunnel must run BEFORE open goto')

  const tunnelCall = c.calls[tunnelIdx]
  const distOut = Math.hypot(tunnelCall.params.x - (-94), tunnelCall.params.z - 3)
  assert.ok(distOut >= 80, `nether_tunnel target must move outward away from bastion (-94,3), got dist=${distOut.toFixed(1)}`)
})

test('W170-END-3: real stages/end.ts pearls aborts cleanly on TACTICAL interrupt during explore without open goto or poisoning pearlTrips', async () => {
  const state = ready({ ender_pearl: 9, iron_pickaxe: 1 })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: 20, y: 64, z: 120 }
  state.armor = { feet: 'golden_boots' }

  const c = loadEndStage(state, (method) => {
    if (method === 'explore') {
      return {
        rpcResult: {
          status: 'interrupted',
          state,
          detail: { found: false, stopped: 'tactical' },
          by: { type: 'tactical' },
          events: [{ type: 'tactical' }]
        }
      }
    }
    return {}
  })
  c.known.portal = { x: 0, y: 64, z: 0 }

  // Through real strategy-bridge -> stages/end.ts pearls: TACTICAL returns INTERRUPTED without open goto
  const res = await c.runStrategy('HuntEndermen', 'pearls')
  assert.equal(res.outcome, 'INTERRUPTED', `expected INTERRUPTED on tactical explore, got ${res.outcome}`)
  assert.equal(c.calls.filter((x: any) => x.method === 'goto').length, 0,
    'must NOT call open attempt-1 goto(+48,+48) after tactical interrupt')
})

test('W170-END-4: full endgame handoff with w169-l25 s1 loot (14 pearls, 7 rods, 0 beds, diamond_pick, 11 obsidian) finishes KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createEndRunSimEnv(makeW169Slot1At18m({ pearls: 14, rods: 7, beds: 0 }))
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.deepEqual(
    sim.executed.filter(s => ['CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon'].includes(s)),
    ['CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon'],
    `expected clean endgame chain; executed=${sim.executed.join(' -> ')}`
  )
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

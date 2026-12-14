'use strict'
// Wave 188 offline behavioral E2E simulator for w187-l25/slot-1@23m (9 pearls + 5 FR at fortress -> 7 rods -> LeaveNether -> KillDragon)
// (purely behavioral, zero source-regex assertions):
// 1) Exact w187-l25/slot-1@23m snapshot (ender_pearl=9, FR=5, obsidian=11, cooked_mutton=6, diamond+iron picks,
//    fortress=true at (-19,49,64), hp=20): StrategicDirector executes GetBlazeRods(7) FIRST (0 ReturnHome, FR-first)
//    -> 3-pearl top-up -> CraftEyes(12) -> LeaveNether (netherPass===true) -> FindStronghold -> EnterEnd -> KillDragon;
// 2) Resilience to transient TACTICAL interrupts during fortress(mode='spawner') / GetBlazeRods (w187-l25 s1@31..37m):
//    after 2 transient TACTICAL interrupts with 5 FR + 9 pearls held, Director retries GetBlazeRods -> finishes
//    netherPass===true -> KillDragon without abandoning to ReturnHomeForSupply;
// 3) Real strategy-bridge.ts (campaignVm) CraftEyes + LeaveNether from exact w187-l25/slot-1@23m haul + 7 rods +
//    3 top-up pearls (12 pearls, 7 rods, 11 obsidian, 5 FR) -> builds/enters exit portal -> overworld & netherPass===true;
// 4) Real strategy-bridge.ts (campaignVm) ReturnHomeForSupply failed exit returns explicit FAILURE (never false SUCCESS)
//    and clearing known.fortress immediately clears stale fortress graph fact on next observe().
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherGoalMet, netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function makeSlot1At23mFortressState (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -82, y: 45, z: 52 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -241, y: 66, z: -385 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -35, y: 65, z: -55 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(1800, 'observed', 0)
  s.facts.fire_resistance_count = fact(5, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 66, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(7, 'observed', 0)
  s.facts.bastion_traded = fact(64, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: -19, y: 49, z: 64 }, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 6, stone_tool: 0, iron: 7, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 6, food_points: 36, bucket: 2, water: 1, lighter: 7, obsidian: 11,
    beds: 4, pearls: 9, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 315, shield: 1
  }
  s.inventory = {
    flint_and_steel: 1, fire_charge: 6, iron_pickaxe: 1, diamond_pickaxe: 1,
    iron_sword: 2, cooked_mutton: 6, golden_boots: 1, obsidian: 11, string: 18,
    blackstone: 275, netherrack: 40, spectral_arrow: 60, arrow: 17, ender_pearl: 9,
    potion: 3, splash_potion: 2, iron_ingot: 7, water_bucket: 1, bucket: 1, white_bed: 4, shield: 1
  }
  return s
}

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 1800, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 1800, armed: true, verdict: 'ок' };
    module.exports = {
      known,
      graphFact,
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

function runFortressE2E (initial: WorldState, opts: { tacticalInterrupts?: number } = {}) {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(initial)
  const executed: string[] = []
  let netherPassAtExit = false
  let blazeTacLeft = opts.tacticalInterrupts ?? 0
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
        case 'GetBlazeRods':
          if (blazeTacLeft > 0) {
            blazeTacLeft--
            state.revision++
            return { outcome: 'INTERRUPTED', reason: 'tactical during fortress spawner tour', events: [{ type: 'tactical_released' }] }
          }
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'BastionBarter':
        case 'PiglinBarter':
        case 'HuntEndermen':
          state.resources.pearls = Math.max(state.resources.pearls + 3, 12)
          state.inventory.ender_pearl = state.resources.pearls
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
          state.position = { x: -241, y: 66, z: -385 }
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
    return { stopped, executed, netherPassAtExit }
  })()
}

test('W188-1: w187-l25/slot-1@23m (9 pearls + 5 FR at fortress) executes GetBlazeRods FIRST -> 3-pearl top-up -> CraftEyes -> netherPass -> KillDragon (0 ReturnHome)', async () => {
  const { stopped, executed, netherPassAtExit } = await runFortressE2E(makeSlot1At23mFortressState())

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(executed[0], 'GetBlazeRods', `with 5 FR at fortress must farm rods FIRST; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W188-2: transient TACTICAL interrupts during fortress spawner search (w187-l25 s1@31..37m) retry cleanly to 7 rods -> netherPass -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit } = await runFortressE2E(makeSlot1At23mFortressState(), { tacticalInterrupts: 2 })

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(executed.filter(s => s === 'GetBlazeRods').length, 3, `expected 2 tactical retries + 1 success; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W188-3: real strategy-bridge CraftEyes + LeaveNether from w187-l25/slot-1@23m haul + 7 rods + 3 top-up pearls satisfies netherPass === true', async () => {
  const st: any = ready({
    ender_pearl: 12,
    blaze_rod: 7,
    obsidian: 11,
    flint_and_steel: 1,
    fire_charge: 6,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    cooked_mutton: 6,
    potion: 3,
    splash_potion: 2,
    golden_boots: 1,
    shield: 1
  })
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -19, y: 53, z: 64 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: -241, y: 66, z: -385, dimension: 'overworld' },
    'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' },
    'крепость (ад)': { x: -19, y: 49, z: 64, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T02:30:00Z', places: { ...places }, deaths: [] } }
    if (method === 'remember') return { ok: true }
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
    if (method === 'portal' && (params?.mode === 'build' || params?.mode === 'enter')) {
      st.dimension = 'overworld'
      st.pos = { x: -152, y: 68, z: 512 }
      return { built: true, lit: true, went: true, entered: true }
    }
    return { ok: true }
  })

  await bridge.observe()
  await bridge.runStrategy('CraftEyes', 'eyes', {})
  assert.equal(netherGoalMet(st.inventory, 12), true)

  const leaveRes = await bridge.runStrategy('LeaveNether', 'leaveNether', {})
  const obs = await bridge.observe()
  assert.equal(leaveRes.outcome, 'SUCCESS')
  assert.equal(obs.dimension, 'overworld')
  assert.equal(
    netherPass({ dimension: st.dimension, health: st.health, deaths: 0, inventory: st.inventory, eyesNeed: 12 }),
    true
  )
})

test('W188-4: real strategy-bridge ReturnHomeForSupply returns FAILURE when still in Nether and clears stale fortress fact when known.fortress is reset', async () => {
  const st: any = ready({
    ender_pearl: 9,
    flint_and_steel: 1,
    iron_pickaxe: 1,
    golden_boots: 1
  })
  delete st.inventory.ender_eye
  delete st.inventory.obsidian
  st.dimension = 'the_nether'
  st.pos = { x: -110, y: 36, z: 28 }
  st.health = 20
  st.food = 8

  const places: Record<string, any> = {
    'портал': { x: -241, y: 66, z: -385, dimension: 'overworld' },
    'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T02:33:00Z', places: { ...places }, deaths: [] } }
    if (method === 'goto' || method === 'nether_tunnel') {
      return { rpcResult: { status: 'failed', code: 'NO_PATH', state: st, detail: { error: 'No path to the goal!' }, events: [] } }
    }
    return { ok: true }
  })

  bridge.graphFact('fortress', true)
  bridge.known.fortress = null
  const obs = await bridge.observe()
  assert.notEqual(obs.facts.fortress?.value, true, 'cleared known.fortress must clear stale fortress graph fact')

  const res = await bridge.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(res.outcome, 'FAILURE', `failed ReturnHomeForSupply still in Nether must return FAILURE, got ${JSON.stringify(res)}`)
})

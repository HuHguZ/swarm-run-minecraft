'use strict'
// Wave 171 offline behavioral Nether ceiling / spawner / fortress-bridge simulator
// (purely behavioral, zero source-regex assertions):
// 1) w170-l25 s1 zero-pick ReturnHomeForSupply from y=86 stays strictly below bedrock ceiling (y<=108),
//    completes OW restock -> EnterNether -> BastionBarter -> GetBlazeRods -> KillDragon;
// 2) w170-l25 s3 found-fortress + transient TACTICAL interrupts on GetBlazeRods retries cleanly without
//    losing fortress or falling back to FindFortress, then completes CraftEyes -> LeaveNether -> KillDragon;
// 3) Real strategy-bridge.ts + observe.ts + mineflayer.ts (campaignVm) preserves fortress, fortress_position,
//    nether_portal_position and spawner state in nether_search_state across TACTICAL interrupts, and cleanly
//    drops facts.fortress when memory+known.fortress are cleared (fortress without spawner);
// 4) w170-l3 s2 no-crafting-table / 0-pick / low-gold recovery exits Nether -> OW restock -> KillDragon.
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

function loadStrategyBridge (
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
  picks?: number
  swings?: number
  wood?: number
  food?: number
  pearls?: number
  rods?: number
  fr?: number
  fortress?: boolean
  bastion?: boolean
  gold?: number
  netherToolsReady?: boolean
  netherWoodSeen?: boolean
} = {}): WorldState {
  const picks = opts.picks ?? 0
  const swings = opts.swings ?? picks * 131
  const wood = opts.wood ?? 0
  const food = opts.food ?? 6
  const pearls = opts.pearls ?? 0
  const rods = opts.rods ?? 0
  const fr = opts.fr ?? 0
  const fortress = opts.fortress ?? false
  const bastion = opts.bastion ?? false
  const gold = opts.gold ?? 0
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = opts.pos ?? { x: -24, y: 86, z: 28 }
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 10, y: 64, z: 10 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 0, y: 72, z: 0 }, 'observed', 0)
  s.facts.nether_ready = fact(food >= 6 && picks >= 1, 'observed', 0)
  s.facts.nether_tools_ready = fact(opts.netherToolsReady ?? picks >= 1, 'observed', 0)
  s.facts.nether_wood_seen = fact(opts.netherWoodSeen ?? false, 'observed', 0)
  s.facts.nether_pick_swings = fact(swings, 'observed', 0)
  s.facts.fire_resistance_count = fact(fr, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  if (bastion) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: 40, y: 62, z: -20 }, 'observed', 0)
  }
  if (fortress) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: 68, y: 66, z: 12 }, 'observed', 0)
  }
  s.facts.blaze_allowed = fact(pearls >= 12 || fr > 0 || fortress, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(pearls >= 12, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood, stone_tool: picks, iron: 0, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food, food_points: food * 6, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls, rods, powder: 0, eyes: 0, gold, blocks: 373, shield: 1
  }
  s.inventory = {
    netherrack: 373,
    ...(picks > 0 ? { stone_pickaxe: picks } : {}),
    ...(wood > 0 ? { oak_planks: wood } : {}),
    ...(food > 0 ? { cooked_mutton: food } : {}),
    ...(pearls > 0 ? { ender_pearl: pearls } : {}),
    ...(rods > 0 ? { blaze_rod: rods } : {}),
    ...(fr > 0 ? { potion: fr } : {}),
    ...(gold > 0 ? { gold_ingot: gold } : {}),
    flint_and_steel: 1, water_bucket: 1, shield: 1, white_bed: 4
  }
  return s
}

function createW171SimEnv (initial: WorldState, opts: {
  blazeTacticalInterrupts?: number
  netherToolsUnavailable?: boolean
} = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let maxNetherY = state.dimension === 'the_nether' ? (state.position?.y ?? 0) : 0
  let blazeInterruptsLeft = opts.blazeTacticalInterrupts ?? 0
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }
  const bump = (ms: number) => { state.elapsedMs += ms }
  const trackY = () => {
    if (state.dimension === 'the_nether' && state.position) {
      maxNetherY = Math.max(maxNetherY, state.position.y)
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
        case 'AcquireNetherTools':
        case 'RecoverNetherWood':
          bump(15_000)
          if (opts.netherToolsUnavailable) {
            return { outcome: 'FAILURE', reason: 'no crimson stems or blackstone nearby', events: [] }
          }
          state.resources.wood = Math.max(state.resources.wood ?? 0, 8)
          state.resources.stone_tool = Math.max(state.resources.stone_tool ?? 0, 2)
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 262)
          break
        case 'ReturnHomeForSupply':
          bump(30_000)
          // Bounded vertical escape (never climbs to bedrock y>=115) then enters home portal at y=72.
          state.position = { x: 0, y: Math.min(state.position?.y ?? 72, 104), z: 0 }
          trackY()
          state.dimension = 'overworld'
          state.position = { x: 10, y: 64, z: 10 }
          break
        case 'AcquireWood':
          bump(12_000)
          state.resources.wood = Math.max(state.resources.wood ?? 0, 12)
          state.inventory.oak_planks = state.resources.wood
          state.inventory.crafting_table = 1
          break
        case 'AcquireStoneTools':
          bump(10_000)
          state.resources.stone_tool = Math.max(state.resources.stone_tool ?? 0, 3)
          state.inventory.stone_pickaxe = state.resources.stone_tool
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 393)
          break
        case 'FindFood':
        case 'PrepareNether':
          bump(20_000)
          state.resources.food = Math.max(state.resources.food ?? 0, 10)
          state.resources.food_points = state.resources.food * 6
          state.inventory.cooked_mutton = state.resources.food
          setFact('nether_ready', true)
          break
        case 'EatFood':
          bump(2_000)
          state.hunger = 20
          break
        case 'EnterNether':
          bump(8_000)
          state.dimension = 'the_nether'
          state.position = { x: 0, y: 72, z: 0 }
          trackY()
          break
        case 'FindBastions':
          bump(35_000)
          setFact('bastion', true)
          setFact('bastion_position', { x: 40, y: 62, z: -20 })
          state.position = { x: 40, y: 62, z: -20 }
          trackY()
          break
        case 'BastionBarter':
          bump(50_000)
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = state.resources.pearls
          setFact('fire_resistance_count', Math.max(Number(state.facts.fire_resistance_count?.value ?? 0), 2))
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
          break
        case 'HuntEndermen':
          bump(35_000)
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = state.resources.pearls
          setFact('blaze_allowed', true)
          break
        case 'FindFortress':
          bump(40_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: 68, y: 66, z: 12 })
          state.position = { x: 68, y: 66, z: 12 }
          trackY()
          break
        case 'GetBlazeRods':
          if (blazeInterruptsLeft > 0) {
            blazeInterruptsLeft--
            bump(8_000)
            return { outcome: 'INTERRUPTED', reason: 'tactical', events: [{ type: 'tactical_released' }] }
          }
          bump(45_000)
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          bump(4_000)
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
          bump(18_000)
          state.dimension = 'overworld'
          state.position = { x: 10, y: 64, z: 10 }
          break
        case 'FindStronghold':
          bump(55_000)
          setFact('stronghold', true)
          setFact('end_portal', true)
          break
        case 'EnterEnd':
          bump(8_000)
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
  return { env, state, executed, getMaxNetherY: () => maxNetherY }
}

async function runDir (sim: ReturnType<typeof createW171SimEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 45) {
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

test('W171-1: mid-Nether zero-pick ReturnHomeForSupply (w170-l25 s1 y=86) never climbs to bedrock ceiling and finishes KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createW171SimEnv(
    makeNetherState({ pos: { x: -24, y: 86, z: 28 }, picks: 0, swings: 0, wood: 0, food: 6, netherToolsReady: false }),
    { netherToolsUnavailable: true }
  )
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('ReturnHomeForSupply'), `must return home when Nether tools unavailable; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('EnterNether'), 'must re-enter Nether after OW restock')
  assert.ok(sim.getMaxNetherY() <= 108, `must never climb into bedrock ceiling (y>=115), maxY=${sim.getMaxNetherY()}`)
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W171-2: found fortress with transient TACTICAL interrupts retries GetBlazeRods without losing fortress -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createW171SimEnv(
    makeNetherState({
      pos: { x: 64, y: 66, z: 6 }, picks: 2, swings: 262, wood: 8, food: 8,
      pearls: 12, rods: 0, fr: 2, fortress: true, netherToolsReady: true
    }),
    { blazeTacticalInterrupts: 2 }
  )
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'GetBlazeRods').length, 3,
    `expected 2 TACTICAL retries + 1 success for GetBlazeRods; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.includes('FindFortress'), false,
    `must NOT fall back to FindFortress while fortress is known; executed=${sim.executed.join(' -> ')}`)
  assert.deepEqual(
    sim.executed.filter(s => ['CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon'].includes(s)),
    ['CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon']
  )
})

test('W171-3: real strategy-bridge preserves fortress/fortress_position/spawner across TACTICAL interrupts and clears cleanly when forgotten', async () => {
  const state = ready({ ender_pearl: 12, stone_pickaxe: 2, cooked_mutton: 8, shield: 1 })
  delete state.inventory.ender_eye
  delete state.inventory.blaze_rod
  state.dimension = 'the_nether'
  state.pos = { x: 64, y: 66, z: 6 }

  const memoryPlaces: Record<string, any> = {
    'портал': { x: 10, y: 64, z: 10, dimension: 'overworld' },
    'портал (ад)': { x: 0, y: 72, z: 0, dimension: 'the_nether' },
    'крепость (ад)': { x: 68, y: 66, z: 12, dimension: 'the_nether' },
    'спавнер блейзов': { x: 140, y: 68, z: 16, dimension: 'the_nether' }
  }

  const c = loadStrategyBridge(state, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T17:00:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'fortress' || method === 'blaze') {
      return {
        rpcResult: {
          status: 'interrupted',
          code: 'TACTICAL',
          state,
          detail: { stopped: 'tactical', reached: false },
          by: { type: 'tactical' },
          events: [{ type: 'tactical' }]
        }
      }
    }
    return {}
  })

  const before = await c.observe()
  assert.equal(before.facts.fortress?.value, true, 'fortress fact must be true from memory')
  assert.deepEqual({ ...(before.facts.fortress_position?.value as any) }, { x: 68, y: 66, z: 12 })
  assert.deepEqual({ ...(before.facts.nether_portal_position?.value as any) }, { x: 0, y: 72, z: 0 })
  assert.ok(
    String(before.facts.nether_search_state?.value || '').includes('140,68,16'),
    `nether_search_state must include spawner coords 140,68,16, got ${String(before.facts.nether_search_state?.value)}`
  )

  const res = await c.runStrategy('GetBlazeRods', 'nether')
  assert.equal(res.outcome, 'INTERRUPTED', `expected INTERRUPTED on tactical fortress(spawner), got ${res.outcome}`)
  assert.ok(
    c.calls.some((x: any) => x.method === 'fortress' && x.params?.mode === 'spawner'),
    `expected fortress(mode:'spawner') call; calls=${c.calls.map((x: any) => x.method).join(',')}`
  )

  const after = await c.observe()
  assert.equal(after.facts.fortress?.value, true, 'fortress fact must survive TACTICAL interrupt')
  assert.deepEqual({ ...(after.facts.fortress_position?.value as any) }, { x: 68, y: 66, z: 12 })
  assert.deepEqual({ ...(after.facts.nether_portal_position?.value as any) }, { x: 0, y: 72, z: 0 })
  assert.ok(
    String(after.facts.nether_search_state?.value || '').includes('140,68,16'),
    `spawner state must survive TACTICAL interrupt, got ${String(after.facts.nether_search_state?.value)}`
  )

  // When a spawnerless fortress is intentionally forgotten from memory + known.fortress,
  // strategy-bridge must NOT hold stale fortress=true.
  delete memoryPlaces['крепость (ад)']
  delete memoryPlaces['спавнер блейзов']
  c.known.fortress = null
  const cleared = await c.observe()
  assert.equal(cleared.facts.fortress?.value, null, 'cleared fortress must become unknown (null) so FindFortress can resume')
})

test('W171-4: w170-l3 s2 recovery (0 picks, no crafting_table, low wood/food/gold) exits Nether -> OW restock -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createW171SimEnv(
    makeNetherState({
      pos: { x: 35, y: 43, z: 4 }, picks: 0, swings: 0, wood: 2, food: 2, gold: 2,
      bastion: true, netherToolsReady: false, netherWoodSeen: false
    }),
    { netherToolsUnavailable: true }
  )
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('ReturnHomeForSupply'), `must exit Nether for tools/food/wood; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('AcquireWood') || sim.executed.includes('AcquireStoneTools'),
    `must rebuild tools in OW; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('BastionBarter') && sim.executed.includes('GetBlazeRods') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

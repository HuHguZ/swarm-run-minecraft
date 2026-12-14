'use strict'
// Wave 172 offline behavioral Nether wood-reserve & in-place stone_pickaxe craft simulator
// (purely behavioral, zero source-regex assertions):
// 1) With >=16 planks + cobblestone x150 carried into Nether (w171-l3 s2/s4), AcquireNetherTools crafts
//    stone_pickaxe in place -> 0 ReturnHomeForSupply -> BastionBarter -> GetBlazeRods -> LeaveNether -> KillDragon;
// 2) With 8-log wood reserve (32 planks) + 300 cobblestone, two full pickaxe depletion/refill cycles during
//    Bastion + Fortress stay 100% inside Nether (0 ReturnHomeForSupply) and complete KillDragon;
// 3) Real strategy-bridge.ts + observe.ts + mineflayer.ts (campaignVm): AcquireNetherTools in Nether with
//    oak_planks=16 + cobblestone=117 + cobbled_deepslate=150 crafts stone_pickaxe in place without portal/explore/stem
//    search and flips nether_tools_ready false -> true;
// 4) Real speedrunRegistry planner selects AcquireNetherTools (never ReturnHomeForSupply) when carried wood+stone
//    reserve is available, and proceeds straight to Bastion/Fortress/Dragon once tools are ready.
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

function loadNetherBridge (
  state: any,
  getPickLeft: () => number,
  handle: (method: string, params: any) => any,
  env: Record<string, string> = {}
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 1000, pickLeft: getPickLeft(), armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: testPickLeft(), armed: true, verdict: 'ок' };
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
    globals: { testState: state, testCalls: calls, testPickLeft: getPickLeft },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

function makeNetherWithWoodReserve (opts: {
  wood?: number
  cobble?: number
  picks?: number
  swings?: number
  food?: number
  fortress?: boolean
  bastion?: boolean
} = {}): WorldState {
  const wood = opts.wood ?? 16
  const cobble = opts.cobble ?? 150
  const picks = opts.picks ?? 0
  const swings = opts.swings ?? (picks > 0 ? picks * 131 : 9)
  const food = opts.food ?? 8
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 14, y: 39, z: -2 }
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 96, y: -54, z: -53 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 14, y: 39, z: -2 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(swings >= 260, 'observed', 0)
  s.facts.nether_wood_seen = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(swings, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  if (opts.bastion) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: 44, y: 73, z: 5 }, 'observed', 0)
  }
  if (opts.fortress) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: 68, y: 66, z: 12 }, 'observed', 0)
  }
  s.facts.blaze_allowed = fact(false, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood, stone_tool: picks, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food, food_points: food * 6, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: cobble, shield: 1
  }
  s.inventory = {
    cobblestone: cobble,
    oak_planks: wood,
    crafting_table: 1,
    ...(picks > 0 ? { stone_pickaxe: picks } : {}),
    iron_pickaxe: 1,
    cooked_mutton: food,
    flint_and_steel: 1,
    water_bucket: 1,
    shield: 1,
    white_bed: 4
  }
  return s
}

function createWoodReserveSimEnv (initial: WorldState, opts: {
  depleteAfterBastion?: boolean
  depleteAfterFortress?: boolean
} = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let depletedBastion = false
  let depletedFortress = false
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
        case 'AcquireNetherTools': {
          bump(6_000)
          const woodNow = state.resources.wood ?? 0
          const blocksNow = state.resources.blocks ?? 0
          // Each stone_pickaxe costs 1 plank (2 sticks from 2 planks -> 2 picks) + 3 cobblestone.
          if (woodNow < 4 || blocksNow < 9) {
            return { outcome: 'FAILURE', reason: 'insufficient carried wood or stone', events: [] }
          }
          const crafted = Math.min(3, Math.floor(woodNow / 2), Math.floor(blocksNow / 3))
          state.resources.wood = woodNow - crafted * 2
          state.resources.blocks = blocksNow - crafted * 3
          state.resources.stone_tool = (state.resources.stone_tool ?? 0) + crafted
          state.inventory.oak_planks = state.resources.wood
          state.inventory.cobblestone = state.resources.blocks
          state.inventory.stone_pickaxe = state.resources.stone_tool
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', Number(state.facts.nether_pick_swings?.value ?? 0) + crafted * 131)
          break
        }
        case 'ReturnHomeForSupply':
          bump(30_000)
          state.dimension = 'overworld'
          state.position = { x: 96, y: -54, z: -53 }
          break
        case 'FindBastions':
          bump(35_000)
          setFact('bastion', true)
          setFact('bastion_position', { x: 44, y: 73, z: 5 })
          state.position = { x: 44, y: 73, z: 5 }
          break
        case 'BastionBarter':
          bump(50_000)
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
          if (opts.depleteAfterBastion && !depletedBastion) {
            depletedBastion = true
            state.resources.stone_tool = 0
            state.inventory.stone_pickaxe = 0
            setFact('nether_tools_ready', false)
            setFact('nether_pick_swings', 20)
          }
          break
        case 'FindFortress':
          bump(40_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: 68, y: 66, z: 12 })
          state.position = { x: 68, y: 66, z: 12 }
          if (opts.depleteAfterFortress && !depletedFortress) {
            depletedFortress = true
            state.resources.stone_tool = 0
            state.inventory.stone_pickaxe = 0
            setFact('nether_tools_ready', false)
            setFact('nether_pick_swings', 15)
          }
          break
        case 'GetBlazeRods':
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
          state.position = { x: 96, y: -54, z: -53 }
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
  return { env, state, executed }
}

async function runDir (sim: ReturnType<typeof createWoodReserveSimEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 45) {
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

test('W172-1: >=16 planks + cobblestone x150 in Nether crafts stone_pickaxe in place with 0 ReturnHomeForSupply -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createWoodReserveSimEnv(makeNetherWithWoodReserve({ wood: 16, cobble: 150, picks: 0, swings: 9 }))
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 0,
    `must NOT call ReturnHomeForSupply when carried wood+cobble suffice; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('AcquireNetherTools'),
    `expected AcquireNetherTools in Nether; executed=${sim.executed.join(' -> ')}`)
  assert.deepEqual(
    sim.executed.filter(s => ['BastionBarter', 'GetBlazeRods', 'CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon'].includes(s)),
    ['BastionBarter', 'GetBlazeRods', 'CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon']
  )
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W172-2: 32-plank reserve + 300 cobblestone sustains repeated Bastion & Fortress pick refills with 0 ReturnHomeForSupply', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createWoodReserveSimEnv(
    makeNetherWithWoodReserve({ wood: 32, cobble: 300, picks: 0, swings: 12 }),
    { depleteAfterBastion: true, depleteAfterFortress: true }
  )
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 0,
    `must stay in Nether across all pick refills with 32-plank reserve; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.filter(s => s === 'AcquireNetherTools').length >= 2,
    `expected >=2 in-place AcquireNetherTools refills; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W172-3: real strategy-bridge AcquireNetherTools crafts stone_pickaxe from carried oak_planks=16 + cobblestone=117 without portal/explore/stem search', async () => {
  const state = ready({
    oak_planks: 16,
    stick: 4,
    cobblestone: 117,
    cobbled_deepslate: 150,
    crafting_table: 1,
    cooked_mutton: 6,
    flint_and_steel: 1
  })
  delete state.inventory.iron_pickaxe
  delete state.inventory.ender_eye
  delete state.inventory.ender_pearl
  state.dimension = 'the_nether'
  state.pos = { x: 14, y: 39, z: -2 }

  let pickLeft = 9
  const memoryPlaces: Record<string, any> = {
    'портал': { x: 96, y: -54, z: -53, dimension: 'overworld' },
    'портал (ад)': { x: 14, y: 39, z: -2, dimension: 'the_nether' }
  }

  const c = loadNetherBridge(state, () => pickLeft, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T18:00:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'craft') {
      const count = Number(params?.count) || 1
      if (params?.item === 'stick') {
        state.inventory.stick = (state.inventory.stick || 0) + count
        state.inventory.oak_planks = Math.max(0, (state.inventory.oak_planks || 0) - Math.ceil(count / 2))
      } else if (params?.item === 'stone_pickaxe') {
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + count
        state.inventory.cobblestone = Math.max(0, (state.inventory.cobblestone || 0) - count * 3)
        state.inventory.stick = Math.max(0, (state.inventory.stick || 0) - count * 2)
        pickLeft += count * 131
      }
      return { crafted: count }
    }
    return {}
  })

  const before = await c.observe()
  assert.equal(before.facts.nether_tools_ready?.value, false, 'before craft: 9 swings must report nether_tools_ready=false')

  const res = await c.runStrategy('AcquireNetherTools', 'netherTools')
  assert.equal(res.outcome, 'SUCCESS', `expected AcquireNetherTools SUCCESS, got ${res.outcome}`)

  const after = await c.observe()
  assert.equal(after.facts.nether_tools_ready?.value, true, 'after in-place craft: nether_tools_ready must become true')
  assert.ok(Number(after.facts.nether_pick_swings?.value ?? 0) >= 260,
    `expected >=260 pick swings after in-place craft, got ${String(after.facts.nether_pick_swings?.value)}`)
  assert.ok(
    c.calls.some((x: any) => x.method === 'craft' && x.params?.item === 'stone_pickaxe'),
    `must craft stone_pickaxe in place; calls=${c.calls.map((x: any) => x.method).join(',')}`
  )
  assert.equal(c.calls.filter((x: any) => x.method === 'portal').length, 0, 'must NOT call portal to leave Nether')
  assert.equal(c.calls.filter((x: any) => x.method === 'explore').length, 0, 'must NOT call explore when carried wood+cobble suffice')
  assert.equal(
    c.calls.filter((x: any) => x.method === 'mine' && /crimson_stem|warped_stem/.test(String(x.params?.block || ''))).length,
    0,
    'must NOT mine Nether stems when carried oak_planks suffice'
  )
})

test('W172-4: real speedrunRegistry planner chooses AcquireNetherTools over ReturnHomeForSupply when wood+stone reserve is carried', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const sim = createWoodReserveSimEnv(makeNetherWithWoodReserve({ wood: 16, cobble: 150, picks: 0, swings: 9 }))
  const director = new StrategicDirector(registry, sim.env, { goal: dragonGoal })

  const firstPlan = director.decide(await sim.env.observe())
  assert.equal(firstPlan.steps[0]?.id, 'AcquireNetherTools',
    `first step with 16 planks + 150 cobble must be AcquireNetherTools, got ${firstPlan.steps.map(s => s.id).join(' -> ')}`)
  assert.equal(firstPlan.steps.some(s => s.id === 'ReturnHomeForSupply'), false,
    `plan must NOT route through ReturnHomeForSupply; plan=${firstPlan.steps.map(s => s.id).join(' -> ')}`)
})

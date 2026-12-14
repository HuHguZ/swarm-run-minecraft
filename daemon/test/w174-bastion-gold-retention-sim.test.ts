'use strict'
// Wave 174 offline behavioral Bastion gold-retention & Blaze partial-rod recovery simulator
// (purely behavioral, zero source-regex assertions):
// 1) Fast Nether entry with 6+ food & wood reserve reaches bastion, harvests 8 gold blocks (72 ingots),
//    trades via PiglinBarter -> 14 pearls + 2 FR -> FindFortress -> GetBlazeRods -> LeaveNether -> KillDragon
//    with 0 ReturnHomeForSupply;
// 2) Real strategy-bridge.ts (campaignVm): after bastion mines 8 gold_block (w163-l3 s1 pattern),
//    observe() preserves gold=72 + bastion=true, and PiglinBarter unpacks all 8 gold_block -> 72 gold_ingot,
//    drains via pearls(mode:'seek') to 14 pearls + 2 FR, and unlocks blaze_allowed;
// 3) Real strategy-bridge.ts (campaignVm): single dry BastionBarter ('до бастиона не дошёл: 71 блоков')
//    preserves facts.bastion=true, bastion_position, and fortress=true without corrupting graph facts;
// 4) w173-l25 s3 partial blaze_rod retention without FR: at hp=14 with blaze_rod=1, StrategicDirector
//    runs Heal BEFORE resuming GetBlazeRods -> finishes 7 rods -> LeaveNether -> KillDragon.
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
    env: { ND_BARTER_SEEK: '1', ND_NE_RECOVER: '1', ...env },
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
  gold?: number
  bastion?: boolean
  fortress?: boolean
  bastionsExhausted?: boolean
} = {}): WorldState {
  const food = opts.food ?? 8
  const pearls = opts.pearls ?? 0
  const rods = opts.rods ?? 0
  const fr = opts.fr ?? 0
  const gold = opts.gold ?? 0
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = opts.pos ?? { x: 118, y: 64, z: 30 }
  s.health = opts.health ?? 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 26, y: 64, z: 14 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 1, y: 74, z: 7 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(393, 'observed', 0)
  s.facts.fire_resistance_count = fact(fr, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  if (opts.bastion) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: 137, y: 72, z: 37 }, 'observed', 0)
  }
  if (opts.fortress) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: 85, y: 75, z: 16 }, 'observed', 0)
  }
  s.facts.blaze_allowed = fact(pearls >= 12 || fr > 0 || opts.bastionsExhausted === true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(opts.bastionsExhausted ?? pearls >= 12, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 24, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food, food_points: food * 6, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls, rods, powder: 0, eyes: 0, gold, blocks: 120, shield: 1
  }
  s.inventory = {
    cobblestone: 120, oak_planks: 24, crafting_table: 1,
    stone_pickaxe: 3, iron_pickaxe: 1, cooked_mutton: food,
    flint_and_steel: 1, water_bucket: 1, shield: 1, white_bed: 4,
    ...(pearls > 0 ? { ender_pearl: pearls } : {}),
    ...(rods > 0 ? { blaze_rod: rods } : {}),
    ...(gold > 0 ? { gold_ingot: gold } : {})
  }
  return s
}

test('W174-1: fast Nether entry with 8 food + wood reserve harvests 8 gold blocks -> PiglinBarter -> 7 rods -> KillDragon (0 ReturnHome)', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeNetherState({ bastion: true, food: 8 }))
  const executed: string[] = []
  let maxGoldHarvested = 0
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
          // Approaches bastion within <=20 bl and harvests 8 gold blocks (72 ingots) before Brute stops on-site barter
          state.position = { x: 136, y: 55, z: 40 }
          state.resources.gold = 72
          state.inventory.gold_block = 8
          maxGoldHarvested = Math.max(maxGoldHarvested, 72)
          break
        case 'PiglinBarter':
          state.resources.gold = 0
          state.inventory.gold_block = 0
          state.inventory.gold_ingot = 0
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: 85, y: 75, z: 16 })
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
          state.position = { x: 26, y: 64, z: 14 }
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

  const decisions: DecisionRecord[] = []
  const director = new StrategicDirector(registry, env, { goal: dragonGoal, record: d => decisions.push(d) })
  let stopped: string | undefined
  for (let i = 0; i < 40; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false,
    `must NOT call ReturnHomeForSupply with 8 food + 24 planks; executed=${executed.join(' -> ')}`)
  assert.ok(maxGoldHarvested >= 63, `expected >=63 ingots harvested from bastion, got ${maxGoldHarvested}`)
  assert.ok(executed.includes('BastionBarter') && executed.includes('PiglinBarter'),
    `expected BastionBarter -> PiglinBarter handoff; executed=${executed.join(' -> ')}`)
  assert.equal(state.facts.dragon_dead?.value, true)
})

test('W174-2: real strategy-bridge unpacks 8 harvested gold_block -> 72 gold_ingot in PiglinBarter and unlocks blaze_allowed', async () => {
  const state = ready({ gold_block: 8, stone_pickaxe: 3, iron_pickaxe: 1, cooked_mutton: 8 })
  delete state.inventory.ender_eye
  delete state.inventory.ender_pearl
  state.dimension = 'the_nether'
  state.pos = { x: 136, y: 42, z: 40 }

  const memoryPlaces: Record<string, any> = {
    'портал': { x: 26, y: 64, z: 14, dimension: 'overworld' },
    'портал (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' },
    'бастион (ад)': { x: 137, y: 72, z: 37, dimension: 'the_nether' }
  }

  const c = loadStrategyBridge(state, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T19:00:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'craft' && params?.item === 'gold_ingot') {
      const blocks = state.inventory.gold_block || 0
      const ingots = Math.min(Number(params.count) || blocks * 9, blocks * 9)
      state.inventory.gold_block = Math.max(0, blocks - Math.ceil(ingots / 9))
      state.inventory.gold_ingot = (state.inventory.gold_ingot || 0) + ingots
      return { crafted: ingots }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      const spent = state.inventory.gold_ingot || 0
      state.inventory.gold_ingot = 0
      state.inventory.ender_pearl = (state.inventory.ender_pearl || 0) + 14
      state.inventory.potion = (state.inventory.potion || 0) + 2
      return { spent, pearls: 14 }
    }
    return {}
  })

  const before = await c.observe()
  assert.equal(before.resources.gold, 72, '8 gold_block must observe as 72 gold')
  assert.equal(before.facts.bastion?.value, true)
  assert.equal(before.facts.bastions_exhausted?.value, false)

  const res = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(res.outcome, 'SUCCESS', `expected PiglinBarter SUCCESS, got ${res.outcome}`)

  const craftCall = c.calls.find((x: any) => x.method === 'craft' && x.params?.item === 'gold_ingot')
  assert.ok(craftCall, 'PiglinBarter must unpack carried gold_block into gold_ingot')
  assert.equal(craftCall.params.count, 72, 'must unpack all 8 gold_block (72 ingots) in one craft')

  const after = await c.observe()
  assert.equal(after.resources.pearls, 14)
  assert.equal(after.facts.blaze_allowed?.value, true, 'after reaching 14 pearls, blaze_allowed must unlock')
})

test('W174-3: real strategy-bridge preserves bastion, bastion_position and fortress facts after dry BastionBarter distance stop', async () => {
  const state = ready({ stone_pickaxe: 2, iron_pickaxe: 1, cooked_mutton: 6 })
  delete state.inventory.ender_eye
  delete state.inventory.ender_pearl
  state.dimension = 'the_nether'
  state.pos = { x: -25, y: 63, z: 28 }

  const memoryPlaces: Record<string, any> = {
    'портал': { x: -234, y: 70, z: -382, dimension: 'overworld' },
    'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 63, z: 40, dimension: 'the_nether' },
    'крепость (ад)': { x: -19, y: 53, z: 59, dimension: 'the_nether' }
  }

  const c = loadStrategyBridge(state, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T19:00:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'nether_tunnel') return { reached: false, stopped: 'на открытом: ни вниз, ни в стену' }
    if (method === 'dig_down') return { stopped: 'под ступенькой пусто' }
    if (method === 'bastion') return { goldBlocks: 0, ingotsTraded: 0, stopped: 'до бастиона не дошёл: 71 блоков' }
    return {}
  })

  const before = await c.observe()
  assert.equal(before.facts.bastion?.value, true)
  assert.deepEqual({ ...(before.facts.bastion_position?.value as any) }, { x: -94, y: 63, z: 40 })
  assert.equal(before.facts.fortress?.value, true)

  await c.runStrategy('BastionBarter', 'bastion')

  const after = await c.observe()
  assert.equal(after.facts.bastion?.value, true, 'single dry distance stop must NOT wipe bastion fact')
  assert.deepEqual({ ...(after.facts.bastion_position?.value as any) }, { x: -94, y: 63, z: 40 })
  assert.equal(after.facts.fortress?.value, true, 'fortress fact must remain untouched')
})

test('W174-4: w173-l25 s3 partial blaze_rod retention without FR heals at hp=14 BEFORE resuming GetBlazeRods -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeNetherState({
    pos: { x: 85, y: 75, z: 16 }, health: 14, food: 8, pearls: 12, rods: 1, fr: 0,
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
      state.elapsedMs += 15_000
      switch (id) {
        case 'Heal':
          state.health = 20
          state.resources.food = Math.max(0, (state.resources.food ?? 0) - 1)
          break
        case 'GetBlazeRods':
          assert.ok(state.health >= 18, `must heal before resuming no-FR blaze fight, got hp=${state.health}`)
          // Keeps the 1 existing blaze_rod and farms 6 more -> 7 total
          state.resources.rods = (state.resources.rods ?? 0) + 6
          state.inventory.blaze_rod = state.resources.rods
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: 26, y: 64, z: 14 }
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
  const iHeal = executed.indexOf('Heal')
  const iRods = executed.indexOf('GetBlazeRods')
  assert.ok(iHeal >= 0 && iRods > iHeal, `Heal must run BEFORE GetBlazeRods at hp=14 without FR; executed=${executed.join(' -> ')}`)
  assert.equal(state.facts.dragon_dead?.value, true)
})

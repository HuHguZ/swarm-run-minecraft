'use strict'
// Wave 160 offline behavioral Nether-flow & post-cast simulator (zero source-regex assertions):
// Exercises real speedrunRegistry + StrategicDirector + plan + dragonGoal on the exact w159-l3-fullrun
// failure modes from slot-3 and slot-4:
// 1) Post-cast (10/10 portal at y=-54 with ND_OW_KIT_PICK=1): even if MineBastionIron finds partial iron
//    then hits dry deepslate (or is skipped by cost model), the bot does NOT stall 57 min in MineBastionIron —
//    it cleanly falls through to EnterNether (<15 min) and finishes through KillDragon;
// 2) Post-cast with depleted wood/sticks (or ND_OW_KIT_PICK=0): immediately enters Nether on tick 1 with 0 MineBastionIron calls;
// 3) Stalled bastion search (FindBastions exhausted) or stalled bastion approach/barter (BastionBarter dry at known bastion)
//    does NOT block GetBlazeRods at a discovered fortress, pivoting cleanly to GetBlazeRods -> HuntEndermen -> CraftEyes -> LeaveNether -> KillDragon;
// 4) Stalled PiglinBarter with carried gold >= 8 does NOT livelock with BastionBarter, completing GetBlazeRods + HuntEndermen -> KillDragon;
// 5) Post-ReturnHomeForSupply OW resupply (slot-3 @63m inventory: crimson_planks=100, stick=7, stone_tool=0, fortress=true, bastions_exhausted=true)
//    cleanly executes AcquireStoneTools -> EnterNether -> GetBlazeRods -> ... -> KillDragon without stall.
import test = require('node:test')
import assert = require('node:assert/strict')
import { StrategicDirector, plan, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'

function makeBaseWorld (): WorldState {
  const s = emptyWorld()
  s.position = { x: 423, y: -54, z: -33 }
  s.dimension = 'overworld'
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.deep_lava_pick_swings = fact(390, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_wood_seen = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(390, 'observed', 0)
  s.facts.fortress_explored = fact(0, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(0, 'observed', 0)
  s.facts.bastion_traded = fact(0, 'observed', 0)
  s.facts.barter_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(false, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_chest_tools_ready = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  return s
}

interface FlowSimOpts {
  /** Number of MineBastionIron calls that yield 1 raw_iron before going dry (0 = immediately dry). */
  mineBastionIronPartialCalls?: number
  /** Force FindBastions to fail & exhaust bastion search. */
  failFindBastions?: boolean
  /** Force BastionBarter to fail/stall (0 gold dug, 0 pearls traded). */
  failBastionBarter?: boolean
  /** When BastionBarter fails, also mark bastions_exhausted=true & blaze_allowed=true (simulates stage dry-out). */
  exhaustBastionOnBarterFail?: boolean
  /** Force PiglinBarter to fail/stall (0 ingots traded). */
  failPiglinBarter?: boolean
  /** Simulated ms spent per MineBastionIron call. */
  mineBastionIronDurationMs?: number
}

function createFlowSimEnv (initial: WorldState, opts: FlowSimOpts = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let mineBastionIronCalls = 0
  let enteredNetherAtMs: number | null = null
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
        case 'MineBastionIron': {
          mineBastionIronCalls++
          bump(opts.mineBastionIronDurationMs ?? 120_000)
          const partialBudget = opts.mineBastionIronPartialCalls ?? 0
          if (mineBastionIronCalls <= partialBudget) {
            // Partial progress (e.g. slot-4 @67m: dug 1-2 iron at y=-54, still < 3)
            state.resources.iron = (state.resources.iron ?? 0) + 1
            state.inventory.iron_ingot = (state.inventory.iron_ingot ?? 0) + 1
            return { outcome: 'PARTIAL', reason: 'partial iron at y=-54', events: [] }
          }
          // Dry deepslate: no further iron found
          return { outcome: 'FAILURE', reason: 'no visible iron_ore at y=-54', events: [] }
        }
        case 'AcquireWood':
        case 'RecoverNetherWood':
          bump(20_000)
          state.resources.wood = Math.max(state.resources.wood ?? 0, 16)
          state.inventory.oak_planks = Math.max(state.inventory.oak_planks ?? 0, 16)
          break
        case 'AcquireStoneTools':
          bump(25_000)
          state.resources.stone_tool = 2
          state.resources.blocks = Math.max(state.resources.blocks ?? 0, 48)
          state.inventory.stone_pickaxe = 2
          setFact('nether_pick_swings', 262)
          setFact('nether_tools_ready', true)
          break
        case 'FindFood':
          bump(25_000)
          state.resources.food = Math.max(state.resources.food ?? 0, 10)
          state.resources.food_points = Math.max(state.resources.food_points ?? 0, 60)
          state.hunger = 20
          state.inventory.cooked_beef = Math.max(state.inventory.cooked_beef ?? 0, 10)
          break
        case 'EatFood':
          bump(3_000)
          state.hunger = 20
          break
        case 'PrepareNether':
          bump(20_000)
          setFact('nether_ready', true)
          state.resources.food = Math.max(state.resources.food ?? 0, 8)
          state.resources.food_points = Math.max(state.resources.food_points ?? 0, 48)
          break
        case 'EnterNether':
          bump(15_000)
          state.dimension = 'the_nether'
          state.position = { x: 52, y: 64, z: -4 }
          setFact('entered_nether', true)
          setFact('nether_portal', true)
          setFact('nether_portal_position', { x: 52, y: 64, z: -4 })
          setFact('food_return_seconds', 0)
          if (enteredNetherAtMs === null) enteredNetherAtMs = state.elapsedMs
          break
        case 'AcquireNetherTools':
          bump(25_000)
          state.resources.stone_tool = Math.max(state.resources.stone_tool ?? 0, 2)
          state.inventory.stone_pickaxe = Math.max(state.inventory.stone_pickaxe ?? 0, 2)
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 262)
          break
        case 'FindBastions':
          bump(45_000)
          if (opts.failFindBastions) {
            setFact('bastion', false)
            setFact('bastions_exhausted', true)
            setFact('blaze_allowed', true)
            return { outcome: 'FAILURE', reason: 'bastion search exhausted', events: [] }
          }
          setFact('bastion', true)
          setFact('bastion_position', { x: 86, y: 35, z: 28 })
          break
        case 'BastionBarter':
          bump(60_000)
          if (opts.failBastionBarter) {
            if (opts.exhaustBastionOnBarterFail) {
              setFact('bastions_exhausted', true)
              setFact('blaze_allowed', true)
            }
            return { outcome: 'FAILURE', reason: 'barterRetry: no gold/trades progressed', events: [] }
          }
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 1)
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        case 'PiglinBarter':
          bump(45_000)
          if (opts.failPiglinBarter) {
            setFact('barter_exhausted', true)
            setFact('blaze_allowed', true)
            return { outcome: 'FAILURE', reason: 'barter stall: 0 ingots traded', events: [] }
          }
          state.resources.gold = Math.max(0, (state.resources.gold ?? 0) - 16)
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('blaze_allowed', true)
          break
        case 'HuntEndermen':
          bump(45_000)
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = Math.max(state.inventory.ender_pearl ?? 0, 14)
          break
        case 'FindFortress':
          bump(40_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: 120, y: 64, z: -80 })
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
          state.position = { x: 423, y: 64, z: -33 }
          break
        case 'FindStronghold':
          bump(45_000)
          setFact('stronghold', true)
          setFact('end_portal', true)
          break
        case 'PrepareEnd':
          bump(20_000)
          setFact('end_ready', true)
          break
        case 'EnterEnd':
          bump(10_000)
          state.dimension = 'the_end'
          state.position = { x: 100, y: 49, z: 0 }
          break
        case 'KillDragon':
          bump(30_000)
          setFact('dragon_dead', true)
          break
        default:
          return { outcome: 'FAILURE', reason: `unhandled ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }
  return {
    env,
    state,
    executed,
    getMineBastionIronCalls: () => mineBastionIronCalls,
    getEnteredNetherAtMs: () => enteredNetherAtMs
  }
}

async function runToGoal (
  sim: ReturnType<typeof createFlowSimEnv>,
  registry: ReturnType<typeof speedrunRegistry>,
  maxTicks = 40
) {
  const decisions: DecisionRecord[] = []
  const director = new StrategicDirector(registry, sim.env, {
    goal: dragonGoal,
    record: d => decisions.push(d)
  })
  let stopped: string | undefined
  for (let i = 0; i < maxTicks; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  return { last: stopped, decisions }
}

test('W160-SIM-1: post-cast 10/10 portal at y=-54 with ND_OW_KIT_PICK=1 does NOT stall 57 min in MineBastionIron', async () => {
  const prev = process.env.ND_OW_KIT_PICK
  process.env.ND_OW_KIT_PICK = '1'
  try {
    const registry = speedrunRegistry({ eyes: 12, beds: 4, deepLava: true })
    const start = makeBaseWorld()
    // Exact w159 slot-4 @65m post-cast snapshot at y=-54
    start.facts.portal = fact(true, 'observed', 0)
    start.facts.portal_position = fact({ x: 423, y: -54, z: -33 }, 'observed', 0)
    start.facts.nether_ready = fact(true, 'observed', 0)
    start.resources = {
      wood: 2, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
      food: 15, food_points: 34, bucket: 1, water: 1, lighter: 1, obsidian: 0,
      beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 519, shield: 0
    }
    start.inventory = {
      stone_pickaxe: 3, crafting_table: 1, stick: 5, jungle_planks: 2,
      water_bucket: 1, flint_and_steel: 1, melon_slice: 14, cooked_chicken: 1, cobbled_deepslate: 519
    }

    // Even when 1 call finds partial iron and subsequent calls hit dry deepslate,
    // director must back off MineBastionIron and enter Nether well under 15 min (not 57 min).
    const sim = createFlowSimEnv(start, {
      mineBastionIronPartialCalls: 1,
      mineBastionIronDurationMs: 120_000
    })
    const { last } = await runToGoal(sim, registry, 40)

    assert.equal(last, 'goal', `expected goal, got ${last}; executed=${sim.executed.join(' -> ')}`)
    assert.ok(sim.executed.includes('EnterNether'), 'must enter Nether after cast 10/10')
    assert.ok(
      sim.getMineBastionIronCalls() <= 3,
      `MineBastionIron must not loop endlessly (got ${sim.getMineBastionIronCalls()} calls)`
    )
    const enterMs = sim.getEnteredNetherAtMs()
    assert.ok(enterMs !== null && enterMs < 15 * 60_000, `EnterNether must happen <15m after cast (got ${enterMs} ms)`)
    assert.equal(sim.state.facts.dragon_dead?.value, true)
  } finally {
    if (prev === undefined) delete process.env.ND_OW_KIT_PICK
    else process.env.ND_OW_KIT_PICK = prev
  }
})

test('W160-SIM-2: post-cast 10/10 portal without surplus wood/sticks enters Nether immediately on tick 1', async () => {
  const prev = process.env.ND_OW_KIT_PICK
  process.env.ND_OW_KIT_PICK = '1'
  try {
    const registry = speedrunRegistry({ eyes: 12, beds: 4, deepLava: true })
    const start = makeBaseWorld()
    start.facts.portal = fact(true, 'observed', 0)
    start.facts.portal_position = fact({ x: 423, y: -54, z: -33 }, 'observed', 0)
    start.facts.nether_ready = fact(true, 'observed', 0)
    start.resources = {
      wood: 0, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
      food: 10, food_points: 30, bucket: 1, water: 1, lighter: 1, obsidian: 0,
      beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 256, shield: 0
    }
    start.inventory = {
      stone_pickaxe: 3, crafting_table: 1, stick: 1,
      water_bucket: 1, flint_and_steel: 1, melon_slice: 10, cobbled_deepslate: 256
    }

    const sim = createFlowSimEnv(start)
    const { last } = await runToGoal(sim, registry, 40)

    assert.equal(last, 'goal', `expected goal, got ${last}; executed=${sim.executed.join(' -> ')}`)
    assert.equal(sim.executed[0], 'EnterNether', `expected EnterNether first, got ${sim.executed[0]}`)
    assert.equal(sim.getMineBastionIronCalls(), 0, 'must not call MineBastionIron without sticks/wood')
    assert.equal(sim.state.facts.dragon_dead?.value, true)
  } finally {
    if (prev === undefined) delete process.env.ND_OW_KIT_PICK
    else process.env.ND_OW_KIT_PICK = prev
  }
})

test('W160-SIM-3: exhausted FindBastions in Nether does NOT block GetBlazeRods at a found fortress or End exit', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = makeBaseWorld()
  start.dimension = 'the_nether'
  start.position = { x: 43, y: 69, z: -27 }
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.entered_nether = fact(true, 'observed', 0)
  start.facts.nether_portal = fact(true, 'observed', 0)
  start.facts.nether_portal_position = fact({ x: 43, y: 69, z: -27 }, 'observed', 0)
  start.facts.fortress = fact(true, 'observed', 0)
  start.facts.fortress_position = fact({ x: 110, y: 64, z: -60 }, 'observed', 0)
  // bastion unknown -> FindBastions will fail and exhaust search
  start.resources = {
    wood: 16, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 10, food_points: 60, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 128, shield: 1
  }
  start.inventory = {
    stone_pickaxe: 2, iron_pickaxe: 1, crafting_table: 1, stick: 8, oak_planks: 16,
    cooked_beef: 10, netherrack: 128, shield: 1
  }

  const sim = createFlowSimEnv(start, { failFindBastions: true })
  const { last } = await runToGoal(sim, registry, 35)

  assert.equal(last, 'goal', `expected goal, got ${last}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('GetBlazeRods'), 'must execute GetBlazeRods at found fortress')
  assert.ok(sim.executed.includes('HuntEndermen'), 'must pivot to HuntEndermen when bastions are exhausted')
  assert.ok(sim.executed.includes('LeaveNether'), 'must leave Nether after crafting eyes')
  assert.ok(sim.executed.includes('EnterEnd'), 'must enter End')
  assert.equal(sim.executed.filter(s => s === 'FindBastions').length, 1, 'FindBastions must not loop after exhausting')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W160-SIM-4: stalled BastionBarter at known bastion does NOT block GetBlazeRods or End exit', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = makeBaseWorld()
  start.dimension = 'the_nether'
  start.position = { x: 80, y: 35, z: 24 }
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.entered_nether = fact(true, 'observed', 0)
  start.facts.nether_portal = fact(true, 'observed', 0)
  start.facts.nether_portal_position = fact({ x: 43, y: 69, z: -27 }, 'observed', 0)
  start.facts.bastion = fact(true, 'observed', 0)
  start.facts.bastion_position = fact({ x: 86, y: 35, z: 28 }, 'observed', 0)
  start.facts.fortress = fact(true, 'observed', 0)
  start.facts.fortress_position = fact({ x: 140, y: 64, z: -40 }, 'observed', 0)
  // Even when blaze_allowed starts false (legacy bastion-first), stalling/exhausting bastion must unlock GetBlazeRods
  start.facts.blaze_allowed = fact(false, 'observed', 0)
  start.resources = {
    wood: 16, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 10, food_points: 60, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 128, shield: 1
  }
  start.inventory = {
    stone_pickaxe: 2, iron_pickaxe: 1, crafting_table: 1, stick: 8, oak_planks: 16,
    cooked_beef: 10, netherrack: 128, shield: 1
  }

  const sim = createFlowSimEnv(start, { failBastionBarter: true, exhaustBastionOnBarterFail: true })
  const { last } = await runToGoal(sim, registry, 35)

  assert.equal(last, 'goal', `expected goal, got ${last}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'BastionBarter').length, 1, 'failed BastionBarter must not loop')
  assert.ok(sim.executed.includes('GetBlazeRods'), 'GetBlazeRods must run once bastion stalls')
  assert.ok(sim.executed.includes('HuntEndermen'), 'HuntEndermen must cover missing pearls')
  assert.ok(sim.executed.includes('LeaveNether') && sim.executed.includes('EnterEnd') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W160-SIM-5: stalled PiglinBarter with carried gold >= 8 pivots cleanly to GetBlazeRods + HuntEndermen -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = makeBaseWorld()
  start.dimension = 'the_nether'
  start.position = { x: 80, y: 35, z: 24 }
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.entered_nether = fact(true, 'observed', 0)
  start.facts.nether_portal = fact(true, 'observed', 0)
  start.facts.nether_portal_position = fact({ x: 43, y: 69, z: -27 }, 'observed', 0)
  start.facts.bastion = fact(true, 'observed', 0)
  start.facts.bastion_position = fact({ x: 86, y: 35, z: 28 }, 'observed', 0)
  start.facts.fortress = fact(true, 'observed', 0)
  start.facts.fortress_position = fact({ x: 140, y: 64, z: -40 }, 'observed', 0)
  start.resources = {
    wood: 16, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 10, food_points: 60, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 24, blocks: 128, shield: 1
  }
  start.inventory = {
    stone_pickaxe: 2, iron_pickaxe: 1, crafting_table: 1, stick: 8, oak_planks: 16,
    cooked_beef: 10, netherrack: 128, gold_ingot: 24, shield: 1
  }

  // Both PiglinBarter and BastionBarter stall -> director must NOT livelock between them
  const sim = createFlowSimEnv(start, { failPiglinBarter: true, failBastionBarter: true })
  const { last } = await runToGoal(sim, registry, 35)

  assert.equal(last, 'goal', `expected goal, got ${last}; executed=${sim.executed.join(' -> ')}`)
  const piglinCalls = sim.executed.filter(s => s === 'PiglinBarter').length
  const bastionCalls = sim.executed.filter(s => s === 'BastionBarter').length
  assert.ok(piglinCalls <= 3, `PiglinBarter must back off cleanly without livelocking (got ${piglinCalls})`)
  assert.ok(bastionCalls <= 2, `BastionBarter must back off after <=2 failed attempts (got ${bastionCalls})`)
  assert.ok(!sim.executed.join(',').includes('PiglinBarter,BastionBarter,PiglinBarter'), 'must not oscillate PiglinBarter <-> BastionBarter')
  assert.ok(sim.executed.includes('GetBlazeRods'), 'must still farm blaze rods at found fortress')
  assert.ok(sim.executed.includes('HuntEndermen'), 'must pivot to HuntEndermen after barter stalls')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W160-SIM-6: post-ReturnHomeForSupply OW resupply (slot-3 @63m crimson_planks=100, stone_tool=0) reaches KillDragon without deadlock', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = makeBaseWorld()
  start.dimension = 'overworld'
  start.position = { x: 377, y: 63, z: -167 }
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.portal_position = fact({ x: 377, y: 63, z: -167 }, 'observed', 0)
  start.facts.nether_ready = fact(false, 'observed', 0)
  start.facts.nether_tools_ready = fact(false, 'observed', 0)
  start.facts.nether_pick_swings = fact(0, 'observed', 0)
  start.facts.fortress = fact(true, 'observed', 0)
  start.facts.fortress_position = fact({ x: 110, y: 64, z: -60 }, 'observed', 0)
  start.facts.bastions_exhausted = fact(true, 'observed', 0)
  start.facts.bastion = fact(false, 'observed', 0)
  // Exact slot-3 @63m inventory after ReturnHomeForSupply: 104 planks, sticks, crafting table, 0 pickaxes, 0 food
  start.resources = {
    wood: 104, stone_tool: 0, iron: 2, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 0, food_points: 0, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 2, blocks: 104, shield: 0
  }
  start.inventory = {
    acacia_planks: 4, crimson_planks: 100, stick: 7, cobblestone: 2,
    crafting_table: 1, stone_sword: 1, iron_ingot: 2, flint_and_steel: 1, water_bucket: 1
  }

  // First verify planner itself produces a valid plan (not unreachable!)
  const planned = plan(registry, start, dragonGoal)
  assert.ok(planned.steps.length > 0, 'plan from slot-3 @63m OW resupply state must be reachable')
  assert.ok(planned.steps.some(s => s.id === 'AcquireStoneTools'), 'plan must include AcquireStoneTools to craft pickaxes')

  const sim = createFlowSimEnv(start)
  const { last } = await runToGoal(sim, registry, 40)

  assert.equal(last, 'goal', `expected goal, got ${last}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('AcquireStoneTools'), 'must replenish stone pickaxes in OW')
  assert.ok(sim.executed.includes('EnterNether'), 'must re-enter Nether after resupply')
  assert.ok(sim.executed.includes('GetBlazeRods'), 'must farm blaze rods upon return to Nether')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

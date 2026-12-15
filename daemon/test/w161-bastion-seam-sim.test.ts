'use strict'
// Wave 161 offline behavioral bastion & portal-entry seam simulator (zero source-regex assertions):
// Exercises real speedrunRegistry + StrategicDirector + plan + dragonGoal + barterPlan across the exact
// w160-l3-fullrun seams (slot-1, slot-2, slot-4):
// 1) Post-cast 10/10 portal -> EnterNether without ever straying to HuntEndermen (pearls) in Overworld,
//    both on direct entry and after an extinguished-portal recovery (re-light / re-cast -> EnterNether);
// 2) Bastion 1 block away (slot-4 @45m, y=48, iron_pick=1) -> BastionBarter (gold/chest + barter) ->
//    FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon;
// 3) Bastion 1 block away without iron_pickaxe (slot-2 @38m, y=33, bastion_chest_tools_ready=true) ->
//    BastionBarter chest-first extraction -> barter -> FindFortress -> GetBlazeRods -> KillDragon;
// 4) Economy decomposed bastion seam (AcquireGold -> PiglinBarter -> FindFortress -> GetBlazeRods -> KillDragon)
//    aligned with barterPlan decisions (mine at gold=2, trade at gold=36);
// 5) Pick depletion near bastion in Nether (slot-2/slot-4 @51..53m, hp=20, pickSw=23) runs AcquireNetherTools
//    in place without retreating via ReturnHomeForSupply, then completes BastionBarter -> KillDragon.
import test = require('node:test')
import assert = require('node:assert/strict')
import { StrategicDirector, plan, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { barterPlan, KNOWN_SITE_GOLD, type BarterTiming } from '../src/core/barter-model'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'

const STD_TIMING: BarterTiming = { tradeSecondsPerIngot: 1.5, mineSecondsPerIngot: 2.0, switchSeconds: 20 }

function makeBaseWorld (): WorldState {
  const s = emptyWorld()
  s.dimension = 'overworld'
  s.position = { x: 38, y: -53, z: -24 }
  s.health = 20
  s.hunger = 20
  s.tod = 3000
  s.facts.tod = fact(3000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.deep_lava_pick_swings = fact(260, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_wood_seen = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(260, 'observed', 0)
  s.facts.fortress_explored = fact(0, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(0, 'observed', 0)
  s.facts.bastion_traded = fact(0, 'observed', 0)
  s.facts.barter_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(false, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_chest_tools_ready = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  return s
}

interface BastionSeamSimOpts {
  /** Fail first EnterNether attempt (extinguished portal frame), then re-light on retry (or clear portal to re-cast). */
  extinguishedPortalOnce?: boolean
  /** If true along with extinguishedPortalOnce, clear portal fact on first failure so LavaPoolPortal/DeepLavaPortal re-casts it. */
  clearPortalOnUnlit?: boolean
  /** Chest-first bastion loot grants iron_pick + gold armor + pearls. */
  chestFirstGrantsIronPick?: boolean
}

function createBastionSeamEnv (initial: WorldState, opts: BastionSeamSimOpts = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  const executedDims: Array<{ id: string, dim: string }> = []
  let enterAttempts = 0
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
      executedDims.push({ id, dim: state.dimension })
      switch (id) {
        case 'DeepLavaPortal':
        case 'LavaPoolPortal':
          bump(60_000)
          setFact('portal', true)
          setFact('portal_position', { x: 38, y: -52, z: -23 })
          break
        case 'PrepareNether':
          bump(15_000)
          setFact('nether_ready', true)
          state.resources.food = Math.max(state.resources.food ?? 0, 8)
          state.resources.food_points = Math.max(state.resources.food_points ?? 0, 48)
          break
        case 'EnterNether': {
          enterAttempts++
          bump(15_000)
          if (opts.extinguishedPortalOnce && enterAttempts === 1) {
            if (opts.clearPortalOnUnlit) {
              setFact('portal', false)
              setFact('lava', true)
              setFact('lava_position', { x: 42, y: -54, z: -26 })
            }
            return { outcome: 'FAILURE', reason: 'unlit portal frame; re-light or re-cast needed', events: [] }
          }
          state.dimension = 'the_nether'
          state.position = { x: 5, y: 52, z: -3 }
          setFact('entered_nether', true)
          setFact('nether_portal', true)
          setFact('nether_portal_position', { x: 5, y: 52, z: -3 })
          setFact('food_return_seconds', 0)
          break
        }
        case 'AcquireNetherTools':
          bump(25_000)
          state.resources.wood = Math.max(state.resources.wood ?? 0, 12)
          state.resources.stone_tool = Math.max(state.resources.stone_tool ?? 0, 3)
          state.inventory.crimson_planks = Math.max(state.inventory.crimson_planks ?? 0, 12)
          state.inventory.stone_pickaxe = Math.max(state.inventory.stone_pickaxe ?? 0, 3)
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 320)
          break
        case 'FindBastions':
          bump(40_000)
          setFact('bastion', true)
          setFact('bastion_position', { x: 86, y: 47, z: 25 })
          break
        case 'AcquireGold':
          bump(50_000)
          state.resources.gold = (state.resources.gold ?? 0) + 36
          state.inventory.gold_ingot = (state.inventory.gold_ingot ?? 0) + 36
          setFact('bastion_gold_dug', 4)
          setFact('bastion_gold_left', 117)
          break
        case 'PiglinBarter':
          bump(45_000)
          state.resources.gold = Math.max(0, (state.resources.gold ?? 0) - 32)
          state.inventory.gold_ingot = state.resources.gold
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = state.resources.pearls
          setFact('bastion_traded', 32)
          setFact('fire_resistance_count', 1)
          setFact('blaze_allowed', true)
          break
        case 'BastionBarter':
          bump(90_000)
          if (opts.chestFirstGrantsIronPick) {
            state.resources.iron_pick = 1
            state.inventory.iron_pickaxe = 1
          }
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          state.resources.gold = 4
          state.inventory.gold_ingot = 4
          setFact('bastion_gold_dug', 4)
          setFact('bastion_traded', 32)
          setFact('fire_resistance_count', 1)
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        case 'FindFortress':
          bump(45_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: 140, y: 64, z: -60 })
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
          state.position = { x: 38, y: 64, z: -24 }
          break
        case 'FindStronghold':
          bump(50_000)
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
        case 'ReturnHomeForSupply':
          bump(30_000)
          state.dimension = 'overworld'
          return { outcome: 'SUCCESS', events: [] }
        case 'HuntEndermen':
          bump(45_000)
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 14)
          state.inventory.ender_pearl = state.resources.pearls
          break
        default:
          return { outcome: 'FAILURE', reason: `unhandled ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }
  return { env, state, executed, executedDims }
}

async function runDirector (
  sim: ReturnType<typeof createBastionSeamEnv>,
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
  return { stopped, decisions }
}

test('W161-SIM-1: cast 10/10 -> EnterNether never runs pearls/HuntEndermen in Overworld (direct & re-lit/re-cast recovery)', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, deepLava: true })

  // 1a) Direct cast 10/10 (slot-1 @35m kit: golden_helmet + iron_pickaxe + diamond_pickaxe + bread) -> EnterNether on tick 1
  const sDirect = makeBaseWorld()
  sDirect.facts.portal = fact(true, 'observed', 0)
  sDirect.facts.portal_position = fact({ x: 38, y: -52, z: -23 }, 'observed', 0)
  sDirect.facts.nether_ready = fact(true, 'observed', 0)
  sDirect.resources = {
    wood: 13, stone_tool: 4, iron: 0, raw_iron: 0, iron_pick: 2, diamond_pick: 1,
    food: 13, food_points: 65, bucket: 2, water: 1, lighter: 1, obsidian: 3,
    beds: 1, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 343, shield: 0
  }
  sDirect.inventory = {
    stone_pickaxe: 2, iron_pickaxe: 1, diamond_pickaxe: 1, flint_and_steel: 1,
    water_bucket: 1, bucket: 1, bread: 13, crafting_table: 1, stick: 9, oak_planks: 5
  }

  const simDirect = createBastionSeamEnv(sDirect)
  const rDirect = await runDirector(simDirect, registry, 35)
  assert.equal(rDirect.stopped, 'goal', `expected goal, got ${rDirect.stopped}; executed=${simDirect.executed.join(' -> ')}`)
  assert.equal(simDirect.executed[0], 'EnterNether', `expected EnterNether on tick 1, got ${simDirect.executed[0]}`)
  assert.equal(
    simDirect.executedDims.filter(e => e.dim === 'overworld' && e.id === 'HuntEndermen').length,
    0,
    'must NEVER invoke HuntEndermen/pearls while in Overworld'
  )

  // 1b) Extinguished portal at known.portal (slot-1 @36m): clearing invalid portal re-casts & enters Nether without OW pearls
  const simRecast = createBastionSeamEnv(sDirect, { extinguishedPortalOnce: true, clearPortalOnUnlit: true })
  const rRecast = await runDirector(simRecast, registry, 35)
  assert.equal(rRecast.stopped, 'goal', `expected goal after unlit-portal recovery, got ${rRecast.stopped}; executed=${simRecast.executed.join(' -> ')}`)
  assert.ok(simRecast.executed.includes('LavaPoolPortal') || simRecast.executed.includes('DeepLavaPortal'), 'must re-cast when portal invalidated')
  assert.equal(simRecast.executed.filter(e => e === 'EnterNether').length, 2, 'must retry EnterNether right after re-cast')
  assert.equal(
    simRecast.executedDims.filter(e => e.dim === 'overworld' && e.id === 'HuntEndermen').length,
    0,
    'must NEVER stray into HuntEndermen in Overworld during portal recovery'
  )
  assert.equal(simRecast.state.facts.dragon_dead?.value, true)
})

test('W161-SIM-2: bastion 1 block away (slot-4 @45m, iron_pick=1) -> BastionBarter -> FindFortress -> GetBlazeRods -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = makeBaseWorld()
  start.dimension = 'the_nether'
  start.position = { x: 85, y: 48, z: 24 }
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.entered_nether = fact(true, 'observed', 0)
  start.facts.nether_portal = fact(true, 'observed', 0)
  start.facts.nether_portal_position = fact({ x: 33, y: 35, z: 11 }, 'observed', 0)
  start.facts.bastion = fact(true, 'observed', 0)
  start.facts.bastion_position = fact({ x: 86, y: 47, z: 25 }, 'observed', 0)
  start.facts.nether_tools_ready = fact(true, 'observed', 0)
  start.facts.nether_pick_swings = fact(280, 'observed', 0)
  start.resources = {
    wood: 2, stone_tool: 2, iron: 0, raw_iron: 2, iron_pick: 1, diamond_pick: 0,
    food: 7, food_points: 46, bucket: 1, water: 1, lighter: 1, obsidian: 2,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 2, blocks: 512, shield: 0
  }
  start.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 1, crafting_table: 1, stick: 1, jungle_planks: 2,
    gold_ingot: 2, gold_nugget: 8, cooked_porkchop: 3, cooked_beef: 2, cooked_chicken: 1, cooked_mutton: 1,
    flint_and_steel: 1, netherrack: 175, cobblestone: 100
  }

  const sim = createBastionSeamEnv(start)
  const { stopped } = await runDirector(sim, registry, 35)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed[0], 'BastionBarter', `expected BastionBarter first at 1 bl from bastion, got ${sim.executed[0]}`)
  const iBastion = sim.executed.indexOf('BastionBarter')
  const iFortress = sim.executed.indexOf('FindFortress')
  const iBlaze = sim.executed.indexOf('GetBlazeRods')
  const iEyes = sim.executed.indexOf('CraftEyes')
  const iEnd = sim.executed.indexOf('EnterEnd')
  assert.ok(iBastion >= 0 && iFortress > iBastion && iBlaze > iFortress && iEyes > iBlaze && iEnd > iEyes,
    `expected BastionBarter -> FindFortress -> GetBlazeRods -> CraftEyes -> EnterEnd, got ${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 0, 'healthy Nether run must not retreat home')
  assert.equal(sim.executed.filter(s => s === 'HuntEndermen').length, 0, 'successful bastion barter needs no endermen grind')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W161-SIM-3: bastion 1 block away without iron_pickaxe (slot-2 @38m, bastion_chest_tools_ready=true) runs chest-first BastionBarter -> Fortress -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = makeBaseWorld()
  start.dimension = 'the_nether'
  start.position = { x: 1, y: 33, z: 35 }
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.entered_nether = fact(true, 'observed', 0)
  start.facts.nether_portal = fact(true, 'observed', 0)
  start.facts.nether_portal_position = fact({ x: -10, y: 40, z: -40 }, 'observed', 0)
  start.facts.bastion = fact(true, 'observed', 0)
  start.facts.bastion_position = fact({ x: 2, y: 33, z: 35 }, 'observed', 0)
  start.facts.bastion_chest_tools_ready = fact(true, 'observed', 0)
  start.facts.nether_tools_ready = fact(false, 'observed', 0)
  start.facts.nether_pick_swings = fact(200, 'observed', 0)
  start.resources = {
    wood: 2, stone_tool: 4, iron: 0, raw_iron: 2, iron_pick: 0, diamond_pick: 0,
    food: 5, food_points: 30, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 2, blocks: 440, shield: 0
  }
  start.inventory = {
    stone_pickaxe: 4, crafting_table: 2, stick: 1, oak_planks: 2,
    gold_ingot: 2, cooked_mutton: 5, flint_and_steel: 1, cobblestone: 125
  }

  // Verify BastionBarter precondition explicitly allows chest-first entry via bastion_chest_tools_ready even with iron_pick=0
  const bastionStrat = registry.get('BastionBarter')
  assert.ok(bastionStrat && bastionStrat.preconditions(start), 'BastionBarter must be eligible when bastion_chest_tools_ready=true')

  const sim = createBastionSeamEnv(start, { chestFirstGrantsIronPick: true })
  const { stopped } = await runDirector(sim, registry, 35)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('BastionBarter'), 'must execute chest-first BastionBarter')
  assert.ok(sim.executed.includes('FindFortress') && sim.executed.includes('GetBlazeRods'), 'must progress to fortress & blazes')
  assert.equal(sim.state.resources.iron_pick, 1, 'chest-first bastion loot supplies iron_pickaxe')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W161-SIM-4: economy bastion seam (AcquireGold -> PiglinBarter -> FindFortress -> GetBlazeRods -> KillDragon) matches barterPlan', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, economy: true })
  const start = makeBaseWorld()
  start.dimension = 'the_nether'
  start.position = { x: 85, y: 48, z: 24 }
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.entered_nether = fact(true, 'observed', 0)
  start.facts.nether_portal = fact(true, 'observed', 0)
  start.facts.nether_portal_position = fact({ x: 33, y: 35, z: 11 }, 'observed', 0)
  start.facts.bastion = fact(true, 'observed', 0)
  start.facts.bastion_position = fact({ x: 86, y: 47, z: 25 }, 'observed', 0)
  start.facts.bastion_gold_left = fact(KNOWN_SITE_GOLD, 'observed', 0)
  start.facts.nether_tools_ready = fact(true, 'observed', 0)
  start.facts.nether_pick_swings = fact(280, 'observed', 0)
  start.resources = {
    wood: 12, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 10, food_points: 60, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 2, blocks: 128, shield: 1
  }
  start.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 2, crafting_table: 1, stick: 6, oak_planks: 12,
    gold_ingot: 2, cooked_beef: 10, shield: 1
  }

  // Verify barterPlan agrees: at gold=2 -> mine; after mining 36 ingots (gold=38) -> trade
  const beforeMine = barterPlan({
    pearls: 0, required: 12, gold: 2, here: { gold: KNOWN_SITE_GOLD, travelSeconds: 0 },
    trader: { setupSeconds: STD_TIMING.switchSeconds },
    next: [], delivery: 0.85, timing: STD_TIMING, endermenSecondsPerPearl: 900
  })
  assert.equal(beforeMine.action, 'mine', 'barterPlan at gold=2 near bastion must choose mine')

  const afterMine = barterPlan({
    pearls: 0, required: 12, gold: 38, here: { gold: KNOWN_SITE_GOLD - 36, travelSeconds: 0 },
    trader: { setupSeconds: 0 },
    next: [], delivery: 0.85, timing: STD_TIMING, endermenSecondsPerPearl: 900
  })
  assert.equal(afterMine.action, 'trade', 'barterPlan at gold=38 must choose trade')

  const sim = createBastionSeamEnv(start)
  const { stopped } = await runDirector(sim, registry, 35)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  const iGold = sim.executed.indexOf('AcquireGold')
  const iTrade = sim.executed.indexOf('PiglinBarter')
  const iFort = sim.executed.indexOf('FindFortress')
  const iBlaze = sim.executed.indexOf('GetBlazeRods')
  assert.ok(iGold >= 0 && iTrade > iGold && iFort > iTrade && iBlaze > iFort,
    `expected AcquireGold -> PiglinBarter -> FindFortress -> GetBlazeRods, got ${sim.executed.join(' -> ')}`)
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W161-SIM-5: pick depletion near bastion (slot-2/4 @51..53m, hp=20, pickSw=23) runs AcquireNetherTools without ReturnHomeForSupply', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = makeBaseWorld()
  start.dimension = 'the_nether'
  start.position = { x: 83, y: 42, z: -15 }
  start.health = 20
  start.hunger = 20
  start.facts.portal = fact(true, 'observed', 0)
  start.facts.entered_nether = fact(true, 'observed', 0)
  start.facts.nether_portal = fact(true, 'observed', 0)
  start.facts.nether_portal_position = fact({ x: 33, y: 35, z: 11 }, 'observed', 0)
  start.facts.bastion = fact(true, 'observed', 0)
  start.facts.bastion_position = fact({ x: 86, y: 47, z: 25 }, 'observed', 0)
  start.facts.nether_tools_ready = fact(false, 'observed', 0)
  start.facts.nether_pick_swings = fact(23, 'observed', 0)
  start.resources = {
    wood: 0, stone_tool: 1, iron: 0, raw_iron: 2, iron_pick: 1, diamond_pick: 0,
    food: 6, food_points: 38, bucket: 1, water: 1, lighter: 1, obsidian: 2,
    beds: 0, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 2, blocks: 351, shield: 0
  }
  start.inventory = {
    iron_pickaxe: 1, stick: 3, cobblestone: 97, cobbled_deepslate: 128, netherrack: 126,
    gold_ingot: 2, cooked_porkchop: 2, cooked_beef: 1, cooked_chicken: 1, cooked_mutton: 1
  }

  // Planner must prioritize in-Nether AcquireNetherTools over ReturnHomeForSupply when healthy
  const planned = plan(registry, start, dragonGoal)
  assert.equal(planned.steps[0]?.id, 'AcquireNetherTools', `expected AcquireNetherTools first, got ${planned.steps.map(s => s.id).join(' -> ')}`)

  const sim = createBastionSeamEnv(start)
  const { stopped } = await runDirector(sim, registry, 35)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed[0], 'AcquireNetherTools', 'must replenish picks in Nether first')
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 0, 'must NOT retreat via ReturnHomeForSupply when AcquireNetherTools succeeds')
  assert.ok(sim.executed.includes('BastionBarter') && sim.executed.includes('GetBlazeRods'), 'must finish bastion & fortress after tool restock')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

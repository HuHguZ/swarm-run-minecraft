'use strict'
// Wave 159 offline end-to-end campaign seam simulator (behavioral, zero source-regex):
// Exercises real speedrunRegistry + StrategicDirector + dragonGoal + barterPlan + strategy-bridge seam contracts
// from fresh Overworld spawn all the way to KillDragon, verifying:
// 1) Full spawn -> KillDragon progression with zero oscillation and zero false ReturnHomeForSupply on healthy kits;
// 2) Healthy Nether kit stays in Nether (BastionBarter/FindFortress), while true pick depletion (pickSw=0, wood=0) cleanly routes ReturnHomeForSupply;
// 3) Unified PiglinBarter seam threshold (gold >= 8) across speedrun.ts and barter-model.ts (gold=7 -> false/mine, gold=8 -> true/trade);
// 4) Transient TACTICAL interrupts during Nether/Stronghold strategies resume cleanly without permanently poisoning the strategy;
// 5) 0-bed flexible End entry seam (FindStronghold -> PrepareEnd -> EnterEnd -> KillDragon) completes cleanly.
import test = require('node:test')
import assert = require('node:assert/strict')
import { StrategicDirector, plan, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { barterPlan, KNOWN_SITE_GOLD, type BarterTiming } from '../src/core/barter-model'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'

const STD_TIMING: BarterTiming = { tradeSecondsPerIngot: 1.5, mineSecondsPerIngot: 2.0, switchSeconds: 20 }

function freshSpawnWorld (): WorldState {
  const s = emptyWorld()
  s.position = { x: 0, y: 64, z: 0 }
  s.health = 20
  s.hunger = 20
  s.tod = 1000
  s.facts.tod = fact(1000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.deep_lava_pick_swings = fact(0, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_wood_seen = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(0, 'observed', 0)
  s.facts.fortress_explored = fact(0, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(0, 'observed', 0)
  s.facts.bastion_traded = fact(0, 'observed', 0)
  s.facts.barter_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(false, 'observed', 0)
  // Real blind campaign default before a warped forest hunt proves faster rate (nether-plan.ts: 900 s/pearl)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_chest_tools_ready = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  return s
}

/** Stateful simulated Minecraft 1.21.11 Environment implementing honest resource transitions at every campaign seam. */
function createCampaignSimEnv (initial: WorldState, opts: { interruptOnce?: Set<string> } = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  const interrupted = new Set<string>()
  const bump = (ms = 30000) => { state.elapsedMs += ms }
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { bump(ms) },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      if (opts.interruptOnce?.has(id) && !interrupted.has(id)) {
        interrupted.add(id)
        state.revision++
        bump(4000)
        return { outcome: 'INTERRUPTED', reason: 'tactical', events: [{ type: 'tactical_released' }] }
      }
      bump(25000)
      switch (id) {
        case 'AcquireWood':
          state.resources.wood = (state.resources.wood ?? 0) + 20
          state.inventory.oak_planks = (state.inventory.oak_planks ?? 0) + 20
          break
        case 'AcquireStoneTools':
          state.resources.stone_tool = 2
          state.resources.blocks = Math.max(state.resources.blocks ?? 0, 48)
          state.inventory.stone_pickaxe = 2
          setFact('nether_pick_swings', 262)
          setFact('deep_lava_pick_swings', 262)
          break
        case 'FindFood':
          state.resources.food = Math.max(state.resources.food ?? 0, 12)
          state.resources.food_points = Math.max(state.resources.food_points ?? 0, 72)
          state.hunger = 20
          state.inventory.cooked_beef = 12
          break
        case 'ScoutStructures':
          state.structureSearchMs += 180000
          setFact('structure_searched', true)
          break
        case 'MineIron':
        case 'MineBastionIron':
        case 'PortalKit':
        case 'CraftPortalKit':
          state.resources.iron = Math.max(state.resources.iron ?? 0, 7)
          state.resources.iron_pick = 1
          state.resources.bucket = 1
          state.resources.water = 1
          state.resources.lighter = 1
          state.resources.shield = 1
          state.resources.blocks = Math.max(state.resources.blocks ?? 0, 64)
          state.inventory.iron_pickaxe = 1
          state.inventory.water_bucket = 1
          state.inventory.flint_and_steel = 1
          setFact('nether_pick_swings', 380)
          setFact('deep_lava_pick_swings', 380)
          setFact('nether_tools_ready', true)
          break
        case 'AcquireWater':
          state.resources.bucket = 1
          state.resources.water = 1
          state.inventory.water_bucket = 1
          break
        case 'ScoutLava':
          setFact('lava', true)
          setFact('lava_position', { x: 40, y: 63, z: 20 })
          setFact('lava_scout_views', Number(state.facts.lava_scout_views?.value ?? 0) + 1)
          break
        case 'CastPortal':
        case 'LavaPoolPortal':
        case 'BuildPortal':
        case 'DeepLavaCast':
          setFact('portal', true)
          setFact('portal_position', { x: 40, y: 63, z: 20 })
          setFact('nether_ready', true)
          break
        case 'PrepareNether':
          state.resources.food = Math.max(state.resources.food ?? 0, 8)
          state.resources.food_points = Math.max(state.resources.food_points ?? 0, 48)
          state.resources.lighter = Math.max(state.resources.lighter ?? 0, 1)
          state.resources.shield = Math.max(state.resources.shield ?? 0, 1)
          setFact('nether_ready', true)
          break
        case 'EnterNether':
          state.dimension = 'the_nether'
          state.position = { x: 5, y: 64, z: 2 }
          setFact('entered_nether', true)
          setFact('nether_portal', true)
          setFact('nether_portal_position', { x: 5, y: 64, z: 2 })
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', Math.max(Number(state.facts.nether_pick_swings?.value ?? 0), 300))
          break
        case 'AcquireNetherTools':
          state.resources.stone_tool = Math.max(state.resources.stone_tool ?? 0, 2)
          state.resources.wood = Math.max(state.resources.wood ?? 0, 8)
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 262)
          break
        case 'FindBastions':
          setFact('bastion', true)
          setFact('bastion_position', { x: 80, y: 48, z: -40 })
          state.position = { x: 64, y: 48, z: -32 }
          break
        case 'BastionBarter': {
          // Simulates honest gold mining + piglin bartering at the found bastion
          state.resources.gold = (state.resources.gold ?? 0) + 36
          state.inventory.gold_ingot = state.resources.gold
          const dec = barterPlan({
            pearls: state.resources.pearls ?? 0, required: 12, gold: state.resources.gold, delivery: 0.9,
            timing: STD_TIMING, here: { gold: 0, travelSeconds: 0 }, endermenSecondsPerPearl: 60
          })
          assert.equal(dec.action, 'trade', 'carried >= 8 gold at bastion must decide trade')
          state.resources.gold = 0
          state.inventory.gold_ingot = 0
          state.resources.pearls = 12
          state.inventory.ender_pearl = 12
          setFact('fire_resistance_count', 1)
          setFact('bastion_gold_dug', 36)
          setFact('bastion_traded', 36)
          setFact('blaze_allowed', true)
          break
        }
        case 'PiglinBarter':
          assert.ok((state.resources.gold ?? 0) >= 8, `PiglinBarter seam violation: called with gold=${state.resources.gold}`)
          state.resources.gold = 0
          state.inventory.gold_ingot = 0
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 12)
          state.inventory.ender_pearl = state.resources.pearls
          setFact('bastion_traded', Number(state.facts.bastion_traded?.value ?? 0) + 8)
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: -90, y: 64, z: 70 })
          setFact('fortress_explored', Number(state.facts.fortress_explored?.value ?? 0) + 1)
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.resources.powder = 14
          state.inventory.blaze_rod = 7
          break
        case 'HuntEndermen':
          state.resources.pearls = Math.max(state.resources.pearls ?? 0, 12)
          state.inventory.ender_pearl = state.resources.pearls
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
        case 'ReturnHomeForSupply':
          state.dimension = 'overworld'
          state.position = { x: 40, y: 63, z: 20 }
          break
        case 'FindStronghold':
          setFact('stronghold', true)
          setFact('end_portal', true)
          setFact('end_portal_position', { x: 980, y: 32, z: 1100 })
          state.position = { x: 980, y: 32, z: 1100 }
          break
        case 'PrepareEnd':
          state.resources.beds = 5
          state.resources.water = 1
          state.resources.blocks = 64
          setFact('end_ready', true)
          break
        case 'EnterEnd':
          state.dimension = 'the_end'
          state.position = { x: 100, y: 49, z: 0 }
          break
        case 'KillDragon':
          setFact('dragon_dead', true)
          break
        case 'Heal':
          state.health = 20
          break
        case 'EatFood':
          state.hunger = 20
          break
        default:
          return { outcome: 'FAILURE', reason: `unhandled simulated strategy ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }
  return { env, state, executed }
}

test('W159-SIM-1: full fresh-spawn -> KillDragon campaign simulation finishes cleanly with zero oscillation and zero false ReturnHome', async () => {
  const reg = speedrunRegistry({ eyes: 12, beds: 5 })
  const { env, state, executed } = createCampaignSimEnv(freshSpawnWorld())
  const records: DecisionRecord[] = []
  const director = new StrategicDirector(reg, env, { goal: dragonGoal, record: r => records.push(r) })

  for (let step = 0; step < 30 && !dragonGoal(state); step++) {
    const res = await director.tick()
    assert.notEqual(res.stopped, 'unreachable', `planner became unreachable at step ${step} in ${state.dimension} after ${executed.join(' -> ')}`)
    assert.notEqual(res.stopped, 'watchdog', `unexpected watchdog at step ${step}`)
  }

  assert.equal(dragonGoal(state), true, `must reach KillDragon, executed: ${executed.join(' -> ')}`)
  assert.ok(executed.length <= 22, `expected concise progression (<=22 steps), got ${executed.length}: ${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false, `healthy kit must NEVER trigger ReturnHomeForSupply: ${executed.join(' -> ')}`)
  assert.ok(executed.includes('EnterNether'), 'must enter Nether')
  assert.ok(executed.includes('FindBastions') && executed.includes('BastionBarter'), 'must find bastion and barter for pearls')
  assert.ok(executed.includes('GetBlazeRods') && executed.includes('CraftEyes'), 'must farm rods and craft eyes')
  assert.ok(executed.includes('FindStronghold') && executed.includes('EnterEnd') && executed.includes('KillDragon'), 'must complete endgame')

  // Verify zero immediate oscillation (same strategy repeated >2 times consecutively)
  for (let i = 2; i < executed.length; i++) {
    assert.ok(!(executed[i] === executed[i - 1] && executed[i] === executed[i - 2]),
      `oscillation detected on ${executed[i]} in ${executed.join(' -> ')}`)
  }
})

test('W159-SIM-2: healthy Nether kit never triggers ReturnHomeForSupply, while true pick depletion (w158 s4@145m) cleanly routes home', () => {
  const reg = speedrunRegistry({ eyes: 12, beds: 5 })

  // Case A: Healthy Nether kit at a found bastion -> MUST stay in Nether (BastionBarter), NEVER ReturnHomeForSupply!
  const healthy = freshSpawnWorld()
  healthy.dimension = 'the_nether'
  healthy.position = { x: 40, y: 50, z: 20 }
  healthy.health = 20
  healthy.hunger = 20
  healthy.resources = { food: 6, food_points: 36, iron_pick: 1, stone_tool: 2, wood: 12, blocks: 64, lighter: 1, bucket: 1, water: 1 }
  healthy.facts.nether_portal = fact(true, 'observed', 0)
  healthy.facts.nether_portal_position = fact({ x: 5, y: 50, z: 2 }, 'observed', 0)
  healthy.facts.nether_tools_ready = fact(true, 'observed', 0)
  healthy.facts.nether_pick_swings = fact(240, 'observed', 0)
  healthy.facts.bastion = fact(true, 'observed', 0)
  healthy.facts.bastion_position = fact({ x: 80, y: 48, z: -20 }, 'observed', 0)
  const pHealthy = plan(reg, healthy, dragonGoal)
  assert.equal(pHealthy.reason, 'goal')
  assert.notEqual(pHealthy.steps[0]?.id, 'ReturnHomeForSupply', `healthy Nether kit must NOT go home, planned: ${pHealthy.steps.map(s => s.id).join(' -> ')}`)

  // Case B: Exact w158 s4@145m state (pickSw=0, wood=1, no iron_pick, FindBastions & AcquireNetherTools already failed) -> cleanly chooses ReturnHomeForSupply!
  const depleted = freshSpawnWorld()
  depleted.dimension = 'the_nether'
  depleted.position = { x: 34, y: 51, z: 29 }
  depleted.health = 20
  depleted.hunger = 20
  depleted.resources = { food: 1, food_points: 8, iron_pick: 0, stone_tool: 0, wood: 1, blocks: 64, lighter: 1, bucket: 1, water: 1 }
  depleted.facts.nether_portal = fact(true, 'observed', 0)
  depleted.facts.nether_portal_position = fact({ x: 37, y: 35, z: 9 }, 'observed', 0)
  depleted.facts.nether_tools_ready = fact(false, 'observed', 0)
  depleted.facts.nether_wood_seen = fact(false, 'observed', 0)
  depleted.facts.nether_pick_swings = fact(0, 'observed', 0)
  const pDepleted = plan(reg, depleted, dragonGoal, { excluded: new Set(['AcquireNetherTools', 'FindBastions']) })
  assert.equal(pDepleted.reason, 'goal')
  assert.equal(pDepleted.steps[0]?.id, 'ReturnHomeForSupply',
    `tool-depleted Nether state after AcquireNetherTools/FindBastions failure must route ReturnHomeForSupply, got: ${pDepleted.steps.map(s => s.id).join(' -> ')}`)
})

test('W159-SIM-3: unified PiglinBarter seam contract (gold < 8 blocked in speedrun + mine in barter-model; gold >= 8 enabled + trade)', () => {
  const reg = speedrunRegistry({ eyes: 12, beds: 5 })
  const barter = reg.get('PiglinBarter')!
  assert.ok(barter)

  const mk = (gold: number): WorldState => {
    const s = freshSpawnWorld()
    s.dimension = 'the_nether'
    s.resources = { gold, food: 8, blocks: 64 }
    s.inventory = { gold_ingot: gold }
    s.facts.bastion = fact(true, 'observed', 0)
    return s
  }

  // At gold=7: speedrun.ts precondition MUST be false (matches strategy-bridge.ts:337 >= 8 gate!),
  // and barter-model prefers mining unsurveyed known bastion instead of stalling on <8 scraps.
  assert.equal(barter.preconditions(mk(7)), false, 'PiglinBarter precondition must be false at gold=7 (matches strategy-bridge >= 8)')
  const d7 = barterPlan({
    pearls: 0, required: 12, gold: 7, delivery: 0.9, timing: STD_TIMING, here: null,
    unsurveyed: { travelSeconds: 40, surveySeconds: 30, siteGold: KNOWN_SITE_GOLD, reach: 1.0 },
    endermenSecondsPerPearl: 600
  })
  assert.equal(d7.action, 'mine', 'at gold=7 with known unsurveyed bastion, barter-model must mine rather than trade scraps')

  // At gold=8: BOTH speedrun.ts and barter-model agree to trade!
  assert.equal(barter.preconditions(mk(8)), true, 'PiglinBarter precondition must be true at gold=8')
  const d8 = barterPlan({
    pearls: 0, required: 12, gold: 8, delivery: 0.9, timing: STD_TIMING, here: null,
    unsurveyed: { travelSeconds: 40, surveySeconds: 30, siteGold: KNOWN_SITE_GOLD, reach: 1.0 },
    endermenSecondsPerPearl: 600
  })
  assert.equal(d8.action, 'trade', 'at gold=8, barter-model must immediately trade paid-for ingots')
})

test('W159-SIM-4: transient TACTICAL interrupts on FindBastions and FindStronghold resume cleanly without poisoning strategy', async () => {
  const reg = speedrunRegistry({ eyes: 12, beds: 5 })
  const { env, state, executed } = createCampaignSimEnv(freshSpawnWorld(), {
    interruptOnce: new Set(['FindBastions', 'FindStronghold'])
  })
  const director = new StrategicDirector(reg, env, { goal: dragonGoal })

  for (let step = 0; step < 35 && !dragonGoal(state); step++) {
    const res = await director.tick()
    assert.notEqual(res.stopped, 'unreachable', `interrupted run became unreachable at step ${step}`)
  }

  assert.equal(dragonGoal(state), true, 'must recover from TACTICAL interrupts and finish KillDragon')
  assert.ok(executed.filter(s => s === 'FindBastions').length >= 2, 'FindBastions must resume after transient TACTICAL interrupt')
  assert.ok(executed.filter(s => s === 'FindStronghold').length >= 2, 'FindStronghold must resume after transient TACTICAL interrupt')
})

test('W159-SIM-5: flexible 0-bed End seam (end_ready=true, beds=0) plans FindStronghold -> EnterEnd -> KillDragon cleanly', () => {
  const reg = speedrunRegistry({ eyes: 12, beds: 5 })
  const s = freshSpawnWorld()
  s.dimension = 'overworld'
  s.resources = { eyes: 12, beds: 0, water: 1, blocks: 64, food: 8, food_points: 48, iron_pick: 1, stone_tool: 1 }
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  const p = plan(reg, s, dragonGoal)
  assert.equal(p.reason, 'goal', '0-bed End kit with end_ready=true must still reach KillDragon')
  assert.deepEqual(p.steps.map(st => st.id), ['FindStronghold', 'EnterEnd', 'KillDragon'],
    `expected direct endgame chain, got ${p.steps.map(st => st.id).join(' -> ')}`)
})

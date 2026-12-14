'use strict'
// Wave 163 offline behavioral barter-throughput & chest-first bastion simulator (zero source-regex assertions):
// Models realistic Minecraft Java 1.21.11 Piglin bartering economy + real StrategicDirector + real strategy-bridge:
// 1) 1.21.11 barter math & throughput: verifies meanPerIngot / expectedIngots / barterPlan (10-15 gold blocks vs 5 blocks);
// 2) Chest-first bastion without iron_pickaxe (w162-l3 s1 hoglin_stable) -> iron_pickaxe + >=12 gold blocks mined ->
//    full ingot drain in barter (<8 ingots left) -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether -> KillDragon;
// 3) Bad-RNG barter (w162-l2-bastion s1: batch 1 yields 0 pearls, batch 2 yields 6 pearls, bastion exhausted) ->
//    seamless HuntEndermen top-up for remaining pearls -> FindFortress -> GetBlazeRods -> KillDragon;
// 4) Real strategy-bridge.ts piglinBarter: unpacks all carried gold_block even when gold_ingot >= 8 (drains full batch),
//    and transient TACTICAL interrupts on seek do NOT poison barterZero / barter_exhausted.
import test = require('node:test')
import assert = require('node:assert/strict')
import { StrategicDirector, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { barterPlan, expectedIngots, meanPerIngot, KNOWN_SITE_GOLD, type BarterTiming } from '../src/core/barter-model'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'
import path = require('node:path')
import { createRequire } from 'node:module'

const STD_TIMING: BarterTiming = { tradeSecondsPerIngot: 1.5, mineSecondsPerIngot: 2.0, switchSeconds: 20 }

function makeNetherBastionWorld (opts: { ironPick: number, chestReady: boolean, goldLeft?: number, endermenSec?: number }): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 110, y: 45, z: 39 }
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 115, y: -54, z: -9 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 15, y: 37, z: 12 }, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 135, y: 71, z: 35 }, 'observed', 0)
  s.facts.bastion_gold_left = fact(opts.goldLeft ?? KNOWN_SITE_GOLD, 'observed', 0)
  s.facts.bastion_chest_tools_ready = fact(opts.chestReady, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(360, 'observed', 0)
  s.facts.fortress_explored = fact(0, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(0, 'observed', 0)
  s.facts.bastion_traded = fact(0, 'observed', 0)
  s.facts.barter_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(opts.endermenSec ?? 240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 16, stone_tool: 3 + opts.ironPick, iron: 0, raw_iron: 0, iron_pick: opts.ironPick, diamond_pick: 0,
    food: 12, food_points: 72, bucket: 1, water: 1, lighter: 1, obsidian: 1,
    beds: 3, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 320, shield: 1
  }
  s.inventory = {
    stone_pickaxe: 3, ...(opts.ironPick > 0 ? { iron_pickaxe: opts.ironPick } : {}),
    stone_sword: 1, crafting_table: 1, stick: 8, oak_planks: 16,
    cooked_beef: 12, water_bucket: 1, flint_and_steel: 1, cobbled_deepslate: 320, white_bed: 3, shield: 1
  }
  return s
}

interface BarterSimOpts {
  /** Ingots yielded per AcquireGold batch (default 54 = 6 gold blocks). */
  mineBatches?: number[]
  /** Pearls yielded per PiglinBarter drain (if shorter than calls, yields 6 per drain). */
  barterPearlYields?: number[]
  /** If true, first AcquireGold opens chests to acquire iron_pickaxe as well as gold. */
  chestLootGivesIronPick?: boolean
}

function createBarterThroughputEnv (initial: WorldState, opts: BarterSimOpts = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let goldMinedTotal = 0
  let goldTradedTotal = 0
  let mineCall = 0
  let tradeCall = 0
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
        case 'AcquireGold': {
          bump(60_000)
          if (opts.chestLootGivesIronPick && (state.resources.iron_pick ?? 0) === 0) {
            state.resources.iron_pick = 1
            state.inventory.iron_pickaxe = 1
          }
          const left = Number(state.facts.bastion_gold_left?.value ?? 0)
          const batchSpec = opts.mineBatches?.[mineCall] ?? 54
          mineCall++
          const dug = Math.min(left, batchSpec)
          goldMinedTotal += dug
          state.resources.gold = (state.resources.gold ?? 0) + dug
          state.inventory.gold_ingot = state.resources.gold
          const remain = Math.max(0, left - dug)
          setFact('bastion_gold_left', remain)
          setFact('bastion_gold_dug', Math.floor(goldMinedTotal / 9))
          if (remain === 0) setFact('bastions_exhausted', true)
          break
        }
        case 'PiglinBarter': {
          bump(45_000)
          const carried = state.resources.gold ?? 0
          // Full drain of carried ingots (no stranded 19-ingot remainder)
          goldTradedTotal += carried
          state.resources.gold = 0
          state.inventory.gold_ingot = 0
          const pearlsGained = opts.barterPearlYields?.[tradeCall] ?? 6
          tradeCall++
          state.resources.pearls = (state.resources.pearls ?? 0) + pearlsGained
          state.inventory.ender_pearl = state.resources.pearls
          setFact('bastion_traded', goldTradedTotal)
          setFact('fire_resistance_count', 1)
          setFact('blaze_allowed', true)
          break
        }
        case 'HuntEndermen': {
          bump(60_000)
          const need = Math.max(0, 12 - (state.resources.pearls ?? 0) - (state.resources.eyes ?? 0))
          state.resources.pearls = (state.resources.pearls ?? 0) + need
          state.inventory.ender_pearl = state.resources.pearls
          break
        }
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
          state.position = { x: 115, y: 64, z: -9 }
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
  return {
    env,
    state,
    executed,
    getGoldMinedTotal: () => goldMinedTotal,
    getGoldTradedTotal: () => goldTradedTotal
  }
}

async function runSim (
  sim: ReturnType<typeof createBarterThroughputEnv>,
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

test('W163-BARTER-1: 1.21.11 barter math confirms >=10-15 gold blocks needed for reliable 12 pearls and barterPlan picks mine/trade correctly', () => {
  // Exact 1.21.11 piglin_bartering.json: ender_pearl weight 10/459, count 2..4 (mean 3) -> 30/459 ~= 0.06536 pearls/ingot at delivery=1
  const rateFull = meanPerIngot('ender_pearl', 1.0)
  assert.ok(Math.abs(rateFull - 30 / 459) < 0.002, `expected 1.21.11 pearl rate ~0.06536, got ${rateFull}`)

  const exp12 = expectedIngots({ ender_pearl: 12 }, 0.85)
  assert.ok(exp12 >= 150 && exp12 <= 260, `expected ~190-220 ingots for 12 pearls at 0.85 delivery, got ${exp12}`)

  // At 0 gold in a housing bastion (153 ingots), barterPlan chooses mine (not endermen)
  const plan0 = barterPlan({
    pearls: 0, required: 12, gold: 0, here: { gold: KNOWN_SITE_GOLD, travelSeconds: 0 },
    next: [], delivery: 0.85, timing: STD_TIMING, endermenSecondsPerPearl: 900
  })
  assert.equal(plan0.action, 'mine', 'at gold=0 near bastion must choose mine')

  // With 90 carried ingots (10 gold blocks), barterPlan chooses trade
  const plan90 = barterPlan({
    pearls: 0, required: 12, gold: 90, here: { gold: KNOWN_SITE_GOLD - 90, travelSeconds: 0 },
    next: [], delivery: 0.85, timing: STD_TIMING, endermenSecondsPerPearl: 900
  })
  assert.equal(plan90.action, 'trade', 'with 90 carried ingots must choose trade')
})

test('W163-BARTER-2: chest-first bastion (iron_pick=0) extracts iron_pick + >=12 gold blocks, drains all ingots in barter -> Fortress -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, economy: true })
  const start = makeNetherBastionWorld({ ironPick: 0, chestReady: true, goldLeft: KNOWN_SITE_GOLD })

  // 2 mining batches of 54 ingots each = 108 ingots (12 gold blocks), yielding 6 + 8 = 14 pearls across full drains
  const sim = createBarterThroughputEnv(start, {
    chestLootGivesIronPick: true,
    mineBatches: [54, 54],
    barterPearlYields: [6, 8]
  })
  const { stopped } = await runSim(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.state.resources.iron_pick, 1, 'chest-first bastion pass must supply iron_pickaxe')
  assert.ok(sim.getGoldMinedTotal() >= 108, `expected >=108 ingots (12 gold blocks) mined, got ${sim.getGoldMinedTotal()}`)
  assert.equal(sim.getGoldTradedTotal(), sim.getGoldMinedTotal(), 'all mined ingots must be drained in barter (0 stranded)')
  assert.equal(sim.state.resources.gold, 0, 'no stranded gold left after barter')
  assert.equal(sim.executed.filter(s => s === 'HuntEndermen').length, 0, 'no endermen grind needed when barter hit 14 pearls')
  assert.ok(sim.executed.includes('FindFortress') && sim.executed.includes('GetBlazeRods') && sim.executed.includes('EnterEnd'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W163-BARTER-3: unlucky barter RNG (36 ingots -> 0 pearls, then bastion exhausted at 6 pearls) tops up with HuntEndermen -> Fortress -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, economy: true })
  // Only 90 ingots left in this bastion (10 blocks): batch 1 (36 -> 0 pearls like w162-l2 s1), batch 2 (54 -> 6 pearls) -> exhausted!
  const start = makeNetherBastionWorld({ ironPick: 1, chestReady: false, goldLeft: 90, endermenSec: 240 })

  const sim = createBarterThroughputEnv(start, {
    mineBatches: [36, 54],
    barterPearlYields: [0, 6]
  })
  const { stopped } = await runSim(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.getGoldMinedTotal(), 90, 'must mine all 90 ingots from bastion before abandoning it')
  assert.equal(sim.getGoldTradedTotal(), 90, 'must drain all 90 ingots in barter')
  assert.ok(sim.executed.includes('HuntEndermen'), 'must pivot to HuntEndermen to top up missing 6 pearls after bastion exhausts')
  assert.ok(sim.executed.includes('FindFortress') && sim.executed.includes('GetBlazeRods') && sim.executed.includes('LeaveNether'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

function loadBridge (state: any, handle: (method: string, params: any) => any, env: Record<string, string> = {}) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method, params) => {
    const detail = method === 'situation' ? { foes: 0, surface: false, timeOfDay: 1000 } : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false };
    module.exports = {
      known,
      barterExhausted: () => barterExhausted(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, { socket, log: () => {}, base: requireDaemon, dirname: daemon, env, globals: { testState: state }, source: process.env.CAMPAIGN_TEST_SOURCE })
  return ctx.module.exports
}

test('W163-BARTER-4: real strategy-bridge piglinBarter unpacks all gold_blocks even when gold_ingot>=8 and does not poison barterZero on TACTICAL interrupt', async () => {
  // 4a) gold_ingot=10 + gold_block=5 (55 total ingots): must unpack all 5 gold_blocks BEFORE pearls(mode=seek)
  const stateA = ready({ gold_ingot: 10, gold_block: 5, ender_pearl: 0, blaze_rod: 0, ender_eye: 0 })
  delete stateA.inventory.ender_eye
  stateA.dimension = 'the_nether'
  stateA.pos = { x: -97, y: 52, z: 24 }

  const craftCounts: Array<{ item: string, count: number }> = []
  let ingotsAtSeek = 0
  const cA = loadBridge(stateA, (method, p) => {
    if (method === 'craft' && p.item === 'gold_ingot') {
      craftCounts.push({ item: p.item, count: p.count })
      const blocksUsed = Math.min(stateA.inventory.gold_block || 0, Math.ceil((p.count || 9) / 9))
      stateA.inventory.gold_block -= blocksUsed
      stateA.inventory.gold_ingot = (stateA.inventory.gold_ingot || 0) + blocksUsed * 9
      return {}
    }
    if (method === 'pearls' && p.mode === 'seek') {
      ingotsAtSeek = stateA.inventory.gold_ingot || 0
      stateA.inventory.gold_ingot = 0
      stateA.inventory.ender_pearl = 12
      return { spent: ingotsAtSeek, pearls: 12 }
    }
    return {}
  }, { ND_BARTER_SEEK: '1' })
  cA.known.bastions = [{ x: -97, y: 52, z: 24 }]

  const resA = await cA.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(resA.outcome, 'SUCCESS', `expected SUCCESS, got ${resA.outcome}`)
  assert.equal(craftCounts.length, 1, 'must unpack carried gold_blocks before seek')
  assert.equal(craftCounts[0].count, 45, 'must unpack all 5 gold_blocks (45 ingots) at once')
  assert.equal(ingotsAtSeek, 55, 'seek must receive full 55-ingot batch (10 loose + 45 unpacked)')

  // 4b) Transient TACTICAL interrupt on pearls(mode=seek) must NOT increment barterZero / barter_exhausted
  const stateB = ready({ gold_ingot: 19, ender_pearl: 0, blaze_rod: 0 })
  delete stateB.inventory.ender_eye
  stateB.dimension = 'the_nether'
  stateB.pos = { x: -111, y: 37, z: 47 }

  const cB = loadBridge(stateB, (method, p) => {
    if (method === 'pearls' && p.mode === 'seek') {
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', state: stateB, detail: { spent: 0, pearls: 0 }, events: [] } }
    }
    return {}
  }, { ND_BARTER_SEEK: '1' })
  cB.known.bastions = [{ x: -97, y: 52, z: 24 }]

  const r1 = await cB.runStrategy('PiglinBarter', 'piglinBarter')
  const r2 = await cB.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r1.outcome, 'INTERRUPTED', 'first TACTICAL seek interrupt must return INTERRUPTED')
  assert.equal(r2.outcome, 'INTERRUPTED', 'second TACTICAL seek interrupt must return INTERRUPTED')
  assert.equal(cB.barterExhausted(), false, 'two transient TACTICAL interrupts must NOT trip barterExhausted()')
})

'use strict'
// Offline end-to-end campaign strategy-graph verifier (Level 1 — runs in milliseconds).
// Exercises the real StrategicDirector + speedrunRegistry + SimEnvironment across the full
// RSG trajectory (Overworld -> Nether -> Return -> Stronghold -> End -> KillDragon) and
// critical edge cases (0 obsidian on Nether exit, 4-6 beds or 0 beds + sword when PrepareEnd
// fails, broken pick + low HP in Nether, bastions exhausted + 0 FR, deep lava portal at y=-54,
// eye break during triangulation, and already-lit portal with 0 eyes left).
import test from 'node:test'
import assert from 'node:assert/strict'
import { speedrunRegistry, dragonGoal, type SpeedrunOptions } from '../src/core/speedrun'
import { StrategicDirector } from '../src/core/strategy'
import { SimEnvironment } from '../src/environments/sim'
import { loadCosts } from '../src/environments/cost-data'
import { emptyWorld, type Fact, type FactValue, type WorldState } from '../src/core/world-state'
import { simulate } from '../sim/sim'
import { DEFAULTS, NETHER, ENDGAME } from '../src/speedrun-defaults'

function knownFact (value: FactValue, source: Fact['source'] = 'observed'): Fact {
  return { status: 'known', value, source, at: 0, confidence: 1 }
}

/** Run callback with promoted speedrun-defaults env flags applied and cleanly restored. */
async function withSpeedrunDefaults<T> (fn: () => Promise<T>, overrides: Record<string, string> = {}): Promise<T> {
  const all = { ...DEFAULTS, ...NETHER, ...ENDGAME, ...overrides }
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(all)) {
    saved[k] = process.env[k]
    process.env[k] = v
  }
  try {
    return await fn()
  } finally {
    for (const [k, prev] of Object.entries(saved)) {
      if (prev === undefined) delete process.env[k]
      else process.env[k] = prev
    }
  }
}

interface TrajectoryResult {
  end: string
  steps: string[]
  outcomes: string[]
  final: WorldState
  exhausted: string[]
}

async function runTrajectory (
  initState: WorldState,
  opts: { registry?: Partial<SpeedrunOptions>; failStrategies?: Set<string>; maxSteps?: number } = {}
): Promise<TrajectoryResult> {
  const costs = loadCosts()
  const registry = speedrunRegistry({
    deepLava: true,
    eyes: 12,
    beds: 6,
    scoutBudgetMs: 60000,
    costs,
    ...opts.registry
  })
  const env = new SimEnvironment(registry, { seed: 42, deterministic: true, costs, state: initState })
  if (opts.failStrategies && opts.failStrategies.size > 0) {
    const orig = env.execute.bind(env)
    env.execute = async (cmd, sig) => {
      if (opts.failStrategies!.has(cmd.strategy)) {
        return { outcome: 'FAILURE', reason: 'forced-test-failure', events: [] }
      }
      return orig(cmd, sig)
    }
  }
  const director = new StrategicDirector(registry, env, { goal: dragonGoal, watchdogMs: 45 * 60000 })
  const steps: string[] = []
  const outcomes: string[] = []
  let end = 'steps'
  for (let i = 0; i < (opts.maxSteps ?? 120); i++) {
    const turn = await director.tick()
    if (turn.strategy) {
      steps.push(turn.strategy.id)
      outcomes.push(`${turn.strategy.id}:${turn.outcome}`)
    }
    if (turn.stopped) {
      const wake = director.nextRetryAt()
      if ((turn.stopped === 'unreachable' || turn.stopped === 'bounded') && wake !== null && wake > env.now()) {
        await env.sleep(wake - env.now())
        continue
      }
      end = turn.stopped
      break
    }
  }
  const final = await env.observe()
  return { end, steps, outcomes, final, exhausted: director.exhaustedStrategies() }
}

test('full RSG spawn -> KillDragon reaches goal with zero deadlocks (default & economy)', async () => {
  await withSpeedrunDefaults(async () => {
    for (const economy of [false, true]) {
      const sim = await simulate(1, 1, [], {
        registry: { deepLava: true, eyes: 12, beds: 6, scoutBudgetMs: 60000, economy }
      })
      assert.equal(sim.won, 1, `economy=${economy} must win: ${JSON.stringify({ blocked: sim.blocked, blockedBy: sim.blockedBy })}`)
      assert.equal(sim.blocked, 0)
      assert.equal(sim.incidents.infiniteRestarts, 0)
      const trace = sim.traces[0]!
      assert.ok(trace.nether !== undefined, `economy=${economy} must enter Nether`)
      assert.ok(trace.leftNether !== undefined, `economy=${economy} must return from Nether`)
      assert.ok(trace.end_dim !== undefined, `economy=${economy} must enter The End`)
      assert.equal(trace.strategies[trace.strategies.length - 1], 'KillDragon')
    }
  })
})

test('Nether exit with 12 pearls + 6..7 rods + 0 obsidian (+ broken pick) reaches KillDragon without deadlock', async () => {
  await withSpeedrunDefaults(async () => {
    for (const rods of [6, 7]) {
      const s = emptyWorld()
      s.dimension = 'the_nether'
      s.resources = { pearls: 12, rods, obsidian: 0, food: 2, food_points: 4 }
      s.inventory = { ender_pearl: 12, blaze_rod: rods, iron_sword: 1, bow: 1, arrow: 16 }
      s.facts = { nether_tools_ready: knownFact(false), nether_pick_swings: knownFact(0) }

      const res = await runTrajectory(s)
      assert.equal(res.end, 'goal', `rods=${rods}, 0 obsidian must reach goal, got ${res.end} (${res.outcomes.join(' -> ')})`)
      assert.equal(res.steps[0], 'CraftEyes')
      assert.equal(res.steps[1], 'LeaveNether')
      assert.ok(res.steps.includes('FindStronghold'))
      assert.ok(res.steps.includes('EnterEnd'))
      assert.equal(res.steps[res.steps.length - 1], 'KillDragon')
    }
  })
})

test('End progression never deadlocks when PrepareEnd fails (4 beds, 0 beds + sword/bow, or lit portal with 0 eyes)', async () => {
  await withSpeedrunDefaults(async () => {
    // Case A: 12 eyes + 4 beds, PrepareEnd exhausted
    const s4Beds = emptyWorld()
    s4Beds.dimension = 'overworld'
    s4Beds.resources = { eyes: 12, beds: 4, food: 6, food_points: 12, blocks: 64, water: 1 }
    s4Beds.inventory = { ender_eye: 12, red_bed: 4, iron_sword: 1, bow: 1, arrow: 12, water_bucket: 1 }
    const rA = await runTrajectory(s4Beds, { failStrategies: new Set(['PrepareEnd']) })
    assert.equal(rA.end, 'goal', `4 beds + PrepareEnd fail must still kill dragon: ${rA.outcomes.join(' -> ')}`)
    assert.ok(rA.steps.includes('FindStronghold') && rA.steps.includes('EnterEnd') && rA.steps.includes('KillDragon'))

    // Case B: 12 eyes + 0 beds + sword/bow only, PrepareEnd exhausted
    const sSwordOnly = emptyWorld()
    sSwordOnly.dimension = 'overworld'
    sSwordOnly.resources = { eyes: 12, beds: 0, food: 6, food_points: 12, blocks: 64, water: 1 }
    sSwordOnly.inventory = { ender_eye: 12, stone_sword: 1, bow: 1, spectral_arrow: 12, water_bucket: 1 }
    const rB = await runTrajectory(sSwordOnly, { failStrategies: new Set(['PrepareEnd']) })
    assert.equal(rB.end, 'goal', `0 beds + sword/bow + PrepareEnd fail must still kill dragon: ${rB.outcomes.join(' -> ')}`)

    // Case C: Already underground in stronghold with portal lit (0 eyes left in bag), PrepareEnd exhausted
    const sLit = emptyWorld()
    sLit.dimension = 'overworld'
    sLit.position = { x: -1200, y: 20, z: -1000 }
    sLit.resources = { eyes: 0, beds: 4, food: 6, food_points: 12, blocks: 64, water: 1 }
    sLit.inventory = { red_bed: 4, iron_sword: 1, water_bucket: 1 }
    sLit.facts = { end_portal: knownFact(true), stronghold: knownFact(true), end_ready: knownFact(false) }
    const rC = await runTrajectory(sLit, { failStrategies: new Set(['PrepareEnd']) })
    assert.equal(rC.end, 'goal', `already-lit portal with 0 eyes must enter End & kill dragon: ${rC.outcomes.join(' -> ')}`)
    assert.ok(rC.steps.includes('EnterEnd') && rC.steps.includes('KillDragon'))
  })
})

test('Nether edge cases recover cleanly: broken pick + low HP (with/without portal) and bastions exhausted + 0 FR', async () => {
  await withSpeedrunDefaults(async () => {
    // Broken pick + low HP + food=0 + portal known -> returns home, recovers, finishes run
    const sHome = emptyWorld()
    sHome.dimension = 'the_nether'
    sHome.health = 8
    sHome.hunger = 8
    sHome.resources = { pearls: 0, rods: 0, food: 0, food_points: 0, blocks: 16 }
    sHome.facts = { nether_portal: knownFact(true), nether_tools_ready: knownFact(false), nether_pick_swings: knownFact(0) }
    const rHome = await runTrajectory(sHome)
    assert.equal(rHome.end, 'goal', `Nether broken pick with portal must recover: ${rHome.outcomes.join(' -> ')}`)
    assert.equal(rHome.steps[0], 'ReturnHomeForSupply')

    // Broken pick + low HP + food=0 + NO portal known -> AcquireNetherTools recovers in Nether
    const sNoPortal = emptyWorld()
    sNoPortal.dimension = 'the_nether'
    sNoPortal.health = 8
    sNoPortal.hunger = 8
    sNoPortal.resources = { pearls: 0, rods: 0, food: 0, food_points: 0, blocks: 16 }
    sNoPortal.facts = { nether_portal: knownFact(false), nether_tools_ready: knownFact(false), nether_pick_swings: knownFact(0) }
    const rNoPortal = await runTrajectory(sNoPortal)
    assert.equal(rNoPortal.end, 'goal', `Nether broken pick without portal must recover: ${rNoPortal.outcomes.join(' -> ')}`)
    assert.equal(rNoPortal.steps[0], 'AcquireNetherTools')

    // Bastions exhausted with 8/12 pearls, 0 gold, 0 FR -> HuntEndermen + no-FR GetBlazeRods -> KillDragon
    const sExh = emptyWorld()
    sExh.dimension = 'the_nether'
    sExh.resources = { pearls: 8, rods: 0, gold: 0, food: 6, food_points: 12, stone_tool: 1, blocks: 32 }
    sExh.facts = { bastions_exhausted: knownFact(true), bastion: knownFact(false), blaze_allowed: knownFact(true), fire_resistance_count: knownFact(0) }
    const rExh = await runTrajectory(sExh)
    assert.equal(rExh.end, 'goal', `bastions exhausted + 0 FR must reach goal: ${rExh.outcomes.join(' -> ')}`)
    assert.ok(rExh.steps.includes('HuntEndermen'))
    assert.ok(rExh.steps.includes('GetBlazeRods'))
    assert.equal(rExh.steps[rExh.steps.length - 1], 'KillDragon')
  })
})

test('Overworld deep-lava fallback, direct deep-portal entry, triangulation eye-break recovery, and low-HP End', async () => {
  await withSpeedrunDefaults(async () => {
    // Deep portal lit at y=-54 with food=1 enters Nether directly instead of climbing 118 blocks
    const sDeep = emptyWorld()
    sDeep.dimension = 'overworld'
    sDeep.position = { x: 100, y: -54, z: 50 }
    sDeep.health = 18
    sDeep.hunger = 10
    sDeep.resources = { stone_tool: 1, blocks: 64, food: 1, food_points: 4 }
    sDeep.facts = { portal: knownFact(true), portal_position: knownFact({ x: 101, y: -54, z: 50 }), nether_ready: knownFact(false) }
    const rDeep = await runTrajectory(sDeep)
    assert.equal(rDeep.end, 'goal')
    assert.equal(rDeep.steps[0], 'EnterNether', `deep portal must enter Nether immediately, got ${rDeep.steps[0]}`)

    // Surface lava missing (ScoutLava fails) -> DeepLavaPortal -> KillDragon
    const sNoSurf = emptyWorld()
    sNoSurf.dimension = 'overworld'
    sNoSurf.resources = { wood: 12, stone_tool: 1, bucket: 1, lighter: 1, water: 1, food: 6, food_points: 12, blocks: 64 }
    const rNoSurf = await runTrajectory(sNoSurf, { failStrategies: new Set(['ScoutLava']) })
    assert.equal(rNoSurf.end, 'goal')
    const descent = rNoSurf.steps.indexOf('DeepLavaPortal')
    assert.ok(descent > 0, 'a blind surface search must actually fail before the fallback is tested')
    assert.ok(rNoSurf.outcomes.slice(0, descent).every(outcome => outcome === 'ScoutLava:FAILURE'), rNoSurf.outcomes.join(' -> '))

    // 2 eyes broke during triangulation (10/12 left, portal lost) -> rebuilds portal, refills eyes, kills dragon
    const sBroke = emptyWorld()
    sBroke.dimension = 'overworld'
    sBroke.resources = { eyes: 10, stone_tool: 1, wood: 8, food: 6, food_points: 12, blocks: 32 }
    sBroke.facts = { portal: knownFact(false) }
    const rBroke = await runTrajectory(sBroke)
    assert.equal(rBroke.end, 'goal', `10/12 eyes with lost portal must recover: ${rBroke.outcomes.join(' -> ')}`)
    assert.ok(rBroke.steps.includes('EnterNether') && rBroke.steps.includes('KillDragon'))

    // Already in The End with low HP and 0 food/beds -> KillDragon stays reachable
    const sEnd = emptyWorld()
    sEnd.dimension = 'the_end'
    sEnd.health = 8
    sEnd.hunger = 10
    sEnd.resources = { beds: 0, food: 0, food_points: 0 }
    sEnd.inventory = { iron_sword: 1 }
    const rEnd = await runTrajectory(sEnd)
    assert.equal(rEnd.end, 'goal')
    assert.deepEqual(rEnd.steps, ['KillDragon'])
  })
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, NETHER } from '../src/speedrun-defaults'
import { loadCosts } from '../src/environments/cost-data'
import { emptyWorld, fact, usefulProgress, type WorldState } from '../src/core/world-state'
import { plan, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { applyCosts } from '../src/core/cost-model'
import { createCampaignIntelligence, type CampaignStage } from '../src/campaign/intelligence'

async function withEnvAsync<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

function withRealSpeedrunDefaults<T>(fn: () => Promise<T>): Promise<T> {
  const savedEnv = { ...process.env }
  for (const [k, v] of Object.entries({ ...DEFAULTS, ...NETHER })) if (process.env[k] === undefined) process.env[k] = v
  return fn().finally(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k]
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
}

function spawnWorld(tod = 1082): WorldState {
  const s = emptyWorld()
  s.position = { x: -3, y: 80, z: -8 }
  s.tod = tod
  s.facts = {
    nether_ready: fact(false, 'observed', 0),
    tod: fact(tod, 'observed', 0),
    nether_portal: fact(false, 'observed', 0),
    deep_lava_pick_swings: fact(0, 'observed', 0),
    nether_tools_ready: fact(false, 'observed', 0),
    nether_wood_seen: fact(false, 'observed', 0),
    nether_pick_swings: fact(0, 'observed', 0),
    fortress_explored: fact(0, 'observed', 0),
    fire_resistance_count: fact(0, 'observed', 0),
    fire_resistance_active: fact(false, 'observed', 0),
    bastion_gold_dug: fact(0, 'observed', 0),
    bastion_traded: fact(0, 'observed', 0),
    barter_exhausted: fact(false, 'observed', 0),
    blaze_allowed: fact(true, 'observed', 0),
    end_ready: fact(false, 'observed', 0),
    endermen_seconds_per_pearl: fact(900, 'observed', 0),
    bastions_exhausted: fact(false, 'observed', 0),
    dragon_dead: fact(false, 'observed', 0),
    night: fact(tod >= 12542 && tod <= 23459, 'observed', 0)
  }
  return s
}

function stage(name: string, ready: boolean, defer = false): CampaignStage {
  return { name, needed: () => true, ready: () => ready, defer: () => defer, done: () => false, run: async () => {} }
}

// ---------------------------------------------------------------------------
// 1. W3-1: Real spawn-to-dragon plan() with REAL speedrun-defaults.ts + REAL strategy-costs.json
// ---------------------------------------------------------------------------
test('wave3 W3-1: fresh spawn with REAL speedrun-defaults + strategy-costs.json plans complete chain to KillDragon', async () => {
  await withRealSpeedrunDefaults(async () => {
    const costs = loadCosts()
    assert.ok(costs.length > 0, 'real strategy-costs.json must load non-empty models')
    const registry = speedrunRegistry({
      eyes: 12, beds: 7, portalBuckets: 1,
      deepLava: process.env.ND_OW_DEEP_LAVA === '1',
      scoutBudgetMs: process.env.ND_OW_SCOUT_MS ? Number(process.env.ND_OW_SCOUT_MS) : undefined
    })
    applyCosts(registry, costs)

    for (const tod of [0, 1082, 6000, 11700, 13000]) {
      const p = plan(registry, spawnWorld(tod), dragonGoal)
      assert.equal(p.reason, 'goal', `tod=${tod}: expected complete goal plan, got ${p.reason}`)
      assert.ok(p.steps.length >= 10, `tod=${tod}: expected full multi-step chain, got ${p.steps.map(s => s.id).join(' -> ')}`)
      assert.equal(p.steps[0]?.id, 'AcquireWood', `tod=${tod}: Turn 1 at empty spawn must start with AcquireWood, not ${p.steps[0]?.id}`)
      assert.equal(p.steps[p.steps.length - 1]?.id, 'KillDragon', `tod=${tod}: plan must reach KillDragon`)
    }
  })
})

// ---------------------------------------------------------------------------
// 2. W3-1: Exact Wave 2 Turn-1 regression — createCampaignIntelligence.select() with unready downstream STAGES
// ---------------------------------------------------------------------------
test('wave3 W3-1: intelligence.select at Turn-1 spawn with unready stone/iron/nether/dragon stages plans AcquireWood->KillDragon (never unreachable / FindFood)', async () => {
  await withRealSpeedrunDefaults(async () => {
    const decisions: DecisionRecord[] = []
    const obs: any = {
      state: { dimension: 'overworld', pos: { x: -3, y: 80, z: -8 }, health: 20, food: 20, inventory: {}, replanRevision: 0 },
      situation: { night: false, surface: true, tod: 1082, pickLeft: 0, foes: 0 },
      known: {},
      facts: spawnWorld(1082).facts,
      elapsedMs: 1250,
      structureSearchMs: 0
    }
    const intel = createCampaignIntelligence({
      eyes: 12, beds: 7, now: () => 1250, sleep: async () => {},
      record: r => decisions.push(r),
      observe: async () => obs,
      call: async () => ({}),
      execute: async () => ({ outcome: 'SUCCESS', events: [] })
    })

    // Exact Turn-1 campaign stages table: only wood & food are ready(); all downstream stages are ready()===false!
    const turn1Stages: CampaignStage[] = [
      stage('wood', true),
      stage('stone', false),
      stage('food', true),
      stage('iron', false),
      stage('water', false),
      stage('cast', false),
      stage('diamond', false),
      stage('obsidian', false),
      stage('portal', false),
      stage('prep', false),
      stage('bastion', false),
      stage('nether', false),
      stage('pearls', false),
      stage('eyes', false),
      stage('endkit', false),
      stage('stronghold', false),
      stage('dragon', false)
    ]

    const picked = await intel.select(turn1Stages, () => false)
    assert.ok(picked, 'Turn-1 spawn must select a strategy')
    assert.equal(picked!.strategy?.id, 'AcquireWood', `Turn-1 spawn must select AcquireWood, got ${picked!.strategy?.id}`)
    assert.equal(decisions.some(d => d.reason === 'unreachable'), false, `must NEVER return unreachable at spawn: ${JSON.stringify(decisions.map(d => d.reason))}`)
    assert.equal(decisions.some(d => d.reason.startsWith('survival recovery')), false, 'must NEVER run FindFood survival recovery at hp=20 food=20')
    const goalDec = decisions.find(d => d.reason === 'goal')
    assert.ok(goalDec && goalDec.plan && goalDec.plan[0] === 'AcquireWood' && goalDec.plan.at(-1) === 'KillDragon',
      `expected complete plan AcquireWood -> ... -> KillDragon, got ${JSON.stringify(goalDec?.plan)}`)
  })
})

// ---------------------------------------------------------------------------
// 3. W3-1: rootExcluded respects immediate stage.defer() without breaking A* lookahead to KillDragon
// ---------------------------------------------------------------------------
test('wave3 W3-1: deferred direct stage (food.defer()===true) is excluded at depth 0 without making dragon plan unreachable', async () => {
  await withRealSpeedrunDefaults(async () => {
    const decisions: DecisionRecord[] = []
    const obs: any = {
      state: { dimension: 'overworld', pos: { x: 0, y: 64, z: 0 }, health: 14, food: 12, inventory: { stone_pickaxe: 1 }, replanRevision: 0 },
      situation: { night: false, surface: true, tod: 2000, pickLeft: 120, foes: 0 },
      known: {},
      facts: spawnWorld(2000).facts,
      elapsedMs: 60000,
      structureSearchMs: 0
    }
    const intel = createCampaignIntelligence({
      eyes: 12, beds: 7, now: () => 60000, sleep: async () => {},
      record: r => decisions.push(r),
      observe: async () => obs,
      call: async () => ({}),
      execute: async () => ({ outcome: 'SUCCESS', events: [] })
    })
    const stages: CampaignStage[] = [
      stage('food', true, true),  // deferred right now!
      stage('iron', true, false),
      stage('cast', false, false),
      stage('nether', false, false),
      stage('dragon', false, false)
    ]
    const picked = await intel.select(stages, () => false)
    assert.ok(picked)
    assert.notEqual(picked!.strategy?.skill, 'food', 'deferred food must not be picked as immediate step')
    assert.ok(['ScoutStructures', 'MineIron'].includes(picked!.strategy?.id ?? ''), `expected ScoutStructures/MineIron, got ${picked!.strategy?.id}`)
    assert.ok(decisions.some(d => d.reason === 'goal'), 'complete A* plan to KillDragon must still be reachable')
  })
})

// ---------------------------------------------------------------------------
// 4. W3-1: At hp=20 food=20 under owPause, unreachable fallback prefers OW alternative (AcquireWood) over FindFood
// ---------------------------------------------------------------------------
test('wave3 W3-1: under owPause at hp=20 food=20, OW alternative beats FindFood survival recovery; wounded hp=6 still gets survival recovery', async () => {
  await withEnvAsync({ ND_OW_PAUSE_CAUSE: '1', ND_OW_DEEP_LAVA: '1', ND_OW_SCOUT_MS: '90000' }, async () => {
    const decisions: DecisionRecord[] = []
    const obs: any = {
      state: { dimension: 'overworld', pos: { x: 0, y: 64, z: 0 }, health: 20, food: 20, inventory: {}, replanRevision: 0 },
      situation: { night: false, surface: true, tod: 1082, foes: 0 },
      known: {},
      facts: spawnWorld(1082).facts
    }
    const intel = createCampaignIntelligence({
      eyes: 12, beds: 7, now: () => 0, sleep: async () => {},
      record: r => decisions.push(r),
      observe: async () => obs,
      call: async () => ({}),
      execute: async () => ({ outcome: 'FAILURE', events: [] })
    })
    const stages = [stage('wood', true), stage('food', true)]
    // Pause AcquireStoneTools so full dragon chain is temporarily unreachable
    const pickedFull = await intel.select(stages, () => false, id => id === 'AcquireStoneTools')
    assert.equal(pickedFull?.strategy?.id, 'AcquireWood', `at hp=20 food=20 expected AcquireWood OW alternative, got ${pickedFull?.strategy?.id}`)
    assert.ok(decisions.some(d => d.reason === 'OW alternative after refusal'))

    // Now wounded & hungry (hp=6, food=12) -> survival recovery MUST fire
    decisions.length = 0
    obs.state.health = 6
    obs.state.food = 12
    const pickedHurt = await intel.select(stages, () => false, id => id === 'AcquireStoneTools')
    assert.equal(pickedHurt?.strategy?.id, 'FindFood', `when wounded (hp=6, food=12) expected FindFood survival recovery, got ${pickedHurt?.strategy?.id}`)
    assert.ok(decisions.some(d => d.reason === 'survival recovery: unreachable'))
  })
})

// ---------------------------------------------------------------------------
// 5. W3-1: Passive night flip & passive HP regen (19->20) do NOT count as PARTIAL progress for FindFood
// ---------------------------------------------------------------------------
test('wave3 W3-1: passive night flip and passive HP regen do not manufacture fake PARTIAL progress for FindFood', () => {
  const before = spawnWorld(12500)
  before.health = 19
  before.hunger = 20
  const afterNight = spawnWorld(13000)
  afterNight.health = 19
  afterNight.hunger = 20
  assert.equal(usefulProgress(before, afterNight), false, 'sun setting (night false->true) must NOT count as usefulProgress')

  const reg = speedrunRegistry({ eyes: 12, beds: 7 })
  const findFood = reg.get('FindFood')!
  assert.ok(findFood.progressCondition, 'FindFood must define an explicit food/bed progressCondition')
  const afterRegen = spawnWorld(12600)
  afterRegen.health = 20
  afterRegen.hunger = 20
  assert.equal(findFood.progressCondition!(before, afterRegen), false, 'passive HP regen 19->20 with 0 food gained must NOT count as FindFood progress')
  afterRegen.resources.food = 2
  assert.equal(findFood.progressCondition!(before, afterRegen), true, 'actually gaining food counts as FindFood progress')
})

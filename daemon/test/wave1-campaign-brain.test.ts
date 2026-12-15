import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { directorMethods } from '../src/rpc/director'
import { DEFAULTS, NETHER } from '../src/speedrun-defaults'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan, StrategicDirector, StrategyRegistry, type Strategy } from '../src/core/strategy'
import { applyCosts } from '../src/core/cost-model'
import { loadCosts } from '../src/environments/cost-data'
import { applyEffect, emptyWorld, fact, knows, type WorldState } from '../src/core/world-state'
import { worldFromObservation } from '../src/environments/mineflayer'
import { overworldPauseCause } from '../src/campaign/overworld-pause'
import { createCampaignIntelligence, type CampaignStage } from '../src/campaign/intelligence'
import { campaign } from './campaign-fixture'
import * as nightWork from '../src/night-work'
import * as route from '../src/route'

test('P0-C1: situation RPC serializes clean JSON-safe fight intel without circular entities', async () => {
  const circularEntity: any = { id: 42, name: 'creeper' }
  circularEntity.self = circularEntity
  const fakeBot: any = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 64, 0), isInWater: false, metadata: [0], onGround: true, effects: {}, equipment: [] },
    health: 18, food: 18, oxygenLevel: 20, isSleeping: false,
    game: { dimension: 'overworld' },
    time: { timeOfDay: 6000, day: 1 },
    registry: { effectsByName: {} },
    blockAt: () => ({ name: 'air', boundingBox: 'empty', skyLight: 15, light: 0 }),
    inventory: { items: () => [{ name: 'iron_sword', count: 1 }], slots: [], emptySlotCount: () => 30 },
    entities: {
      1: {
        id: 1, name: 'creeper', isValid: true,
        position: new Vec3(4, 64, 0),
        metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
        equipment: []
      }
    },
    canSeeBlock: () => true,
    raycast: () => null
  })
  const session: any = {
    bot: fakeBot,
    require: () => fakeBot,
    immediate: async (fn: () => any) => fn(),
    autopilot: { buriedBy: () => false }
  }
  const director: any = { session, lastHurt: 0 }
  const methods = directorMethods({ session, director } as any)
  const raw = await methods.situation()
  // Must survive strict JSON round-trip (RPC transport)
  const wire = JSON.parse(JSON.stringify(raw))
  assert.ok(wire.fight, 'situation RPC must include serialized fight object, not undefined')
  assert.ok(Array.isArray(wire.fight.order), 'fight.order must be serialized')
  assert.equal(typeof wire.fight.expectedDamage, 'number')
  assert.equal(typeof wire.fight.verdict, 'string')
  assert.deepEqual(wire.fight.first, wire.fight.order[0] ?? null)
  assert.equal(wire.fight.order[0]?.name, 'creeper')

  // Verify downstream consumers use live fight.order & expectedDamage
  const withFight = nightWork.price({ walls: 2, roof: false, floor: true, sealed: false, block: 0, sky: 0, hp: 16, night: true,
    fight: { order: [{ name: 'zombie', dist: 4, hit: 3, dps: 3, ranged: false }] } }, 10)
  const withoutFight = nightWork.price({ walls: 2, roof: false, floor: true, sealed: false, block: 0, sky: 0, hp: 16, night: true,
    fight: undefined }, 10)
  assert.ok(withFight > withoutFight, 'live fight.order must increase nightWorkSafety.price')

  const riskWithFoes = route.routeActRisk({ hp: 14, canEat: true, foeDamage: 14, digging: true })
  const riskNoFoes = route.routeActRisk({ hp: 14, canEat: true, foeDamage: 0, digging: true })
  assert.equal(riskWithFoes.refuse, true)
  assert.equal(riskNoFoes.refuse, false)
})

test('P0-C2 & P0-C3: speedrun-defaults + real strategy-costs.json keeps FR profitable, removes rigid FR reserve gate, and avoids Nether unreachable', () => {
  assert.equal(NETHER.ND_BLZ_FR_RESERVE, undefined, 'rigid ND_BLZ_FR_RESERVE hard gate must not be enabled by default')
  assert.equal(DEFAULTS.ND_OW_SCOUT_MS, '60000')
  for (const k of ['ND_GRAPH_TOOLS_PRICE', 'ND_GRAPH_HP_PRICE', 'ND_GRAPH_BARTER_FR', 'ND_GRAPH_END_ORDER',
    'ND_NE_HOME_PRICE', 'ND_NE_TOOLS_SOFT', 'ND_BAST_GOLD_ON', 'ND_OW_NIGHT_TRIP', 'ND_OW_DAWN_STAY_DOWN', 'ND_OW_DEEP_LAVA']) {
    assert.equal(DEFAULTS[k], '1', `expected ${k}=1 in speedrun-defaults`)
  }
  for (const k of ['ND_BLZ_DODGE', 'ND_BLZ_SEEN_FIGHT', 'ND_NE_GOLD_FIRST', 'ND_NE_REFUGE_HOLE', 'ND_SWAT_UP']) {
    assert.equal(NETHER[k], '1', `expected ${k}=1 in NETHER defaults`)
  }

  const prev: Record<string, string | undefined> = {}
  const merged = { ...DEFAULTS, ...NETHER }
  for (const [k, v] of Object.entries(merged)) { prev[k] = process.env[k]; process.env[k] = v }
  try {
    const reg = speedrunRegistry({ eyes: 12, beds: 5, portalBuckets: 1, scoutBudgetMs: 60000, deepLava: true })
    applyCosts(reg, loadCosts())

    // (a) 12 pearls, 0 rods, 16 gold, 0 FR -> AcquireFireResistance must beat raw no-FR GetBlazeRods even after loadCosts()
    const wsFr = worldFromObservation({
      state: { dimension: 'the_nether', pos: { x: 0, y: 64, z: 0 }, health: 20, food: 20,
        inventory: { iron_pickaxe: 1, stone_sword: 1, shield: 1, ender_pearl: 12, gold_ingot: 16, cooked_beef: 6 } },
      known: { portal: { x: 0, y: 64, z: 0 }, fortress: { x: 100, y: 64, z: 0 }, bastion: { x: 80, y: 64, z: 0 } },
      facts: { nether_tools_ready: fact(true, 'observed', 0), blaze_allowed: fact(true, 'observed', 0), fire_resistance_count: fact(0, 'observed', 0) }
    }, 0)
    const pFr = plan(reg, wsFr, dragonGoal)
    assert.equal(pFr.reason, 'goal')
    assert.equal(pFr.steps[0]?.id, 'AcquireFireResistance', `expected AcquireFireResistance first, got ${pFr.steps.map(s => s.id).join(' -> ')}`)

    // (b) Wounded HP=8, 0 food, 250/260 iron pick swings, 12 pearls, 0 rods, nether_portal known -> must NOT be unreachable
    const wsWounded = worldFromObservation({
      state: { dimension: 'the_nether', pos: { x: 0, y: 64, z: 0 }, health: 8, food: 14,
        inventory: { iron_pickaxe: 1, stone_sword: 1, ender_pearl: 12 } },
      known: { portal: { x: 0, y: 64, z: 0 }, fortress: { x: 100, y: 64, z: 0 } },
      facts: { nether_tools_ready: fact(false, 'observed', 0), nether_pick_swings: fact(250, 'observed', 0),
        blaze_allowed: fact(true, 'observed', 0), nether_portal: fact(true, 'observed', 0),
        nether_portal_position: fact({ x: 10, y: 64, z: 0 }, 'observed', 0) }
    }, 0)
    const pWounded = plan(reg, wsWounded, dragonGoal)
    assert.equal(pWounded.reason, 'goal', `wounded Nether state must remain reachable, got ${pWounded.reason}`)
  } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})

test('P0-C4: quantized overworldPauseCause stops hunger/junk/action thrash while keeping real changes, and director.reset clears exhaustion', async () => {
  const base: any = {
    state: { dimension: 'overworld', health: 20, food: 20, inventory: { stone_pickaxe: 1, bucket: 1 }, tactics: { threatLevel: 0, action: null } },
    situation: { night: false, dusk: false, surface: true, inWater: false },
    known: { lava: { x: 50, y: 64, z: 0 } }
  }
  const c0 = overworldPauseCause(base)
  // 1-point hunger tick, 1-point regen, junk items, and transient 'look' action must NOT change cause
  const drifted = structuredClone(base)
  drifted.state.food = 19
  drifted.state.health = 19.5
  drifted.state.inventory.wheat_seeds = 4
  drifted.state.inventory.rotten_flesh = 2
  drifted.state.inventory.dirt = 12
  drifted.state.tactics.action = 'look'
  assert.equal(overworldPauseCause(drifted), c0, 'noise (1 food tick, junk items, transient look) must not reopen paused strategy')

  // Real changes MUST change cause
  const gotIron = structuredClone(base); gotIron.state.inventory.iron_ingot = 3
  assert.notEqual(overworldPauseCause(gotIron), c0)
  const hurtBand = structuredClone(base); hurtBand.state.health = 14
  assert.notEqual(overworldPauseCause(hurtBand), c0)
  const shoreAction = structuredClone(base); shoreAction.state.tactics.action = 'shore'
  assert.notEqual(overworldPauseCause(shoreAction), c0)

  // StrategicDirector.reset() clears exhausted strategies
  const strat: Strategy = {
    id: 'Flaky', skill: 'flaky', version: 1, preconditions: s => !knows(s, 'done'),
    expectedEffects: { facts: { done: true } }, estimateCost: () => 20, estimateRisk: () => 0,
    timeoutMs: 1000, successCondition: (_b, a) => knows(a, 'done'), retryCondition: () => false
  }
  const reg = new StrategyRegistry().register(strat)
  const state = emptyWorld()
  const env = { observe: async () => state, execute: async () => ({ outcome: 'FAILURE' as const, events: [] }), cancel: async () => {}, now: () => 0, sleep: async () => {} }
  const dir = new StrategicDirector(reg, env, { goal: s => knows(s, 'done'), maxFailures: 2 })
  await dir.run(strat); await dir.run(strat)
  assert.equal(dir.canRun(strat, state), false)
  dir.reset()
  assert.equal(dir.canRun(strat, state), true, 'director.reset() must clear exhausted strategies on dawn/death/relocation')
})

test('P0-C5: empty 128m sky lava survey is recorded and suppresses stationary tower repeats within 96 blocks', async () => {
  const state: any = { health: 20, food: 20, dimension: 'overworld', pos: { x: 181, y: 69, z: 9 },
    inventory: { stone_pickaxe: 2, cobblestone: 64, water_bucket: 1, flint_and_steel: 1 } }
  const sit: any = { surface: true, night: false, dusk: false, inWater: false, foes: 0 }
  let surveys = 0
  const c = campaign(state, sit, (method, params) => {
    if (method === 'portal_natural' && params.mode === 'survey') {
      surveys++
      return { best: null, sites: [] }
    }
    return {}
  }, { env: { ND_OW_DEEP_LAVA: '1' } })
  await c.act('portal_natural', { mode: 'survey', radius: 128 })
  assert.equal(surveys, 1)
  assert.equal((await c.intelligenceObservation()).facts.lava_empty_searches.value, 1)
  state.pos.x++
  await c.act('portal_natural', { mode: 'survey', radius: 128 })
  assert.equal((await c.intelligenceObservation()).facts.lava_empty_searches.value, 1, 'same view still counts once')
  // Step 1 block away — must still be marked surveyed inside 96 bl., while 120 bl. away is fresh
  const stateMod = require('../campaign/state')
  stateMod.clearEmptySkySurveys()
  stateMod.addEmptySkySurvey({ x: 181, z: 9 })
  assert.equal(stateMod.nearEmptySkySurvey({ x: 182, z: 10 }, 96), true)
  assert.equal(stateMod.nearEmptySkySurvey({ x: 300, z: 9 }, 96), false)
  stateMod.clearEmptySkySurveys()
})

test('P0-C6: lookahead chains travel position & dusk risk, safe tactical_released does not abort, and deferred stage is not bypassed via special', async () => {
  // 1. Travel chaining via applyEffect position propagation
  const reg = speedrunRegistry({ eyes: 12, beds: 5, portalBuckets: 1, scoutBudgetMs: 0 })
  const wsA = emptyWorld()
  wsA.position = { x: 0, y: 64, z: 0 }
  wsA.resources = { stone_tool: 1, food: 6, water: 1 }
  wsA.facts.village = fact(true, 'observed', 0)
  wsA.facts.village_position = fact({ x: 200, y: 64, z: 0 }, 'observed', 0)
  wsA.facts.shipwreck = fact(true, 'observed', 0)
  wsA.facts.shipwreck_position = fact({ x: -200, y: 64, z: 0 }, 'observed', 0)
  wsA.facts.lava = fact(true, 'observed', 0)
  wsA.facts.lava_position = fact({ x: 220, y: 64, z: 0 }, 'observed', 0)
  // Village is East (+200) right next to Lava (+220); Shipwreck is West (-200) opposite to Lava (+220).
  const villageEff = reg.get('VillageIron')!.expectedEffects
  const afterVillage = applyEffect(wsA, typeof villageEff === 'function' ? villageEff(wsA) : villageEff)
  assert.deepEqual(afterVillage.position, { x: 200, y: 64, z: 0 }, 'applyEffect must project target position for downstream travelTicks')

  // 2. Dusk exposure surcharge increases risk when tod approaches night
  const day = emptyWorld(); day.tod = 2000; day.resources = { stone_tool: 1, food: 6, water: 1, bucket: 1, lighter: 1 }; day.facts.lava = fact(true, 'observed', 0)
  const dusk = emptyWorld(); dusk.tod = 11700; dusk.resources = { ...day.resources }; dusk.facts.lava = fact(true, 'observed', 0)
  assert.ok(reg.get('LavaPoolPortal')!.estimateRisk(dusk) > reg.get('LavaPoolPortal')!.estimateRisk(day), 'approaching dusk must raise surface-exposed risk')

  // 3. intelligence.select respects defer() on direct stage skill (food) without blocking separate EatFood
  const obs: any = {
    state: { dimension: 'overworld', pos: { x: 0, y: 64, z: 0 }, health: 14, food: 12, inventory: { stone_pickaxe: 1 } },
    situation: { night: false, surface: true }, known: {}
  }
  const intel = createCampaignIntelligence({
    eyes: 12, beds: 5, now: () => 0, sleep: async () => {}, record() {},
    observe: async () => obs, call: async () => ({}), execute: async () => ({ outcome: 'SUCCESS', events: [] })
  })
  const deferredFood: CampaignStage = { name: 'food', needed: () => true, ready: () => true, defer: () => true, done: () => false, run: async () => {} }
  const picked = await intel.select([deferredFood], () => false)
  assert.notEqual(picked?.strategy?.skill, 'food', 'deferred food stage must not be bypassed through special dispatch')

  // 4. Fractional HP (0 < hp < 1) logs as hp1, never hp0
  const logs: string[] = []
  const cFrac = campaign({ health: 0.3, food: 16, dimension: 'overworld', pos: { x: 0, y: 64, z: 0 }, inventory: {} },
    { foes: 0, surface: true }, () => ({}), { logs })
  await cFrac.act('observe', { radius: 8 })
  assert.ok(logs.some(l => l.includes('hp1')), `fractional alive HP 0.3 must display hp1, got: ${logs.join(' | ')}`)
  assert.equal(logs.some(l => l.includes('hp0')), false)

  // 5. Clean tactical_released without damage/threat/revision change does NOT abort active strategy
  const stateMod = require('../campaign/state')
  const obsMod = require('../campaign/observe')
  stateMod.setStrategyExecuting(true)
  stateMod.setStrategyInterrupted(false)
  stateMod.setTacticalRevision(5)
  obsMod.acceptResult({ status: 'done', state: { health: 20, food: 20, replanRevision: 5, tactics: { threatLevel: 0 } }, events: [{ type: 'tactical_released' }] })
  assert.equal(stateMod.strategyInterrupted, false, 'clean tactical_released without injury must not abort strategy')
  obsMod.acceptResult({ status: 'done', state: { health: 14, food: 20, replanRevision: 5, tactics: { threatLevel: 0 } }, events: [{ type: 'tactical_released' }, { type: 'damage' }] })
  assert.equal(stateMod.strategyInterrupted, true, 'tactical_released with damage must still interrupt strategy')
  stateMod.setStrategyExecuting(false)
  stateMod.setStrategyInterrupted(false)
})

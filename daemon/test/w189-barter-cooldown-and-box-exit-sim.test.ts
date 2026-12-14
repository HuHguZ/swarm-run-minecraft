'use strict'
// Wave 189 offline behavioral E2E simulator for small-gold PiglinBarter cooldown/breakout + sealed-box HuntEndermen guard
// (purely behavioral, zero source-regex assertions):
// 1) Exact w188-l25/slot-1@23..31m replay (real strategy-bridge.ts via campaignVm): gold_ingot=9, pearls(seek) returns
//    'не сдвинуться с места' -> triggers relocateForBarter, returns FAILURE (0 bastion(barter)) when stuck; after 2 empty
//    rounds triggers 3-min small-gold cooldown (0 RPC spam); lifts immediately once gold >= 18 and barters cleanly;
// 2) Zero-pick PiglinBarter (w188-l25/slot-1@31m): with 0 pickaxes and 0 spent in seek, NEVER calls sealed
//    bastion(mode='barter') (impossible without pickaxe) — returns FAILURE cleanly;
// 3) Exact w188-l3/slot-3@55..56m replay (real stages/end.ts via campaignVm): inside a sealed 4/4 box without gold armor,
//    after explore(warped_nylium) returns 'пути нет', stagePearls uses closed nether_tunnel (0 open goto calls!),
//    and with 0 picks stays safe (0 goto, 0 nether_tunnel);
// 4) Full StrategicDirector E2E from w188-l25/slot-1@15m (gold=9, bastion=true, hp=20): failed PiglinBarter on 9 ingots
//    never loops 49m — pivots to BastionBarter (mines gold + barters 14 pearls + 2 FR) -> FindFortress -> GetBlazeRods(7)
//    -> CraftEyes -> LeaveNether (netherPass===true) -> KillDragon.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any,
  opts: { pickLeft?: number, sealed?: boolean, foes?: number, initScript?: string } = {}
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const pickLeft = opts.pickLeft ?? 250
  const foes = opts.foes ?? 0
  const work = opts.sealed ? { sealed: true } : { sealed: false }
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes, surface: false, timeOfDay: 14000, pickLeft, armed: true, work, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: ${foes}, surface: false, pickLeft: ${pickLeft}, armed: true, work: ${JSON.stringify(work)}, verdict: 'ок' };
    ${opts.initScript || ''}
    module.exports = {
      known,
      calls: testCalls,
      observe: () => intelligence.environment.observe(),
      runPearlsStage: () => stageRun('pearls')(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_BARTER_SEEK: '1', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W189-1: w188-l25/slot-1@23m (gold_ingot=9, не сдвинуться с места) relocates, enforces small-gold cooldown, and lifts cooldown at gold >= 18', async () => {
  const st: any = ready({
    gold_ingot: 9,
    stone_pickaxe: 1,
    iron_sword: 1,
    golden_boots: 1,
    cooked_mutton: 6,
    flint_and_steel: 2
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.dimension = 'the_nether'
  st.pos = { x: -126, y: 64, z: -41 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'бастион (ад)': { x: -94, y: 67, z: 4, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T03:07:00Z', places: { ...places }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      if ((st.inventory.gold_ingot || 0) >= 18) {
        const spent = st.inventory.gold_ingot
        st.inventory.gold_ingot = 0
        st.inventory.ender_pearl = 12
        return { spent, pearls: 12, stopped: 'золото кончилось' }
      }
      return { spent: 0, pearls: 0, stopped: 'не сдвинуться с места: обход → -126,-73: No path to the goal!' }
    }
    if (method === 'nether_tunnel' || method === 'goto') {
      return { ok: false, stopped: 'No path to the goal!' }
    }
    return { ok: true }
  })

  await bridge.observe()
  // Round 1 & 2: relocate fails -> returns FAILURE, NEVER falls through into bastion(mode='barter')
  const r1 = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const r2 = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(r1.outcome, 'FAILURE')
  assert.equal(r2.outcome, 'FAILURE')
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'bastion' && c.params?.mode === 'barter'),
    false,
    'must NEVER fall through into bastion(mode=barter) when seek reports не сдвинуться с места and relocate fails'
  )

  // Round 3: triggers 3-min small-gold cooldown immediately with 0 pearls(seek) RPCs!
  const callsBeforeR3 = bridge.calls.length
  const r3 = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(r3.outcome, 'FAILURE')
  assert.equal(
    bridge.calls.slice(callsBeforeR3).some((c: any) => c.method === 'pearls' || c.method === 'bastion'),
    false,
    'small-gold cooldown must skip seek/barter RPCs immediately so Director switches to gold mining or fortress'
  )

  // Once more gold is mined (>= 18 ingots), cooldown lifts immediately and barters cleanly!
  st.inventory.gold_ingot = 27
  await bridge.observe()
  const r4 = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(r4.outcome, 'SUCCESS', `cooldown must lift at gold >= 18, got ${JSON.stringify(r4)}`)
  assert.equal(st.inventory.ender_pearl, 12)
})

test('W189-2: zero-pick PiglinBarter (w188-l25/slot-1@31m) never calls sealed bastion(mode=barter) when seek spends 0', async () => {
  const st: any = ready({
    gold_ingot: 9,
    iron_sword: 1,
    golden_boots: 1,
    cooked_mutton: 6
  })
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  delete st.inventory.diamond_pickaxe
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.dimension = 'the_nether'
  st.pos = { x: -128, y: 57, z: -72 }

  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T03:08:00Z', places: {}, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      return { spent: 0, pearls: 0, stopped: 'время вышло' }
    }
    return { ok: true }
  }, { pickLeft: 0 })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(res.outcome, 'FAILURE')
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'bastion' && c.params?.mode === 'barter'),
    false,
    `with 0 picks must never call sealed bastion(mode=barter); calls=${JSON.stringify(bridge.calls)}`
  )
})

test('W189-3: w188-l3/slot-3@55..56m stagePearls inside sealed 4/4 box uses closed nether_tunnel (never open goto) and stays safe with 0 picks', async () => {
  // Case A: sealed 4/4 box without gold armor, WITH iron_pickaxe -> uses closed nether_tunnel, 0 open goto!
  const stA: any = ready({
    iron_pickaxe: 1,
    stone_sword: 1,
    cooked_mutton: 4,
    netherrack: 96,
    flint_and_steel: 1
  })
  delete stA.inventory.ender_eye
  delete stA.inventory.ender_pearl
  delete stA.inventory.golden_boots
  delete stA.inventory.golden_helmet
  stA.armor = { head: null, torso: null, legs: null, feet: null }
  stA.dimension = 'the_nether'
  stA.pos = { x: 27, y: 53, z: -31 }
  stA.health = 20
  stA.food = 20

  const bridgeA = loadBridge(stA, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T03:14:00Z', places: {}, deaths: [] } }
    if (method === 'explore') return { found: false, note: 'пути нет ни в одну из 8 сторон' }
    if (method === 'perceive') return { entities: [] }
    if (method === 'nether_tunnel') return { ok: true, moved: 12 }
    return { ok: true }
  }, { sealed: true, foes: 0, initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeA.observe()
  await bridgeA.runPearlsStage().catch(() => {})
  assert.equal(
    bridgeA.calls.some((c: any) => c.method === 'goto'),
    false,
    `must NEVER break out of sealed 4/4 box with open goto; calls=${JSON.stringify(bridgeA.calls)}`
  )
  assert.equal(
    bridgeA.calls.some((c: any) => c.method === 'nether_tunnel'),
    true,
    `with pickaxe inside sealed box must relocate via closed nether_tunnel; calls=${JSON.stringify(bridgeA.calls)}`
  )

  // Case B: sealed 4/4 box with 0 picks -> neither open goto nor nether_tunnel!
  const stB: any = ready({ stone_sword: 1, cooked_mutton: 4, netherrack: 96 })
  delete stB.inventory.stone_pickaxe
  delete stB.inventory.iron_pickaxe
  delete stB.inventory.diamond_pickaxe
  delete stB.inventory.ender_eye
  delete stB.inventory.ender_pearl
  stB.armor = { head: null, torso: null, legs: null, feet: null }
  stB.dimension = 'the_nether'
  stB.pos = { x: 27, y: 53, z: -31 }

  const bridgeB = loadBridge(stB, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T03:14:00Z', places: {}, deaths: [] } }
    if (method === 'explore') return { found: false, note: 'пути нет ни в одну из 8 сторон' }
    if (method === 'perceive') return { entities: [] }
    return { ok: true }
  }, { pickLeft: 0, sealed: true, foes: 1, initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeB.observe()
  await bridgeB.runPearlsStage().catch(() => {})
  assert.equal(bridgeB.calls.some((c: any) => c.method === 'goto'), false, 'with 0 picks inside sealed box must NOT call goto')
  assert.equal(bridgeB.calls.some((c: any) => c.method === 'nether_tunnel'), false, 'with 0 picks inside sealed box must NOT call nether_tunnel')
})

test('W189-4: StrategicDirector pivots cleanly from failing 9-ingot PiglinBarter to BastionBarter -> FindFortress -> GetBlazeRods -> netherPass -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -126, y: 64, z: -41 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -241, y: 66, z: -385 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -35, y: 65, z: -55 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(360, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 67, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 2, iron: 1, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 6, food_points: 36, bucket: 2, water: 1, lighter: 2, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 9, blocks: 200, shield: 1
  }
  s.inventory = {
    gold_ingot: 9, stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1,
    cooked_mutton: 6, golden_boots: 1, water_bucket: 1, flint_and_steel: 2, white_bed: 4, shield: 1
  }

  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(s)
  const executed: string[] = []
  let netherPassAtExit = false
  let piglinBarterFails = 0
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { state.elapsedMs += ms },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      state.elapsedMs += 20_000
      switch (id) {
        case 'PiglinBarter':
          piglinBarterFails++
          return { outcome: 'FAILURE', reason: 'бартер с малым золотом без торговцев', events: [] }
        case 'BastionBarter':
          state.resources.gold = 0
          state.resources.pearls = 14
          state.inventory.gold_ingot = 0
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: -19, y: 49, z: 64 })
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, state.resources.pearls - 12)
          state.resources.rods = Math.max(0, state.resources.rods - 6)
          state.inventory.ender_eye = 12
          state.inventory.ender_pearl = state.resources.pearls
          state.inventory.blaze_rod = state.resources.rods
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: -241, y: 66, z: -385 }
          netherPassAtExit = netherPass({
            dimension: state.dimension, health: state.health, deaths: 0,
            inventory: state.inventory, eyesNeed: 12
          })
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
  for (let i = 0; i < 35; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.ok(piglinBarterFails <= 3, `must NOT loop 49m on failing 9-ingot PiglinBarter; fails=${piglinBarterFails}`)
  assert.equal(executed.includes('BastionBarter'), true, `must pivot to BastionBarter; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

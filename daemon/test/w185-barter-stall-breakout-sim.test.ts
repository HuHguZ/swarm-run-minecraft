'use strict'
// Wave 185 offline behavioral E2E simulator for gold_ingot=72 barter-stall breakout & zero-pick PiglinBarter escape
// (purely behavioral, zero source-regex assertions):
// 1) Exact w184-l3/slot-1@148m replay (real strategy-bridge.ts via campaignVm): gold_ingot=72, hp=20, stone_pickaxe=1
//    at (138,46,45) with barterZero=3 & barterRelocateAttempt=2 — when nether_tunnel is blocked by blackstone,
//    relocateForBarter falls back to open-walk goto(descent:false), resets barterZero, and drains 72 ingots via
//    pearls(seek) to >=12 pearls + 2 FR without entering the Endermen livelock;
// 2) Exact w184-l25/slot-1@52..60m zero-pick replay (real strategy-bridge.ts): gold_ingot=14, 0 picks, hp=20 at
//    (-108,47,14) hits piglin_brute -> relocateForBarter walks out via goto(descent:false) (0 nether_tunnel), retries
//    pearls(seek), and trades all 14 ingots with 0 bastion(mode=barter) calls;
// 3) Barter-stall livelock breaker: if all relocation angles fail and Endermen fallback makes 0 progress twice,
//    PiglinBarter returns FAILURE (never infinite INTERRUPTED/SUCCESS);
// 4) Full StrategicDirector E2E from exact w184-l3/slot-1@148m (gold=72, hp=20, bastion=true, fortress=unknown) ->
//    PiglinBarter (14 pearls + 2 FR) -> FindFortress -> GetBlazeRods(7) -> CraftEyes -> LeaveNether (netherPass===true)
//    -> FindStronghold -> EnterEnd -> KillDragon with 0 ReturnHomeForSupply.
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

function loadBarterBridge (
  state: any,
  handle: (method: string, params: any) => any,
  opts: { pickLeft?: number, initScript?: string } = {}
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const pickLeft = opts.pickLeft ?? 120
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: ${pickLeft}, armed: true, verdict: 'ок' };
    ${opts.initScript || ''}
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
    env: { ND_BARTER_SEEK: '1', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W185-1: w184-l3/slot-1@148m (gold_ingot=72, barterZero=3, relocate=2) breaks out via goto fallback and drains 72 ingots into 12+ pearls + FR', async () => {
  const st: any = ready({
    gold_ingot: 72,
    stone_pickaxe: 1,
    stone_sword: 1,
    bread: 5,
    golden_carrot: 4,
    blackstone: 464,
    netherrack: 64
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.dimension = 'the_nether'
  st.pos = { x: 138, y: 46, z: 45 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: 25, y: 64, z: 13, dimension: 'overworld' },
    'портал (ад)': { x: 3, y: 64, z: 2, dimension: 'the_nether' },
    'бастион (ад)': { x: 110, y: 46, z: 45, dimension: 'the_nether' }
  }

  const bridge = loadBarterBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T01:13:00Z', places: { ...places }, deaths: [] } }
    if (method === 'nether_tunnel') {
      // Blocked by blackstone wall at (138,46,45) -> 0 blocks moved
      return { ok: false, stopped: 'не сломал blackstone' }
    }
    if (method === 'goto') {
      // Open-walk escape breaks out 38 blocks away from bastion cellar!
      st.pos = { x: params.x, y: 54, z: params.z }
      return { reached: true }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      const distFromBastion = Math.hypot(st.pos.x - 110, st.pos.z - 45)
      assert.ok(distFromBastion >= 40, `must trade outside bastion, dist=${distFromBastion}`)
      st.inventory.gold_ingot = 0
      st.inventory.ender_pearl = 14
      st.inventory.potion = 2
      return { spent: 72, pearls: 14, stopped: 'золото кончилось' }
    }
    return { ok: true }
  }, { initScript: 'setBarterZero(3); barterRelocateAttempt = 2;' })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const obs = await bridge.observe()

  assert.equal(res.outcome, 'SUCCESS', `expected SUCCESS after goto breakout & barter, got ${JSON.stringify(res)}`)
  assert.equal(bridge.calls.some((c: any) => c.method === 'goto'), true, 'must fall back to open-walk goto when nether_tunnel moves 0 bl')
  assert.equal(bridge.calls.some((c: any) => c.method === 'explore' && /warped_nylium/.test(String(c.params?.block || ''))), false,
    'must NOT abandon 72 gold ingots to hunt Endermen after only 2 blocked tunnels')
  assert.ok(obs.resources.pearls >= 12, `expected >=12 pearls, got ${obs.resources.pearls}`)
  assert.equal(st.inventory.gold_ingot, 0)
})

test('W185-2: w184-l25/slot-1@52..60m zero-pick (gold_ingot=14, 0 picks) walks out from piglin_brute via goto (0 nether_tunnel) and barters cleanly', async () => {
  const st: any = ready({
    gold_ingot: 14,
    ender_pearl: 4,
    iron_sword: 2,
    cooked_mutton: 7,
    flint_and_steel: 2,
    netherrack: 104
  })
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  delete st.inventory.diamond_pickaxe
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -108, y: 47, z: 14 }
  st.health = 20
  st.food = 18

  const places: Record<string, any> = {
    'портал': { x: -236, y: 68, z: -386, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -56, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 67, z: 4, dimension: 'the_nether' }
  }
  let seekCalls = 0
  const bridge = loadBarterBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T01:01:00Z', places: { ...places }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCalls++
      if (seekCalls === 1) return { spent: 0, pearls: 0, stopped: 'piglin_brute вплотную — не отворачиваюсь' }
      st.inventory.gold_ingot = 0
      st.inventory.ender_pearl = 10
      return { spent: 14, pearls: 6, stopped: 'золото кончилось' }
    }
    if (method === 'goto') {
      st.pos = { x: params.x, y: 52, z: params.z }
      return { reached: true }
    }
    return { ok: true }
  }, { pickLeft: 0 })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const obs = await bridge.observe()

  assert.equal(res.outcome, 'SUCCESS', `expected SUCCESS, got ${JSON.stringify(res)}`)
  assert.equal(seekCalls, 2)
  assert.equal(bridge.calls.some((c: any) => c.method === 'nether_tunnel'), false, 'with 0 picks must skip nether_tunnel')
  assert.equal(bridge.calls.some((c: any) => c.method === 'goto'), true, 'with 0 picks must relocate via goto')
  assert.equal(bridge.calls.some((c: any) => c.method === 'bastion' && c.params?.mode === 'barter'), false)
  assert.equal(obs.resources.pearls, 10)
})

test('W185-3: barter-stall Endermen fallback returns FAILURE after consecutive 0-progress attempts (never infinite INTERRUPTED/SUCCESS loop)', async () => {
  const st: any = ready({
    gold_ingot: 72,
    stone_pickaxe: 1,
    bread: 5
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.dimension = 'the_nether'
  st.pos = { x: 138, y: 46, z: 45 }

  const places: Record<string, any> = {
    'бастион (ад)': { x: 110, y: 46, z: 45, dimension: 'the_nether' }
  }
  const bridge = loadBarterBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T01:13:00Z', places: { ...places }, deaths: [] } }
    if (method === 'nether_tunnel') {
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', state: st, detail: { stopped: 'не сломал blackstone' }, events: [{ type: 'tactical' }] } }
    }
    if (method === 'explore') return { stopped: 'пути нет ни в одну из 8 сторон' }
    return { ok: true }
  }, { initScript: 'setBarterZero(3); barterRelocateAttempt = 6;' })

  await bridge.observe()
  const r1 = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const r2 = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})

  assert.notEqual(r1.outcome, 'SUCCESS', `0-progress Endermen fallback must NOT return SUCCESS, got ${JSON.stringify(r1)}`)
  assert.equal(r2.outcome, 'FAILURE', `2nd consecutive 0-progress Endermen fallback must break livelock with FAILURE, got ${JSON.stringify(r2)}`)
})

test('W185-4: StrategicDirector E2E turns w184-l3/slot-1@148m (gold_ingot=72, hp=20) into netherPass === true -> KillDragon with 0 ReturnHomeForSupply', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 138, y: 46, z: 45 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 25, y: 64, z: 13 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 3, y: 64, z: 2 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(260, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 110, y: 46, z: 45 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(8, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 2, iron: 1, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 9, food_points: 54, bucket: 1, water: 1, lighter: 1, obsidian: 1,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 72, blocks: 528, shield: 1
  }
  s.inventory = {
    gold_ingot: 72, stone_pickaxe: 2, stone_sword: 1, bread: 5, golden_carrot: 4,
    blackstone: 464, netherrack: 64, water_bucket: 1, flint_and_steel: 1, white_bed: 4, shield: 1
  }

  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(s)
  const executed: string[] = []
  let netherPassAtExit = false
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
          setFact('fortress_position', { x: -40, y: 58, z: 80 })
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
          state.position = { x: 25, y: 64, z: 13 }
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
  for (let i = 0; i < 30; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(executed[0], 'PiglinBarter', `with gold=72 must immediately run PiglinBarter; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

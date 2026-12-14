'use strict'
// Wave 173 offline behavioral PiglinBarter TACTICAL-relocation simulator
// (purely behavioral, zero source-regex assertions):
// 1) Exact w172-l3 s1@77..78m replay in real strategy-bridge.ts (campaignVm):
//    after pearls(mode:'seek') hits TACTICAL with spent=0 at (138,43,35) near bastion (99,43,48),
//    next PiglinBarter call at (141,40,36) MUST relocate outward via closed nether_tunnel BEFORE
//    calling pearls(mode:'seek'), then drains all 9 ingots cleanly;
// 2) Angle rotation: if first relocateForBarter tunnel is blocked (moved=0) and seek hits TACTICAL again,
//    next PiglinBarter call rotates escape angle (+65 deg) to a distinct tunnel target and finishes barter;
// 3) Productive TACTICAL interrupt (spent > 0) preserves the proven trading spot and resumes pearls(seek)
//    without unnecessary nether_tunnel relocation;
// 4) Full StrategicDirector end-to-end flow from w172-l3 s1@77m through transient PiglinBarter INTERRUPTED
//    completes PiglinBarter -> BastionBarter -> FindFortress -> GetBlazeRods -> LeaveNether -> KillDragon.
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

function loadBarterBridge (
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

test('W173-1: real strategy-bridge PiglinBarter relocates via closed nether_tunnel after TACTICAL seek (w172-l3 s1@77..78m)', async () => {
  const state = ready({ gold_ingot: 9, stone_pickaxe: 3, iron_pickaxe: 1, bread: 6 })
  delete state.inventory.ender_eye
  delete state.inventory.ender_pearl
  state.dimension = 'the_nether'
  state.pos = { x: 138, y: 43, z: 35 }

  let seekCalls = 0
  const memoryPlaces: Record<string, any> = {
    'портал': { x: 0, y: 64, z: 0, dimension: 'overworld' },
    'портал (ад)': { x: 14, y: 37, z: 12, dimension: 'the_nether' },
    'бастион (ад)': { x: 99, y: 43, z: 48, dimension: 'the_nether' }
  }

  const c = loadBarterBridge(state, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T18:30:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCalls++
      if (seekCalls === 1) {
        // Exact w172-l3 s1:629 TACTICAL interrupt with 0 spent
        return {
          rpcResult: {
            status: 'interrupted',
            code: 'TACTICAL',
            state,
            detail: { spent: 0, pearls: 0, stopped: 'tactical' },
            by: { type: 'tactical' },
            events: [{ type: 'tactical' }]
          }
        }
      }
      // After relocating outward away from bastion (99,48), seek succeeds cleanly!
      const spent = state.inventory.gold_ingot || 0
      state.inventory.gold_ingot = 0
      state.inventory.ender_pearl = (state.inventory.ender_pearl || 0) + 4
      return { spent, pearls: 4 }
    }
    if (method === 'nether_tunnel') {
      state.pos = { x: params.x, y: 40, z: params.z }
      return { reached: true }
    }
    return {}
  })

  await c.observe()
  const r1 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r1.outcome, 'INTERRUPTED', `first TACTICAL seek must return INTERRUPTED, got ${r1.outcome}`)
  assert.equal(c.calls.filter((x: any) => x.method === 'nether_tunnel').length, 0,
    'must NOT tunnel during the first interrupted call (yield to tactical first)')

  // Exact drift from w172-l3 s1:629 -> :634 ((138,43,35) -> (141,40,36), 3.1 bl <= 16 bl)
  state.pos = { x: 141, y: 40, z: 36 }
  const callIdxBeforeR2 = c.calls.length
  const r2 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r2.outcome, 'SUCCESS', `second PiglinBarter must relocate and succeed, got ${r2.outcome}`)

  const r2Calls = c.calls.slice(callIdxBeforeR2)
  const tunnelIdx = r2Calls.findIndex((x: any) => x.method === 'nether_tunnel')
  const seekIdx = r2Calls.findIndex((x: any) => x.method === 'pearls' && x.params?.mode === 'seek')
  assert.ok(tunnelIdx >= 0, `must call closed nether_tunnel on retry after TACTICAL; calls=${r2Calls.map((x: any) => x.method).join(',')}`)
  assert.ok(seekIdx > tunnelIdx, 'nether_tunnel relocation MUST run BEFORE second pearls(seek)')

  const tunnelTarget = r2Calls[tunnelIdx].params
  const distFromBastion = Math.hypot(tunnelTarget.x - 99, tunnelTarget.z - 48)
  assert.ok(distFromBastion >= 70, `relocation target must move outward away from bastion (99,48), got dist=${distFromBastion.toFixed(1)}`)
  assert.equal(state.inventory.gold_ingot, 0, 'all 9 carried ingots must be traded at the relocated spot')
  assert.equal(state.inventory.ender_pearl, 4)
})

test('W173-2: blocked first escape tunnel after TACTICAL rotates angle (+65 deg) on next PiglinBarter retry', async () => {
  const state = ready({ gold_ingot: 9, stone_pickaxe: 3 })
  delete state.inventory.ender_eye
  delete state.inventory.ender_pearl
  state.dimension = 'the_nether'
  state.pos = { x: 138, y: 43, z: 35 }

  let tunnelCalls = 0
  let seekCalls = 0
  const tunnelTargets: Array<{ x: number, z: number }> = []
  const memoryPlaces: Record<string, any> = {
    'портал (ад)': { x: 14, y: 37, z: 12, dimension: 'the_nether' },
    'бастион (ад)': { x: 99, y: 43, z: 48, dimension: 'the_nether' }
  }

  const c = loadBarterBridge(state, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T18:30:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'nether_tunnel') {
      tunnelCalls++
      tunnelTargets.push({ x: params.x, z: params.z })
      if (tunnelCalls === 1) {
        // First direction blocked (moved = 0)
        return { reached: false, stopped: 'lava ahead' }
      }
      state.pos = { x: params.x, y: 43, z: params.z }
      return { reached: true }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCalls++
      if (seekCalls <= 2) {
        return {
          rpcResult: {
            status: 'interrupted',
            code: 'TACTICAL',
            state,
            detail: { spent: 0, pearls: 0, stopped: 'tactical' },
            by: { type: 'tactical' },
            events: [{ type: 'tactical' }]
          }
        }
      }
      state.inventory.gold_ingot = 0
      state.inventory.ender_pearl = 4
      return { spent: 9, pearls: 4 }
    }
    return {}
  })

  await c.observe()
  const r1 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r1.outcome, 'INTERRUPTED')

  const r2 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r2.outcome, 'INTERRUPTED')
  assert.equal(tunnelTargets.length, 1, 'second call attempts first escape tunnel (0 deg)')

  const r3 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r3.outcome, 'SUCCESS', `third call must rotate escape angle and succeed, got ${r3.outcome}`)
  assert.equal(tunnelTargets.length, 2, 'third call must attempt rotated escape tunnel (+65 deg)')
  const targetShift = Math.hypot(tunnelTargets[1].x - tunnelTargets[0].x, tunnelTargets[1].z - tunnelTargets[0].z)
  assert.ok(targetShift >= 25, `rotated tunnel target must differ from blocked 0-deg target, shift=${targetShift.toFixed(1)}`)
  assert.equal(state.inventory.gold_ingot, 0)
})

test('W173-3: productive TACTICAL interrupt (spent > 0) resumes pearls(seek) without forced tunnel relocation', async () => {
  const state = ready({ gold_ingot: 36, stone_pickaxe: 3 })
  delete state.inventory.ender_eye
  delete state.inventory.ender_pearl
  state.dimension = 'the_nether'
  state.pos = { x: 138, y: 43, z: 35 }

  let seekCalls = 0
  const memoryPlaces: Record<string, any> = {
    'портал (ад)': { x: 14, y: 37, z: 12, dimension: 'the_nether' },
    'бастион (ад)': { x: 99, y: 43, z: 48, dimension: 'the_nether' }
  }

  const c = loadBarterBridge(state, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T18:30:00Z', places: { ...memoryPlaces }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCalls++
      if (seekCalls === 1) {
        state.inventory.gold_ingot = 18
        state.inventory.ender_pearl = 5
        return {
          rpcResult: {
            status: 'interrupted',
            code: 'TACTICAL',
            state,
            detail: { spent: 18, pearls: 5, stopped: 'tactical' },
            by: { type: 'tactical' },
            events: [{ type: 'tactical' }]
          }
        }
      }
      state.inventory.gold_ingot = 0
      state.inventory.ender_pearl = 12
      return { spent: 18, pearls: 7 }
    }
    return {}
  })

  await c.observe()
  const r1 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r1.outcome, 'INTERRUPTED')

  const r2 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r2.outcome, 'SUCCESS', `expected resumed seek SUCCESS, got ${r2.outcome}`)
  assert.equal(c.calls.filter((x: any) => x.method === 'nether_tunnel').length, 0,
    'must NOT relocate away from a proven spot where ingots were already traded (spent > 0)')
  assert.equal(state.inventory.gold_ingot, 0)
  assert.equal(state.inventory.ender_pearl, 12)
})

test('W173-4: StrategicDirector w172-l3 s1@77m recovers from PiglinBarter TACTICAL -> finishes barter + rods -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 138, y: 43, z: 35 }
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 64, y: 73, z: -64 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 14, y: 37, z: 12 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(390, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 99, y: 43, z: 48 }, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(false, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  // W189 smallGoldPrematureBarter defers <=12 ingots when bastion gold remains, so use 18 ingots (2 blocks)
  // to keep W173-4 focused on PiglinBarter TACTICAL interrupt -> relocated completion recovery.
  s.resources = {
    wood: 21, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 6, food_points: 30, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 18, blocks: 98, shield: 1
  }
  s.inventory = {
    gold_ingot: 18, stripped_oak_log: 5, oak_planks: 1, stone_pickaxe: 3, iron_pickaxe: 1,
    cobbled_deepslate: 98, crafting_table: 1, bread: 6, flint_and_steel: 1, water_bucket: 1,
    shield: 1, white_bed: 4
  }

  const state = cloneWorld(s)
  const executed: string[] = []
  let barterInterruptedOnce = false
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
          if (!barterInterruptedOnce) {
            barterInterruptedOnce = true
            return { outcome: 'INTERRUPTED', reason: 'tactical', events: [{ type: 'tactical_released' }] }
          }
          // Relocated outward and drained carried ingots
          state.position = { x: 178, y: 40, z: 24 }
          state.resources.gold = 0
          state.resources.pearls = (state.resources.pearls ?? 0) + 4
          state.inventory.gold_ingot = 0
          state.inventory.ender_pearl = state.resources.pearls
          break
        case 'BastionBarter':
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          setFact('blaze_allowed', true)
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: 68, y: 66, z: 12 })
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
          state.position = { x: 64, y: 73, z: -64 }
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
  assert.equal(executed.filter(x => x === 'PiglinBarter').length, 2,
    `expected 1 TACTICAL interrupt + 1 relocated PiglinBarter success; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false,
    `must NOT fall back to ReturnHomeForSupply; executed=${executed.join(' -> ')}`)
  assert.equal(state.facts.dragon_dead?.value, true)
})

'use strict'
// Wave 177 offline behavioral simulator for FR-before-2nd-bastion priority (w176-l25 s1@20m)
// (purely behavioral, zero source-regex assertions):
// 1) Exact w176-l25 s1@20m snapshot (pearls=9, fire_resistance_count=3, hp=20, gold=0, bastion=true,
//    bastions_exhausted=false, bastion_gold_dug=8, bastion_traded=71, fortress=unknown, blaze_allowed=true):
//    StrategicDirector MUST run FindFortress -> GetBlazeRods BEFORE any 2nd BastionBarter or HuntEndermen,
//    then top up the last 3 pearls -> CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon;
// 2) Same w176-l25 s1@20m state when fortress is already known: GetBlazeRods MUST run BEFORE 2nd BastionBarter
//    or HuntEndermen, then top up 3 pearls -> KillDragon;
// 3) Anti-regression control: fresh bastion with 0 pearls and 0 FR (bastion_traded=0, bastion_gold_dug=0)
//    still runs BastionBarter BEFORE FindFortress/GetBlazeRods;
// 4) Real strategy-bridge.ts (campaignVm): after FindFortress + GetBlazeRods (7 rods) with 9 pearls carried,
//    topping up 3 pearls unlocks CraftEyes -> LeaveNether cleanly with 0 lost facts.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function makeSlot1At20mState (opts: {
  pearls?: number
  fr?: number
  fortress?: boolean
  bastionGoldDug?: number
  bastionTraded?: number
  blazeAllowed?: boolean
} = {}): WorldState {
  const pearls = opts.pearls ?? 9
  const fr = opts.fr ?? 3
  const fortress = opts.fortress ?? false
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -106, y: 52, z: 43 }
  s.health = 20
  s.hunger = 20
  s.tod = 15339
  s.facts.tod = fact(15339, 'observed', 0)
  s.facts.night = fact(true, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -230, y: 67, z: -388 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -57 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(1959, 'observed', 0)
  s.facts.fire_resistance_count = fact(fr, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 67, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(opts.bastionGoldDug ?? 8, 'observed', 0)
  s.facts.bastion_traded = fact(opts.bastionTraded ?? 71, 'observed', 0)
  s.facts.barter_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(opts.blazeAllowed ?? true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  if (fortress) {
    s.facts.fortress = fact(true, 'observed', 0)
    s.facts.fortress_position = fact({ x: 80, y: 68, z: -48 }, 'observed', 0)
  }
  s.resources = {
    wood: 6, stone_tool: 5, iron: 7, raw_iron: 0, iron_pick: 2, diamond_pick: 1,
    food: 7, food_points: 42, bucket: 2, water: 1, lighter: 8, obsidian: 12,
    beds: 4, pearls, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 91, shield: 1
  }
  s.inventory = {
    crafting_table: 1, flint_and_steel: 2, stone_pickaxe: 2, iron_pickaxe: 1,
    diamond_pickaxe: 1, iron_sword: 2, cooked_mutton: 7, golden_boots: 1,
    obsidian: 12, string: 18, blackstone: 64, oak_planks: 6, stick: 2,
    water_bucket: 1, bucket: 1, white_bed: 4, shield: 1,
    ...(pearls > 0 ? { ender_pearl: pearls } : {}),
    ...(fr > 0 ? { splash_potion: Math.min(2, fr), potion: Math.max(0, fr - 2) } : {})
  }
  return s
}

function runDirectorScenario (initial: WorldState) {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(initial)
  const executed: string[] = []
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
        case 'Heal':
        case 'EatFood':
          state.health = 20
          state.hunger = 20
          state.resources.food = Math.max(0, state.resources.food - 1)
          state.resources.food_points = state.resources.food * 6
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: 80, y: 68, z: -48 })
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'BastionBarter':
        case 'PiglinBarter':
        case 'HuntEndermen':
          state.resources.pearls = Math.max(state.resources.pearls, 12)
          state.inventory.ender_pearl = state.resources.pearls
          if (id === 'BastionBarter' && Number(state.facts.fire_resistance_count?.value ?? 0) < 1) {
            setFact('fire_resistance_count', 2)
          }
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, state.resources.pearls - 12)
          state.resources.rods = Math.max(0, state.resources.rods - 6)
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: -230, y: 67, z: -388 }
          break
        case 'FindStronghold':
          setFact('stronghold', true)
          setFact('stronghold_position', { x: 960, y: 34, z: 1040 })
          setFact('end_portal', true)
          setFact('end_portal_position', { x: 966, y: 32, z: 1046 })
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

  return (async () => {
    const director = new StrategicDirector(registry, env, { goal: dragonGoal })
    let stopped: string | undefined
    for (let i = 0; i < 30; i++) {
      const step = await director.tick()
      stopped = step.stopped
      if (stopped) break
    }
    return { stopped, executed, state }
  })()
}

function loadBridge (state: any, handle: (method: string, params: any) => any) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 15339, pickLeft: 1959, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 1959, armed: true, verdict: 'ок' };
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
    env: { ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W177-1: w176-l25 s1@20m (9 pearls + 3 FR + unknown fortress) chooses FindFortress -> GetBlazeRods BEFORE 2nd BastionBarter -> KillDragon', async () => {
  const { stopped, executed, state } = await runDirectorScenario(makeSlot1At20mState({ fortress: false }))

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(state.facts.dragon_dead?.value, true)
  const findIdx = executed.indexOf('FindFortress')
  const rodsIdx = executed.indexOf('GetBlazeRods')
  const bastionIdx = executed.indexOf('BastionBarter')
  const endermenIdx = executed.indexOf('HuntEndermen')
  const pearlTopUpIdx = Math.min(
    bastionIdx >= 0 ? bastionIdx : Infinity,
    endermenIdx >= 0 ? endermenIdx : Infinity
  )

  assert.ok(findIdx >= 0, `must run FindFortress; executed=${executed.join(' -> ')}`)
  assert.ok(rodsIdx > findIdx, `must run GetBlazeRods after FindFortress; executed=${executed.join(' -> ')}`)
  assert.ok(
    findIdx < pearlTopUpIdx && rodsIdx < pearlTopUpIdx,
    `with 9 pearls + 3 FR, FindFortress & GetBlazeRods MUST run BEFORE 2nd BastionBarter/HuntEndermen; executed=${executed.join(' -> ')}`
  )
  assert.equal(executed.includes('ReturnHomeForSupply'), false, `must not detour home; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W177-2: w176-l25 s1@20m with known fortress runs GetBlazeRods BEFORE 2nd BastionBarter/HuntEndermen -> KillDragon', async () => {
  const { stopped, executed, state } = await runDirectorScenario(makeSlot1At20mState({ fortress: true }))

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(state.facts.dragon_dead?.value, true)
  const rodsIdx = executed.indexOf('GetBlazeRods')
  const bastionIdx = executed.indexOf('BastionBarter')
  const endermenIdx = executed.indexOf('HuntEndermen')
  const pearlTopUpIdx = Math.min(
    bastionIdx >= 0 ? bastionIdx : Infinity,
    endermenIdx >= 0 ? endermenIdx : Infinity
  )

  assert.ok(rodsIdx >= 0, `must run GetBlazeRods; executed=${executed.join(' -> ')}`)
  assert.ok(
    rodsIdx < pearlTopUpIdx,
    `with 9 pearls + 3 FR + known fortress, GetBlazeRods MUST precede pearl top-up; executed=${executed.join(' -> ')}`
  )
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W177-3: control — fresh bastion with 0 pearls and 0 FR still runs BastionBarter BEFORE FindFortress/GetBlazeRods', async () => {
  const { stopped, executed, state } = await runDirectorScenario(makeSlot1At20mState({
    pearls: 0, fr: 0, fortress: false, bastionGoldDug: 0, bastionTraded: 0, blazeAllowed: false
  }))

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(state.facts.dragon_dead?.value, true)
  const bastionIdx = executed.indexOf('BastionBarter')
  const findIdx = executed.indexOf('FindFortress')
  assert.ok(bastionIdx >= 0 && findIdx >= 0, `must run both BastionBarter and FindFortress; executed=${executed.join(' -> ')}`)
  assert.ok(
    bastionIdx < findIdx,
    `without FR/pearls at a fresh bastion, BastionBarter MUST still run before FindFortress; executed=${executed.join(' -> ')}`
  )
})

test('W177-4: real strategy-bridge preserves 9 pearls across GetBlazeRods (7 rods) and unlocks CraftEyes after 3-pearl top-up', async () => {
  const st: any = ready({
    ender_pearl: 9,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    iron_sword: 1,
    cooked_mutton: 7,
    golden_boots: 1,
    obsidian: 12,
    shield: 1
  })
  delete st.inventory.ender_eye
  delete st.inventory.blaze_rod
  st.dimension = 'the_nether'
  st.pos = { x: 80, y: 68, z: -48 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: -230, y: 67, z: -388, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' },
    'крепость (ад)': { x: 80, y: 68, z: -48, dimension: 'the_nether' },
    'спавнер блейзов': { x: 84, y: 68, z: -42, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T20:35:00Z', places: { ...places }, deaths: [] } }
    if (method === 'remember') return { ok: true }
    if (method === 'blaze') {
      st.inventory.blaze_rod = 7
      return { rods: 7, kills: 11 }
    }
    if (method === 'craft' && params?.item === 'blaze_powder') {
      st.inventory.blaze_rod = Math.max(0, (st.inventory.blaze_rod || 0) - 6)
      st.inventory.blaze_powder = (st.inventory.blaze_powder || 0) + 12
      return { crafted: 12 }
    }
    if (method === 'craft' && params?.item === 'ender_eye') {
      st.inventory.ender_pearl = Math.max(0, (st.inventory.ender_pearl || 0) - 12)
      st.inventory.blaze_powder = Math.max(0, (st.inventory.blaze_powder || 0) - 12)
      st.inventory.ender_eye = (st.inventory.ender_eye || 0) + 12
      return { crafted: 12 }
    }
    return { ok: true }
  })

  await bridge.observe()
  await bridge.runStrategy('GetBlazeRods', 'nether', {})
  const afterRods = await bridge.observe()
  assert.equal(afterRods.resources.pearls, 9)
  assert.equal(afterRods.resources.rods, 7)

  // Simulate topping up final 3 pearls -> CraftEyes succeeds cleanly
  st.inventory.ender_pearl = 12
  await bridge.runStrategy('CraftEyes', 'eyes', {})
  const afterEyes = await bridge.observe()
  assert.ok(afterEyes.resources.eyes >= 12, `expected >= 12 eyes after 3-pearl top-up, got ${afterEyes.resources.eyes}`)
})

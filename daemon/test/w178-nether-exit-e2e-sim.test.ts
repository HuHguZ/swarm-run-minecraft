'use strict'
// Wave 178 offline behavioral E2E simulator for CraftEyes + LeaveNether (UNTIL=nether ok:true + UNTIL=dragon)
// (purely behavioral, zero source-regex assertions):
// 1) Real strategy-bridge.ts (campaignVm) CraftEyes + LeaveNether starting from w177-l25 s1@60m after
//    collecting 7 rods + 12 pearls (with 11 obsidian, 2 flint_and_steel, 5 FR) satisfies real netherPass() === true;
// 2) Real strategy-bridge.ts (campaignVm) CraftEyes with 14 pearls + 7 rods crafts >=12 eyes while preserving
//    2 ender_pearl reserve (ND_END_PEARL_RESERVE=2) for End pearl clutch;
// 3) Full StrategicDirector E2E from w177-l25 s1@60m (9 pearls, 5 FR, fortress=true, hp=20) -> GetBlazeRods ->
//    3-pearl top-up -> CraftEyes -> LeaveNether (asserts real netherPass === true) -> FindStronghold ->
//    EnterEnd -> KillDragon with 0 ReturnHomeForSupply;
// 4) Transient TACTICAL interrupt during LeaveNether never loses eyes or regresses into Nether farming;
//    retries LeaveNether cleanly -> netherPass === true -> KillDragon.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherGoalMet, netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (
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
      ? { foes: 0, surface: false, timeOfDay: 18000, pickLeft: 1850, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 1850, armed: true, verdict: 'ок' };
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
    env: { ND_NE_RECOVER: '1', ...env },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

function makeSlot1At60mFortressState (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -20, y: 58, z: 116 }
  s.health = 20
  s.hunger = 18
  s.tod = 18000
  s.facts.tod = fact(18000, 'observed', 0)
  s.facts.night = fact(true, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -230, y: 67, z: -388 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -57 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(1850, 'observed', 0)
  s.facts.fire_resistance_count = fact(5, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 68, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(7, 'observed', 0)
  s.facts.bastion_traded = fact(59, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: -19, y: 53, z: 59 }, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 3, iron: 7, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 6, food_points: 36, bucket: 2, water: 1, lighter: 8, obsidian: 11,
    beds: 4, pearls: 9, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 200, shield: 1
  }
  s.inventory = {
    crafting_table: 1, flint_and_steel: 2, stone_pickaxe: 2, iron_pickaxe: 1,
    diamond_pickaxe: 1, iron_sword: 2, cooked_mutton: 6, golden_boots: 1,
    obsidian: 11, string: 18, blackstone: 200, bow: 1, spectral_arrow: 60,
    ender_pearl: 9, splash_potion: 2, potion: 3, water_bucket: 1, white_bed: 4, shield: 1
  }
  return s
}

test('W178-1: real strategy-bridge CraftEyes + LeaveNether satisfies UNTIL=nether netherPass === true', async () => {
  const st: any = ready({
    ender_pearl: 12,
    blaze_rod: 7,
    obsidian: 11,
    flint_and_steel: 2,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    iron_sword: 2,
    cooked_mutton: 6,
    golden_boots: 1,
    shield: 1
  })
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -33, y: 65, z: -57 }
  st.health = 20
  st.food = 18

  const places: Record<string, any> = {
    'портал': { x: -230, y: 67, z: -388, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' },
    'крепость (ад)': { x: -19, y: 53, z: 59, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T21:15:00Z', places: { ...places }, deaths: [] } }
    if (method === 'remember') return { ok: true }
    if (method === 'craft' && params?.item === 'blaze_powder') {
      const rodsUsed = Math.min(st.inventory.blaze_rod || 0, Math.ceil((params.count || 2) / 2))
      st.inventory.blaze_rod = (st.inventory.blaze_rod || 0) - rodsUsed
      if (st.inventory.blaze_rod <= 0) delete st.inventory.blaze_rod
      st.inventory.blaze_powder = (st.inventory.blaze_powder || 0) + rodsUsed * 2
      return { crafted: rodsUsed * 2 }
    }
    if (method === 'craft' && params?.item === 'ender_eye') {
      const n = Math.min(params.count || 1, st.inventory.ender_pearl || 0, st.inventory.blaze_powder || 0)
      st.inventory.ender_pearl -= n
      if (st.inventory.ender_pearl <= 0) delete st.inventory.ender_pearl
      st.inventory.blaze_powder -= n
      if (st.inventory.blaze_powder <= 0) delete st.inventory.blaze_powder
      st.inventory.ender_eye = (st.inventory.ender_eye || 0) + n
      return { crafted: n }
    }
    if (method === 'portal' && (params?.mode === 'enter' || params?.mode === 'build')) {
      st.dimension = 'overworld'
      st.pos = { x: -230, y: 67, z: -388 }
      return { went: true, entered: true }
    }
    return { ok: true }
  })

  await bridge.observe()
  await bridge.runStrategy('CraftEyes', 'eyes', {})
  const afterEyes = await bridge.observe()
  assert.ok(afterEyes.resources.eyes >= 12, `expected >= 12 ender_eye, got ${afterEyes.resources.eyes}`)
  assert.equal(netherGoalMet(st.inventory, 12), true, 'netherGoalMet must be true with 12 crafted eyes')

  await bridge.runStrategy('LeaveNether', 'leaveNether', {})
  const afterLeave = await bridge.observe()
  assert.equal(afterLeave.dimension, 'overworld', `LeaveNether must exit to overworld, got ${afterLeave.dimension}`)
  assert.equal(
    netherPass({ dimension: st.dimension, health: st.health, deaths: 0, inventory: st.inventory, eyesNeed: 12 }),
    true,
    `UNTIL=nether netherPass must be true after LeaveNether; inv=${JSON.stringify(st.inventory)}`
  )
})

test('W178-2: real strategy-bridge CraftEyes preserves 2-pearl End clutch reserve when carrying 14 pearls + 7 rods', async () => {
  const st: any = ready({
    ender_pearl: 14,
    blaze_rod: 7,
    flint_and_steel: 2,
    diamond_pickaxe: 1,
    cooked_mutton: 6
  })
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -33, y: 65, z: -57 }

  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T21:15:00Z', places: {}, deaths: [] } }
    if (method === 'craft' && params?.item === 'blaze_powder') {
      const rodsUsed = Math.min(st.inventory.blaze_rod || 0, Math.ceil((params.count || 2) / 2))
      st.inventory.blaze_rod -= rodsUsed
      if (st.inventory.blaze_rod <= 0) delete st.inventory.blaze_rod
      st.inventory.blaze_powder = (st.inventory.blaze_powder || 0) + rodsUsed * 2
      return { crafted: rodsUsed * 2 }
    }
    if (method === 'craft' && params?.item === 'ender_eye') {
      const n = Math.min(params.count || 1, st.inventory.ender_pearl || 0, st.inventory.blaze_powder || 0)
      st.inventory.ender_pearl -= n
      if (st.inventory.ender_pearl <= 0) delete st.inventory.ender_pearl
      st.inventory.blaze_powder -= n
      if (st.inventory.blaze_powder <= 0) delete st.inventory.blaze_powder
      st.inventory.ender_eye = (st.inventory.ender_eye || 0) + n
      return { crafted: n }
    }
    return { ok: true }
  }, { ND_END_PEARL_RESERVE: '2' })

  await bridge.observe()
  await bridge.runStrategy('CraftEyes', 'eyes', {})
  const obs = await bridge.observe()
  assert.ok(obs.resources.eyes >= 12, `expected >= 12 eyes, got ${obs.resources.eyes}`)
  assert.equal(st.inventory.ender_pearl || 0, 2, `must preserve 2 pearls for End clutch, got ${st.inventory.ender_pearl || 0}`)
  assert.equal(netherGoalMet(st.inventory, 12), true)
})

test('W178-3: StrategicDirector E2E from w177-l25 s1@60m hits netherPass === true and completes KillDragon with 0 ReturnHomeForSupply', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeSlot1At60mFortressState())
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
        case 'EatFood':
        case 'Heal':
          state.health = 20
          state.hunger = 20
          state.resources.food = Math.max(0, state.resources.food - 1)
          state.resources.food_points = state.resources.food * 6
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'BastionBarter':
        case 'HuntEndermen':
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('bastions_exhausted', true)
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
          state.position = { x: -230, y: 67, z: -388 }
          netherPassAtExit = netherPass({
            dimension: state.dimension,
            health: state.health,
            deaths: 0,
            inventory: state.inventory,
            eyesNeed: 12
          })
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

  const director = new StrategicDirector(registry, env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 30; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true, 'must satisfy real netherPass === true on LeaveNether')
  assert.equal(state.facts.dragon_dead?.value, true)
  assert.equal(executed.includes('ReturnHomeForSupply'), false, `must not detour home; executed=${executed.join(' -> ')}`)
  assert.ok(executed.indexOf('GetBlazeRods') < executed.indexOf('CraftEyes'))
  assert.ok(executed.indexOf('CraftEyes') < executed.indexOf('LeaveNether'))
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W178-4: transient TACTICAL interrupt during LeaveNether retries cleanly to netherPass === true -> KillDragon without re-farming', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeSlot1At60mFortressState())
  state.resources.pearls = 2
  state.resources.rods = 1
  state.resources.eyes = 12
  state.inventory.ender_pearl = 2
  state.inventory.blaze_rod = 1
  state.inventory.ender_eye = 12
  state.facts.bastions_exhausted = fact(true, 'observed', 0)

  const executed: string[] = []
  let leaveAttempts = 0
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
      state.elapsedMs += 15_000
      switch (id) {
        case 'Heal':
        case 'EatFood':
          state.health = 20
          state.hunger = 20
          break
        case 'LeaveNether':
          leaveAttempts++
          if (leaveAttempts === 1) {
            state.health = 14
            return { outcome: 'INTERRUPTED', reason: 'tactical', events: [] }
          }
          state.dimension = 'overworld'
          state.position = { x: -230, y: 67, z: -388 }
          netherPassAtExit = netherPass({
            dimension: state.dimension,
            health: state.health,
            deaths: 0,
            inventory: state.inventory,
            eyesNeed: 12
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
          return { outcome: 'FAILURE', reason: `unexpected regression ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }

  const director = new StrategicDirector(registry, env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 25; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(leaveAttempts, 2, `LeaveNether must retry once after TACTICAL interrupt, got ${leaveAttempts}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed.includes('BastionBarter'), false)
  assert.equal(executed.includes('GetBlazeRods'), false)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

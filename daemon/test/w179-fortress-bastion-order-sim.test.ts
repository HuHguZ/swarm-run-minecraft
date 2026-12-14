'use strict'
// Wave 179 offline behavioral simulator for Fortress-found-before-Bastion ordering (w178-l25 s1@9m)
// (purely behavioral, zero source-regex assertions):
// 1) w178-l25 s1@9m (fortress=true, bastion=unknown, pearls=0, FR=0, rods=0): StrategicDirector must NOT
//    stall on dry no-FR GetBlazeRods — runs FindBastions -> BastionBarter (getting pearls + FR) and then
//    returns to the KNOWN fortress to farm 7 rods WITH FR -> CraftEyes -> LeaveNether (netherPass === true) -> KillDragon;
// 2) Dry spawner failure (FAILURE, 0 rods) at known fortress with bastion=unknown & FR=0 immediately pivots
//    to FindBastions -> BastionBarter without repeating dry GetBlazeRods, preserves fortress fact (0 extra
//    FindFortress calls), and finishes KillDragon;
// 3) Control — when fortress=true, pearls=12, FR=2 (FR & pearls already held), StrategicDirector goes
//    straight to GetBlazeRods with 0 FindBastions/BastionBarter detours;
// 4) Real strategy-bridge.ts (campaignVm): remembered fortress survives PiglinBarter so GetBlazeRods
//    resumes directly at the known fortress with FR and 12+ pearls.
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

function makeFortressBeforeBastionState (opts: {
  pearls?: number
  fr?: number
  bastionKnown?: boolean
} = {}): WorldState {
  const pearls = opts.pearls ?? 0
  const fr = opts.fr ?? 0
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 9, y: 74, z: -48 }
  s.health = 20
  s.hunger = 20
  s.tod = 8000
  s.facts.tod = fact(8000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -230, y: 67, z: -388 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -57 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(420, 'observed', 0)
  s.facts.fire_resistance_count = fact(fr, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: -19, y: 53, z: 59 }, 'observed', 0)
  if (opts.bastionKnown) {
    s.facts.bastion = fact(true, 'observed', 0)
    s.facts.bastion_position = fact({ x: -94, y: 68, z: 4 }, 'observed', 0)
  }
  s.facts.bastions_exhausted = fact(pearls >= 12, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 3, iron: 1, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 8, food_points: 48, bucket: 2, water: 1, lighter: 2, obsidian: 0,
    beds: 4, pearls, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 120, shield: 1
  }
  s.inventory = {
    crafting_table: 1, flint_and_steel: 2, stone_pickaxe: 2, iron_pickaxe: 1,
    iron_sword: 1, cooked_mutton: 8, cobblestone: 60, cobbled_deepslate: 60,
    oak_planks: 12, stick: 4, water_bucket: 1, bucket: 1, white_bed: 4, shield: 1,
    ...(pearls > 0 ? { ender_pearl: pearls } : {}),
    ...(fr > 0 ? { splash_potion: fr } : {})
  }
  return s
}

function loadBridge (state: any, handle: (method: string, params: any) => any) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 8000, pickLeft: 420, armed: true, verdict: 'ок' }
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
    env: { ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W179-1: fortress=true, bastion=unknown, pearls=0, FR=0 goes FindBastions -> BastionBarter BEFORE farming rods -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeFortressBeforeBastionState({ pearls: 0, fr: 0, bastionKnown: false }))
  const executed: string[] = []
  let rodsTakenWithFr = false
  let dryNoFrBlazeAttempts = 0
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
          break
        case 'FindBastions':
          setFact('bastion', true)
          setFact('bastion_position', { x: -94, y: 68, z: 4 })
          break
        case 'BastionBarter':
        case 'PiglinBarter':
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 3)
          setFact('bastion_gold_dug', 8)
          setFact('bastion_traded', 72)
          setFact('bastions_exhausted', true)
          break
        case 'GetBlazeRods': {
          const hasFr = Number(state.facts.fire_resistance_count?.value ?? 0) >= 1
          if (!hasFr) {
            dryNoFrBlazeAttempts++
            return { outcome: 'FAILURE', reason: 'spawner not visible without FR', events: [] }
          }
          rodsTakenWithFr = true
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        }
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
  assert.ok(dryNoFrBlazeAttempts <= 1, `must not loop dry no-FR GetBlazeRods while bastion=unknown, got ${dryNoFrBlazeAttempts}; executed=${executed.join(' -> ')}`)
  assert.ok(executed.includes('FindBastions'), `must run FindBastions; executed=${executed.join(' -> ')}`)
  assert.ok(executed.includes('BastionBarter'), `must run BastionBarter; executed=${executed.join(' -> ')}`)
  assert.equal(rodsTakenWithFr, true, 'must farm blaze rods after acquiring FR from bastion')
  assert.equal(executed.includes('FindFortress'), false, `must reuse already-known fortress without re-searching; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W179-2: dry GetBlazeRods without FR pivots cleanly to FindBastions -> BastionBarter -> known fortress -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeFortressBeforeBastionState({ pearls: 0, fr: 0, bastionKnown: false }))
  const executed: string[] = []
  let blazeCalls = 0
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
          break
        case 'FindBastions':
          setFact('bastion', true)
          setFact('bastion_position', { x: -94, y: 68, z: 4 })
          break
        case 'BastionBarter':
          state.resources.pearls = 12
          state.inventory.ender_pearl = 12
          setFact('fire_resistance_count', 2)
          setFact('bastions_exhausted', true)
          break
        case 'GetBlazeRods':
          blazeCalls++
          if (Number(state.facts.fire_resistance_count?.value ?? 0) < 1) {
            return { outcome: 'FAILURE', reason: 'dry spawner tour', events: [] }
          }
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = 0
          state.resources.rods = 1
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: -230, y: 67, z: -388 }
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
  assert.ok(blazeCalls <= 2, `expected at most 1 dry + 1 FR GetBlazeRods call, got ${blazeCalls}; executed=${executed.join(' -> ')}`)
  assert.ok(executed.indexOf('FindBastions') < executed.lastIndexOf('GetBlazeRods'))
  assert.ok(executed.indexOf('BastionBarter') < executed.lastIndexOf('GetBlazeRods'))
  assert.equal(executed.includes('FindFortress'), false)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W179-3: control — fortress=true with 12 pearls and 2 FR already held goes straight to GetBlazeRods (0 Bastion detours)', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(makeFortressBeforeBastionState({ pearls: 12, fr: 2, bastionKnown: false }))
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
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = 0
          state.resources.rods = 1
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: -230, y: 67, z: -388 }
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
          return { outcome: 'FAILURE', reason: `unexpected ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }

  const director = new StrategicDirector(registry, env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 20; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('FindBastions'), false)
  assert.equal(executed.includes('BastionBarter'), false)
  assert.equal(executed[0], 'GetBlazeRods')
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W179-4: real strategy-bridge preserves remembered fortress across PiglinBarter so GetBlazeRods resumes directly', async () => {
  const st: any = ready({
    gold_block: 8,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    iron_sword: 1,
    cooked_mutton: 8,
    golden_boots: 1,
    shield: 1
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.blaze_rod
  st.dimension = 'the_nether'
  st.pos = { x: -94, y: 68, z: 4 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: -230, y: 67, z: -388, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' },
    'крепость (ад)': { x: -19, y: 53, z: 59, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 68, z: 4, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T21:40:00Z', places: { ...places }, deaths: [] } }
    if (method === 'remember') return { ok: true }
    if (method === 'armor') return { equipped: ['golden_boots'] }
    if (method === 'craft' && params?.item === 'gold_ingot') {
      const blocks = Math.min(st.inventory.gold_block || 0, Math.ceil((params.count || 9) / 9))
      st.inventory.gold_block -= blocks
      if (st.inventory.gold_block <= 0) delete st.inventory.gold_block
      st.inventory.gold_ingot = (st.inventory.gold_ingot || 0) + blocks * 9
      return { crafted: blocks * 9 }
    }
    if (method === 'pearls' && (params?.mode === 'seek' || params?.mode === 'barter')) {
      const spent = st.inventory.gold_ingot || 0
      delete st.inventory.gold_ingot
      st.inventory.ender_pearl = 13
      st.inventory.splash_potion = 2
      return { spent, pearls: 13, fireRes: 2 }
    }
    return { ok: true }
  })

  const before = await bridge.observe()
  assert.equal(before.facts.fortress?.value, true)
  await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const after = await bridge.observe()

  assert.equal(after.facts.fortress?.value, true, 'fortress fact must remain known after PiglinBarter')
  assert.deepEqual(after.facts.fortress_position?.value, { x: -19, y: 53, z: 59 })
  assert.ok(after.resources.pearls >= 12, `expected >= 12 pearls after PiglinBarter, got ${after.resources.pearls}`)
})

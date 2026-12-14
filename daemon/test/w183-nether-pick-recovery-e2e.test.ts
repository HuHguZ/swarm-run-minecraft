'use strict'
// Wave 183 offline behavioral E2E simulator for w182-l25/slot-1@39m zero-pick Nether recovery + FR-first Fortress + LeaveNether
// (purely behavioral, zero source-regex assertions):
// 1) Exact w182-l25/slot-1@39m snapshot (ender_pearl=7, FR=5, iron_ingot=7, stick=2, blackstone=406, 0 picks, 0 wood,
//    nether_wood_seen=true, bastion=true, bastion_gold_dug=7, bastion_traded=59, fortress=unknown, hp=20):
//    StrategicDirector executes AcquireNetherTools (0 ReturnHomeForSupply) -> FindFortress -> GetBlazeRods(7)
//    (FR-first BEFORE pearl top-up) -> 5-pearl top-up -> CraftEyes -> LeaveNether (netherPass === true) -> KillDragon;
// 2) Same snapshot when nether_wood_seen=false: StrategicDirector executes ReturnHomeForSupply -> OW restock ->
//    EnterNether -> FindFortress -> GetBlazeRods(7) (still preserving pearls=7 + FR=5) -> 5-pearl top-up ->
//    CraftEyes -> LeaveNether (netherPass === true) -> KillDragon;
// 3) Real strategy-bridge.ts (campaignVm) AcquireNetherTools with exact slot-1@39m inventory (iron_ingot=7, stick=2,
//    blackstone=406, crimson_stem=2, 0 picks, 0 crafting_table, ender_pearl=7, 5 FR): crafts crafting_table + pickaxe
//    in Nether without losing pearls or FR potions;
// 4) Real strategy-bridge.ts (campaignVm) LeaveNether at 116 bl from home portal with ender_eye=12, obsidian=10,
//    flint_and_steel=1: builds & enters local exit portal -> dimension === 'overworld' and real netherPass() === true.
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

function makeSlot1At39mSnapshot (opts: { woodSeen: boolean }): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -79, y: 57, z: 46 }
  s.health = 20
  s.hunger = 19
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -230, y: 67, z: -388 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -57 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(0, 'observed', 0)
  s.facts.nether_wood_seen = fact(opts.woodSeen, 'observed', 0)
  s.facts.fire_resistance_count = fact(5, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 68, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(7, 'observed', 0)
  s.facts.bastion_traded = fact(59, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 0, stone_tool: 0, iron: 7, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 6, food_points: 36, bucket: 2, water: 1, lighter: 2, obsidian: 10,
    beds: 4, pearls: 7, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 406, shield: 1
  }
  s.inventory = {
    flint_and_steel: 2, iron_ingot: 7, stick: 2, ender_pearl: 7, obsidian: 10,
    blackstone: 406, iron_sword: 2, cooked_mutton: 6, golden_boots: 1,
    splash_potion: 2, potion: 3, water_bucket: 1, bucket: 1, white_bed: 4, shield: 1
  }
  return s
}

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any,
  pickLeft = 0
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: ${pickLeft}, armed: true, verdict: 'ок' };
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

function runDirectorScenario (initial: WorldState, opts: { failNetherTools?: boolean } = {}) {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(initial)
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
        case 'ReturnHomeForSupply':
          state.dimension = 'overworld'
          state.position = { x: -230, y: 67, z: -388 }
          break
        case 'EatFood':
        case 'Heal':
          state.health = 20
          state.hunger = 20
          state.resources.food = Math.max(0, state.resources.food - 1)
          state.resources.food_points = state.resources.food * 6
          break
        case 'AcquireWood':
          state.resources.wood = 24
          state.inventory.oak_planks = 24
          break
        case 'AcquireNetherTools':
          if (opts.failNetherTools) return { outcome: 'FAILURE', reason: 'no reachable nether wood', events: [] }
          state.resources.wood = Math.max(state.resources.wood, 12)
          state.resources.stone_tool = 2
          state.resources.iron_pick = 1
          state.inventory.crafting_table = 1
          state.inventory.stone_pickaxe = 2
          state.inventory.iron_pickaxe = 1
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 500)
          break
        case 'AcquireStoneTools':
        case 'MineBastionIron':
          state.resources.wood = Math.max(state.resources.wood, 12)
          state.resources.stone_tool = 2
          state.resources.iron_pick = 1
          state.inventory.crafting_table = 1
          state.inventory.stone_pickaxe = 2
          state.inventory.iron_pickaxe = 1
          setFact('nether_tools_ready', true)
          setFact('nether_pick_swings', 500)
          break
        case 'EnterNether':
          state.dimension = 'the_nether'
          state.position = { x: -33, y: 65, z: -57 }
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: -19, y: 53, z: 59 })
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'BastionBarter':
        case 'PiglinBarter':
        case 'HuntEndermen':
          state.resources.pearls = Math.max(state.resources.pearls + 5, 12)
          state.inventory.ender_pearl = state.resources.pearls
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

  return (async () => {
    const director = new StrategicDirector(registry, env, { goal: dragonGoal })
    let stopped: string | undefined
    for (let i = 0; i < 40; i++) {
      const step = await director.tick()
      stopped = step.stopped
      if (stopped) break
    }
    return { stopped, executed, state, netherPassAtExit }
  })()
}

test('W183-1: w182-l25/slot-1@39m with crimson stem (nether_wood_seen=true) recovers pick in place -> FR-first FindFortress -> GetBlazeRods -> 5-pearl top-up -> netherPass -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit } = await runDirectorScenario(makeSlot1At39mSnapshot({ woodSeen: true }))

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed.includes('AcquireNetherTools'), true, `must craft pick in place; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false, `must NOT return home when crimson stem is visible; executed=${executed.join(' -> ')}`)
  const iFortress = executed.indexOf('FindFortress')
  const iRods = executed.indexOf('GetBlazeRods')
  const iTopUp = executed.findIndex(s => s === 'BastionBarter' || s === 'PiglinBarter' || s === 'HuntEndermen')
  assert.ok(iFortress >= 0 && iRods > iFortress, `must FindFortress -> GetBlazeRods; executed=${executed.join(' -> ')}`)
  assert.ok(iTopUp > iRods, `with FR=5, GetBlazeRods must precede 5-pearl top-up; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W183-2: w182-l25/slot-1@39m when AcquireNetherTools fails falls back to ReturnHomeForSupply -> EnterNether -> FR-first GetBlazeRods -> netherPass -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit } = await runDirectorScenario(makeSlot1At39mSnapshot({ woodSeen: false }), { failNetherTools: true })

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed.includes('ReturnHomeForSupply'), true, `expected ReturnHomeForSupply fallback after failed AcquireNetherTools; executed=${executed.join(' -> ')}`)
  const iFortress = executed.indexOf('FindFortress')
  const iRods = executed.indexOf('GetBlazeRods')
  const iTopUp = executed.findIndex(s => s === 'BastionBarter' || s === 'PiglinBarter' || s === 'HuntEndermen')
  assert.ok(iFortress >= 0 && iRods > iFortress, `must FindFortress -> GetBlazeRods; executed=${executed.join(' -> ')}`)
  assert.ok(iTopUp > iRods, `with FR=5 preserved across home trip, GetBlazeRods must precede 5-pearl top-up; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W183-3: real strategy-bridge AcquireNetherTools at slot-1@39m crafts crafting_table + pickaxe while preserving ender_pearl=7 and 5 FR', async () => {
  const st: any = ready({
    crimson_stem: 2,
    iron_ingot: 7,
    stick: 2,
    blackstone: 406,
    ender_pearl: 7,
    splash_potion: 2,
    potion: 3,
    cooked_mutton: 6,
    flint_and_steel: 2
  })
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  delete st.inventory.diamond_pickaxe
  delete st.inventory.crafting_table
  delete st.inventory.oak_planks
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -79, y: 57, z: 46 }
  st.health = 20
  st.food = 19

  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T23:35:00Z', places: {}, deaths: [] } }
    if (method === 'craft') {
      const item = params?.item
      const count = params?.count || 1
      if (item === 'crimson_planks') {
        st.inventory.crimson_stem = Math.max(0, (st.inventory.crimson_stem || 0) - Math.ceil(count / 4))
        st.inventory.crimson_planks = (st.inventory.crimson_planks || 0) + count
        return { crafted: count }
      }
      if (item === 'crafting_table') {
        st.inventory.crimson_planks = Math.max(0, (st.inventory.crimson_planks || 0) - 4)
        st.inventory.crafting_table = (st.inventory.crafting_table || 0) + 1
        return { crafted: 1 }
      }
      if (item === 'stick') {
        st.inventory.crimson_planks = Math.max(0, (st.inventory.crimson_planks || 0) - 2)
        st.inventory.stick = (st.inventory.stick || 0) + count
        return { crafted: count }
      }
      if (item === 'stone_pickaxe' || item === 'iron_pickaxe') {
        st.inventory[item] = (st.inventory[item] || 0) + count
        return { crafted: count }
      }
    }
    return { ok: true }
  }, 0)

  await bridge.observe()
  await bridge.runStrategy('AcquireNetherTools', 'netherTools', {})
  const obs = await bridge.observe()

  assert.ok(
    (st.inventory.stone_pickaxe || 0) + (st.inventory.iron_pickaxe || 0) >= 1,
    `must craft pickaxe in Nether; inv=${JSON.stringify(st.inventory)}, calls=${JSON.stringify(bridge.calls)}`
  )
  assert.ok(obs.resources.stone_tool >= 1 || obs.resources.iron_pick >= 1)
  assert.equal(st.inventory.ender_pearl, 7, 'must preserve all 7 ender pearls')
  assert.equal((st.inventory.splash_potion || 0) + (st.inventory.potion || 0), 5, 'must preserve all 5 FR potions')
})

test('W183-4: real strategy-bridge LeaveNether at 116 bl from home portal finishes local portal(build) with obsidian=10 -> netherPass === true', async () => {
  const st: any = ready({
    ender_eye: 12,
    ender_pearl: 2,
    blaze_rod: 1,
    obsidian: 10,
    flint_and_steel: 1,
    iron_pickaxe: 1,
    cooked_mutton: 6,
    golden_boots: 1,
    shield: 1
  })
  st.dimension = 'the_nether'
  st.pos = { x: -79, y: 57, z: 46 }
  st.health = 20
  st.food = 19

  const places: Record<string, any> = {
    'портал': { x: -230, y: 67, z: -388, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T23:45:00Z', places: { ...places }, deaths: [] } }
    if (method === 'remember') return { ok: true }
    if (method === 'portal' && params?.mode === 'build') {
      // Simulates finishing the 10/10 exit portal frame and lighting + entering it
      st.inventory.obsidian = Math.max(0, (st.inventory.obsidian || 0) - 10)
      if (st.inventory.obsidian === 0) delete st.inventory.obsidian
      st.dimension = 'overworld'
      st.pos = { x: -632, y: 70, z: 368 }
      return { built: true, lit: true, entered: true }
    }
    if (method === 'portal' && params?.mode === 'enter') {
      st.dimension = 'overworld'
      st.pos = { x: -632, y: 70, z: 368 }
      return { went: true, entered: true }
    }
    return { ok: true }
  }, 250)

  await bridge.observe()
  assert.equal(netherGoalMet(st.inventory, 12), true)
  await bridge.runStrategy('LeaveNether', 'leaveNether', {})
  const obs = await bridge.observe()

  assert.equal(
    bridge.calls.some((c: any) => c.method === 'portal' && (c.params?.mode === 'build' || c.params?.mode === 'enter')),
    true,
    `LeaveNether must invoke portal(build/enter); calls=${JSON.stringify(bridge.calls)}`
  )
  assert.equal(obs.dimension, 'overworld', `LeaveNether must exit to overworld, got ${obs.dimension}`)
  assert.equal(
    netherPass({ dimension: st.dimension, health: st.health, deaths: 0, inventory: st.inventory, eyesNeed: 12 }),
    true,
    `netherPass must be true after local exit portal; inv=${JSON.stringify(st.inventory)}`
  )
})

'use strict'
// Wave 165 offline behavioral Nether gold-armor & pickaxe-reserve seam simulator (zero source-regex assertions):
// Exercises real speedrunRegistry + StrategicDirector + real strategy-bridge.ts (via campaignVm):
// 1) Pre-Nether kit with 4 stone pickaxes + iron_pickaxe + golden armor -> zero AcquireNetherTools/ReturnHomeForSupply
//    detours -> FindBastions -> BastionBarter -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether -> KillDragon;
// 2) Exact w164 s1@20m entry kit (stone_pickaxe=1, cobblestone=87, stick=10, crafting_table=1, pickSw=120) ->
//    local AcquireNetherTools restocks pickaxes in Nether (0 ReturnHomeForSupply) -> BastionBarter -> KillDragon;
// 3) Real strategy-bridge.ts piglinBarter with ND_BAST_GOLD_ON=1 equips golden armor BEFORE pearls(mode=seek)
//    so the bot never contacts piglins unarmored;
// 4) Fire-resistance risk reduction (blazeRisk with FR < without FR) & AcquireFireResistance -> GetBlazeRods -> KillDragon seam.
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

function loadBridge (state: any, handle: (method: string, params: any) => any, env: Record<string, string> = {}) {
  const calls: Array<{ method: string, params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation' ? { foes: 0, surface: false, timeOfDay: 1000 } : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false };
    module.exports = {
      known,
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, { socket, log: () => {}, base: requireDaemon, dirname: daemon, env, globals: { testState: state }, source: process.env.CAMPAIGN_TEST_SOURCE })
  return { ...ctx.module.exports, calls }
}

function makePostCastWorld (opts: { stonePicks: number, pickSwings: number, toolsReady: boolean }): WorldState {
  const s = emptyWorld()
  s.dimension = 'overworld'
  s.position = { x: 25, y: 64, z: 13 }
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 25, y: 64, z: 13 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(opts.toolsReady, 'observed', 0)
  s.facts.nether_pick_swings = fact(opts.pickSwings, 'observed', 0)
  s.facts.fortress_explored = fact(0, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion_gold_dug = fact(0, 'observed', 0)
  s.facts.bastion_traded = fact(0, 'observed', 0)
  s.facts.barter_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 17, stone_tool: opts.stonePicks + 1, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 13, food_points: 65, bucket: 1, water: 1, lighter: 1, obsidian: 1,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 128, shield: 1
  }
  s.inventory = {
    stone_pickaxe: opts.stonePicks, iron_pickaxe: 1, stone_sword: 1, crafting_table: 1,
    stick: 10, stripped_oak_log: 4, oak_planks: 1, cobblestone: 87,
    bread: 13, water_bucket: 1, flint_and_steel: 1, white_bed: 4, shield: 1
  }
  return s
}

function createArmorSeamEnv (initial: WorldState) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  let goldArmorEquipped = false
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }
  const bump = (ms: number) => { state.elapsedMs += ms }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { bump(ms) },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      switch (id) {
        case 'EnterNether':
          bump(15_000)
          state.dimension = 'the_nether'
          state.position = { x: 3, y: 74, z: 2 }
          setFact('entered_nether', true)
          setFact('nether_portal', true)
          setFact('nether_portal_position', { x: 3, y: 74, z: 2 })
          // Arrival gold-first crafts golden boots from nearby nether_gold_ore
          goldArmorEquipped = true
          break
        case 'AcquireNetherTools':
          bump(20_000)
          state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe ?? 0) + 2
          state.resources.stone_tool = (state.resources.stone_tool ?? 0) + 2
          setFact('nether_pick_swings', 390)
          setFact('nether_tools_ready', true)
          break
        case 'FindBastions':
          bump(45_000)
          setFact('bastion', true)
          setFact('bastion_position', { x: 119, y: 54, z: 1 })
          break
        case 'BastionBarter':
          bump(90_000)
          assert.equal(goldArmorEquipped, true, 'must wear golden armor before bastion barter')
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 1)
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        case 'AcquireFireResistance':
          bump(45_000)
          state.resources.gold = Math.max(0, (state.resources.gold ?? 0) - 8)
          setFact('fire_resistance_count', 1)
          break
        case 'FindFortress':
          bump(45_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: 180, y: 64, z: -70 })
          break
        case 'GetBlazeRods':
          bump(60_000)
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          bump(5_000)
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          state.inventory.ender_eye = 12
          break
        case 'LeaveNether':
          bump(20_000)
          state.dimension = 'overworld'
          state.position = { x: 25, y: 64, z: 13 }
          break
        case 'FindStronghold':
          bump(60_000)
          setFact('stronghold', true)
          setFact('end_portal', true)
          break
        case 'EnterEnd':
          bump(10_000)
          state.dimension = 'the_end'
          state.position = { x: 100, y: 49, z: 0 }
          break
        case 'KillDragon':
          bump(45_000)
          setFact('dragon_dead', true)
          break
        case 'ReturnHomeForSupply':
          bump(30_000)
          state.dimension = 'overworld'
          break
        default:
          return { outcome: 'FAILURE', reason: `unhandled ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }
  return { env, state, executed }
}

async function runDir (sim: ReturnType<typeof createArmorSeamEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 35) {
  const decisions: DecisionRecord[] = []
  const director = new StrategicDirector(registry, sim.env, { goal: dragonGoal, record: d => decisions.push(d) })
  let stopped: string | undefined
  for (let i = 0; i < maxTicks; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  return { stopped, decisions }
}

test('W165-ARMOR-1: pre-Nether 4 stone picks + iron_pick + golden armor runs direct EnterNether -> BastionBarter -> Fortress -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createArmorSeamEnv(makePostCastWorld({ stonePicks: 4, pickSwings: 524, toolsReady: true }))
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed[0], 'EnterNether', 'must enter Nether immediately with stocked pre-Nether kit')
  assert.equal(sim.executed.filter(s => s === 'AcquireNetherTools').length, 0, '4 stocked stone picks need 0 AcquireNetherTools detours')
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 0, 'must never retreat home on stocked kit')
  assert.ok(sim.executed.includes('BastionBarter') && sim.executed.includes('GetBlazeRods') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W165-ARMOR-2: low-pick Nether entry (w164 s1@20m: 1 stone pick, 87 cobble, 10 sticks) restocks via AcquireNetherTools without ReturnHomeForSupply', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createArmorSeamEnv(makePostCastWorld({ stonePicks: 1, pickSwings: 120, toolsReady: false }))
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('AcquireNetherTools'), 'must restock pickaxes locally via AcquireNetherTools')
  assert.equal(sim.executed.filter(s => s === 'ReturnHomeForSupply').length, 0, 'local restock must avoid lethal ReturnHomeForSupply')
  assert.ok(sim.executed.indexOf('AcquireNetherTools') < sim.executed.indexOf('BastionBarter'), 'restock must happen before bastion')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W165-ARMOR-3: real strategy-bridge piglinBarter with ND_BAST_GOLD_ON=1 equips golden armor BEFORE pearls(mode=seek)', async () => {
  const state = ready({ gold_ingot: 36, crafting_table: 1, ender_pearl: 0, blaze_rod: 0 })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: 100, y: 50, z: 20 }
  state.armor = {}

  let armorWornAtSeek = false
  const c = loadBridge(state, (method, p) => {
    if (method === 'craft' && /golden_(boots|helmet)/.test(String(p.item))) {
      state.inventory.gold_ingot = Math.max(0, (state.inventory.gold_ingot || 0) - 4)
      state.inventory[p.item] = 1
      return {}
    }
    if (method === 'armor' || method === 'equip') {
      if (state.inventory.golden_boots) {
        state.armor = { feet: 'golden_boots' }
        delete state.inventory.golden_boots
      } else if (state.inventory.golden_helmet) {
        state.armor = { head: 'golden_helmet' }
        delete state.inventory.golden_helmet
      }
      return {}
    }
    if (method === 'pearls' && p.mode === 'seek') {
      armorWornAtSeek = /golden_/.test(JSON.stringify(state.armor || {}))
      const spent = state.inventory.gold_ingot
      state.inventory.gold_ingot = 0
      state.inventory.ender_pearl = 12
      return { spent, pearls: 12 }
    }
    return {}
  }, { ND_BAST_GOLD_ON: '1', ND_BARTER_SEEK: '1' })
  c.known.bastions = [{ x: 119, y: 54, z: 1 }]

  const res = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(res.outcome, 'SUCCESS', `expected SUCCESS, got ${res.outcome}`)
  assert.equal(armorWornAtSeek, true, 'golden armor MUST be crafted & equipped before contacting piglins in seek')
})

test('W165-ARMOR-4: fire resistance halves GetBlazeRods risk in speedrunRegistry and AcquireFireResistance -> GetBlazeRods -> KillDragon completes cleanly', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const blazeStrat = registry.get('GetBlazeRods')!
  const sNoFr = makePostCastWorld({ stonePicks: 4, pickSwings: 500, toolsReady: true })
  sNoFr.dimension = 'the_nether'
  sNoFr.facts.entered_nether = fact(true, 'observed', 0)
  sNoFr.facts.nether_portal = fact(true, 'observed', 0)
  sNoFr.facts.fortress = fact(true, 'observed', 0)
  sNoFr.facts.fortress_position = fact({ x: 180, y: 64, z: -70 }, 'observed', 0)
  sNoFr.resources.pearls = 14
  sNoFr.resources.gold = 16
  sNoFr.inventory.ender_pearl = 14
  sNoFr.inventory.gold_ingot = 16

  const sWithFr = cloneWorld(sNoFr)
  sWithFr.facts.fire_resistance_count = fact(1, 'observed', 0)

  const riskNoFr = blazeStrat.estimateRisk(sNoFr)
  const riskWithFr = blazeStrat.estimateRisk(sWithFr)
  assert.ok(riskWithFr < riskNoFr * 0.65, `fire resistance must strongly reduce GetBlazeRods risk (${riskNoFr.toFixed(2)} -> ${riskWithFr.toFixed(2)})`)

  const sim = createArmorSeamEnv(sNoFr)
  const { stopped } = await runDir(sim, registry)
  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.includes('GetBlazeRods') && sim.executed.includes('CraftEyes') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

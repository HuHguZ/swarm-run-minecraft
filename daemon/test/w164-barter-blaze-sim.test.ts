'use strict'
// Wave 164 offline behavioral PiglinBarter -> Blaze -> Endgame simulator (zero source-regex assertions):
// Exercises real strategy-bridge.ts (via campaignVm) + real speedrunRegistry + StrategicDirector:
// 1) Real strategy-bridge.ts piglinBarter on exact w163-l3 s1 @57m Brute block (gold_ingot=104 at (143,42,36), bastion (119,54,1)):
//    relocates outward away from bastion/Brute via closed nether_tunnel (>=30 bl outward), retries seek cleanly, drains 104 ingots -> 12 pearls,
//    never calls suicidal bastion(mode=barter) in the Brute's face;
// 2) Real strategy-bridge.ts piglinBarter when nether_tunnel cannot displace (moved=0) under Brute/stall:
//    does NOT bump bastion_site while stationary (eliminates 32-min retryCondition livelock), skips bastion(mode=barter), returns FAILURE;
// 3) StrategicDirector: 84 gold ingots -> PiglinBarter (12+ pearls + FR) -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether -> KillDragon;
// 4) StrategicDirector: permanently blocked PiglinBarter with 84 ingots backs off cleanly -> FindFortress -> GetBlazeRods -> HuntEndermen -> KillDragon.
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
      getFact: k => graphFacts[k]?.value,
      setBarterZero: n => setBarterZero(n),
      getBarterZero: () => barterZero,
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, { socket, log: () => {}, base: requireDaemon, dirname: daemon, env, globals: { testState: state }, source: process.env.CAMPAIGN_TEST_SOURCE })
  return { ...ctx.module.exports, calls }
}

function make84IngotNetherWorld (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 143, y: 42, z: 36 }
  s.health = 20
  s.hunger = 18
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 32, y: 64, z: 48 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 4, y: 74, z: 6 }, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 119, y: 54, z: 1 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(350, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 10, food_points: 60, bucket: 1, water: 1, lighter: 1, obsidian: 1,
    beds: 3, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 84, blocks: 128, shield: 1
  }
  s.inventory = {
    iron_pickaxe: 1, diamond_pickaxe: 1, stone_pickaxe: 2, stone_sword: 1,
    crafting_table: 1, stick: 6, oak_planks: 12, gold_ingot: 84,
    cooked_beef: 10, water_bucket: 1, flint_and_steel: 1, cobblestone: 128, white_bed: 3, shield: 1
  }
  return s
}

function createBarterBlazeEnv (initial: WorldState, opts: { blockBarterPermanently?: boolean } = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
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
        case 'PiglinBarter':
          bump(45_000)
          if (opts.blockBarterPermanently) {
            setFact('barter_exhausted', true)
            setFact('bastions_exhausted', true)
            return { outcome: 'FAILURE', reason: 'brute blocked and relocation failed', events: [] }
          }
          state.resources.gold = 0
          state.inventory.gold_ingot = 0
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 1)
          setFact('blaze_allowed', true)
          break
        case 'BastionBarter':
          bump(60_000)
          if (opts.blockBarterPermanently) {
            setFact('bastions_exhausted', true)
            return { outcome: 'FAILURE', reason: 'bastion blocked', events: [] }
          }
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 1)
          break
        case 'HuntEndermen':
          bump(60_000)
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          break
        case 'FindFortress':
          bump(45_000)
          setFact('fortress', true)
          setFact('fortress_position', { x: 220, y: 64, z: -90 })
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
          state.position = { x: 32, y: 64, z: 48 }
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
        default:
          return { outcome: 'FAILURE', reason: `unhandled ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }
  return { env, state, executed }
}

async function runDir (sim: ReturnType<typeof createBarterBlazeEnv>, registry: ReturnType<typeof speedrunRegistry>, maxTicks = 35) {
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

test('W164-BB-1: real strategy-bridge piglinBarter relocates outward via nether_tunnel on Brute block and drains 104 ingots cleanly', async () => {
  const state = ready({ gold_ingot: 104, ender_pearl: 0, blaze_rod: 0 })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: 143, y: 42, z: 36 }
  const bastion = { x: 119, y: 54, z: 1 }

  let seekCount = 0
  let tunnelTarget: { x: number, z: number } | null = null
  const c = loadBridge(state, (method, p) => {
    if (method === 'pearls' && p.mode === 'seek') {
      seekCount++
      if (seekCount === 1) {
        return { spent: 0, pearls: 0, stopped: 'piglin_brute вплотную — не отворачиваюсь' }
      }
      // Second seek at clean relocated spot drains full 104 ingots!
      const spent = state.inventory.gold_ingot
      state.inventory.gold_ingot = 0
      state.inventory.ender_pearl = 12
      return { spent, pearls: 12, stopped: 'цель достигнута' }
    }
    if (method === 'nether_tunnel') {
      tunnelTarget = { x: p.x, z: p.z }
      // Move bot 36 blocks outward toward tunnelTarget
      state.pos = { x: p.x, y: 42, z: p.z }
      return { ok: true }
    }
    return {}
  }, { ND_BARTER_SEEK: '1' })
  c.known.bastions = [bastion]

  const res = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(res.outcome, 'SUCCESS', `expected SUCCESS after relocation + seek, got ${res.outcome}`)
  assert.ok(tunnelTarget, 'must call closed nether_tunnel to relocate away from Brute')
  const startDist = Math.hypot(143 - bastion.x, 36 - bastion.z)
  const targetDist = Math.hypot(tunnelTarget!.x - bastion.x, tunnelTarget!.z - bastion.z)
  assert.ok(targetDist > startDist + 25, `relocation must go outward from bastion (startDist=${startDist.toFixed(1)}, targetDist=${targetDist.toFixed(1)})`)
  assert.equal(seekCount, 2, 'must retry seek once after relocating')
  assert.equal(state.inventory.gold_ingot, 0, 'must drain all 104 ingots at relocated spot')
  assert.equal(state.inventory.ender_pearl, 12)
  assert.equal(c.calls.filter((x: any) => x.method === 'bastion').length, 0, 'must NOT call bastion(mode=barter) when relocated seek succeeds')
  assert.equal(c.getBarterZero(), 0, 'barterZero must reset to 0 after successful trade')
})

test('W164-BB-2: real strategy-bridge piglinBarter with failed relocation (moved=0) under Brute does NOT bump bastion_site or call bastion(mode=barter)', async () => {
  const state = ready({ gold_ingot: 84, ender_pearl: 0, blaze_rod: 0 })
  delete state.inventory.ender_eye
  state.dimension = 'the_nether'
  state.pos = { x: 143, y: 42, z: 36 }

  const c = loadBridge(state, (method, p) => {
    if (method === 'pearls' && p.mode === 'seek') {
      return { spent: 0, pearls: 0, stopped: 'piglin_brute вплотную — не отворачиваюсь' }
    }
    if (method === 'nether_tunnel') {
      // Blocked: bot does not move at all
      return { ok: false, stopped: 'устье в пещеру' }
    }
    return {}
  }, { ND_BARTER_SEEK: '1', ND_BARTER_FLOW: '1' })
  c.known.bastions = [{ x: 119, y: 54, z: 1 }]

  const siteBefore = c.getFact('bastion_site') ?? 0
  const r1 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r1.outcome, 'FAILURE', 'must return FAILURE when Brute blocks seek and relocation moved 0 bl')
  assert.equal(c.getFact('bastion_site') ?? 0, siteBefore, 'must NOT bump bastion_site when bot did not move')
  assert.equal(c.calls.filter((x: any) => x.method === 'bastion').length, 0, 'must NOT invoke bastion(mode=barter) right in front of Brute')

  // Even after stallGate trips (barterZero=3) with moved=0, bastion_site must NOT spuriously bump
  c.setBarterZero(3)
  const r2 = await c.runStrategy('PiglinBarter', 'piglinBarter')
  assert.equal(r2.outcome, 'FAILURE', 'stall without displacement must return FAILURE so director backs off cleanly')
  assert.equal(c.getFact('bastion_site') ?? 0, siteBefore, 'stall without real move/new bastion must NOT bump bastion_site')
})

test('W164-BB-3: 84 gold ingots -> PiglinBarter (14 pearls + FR) -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const start = make84IngotNetherWorld()
  start.facts.barter_setup_seconds = fact(0, 'observed', 0)
  const sim = createBarterBlazeEnv(start)
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed[0], 'PiglinBarter', `expected PiglinBarter first with 84 ingots, got ${sim.executed[0]}`)
  const iBarter = sim.executed.indexOf('PiglinBarter')
  const iFort = sim.executed.indexOf('FindFortress')
  const iBlaze = sim.executed.indexOf('GetBlazeRods')
  const iEyes = sim.executed.indexOf('CraftEyes')
  const iLeave = sim.executed.indexOf('LeaveNether')
  const iEnd = sim.executed.indexOf('EnterEnd')
  assert.ok(iBarter >= 0 && iFort > iBarter && iBlaze > iFort && iEyes > iBlaze && iLeave > iEyes && iEnd > iLeave,
    `expected PiglinBarter -> FindFortress -> GetBlazeRods -> CraftEyes -> LeaveNether -> EnterEnd, got ${sim.executed.join(' -> ')}`)
  assert.equal(sim.executed.filter(s => s === 'HuntEndermen').length, 0, 'no endermen grind needed after 84-ingot barter hit 14 pearls')
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W164-BB-4: permanently blocked PiglinBarter with 84 ingots backs off cleanly -> FindFortress -> GetBlazeRods -> HuntEndermen -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createBarterBlazeEnv(make84IngotNetherWorld(), { blockBarterPermanently: true })
  const { stopped } = await runDir(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.ok(sim.executed.filter(s => s === 'PiglinBarter').length <= 3, 'PiglinBarter must back off without infinite livelock')
  assert.ok(sim.executed.includes('FindFortress') && sim.executed.includes('GetBlazeRods'), 'must proceed to fortress & blaze rods')
  assert.ok(sim.executed.includes('HuntEndermen'), 'must pivot to HuntEndermen when barter fails')
  assert.ok(sim.executed.includes('LeaveNether') && sim.executed.includes('EnterEnd') && sim.executed.includes('KillDragon'))
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

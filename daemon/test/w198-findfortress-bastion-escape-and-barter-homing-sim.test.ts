'use strict'
// Wave 198 offline behavioral E2E simulator for:
// 1) w197-l25/slot-1@12..19m (7 pearls + 2x FR, FindFortress failing 21 bl from bastion -> quarantined -> fallback BastionBarter -> Brute):
//    strategy-bridge FindFortress while nearBastion(48) with FR>=1 (or >=6 pearls) digs a 64-bl closed escape tunnel AWAY
//    from the bastion and returns INTERRUPTED (never quarantining FindFortress into BastionBarter), capped at 4 attempts;
// 2) w197-l3/slot-1@80m (barterStallWiring at (-94,61,-27), 242 bl west of bastion (139,37), gold=28):
//    barterStallWiring and relocateForBarter without brute home TOWARD the 32-bl bastion perimeter instead of pushing further away;
// 3) w197-l3/slot-1@80m non-brute seek stall ("не сдвинуться с места") at dist>56 homes toward bastion, while piglin_brute still relocates AWAY;
// 4) Full StrategicDirector E2E from w197-l25/slot-1@12m (7 pearls + 2x FR): 2 INTERRUPTED FindFortress bastion-escape ticks never quarantine
//    FindFortress or bounce back into BastionBarter -> finds fortress -> GetBlazeRods -> pearls -> CraftEyes -> LeaveNether (netherPass) -> KillDragon.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (state: any, handle: (method: string, params: any) => any, initScript = '') {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${initScript}
    module.exports = {
      calls: testCalls,
      known,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W198-1: w197-l25/slot-1@12..19m FindFortress near bastion with 2x FR + 7 pearls digs 64-bl escape tunnel away and returns INTERRUPTED without quarantine', async () => {
  const st: any = ready({
    ender_pearl: 7,
    obsidian: 8,
    stone_pickaxe: 2,
    iron_pickaxe: 1,
    iron_sword: 1,
    cooked_mutton: 8,
    netherrack: 105
  })
  delete st.inventory.ender_eye
  st.potions = { fire_resistance: 2 }
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: -108, y: 58, z: 19 } // 21 bl from bastion (-94, 66, 4)

  const places: Record<string, any> = {
    'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 66, z: 4, dimension: 'the_nether' }
  }
  let tunnelMovesOut = false
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T07:36:00Z', places: { ...places }, deaths: [] } }
    if (method === 'nether_tunnel') {
      if (tunnelMovesOut) {
        st.pos = { x: params.x, y: params.y ?? 58, z: params.z }
      }
      return { ok: true, reached: tunnelMovesOut }
    }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: -94, y: 66, z: 4, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    const nStage = STAGES.find(entry => entry.name === 'nether');
    nStage.run = async () => {}; // simulates shelter(enter) empty return without strategyInterrupted
  `)

  await bridge.observe()
  // Attempt 1: still 21 bl from bastion after nether stage exits -> digs 64-bl tunnel AWAY from (-94,4) and returns INTERRUPTED!
  const r1 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(r1.outcome, 'INTERRUPTED', `FindFortress near bastion with 2x FR must return INTERRUPTED, got ${JSON.stringify(r1)}`)
  const t1 = bridge.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(t1, `must dig 64-bl escape tunnel away from bastion; calls=${JSON.stringify(bridge.calls)}`)
  const distTarget = Math.hypot(t1.params.x - (-94), t1.params.z - 4)
  assert.ok(distTarget >= 75, `escape tunnel target must move >=75 bl from bastion (-94,4), got ${distTarget.toFixed(1)}`)

  // Attempts 2..4 keep returning INTERRUPTED; attempt 5 hits the 4-attempt cap and returns normal SUCCESS (no infinite loop)
  const r2 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  const r3 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  const r4 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  const r5 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(r2.outcome, 'INTERRUPTED')
  assert.equal(r3.outcome, 'INTERRUPTED')
  assert.equal(r4.outcome, 'INTERRUPTED')
  assert.equal(r5.outcome, 'SUCCESS', '4-attempt escape cap must prevent infinite loop if permanently boxed in')

  // Control: once bot is >48 bl away from bastion, FindFortress resets streak and makes 0 extra escape tunnels
  st.pos = { x: -180, y: 60, z: 90 }
  const callsBeforeFar = bridge.calls.length
  const rFar = await bridge.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(rFar.outcome, 'SUCCESS')
  assert.equal(
    bridge.calls.slice(callsBeforeFar).some((c: any) => c.method === 'nether_tunnel'),
    false,
    'beyond 48 bl from bastion, FindFortress must not trigger bastion escape tunnel'
  )
})

test('W198-2: w197-l3/slot-1@80m barterStallWiring at 242 bl from bastion homes TOWARD bastion perimeter (never pushes further away)', async () => {
  const st: any = ready({
    gold_ingot: 28,
    stone_pickaxe: 3,
    iron_sword: 1,
    bread: 9,
    netherrack: 200
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: -94, y: 61, z: -27 } // 242 bl west of bastion (139, 37)

  const places: Record<string, any> = {
    'портал (ад)': { x: -10, y: 70, z: 2, dimension: 'the_nether' },
    'бастион (ад)': { x: 139, y: 55, z: 37, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T07:47:00Z', places: { ...places }, deaths: [] } }
    if (method === 'nether_tunnel') {
      st.pos = { x: params.x, y: params.y ?? 61, z: params.z }
      return { ok: true, reached: true }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      st.inventory.gold_ingot = 0
      st.inventory.ender_pearl = 10
      return { spent: 28, pearls: 10, stopped: 'золото кончилось' }
    }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 139, y: 55, z: 37, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    setBarterZero(3);
    barterRelocateAttempt = 6; // stale from earlier attempts — must NOT block homing back!
  `)

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(res.outcome, 'SUCCESS', `barterStallWiring must home toward bastion and complete trade; got ${JSON.stringify(res)}`)
  const tunnel = bridge.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(tunnel, `must tunnel toward bastion perimeter from 242 bl away; calls=${JSON.stringify(bridge.calls)}`)
  const d0 = Math.hypot(-94 - 139, -27 - 37)
  const d1 = Math.hypot(tunnel.params.x - 139, tunnel.params.z - 37)
  assert.ok(d1 < d0 - 30, `tunnel must close distance TOWARD bastion (139,37): d0=${d0.toFixed(1)} -> d1=${d1.toFixed(1)}`)
})

test('W198-3: at dist>56 from bastion, non-brute seek stall ("не сдвинуться с места") homes TOWARD bastion while piglin_brute still relocates AWAY', async () => {
  // 3a) Non-brute "не сдвинуться с места" at 110 bl from bastion -> homes TOWARD bastion
  const stA: any = ready({ gold_ingot: 24, stone_pickaxe: 2, iron_sword: 1, bread: 6, netherrack: 100 })
  delete stA.inventory.ender_eye
  delete stA.inventory.ender_pearl
  stA.armor = { feet: 'golden_boots' }
  stA.dimension = 'the_nether'
  stA.pos = { x: 29, y: 60, z: 37 } // 110 bl west of bastion (139, 37)

  let seekCallA = 0
  const bridgeA = loadBridge(stA, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T07:47:00Z', places: { 'бастион (ад)': { x: 139, y: 55, z: 37, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCallA++
      if (seekCallA === 1) return { spent: 0, pearls: 0, stopped: 'не сдвинуться с места: обход → 29,17: No path to the goal!' }
      stA.inventory.gold_ingot = 0
      stA.inventory.ender_pearl = 12
      return { spent: 24, pearls: 12, stopped: 'золото кончилось' }
    }
    if (method === 'nether_tunnel') {
      stA.pos = { x: params.x, y: 60, z: params.z }
      return { ok: true, reached: true }
    }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 139, y: 55, z: 37, dimension: 'the_nether' };
    known.bastions = [known.bastion];
  `)

  await bridgeA.observe()
  await bridgeA.runStrategy('PiglinBarter', 'piglinBarter', {})
  const tunnelA = bridgeA.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(tunnelA && tunnelA.params.x > 60, `non-brute stall at x=29 (bastion x=139) must home EAST toward bastion; got tx=${tunnelA?.params?.x}`)

  // 3b) Control: piglin_brute at 110 bl from bastion -> MUST relocate AWAY (tx < 29)
  const stB: any = ready({ gold_ingot: 24, stone_pickaxe: 2, iron_sword: 1, bread: 6, netherrack: 100 })
  delete stB.inventory.ender_eye
  delete stB.inventory.ender_pearl
  stB.armor = { feet: 'golden_boots' }
  stB.dimension = 'the_nether'
  stB.pos = { x: 29, y: 60, z: 37 }

  const bridgeB = loadBridge(stB, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T07:47:00Z', places: { 'бастион (ад)': { x: 139, y: 55, z: 37, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      return { spent: 0, pearls: 0, stopped: 'рядом piglin_brute' }
    }
    if (method === 'nether_tunnel') {
      stB.pos = { x: params.x, y: 60, z: params.z }
      return { ok: true, reached: true }
    }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 139, y: 55, z: 37, dimension: 'the_nether' };
    known.bastions = [known.bastion];
  `)

  await bridgeB.observe()
  await bridgeB.runStrategy('PiglinBarter', 'piglinBarter', {})
  const tunnelB = bridgeB.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(tunnelB && tunnelB.params.x < 29, `piglin_brute must ALWAYS relocate AWAY (west, tx < 29); got tx=${tunnelB?.params?.x}`)
})

test('W198-4: StrategicDirector E2E from w197-l25/slot-1@12m (7 pearls + 2x FR) never falls back to BastionBarter after 2 INTERRUPTED FindFortress escapes -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -108, y: 58, z: 19 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -241, y: 66, z: -384 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -35, y: 65, z: -55 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(360, 'observed', 0)
  s.facts.fire_resistance_count = fact(2, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 66, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 6, stone_tool: 2, iron: 7, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 8, food_points: 48, bucket: 2, water: 1, lighter: 1, obsidian: 8,
    beds: 1, pearls: 7, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 160, shield: 1
  }
  s.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 8,
    golden_boots: 1, flint_and_steel: 1, water_bucket: 1, white_bed: 1, shield: 1,
    ender_pearl: 7, obsidian: 8, netherrack: 160
  }

  const cur = cloneWorld(s)
  let now = 0
  let findFortressTries = 0
  let leftNetherOk = false
  const executed: string[] = []
  const env: Environment = {
    observe: async () => cloneWorld(cur),
    now: () => now,
    sleep: async (ms: number) => { now += ms },
    cancel: async () => {},
    execute: async (cmd: SkillCommand): Promise<ExecutionResult> => {
      executed.push(cmd.strategy)
      now += 2000
      if (cmd.strategy === 'FindFortress') {
        findFortressTries++
        if (findFortressTries <= 2) {
          // Exact W198 strategy-bridge behavior: bastion escape returns INTERRUPTED without quarantining FindFortress!
          cur.position = { x: cur.position!.x - 32, y: 58, z: cur.position!.z + 32 }
          return { outcome: 'INTERRUPTED', reason: 'выход из зоны бастиона к крепости при FR/жемчуге', events: [] }
        }
        cur.facts.fortress = fact(true, 'observed', now)
        cur.facts.fortress_position = fact({ x: -210, y: 62, z: 95 }, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'GetBlazeRods') {
        cur.resources.rods = 7
        cur.inventory.blaze_rod = 7
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'BastionBarter' || cmd.strategy === 'HuntEndermen') {
        cur.resources.pearls = 14
        cur.inventory.ender_pearl = 14
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'CraftEyes') {
        cur.resources.eyes = 14
        cur.inventory.ender_eye = 14
        cur.resources.pearls = 0
        cur.inventory.ender_pearl = 0
        cur.resources.rods = 0
        cur.inventory.blaze_rod = 0
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'LeaveNether') {
        cur.dimension = 'overworld'
        cur.position = { x: -241, y: 66, z: -384 }
        leftNetherOk = netherPass({ dimension: cur.dimension, health: cur.health, deaths: 0, inventory: cur.inventory, eyesNeed: 12 })
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'PrepareEnd') {
        cur.facts.end_ready = fact(true, 'observed', now)
        cur.resources.beds = 5
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'FindStronghold') {
        cur.facts.stronghold = fact(true, 'observed', now)
        cur.facts.end_portal = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'EnterEnd') {
        cur.dimension = 'the_end'
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'KillDragon') {
        cur.facts.dragon_dead = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }

  const director = new StrategicDirector(speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true }), env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 35; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  assert.equal(stopped, 'goal', `expected dragon goal achieved; stopped=${stopped} executed=${executed.join('->')}`)
  const firstRodsIdx = executed.indexOf('GetBlazeRods')
  const firstBastionIdx = executed.indexOf('BastionBarter')
  assert.ok(firstRodsIdx >= 0, `must reach GetBlazeRods; executed=${executed.join('->')}`)
  assert.ok(firstBastionIdx < 0 || firstRodsIdx < firstBastionIdx,
    `must finish FindFortress -> GetBlazeRods BEFORE revisiting BastionBarter; executed=${executed.join('->')}`)
  assert.equal(leftNetherOk, true, 'must pass honest netherPass on LeaveNether')
})

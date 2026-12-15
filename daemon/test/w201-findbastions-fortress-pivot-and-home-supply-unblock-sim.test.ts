'use strict'
// Wave 201 offline behavioral E2E simulator for:
// 1) w200-l25/slot-3@1.2..47m (fortress seen 53 bl east, FindBastions wandered 159 bl away for 45 min):
//    after 1 dry FindBastions pass when known.fortress is already known and blaze rods are still needed,
//    strategy-bridge defers bastion search for 6 min (bastions_exhausted=true, bastion=false) and returns FAILURE
//    so the graph immediately farms GetBlazeRods; automatically lifts once rods are complete or when no fortress is known;
// 2) w200-l25/slot-1@26..75m (gold_ingot x10 + iron_ingot x7, 0 pickaxes, 52 min stuck in ReturnHomeForSupply 98 bl from portal):
//    when ReturnHomeForSupply hits its 90s stall cooldown with 0 pickaxes and iron/stone in bag, strategy-bridge clears
//    barterSmallCooldownUntil AND runs replenishNetherSupply() to craft a pickaxe in-place (returning INTERRUPTED to replan);
//    control: when no stems are found, still returns FAILURE with 0 extra returnFromNether calls while keeping PiglinBarter unblocked;
// 3) Full StrategicDirector E2E from w200-l25/slot-3@1.2m: 1 dry FindBastions -> immediate GetBlazeRods -> BastionBarter ->
//    CraftEyes -> LeaveNether (netherPass) -> FindStronghold -> EnterEnd -> KillDragon.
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

function loadBridge (state: any, handle: (method: string, params: any) => any, opts: { pickLeft?: number; initScript?: string } = {}) {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: opts.pickLeft ?? 250, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: ${opts.pickLeft ?? 250}, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${opts.initScript || ''}
    module.exports = {
      calls: testCalls,
      known,
      getBarterCooldown: () => barterSmallCooldownUntil,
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

test('W201-1: w200-l25/slot-3 dry FindBastions with known fortress defers bastion search so GetBlazeRods runs, lifting once rods are done', async () => {
  const st: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, cooked_mutton: 8, netherrack: 200 })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.blaze_rod
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: 6, y: 62, z: 9 }

  const places: Record<string, any> = {
    'портал (ад)': { x: 6, y: 62, z: 9, dimension: 'the_nether' },
    'крепость Ада': { x: 59, y: 62, z: 9, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T09:15:00Z', places: { ...places }, deaths: [] } }
    return { ok: true }
  }, { initScript: `
    known.fortress = { x: 59, y: 62, z: 9, dimension: 'the_nether' };
    const bStage = STAGES.find(entry => entry.name === 'bastion');
    bStage.run = async () => {}; // dry FindBastions pass: found 0 bastions
  ` })

  await bridge.observe()
  const r1 = await bridge.runStrategy('FindBastions', 'findBastions', {})
  assert.equal(r1.outcome, 'FAILURE', `dry FindBastions with known fortress must return FAILURE to hand off to GetBlazeRods; got ${JSON.stringify(r1)}`)

  const obsDeferred = await bridge.observe()
  assert.equal(obsDeferred.facts.bastions_exhausted?.value, true, 'must temporarily set bastions_exhausted=true while rods are still needed')
  assert.equal(obsDeferred.facts.bastion?.value, false, 'must set bastion=false while deferred for fortress')

  // Control A: once 6 blaze rods are farmed, defer automatically lifts so bastion search resumes!
  st.inventory.blaze_rod = 6
  const obsAfterRods = await bridge.observe()
  assert.equal(obsAfterRods.facts.bastions_exhausted?.value, false, 'once rods are done, bastions_exhausted must lift immediately')
  assert.equal(obsAfterRods.facts.bastion?.status, 'unknown', 'once rods are done, bastion fact must return to unknown so FindBastions resumes')

  // Control B: without known.fortress, dry FindBastions does NOT defer bastion search
  const stNoF: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, cooked_mutton: 8 })
  delete stNoF.inventory.ender_eye
  delete stNoF.inventory.ender_pearl
  delete stNoF.inventory.blaze_rod
  stNoF.armor = { feet: 'golden_boots' }
  stNoF.dimension = 'the_nether'
  stNoF.pos = { x: 6, y: 62, z: 9 }
  const bridgeNoF = loadBridge(stNoF, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T09:15:00Z', places: { 'портал (ад)': { x: 6, y: 62, z: 9, dimension: 'the_nether' } }, deaths: [] } }
    return { ok: true }
  }, { initScript: `
    known.fortress = null;
    const bStage = STAGES.find(entry => entry.name === 'bastion');
    bStage.run = async () => {};
  ` })
  await bridgeNoF.observe()
  const rNoF = await bridgeNoF.runStrategy('FindBastions', 'findBastions', {})
  assert.equal(rNoF.outcome, 'SUCCESS', 'without known.fortress, dry FindBastions must NOT defer bastion search')
  const obsNoF = await bridgeNoF.observe()
  assert.equal(obsNoF.facts.bastions_exhausted?.value, false)
})

test('W201-2: w200-l25/slot-1 stalled ReturnHomeForSupply with 0 pickaxes + iron_ingotx7 clears barter cooldown and runs replenishNetherSupply()', async () => {
  // 2a) replenishNetherSupply succeeds in crafting iron_pickaxe -> resets stall & returns INTERRUPTED to replan!
  const st: any = ready({ gold_ingot: 10, iron_ingot: 7, cobblestone: 12, blackstone: 370, iron_sword: 1, cooked_mutton: 4 })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: -107, y: 63, z: 12 } // 98 bl from portal (-35, 65, -55)

  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') {
      return { state: { updatedAt: '2026-12-14T09:20:00Z', places: { 'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' } }, deaths: [] } }
    }
    return { ok: true }
  }, { pickLeft: 0, initScript: `
    known.netherPortal = { x: -35, y: 65, z: -55 };
    barterSmallCooldownUntil = gameClock.now() + 180000;
    barterSmallCooldownPos = { x: -107, z: 12 };
    testState._homeCalls = 0;
    testState._supplyCalls = 0;
    returnFromNether = async () => {
      testState._homeCalls++;
      if (testState._homeCalls === 1) state.pos = { x: -85, y: 63, z: 12 };
      if (testState._homeCalls === 2) state.pos = { x: -62, y: 114, z: 12 };
      if (testState._homeCalls <= 2) throw Object.assign(new Error('tactical'), { strategyInterrupted: true });
    };
    replenishNetherSupply = async () => {
      testState._supplyCalls++;
      testState.inventory.iron_pickaxe = 1;
      state.inventory.iron_pickaxe = 1;
      return { ready: true };
    };
  ` })

  await bridge.observe()
  const attempt = () => bridge.runStrategy('ReturnHomeForSupply', 'leaveNether')
  // Второй отрезок короче по XZ на 11 блоков, но удаляет от рамы по высоте.
  assert.equal((await attempt()).outcome, 'INTERRUPTED')
  assert.equal((await attempt()).outcome, 'INTERRUPTED')
  assert.equal((await attempt()).outcome, 'FAILURE')
  assert.equal(st._homeCalls, 3)
  assert.equal((await attempt()).outcome, 'INTERRUPTED')
  assert.equal(st._supplyCalls, 1, 'must invoke replenishNetherSupply() once on stalled ReturnHomeForSupply with 0 picks + iron_ingot>=3')
  assert.equal(st._homeCalls, 3, 'must NOT call returnFromNether() again during cooldown')
  assert.equal(bridge.getBarterCooldown(), 0, 'stalled ReturnHomeForSupply must clear barterSmallCooldownUntil so PiglinBarter is unblocked')

  // 2b) Control: if replenishNetherSupply finds no stems (0 picks still), returns FAILURE cleanly & still clears barterSmallCooldownUntil
  const stFail: any = ready({ gold_ingot: 10, iron_ingot: 7, cobblestone: 12, iron_sword: 1 })
  delete stFail.inventory.ender_eye
  delete stFail.inventory.ender_pearl
  delete stFail.inventory.stone_pickaxe
  delete stFail.inventory.iron_pickaxe
  stFail.armor = { feet: 'golden_boots' }
  stFail.dimension = 'the_nether'
  stFail.pos = { x: -107, y: 63, z: 12 }

  const bridgeFail = loadBridge(stFail, (method) => {
    if (method === 'recall') {
      return { state: { updatedAt: '2026-12-14T09:20:00Z', places: { 'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' } }, deaths: [] } }
    }
    return { ok: true }
  }, { pickLeft: 0, initScript: `
    known.netherPortal = { x: -35, y: 65, z: -55 };
    barterSmallCooldownUntil = gameClock.now() + 180000;
    testState._homeCalls = 0;
    testState._supplyCalls = 0;
    returnFromNether = async () => { testState._homeCalls++; };
    replenishNetherSupply = async () => { testState._supplyCalls++; return { ready: false, reason: 'нет стеблей' }; };
  ` })

  await bridgeFail.observe()
  await bridgeFail.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  await bridgeFail.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  const rFail3 = await bridgeFail.runStrategy('ReturnHomeForSupply', 'leaveNether', {})
  assert.equal(rFail3.outcome, 'FAILURE')
  assert.equal(stFail._supplyCalls, 1)
  assert.equal(stFail._homeCalls, 2)
  assert.equal(bridgeFail.getBarterCooldown(), 0)
})

test('W201-3: StrategicDirector E2E from w200-l25/slot-3@1.2m pivots from 1 dry FindBastions -> GetBlazeRods (6/6) -> BastionBarter -> LeaveNether -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 6, y: 62, z: 9 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 0, y: 65, z: 0 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 6, y: 62, z: 9 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(360, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: 59, y: 62, z: 9 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 8, stone_tool: 2, iron: 4, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 8, food_points: 48, bucket: 2, water: 1, lighter: 2, obsidian: 0,
    beds: 1, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 128, shield: 1
  }
  s.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 8,
    golden_boots: 1, flint_and_steel: 2, water_bucket: 1, white_bed: 1, shield: 1, netherrack: 128
  }

  const cur = cloneWorld(s)
  let now = 0
  let findBastionsRuns = 0
  let leftNetherOk = false
  const history: string[] = []
  const env: Environment = {
    observe: async () => cloneWorld(cur),
    now: () => now,
    sleep: async (ms: number) => { now += ms },
    cancel: async () => {},
    execute: async (cmd: SkillCommand): Promise<ExecutionResult> => {
      history.push(cmd.strategy)
      now += 10000
      if (cmd.strategy === 'FindBastions') {
        findBastionsRuns++
        if (findBastionsRuns === 1 && cur.resources.rods < 6) {
          // Simulates W201: 1 dry pass with known fortress -> defer bastion search -> go farm rods!
          cur.facts.bastion = fact(false, 'observed', now)
          cur.facts.bastions_exhausted = fact(true, 'observed', now)
          return { outcome: 'FAILURE', reason: 'бастион не найден при известной крепости — сначала забираю стержни', events: [] }
        }
        cur.facts.bastion = fact(true, 'observed', now)
        cur.facts.bastions_exhausted = fact(false, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'GetBlazeRods') {
        cur.resources.rods = 7
        cur.inventory.blaze_rod = 7
        // Once rods are complete, W201 automatically lifts bastion search defer!
        delete cur.facts.bastion
        cur.facts.bastions_exhausted = fact(false, 'observed', now)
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
        cur.position = { x: 0, y: 65, z: 0 }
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
  assert.equal(stopped, 'goal', `E2E must finish rods -> pearls -> KillDragon; stopped=${stopped} history=${history.join('->')}`)
  const firstRods = history.indexOf('GetBlazeRods')
  assert.ok(firstRods >= 0 && firstRods <= 2, `must pivot to GetBlazeRods immediately (<=1 dry FindBastions); history=${history.join('->')}`)
  assert.equal(leftNetherOk, true, 'must pass honest netherPass on LeaveNether')
})

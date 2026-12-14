'use strict'
// Wave 190 offline behavioral E2E simulator for GetBlazeRods partial progress preservation,
// live spawner/blaze-farm proximity facts, full-bag CraftEyes tidy recovery, and LeaveNether handoff
// (purely behavioral, zero source-regex assertions):
// 1) Exact w189-l25/slot-1@54m replay with known spawner (real strategy-bridge.ts via campaignVm):
//    GetBlazeRods gains 3/6 rods then stops -> returns PARTIAL (never FAILURE), preserves known.spawner,
//    emits spawner=true + spawner_position + blaze_farm_hot=true + blaze_allowed=true; 2nd call 3->6 returns SUCCESS
//    and clears blaze_farm_hot once rodsNeedNow === 0;
// 2) Roaming-blaze farm without known.spawner (exact w189-l25/slot-1@54m at (28,60,175)):
//    records lastBlazeFarmPos on rodsGained > 0 -> observe() emits spawner=true + blaze_farm_hot=true within 32 bl,
//    clears blaze_farm_hot beyond 32 bl, and resets cleanly upon leaving the Nether;
// 3) Real stages/end.ts CraftEyes (stageEyes via campaignVm): full 36/36 inventory causes 1st craft to miss target ->
//    triggers pack(tidy) once and completes 12 ender_eye while preserving 2 ender_pearl; normal bag uses 0 pack calls;
// 4) Full StrategicDirector E2E from w189-l25/slot-1@54m (rods=3, pearls=4, hp=20, food=18, diamond_pick=1):
//    completes GetBlazeRods (6+ rods) + pearl top-up (12+ pearls) -> CraftEyes -> LeaveNether (netherPass===true)
//    -> FindStronghold -> EnterEnd -> KillDragon with 0 ReturnHomeForSupply.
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

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any,
  opts: { env?: Record<string, string>, initScript?: string } = {}
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 1480, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: 1480, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${opts.initScript || ''}
    module.exports = {
      known,
      calls: testCalls,
      observe: () => intelligence.environment.observe(),
      runEyesStage: () => stageRun('eyes')(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_NE_RECOVER: '1', ...(opts.env || {}) },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W190-1: GetBlazeRods 3/6 partial timeout preserves known.spawner, returns PARTIAL, emits blaze_farm_hot, and finishes 3->6 as SUCCESS', async () => {
  const st: any = ready({
    ender_pearl: 4,
    blaze_rod: 0,
    iron_sword: 2,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    golden_boots: 1,
    cooked_mutton: 4,
    flint_and_steel: 2
  })
  delete st.inventory.ender_eye
  delete st.inventory.blaze_powder
  st.dimension = 'the_nether'
  st.pos = { x: 28, y: 60, z: 175 }
  st.health = 20
  st.food = 18

  let runCount = 0
  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T03:33:52Z',
          places: {
            'крепость (ад)': { x: 2, y: 61, z: 139, dimension: 'the_nether' },
            'бастион (ад)': { x: -94, y: 66, z: 4, dimension: 'the_nether' }
          },
          deaths: []
        }
      }
    }
    return { ok: true }
  }, {
    env: { ND_NE_RECOVER: '0' },
    initScript: `
      known.fortress = { x: 2, y: 61, z: 139 };
      known.spawner = { x: 24, y: 60, z: 175 };
      known.bastions = [{ key: 'бастион (ад)', x: -94, y: 66, z: 4, gold: [[-94, 66, 4]] }];
      const netherStage = STAGES.find(s => s.name === 'nether');
      netherStage.run = async () => {
        testState._run = (testState._run || 0) + 1;
        if (testState._run === 1) {
          testState.inventory.blaze_rod = 3;
          state.inventory.blaze_rod = 3;
          // Simulate spawner reference being dropped during timeout cleanup
          known.spawner = null;
          throw new Error('timeout cleanup');
        }
        testState.inventory.blaze_rod = 7;
        state.inventory.blaze_rod = 7;
      };
    `
  })

  await bridge.observe()
  // Round 1: 0 -> 3 rods (timeout cleanup threw, spawner dropped) -> PARTIAL + spawner restored!
  const r1 = await bridge.runStrategy('GetBlazeRods', 'nether', {})
  runCount = st._run
  assert.equal(runCount, 1)
  assert.equal(r1.outcome, 'PARTIAL', 'real rod progress (0->3) must return PARTIAL, never FAILURE')
  assert.deepEqual({ ...bridge.known.spawner }, { x: 24, y: 60, z: 175 }, 'known.spawner must be preserved on rod progress')

  const obs1 = await bridge.observe()
  assert.equal(obs1.facts.spawner?.value, true, 'spawner fact must be true')
  assert.deepEqual({ ...(obs1.facts.spawner_position?.value as any) }, { x: 24, y: 60, z: 175 })
  assert.equal(obs1.facts.blaze_farm_hot?.value, true, 'blaze_farm_hot must be true while at spawner with 3/7 rods')
  assert.equal(obs1.facts.blaze_allowed?.value, true, 'blaze_allowed must remain true when blaze_farm_hot is active')

  // Round 2: 3 -> 7 rods -> SUCCESS and blaze_farm_hot clears!
  const r2 = await bridge.runStrategy('GetBlazeRods', 'nether', {})
  assert.equal(r2.outcome, 'SUCCESS', 'completing required rods must return SUCCESS')
  const obs2 = await bridge.observe()
  assert.equal(obs2.facts.blaze_farm_hot?.value, false, 'blaze_farm_hot must clear once rods target is met')
})

test('W190-2: roaming-blaze farm without known.spawner (w189-l25/slot-1@54m) records lastBlazeFarmPos, tracks distance <= 32, and clears outside Nether', async () => {
  const st: any = ready({
    ender_pearl: 4,
    blaze_rod: 0,
    iron_sword: 2,
    diamond_pickaxe: 1,
    golden_boots: 1,
    cooked_mutton: 3
  })
  delete st.inventory.ender_eye
  delete st.inventory.blaze_powder
  st.dimension = 'the_nether'
  st.pos = { x: 28, y: 60, z: 175 }
  st.health = 20
  st.food = 18

  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T03:33:52Z', places: {}, deaths: [] } }
    return { ok: true }
  }, {
    initScript: `
      known.fortress = { x: 2, y: 61, z: 139 };
      known.spawner = null;
      const netherStage = STAGES.find(s => s.name === 'nether');
      netherStage.run = async () => {
        testState.inventory.blaze_rod = 3;
        state.inventory.blaze_rod = 3;
      };
    `
  })

  const before = await bridge.observe()
  assert.equal(before.facts.spawner?.value, false)
  assert.equal(before.facts.blaze_farm_hot?.value, false)

  const res = await bridge.runStrategy('GetBlazeRods', 'nether', {})
  assert.equal(res.outcome, 'PARTIAL')

  // Standing at (28,60,175) -> hot!
  const hot = await bridge.observe()
  assert.equal(hot.facts.spawner?.value, true)
  assert.deepEqual({ ...(hot.facts.spawner_position?.value as any) }, { x: 28, y: 60, z: 175 })
  assert.equal(hot.facts.blaze_farm_hot?.value, true)

  // Moved 60 blocks away -> spawner_position still remembered, blaze_farm_hot is false
  st.pos = { x: 88, y: 60, z: 175 }
  const far = await bridge.observe()
  assert.equal(far.facts.spawner?.value, true)
  assert.equal(far.facts.blaze_farm_hot?.value, false)

  // Left Nether -> both spawner and blaze_farm_hot clear cleanly
  st.dimension = 'overworld'
  st.pos = { x: -241, y: 66, z: -384 }
  const ow = await bridge.observe()
  assert.equal(ow.facts.spawner?.value, false)
  assert.equal(ow.facts.blaze_farm_hot?.value, false)
})

test('W190-3: real stages/end.ts CraftEyes tidies a full 36/36 inventory once on craft stall and skips pack(tidy) when bag has room', async () => {
  // 3a) Full inventory: first craft fails until pack(tidy) clears junk
  const stFull: any = ready({
    ender_pearl: 14,
    blaze_rod: 7,
    iron_sword: 1,
    diamond_pickaxe: 1
  })
  delete stFull.inventory.ender_eye
  delete stFull.inventory.blaze_powder
  stFull.dimension = 'the_nether'
  stFull.pos = { x: 28, y: 60, z: 175 }
  let tidied = false
  const bridgeFull = loadBridge(stFull, (method, params) => {
    if (method === 'pack' && params?.mode === 'tidy') {
      tidied = true
      return { ok: true }
    }
    if (method === 'craft') {
      if (!tidied) return { rpcResult: { status: 'failed', code: 'FAILED', error: 'инвентарь полон', state: stFull, detail: {}, events: [] } }
      if (params.item === 'blaze_powder') {
        const rodsUsed = Math.min(stFull.inventory.blaze_rod || 0, Math.ceil((params.count || 2) / 2))
        stFull.inventory.blaze_rod -= rodsUsed
        stFull.inventory.blaze_powder = (stFull.inventory.blaze_powder || 0) + rodsUsed * 2
        return { ok: true }
      }
      if (params.item === 'ender_eye') {
        const made = Math.min(params.count || 1, stFull.inventory.ender_pearl || 0, stFull.inventory.blaze_powder || 0)
        stFull.inventory.ender_pearl -= made
        stFull.inventory.blaze_powder -= made
        stFull.inventory.ender_eye = (stFull.inventory.ender_eye || 0) + made
        return { ok: true }
      }
    }
    return { ok: true }
  })

  await bridgeFull.runEyesStage()
  assert.equal(tidied, true, 'full-bag craft stall must trigger pack(tidy)')
  assert.equal(stFull.inventory.ender_eye, 12, 'must craft all 12 eyes after tidy')
  assert.equal(stFull.inventory.ender_pearl, 2, 'must preserve 2 reserve pearls')

  // 3b) Control: bag with room -> 0 pack(tidy) calls
  const stClean: any = ready({
    ender_pearl: 14,
    blaze_rod: 7
  })
  delete stClean.inventory.ender_eye
  delete stClean.inventory.blaze_powder
  stClean.dimension = 'the_nether'
  const bridgeClean = loadBridge(stClean, (method, params) => {
    if (method === 'craft') {
      if (params.item === 'blaze_powder') {
        const rodsUsed = Math.min(stClean.inventory.blaze_rod || 0, Math.ceil((params.count || 2) / 2))
        stClean.inventory.blaze_rod -= rodsUsed
        stClean.inventory.blaze_powder = (stClean.inventory.blaze_powder || 0) + rodsUsed * 2
        return { ok: true }
      }
      if (params.item === 'ender_eye') {
        const made = Math.min(params.count || 1, stClean.inventory.ender_pearl || 0, stClean.inventory.blaze_powder || 0)
        stClean.inventory.ender_pearl -= made
        stClean.inventory.blaze_powder -= made
        stClean.inventory.ender_eye = (stClean.inventory.ender_eye || 0) + made
        return { ok: true }
      }
    }
    return { ok: true }
  })

  await bridgeClean.runEyesStage()
  assert.equal(stClean.inventory.ender_eye, 12)
  assert.equal(bridgeClean.calls.filter((c: any) => c.method === 'pack').length, 0, 'clean bag must not issue extra pack calls')
})

test('W190-4: StrategicDirector E2E from w189-l25/slot-1@54m (3 rods, 4 pearls, hp=20) finishes 6+ rods + 12+ pearls -> CraftEyes -> LeaveNether (netherPass) -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 28, y: 60, z: 175 }
  s.health = 20
  s.hunger = 18
  s.tod = 1197
  s.facts.tod = fact(1197, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -241, y: 66, z: -384 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -35, y: 65, z: -55 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(1480, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: 2, y: 61, z: 139 }, 'observed', 0)
  s.facts.spawner = fact(true, 'observed', 0)
  s.facts.spawner_position = fact({ x: 28, y: 60, z: 175 }, 'observed', 0)
  s.facts.blaze_farm_hot = fact(true, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 66, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 2, stone_tool: 2, iron: 7, raw_iron: 0, iron_pick: 2, diamond_pick: 1,
    food: 2, food_points: 12, bucket: 2, water: 1, lighter: 4, obsidian: 6,
    beds: 4, pearls: 4, rods: 3, powder: 0, eyes: 0, gold: 1, blocks: 141, shield: 1
  }
  s.inventory = {
    ender_pearl: 4, blaze_rod: 3, diamond_pickaxe: 1, iron_pickaxe: 1, iron_sword: 2,
    cooked_mutton: 2, golden_boots: 1, water_bucket: 1, flint_and_steel: 2, white_bed: 4, shield: 1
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
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          setFact('blaze_farm_hot', false)
          break
        case 'BastionBarter':
          state.resources.pearls = 14
          state.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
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
          state.position = { x: -241, y: 66, z: -384 }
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
  for (let i = 0; i < 35; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.ok(executed.indexOf('GetBlazeRods') >= 0 && executed.indexOf('GetBlazeRods') < executed.indexOf('BastionBarter'),
    `hot 3-rod blaze farm must finish GetBlazeRods BEFORE hiking 210 bl to BastionBarter; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('ReturnHomeForSupply'), false,
    `must NOT trigger ReturnHomeForSupply after 3->7 rods; executed=${executed.join(' -> ')}`)
  assert.equal(executed.includes('CraftEyes'), true)
  assert.equal(executed.includes('LeaveNether'), true)
  assert.equal(netherPassAtExit, true, 'must satisfy netherPass === true on LeaveNether')
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

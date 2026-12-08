'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import * as vm from 'node:vm'

import { DEFAULTS, NETHER } from '../src/speedrun-defaults'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { applyCosts } from '../src/core/cost-model'
import { loadCosts } from '../src/environments/cost-data'
import { fact } from '../src/core/world-state'
import { worldFromObservation } from '../src/environments/mineflayer'
import { campaign } from './campaign-fixture'
import { campaignSocket, campaignVm, daemonReply } from './campaign-source'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'

function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    return fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

// ============================================================================
// W13-1a: READY.bastion stone-pick chestsOnly entry, BastionBarter vs FindFortress,
//         and 0-pickaxe FindFortress realistic pricing (Slot 1 seq 104-176)
// ============================================================================

test('W13-1a: READY.bastion allows Nether stone-pick chestsOnly entry (Slot 1 +10m) and gold>=18 barter', () => {
  // Exact Slot 1 seq 108 state: stone_pickaxe x2, iron_pickaxe 0, iron 0, bread x7, food 20.
  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    pos: { x: 2, y: 69, z: 57 },
    armor: { head: 'golden_helmet' },
    inventory: { stone_pickaxe: 2, wooden_pickaxe: 4, stone_sword: 1, bread: 7, crafting_table: 1 }
  }
  const sit = { foes: 0, pickLeft: 367 }
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { readyBastion: () => READY.bastion(), setIronChestTried: v => { ironChestTried = v } }
  `, { socket: campaignSocket(daemonReply(state, sit, () => ({}))), globals: { testState: state, testSit: sit } })
  const mod = ctx.module.exports
  assert.equal(mod.readyBastion(), true, 'stone_pickaxe in Nether with !ironChestTried must allow Bastion chestsOnly entry')

  // Once Bastion chests were tried without finding iron, READY.bastion closes (unless >=18 gold is carried).
  mod.setIronChestTried(true)
  assert.equal(mod.readyBastion(), false, 'after ironChestTried with 0 iron_pickaxe and <18 gold, READY.bastion must close')

  // Carrying >= 18 gold ingots still allows barter-only entry without an iron pickaxe.
  state.inventory.gold_ingot = 18
  assert.equal(mod.readyBastion(), true, 'carrying >=18 gold ingots must allow barter-only Bastion entry')
})

test('W13-1a: known Bastion decisively outranks FindFortress even with FR held or low hunger', () => {
  withEnv({ ...DEFAULTS, ...NETHER, ND_GRAPH_SEARCH_RETURN: undefined }, () => {
    const reg = speedrunRegistry({ eyes: 12, beds: 7, portalBuckets: 1, deepLava: true, endPrepPrice: true })
    applyCosts(reg, loadCosts())

    // Slot 1 seq 108 with fire resistance already held and hunger <= 12 (worst-case for BastionBarter vs FindFortress).
    const state = worldFromObservation({
      state: {
        dimension: 'the_nether',
        pos: { x: 2, y: 69, z: 57 },
        health: 20,
        food: 12,
        inventory: {
          stone_pickaxe: 2,
          iron_pickaxe: 1,
          stone_sword: 1,
          bread: 7,
          crafting_table: 1,
          netherrack: 86
        }
      },
      known: {
        portal: { x: 23, y: 64, z: 13 },
        netherPortal: { x: 1, y: 74, z: 7 },
        bastion: { x: 99, y: 43, z: 48 }
      },
      facts: {
        nether_tools_ready: fact(true, 'observed', 0),
        nether_pick_swings: fact(367, 'observed', 0),
        blaze_allowed: fact(true, 'observed', 0),
        bastions_exhausted: fact(false, 'observed', 0),
        fire_resistance_count: fact(1, 'observed', 0)
      }
    }, 0)

    const p = plan(reg, state, dragonGoal)
    assert.equal(p.reason, 'goal')
    assert.equal(p.steps[0]?.id, 'BastionBarter',
      `expected BastionBarter before FindFortress; got ${p.steps.slice(0, 4).map(s => s.id).join(' -> ')}`)
    assert.equal(p.steps[1]?.id, 'FindFortress')

    // Detour risk surcharge increases FindFortress risk while Bastion is pending.
    const noReturnReg = withEnv({ ND_GRAPH_SEARCH_RETURN: '0' }, () => speedrunRegistry({ eyes: 12, beds: 7 }))
    assert.ok(reg.get('FindFortress')!.estimateRisk(state) > noReturnReg.get('FindFortress')!.estimateRisk(state))
  })
})

test('W13-1a: 0-pickaxe Nether state chooses ReturnHomeForSupply over blind FindFortress when AcquireNetherTools is exhausted', () => {
  withEnv({ ...DEFAULTS, ...NETHER }, () => {
    const reg = speedrunRegistry({ eyes: 12, beds: 7, portalBuckets: 1, deepLava: true, endPrepPrice: true })
    applyCosts(reg, loadCosts())

    // Slot 1 seq 174 state: 0 pickaxes (swings=0, stone_tool=0), AcquireNetherTools exhausted, portal known.
    const zeroPick = worldFromObservation({
      state: {
        dimension: 'the_nether',
        pos: { x: 0, y: 66, z: 7 },
        health: 20,
        food: 20,
        inventory: {
          stone_sword: 1,
          golden_axe: 1,
          stick: 3,
          oak_planks: 1,
          bread: 3,
          crafting_table: 1,
          netherrack: 547
        }
      },
      known: {
        portal: { x: 23, y: 64, z: 13 },
        netherPortal: { x: 1, y: 74, z: 7 },
        bastion: { x: 99, y: 43, z: 48 }
      },
      facts: {
        nether_portal: fact(true, 'observed', 0),
        nether_portal_position: fact({ x: 1, y: 74, z: 7 }, 'observed', 0),
        nether_tools_ready: fact(false, 'observed', 0),
        nether_pick_swings: fact(0, 'observed', 0),
        blaze_allowed: fact(true, 'observed', 0),
        bastions_exhausted: fact(false, 'observed', 0),
        nether_ready: fact(true, 'observed', 0)
      }
    }, 0)

    const p = plan(reg, zeroPick, dragonGoal, {
      excluded: new Set(['AcquireNetherTools']),
      rootExcluded: new Set(['BastionBarter', 'HuntEndermen'])
    })
    assert.equal(p.reason, 'goal')
    assert.equal(p.steps[0]?.id, 'ReturnHomeForSupply',
      `0-pickaxe Nether bot must return home for tools instead of blind FindFortress; got ${p.steps.slice(0, 5).map(s => s.id).join(' -> ')}`)
    assert.equal(p.steps[1]?.id, 'AcquireStoneTools')
    assert.equal(p.steps[2]?.id, 'EnterNether')

    // Worn pickaxe (swings=120, stone_pickaxe=1) must NOT pay the 0-pickaxe surcharge.
    const wornPick = worldFromObservation({
      state: {
        dimension: 'the_nether',
        pos: { x: 0, y: 66, z: 7 },
        health: 20,
        food: 20,
        inventory: { stone_pickaxe: 1, stone_sword: 1, bread: 5, crafting_table: 1 }
      },
      known: { netherPortal: { x: 1, y: 74, z: 7 } },
      facts: {
        nether_tools_ready: fact(false, 'observed', 0),
        nether_pick_swings: fact(120, 'observed', 0),
        blaze_allowed: fact(true, 'observed', 0)
      }
    }, 0)
    const ffZero = reg.get('FindFortress')!.estimateCost(zeroPick)
    const ffWorn = reg.get('FindFortress')!.estimateCost(wornPick)
    assert.ok(ffZero - ffWorn >= 15000, `0-pickaxe FindFortress (${ffZero}) must be far pricier than worn-pick (${ffWorn})`)
  })
})

// ============================================================================
// W13-2b: Unplanned the_nether -> overworld arrival updates known.portal & places['портал']
// ============================================================================

test('W13-2b: unplanned Nether->Overworld exit updates stale known.portal and persists via remember (Slot 4)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 16,
    dimension: 'the_nether',
    pos: { x: 37, y: 35, z: 9 },
    inventory: { stone_pickaxe: 2 }
  }
  const places: Record<string, any> = {
    'портал': { x: 294, y: -54, z: -64, dimension: 'overworld', note: 'старый подземный портал' },
    'портал (ад)': { x: 37, y: 35, z: 9, dimension: 'the_nether' }
  }
  const remembered: Array<Record<string, any>> = []
  const logs: string[] = []
  const c = campaign(state, { foes: 0 }, (method, params) => {
    if (method === 'recall') return { state: { places: JSON.parse(JSON.stringify(places)) } }
    if (method === 'ne_gold_first') {
      return {
        rpcResult: {
          status: 'done',
          detail: {},
          state: { ...state, dimension: 'overworld', pos: { x: 300, y: 7, z: 71 } },
          events: []
        }
      }
    }
    if (method === 'perceive' && params.block === 'nether_portal') {
      return { seen: [{ x: 298, y: 7, z: 71 }] }
    }
    if (method === 'remember') {
      remembered.push(params)
      // Simulate daemon session.remember updating places['портал'] to bot feet (300,7,71)
      places[params.place] = { x: 300, y: 7, z: 71, dimension: 'overworld', note: params.text }
      return { remembered: params.text, place: params.place }
    }
    return {}
  }, { logs })

  // Initial read in Nether loads old cast portal (294,-54,-64).
  await c.readMemory()
  assert.deepEqual({ x: c.known.portal.x, y: c.known.portal.y, z: c.known.portal.z }, { x: 294, y: -54, z: -64 })

  // Unplanned dimension exit during ne_gold_first arrives in Overworld at (300,7,71).
  await c.act('ne_gold_first', { timeoutSeconds: 480 })
  assert.deepEqual(
    { x: c.known.portal.x, y: c.known.portal.y, z: c.known.portal.z },
    { x: 300, y: 7, z: 71 },
    'acceptResult must immediately update stale known.portal on unplanned Nether->Overworld flip'
  )

  // readMemory perceives the exact adjacent nether_portal (298,7,71), persists via remember, and never reverts to -54.
  await c.readMemory()
  assert.equal(remembered.length, 1, 'readMemory must persist updated Overworld exit portal via remember')
  assert.equal(remembered[0].place, 'портал')
  assert.deepEqual({ x: c.known.portal.x, y: c.known.portal.y, z: c.known.portal.z }, { x: 298, y: 7, z: 71 })
  assert.ok(logs.some(l => /обновил «портал»/.test(l)))

  // Next readMemory reads the newly persisted portal (300,7,71) — never reverts to (294,-54,-64).
  await c.readMemory()
  assert.ok(Math.hypot(c.known.portal.x - 298, c.known.portal.z - 71) <= 4)
})

test('W13-2b: death in Nether respawning in Overworld does NOT overwrite known.portal', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 16,
    dimension: 'the_nether',
    pos: { x: 37, y: 35, z: 9 },
    lastDeathAt: 1000,
    inventory: {}
  }
  const places: Record<string, any> = {
    'портал': { x: 294, y: -54, z: -64, dimension: 'overworld' }
  }
  let rememberCalls = 0
  const c = campaign(state, { foes: 0 }, method => {
    if (method === 'recall') return { state: { places } }
    if (method === 'remember') { rememberCalls++; return {} }
    if (method === 'wait') {
      return {
        rpcResult: {
          status: 'interrupted',
          by: { type: 'death', pos: { x: 37, y: 35, z: 9 } },
          state: { ...state, dimension: 'overworld', pos: { x: 10, y: 64, z: 10 }, lastDeathAt: 2000 },
          events: [{ type: 'death' }]
        }
      }
    }
    return {}
  })
  await c.readMemory()
  // Prime lastDeathSeen with an alive refresh in the Nether.
  await c.refresh()
  // Now die in Nether and respawn at Overworld spawn (10,64,10).
  await c.act('wait', { seconds: 1 })
  await c.readMemory()
  assert.equal(rememberCalls, 0, 'death respawn must never overwrite known.portal')
  assert.deepEqual({ x: c.known.portal.x, y: c.known.portal.y, z: c.known.portal.z }, { x: 294, y: -54, z: -64 })
})

test('W13-2b: planned Nether->Overworld exit where places[портал] is already updated does not call remember again', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 16,
    dimension: 'the_nether',
    pos: { x: 37, y: 35, z: 9 },
    inventory: {}
  }
  const places: Record<string, any> = {
    'портал': { x: 298, y: 7, z: 71, dimension: 'overworld' }
  }
  let rememberCalls = 0
  const c = campaign(state, { foes: 0 }, method => {
    if (method === 'recall') return { state: { places } }
    if (method === 'remember') { rememberCalls++; return {} }
    if (method === 'portal') {
      return {
        rpcResult: {
          status: 'done',
          detail: {},
          state: { ...state, dimension: 'overworld', pos: { x: 300, y: 7, z: 71 } },
          events: []
        }
      }
    }
    return {}
  })
  await c.act('portal', { mode: 'enter' })
  await c.readMemory()
  assert.equal(rememberCalls, 0, 'already-synced exit portal within 12 blocks needs no duplicate remember')
  assert.deepEqual({ x: c.known.portal.x, y: c.known.portal.y, z: c.known.portal.z }, { x: 298, y: 7, z: 71 })
})

// ============================================================================
// W13-2c: Autopilot keepTools yields to speedrun/active intents & kit.ts craft retries lock
// ============================================================================

function loadAutopilotFixture(opts: { mode?: string; craftStub?: () => Promise<void> } = {}) {
  let craftCalls = 0
  let clockNow = 10000
  const intervals = new Map<number, { fn: () => void; ms: number }>()
  let nextId = 1
  const fallback = new Proxy({}, { get: () => () => {} })
  const clockStub = {
    now: () => clockNow,
    setInterval: (fn: () => void, ms: number) => { const id = nextId++; intervals.set(id, { fn, ms }); return id },
    clearInterval: (id: number) => { intervals.delete(id) }
  }
  const context: any = {
    module: { exports: {} },
    console: { log () {}, error () {} },
    process: { env: {} },
    require (name: string) {
      if (name === './game-clock' || name === '../game-clock') return clockStub
      if (name === './items' || name === '../items') {
        return {
          toolPlan: () => ({ kind: 'pickaxe', item: 'stone_pickaxe', left: 20, pre: [] }),
          toolBudget: () => 151,
          itemNamed: () => ({ name: 'crafting_table' }),
          plankCount: () => 8
        }
      }
      if (name === './combat' || name === '../combat') return { HOSTILES: new Set(), retreat: async () => {}, nearestHostile: () => null }
      if (name === './actions' || name === '../actions') {
        return {
          craft: async () => {
            craftCalls++
            if (opts.craftStub) return opts.craftStub()
          },
          place: async () => {},
          eat: async () => null,
          bestFood: () => null,
          RISKY_FOOD: /$^/
        }
      }
      if (name === './movement' || name === '../movement') return { escapeWater: async () => ({}), inWater: () => false, sleep: async () => {} }
      if (name === './movement/water' || name === '../movement/water') return { owAirEmergency: () => false }
      if (name === './reflex-lock' || name === '../reflex-lock') return { start: async () => {} }
      if (name === './armor' || name === '../armor') return { equipBestArmor: async () => ({ equipped: [] }) }
      if (name === './combat-safety' || name === '../combat-safety') return { safeGround: () => true, inspect: () => ({ action: 'fight' }) }
      if (name === './social' || name === '../social') return { isPlayerEntity: () => false, noticePlayers: async () => {} }
      if (name === './gestures' || name === '../gestures') return { hook () {} }
      if (name === './loot' || name === '../loot') return { seen: () => [] }
      if (name === './needs' || name === './autopilot/needs') return require('../src/autopilot/needs')
      if (name === './suffocation' || name === './autopilot/suffocation') return {}
      return fallback
    }
  }
  vm.runInNewContext(bodySource(path.join(__dirname, '../src/autopilot.js')), cjsContext(context))
  const session: any = {
    current: null,
    eating: false,
    crafting: false,
    followGoal: null,
    playPolicy: opts.mode ? { mode: opts.mode } : { mode: 'free' },
    mcData: { blocksByName: { crafting_table: { id: 58 } } },
    bus: { emit () {} },
    journal: { append () {} }
  }
  const bot: any = {
    health: 20,
    currentWindow: null,
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { dimension: 'the_nether' },
    nearestEntity: () => null,
    findBlock: () => ({ position: { x: 1, y: 64, z: 0 } }),
    pathfinder: { setGoal () {} },
    clearControlStates () {}
  }
  const auto = new context.module.exports.Autopilot(session, {})
  return {
    auto,
    session,
    bot,
    getCraftCalls: () => craftCalls,
    advanceClock: (ms: number) => { clockNow += ms; for (const it of [...intervals.values()]) it.fn() }
  }
}

test('W13-2c: Autopilot.keepTools skips background tool craft in speedrun mode so campaign craft is never blocked', async () => {
  const f = loadAutopilotFixture({ mode: 'speedrun' })
  await f.auto.keepTools(f.bot)
  assert.equal(f.session.crafting, false, 'speedrun keepTools must not acquire session.crafting')
  assert.equal(f.getCraftCalls(), 0, 'speedrun keepTools must not craft in background')
})

test('W13-2c: Autopilot.keepTools respects 3s post-busy idle grace and aborts immediately when a task starts', async () => {
  let releaseCraft: (() => void) | null = null
  const f = loadAutopilotFixture({
    mode: 'free',
    craftStub: () => new Promise<void>(resolve => { releaseCraft = resolve })
  })
  // Recent active intent (1s ago) blocks keepTools during the 3s grace window.
  f.auto.lastBusyAt = 9000
  await f.auto.keepTools(f.bot)
  assert.equal(f.getCraftCalls(), 0, 'keepTools must wait 3s after lastBusyAt before crafting')

  // After 4s idle, keepTools starts crafting; if a new RPC intent starts, bounded() yields & clears session.crafting.
  f.advanceClock(4000)
  const run = f.auto.keepTools(f.bot)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(f.session.crafting, true)
  f.session.current = { name: 'craft' }
  f.advanceClock(300)
  await run
  if (releaseCraft) (releaseCraft as () => void)()
  assert.equal(f.session.crafting, false, 'session.crafting must clear immediately when an active intent arrives')
})

test('W13-2c: kit.ts craft() retries cleanly across multiple autopilot tool-craft lock errors (Slot 4)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 14,
    dimension: 'the_nether',
    pos: { x: 36, y: 35, z: 7 },
    inventory: { crafting_table: 1, cobblestone: 128, stick: 8, stone_pickaxe: 1 }
  }
  let craftAttempts = 0
  const c = campaign(state, { free: 20, foes: 0 }, (method, params) => {
    if (method === 'craft' && params.item === 'stone_pickaxe') {
      craftAttempts++
      if (craftAttempts <= 3) {
        return {
          rpcResult: {
            status: 'failed',
            code: 'FAILED',
            error: 'автопилот сейчас делает инструмент, повтори через секунду',
            detail: {},
            state,
            events: []
          }
        }
      }
      state.inventory.stone_pickaxe++
      return { crafted: 'stone_pickaxe', count: 1 }
    }
    return {}
  })
  const ok = await c.craft('stone_pickaxe', 1)
  assert.equal(ok, true, 'kit.ts craft() must retry across transient autopilot lock and succeed')
  assert.equal(craftAttempts, 4, 'expected 3 lock retries + 1 successful attempt')
})

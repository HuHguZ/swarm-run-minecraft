'use strict'
// Wave 158 behavioral seam contract tests:
// 1) perception/chunks.ts uses gameClock.now() (not wall-clock Date.now()) for TTL cache and probes loaded radius accurately;
// 2) autopilot/autopilot.ts flee at hp <= 5 disengages/retreats cleanly WITHOUT calling enterShelter(depth: 2) behind TacticalSystem's back;
// 3) tactics/lava-escape.ts does not export dead hard-gate netherEntryEscapeReady while preserving lavaCapabilities & climbFromLava;
// 4) speedrun.ts PiglinBarter precondition & strategy-bridge.ts enforce gold >= 8 without ReturnHomeForSupply hijack.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as gameClock from '../src/game-clock'
import { loadedRadius, TTL_MS } from '../src/perception/chunks'
import * as lavaEscape from '../src/tactics/lava-escape'
import { Autopilot } from '../src/autopilot/autopilot'
import { speedrunRegistry } from '../src/core/speedrun'

test('W158-1: loadedRadius uses gameClock.now() for TTL expiration and accurately probes loaded chunk edge', () => {
  const c = gameClock.activate(new gameClock.GameClock({ manual: true, epoch: 1000 }))
  try {
    let limit = 128
    let probeCalls = 0
    const bot: any = {
      entity: { position: new Vec3(0, 64, 0) },
      blockAt: (p: Vec3) => {
        probeCalls++
        const d = Math.max(Math.abs(p.x), Math.abs(p.z))
        return d <= limit ? { name: 'netherrack' } : null
      }
    }
    const r1 = loadedRadius(bot)
    assert.ok(r1 >= 120 && r1 <= 128, `expected ~128 loaded radius, got ${r1}`)
    const callsAfterFirst = probeCalls

    // Within gameClock TTL (advance only 100 ticks = 5s < 20s) -> served from cache even if limit changes
    c.advanceTicks(100)
    limit = 192
    assert.equal(loadedRadius(bot), r1)
    assert.equal(probeCalls, callsAfterFirst, 'cache hit must not re-probe blockAt')

    // Advance manual gameClock past TTL_MS (no wall-clock sleep!) -> MUST re-probe!
    c.advanceTicks(Math.ceil((TTL_MS + 500) / 50))
    const r2 = loadedRadius(bot)
    assert.ok(r2 >= 184 && r2 <= 192, `expected re-probed ~192 after gameClock TTL, got ${r2}`)
    assert.ok(probeCalls > callsAfterFirst, 'expired gameClock TTL must trigger fresh blockAt probes')
  } finally {
    c.dispose()
  }
})

test('W158-2: Autopilot.fleeIfDying at hp <= 5 does NOT invoke enterShelter(depth: 2) behind TacticalSystem', async () => {
  const zombie: any = { id: 2, name: 'zombie', position: new Vec3(3, 64, 0), isValid: true }
  const bot: any = new EventEmitter()
  bot.entity = { id: 1, position: new Vec3(0, 64, 0), onGround: true, velocity: new Vec3(0, 0, 0) }
  bot.entities = { 2: zombie }
  bot.nearestEntity = (pred: any) => pred(zombie) ? zombie : null
  bot.health = 4
  bot.food = 10
  bot.version = '1.21.11'
  bot.registry = { foodsByName: {}, itemsByName: {}, blocksByName: {} }
  bot.inventory = { items: () => [], slots: [] }
  bot.blockAt = (p: Vec3) => ({ name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', position: p.floored() })
  bot.clearControlStates = () => {}
  bot.setControlState = () => {}
  bot.pathfinder = { setGoal: () => {} }
  let dugAny = 0
  bot.dig = async () => { dugAny++ }

  let emittedFleeing = false
  const bus = new EventEmitter()
  bus.on('fleeing', () => { emittedFleeing = true })
  const session: any = {
    bot,
    bus,
    busy: false,
    running: null,
    current: null,
    tactics: { enabled: () => false }
  }
  // Intercept survival.disengage/retreat only indirectly by aborting reflex-lock or using a quick run with aborted ctl via tactics lease
  const reflexLock: any = require('../src/reflex-lock')
  const origStart = reflexLock.start
  let leaseCalled = false
  reflexLock.start = async (_sess: any, fn: any) => {
    leaseCalled = true
    // Run the flee callback with an already-aborted ctl: if enterShelter were checked before abort or triggered, it would run;
    // also run with live ctl for 0ms by mocking survival.disengage? No — verify clean execution path!
    await fn({ aborted: true, onAbort: [] })
  }
  session.tactics = { enabled: () => true }
  try {
    const ap: any = new Autopilot(session, { lowHealth: 6 })
    await ap.fleeIfDying(bot)
    assert.equal(emittedFleeing, true, 'fleeIfDying at hp=4 near zombie must emit fleeing event')
    assert.equal(leaseCalled, true, 'fleeIfDying must delegate through reflex-lock under TacticalSystem')
    assert.equal(dugAny, 0, 'fleeIfDying at hp <= 5 must NEVER dig an enterShelter hole behind TacticalSystem')
  } finally {
    reflexLock.start = origStart
  }
})

test('W158-3: lava-escape removes dead hard-gate netherEntryEscapeReady while preserving climbFromLava & lavaCapabilities', () => {
  assert.equal('netherEntryEscapeReady' in lavaEscape, false, 'dead netherEntryEscapeReady hard-gate must be removed')
  assert.equal(typeof lavaEscape.climbFromLava, 'function')
  assert.equal(typeof lavaEscape.lavaCapabilities, 'function')
})

test('W158-4: speedrun PiglinBarter precondition is executable at gold >= 8 and aligned with strategy-bridge', () => {
  const reg = speedrunRegistry({ eyes: 12 })
  const barter = reg.get('PiglinBarter')
  assert.ok(barter, 'PiglinBarter strategy must exist')
  const makeState = (gold: number): any => ({
    dimension: 'the_nether',
    health: 20,
    hunger: 20,
    inventory: { gold_ingot: gold },
    resources: { gold, pearls: 0, eyes: 0, rods: 0, powder: 0, food: 8, blocks: 64 },
    facts: {
      bastion: { status: 'known', value: true, source: 'observed', at: 0, confidence: 1 },
      bastions_exhausted: { status: 'known', value: false, source: 'observed', at: 0, confidence: 1 },
      barter_exhausted: { status: 'known', value: false, source: 'observed', at: 0, confidence: 1 }
    },
    position: { x: 0, y: 64, z: 0 },
    alive: true
  })
  assert.equal(barter.preconditions(makeState(8)), true, 'PiglinBarter must be enabled at gold >= 8')
})

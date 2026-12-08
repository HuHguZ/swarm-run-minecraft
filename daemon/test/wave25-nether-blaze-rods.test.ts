'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'

function stubModule (id: string, overrides: Record<string, any>) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  const base = prev?.exports ?? require(resolved)
  const merged = Object.assign(Object.create(null), base, overrides)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: merged } as any
  return () => {
    if (prev) require.cache[resolved] = prev
    else delete require.cache[resolved]
  }
}

function reloadFresh (id: string) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  delete require.cache[resolved]
  const mod = require(resolved)
  return {
    mod,
    restore () {
      if (prev) require.cache[resolved] = prev
      else delete require.cache[resolved]
    }
  }
}

function makeBot (hp = 12, food = 20, pos = new Vec3(0.5, 64, 0.5)) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: pos, onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }, { name: 'cooked_mutton', count: 6 }] }
  bot.blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
  bot.pathfinder = { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.equip = async () => {}
  bot.attack = () => {}
  return bot
}

test('W25-2a (w24-l2-blaze slot-1: 11 kills, 0 rods collected): at hp=12 without pit, scoops close rod (<=4.5 bl.) in quiet window but skips far rod (>4.5 bl.)', async () => {
  const prevPit = process.env.ND_BLZ_PIT
  process.env.ND_BLZ_PIT = '0' // simulates thin bridge where pit cannot be dug (badPitNear / pitOffUntil)
  const collectArgs: Array<{ radius: number; ms: number }> = []
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(12, 20)
  const blaze = { id: 50, name: 'blaze', position: new Vec3(7.5, 64, 0.5), isValid: true }

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop: () => {}, stats: {} }),
      makeReflex: () => ({ active: () => false, dir: () => null, stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [blaze],
      seesMe: () => true,
      reachTo: () => 7.0,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: (_b: any, r: number) => (r <= 4.5 ? 2 : 2),
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async (_b: any, _c: any, radius: number, ms: number) => {
        collectArgs.push({ radius, ms })
        ctl.aborted = true
      }
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) })
    }),
    stubModule('../src/pick', { canHit: () => false, aim: () => null, eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 625 }),
    stubModule('../src/movement', { sleep: async () => {} })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(collectArgs.length, 1, 'hp=12 in quiet window must scoop close rod (<=4.5 bl.)')
    assert.equal(collectArgs[0].radius, 4.5, 'close rod scoop must be capped to 4.5 blocks')
    assert.equal(collectArgs[0].ms, 2500, 'close rod scoop must use fast 2500ms timeout')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevPit === undefined) delete process.env.ND_BLZ_PIT; else process.env.ND_BLZ_PIT = prevPit
  }

  // Now verify far-only rods (>4.5 bl., 0 within 4.5 bl.) are NOT scooped at hp=12!
  const prevPit2 = process.env.ND_BLZ_PIT
  process.env.ND_BLZ_PIT = '0'
  let farCollects = 0
  let ticks = 0
  const ctl2: any = { aborted: false, onAbort: [] }
  const bot2 = makeBot(12, 20)
  const restore2 = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop: () => {}, stats: {} }),
      makeReflex: () => ({ active: () => false, dir: () => null, stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [blaze],
      seesMe: () => true,
      reachTo: () => 7.0,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: (_b: any, r: number) => (r <= 4.5 ? 0 : 2), // ONLY far rods (>4.5 bl.)
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => { farCollects++; ctl2.aborted = true }
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 })
    }),
    stubModule('../src/blaze/cover', {
      coverCell: () => null,
      exposure: () => ({ n: 1, w: 1 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) })
    }),
    stubModule('../src/pick', { canHit: () => false, aim: () => null, eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 625 }),
    stubModule('../src/movement', { sleep: async () => { if (++ticks >= 3) ctl2.aborted = true } })
  ]
  const fresh2 = reloadFresh('../src/blaze-melee')
  try {
    await fresh2.mod.meleeCamp({ bot: bot2 }, ctl2, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(farCollects, 0, 'must still refuse far rods (>4.5 bl.) at hp=12 without FR')
  } finally {
    fresh2.restore()
    for (const fn of restore2) fn()
    if (prevPit2 === undefined) delete process.env.ND_BLZ_PIT; else process.env.ND_BLZ_PIT = prevPit2
  }
})

test('W25-2b (w24-l2-blaze slot-1: 4 bridge pit failures): thin-bridge pit failure marks 4.5-block badPitSpots zone and increments bridgePitFails', async () => {
  let pitCalls = 0
  let ticks = 0
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(12, 20, new Vec3(0.5, 64, 0.5))
  const blaze = { id: 51, name: 'blaze', position: new Vec3(9.5, 64, 0.5), isValid: true }

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop: () => {}, stats: {} }),
      makeReflex: () => ({ active: () => false, dir: () => null, stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [blaze],
      seesMe: () => true,
      reachTo: () => 9.0,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => {
        pitCalls++
        // Move bot 3.5 blocks along the same thin bridge (old radius was 2.5 -> would retry!)
        bot.entity.position = new Vec3(4.0, 64, 0.5)
        return { ok: false, why: 'под ногами: air' }
      },
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 1, placed: 1, shut: 1 })
    }),
    stubModule('../src/blaze/cover', {
      coverCell: () => null,
      exposure: () => ({ n: 0, w: 0 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) })
    }),
    stubModule('../src/pick', { canHit: () => false, aim: () => null, eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 625 }),
    stubModule('../src/movement', { sleep: async () => { if (++ticks >= 4) ctl.aborted = true } })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const out = await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(pitCalls, 1, 'must NOT retry digging a pit 3.5 blocks away on the same thin bridge')
    assert.equal(out.bridgePitFails, 1, 'must count bridgePitFails on air/lava pit failure')
    assert.equal((out.badPitSpots || []).length, 1, 'must record badPitSpots entry')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

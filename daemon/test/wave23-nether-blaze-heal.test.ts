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

function makeBot (hp = 13, food = 20) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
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

test('W23-2a (s1 7 kills with pits:[]): at hp=13 without FR, meleeCamp digs healing pit instead of rushing into rod pickup or new sortie', async () => {
  let pitCalls = 0
  let collectCalls = 0
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(13, 20)
  const blaze = { id: 40, name: 'blaze', position: new Vec3(7.5, 64, 0.5), isValid: true }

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
      droppedRods: () => 3, // rods lying on floor (like s1!)
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => { pitCalls++; ctl.aborted = true; return { ok: true, sealed: true, depth: 3 } },
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => { collectCalls++ }
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 1, placed: 1, shut: 1 })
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
    const out = await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(pitCalls, 1, 'hp=13 (<14) without FR must trigger healing pit proactively')
    assert.equal(collectCalls, 0, 'must NOT rush into rod pickup at hp=13 before healing')
    assert.equal(out.approaches, 0, 'must NOT launch new sortie at hp=13 before healing')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W23-2b (s1 mob_attack:13.1): without FR at hp=18, steps back between sword swings when blaze closes to 2.15 blocks (<2.35)', async () => {
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(18, 20)
  const controls: string[] = []
  bot.setControlState = (k: string, v: boolean) => { if (v) controls.push(k); if (k === 'back' && v) ctl.aborted = true }
  const blaze = { id: 41, name: 'blaze', position: new Vec3(2.65, 64, 0.5), isValid: true } // feetDist = 2.15 < 2.35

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
      reachTo: () => 2.15,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) })
    }),
    stubModule('../src/pick', {
      canHit: () => true,
      aim: () => ({ point: blaze.position.offset(0, 1.0, 0) }),
      eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0)
    }),
    // Long cooldown ensures !ready right after first swing (or on entry)
    stubModule('../src/pvp', { cooldownMs: () => 50000 }),
    stubModule('../src/movement', { sleep: async () => {} })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.ok(controls.includes('back'), `must step back from blaze at 2.15 blocks (<2.35) between swings even at hp=18 (controls=${JSON.stringify(controls)})`)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W23-2c: stuck reflex under fireballs at critical hp=11 yields tick to healing pit instead of freezing to death', async () => {
  const prevReflex = process.env.ND_BLZ_REFLEX
  const prevWall = process.env.ND_BLZ2_WALL
  process.env.ND_BLZ_REFLEX = '1'
  process.env.ND_BLZ2_WALL = '0'

  let pitCalls = 0
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(11, 20)
  const blaze = { id: 42, name: 'blaze', position: new Vec3(7.5, 64, 0.5), isValid: true }

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({
        charged: () => true, quietFor: () => 300,
        incoming: () => [{ eta: 250, dir: new Vec3(-1, 0, 0) }],
        stop: () => {}, stats: {}
      }),
      makeReflex: () => ({ active: () => true, dir: () => null, reapply: () => {}, stop: () => {}, stats: {} }),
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
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => { pitCalls++; ctl.aborted = true; return { ok: true, sealed: true, depth: 3 } },
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 1, placed: 1, shut: 1 })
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
    assert.equal(pitCalls, 1, 'stuck reflex at hp=11 must yield tick to pitCritical instead of dying in уклонение')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevReflex === undefined) delete process.env.ND_BLZ_REFLEX; else process.env.ND_BLZ_REFLEX = prevReflex
    if (prevWall === undefined) delete process.env.ND_BLZ2_WALL; else process.env.ND_BLZ2_WALL = prevWall
  }
})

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

function makeBot (hp = 18, food = 20, pos = new Vec3(0.5, 70, 0.5)) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = { name: 'stone_sword' }
  bot.entity = { position: pos, onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false, isCollidedHorizontally: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 }, lava: { id: 10 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'stone_sword', count: 1 }, { name: 'cobblestone', count: 32 }, { name: 'cooked_mutton', count: 6 }] }
  bot.blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', type: 112, boundingBox: 'block' } : { name: 'air', type: 0, boundingBox: 'empty' })
  bot.pathfinder = {
    movements: { scafoldingBlocks: [], blocksCantBreak: new Set(), allowSprinting: false, maxDropDown: 3, canDig: false },
    setMovements (m: any) { this.movements = m },
    setGoal () {},
    isMoving: () => false
  }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.look = async () => {}
  bot.equip = async () => {}
  bot.attack = () => {}
  return bot
}

test('W26-2a (w25-l2-blaze s1/s3): droppedRods checks restOf distance, allows 4-block plinth step drop, and honors skipIds', () => {
  const bot = makeBot(18, 20, new Vec3(0.5, 70, 0.5))
  const rodStairs = { id: 101, name: 'item', position: new Vec3(2.5, 69, 0.5), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) }
  const rodFarRest = { id: 102, name: 'item', position: new Vec3(4.0, 70, 0.5), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) }
  const restore = [
    stubModule('../src/perception/eyes', { knownEntities: () => [rodStairs, rodFarRest] }),
    stubModule('../src/drops', {
      restOf: (_b: any, e: any) => (e.id === 101 ? new Vec3(2.5, 66, 0.5) : new Vec3(6.0, 70, 0.5))
    })
  ]
  const fresh = reloadFresh('../src/blaze/targets')
  try {
    // rodStairs rests 4 blocks down (y=66 vs me.y=70) -> reachable within 5-block drop; rodFarRest rests at 6.0 > 4.5 -> excluded!
    assert.equal(fresh.mod.droppedRods(bot, 4.5, { reachable: true }), 1, 'must include 4-block stair drop and exclude rod whose restOf > radius')
    // Skipping id 101 must drop count to 0
    assert.equal(fresh.mod.droppedRods(bot, 4.5, { reachable: true, skipIds: new Set([101]) }), 0, 'skipIds must exclude failed rod id')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W26-2b (w25-l2-blaze s1/s3): collectRods enables sprint, notifies onFail for blocked rod, and moves on to pick second rod', async () => {
  const bot = makeBot(18, 20, new Vec3(0.5, 70, 0.5))
  const rodBlocked = { id: 201, name: 'item', position: new Vec3(6.0, 70, 0.5), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) }
  const rodGood = { id: 202, name: 'item', position: new Vec3(7.0, 70, 0.5), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) }
  bot.entities = { 201: rodBlocked, 202: rodGood }
  const seenSprint: boolean[] = []
  const failed: number[] = []
  let pickedGood = false

  const restore = [
    stubModule('../src/perception/eyes', { knownEntities: () => Object.values(bot.entities) }),
    stubModule('mineflayer-pathfinder', {
      Movements: class FakeMovements {
        canDig = false
        allow1by1towers = false
        allowParkour = false
        allowSprinting = false
        maxDropDown = 3
      }
    }),
    stubModule('../src/drops', {
      restOf: (_b: any, e: any) => e.position,
      pickOne: async (b: any, _c: any, item: any) => {
        seenSprint.push(!!b.pathfinder.movements.allowSprinting)
        if (item.id === 201) return 'пути нет'
        if (item.id === 202) {
          pickedGood = true
          delete b.entities[202]
          return 'picked'
        }
        return 'пути нет'
      }
    }),
    stubModule('../src/movement', { sleep: async () => {}, xyz: (p: any) => p, stuckGuard: () => ({}) })
  ]
  const fresh = reloadFresh('../src/blaze/approach')
  try {
    const ctl = { aborted: false, onAbort: [] }
    await fresh.mod.collectRods(bot, ctl, 12, 5000, { onFail: (id: number) => failed.push(id) })
    assert.ok(seenSprint.length >= 2 && seenSprint.every(Boolean), 'collectRods must enable allowSprinting during pickup')
    assert.equal(bot.pathfinder.movements.allowSprinting, false, 'collectRods must restore allowSprinting in finally')
    assert.deepEqual(failed, [201], 'collectRods must invoke onFail for genuinely unreachable rod 201')
    assert.equal(pickedGood, true, 'collectRods must continue and pick reachable rod 202 after rod 201 fails')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W26-2c (w25-l2-blaze s1/s3): meleeCamp cools down failed rod id for 12s via onFail so second rod is picked without looping', async () => {
  const bot = makeBot(18, 20, new Vec3(0.5, 70, 0.5))
  const ctl: any = { aborted: false, onAbort: [] }
  const seenSkipSizes: number[] = []
  let callNum = 0

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop: () => {}, stats: {} }),
      makeReflex: () => ({ active: () => false, dir: () => null, stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set(), allowSprinting: false, maxDropDown: 2 }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [],
      seesMe: () => false,
      reachTo: () => 99,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: (_b: any, _r: number, opts: any) => {
        if (opts?.skipIds?.has(301)) return 0
        return 1
      },
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async (_b: any, _c: any, _r: number, _ms: number, opts: any) => {
        callNum++
        seenSkipSizes.push(opts?.skipIds?.size ?? 0)
        opts?.onFail?.(301, 'пути нет')
        if (callNum >= 2) ctl.aborted = true
        return 1
      }
    }),
    stubModule('../src/blaze/wall', { placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 }) }),
    stubModule('../src/blaze/cover', { coverCell: () => null, exposure: () => ({ n: 0, w: 0 }) }),
    stubModule('../src/combat', { makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) }) }),
    stubModule('../src/pick', { canHit: () => false, aim: () => null, eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 625 }),
    stubModule('../src/movement', { sleep: async () => { if (callNum >= 1) ctl.aborted = true } })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 70, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(callNum, 1, 'after rod 301 fails via onFail, droppedRods receives skipIds containing 301 and does not re-loop on it')
    assert.deepEqual(seenSkipSizes, [0])
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

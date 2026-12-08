'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'

const data = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const mcBlock = (require('prismarine-block') as typeof import('prismarine-block'))('1.21.11')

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

function makeBot (hp = 20, food = 20, blockAt?: (p: any) => any) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false, effects: {} }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }, { name: 'cooked_mutton', count: 6 }] }
  bot.blockAt = blockAt || ((p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }))
  bot.pathfinder = { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.equip = async () => {}
  bot.attack = () => {}
  bot.digTime = (b: any) => (b && typeof b.digTime === 'function' ? b.digTime(null, false, false, false, [], {}) : 10000)
  return bot
}

test('W24-2a (w23-l2-blaze s1 53.4s / s3 11.9 dmg in «убираю заслон»): clearOwnWall refuses 10s bare-hand cobblestone dig when no pickaxe', async () => {
  const prevCover = process.env.ND_BLZ_COVER
  const prevWall = process.env.ND_BLZ2_WALL
  process.env.ND_BLZ_COVER = '1'
  process.env.ND_BLZ2_WALL = '1'

  let simNow = 10000
  let digCalls = 0
  const ctl: any = { aborted: false, onAbort: [] }
  const cobbleBlock = mcBlock.fromStateId(data.blocksByName.cobblestone.defaultState, 0)
  const ownWallPos = new Vec3(2, 65, 0)
  const bot = makeBot(20, 20, (p: any) => {
    if (p.y <= 63) return { name: 'nether_bricks', boundingBox: 'block' }
    if (p.x === 2 && p.y === 65 && p.z === 0) return cobbleBlock
    return { name: 'air', boundingBox: 'empty' }
  })
  bot._ndBlazeWalls = new Map([['2,65,0', ownWallPos]])
  const blaze = { id: 50, name: 'blaze', position: new Vec3(5.5, 64, 0.5), isValid: true }

  const restore = [
    stubModule('../src/game-clock', {
      now: () => simNow,
      setTimeout: (fn: any) => { fn(); return 0 }
    }),
    stubModule('../src/movement', {
      sleep: async (ms: number) => { simNow += Math.max(ms, 800); if (simNow > 15000) ctl.aborted = true }
    }),
    stubModule('../src/sealed', {
      digCell: async () => { digCalls++; return 'ok' }
    }),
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
      seesMe: () => false,
      reachTo: () => 5.0,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/radar', { floorBelow: () => true }),
    stubModule('../src/blaze/cover', { coverCell: () => null, exposure: () => ({ n: 0, w: 0 }) }),
    stubModule('../src/combat', {
      makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) })
    }),
    stubModule('../src/pick', { canHit: () => false, aim: () => null, eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 625 })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const out = await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: 50000, dead: new Set() })
    assert.equal(digCalls, 0, 'must NOT spend 10s bare-hand punching cobblestone wall without a pickaxe')
    assert.equal(out.wallsCleared || 0, 0)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevCover === undefined) delete process.env.ND_BLZ_COVER; else process.env.ND_BLZ_COVER = prevCover
    if (prevWall === undefined) delete process.env.ND_BLZ2_WALL; else process.env.ND_BLZ2_WALL = prevWall
  }
})

test('W24-2b (w23-l2-blaze s2 step 3: 17.9 dmg mob_attack in «на помост»): without FR, never enters climb while a blaze is within 3.8 blocks', async () => {
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(18, 20)
  // Stand 4 blocks below spawner so climbCell would normally want to climb
  bot.entity.position = new Vec3(0.5, 60, 0.5)
  const spawner = new Vec3(0, 64, 0)
  let climbSteered = false
  bot.pathfinder.setGoal = (g: any) => {
    if (g && g.y >= 63) climbSteered = true
    ctl.aborted = true
  }
  const closeBlaze = { id: 51, name: 'blaze', position: new Vec3(3.5, 60, 0.5), isValid: true } // feetDist = 3.0 < 3.8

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
      liveBlazes: () => [closeBlaze],
      seesMe: () => true,
      reachTo: () => 3.2,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => spawner,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/radar', { floorBelow: () => true }),
    stubModule('../src/blaze/cover', { coverCell: () => null, exposure: () => ({ n: 0, w: 0 }) }),
    stubModule('../src/combat', {
      makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) })
    }),
    stubModule('../src/pick', { canHit: () => false, aim: () => null, eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 625 }),
    stubModule('../src/movement', { sleep: async () => {} })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const out = await fresh.mod.meleeCamp({ bot }, ctl, { spawner, want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(climbSteered, false, 'must NOT turn back to close blaze (<3.8 bl.) to climb plinth without FR')
    assert.equal(out.climb, undefined, 'climb must stay inactive while blaze is within 3.8 blocks')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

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

function makeBot (hp = 20, food = 20, blockAt?: (p: any) => any) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }, { name: 'cooked_mutton', count: 6 }] }
  bot.blockAt = blockAt || ((p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }))
  bot.pathfinder = { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.equip = async () => {}
  bot.attack = () => {}
  return bot
}

test('W22-2a (s4 open:10/11): screenCells builds 3-block pillar from ground when blaze hovers +2.5 above eye level', () => {
  const W: typeof import('../src/blaze/wall') = require('../src/blaze/wall')
  // Flat fortress floor at y=63; bot feet at y=64 (eye=65.62); blaze eye hovering at (4.5, 68.2, 0.5)
  const blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
  const cells = W.screenCells(blockAt, new Vec3(0.5, 64, 0.5), new Vec3(4.5, 68.2, 0.5))
  assert.ok(cells.length >= 2 && cells.length <= 3, `must return supported pillar for elevated blaze, got ${cells.length} cells`)
  const bottom = cells[0]
  assert.equal(blockAt(bottom.offset(0, -1, 0)).boundingBox, 'block', 'bottom support cell must sit on solid floor')
})

test('W22-2b (s1 239s stuck behind own 20 cobble walls): meleeCamp clears obstructing own screen wall after 2.2s chase stall', async () => {
  const prevCover = process.env.ND_BLZ_COVER
  const prevWall = process.env.ND_BLZ2_WALL
  process.env.ND_BLZ_COVER = '1'
  process.env.ND_BLZ2_WALL = '1'

  let simNow = 10000
  let dugPos: any = null
  const ctl: any = { aborted: false, onAbort: [] }
  const ownWallPos = new Vec3(2, 65, 0)
  const bot = makeBot(20, 20, (p: any) => {
    if (p.y <= 63) return { name: 'nether_bricks', boundingBox: 'block' }
    if (p.x === 2 && p.y === 65 && p.z === 0 && !dugPos) return { name: 'cobblestone', boundingBox: 'block' }
    return { name: 'air', boundingBox: 'empty' }
  })
  // Simulate previously placed screen wall carried over from step 2
  bot._ndBlazeWalls = new Map([['2,65,0', ownWallPos]])
  const blaze = { id: 30, name: 'blaze', position: new Vec3(5.5, 64, 0.5), isValid: true }

  const restore = [
    stubModule('../src/game-clock', {
      now: () => simNow,
      setTimeout: (fn: any) => { fn(); return 0 }
    }),
    stubModule('../src/movement', {
      sleep: async (ms: number) => { simNow += Math.max(ms, 800); if (simNow > 16000) ctl.aborted = true }
    }),
    stubModule('../src/sealed', {
      digCell: async (_b: any, p: any) => { dugPos = p; ctl.aborted = true; return 'ok' }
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
      seesMe: () => false, // blocked by own cobble screen wall!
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
    assert.ok(dugPos && dugPos.x === 2 && dugPos.y === 65 && dugPos.z === 0, 'must dig own obstructing screen wall when chase stalls')
    assert.equal(out.wallsCleared, 1)
    assert.equal(bot._ndBlazeWalls.size, 0, 'cleared screen wall must be removed from _ndBlazeWalls')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevCover === undefined) delete process.env.ND_BLZ_COVER; else process.env.ND_BLZ_COVER = prevCover
    if (prevWall === undefined) delete process.env.ND_BLZ2_WALL; else process.env.ND_BLZ2_WALL = prevWall
  }
})

test('W22-2c (s2@37s & s4@22s): stuck reflex yields to wallOn screen placement instead of freezing under fireballs', async () => {
  const prevReflex = process.env.ND_BLZ_REFLEX
  const prevWall = process.env.ND_BLZ2_WALL
  process.env.ND_BLZ_REFLEX = '1'
  process.env.ND_BLZ2_WALL = '1'

  let wallPlaced = 0
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(18, 20)
  const blaze = { id: 31, name: 'blaze', position: new Vec3(6.5, 64, 0.5), isValid: true }
  let seen = true
  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({
        charged: () => true,
        quietFor: () => 400,
        incoming: () => [{ eta: 300, dir: new Vec3(-1, 0, 0) }], // fireball flying NOW!
        stop: () => {},
        stats: {}
      }),
      makeReflex: () => ({
        active: () => true,
        dir: () => null, // STUCK on narrow stair/ledge!
        reapply: () => {},
        stop: () => {},
        stats: {}
      }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [blaze],
      seesMe: () => seen,
      reachTo: () => 6.0,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/wall', {
      screenCells: () => [new Vec3(2, 65, 0)],
      placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 })
    }),
    stubModule('../src/build', {
      placeBlockAt: async () => { wallPlaced++; seen = false; ctl.aborted = true; return { ok: true } },
      towerUp: async () => ({ ok: false, placed: 0 })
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
    assert.ok(wallPlaced >= 1, 'stuck reflex with wallPending must yield tick to wallOn instead of standing frozen under fireballs')
    assert.ok(out.walls.placed >= 1)
    assert.ok(bot._ndBlazeWalls.has('2,65,0'), 'placed wall block must be tracked on bot._ndBlazeWalls')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevReflex === undefined) delete process.env.ND_BLZ_REFLEX; else process.env.ND_BLZ_REFLEX = prevReflex
    if (prevWall === undefined) delete process.env.ND_BLZ2_WALL; else process.env.ND_BLZ2_WALL = prevWall
  }
})

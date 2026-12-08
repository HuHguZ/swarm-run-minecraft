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

function makeBot (hp = 18, food = 20, invItems: any[] = [{ name: 'stone_sword', count: 1 }, { name: 'stone_axe', count: 1 }, { name: 'cobblestone', count: 32 }]) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = invItems[0]
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 }, lava: { id: 10 } }, effectsByName: {} }
  bot.inventory = { items: () => invItems }
  bot.blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', type: 112, boundingBox: 'block' } : { name: 'air', type: 0, boundingBox: 'empty' })
  bot.pathfinder = { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.equip = async (it: any) => { bot.heldItem = it }
  bot.attack = () => {}
  return bot
}

test('W27-2a (w26-l2-blaze slot-1: slain by Zombified Piglin): sweepRisk detects visible zombified_piglin within 2.1 bl. (no wall xray) and neutralBlockingHit detects ray blocker', () => {
  const bot = makeBot()
  const blaze = { id: 1, name: 'blaze', position: new Vec3(2.5, 64, 0.5), height: 1.8, isValid: true }
  const sidePiglin = { id: 2, name: 'zombified_piglin', position: new Vec3(4.3, 64, 0.5), height: 1.9, isValid: true }
  const blockingPiglin = { id: 3, name: 'zombified_piglin', position: new Vec3(1.5, 64, 0.5), height: 1.9, isValid: true }
  let visible = true

  const restore = [
    stubModule('../src/perception', { canSeePoint: () => visible, eyePos: (b: any) => b.entity.position.offset(0, 1.62, 0), raySees: () => visible })
  ]
  const fresh = reloadFresh('../src/blaze/targets')
  try {
    bot.entities = { 1: blaze, 2: sidePiglin }
    assert.equal(fresh.mod.sweepRisk(bot, blaze), true, 'sweepRisk must detect visible zombified_piglin 1.8 blocks from blaze (expanded 2.1 pad)')
    assert.equal(fresh.mod.neutralBlockingHit(bot, blaze), false, 'piglin behind blaze is not blocking the eye->blaze segment')

    visible = false
    assert.equal(fresh.mod.sweepRisk(bot, blaze), false, 'honest RSG: must NOT xray unseen piglin behind solid wall')

    visible = true
    bot.entities = { 1: blaze, 3: blockingPiglin }
    assert.equal(fresh.mod.neutralBlockingHit(bot, blaze), true, 'visible piglin directly between eye and blaze must trigger neutralBlockingHit')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W27-2b (w26-l2-blaze slot-1): under sweepRisk, meleeCamp switches to axe (no sweep) when available, and refuses sword swing when no axe', async () => {
  // Case 1: has stone_axe -> equips stone_axe and attacks safely without sweep
  const bot1 = makeBot(18, 20, [{ name: 'stone_sword', count: 1 }, { name: 'stone_axe', count: 1 }, { name: 'cobblestone', count: 32 }])
  const blaze = { id: 10, name: 'blaze', position: new Vec3(2.8, 64, 0.5), height: 1.8, isValid: true }
  const attackedWith: string[] = []
  const ctl1: any = { aborted: false, onAbort: [] }
  bot1.attack = () => { attackedWith.push(bot1.heldItem?.name); ctl1.aborted = true }

  const makeStubs = () => [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop: () => {}, stats: {} }),
      makeReflex: () => ({ active: () => false, dir: () => null, stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => true, // zombified_piglin right beside blaze!
      neutralBlockingHit: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [blaze],
      seesMe: () => true,
      reachTo: () => 2.3,
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/wall', { placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 }) }),
    stubModule('../src/blaze/cover', { coverCell: () => null, exposure: () => ({ n: 0, w: 0 }) }),
    stubModule('../src/combat', { makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) }) }),
    stubModule('../src/pick', { canHit: () => true, aim: () => ({ point: blaze.position.offset(0, 1, 0) }), eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 1 }),
    stubModule('../src/movement', { sleep: async () => {} })
  ]

  let restore = makeStubs()
  let fresh = reloadFresh('../src/blaze-melee')
  try {
    await fresh.mod.meleeCamp({ bot: bot1 }, ctl1, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.deepEqual(attackedWith, ['stone_axe'], 'must switch to stone_axe (zero sweep) when sweepRisk is true')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }

  // Case 2: NO axe in inventory (sword only) -> must NOT swing sword while sweepRisk is true!
  const bot2 = makeBot(18, 20, [{ name: 'stone_sword', count: 1 }, { name: 'cobblestone', count: 32 }])
  let swordSwings = 0
  let ticks = 0
  const ctl2: any = { aborted: false, onAbort: [] }
  bot2.attack = () => { swordSwings++ }
  restore = makeStubs()
  restore.push(stubModule('../src/movement', { sleep: async () => { if (++ticks >= 3) ctl2.aborted = true } }))
  fresh = reloadFresh('../src/blaze-melee')
  try {
    await fresh.mod.meleeCamp({ bot: bot2 }, ctl2, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(swordSwings, 0, 'must NEVER swing sword under sweepRisk when no axe is available')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W27-2c (w26-l2-blaze slot-4 step 3: 11.2 dmg in жду ифритов without food): at hp=11 without FR, backsteps from blaze within 3.5 blocks', async () => {
  const bot = makeBot(11, 14, [{ name: 'stone_sword', count: 1 }, { name: 'cobblestone', count: 32 }]) // 0 food!
  const blaze = { id: 11, name: 'blaze', position: new Vec3(3.6, 64, 0.5), height: 1.8, isValid: true } // feetDist = 3.1 < 3.5
  const controls: string[] = []
  const ctl: any = { aborted: false, onAbort: [] }
  bot.setControlState = (k: string, v: boolean) => { if (v) controls.push(k); if (k === 'back' && v) ctl.aborted = true }

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop: () => {}, stats: {} }),
      makeReflex: () => ({ active: () => false, dir: () => null, stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => false,
      neutralBlockingHit: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [blaze],
      seesMe: () => true,
      reachTo: () => 3.5, // outside REACH=2.95 so reaches branch 7
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/wall', { placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 }) }),
    stubModule('../src/blaze/cover', { coverCell: () => null, exposure: () => ({ n: 1, w: 1 }) }),
    stubModule('../src/combat', { makeShield: () => ({ stats: { worn: false }, wear: async () => {}, watch () {}, raise: async () => {}, report: () => ({}) }) }),
    stubModule('../src/pick', { canHit: () => false, aim: () => null, eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) }),
    stubModule('../src/pvp', { cooldownMs: () => 625 }),
    stubModule('../src/movement', { sleep: async () => {} })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.ok(controls.includes('back'), `at hp=11 without FR/food, must backstep from blaze at 3.1 blocks (<3.5) instead of idling (controls=${JSON.stringify(controls)})`)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

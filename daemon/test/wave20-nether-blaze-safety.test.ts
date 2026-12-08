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

function makeBot (hp = 10, food = 19) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }, { name: 'cooked_mutton', count: 4 }] }
  bot.blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
  bot.pathfinder = { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.equip = async () => {}
  bot.attack = () => {}
  return bot
}

test('W20-2a (s2@4s): rodsLocate breaks 4s startup sleep immediately when a visible blaze is within 12 blocks', async () => {
  let sleeps = 0
  const closeBlaze = { id: 1, name: 'blaze', position: new Vec3(3.5, 64, 0.5), isValid: true }
  const bot = makeBot(20, 20)
  const restore = [
    stubModule('../src/movement', { sleep: async () => { sleeps++ } }),
    stubModule('../src/blaze/targets', {
      SPAWNER_PLACE: 'спавнер блейзов',
      witherClose: () => null,
      visibleSpawner: () => null,
      nearestBlaze: () => closeBlaze,
      liveBlazes: () => [closeBlaze]
    }),
    stubModule('../src/blaze/radar', { seesMe: () => true })
  ]
  const fresh = reloadFresh('../src/blaze/farm-rods/stages')
  try {
    const fr: any = {
      bot, ctl: { aborted: false }, session: { journal: { state: { places: {} } } },
      mcData: {}, p: { tour: false }, here: 'the_nether', dead: new Set(), radius: 20, spawner: null
    }
    await fresh.mod.rodsLocate(fr)
    assert.equal(sleeps, 0, 'must NOT sleep 8x500ms while a visible blaze is already within 12 blocks')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W20-2b (s4@331s): meleeCamp refuses to dig open pit if charged blaze still has LOS after placeBlazeScreen and routes to coverCell', async () => {
  let digCalls = 0
  let coverSteered = false
  const bot = makeBot(10, 19)
  bot.pathfinder.setGoal = (g: any) => { if (g) { coverSteered = true; ctl.aborted = true } }
  const blaze = { id: 2, name: 'blaze', position: new Vec3(5.5, 64, 0.5), isValid: true }
  const ctl: any = { aborted: false, onAbort: [] }

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => true, quietFor: () => 500, incoming: () => [], stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [blaze],
      reachTo: () => 5.0,
      seesMe: () => true, // LOS STILL OPEN even after placeBlazeScreen!
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      droppedRods: () => 0,
      digInNear: async () => { digCalls++; return { ok: true, sealed: true, depth: 3 } }
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 1, placed: 0, shut: 0 })
    }),
    stubModule('../src/blaze/cover', {
      coverCell: () => ({ pos: new Vec3(-3, 64, 0) }),
      exposure: () => ({ n: 1, w: 1 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ wear: async () => {}, raise: async () => {}, watch: () => {}, stats: { worn: false }, report: () => ({}) })
    })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const res = await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 5000, dead: new Set() })
    assert.equal(digCalls, 0, 'must NOT start 4s pit dig while charged blaze still has open LOS')
    assert.equal(coverSteered, true, 'must retreat to coverCell instead of digging exposed pit')
    assert.equal(res.pitSkippedExposed >= 1, true)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W20-2c (s1@161s): cover timeout does NOT evict low-HP (<14) bot from cover while blazes are within 10 blocks', async () => {
  let simNow = 100000
  let ticks = 0
  const bot = makeBot(11, 19)
  bot.entity.position = new Vec3(5.5, 64, 0.5)
  const nearBlaze = { id: 3, name: 'blaze', position: new Vec3(10.5, 64, 0.5), isValid: true } // dist 5 < 10
  const ctl: any = { aborted: false, onAbort: [] }

  const restore = [
    stubModule('../src/game-clock', {
      now: () => simNow,
      setTimeout: (fn: any) => { fn(); return 1 },
      clearTimeout: () => {}
    }),
    stubModule('../src/movement', {
      sleep: async () => {
        simNow += 5000 // jump 5s per tick -> passes 15s threshold quickly
        if (++ticks >= 5) ctl.aborted = true
      }
    }),
    stubModule('../src/actions', { eat: async () => ({}) }),
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 5000, incoming: () => [], stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [nearBlaze],
      reachTo: () => 5.0,
      seesMe: () => false,
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      droppedRods: () => 0,
      digInNear: async () => ({ ok: false, why: 'лава/пусто у ямы' })
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 0, placed: 0, shut: 0 })
    }),
    stubModule('../src/blaze/cover', {
      coverCell: () => ({ pos: new Vec3(5, 64, 0) }),
      exposure: () => ({ n: 0, w: 0 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ wear: async () => {}, raise: async () => {}, watch: () => {}, stats: { worn: false }, report: () => ({}) })
    })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const res = await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: simNow + 60000, dead: new Set() })
    assert.equal(res.coverBreaks || 0, 0, 'must NOT evict hp=11 bot from healing cover when blaze is 5 blocks away')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

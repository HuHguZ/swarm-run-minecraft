'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { placeBlazeScreen } from '../src/blaze/wall'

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

function makeFlatWorld () {
  const placed = new Set<string>()
  const key = (p: any) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  return {
    placed,
    blockAt (p: any) {
      const k = key(p)
      if (p.y <= 63 || placed.has(k)) return { name: 'nether_bricks', boundingBox: 'block', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) }
      return { name: 'air', boundingBox: 'empty', position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) }
    }
  }
}

test('W18-4: placeBlazeScreen places 1-2 honest screen blocks toward visible charged blaze and cuts LOS', async () => {
  const w = makeFlatWorld()
  const bot: any = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    inventory: { items: () => [{ name: 'cobblestone', count: 16 }] },
    blockAt: (p: any) => w.blockAt(p)
  }
  const blaze = { id: 1, name: 'blaze', position: new Vec3(6.5, 64, 0.5), isValid: true }
  const seenAfter = () => !w.placed.has('1,65,0')
  const r = await placeBlazeScreen(bot, { aborted: false }, [blaze], {
    seesMe: () => seenAfter(),
    blazeEye: (e: any) => e.position.offset(0, 1.53, 0),
    charged: () => true,
    placeBlockAt: async (_b: any, c: any) => {
      w.placed.add(`${c.x},${c.y},${c.z}`)
      return { ok: true, already: false }
    }
  })
  assert.equal(r.tries, 1)
  assert.equal(r.placed >= 1 && r.placed <= 2, true, `expected 1-2 blocks placed, got ${r.placed}`)
  assert.equal(r.shut, 1, 'LOS to charging blaze must be shut')
})

test('W18-4 (s3): meleeCamp places a LOS screen wall BEFORE calling digInNear at hp < 12 without FR', async () => {
  const order: string[] = []
  const bot: any = new EventEmitter()
  bot.health = 10
  bot.food = 18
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

  const blaze = { id: 11, name: 'blaze', position: new Vec3(7.5, 64, 0.5), isValid: true }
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
      reachTo: () => 7.0,
      seesMe: () => true,
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      droppedRods: () => 0,
      digInNear: async () => {
        order.push('digInNear')
        bot.health = 18
        ctl.aborted = true
        return { ok: true, sealed: true, depth: 3 }
      }
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => {
        order.push('placeBlazeScreen')
        return { tries: 1, placed: 2, shut: 1 }
      }
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ wear: async () => {}, raise: async () => {}, watch: () => {}, stats: { worn: false }, report: () => ({}) })
    }),
    stubModule('../src/build', {
      towerUp: async () => ({ ok: true, placed: 3 })
    })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const { meleeCamp } = fresh.mod
    const res = await meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 5000, dead: new Set() })
    assert.deepEqual(order.slice(0, 2), ['placeBlazeScreen', 'digInNear'], 'screen wall must be placed BEFORE digging pit')
    assert.equal(res.pitScreens, 2)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W18-4 (s4): thin bridge pit failure ("лава/пусто у ямы") triggers screen wall + coverCell(minSpawner=0)', async () => {
  let coverMinSpawner: number | null = null
  let screenPlaced = 0
  let steerGoal: any = null
  const bot: any = new EventEmitter()
  bot.health = 9
  bot.food = 18
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }, { name: 'cooked_mutton', count: 4 }] }
  bot.blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
  bot.pathfinder = {
    movements: { scafoldingBlocks: [], blocksCantBreak: new Set() },
    setMovements () {},
    setGoal (g: any) { if (g) { steerGoal = g; ctl.aborted = true } },
    isMoving: () => false
  }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.equip = async () => {}
  bot.attack = () => {}

  const blaze = { id: 12, name: 'blaze', position: new Vec3(6.5, 64, 0.5), isValid: true }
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
      reachTo: () => 6.0,
      seesMe: () => true,
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      droppedRods: () => 0,
      digInNear: async () => ({ ok: false, why: 'лава/пусто у ямы' })
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => { screenPlaced += 1; return { tries: 1, placed: 1, shut: 1 } }
    }),
    stubModule('../src/blaze/cover', {
      coverCell: (_b: any, _all: any, opts: any) => {
        coverMinSpawner = opts.minSpawner
        return { pos: new Vec3(-2, 64, 0) }
      },
      exposure: () => ({ n: 0, w: 0 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ wear: async () => {}, raise: async () => {}, watch: () => {}, stats: { worn: false }, report: () => ({}) })
    })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const { meleeCamp } = fresh.mod
    const res = await meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 5000, dead: new Set() })
    assert.equal(screenPlaced >= 1, true, 'must place screen wall on thin bridge pit failure')
    assert.equal(coverMinSpawner, 0, 'low-HP coverCell search must use minSpawner=0')
    assert.ok(steerGoal, 'must steer immediately to coverCell after pit failure')
    assert.equal(res.pitFailScreens >= 1, true)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W18-4 (s2): meleeCamp disengages from melee reach at hp < 11 without FR instead of trading down to hp=1', async () => {
  let attacked = 0
  let backPressed = 0
  const bot: any = new EventEmitter()
  bot.health = 10
  bot.food = 19
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 16 }, { name: 'cooked_mutton', count: 4 }] }
  bot.blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
  bot.pathfinder = { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false }
  bot.setControlState = (k: string, v: boolean) => {
    if (k === 'back' && v) {
      backPressed++
      bot.entity.position.x -= 0.3
      ctl.aborted = true
    }
  }
  bot.lookAt = async () => {}
  bot.equip = async () => {}
  bot.attack = () => { attacked++ }

  const closeBlaze = { id: 13, name: 'blaze', position: new Vec3(2.5, 64, 0.5), isValid: true }
  const ctl: any = { aborted: false, onAbort: [] }

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 5000, incoming: () => [], stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [closeBlaze],
      reachTo: () => 2.0,
      seesMe: () => true,
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      droppedRods: () => 0
    }),
    stubModule('../src/pick', {
      canHit: () => true,
      aim: () => ({ point: closeBlaze.position.offset(0, 1, 0) }),
      eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0)
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 1, placed: 1, shut: 1 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ wear: async () => {}, raise: async () => {}, watch: () => {}, stats: { worn: false }, report: () => ({}) })
    })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const { meleeCamp } = fresh.mod
    const res = await meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 5000, dead: new Set() })
    assert.equal(backPressed >= 1, true, 'must backstep away from melee blaze at hp=10 without FR')
    assert.equal(attacked, 0, 'must NOT trade melee blows at hp=10 without FR')
    assert.equal(res.disengages >= 1, true)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('one roaming blaze cannot trigger the trip home before the total requested for the portal', async t => {
  const prev = process.env.ND_BLZ_RETRACE
  process.env.ND_BLZ_RETRACE = '1'
  t.after(() => { if (prev === undefined) delete process.env.ND_BLZ_RETRACE; else process.env.ND_BLZ_RETRACE = prev })
  let count = 1, returns = 0
  const bot = { health: 20, inventory: { items: () => [{ name: 'blaze_rod', count }] } }
  const restore = [
    stubModule('../src/blaze/potions', { hasEffect: () => true }),
    stubModule('../src/blaze/targets', { liveBlazes: () => [], watchers: () => 0, droppedRods: () => 0 }),
    stubModule('../src/combat-safety', { safeGround: () => true }),
    stubModule('../src/fortress/legs', { retraceHome: async () => { returns++; return { ok: true } } })
  ]
  const fresh = reloadFresh('../src/blaze/farm-rods/stages')
  try {
    const fr: any = { bot, ctl: { aborted: false }, session: {}, here: 'the_nether', dead: new Set(), want: 1, p: { homeRods: 6 }, bail: true }
    await fresh.mod.rodsLeave(fr)
    assert.equal(returns, 0)
    count = 6
    await fresh.mod.rodsLeave(fr)
    assert.equal(returns, 1)
  } finally { fresh.restore(); for (const fn of restore) fn() }
})

test('W18-4 (s1): rodsLeave disengages + places screen wall BEFORE digInNear in "под землю от трона"', async () => {
  const order: string[] = []
  const prevUnder = process.env.ND_BLZ_EXIT_UNDER
  process.env.ND_BLZ_EXIT_UNDER = '1'
  const bot: any = {
    health: 8,
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true },
    entities: {},
    inventory: { items: () => [{ name: 'blaze_rod', count: 6 }, { name: 'cobblestone', count: 16 }] },
    registry: { effectsByName: {} }
  }
  const closeBlaze = { id: 14, name: 'blaze', position: new Vec3(2.2, 64, 0.5), isValid: true }
  const restore = [
    stubModule('../src/blaze/potions', { hasEffect: () => false }),
    stubModule('../src/blaze/targets', { liveBlazes: () => [closeBlaze], watchers: () => 1, droppedRods: () => 0 }),
    stubModule('../src/blaze/radar', { seesMe: () => true }),
    stubModule('../src/combat-safety', {
      safeGround: () => true,
      disengage: async () => { order.push('disengage') }
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => { order.push('placeBlazeScreen'); return { tries: 1, placed: 1, shut: 1 } }
    }),
    stubModule('../src/blaze/post', {
      digInNear: async () => { order.push('digInNear'); return { ok: false, why: 'лава/пусто у ямы' } }
    }),
    stubModule('../src/flee', {
      smartFlee: async () => { order.push('smartFlee'); return { ran: true } }
    })
  ]
  const fresh = reloadFresh('../src/blaze/farm-rods/stages')
  try {
    const { rodsLeave } = fresh.mod
    const fr: any = {
      bot, ctl: { aborted: false }, session: { journal: { state: { places: {} } } },
      here: 'the_nether', dead: new Set(), want: 7, bail: false, dugIn: null, phase: ''
    }
    await rodsLeave(fr)
    assert.deepEqual(order.slice(0, 3), ['disengage', 'placeBlazeScreen', 'digInNear'], 'must disengage and screen before digging underground exit')
    assert.equal(fr.bail, true, 'must set fr.bail=true when digInNear fails under visible blazes')
    assert.equal(order.includes('smartFlee'), true, 'must flee when digInNear fails instead of standing on throne')
  } finally {
    fresh.restore()
    if (prevUnder === undefined) delete process.env.ND_BLZ_EXIT_UNDER
    else process.env.ND_BLZ_EXIT_UNDER = prevUnder
    for (const fn of restore) fn()
  }
})

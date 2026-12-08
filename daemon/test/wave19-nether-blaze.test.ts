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

function makeBaseBot (pos = new Vec3(0.5, 64, 0.5), hp = 10, food = 14) {
  const bot: any = new EventEmitter()
  bot.health = hp
  bot.food = food
  bot.heldItem = { name: 'iron_sword' }
  bot.entity = { position: pos, onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false }
  bot.entities = {}
  bot.registry = { blocksByName: { spawner: { id: 52 } }, effectsByName: {} }
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }] }
  bot.blockAt = (p: any) => (p.y <= 63 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
  bot.pathfinder = { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false }
  bot.setControlState = () => {}
  bot.lookAt = async () => {}
  bot.equip = async () => {}
  bot.attack = () => {}
  return bot
}

test('W19-2a (s1): meleeCamp does NOT freeze in "в укрытии" at hp < 12 with 0 food when no blaze sees us (exposure.w === 0)', async () => {
  const bot = makeBaseBot(new Vec3(5.5, 64, 0.5), 10, 14) // 0 food, hp=10, >=3.5 from spawner
  const hiddenBlaze = { id: 1, name: 'blaze', position: new Vec3(12.5, 64, 0.5), isValid: true }
  const phases: string[] = []
  const ctl: any = { aborted: false, onAbort: [] }

  const restore = [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 5000, incoming: () => [], stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [hiddenBlaze],
      reachTo: () => 7.0,
      seesMe: () => false, // behind wall -> exposure.w === 0
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      droppedRods: () => 0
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
    const { meleeCamp } = fresh.mod
    await meleeCamp({ bot }, ctl, {
      spawner: new Vec3(0, 64, 0),
      want: 7,
      deadline: Date.now() + 2000,
      dead: new Set(),
      setPhase: (s: string) => {
        phases.push(s)
        if (phases.length >= 2) ctl.aborted = true
      }
    })
    assert.equal(phases.includes('в укрытии'), false, `must NOT freeze in "в укрытии" with 0 food and 0 visible blazes; got phases: ${phases.join(', ')}`)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W19-2b (s3): meleeCamp climb locks target with hysteresis and digs overhead roof before towering up Δy=10', async () => {
  let roofDug = 0
  let towerCalls = 0
  let simNow = 100000
  const bot = makeBaseBot(new Vec3(1.5, 67, 0.5), 18, 20)
  // Solid floor at y<=66 AND overhang roof block at y=69 (meF.y+2)
  bot.blockAt = (p: any) => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
    if (y <= 66) return { name: 'nether_bricks', boundingBox: 'block' }
    if (y === 76 && Math.abs(x) <= 2 && Math.abs(z) <= 2) return { name: 'nether_bricks', boundingBox: 'block' }
    if (x === 1 && y === 69 && z === 0 && roofDug === 0) return { name: 'nether_bricks', boundingBox: 'block' }
    return { name: 'air', boundingBox: 'empty' }
  }
  const ctl: any = { aborted: false, onAbort: [] }

  const restore = [
    stubModule('../src/game-clock', {
      now: () => simNow,
      setTimeout: (fn: any, ms: number) => global.setTimeout(fn, Math.min(ms, 5)),
      clearTimeout: (id: any) => global.clearTimeout(id)
    }),
    stubModule('../src/movement', {
      sleep: async (ms: number) => { simNow += Math.max(ms, 2200) },
      xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
    }),
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 5000, incoming: () => [], stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: () => [],
      reachTo: () => 99,
      seesMe: () => false,
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      droppedRods: () => 0
    }),
    stubModule('../src/sealed', {
      digCell: async () => { roofDug++; return 'ok' }
    }),
    stubModule('../src/build', {
      towerUp: async () => {
        towerCalls++
        bot.entity.position = new Vec3(1.5, 73, 0.5)
        ctl.aborted = true
        return { ok: true, placed: 6 }
      }
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ wear: async () => {}, raise: async () => {}, watch: () => {}, stats: { worn: false }, report: () => ({}) })
    })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const { meleeCamp } = fresh.mod
    const res = await meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 77, 0), want: 7, deadline: simNow + 60000, dead: new Set() })
    assert.equal(roofDug >= 1, true, 'must dig overhang ceiling block before towering up under throne')
    assert.equal(towerCalls >= 1, true, 'must call towerUp to climb Δy=10 back to plinth')
    assert.equal((res.climb?.tries || 0) <= 2, true, `hysteresis must keep climb tries <= 2 (no 1271 flips), got ${res.climb?.tries}`)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W19-2c (s2): preemptive reflex (0 flying fireballs) yields to urgent healing pit at hp < 12 without FR', async () => {
  const prevReflex = process.env.ND_BLZ_REFLEX
  process.env.ND_BLZ_REFLEX = '1'
  let pitDug = 0
  const bot = makeBaseBot(new Vec3(0.5, 64, 0.5), 10, 19)
  bot.inventory = { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }, { name: 'cooked_mutton', count: 4 }] }
  const blaze = { id: 2, name: 'blaze', position: new Vec3(6.5, 64, 0.5), isValid: true }
  const ctl: any = { aborted: false, onAbort: [] }

  const restore = [
    stubModule('../src/blaze/dodge', {
      attachReflex: () => ({ active: () => true, reapply: () => {}, dir: () => [1, 0], stop: () => {}, stats: {} })
    }),
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => true, quietFor: () => 400, incoming: () => [], stop: () => {}, stats: {} }),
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
      digInNear: async () => { pitDug++; bot.health = 18; ctl.aborted = true; return { ok: true, sealed: true, depth: 3 } }
    }),
    stubModule('../src/blaze/wall', {
      placeBlazeScreen: async () => ({ tries: 1, placed: 1, shut: 1 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({ wear: async () => {}, raise: async () => {}, watch: () => {}, stats: { worn: false }, report: () => ({}) })
    }),
    stubModule('../src/build', { towerUp: async () => ({ ok: true, placed: 3 }) })
  ]
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const { meleeCamp } = fresh.mod
    await meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 5000, dead: new Set() })
    assert.equal(pitDug, 1, 'preemptive reflex with 0 flying fireballs must yield to urgent healing pit at hp=10')
  } finally {
    fresh.restore()
    if (prevReflex === undefined) delete process.env.ND_BLZ_REFLEX
    else process.env.ND_BLZ_REFLEX = prevReflex
    for (const fn of restore) fn()
  }
})

test('W19-2d (s4): digInNear shrinks neighbor walk to r<=2 at low HP without FR (no 3x4s exposed bridge wandering)', async () => {
  let walks = 0
  const bot: any = {
    health: 10,
    entity: { position: new Vec3(0.5, 71, 0.5), onGround: true },
    entities: {},
    blockAt: (p: any) => {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
      // Thin 1-block bridge at y=70 around (0,71,0); solid 3-deep pillar only at x=4 (outside r=2!)
      if (x >= 3 && x <= 5 && z >= -1 && z <= 1 && y <= 70 && y >= 65) return { name: 'nether_bricks', boundingBox: 'block' }
      if (y === 70 && Math.abs(x) <= 5 && Math.abs(z) <= 1) return { name: 'nether_bricks', boundingBox: 'block' }
      return { name: 'air', boundingBox: 'empty' }
    }
  }
  const restore = [
    stubModule('../src/blaze/potions', { hasEffect: () => false }),
    stubModule('../src/blaze/approach', {
      walkNear: async () => { walks++; return { ok: false } }
    })
  ]
  const fresh = reloadFresh('../src/blaze/post')
  try {
    const res = await fresh.mod.digInNear(bot, { aborted: false }, 4, { skipScreen: true })
    assert.equal(res.ok, false)
    assert.equal(walks, 0, 'low-HP no-FR digInNear must NOT walk 4 blocks exposed across a thin bridge')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

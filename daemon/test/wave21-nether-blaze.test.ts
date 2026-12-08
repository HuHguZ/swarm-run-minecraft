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

function baseBlazeStubs (opts: {
  blazes?: any[]
  others?: any[]
  shieldWorn?: boolean
  placeBlockAt?: any
  pitFrom?: any
  onGoal?: (g: any) => void
  onWalk?: (ctl: any) => void
} = {}) {
  const blazes = opts.blazes || []
  const others = opts.others || []
  return [
    stubModule('../src/blaze', {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop: () => {}, stats: {} }),
      makeReflex: () => ({ active: () => false, stop: () => {}, stats: {} }),
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      frCount: () => 0,
      sweepRisk: () => false,
      drinkable: () => false,
      frSpendOk: () => false,
      liveBlazes: (_b: any, _d: any, r?: number) => blazes.filter(e => !r || e.position.distanceTo(new Vec3(0.5, 64, 0.5)) <= r),
      seesMe: () => true,
      reachTo: (b: any, e: any) => b.entity.position.distanceTo(e.position),
      blazeEye: (e: any) => e.position.offset(0, 1.3, 0),
      droppedRods: () => 0,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => null,
      digInNear: async () => ({ ok: false, why: 'skip' }),
      boxRest: async () => ({ rested: false, why: 'skip' }),
      collectRods: async () => {}
    }),
    stubModule('../src/blaze/radar', { floorBelow: () => true }),
    stubModule('../src/blaze/cover', {
      coverCell: () => null,
      exposure: () => ({ n: 0, w: 0 })
    }),
    stubModule('../src/blaze/post', {
      pitFrom: opts.pitFrom || (async () => false)
    }),
    stubModule('../src/build', {
      placeBlockAt: opts.placeBlockAt || (async () => ({ ok: false })),
      towerUp: async () => ({ ok: false, placed: 0 })
    }),
    stubModule('../src/combat', {
      makeShield: () => ({
        stats: { worn: !!opts.shieldWorn },
        wear: async () => {},
        watch () {},
        raise: async () => {},
        report: () => ({})
      })
    }),
    stubModule('../src/pick', {
      canHit: () => false,
      aim: () => null
    }),
    stubModule('../src/pvp', { cooldownMs: () => 625 }),
    stubModule('../src/movement', { sleep: async () => {} })
  ]
}

test('W21-2a (s1 447s «к ифриту» fix): with ND_BLZ_REFLEX=1, approach steers into sword reach <= 2.95 instead of stopping at 3.8 blocks', async () => {
  const prevReflex = process.env.ND_BLZ_REFLEX
  const prevCover = process.env.ND_BLZ_COVER
  process.env.ND_BLZ_REFLEX = '1'
  process.env.ND_BLZ_COVER = '1'

  const goalsSet: any[] = []
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(18, 20)
  bot.pathfinder.setGoal = (g: any) => {
    if (g) {
      goalsSet.push(g)
      ctl.aborted = true
    }
  }
  // Blaze at 3.4 blocks away (reachTo = 3.4 > REACH 2.95): previously R=2.8 + range=1 stopped at 3.8 blocks!
  const blaze = { id: 10, name: 'blaze', position: new Vec3(3.9, 64, 0.5), isValid: true }
  const restore = baseBlazeStubs({ blazes: [blaze] })
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const out = await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(4, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.ok(goalsSet.length >= 1, 'must steer toward blaze')
    const g = goalsSet[0]
    // Effective stop distance from blaze (x=3.9): |g.x - 3.9| + g.range must be <= 2.95!
    const stopFromBlaze = Math.hypot(g.x + 0.5 - blaze.position.x, g.z + 0.5 - blaze.position.z) + (g.range || 0)
    assert.ok(stopFromBlaze <= 2.95, `approach must stop within sword REACH <= 2.95 (got ${stopFromBlaze.toFixed(2)}, goal=${JSON.stringify({ x: g.x, z: g.z, range: g.range })})`)
    assert.equal(out.approaches, 1)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevReflex === undefined) delete process.env.ND_BLZ_REFLEX; else process.env.ND_BLZ_REFLEX = prevReflex
    if (prevCover === undefined) delete process.env.ND_BLZ_COVER; else process.env.ND_BLZ_COVER = prevCover
  }
})

test('W21-2b (s1 388s «жду ифритов» fix): sortie engages hovering blaze at 14.5 blocks and eyeDy=+3.5 instead of waiting idle', async () => {
  const prevCover = process.env.ND_BLZ_COVER
  process.env.ND_BLZ_COVER = '1'

  const goalsSet: any[] = []
  const ctl: any = { aborted: false, onAbort: [] }
  const bot = makeBot(18, 20)
  bot.pathfinder.setGoal = (g: any) => {
    if (g) {
      goalsSet.push(g)
      ctl.aborted = true
    }
  }
  // Hovering blaze 14.5 blocks away and +3.5 higher (previously cut off by <= 12 and eyeDy <= 2!)
  const blaze = { id: 11, name: 'blaze', position: new Vec3(14.5, 67.5, 0.5), isValid: true }
  const restore = baseBlazeStubs({ blazes: [blaze] })
  const fresh = reloadFresh('../src/blaze-melee')
  try {
    const out = await fresh.mod.meleeCamp({ bot }, ctl, { spawner: new Vec3(0, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.ok(out.approaches >= 1, `sortie must engage blaze at 14.5 bl. / eyeDy=+3.5 (approaches=${out.approaches}, phases=${JSON.stringify(out.phaseS)})`)
    assert.ok(goalsSet.length >= 1)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevCover === undefined) delete process.env.ND_BLZ_COVER; else process.env.ND_BLZ_COVER = prevCover
  }
})

test('W21-2c (s3 Wither Skeleton@151s fix): without shield at hp=20, places 2-high lintel in corridor and falls back to pitFrom on open bridge', async () => {
  // Case 1: Fortress corridor (walls at z=-1 and z=1 at y=66 give side support for witherLintelCells)
  let lintelPlaces = 0
  const ctl1: any = { aborted: false, onAbort: [] }
  const corridorBlockAt = (p: any) => {
    if (p.y <= 63) return { name: 'nether_bricks', boundingBox: 'block' }
    if ((p.z === -1 || p.z === 1) && p.y <= 67) return { name: 'nether_bricks', boundingBox: 'block' }
    return { name: 'air', boundingBox: 'empty' }
  }
  const bot1 = makeBot(20, 20, corridorBlockAt)
  const wither = { id: 20, name: 'wither_skeleton', position: new Vec3(4.5, 64, 0.5), height: 2.4, isValid: true }
  bot1.entities = { 20: wither }
  const restore1 = baseBlazeStubs({
    others: [wither],
    shieldWorn: false,
    placeBlockAt: async () => { lintelPlaces++; ctl1.aborted = true; return { ok: true } }
  })
  const fresh1 = reloadFresh('../src/blaze-melee')
  try {
    const out1 = await fresh1.mod.meleeCamp({ bot: bot1 }, ctl1, { spawner: new Vec3(8, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.ok(lintelPlaces >= 1 && (out1.witherLintels || 0) >= 1, `must place 2-high lintel against Wither Skeleton at hp=20 without shield (placed=${lintelPlaces})`)
    assert.equal(out1.groundEngages || 0, 0, 'must not blindly charge Wither Skeleton in corridor before placing lintel')
  } finally {
    fresh1.restore()
    for (const fn of restore1) fn()
  }

  // Case 2: Open bridge (no side walls for lintel) -> calls pitFrom even at hp=20 without shield!
  let pitCalls = 0
  const ctl2: any = { aborted: false, onAbort: [] }
  const bot2 = makeBot(20, 20)
  const wither2 = { id: 21, name: 'wither_skeleton', position: new Vec3(5.0, 64, 0.5), height: 2.4, isValid: true }
  bot2.entities = { 21: wither2 }
  const restore2 = baseBlazeStubs({
    others: [wither2],
    shieldWorn: false,
    pitFrom: async () => { pitCalls++; ctl2.aborted = true; return true }
  })
  const fresh2 = reloadFresh('../src/blaze-melee')
  try {
    const out2 = await fresh2.mod.meleeCamp({ bot: bot2 }, ctl2, { spawner: new Vec3(8, 64, 0), want: 7, deadline: Date.now() + 20000, dead: new Set() })
    assert.equal(pitCalls, 1, 'must call pitFrom (pillar/pit) against Wither Skeleton on open bridge at hp=20 without shield')
    assert.equal(out2.groundEngages || 0, 0, 'must not face-tank Wither Skeleton without shield')
  } finally {
    fresh2.restore()
    for (const fn of restore2) fn()
  }
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeBlazeHarness } from './blaze-melee-fixture'
const Vec3: typeof import('vec3').Vec3 = require('vec3')

test('a visible blaze outside sword reach is shot after an unsuccessful physical approach', async () => {
  const prev = process.env.ND_BLZ_CHASE_CAP
  process.env.ND_BLZ_CHASE_CAP = '1'
  try {
    const blaze = { id: 21, name: 'blaze', position: new Vec3(124.5, 62, 150.5) }
    for (const allowRanged of [true, false]) {
      const shots: number[] = []
      const h = makeBlazeHarness({ blazes: [blaze], allowRanged, fireproof: true, seesMe: true,
        maxTicks: 24, onRanged: e => shots.push(e.id) })
      const outcome = await h.run()
      assert.ok(outcome.approaches > 0)
      assert.equal(shots.length > 0, allowRanged)
      assert.ok(shots.every(id => id === blaze.id))
      assert.equal(outcome.arrows, shots.length)
    }
  } finally {
    if (prev === undefined) delete process.env.ND_BLZ_CHASE_CAP
    else process.env.ND_BLZ_CHASE_CAP = prev
  }
})

// ---------------------------------------------------------------------------
// 1. W17B-3a: Anti-freeze in "в укрытии" at full HP with 0 visible blazes
// ---------------------------------------------------------------------------
test('W17B-3a: meleeCamp does NOT freeze in "в укрытии" at 18 HP with 0 visible blazes, and seeks heard blazes by default', async () => {
  const prevHeard = process.env.ND_BLAZE_SEEK_HEARD
  delete process.env.ND_BLAZE_SEEK_HEARD
  try {
    const h = makeBlazeHarness({
      blazes: [],
      hp: 18,
      pos: new Vec3(117.5, 62, 150.5), // 4.1 bl. from spawner (farSp=true) — exact slot-1 step 3 coords!
      spawner: new Vec3(121, 63, 151),
      heardBlaze: { x: 124, y: 63, z: 151 }
    })
    const res = await h.run()
    assert.equal(h.phases.includes('в укрытии'), false, 'must NOT freeze in "в укрытии" at 18 HP with 0 threats')
    assert.equal(h.phases.includes('на звук ифрита'), true, 'must seek heard blazes by default after 5s without sight')
    assert.ok(res.seeks >= 1)
  } finally {
    if (prevHeard === undefined) delete process.env.ND_BLAZE_SEEK_HEARD
    else process.env.ND_BLAZE_SEEK_HEARD = prevHeard
  }
})

// ---------------------------------------------------------------------------
// 2. W17B-3b: Climb safety under charged blaze volley + 2-block towerUp
// ---------------------------------------------------------------------------
test('W17B-3b: meleeCamp defers climb when pinned by charged blazes without FR/shield, and towers up on 2-block ledge when safe', async () => {
  const prevTower = process.env.ND_BLZ_CLIMB_TOWER
  delete process.env.ND_BLZ_CLIMB_TOWER
  try {
    // Case A: unshielded no-FR under 2 charged blazes -> must NOT climb openly into fireballs!
    const hPinned = makeBlazeHarness({
      blazes: [
        { id: 1, name: 'blaze', position: new Vec3(121, 63, 151) },
        { id: 2, name: 'blaze', position: new Vec3(122, 63, 153) }
      ],
      charged: true,
      seesMe: true,
      hp: 18,
      pos: new Vec3(117.5, 61, 150.5), // 2 bl. below spawner y=63
      spawner: new Vec3(121, 63, 151)
    })
    await hPinned.run()
    assert.equal(hPinned.phases.includes('на помост'), false, 'must NOT climb openly while pinned by 2 charged blazes without FR/shield')

    // Case B: safe 2-block ledge (y=61 -> spawner y=63) -> triggers towerUp after 4s of no climb progress!
    let towered = 0
    const hSafe = makeBlazeHarness({
      blazes: [],
      charged: false,
      seesMe: false,
      hp: 18,
      pos: new Vec3(117.5, 61, 150.5), // Δy = 2.0 >= 1.8
      spawner: new Vec3(121, 63, 151),
      onTower: () => { towered++ }
    })
    await hSafe.run()
    assert.equal(towered >= 1, true, 'must trigger towerUp on 2-block ledge after 4s instead of failing climb 6-17 times')
  } finally {
    if (prevTower === undefined) delete process.env.ND_BLZ_CLIMB_TOWER
    else process.env.ND_BLZ_CLIMB_TOWER = prevTower
  }
})

// ---------------------------------------------------------------------------
// 3. W17B-3c: No-FR melee spacing backsteps from blaze at <2.4 bl. during cooldown
// ---------------------------------------------------------------------------
test('W17B-3c: meleeCamp without FR backsteps from blaze at 2.2 bl. during sword cooldown to avoid 6-dmg mob_attack', async () => {
  const h = makeBlazeHarness({
    blazes: [{ id: 5, name: 'blaze', position: new Vec3(119.7, 62, 150.5) }], // dist = 2.2 bl.
    charged: false,
    seesMe: true,
    hp: 14,
    stepMs: 100,
    maxTicks: 16,
    pos: new Vec3(117.5, 62, 150.5),
    spawner: new Vec3(121, 63, 151)
  })
  const res = await h.run()
  assert.equal(h.getBacksteps() >= 1 || (res.backsteps || 0) >= 1, true, 'must backstep from blaze within 2.4 bl. without FR during cooldown')
})

test('a pinned melee fighter keeps fighting the exposed blaze when another is already behind cover', async () => {
  const h = makeBlazeHarness({
    blazes: [
      { id: 1, name: 'blaze', position: new Vec3(120.2, 62, 150.5) },
      { id: 2, name: 'blaze', position: new Vec3(123, 62, 150.5) }
    ],
    seesMe: e => e.id === 1,
    hp: 12,
    stepMs: 200,
    maxTicks: 14
  })
  const res = await h.run()
  assert.ok(h.getBacksteps() > 0)
  assert.ok(res.melee > 0, 'the uncovered blaze in reach can still be hit if the retreat made no progress')
})

test('a fighter recovered during the fire response does not retreat using its pre-heal health', async () => {
  const h = makeBlazeHarness({
    blazes: [
      { id: 1, name: 'blaze', position: new Vec3(121, 62, 150.5) },
      { id: 2, name: 'blaze', position: new Vec3(124, 62, 150.5) }
    ],
    seesMe: true, burning: true, hp: 8, food: 18, blocks: 0,
    eat: bot => { bot.health = 15; bot.food = 20; bot.entity.isOnFire = false },
    maxTicks: 5
  })
  const res = await h.run()
  assert.ok(res.eats > 0)
  assert.notEqual(res.bail, true, res.stopped)
})

test('a ready sword hits a blaze before stepping away from a nearby pair', async () => {
  const h = makeBlazeHarness({
    blazes: [
      { id: 1, name: 'blaze', position: new Vec3(119.2, 62, 150.5) },
      { id: 2, name: 'blaze', position: new Vec3(119.3, 62, 150.5) }
    ],
    seesMe: true, hp: 18, backMove: 0.2, maxTicks: 2
  })
  const result = await h.run()
  assert.ok(result.melee > 0, JSON.stringify({ phases: h.phases, stopped: result.stopped, backsteps: h.getBacksteps() }))
})

test('a healed fighter lands a sword hit on the blaze at the open door', async () => {
  const enemy = { id: 1, name: 'blaze', position: new Vec3(123, 62, 150.5) }
  let healed = false
  const h = makeBlazeHarness({
    blazes: [enemy], hp: 8, burning: true, seesMe: true,
    boxRest: bot => {
      healed = true
      bot.health = 18
      bot.entity.isOnFire = false
      enemy.position.x = 120
      return { rested: true }
    }
  })
  const result = await h.run()
  assert.ok(healed)
  assert.ok(result.melee > 0)
  assert.ok(h.phases.indexOf('меч') > h.phases.indexOf('коробка от огня'))
})

test('a wounded unshielded fighter keeps the sword when a wither skeleton can already strike', async () => {
  let eats = 0
  const h = makeBlazeHarness({
    others: [{ id: 2, name: 'wither_skeleton', position: new Vec3(119, 60, 150.5) }],
    hp: 11, food: 16, seesMe: true, eat: () => { eats++ }, maxTicks: 7
  })
  const result = await h.run()
  assert.equal(eats, 0)
  assert.ok(result.melee > 0)
  assert.ok(h.getBacksteps() > 0)
})

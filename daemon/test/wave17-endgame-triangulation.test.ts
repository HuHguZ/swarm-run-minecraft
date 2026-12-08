'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { solve } from '../src/stronghold/solve'
import { crossedBisector } from '../src/stronghold/find'
import { bearingOf } from '../src/stronghold/rings'

// Deterministic PRNG (mulberry32) for reproducible 1000-seed Monte-Carlo.
function rng (seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gauss (rand: () => number) {
  const u = Math.max(1e-12, rand())
  const v = rand()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

// Minecraft 1.21.11 Ring-0 stronghold placement (3 strongholds ~120 deg apart, 1408..2688 + <=112 biome shift).
function genRing0 (rand: () => number) {
  const baseAngle = rand() * 2 * Math.PI
  const out: Array<{ x: number, z: number }> = []
  for (let i = 0; i < 3; i++) {
    const a = baseAngle + (i * 2 * Math.PI) / 3
    const distChunks = 4 * 32 + (rand() - 0.5) * 32 * 2.5
    const shiftR = Math.sqrt(rand()) * 112
    const shiftA = rand() * 2 * Math.PI
    const rawX = Math.cos(a) * distChunks * 16 + Math.cos(shiftA) * shiftR
    const rawZ = Math.sin(a) * distChunks * 16 + Math.sin(shiftA) * shiftR
    // Eye of Ender in 1.21.11 targets exact chunk corner (16*cx, 0, 16*cz).
    out.push({ x: Math.floor(rawX / 16) * 16, z: Math.floor(rawZ / 16) * 16 })
  }
  return out
}

function nearestStronghold (from: { x: number, z: number }, list: Array<{ x: number, z: number }>) {
  return list.slice().sort((a, b) =>
    Math.hypot(a.x + 8 - from.x, a.z + 8 - from.z) - Math.hypot(b.x + 8 - from.x, b.z + 8 - from.z)
  )[0]
}

// Simulate an Eye of Ender throw (1.21.11: 12-block horizontal flight, 0.0005 deg RMS bearing error, 20% shatter).
function simThrow (from: { x: number, z: number }, target: { x: number, z: number }, rand: () => number) {
  const trueBearing = bearingOf(from, target)
  const noiseRad = gauss(rand) * (0.0005 * Math.PI / 180)
  const dist = Math.hypot(target.x - from.x, target.z - from.z)
  const broke = rand() < 0.2
  if (dist < 11.7) {
    return { from, near: true, corner: { x: target.x, z: target.z }, flew: dist, broke }
  }
  return { from, bearing: trueBearing + noiseRad, flew: 12, broke }
}

test('W17-Sim: 1000-seed Monte-Carlo 1.21.11 Stronghold triangulation with Voronoi-switch recovery achieves >=99.5% exact chunk hits', () => {
  const rand = rng(17012111)
  const N = 1000
  let exact = 0
  let confident = 0
  let switches = 0
  let totalThrows = 0
  let totalBroken = 0
  for (let s = 0; s < N; s++) {
    const ring = genRing0(rand)
    const p1 = { x: Math.round((rand() - 0.5) * 800), z: Math.round((rand() - 0.5) * 800) }
    const target1 = nearestStronghold(p1, ring)
    const t1 = simThrow(p1, target1, rand)
    totalThrows++
    if (t1.broke) totalBroken++
    // Step forward (+12 toward ray) + perpendicular (+24) as in findStronghold.
    const b1 = t1.near ? 0 : t1.bearing!
    const p2 = {
      x: Math.round(p1.x + Math.sin(b1) * 12 + Math.sin(b1 + Math.PI / 2) * 24),
      z: Math.round(p1.z + Math.cos(b1) * 12 + Math.cos(b1 + Math.PI / 2) * 24)
    }
    const target2 = nearestStronghold(p2, ring)
    const t2 = simThrow(p2, target2, rand)
    totalThrows++
    if (t2.broke) totalBroken++

    const active = [t1]
    let truth = target2
    if (crossedBisector(t1, t2)) {
      switches++
      active.length = 0
      active.push(t2)
      const b2 = t2.near ? 0 : t2.bearing!
      const p3 = {
        x: Math.round(p2.x + Math.sin(b2) * 12 + Math.sin(b2 + Math.PI / 2) * 24),
        z: Math.round(p2.z + Math.cos(b2) * 12 + Math.cos(b2 + Math.PI / 2) * 24)
      }
      truth = nearestStronghold(p3, ring)
      const t3 = simThrow(p3, truth, rand)
      totalThrows++
      if (t3.broke) totalBroken++
      active.push(t3)
    } else {
      active.push(t2)
    }
    const sol = solve(active)
    assert.ok(sol && sol.best, `seed ${s}: solver must return a candidate`)
    if (sol.best.x === truth.x && sol.best.z === truth.z) exact++
    if (sol.best.p >= 0.95) confident++
    assert.deepEqual(sol.best.stairs, { x: sol.best.x + 4, z: sol.best.z + 4 }, '1.21.11 stairs at corner (+4,+4)')
  }
  assert.ok(exact / N >= 0.995, `expected >=99.5% exact chunk hits, got ${exact}/${N} (Voronoi switches recovered: ${switches})`)
  assert.ok(confident / N >= 0.95, `expected >=95% confident (p>=0.95) solutions, got ${confident}/${N}`)
  // Expected shatter rate per throw is 20%; check statistical consistency.
  const shatterRate = totalBroken / totalThrows
  assert.ok(shatterRate > 0.16 && shatterRate < 0.24, `expected ~20% eye shatter rate, got ${(shatterRate * 100).toFixed(1)}%`)
})

test('W17-Sim: crossedBisector detects Voronoi switch (>26 deg jump on short step) and ignores normal parallax', () => {
  const t1 = { from: { x: 0, z: 0 }, bearing: 0.2 }
  const tNormal = { from: { x: 24, z: 12 }, bearing: 0.215 } // ~0.86 deg parallax
  const tSwitched = { from: { x: 24, z: 12 }, bearing: 2.3 } // ~120 deg jump to another Ring-0 stronghold
  assert.equal(crossedBisector(t1, tNormal), false)
  assert.equal(crossedBisector(t1, tSwitched), true)
})

test('W17-Sim: perpendicular 32-block fallback converges on a 45-degree NE stronghold where collinear (+32,+32) fails', () => {
  const rand = rng(4545)
  const p1 = { x: 0, z: 0 }
  const truth = { x: 1440, z: 1440 } // exact 45 deg diagonal!
  const t1 = simThrow(p1, truth, rand)
  // Old bug: blind (+32,+32) walks collinearly along the ray -> near-zero parallax.
  const pCollinear = { x: 32, z: 32 }
  const tCol = simThrow(pCollinear, truth, rand)
  const solCol = solve([t1, tCol])
  // New fix: perpendicular (+90 deg from ray) gives full 32-block baseline -> p >= 0.95.
  const perp = t1.bearing! + Math.PI / 2
  const pPerp = { x: Math.round(p1.x + Math.sin(perp) * 32), z: Math.round(p1.z + Math.cos(perp) * 32) }
  const tPerp = simThrow(pPerp, truth, rand)
  const solPerp = solve([t1, tPerp])

  assert.ok(solPerp && solPerp.best && solPerp.best.x === truth.x && solPerp.best.z === truth.z, 'perpendicular step hits exact chunk')
  assert.ok(solPerp.best.p >= 0.95, `perpendicular step must reach p>=0.95, got ${solPerp.best.p}`)
  assert.ok((solCol?.best?.p ?? 0) < solPerp.best.p, `perpendicular (${solPerp.best.p}) must beat collinear (${solCol?.best?.p})`)
})

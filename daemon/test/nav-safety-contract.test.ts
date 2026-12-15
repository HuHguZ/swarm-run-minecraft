'use strict'
// NeuroDown 2.0 Stage 1.0 — 100% behavioral contract tests for Mini-Baritone safety invariants (daemon/src/nav/safety.ts).
import test = require('node:test')
import assert = require('node:assert/strict')
import { DEFAULT_PROFILES, type CellSample, type NavWorldView } from '../src/nav/types'
import {
  canStepTransition,
  dropHeight,
  hasFallingCeiling,
  isLavaOrFireAdjacent,
  isSafeFloor
} from '../src/nav/safety'

function makeWorld (cells: Record<string, string>, fallback = 'air'): NavWorldView {
  return {
    blockAt (x: number, y: number, z: number): CellSample | null {
      const key = `${x},${y},${z}`
      if (Object.prototype.hasOwnProperty.call(cells, key)) {
        const name = cells[key]
        return name === '__unloaded__' ? null : { name }
      }
      return fallback === '__unloaded__' ? null : { name: fallback }
    }
  }
}

test('NAV-1: isSafeFloor validates solid dry support and rejects lava, fire, magma, air, and unloaded cells', () => {
  const inv = DEFAULT_PROFILES.netherTunnel.safety
  const world = makeWorld({
    '0,63,0': 'netherrack',
    '1,63,0': 'magma_block',
    '2,63,0': 'lava',
    '3,63,0': 'netherrack',
    '3,64,0': 'fire',
    '4,63,0': 'netherrack',
    '4,65,0': 'netherrack',
    '5,63,0': '__unloaded__'
  })
  assert.equal(isSafeFloor(world, { x: 0, y: 64, z: 0 }, inv), true, 'solid netherrack with 2-high air must be safe')
  assert.equal(isSafeFloor(world, { x: 1, y: 64, z: 0 }, inv), false, 'magma_block floor must be rejected')
  assert.equal(isSafeFloor(world, { x: 2, y: 64, z: 0 }, inv), false, 'lava floor must be rejected')
  assert.equal(isSafeFloor(world, { x: 3, y: 64, z: 0 }, inv), false, 'fire at feet must be rejected')
  assert.equal(isSafeFloor(world, { x: 4, y: 64, z: 0 }, inv), false, 'blocked head at y+1 must be rejected')
  assert.equal(isSafeFloor(world, { x: 5, y: 64, z: 0 }, inv), false, 'unloaded floor must be rejected')
  assert.equal(isSafeFloor(world, { x: 6, y: 64, z: 0 }, inv), false, 'air below feet must be rejected')
})

test('NAV-2: hasFallingCeiling detects gravel/sand/anvil/concrete_powder at y+2 and y+3', () => {
  const world = makeWorld({
    '0,66,0': 'gravel',
    '1,67,0': 'sand',
    '2,66,0': 'red_concrete_powder',
    '3,66,0': 'netherrack',
    '3,67,0': 'stone'
  })
  assert.equal(hasFallingCeiling(world, { x: 0, y: 64, z: 0 }), true, 'gravel at y+2 must trigger')
  assert.equal(hasFallingCeiling(world, { x: 1, y: 64, z: 0 }), true, 'sand at y+3 must trigger')
  assert.equal(hasFallingCeiling(world, { x: 2, y: 64, z: 0 }), true, 'concrete powder at y+2 must trigger')
  assert.equal(hasFallingCeiling(world, { x: 3, y: 64, z: 0 }), false, 'solid stone/netherrack ceiling is safe')
})

test('NAV-3: isLavaOrFireAdjacent detects lava/fire in 1-block shell around feet & head without false positives', () => {
  const world = makeWorld({
    '1,64,0': 'lava',
    '10,65,1': 'soul_fire',
    '20,63,0': 'netherrack',
    '21,64,0': 'stone'
  })
  assert.equal(isLavaOrFireAdjacent(world, { x: 0, y: 64, z: 0 }), true, 'adjacent lava at x+1 must trigger')
  assert.equal(isLavaOrFireAdjacent(world, { x: 10, y: 64, z: 0 }), true, 'adjacent soul_fire at head level must trigger')
  assert.equal(isLavaOrFireAdjacent(world, { x: 10, y: 64, z: 0 }, { avoidFire: false }), false, 'avoidFire:false ignores soul_fire')
  assert.equal(isLavaOrFireAdjacent(world, { x: 20, y: 64, z: 0 }), false, 'clean stone/netherrack cell has no adjacent hazard')
})

test('NAV-4: dropHeight measures exact solid/water drop and returns Infinity for lava cliff or void', () => {
  const world = makeWorld({
    '0,63,0': 'stone',
    '1,61,0': 'stone',
    '2,58,0': 'lava',
    '3,60,0': 'water',
    '4,62,0': '__unloaded__'
  })
  assert.equal(dropHeight(world, { x: 0, y: 64, z: 0 }), 0, 'standing directly on floor -> drop 0')
  assert.equal(dropHeight(world, { x: 1, y: 64, z: 0 }), 2, '2 air blocks above floor -> drop 2')
  assert.equal(dropHeight(world, { x: 2, y: 64, z: 0 }), Infinity, 'column ending in lava -> Infinity')
  assert.equal(dropHeight(world, { x: 3, y: 64, z: 0 }), 3, 'water catch at y=60 -> drop 3')
  assert.equal(dropHeight(world, { x: 4, y: 64, z: 0 }), Infinity, 'unloaded column -> Infinity')
})

test('NAV-5: canStepTransition enforces maxDrop, diagonal LOS, pickReserve, falling ceiling, adjacent lava, bridge, and swim', () => {
  const netherInv = DEFAULT_PROFILES.netherTunnel.safety // maxDrop=1, pickReserve=24, avoidLava=true, checkFallingCeiling=true
  const world = makeWorld({
    // Floor at y=63 along x=0..3
    '0,63,0': 'netherrack', '1,63,0': 'netherrack', '1,62,0': 'netherrack',
    '2,61,0': 'netherrack', // 2-block drop from y=64 -> y=62
    // Tunnel block at x=1, z=1 with gravel ceiling vs clean tunnel at x=1, z=2
    '1,63,1': 'netherrack', '1,64,1': 'netherrack', '1,65,1': 'netherrack', '1,66,1': 'gravel',
    '1,63,2': 'netherrack', '1,64,2': 'netherrack', '1,65,2': 'netherrack', '1,66,2': 'netherrack',
    // Tunnel next to lava pocket at x=1, z=3 (lava at x=2, y=64, z=3)
    '1,63,3': 'netherrack', '1,64,3': 'netherrack', '1,65,3': 'netherrack', '2,64,3': 'lava',
    // Diagonal corner wall blocking (0,64,0)->(1,64,-1)
    '1,63,-1': 'netherrack', '1,64,0': 'air', '0,64,-1': 'stone', '0,65,-1': 'stone',
    // Underwater swim column at x=10
    '10,64,0': 'water', '10,65,0': 'water', '11,64,0': 'water', '11,65,0': 'water'
  })

  // 1) Normal walk succeeds; 2-block drop violates netherTunnel maxDrop=1
  assert.equal(canStepTransition(world, { x: 0, y: 64, z: 0 }, { x: 1, y: 64, z: 0 }, 'walk', netherInv).ok, true)
  const drop2 = canStepTransition(world, { x: 1, y: 64, z: 0 }, { x: 2, y: 62, z: 0 }, 'descend', netherInv)
  assert.equal(drop2.ok, false)
  assert.equal(drop2.reason, 'drop_exceeds_max')

  // 2) Tunnel checks falling ceiling, adjacent lava, and pickReserve=24
  const gravelRes = canStepTransition(world, { x: 0, y: 64, z: 1 }, { x: 1, y: 64, z: 1 }, 'tunnel', netherInv, 100)
  assert.equal(gravelRes.ok, false)
  assert.equal(gravelRes.reason, 'falling_ceiling')

  const lavaAdjRes = canStepTransition(world, { x: 0, y: 64, z: 3 }, { x: 1, y: 64, z: 3 }, 'tunnel', netherInv, 100)
  assert.equal(lavaAdjRes.ok, false)
  assert.equal(lavaAdjRes.reason, 'adjacent_hazard')

  const reserveRes = canStepTransition(world, { x: 0, y: 64, z: 2 }, { x: 1, y: 64, z: 2 }, 'tunnel', netherInv, 25)
  assert.equal(reserveRes.ok, false, '25 swings - 2 digs = 23 < pickReserve(24) must block')
  assert.equal(reserveRes.reason, 'pick_reserve')

  const cleanTunnel = canStepTransition(world, { x: 0, y: 64, z: 2 }, { x: 1, y: 64, z: 2 }, 'tunnel', netherInv, 30)
  assert.equal(cleanTunnel.ok, true)
  assert.equal(cleanTunnel.digCount, 2)

  // 3) Diagonal corner clipping rejected when requireLOS=true
  const diag = canStepTransition(world, { x: 0, y: 64, z: 0 }, { x: 1, y: 64, z: -1 }, 'walk', netherInv)
  assert.equal(diag.ok, false)
  assert.equal(diag.reason, 'diagonal_clipped')

  // 4) Bridge over air gap succeeds; swim through water succeeds
  assert.equal(canStepTransition(world, { x: 0, y: 64, z: 0 }, { x: -1, y: 64, z: 0 }, 'bridge', netherInv).ok, true)
  assert.equal(canStepTransition(world, { x: 10, y: 64, z: 0 }, { x: 11, y: 64, z: 0 }, 'swim', DEFAULT_PROFILES.waterEscape.safety).ok, true)
})

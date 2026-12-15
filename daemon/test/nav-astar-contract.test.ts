'use strict'
// NeuroDown 2.0 Stage 1.1 — 100% behavioral contract tests for Mini-Baritone 3D A* (daemon/src/nav/astar.ts).
import test = require('node:test')
import assert = require('node:assert/strict')
import { DEFAULT_PROFILES, heuristic, planPath, type CellSample, type NavProfile, type NavWorldView } from '../src/nav'

function gridWorld (fn: (x: number, y: number, z: number) => string | null): NavWorldView {
  return {
    blockAt (x: number, y: number, z: number): CellSample | null {
      const name = fn(x, y, z)
      return name === null ? null : { name }
    }
  }
}

test('Разведка за один поиск находит новый обзор и не разворачивается в уже осмотренный коридор', () => {
  const start = { x: 0, y: 64, z: 0 }
  const profile = { ...DEFAULT_PROFILES.nether_cliff_safe, allowPlace: false, allowDig: false }
  for (const sign of [-1, 1]) {
    const goal = { kind: 'explore' as const, ...start, radius: 5, views: [{ ...start, x: -sign * 5 }] }
    const corridor = gridWorld((x, y, z) => y < 64 || y >= 66 || Math.abs(x) > 5 || z !== 0 ? 'bedrock' : 'air')
    const route = planPath(corridor, start, goal, profile)
    assert.ok(route.ok)
    assert.equal(route.steps.at(-1)?.to.x, sign * 5)
    const sealed = planPath(corridor, start, { ...goal, views: [...goal.views, { ...start, x: sign * 5 }] }, profile)
    assert.equal(sealed.ok, false)
    assert.equal(sealed.steps.length, 0)
    const upstairs = gridWorld((x, y, z) => y < 80 || y >= 82 || Math.abs(x) > 5 || z !== 0 ? 'bedrock' : 'air')
    assert.ok(planPath(upstairs, { ...start, y: 80 }, sealed.goal, profile).ok)
  }
})

test('Радиус обычного goto — шар. У возврата по следу XZ и высота имеют независимые допуски', () => {
  const world = gridWorld((x, y, z) => y < 64 || y >= 66 || x < 0 || x > 4 || z !== 0 ? 'bedrock' : 'air')
  const start = { x: 0, y: 64, z: 0 }
  const near = { kind: 'near' as const, x: 4, y: 67, z: 0, radius: 4, matchY: true }
  const sphere = { ...near, kind: 'sphere' as const }
  const profile = { ...DEFAULT_PROFILES.nether_cliff_safe, allowPlace: false }
  assert.equal(planPath(world, start, near, profile).steps.length, 0)
  const route = planPath(world, start, sphere, profile)
  assert.ok(route.ok)
  assert.equal(route.steps.at(-1)?.to.x, 2)
  const high = { ...near, y: 74 }
  assert.equal(heuristic(0, 64, 0, high), heuristic(4, 64, 0, high))
  assert.equal(planPath(world, start, high, profile).steps.length, 0, 'ход к оси под глухой крышей бесполезен')
})

test('После отхода промежуточный путь должен улучшить лучшую позицию, включая цену вскрытия стены', () => {
  const start = { x: 0, y: 64, z: 0 }
  const goal = { kind: 'xz' as const, x: 5, z: 0, radius: 0 }
  for (const wall of [true, false]) {
    const world = gridWorld((x, y, z) => {
      if (x < 0 || x > 1 || z !== 0 || y >= 66) return 'bedrock'
      if (x === 1 && wall) return y < 64 ? null : 'netherrack'
      return y < 64 ? 'stone' : 'air'
    })
    const opts = { blocks: 0, pickSwings: 100 }
    assert.ok(planPath(world, start, goal, DEFAULT_PROFILES.netherTunnel, opts).steps.length)
    const retreat = planPath(world, start, goal, DEFAULT_PROFILES.netherTunnel, { ...opts, bestDistance: 4 })
    assert.equal(retreat.steps.length, 0)
  }
})

test('ASTAR-1: detours safely around a 20-block Nether lava cliff under nether_cliff_safe (maxDrop=1, allowPlace=false)', () => {
  // Floor at y=63 around a 20-block-deep lava chasm across x=3..6, z=-1..1; safe stone ledge bypasses at z=2..3
  const netherCliffSafe: NavProfile = {
    ...DEFAULT_PROFILES.fortressBridge,
    id: 'nether-cliff-safe',
    allowPlace: false,
    allowDig: false,
    safety: { ...DEFAULT_PROFILES.fortressBridge.safety, maxDrop: 1 }
  }
  const world = gridWorld((x, y, z) => {
    if (y === 43 && x >= 3 && x <= 6 && z >= -1 && z <= 1) return 'lava'
    if (y === 63) {
      if (x >= 3 && x <= 6 && z >= -1 && z <= 1) return 'air' // 20-block drop into lava!
      if (x >= -2 && x <= 12 && z >= -3 && z <= 4) return 'nether_bricks'
    }
    return 'air'
  })
  const plan = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'block', x: 9, y: 64, z: 0, radius: 0 }, netherCliffSafe)
  assert.equal(plan.ok, true, 'must find safe detour around 20-block lava cliff')
  assert.ok(plan.steps.length >= 9)
  for (const s of plan.steps) {
    assert.equal(s.to.y, 64, 'must stay on safe bridge level y=64 without dropping into cliff')
    assert.equal(s.to.x >= 3 && s.to.x <= 6 && s.to.z >= -1 && s.to.z <= 1, false, 'must NEVER enter lava chasm')
  }
})

test('ASTAR-2: tunnel and pillar strictly avoid gravel falling ceiling and route around it', () => {
  // Full sealed corridor wall at x=2 (all z) with solid ceiling y>=66; z=0 has gravel ceiling at y=66
  const world = gridWorld((x, y, z) => {
    if (y === 63) return 'netherrack'
    if (y >= 66) return (x === 2 && y === 66 && z === 0) ? 'gravel' : 'netherrack'
    if (x === 2 && (y === 64 || y === 65)) return 'netherrack'
    return 'air'
  })
  const plan = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'block', x: 4, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.netherTunnel, { pickSwings: 100 })
  assert.equal(plan.ok, true, 'must tunnel through safe non-gravel column instead of gravel cell')
  assert.equal(plan.steps.some(s => s.to.x === 2 && s.to.z === 0), false, 'must NEVER dig under gravel ceiling at (2,64,0)')
  assert.equal(plan.steps.some(s => s.kind === 'tunnel'), true, 'must use tunnel step on safe rock column')

  // Pillar control: gravel at y=67 directly above (0,64,0) blocks direct pillar at (0,65,0) -> must step sideways first
  const pillarWorld = gridWorld((x, y, z) => {
    if (y === 63) return 'stone'
    if (x === 0 && y === 67 && z === 0) return 'gravel' // y+2 when standing at (0,65,0)!
    return 'air'
  })
  const pillarPlan = planPath(pillarWorld, { x: 0, y: 64, z: 0 }, { kind: 'y', y: 65, radius: 0 }, DEFAULT_PROFILES.overworldSafe, { blocks: 8 })
  assert.equal(pillarPlan.ok, true, 'must step sideways off gravel ceiling before pillaring up')
  assert.equal(pillarPlan.steps.some(s => s.kind === 'pillar' && s.to.x === 0 && s.to.z === 0), false, 'must NOT pillar directly under gravel ceiling')
})

test('ASTAR-3: enforces pickReserve when pickaxe swings are nearly exhausted', () => {
  // Full sealed cavern wall at x=2 with solid roof y>=66 (tunneling 2 blocks is the ONLY path to x=4)
  const world = gridWorld((x, y, _z) => {
    if (y === 63) return 'netherrack'
    if (y >= 66) return 'netherrack'
    if (x === 2 && (y === 64 || y === 65)) return 'netherrack'
    return 'air'
  })
  // netherTunnel has pickReserve=24: with 25 swings, 2 digs -> 23 < 24 -> MUST block!
  const blocked = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'block', x: 4, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.netherTunnel, {
    pickSwings: 25,
    blocks: 0,
    maxNodes: 200
  })
  assert.equal(blocked.ok, false, 'must refuse tunneling when digging would violate pickReserve=24')

  // With 30 swings, 2 digs -> 28 >= 24 -> MUST succeed!
  const ok = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'block', x: 4, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.netherTunnel, {
    pickSwings: 30,
    blocks: 0,
    maxNodes: 200
  })
  assert.equal(ok.ok, true, 'must allow tunneling when swings remain >= pickReserve')
})

test('ASTAR-4: bridges cleanly across a 2-block lava gap when blocks > 0', () => {
  // Narrow 1-wide corridor z=0 with a 2-block lava trench at x=2..3, y=63
  const world = gridWorld((x, y, z) => {
    if (z !== 0) return 'bedrock'
    if (y === 63) return (x === 2 || x === 3) ? 'lava' : 'netherrack'
    return 'air'
  })
  const plan = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'block', x: 5, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.fortressBridge, { blocks: 4 })
  assert.equal(plan.ok, true, 'must bridge across 2-block lava trench with 4 blocks')
  const bridges = plan.steps.filter(s => s.kind === 'bridge')
  assert.equal(bridges.length, 2, 'must place exactly 2 bridge blocks over x=2 and x=3')
  assert.deepEqual(bridges.map(b => b.place[0]), [{ x: 2, y: 63, z: 0 }, { x: 3, y: 63, z: 0 }])

  // With only 1 block, cannot cross 2-block gap
  const shortBlocks = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'block', x: 5, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.fortressBridge, { blocks: 1, maxNodes: 100 })
  assert.equal(shortBlocks.ok, false, 'must not plan a 2-block bridge when only 1 block is available')
  const stranded = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'xz', x: 5, z: 0, radius: 0 },
    DEFAULT_PROFILES.fortressBridge, { blocks: 1, maxNodes: 100 })
  assert.ok(stranded.steps.every(s => !s.place.length), 'частичный маршрут не заканчивается мостом посреди лавы')
})

test('XZ бережёт последний блок, если виден обход того же разрыва', () => {
  const world = gridWorld((x, y, z) => y >= 66 ? 'bedrock' : y === 63 && (x !== 1 || Math.abs(z) >= 3) ? 'stone' : 'air')
  for (const blocks of [1, 64]) {
    const plan = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'xz', x: 8, z: 0, radius: 0 },
      DEFAULT_PROFILES.nether_cliff_safe, { blocks })
    assert.ok(plan.ok)
    assert.equal(plan.steps.flatMap(s => s.place).length, blocks === 1 ? 0 : 1)
  }
})

test('ASTAR-5: underwater swim plans surfacing path around ceiling overhang to dry surface', () => {
  // Water column y=19..24, stone roof over x=0..1 at y=25, open water shaft at x=2..3 reaching air at y=25+
  const world = gridWorld((x, y, z) => {
    if (y <= 18) return 'stone'
    if (y >= 19 && y <= 24) return 'water'
    if (y === 25 && x <= 1 && Math.abs(z) <= 2) return 'stone'
    return 'air'
  })
  const plan = planPath(world, { x: 0, y: 19, z: 0 }, { kind: 'surface', y: 25, radius: 0 }, DEFAULT_PROFILES.waterEscape)
  assert.equal(plan.ok, true, 'must swim sideways past overhang and surface to dry air at y=25')
  assert.ok(plan.steps.every(s => s.kind === 'swim'), 'underwater surfacing must use swim steps')
  const last = plan.steps[plan.steps.length - 1]
  assert.ok(last.to.y >= 25 && last.to.x >= 2, 'final surfaced cell must be clear of stone overhang')
})

test('ASTAR-6: speed benchmark — 30-block obstacle course plans in < 50 ms', () => {
  const world = gridWorld((x, y, z) => {
    if (y === 63) {
      if ((x === 10 || x === 20) && z >= -3 && z <= 3) return 'air' // 2 gaps forcing detours
      return 'stone'
    }
    return 'air'
  })
  const t0 = Date.now()
  const plan = planPath(world, { x: 0, y: 64, z: 0 }, { kind: 'block', x: 30, y: 64, z: 0, radius: 0 }, {
    ...DEFAULT_PROFILES.overworldSafe,
    allowPlace: false,
    allowDig: false
  })
  const elapsedMs = Date.now() - t0
  assert.equal(plan.ok, true, 'must find path across 30-block obstacle course')
  assert.ok(elapsedMs < 50, `A* planning must finish in < 50 ms, took ${elapsedMs} ms (expanded=${plan.expanded})`)
})

'use strict'
// NeuroDown 2.0 Stage 1.2 — 100% behavioral contract tests for executeNav (nav/executor.ts) & createMineflayerWorldView (nav/mineflayer-world.ts).
import test = require('node:test')
import assert = require('node:assert/strict')
import { Vec3 } from 'vec3'
import {
  DEFAULT_PROFILES,
  createMineflayerWorldView,
  executeNav,
  planPath,
  type CellSample,
  type NavDriver,
  type NavStep,
  type NavWorldView,
  type Vec3i
} from '../src/nav'

function mutableWorld (base: (x: number, y: number, z: number) => string | null) {
  const overrides = new Map<string, string | null>()
  const world: NavWorldView = {
    blockAt (x: number, y: number, z: number): CellSample | null {
      const k = `${x},${y},${z}`
      const name = overrides.has(k) ? overrides.get(k)! : base(x, y, z)
      return name === null ? null : { name }
    }
  }
  return {
    world,
    set (x: number, y: number, z: number, name: string | null) { overrides.set(`${x},${y},${z}`, name) }
  }
}

test('Открытая разведка отдаёт управление при первом наблюдении, не завершая остаток маршрута', async () => {
  const { world } = mutableWorld((_x, y, z) => y === 63 ? 'stone' : z === 0 ? 'air' : 'bedrock')
  let pos: Vec3i = { x: 0, y: 64, z: 0 }
  const seen = await executeNav(world, {
    pos: () => pos, isAborted: () => false, now: () => 1,
    async step (s) { pos = s.to; return { ok: true } }
  }, { kind: 'explore', ...pos, radius: 9 }, DEFAULT_PROFILES.nether_cliff_safe, {
    stopIf: () => Math.abs(pos.x) >= 3
  })
  assert.equal(seen.reason, 'observed')
  assert.equal(seen.ok, false)
  assert.equal(seen.moved, 3)
})

test('EXEC-1: reaches goal cleanly along planned route', async () => {
  const { world } = mutableWorld((_x, y, _z) => (y === 63 ? 'stone' : 'air'))
  let pos: Vec3i = { x: 0, y: 64, z: 0 }
  let t = 1000
  const taken: NavStep[] = []
  const driver: NavDriver = {
    pos: () => pos,
    async step (s) { taken.push(s); pos = s.to; t += 200; return { ok: true } },
    isAborted: () => false,
    now: () => t
  }
  const res = await executeNav(world, driver, { kind: 'block', x: 6, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.overworldSafe)
  assert.equal(res.ok, true)
  assert.equal(res.status, 'reached')
  assert.equal(pos.x, 6)
  assert.equal(res.stepsCompleted, taken.length)
})

test('Бюджет повторов зависит от прогресса тела, а не от числа открытых участков', async () => {
  for (const moves of [true, false]) {
    let pos = { x: 0, y: 64, z: 0 }, calls = 0
    const { world } = mutableWorld((x, y, z) => Math.abs(pos.x - x) > 1 || z !== 0 ? null : y === 63 ? 'stone' : 'air')
    const res = await executeNav(world, {
      pos: () => pos, now: () => calls * 100, isAborted: () => false,
      async step (s) { calls++; if (moves) pos = s.to; return { ok: true } }
    }, { kind: 'xz', x: 15, z: 0, radius: 0 }, {
      ...DEFAULT_PROFILES.overworldSafe, allowPlace: false, allowDig: false
    }, { maxMs: 10000, maxReplans: 2 })
    assert.equal(res.status, moves ? 'reached' : 'blocked')
    assert.equal(res.stepsCompleted, moves ? 15 : 0)
    assert.equal(calls, moves ? 15 : 3)
  }
})

test('XZ не засчитывает совпадение координат без опоры, при неудаче шага и по истечении времени', async () => {
  const goal = { kind: 'xz' as const, x: 1, z: 0, radius: 0 }
  for (const mode of ['gap', 'fall', 'failed', 'late', 'expired']) {
    const { world } = mutableWorld((_x, y) => y === 63 && mode !== 'gap' ? 'stone' : 'air')
    let x = ['failed', 'late'].includes(mode) ? 0 : 1, time = 0
    const res = await executeNav(world, {
      pos: () => ({ x, y: 64, z: 0 }), now: () => time, isAborted: () => false,
      onGround: () => mode !== 'fall',
      async step () { x = 1; time = mode === 'late' ? 100 : 50; return { ok: mode !== 'failed' } }
    }, goal, DEFAULT_PROFILES.nether_covered, { maxMs: mode === 'expired' ? 0 : 100 })
    assert.equal(res.status, mode === 'late' || mode === 'expired' ? 'timeout' : 'blocked', mode)
  }
})

test('Без кирки заглядывает за поворот, не шагая в неизвестное и не выдавая обзор за прибытие', async () => {
  for (const kind of ['xz', 'near'] as const) for (const opens of [true, false]) {
    let pos = { x: 0, y: 64, z: 0 }, calls = 0
    const { world } = mutableWorld((x, y, z) => {
      if (z < 0 || z > 12 || x < 0 || x > 3 || y >= 66 || (z === 0 && x === 1)) return 'bedrock'
      if (x > 0 && !(opens && calls)) return null
      return y === 63 ? 'stone' : 'air'
    })
    const res = await executeNav(world, {
      pos: () => pos, now: () => calls * 100, isAborted: () => false,
      async step (s) {
        assert.equal(s.kind, 'walk')
        if (!calls++) assert.deepEqual(s.to, { x: 0, y: 64, z: 1 })
        pos = s.to
        return { ok: true }
      }
    }, { kind, x: 3, y: 64, matchY: true, z: 0, radius: 0 }, DEFAULT_PROFILES.nether_cliff_safe, { maxMs: 2000 })
    assert.equal(res.ok, opens)
    if (!opens) {
      // Дальше z=2 даже клетка за углом хуже уже достигнутой позиции.
      assert.equal(calls, 2)
      assert.equal(res.reason, 'unreachable')
    }
  }
})

test('EXEC-2: dynamic lava appears right before next step -> NEVER steps into lava, replans detour and reaches goal alive', async () => {
  const mw = mutableWorld((_x, y, _z) => (y === 63 ? 'netherrack' : 'air'))
  let pos: Vec3i = { x: 0, y: 64, z: 0 }
  let t = 2000
  const visited: Vec3i[] = []
  const driver: NavDriver = {
    pos: () => pos,
    async step (s) {
      // Assert driver NEVER asked to step into lava at (3,64,0)!
      assert.equal(s.to.x === 3 && s.to.y === 64 && s.to.z === 0, false, 'executor must NEVER step into newly spawned lava')
      pos = s.to
      visited.push(pos)
      t += 200
      // Right as the bot arrives at x=2, lava suddenly pours onto (3,63,0) & (3,64,0)!
      if (pos.x === 2 && pos.z === 0) {
        mw.set(3, 63, 0, 'lava')
        mw.set(3, 64, 0, 'lava')
      }
      return { ok: true }
    },
    isAborted: () => false,
    now: () => t
  }
  const res = await executeNav(mw.world, driver, { kind: 'block', x: 6, y: 64, z: 0, radius: 0 }, {
    ...DEFAULT_PROFILES.fortressBridge,
    allowPlace: false,
    allowDig: false
  })
  assert.equal(res.ok, true, 'must replan around dynamic lava and reach (6,64,0)')
  assert.equal(res.status, 'reached')
  assert.equal(visited.some(v => v.x === 3 && v.z === 0), false, 'never touched lava cell')
})

test('EXEC-3: dynamic gravel ceiling appears right before tunnel step -> replans safely without collapse', async () => {
  // Sealed wall at x=2 (all z), solid roof y>=66. Initially z=0 is solid netherrack; when bot reaches x=1, gravel appears at (2,66,0)!
  const mw = mutableWorld((x, y, _z) => {
    if (y === 63) return 'netherrack'
    if (y >= 66) return 'netherrack'
    if (x === 2 && (y === 64 || y === 65)) return 'netherrack'
    return 'air'
  })
  let pos: Vec3i = { x: 0, y: 64, z: 0 }
  let t = 3000
  let dugUnderGravel = false
  const driver: NavDriver = {
    pos: () => pos,
    async step (s) {
      if (s.kind === 'tunnel' && s.to.x === 2 && s.to.z === 0) dugUnderGravel = true
      for (const d of s.dig) mw.set(d.x, d.y, d.z, 'air')
      pos = s.to
      t += 250
      if (pos.x === 1 && pos.z === 0) {
        mw.set(2, 66, 0, 'gravel') // dynamic gravel appears above planned tunnel cell!
      }
      return { ok: true }
    },
    isAborted: () => false,
    inventory: () => ({ blocks: 32, pickSwings: 100 }),
    now: () => t
  }
  const res = await executeNav(mw.world, driver, { kind: 'block', x: 4, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.netherTunnel)
  assert.equal(res.ok, true, 'must replan tunnel through adjacent non-gravel column')
  assert.equal(dugUnderGravel, false, 'must NEVER dig under newly detected gravel ceiling')
})

test('EXEC-4: aborts immediately when driver.isAborted() flips true', async () => {
  const { world } = mutableWorld((_x, y, _z) => (y === 63 ? 'stone' : 'air'))
  let pos: Vec3i = { x: 0, y: 64, z: 0 }
  let aborted = false
  let steps = 0
  const driver: NavDriver = {
    pos: () => pos,
    async step (s) {
      pos = s.to
      steps++
      if (steps === 2) aborted = true
      return { ok: true }
    },
    isAborted: () => aborted,
    now: () => 1000 + steps * 100
  }
  const res = await executeNav(world, driver, { kind: 'block', x: 10, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.overworldSafe)
  assert.equal(res.ok, false)
  assert.equal(res.status, 'aborted')
  assert.equal(res.reason, 'aborted')
  assert.equal(steps, 2, 'must stop immediately on abort without executing extra steps')
})

test('EXEC-5: detects stuck on repeated step failure and exits cleanly with reason=stuck', async () => {
  const { world } = mutableWorld((_x, y, _z) => (y === 63 ? 'stone' : 'air'))
  const pos: Vec3i = { x: 0, y: 64, z: 0 }
  const driver: NavDriver = {
    pos: () => pos,
    async step () { return { ok: false, reason: 'rubberband' } },
    isAborted: () => false,
    now: () => 5000
  }
  const res = await executeNav(world, driver, { kind: 'block', x: 5, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.overworldSafe)
  assert.equal(res.ok, false)
  assert.equal(res.status, 'blocked')
  assert.equal(res.reason, 'stuck')
})

test('После таймаута ступени можно зайти на ту же клетку с другой стороны', async () => {
  const { world } = mutableWorld((x, y, z) => y <= 63 || (x === 1 && z === 0 && y === 64) ? 'stone' : 'air')
  let pos = { x: 0, y: 64, z: 0 }, misses = 0
  const res = await executeNav(world, {
    pos: () => pos, now: () => 0, isAborted: () => false,
    async step (s) {
      if (s.from.x === 0 && s.from.z === 0 && s.kind === 'stepUp') {
        misses++
        return { ok: false, reason: 'step_timeout' }
      }
      pos = s.to
      return { ok: true }
    }
  }, { kind: 'near', x: 1, y: 65, z: 0, radius: 0, matchY: true },
  { ...DEFAULT_PROFILES.nether_cliff_safe, allowPlace: false, allowDig: false })
  assert.equal(misses, 1)
  assert.equal(res.ok, true)
})

test('EXEC-6: createMineflayerWorldView classifies stone, lava, water, fire, gravel, obsidian, climbable, air, and unloaded null', () => {
  const blocks: Record<string, { name: string; boundingBox?: string; hardness?: number } | null> = {
    '0,63,0': { name: 'stone', boundingBox: 'block', hardness: 1.5 },
    '1,63,0': { name: 'lava', boundingBox: 'empty' },
    '2,63,0': { name: 'water', boundingBox: 'empty' },
    '3,63,0': { name: 'fire', boundingBox: 'empty' },
    '4,63,0': { name: 'gravel', boundingBox: 'block' },
    '5,63,0': { name: 'obsidian', boundingBox: 'block' },
    '6,63,0': { name: 'ladder', boundingBox: 'empty' },
    '7,63,0': { name: 'air', boundingBox: 'empty' },
    '8,63,0': { name: 'blackstone', boundingBox: 'block' },
    '9,63,0': { name: 'netherrack', boundingBox: 'block' },
    '10,63,0': null
  }
  const view = createMineflayerWorldView({
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt (v) { return v.y >= 64 ? { name: 'air' } : blocks[`${v.x},${v.y},${v.z}`] ?? null }
  })

  assert.equal(view.blockAt(0, 63, 0)?.category, 'solid')
  assert.equal(view.blockAt(1, 63, 0)?.category, 'lava')
  assert.equal(view.blockAt(2, 63, 0)?.category, 'water')
  assert.equal(view.blockAt(3, 63, 0)?.category, 'fire')
  assert.equal(view.blockAt(4, 63, 0)?.category, 'falling')
  assert.equal(view.blockAt(5, 63, 0)?.hardness, 50)
  assert.equal(view.blockAt(6, 63, 0)?.category, 'climbable')
  assert.equal(view.blockAt(6, 63, 0)?.climbable, true)
  assert.equal(view.blockAt(7, 63, 0)?.category, 'air')
  assert.equal(view.blockAt(8, 63, 0)?.hardness, 1.5)
  assert.equal(view.blockAt(9, 63, 0)?.hardness, 0.4)
  assert.equal(view.blockAt(10, 63, 0), null, 'unloaded chunk must return null (impassable/unknown, zero x-ray)')
})

test('Ближняя грань стены доступна глазам, а за ней можно пройти только через наблюдаемый разрыв', async () => {
  for (const gap of [null, 3, 5]) {
    const position = new Vec3(.5, 64, .5)
    const reads = new Map<string, number>()
    const view = createMineflayerWorldView({
      entity: { position },
      blockAt(p) {
        reads.set(p.toString(), (reads.get(p.toString()) ?? 0) + 1)
        const closed = p.x === 1 && p.z !== gap
        const solid = closed || p.x < 0 || p.x > 20 || Math.abs(p.z) > 6 || p.y < 64 || p.y > 65
        return solid ? { name: closed && p.y >= 64 && p.y <= 65 ? 'stone' : 'bedrock', boundingBox: 'block' }
          : { name: 'air', boundingBox: 'empty' }
      }
    })
    const visible = view.snapshot!()
    for (let z = -6; z <= 6; z++) {
      assert.equal(visible.blockAt(1, 64, z)?.name, z === gap ? 'air' : 'stone')
      assert.equal(visible.blockAt(2, 64, 0), null)
    }
    assert.ok(!reads.has(new Vec3(2, 64, 0).toString()))
    assert.ok([...reads.values()].every(n => n === 1), 'общие участки лучей прочитаны один раз за поиск')
    const goal = { kind: 'xz' as const, x: 20, z: 0, radius: 0 }
    const supply = DEFAULT_PROFILES.netherTunnel
    for (const pickSwings of [supply.safety.pickReserve + 2, 100]) {
      const option = planPath(view, position, goal, supply, { blocks: 0, pickSwings })
      const excavate = gap === null || (gap === 5 && pickSwings === 100)
      assert.equal(option.steps.flatMap(step => step.dig).length, excavate ? 2 : 0,
        'проход рядом экономит кирку, дальний обход окупается при дефиците')
    }
    let steps = 0
    const result = await executeNav(view, {
      pos: () => position, now: () => steps * 50, isAborted: () => false,
      async step(s) {
        assert.equal(s.kind, 'walk')
        if (s.to.x === 1) assert.equal(s.to.z, gap)
        position.set(s.to.x + .5, s.to.y, s.to.z + .5)
        steps++
        return { ok: true }
      }
    }, goal, { ...DEFAULT_PROFILES.nether_cliff_safe, allowPlace: false })
    assert.equal(result.ok, gap !== null, JSON.stringify({ gap, result }))
    if (gap === null) assert.equal(steps, 0)
  }
})

test('За стеной Nav не читает блоки. После открытия прохода новый поиск видит их', () => {
  let wall = true
  let hidden = 'lava'
  let hiddenReads = 0
  const view = createMineflayerWorldView({
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt (p) {
      if (p.x === 1 && wall) return { name: 'stone', boundingBox: 'block' }
      if (p.x > 1) { hiddenReads++; return { name: hidden, boundingBox: 'empty' } }
      return { name: 'air', boundingBox: 'empty' }
    }
  })
  const first = view.snapshot!()
  for (hidden of ['lava', 'air', 'water']) {
    assert.equal(view.blockAt(2, 64, 0), null)
    assert.equal(first.blockAt(2, 64, 0), null)
  }
  assert.equal(hiddenReads, 0)
  wall = false
  assert.equal(first.blockAt(2, 64, 0), null)
  assert.equal(view.snapshot!().blockAt(2, 64, 0)?.name, 'water')
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any> = {}) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distRel = relPath.replace(/\.ts$/, '.js')
  const distFull = path.join(REPO_ROOT, 'dist', distRel)
  const distLocal = fs.existsSync(distFull) ? createRequire(distFull) : null
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch (e) {
      if (distLocal) return distLocal(id)
      throw e
    }
  }, mod, full, path.dirname(full))
  return mod.exports
}

function makeBlazeHarness (opts: {
  blazes?: any[],
  others?: any[],
  charged?: boolean,
  seesMe?: boolean | ((e: any) => boolean),
  hp?: number,
  burning?: boolean,
  food?: number,
  blocks?: number,
  eat?: (bot: any) => void,
  boxRest?: (bot: any) => any,
  backMove?: number,
  pos?: any,
  spawner?: any,
  heardBlaze?: any,
  stepMs?: number,
  maxTicks?: number,
  allowRanged?: boolean,
  fireproof?: boolean,
  onRanged?: (target: any) => void,
  onTower?: () => void,
  onSteer?: (phase: string) => void
}) {
  let nowMs = 100_000
  let ticks = 0
  let backsteps = 0
  const phases: string[] = []
  const ctl = { aborted: false }
  const spawner = opts.spawner || new Vec3(121, 63, 151)
  const pos = opts.pos || new Vec3(117.5, 62, 150.5)

  const mod = loadModuleWithMocks('daemon/src/blaze-melee.ts', {
    './game-clock': {
      now: () => nowMs,
      setTimeout: (fn: any) => { fn(); return 0 },
      clearTimeout () {}
    },
    './movement': {
      sleep: async (ms: number) => {
        nowMs += opts.stepMs ?? Math.max(ms, 500)
        ticks++
        if (ticks >= (opts.maxTicks ?? 14)) ctl.aborted = true
      },
      xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
    },
    './items': { countOf: () => 0, bestWeapon: () => ({ name: 'iron_sword' }) },
    './blaze/targets': { OTHER_FOES: new Set() },
    './blaze/camp/moves': { campShoot: async (_state: any, target: any) => { opts.onRanged?.(target); return { shot: true } } },
    './perception/eyes': { knownEntities: () => [] },
    './perception/senses': {
      heard: () => opts.heardBlaze ? [opts.heardBlaze] : [],
      hearPoint: (_b: any, h: any) => h ? new Vec3(h.x, h.y, h.z) : null
    },
    './pvp': { cooldownMs: () => 625 },
    './walkable': { standable: () => true },
    './combat': { makeShield: () => ({ stats: { worn: false }, raise: async () => {}, report: () => ({}), watch () {} }) },
    './actions': { eat: async () => { opts.eat?.(bot) } },
    './pick': { canHit: () => true, aim: () => ({ point: new Vec3(119, 63, 150) }), eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) },
    './build': {
      towerUp: async () => { opts.onTower?.(); return { ok: true, placed: 2 } },
      placeBlockAt: async () => ({ ok: true })
    },
    './blaze/cover': {
      coverCell: () => null,
      exposure: () => ({ n: 0, w: 0 })
    },
    './blaze/radar': { floorBelow: () => true },
    './blaze': {
      boxRest: async () => opts.boxRest?.(bot) || { rested: false },
      makeRadar: () => ({
        charged: () => !!opts.charged,
        quietFor: () => opts.charged ? 800 : 9000,
        incoming: () => [],
        stop () {},
        stats: { balls: 0, offMax: 0, offN: 0, offSum: 0, lagN: 0, lagSum: 0 }
      }),
      fightMoves: () => ({ maxDropDown: 2, canDig: false, digCost: 1, allow1by1towers: false, scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => !!opts.fireproof,
      liveBlazes: () => opts.blazes || [],
      seesMe: (_bot: any, e: any) => typeof opts.seesMe === 'function' ? opts.seesMe(e) : !!opts.seesMe,
      reachTo: (b: any, e: any) => e.position.distanceTo(b.entity.position),
      blazeEye: (e: any) => e.position.offset(0, 1.4, 0),
      droppedRods: () => 0,
      drinkable: () => false,
      frSpendOk: () => false,
      sweepRisk: () => false,
      floorUnder: (_b: any, p: any) => p.floored(),
      visibleSpawner: () => spawner
    }
  })

  const bot: any = {
    health: opts.hp ?? 18,
    food: opts.food ?? 20,
    heldItem: { name: 'iron_sword' },
    entity: { position: pos.clone(), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false, isOnFire: !!opts.burning },
    entities: Object.fromEntries((opts.others || []).map(e => [e.id, e])),
    registry: { blocksByName: { spawner: { id: 52 } } },
    inventory: { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: opts.blocks ?? 32 }, { name: 'cooked_mutton', count: 6 },
      ...(opts.allowRanged ? [{ name: 'bow', count: 1 }, { name: 'spectral_arrow', count: 64 }] : [])] },
    blockAt: (p: any) => {
      const f = p.floored ? p.floored() : p
      return f.y < Math.floor(pos.y)
        ? { name: 'nether_bricks', boundingBox: 'block', position: f }
        : { name: 'air', boundingBox: 'empty', position: f }
    },
    lookAt: async () => {},
    look: async () => {},
    attack: () => {},
    equip: async () => {},
    setControlState (ctrl: string, on: boolean) {
      if (ctrl === 'back' && on) { backsteps++; bot.entity.position.x -= opts.backMove || 0 }
    },
    clearControlStates () {},
    on () {},
    removeListener () {},
    pathfinder: {
      movements: { scafoldingBlocks: [] },
      isMoving: () => false,
      setMovements (m: any) { bot.pathfinder.movements = m },
      setGoal () { opts.onSteer?.(phases[phases.length - 1] || '') }
    }
  }

  return {
    run: () => mod.meleeCamp({ bot }, ctl, {
      spawner,
      want: 7,
      allowRanged: opts.allowRanged,
      deadline: 900_000,
      dead: new Set(),
      setPhase: (ph: string) => phases.push(ph)
    }),
    phases,
    getBacksteps: () => backsteps
  }
}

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

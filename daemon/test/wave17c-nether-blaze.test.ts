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
import { fireToPunch } from '../src/fire-punch'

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

function makeHarness (opts: {
  hp?: number,
  food?: number,
  items?: Array<{ name: string, count: number }>,
  blazes?: any[],
  charged?: boolean,
  seesMe?: boolean,
  droppedRods?: number,
  stepMs?: number,
  maxTicks?: number
}) {
  let nowMs = 100_000
  let ticks = 0
  let pitCalls = 0
  let eatCalls = 0
  let collectCalls = 0
  let jumps = 0
  let backsteps = 0
  const ctl = { aborted: false }
  const spawner = new Vec3(121, 63, 151)
  const pos = new Vec3(117.5, 62, 150.5)

  const mod = loadModuleWithMocks('daemon/src/blaze-melee.ts', {
    './game-clock': { now: () => nowMs, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
    './movement': {
      sleep: async (ms: number) => {
        nowMs += opts.stepMs ?? Math.max(ms, 200)
        ticks++
        if (ticks >= (opts.maxTicks ?? 12)) ctl.aborted = true
      },
      xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
    },
    './items': { countOf: () => 0, bestWeapon: () => ({ name: 'iron_sword' }) },
    './blaze/targets': { OTHER_FOES: new Set() },
    './blaze/hold/survive': require('../src/blaze/hold/survive'),
    './perception/eyes': { knownEntities: () => [] },
    './perception/senses': { heard: () => [], hearPoint: () => null },
    './pvp': { cooldownMs: () => 625 },
    './walkable': { standable: () => true },
    './combat': { makeShield: () => ({ stats: { worn: false }, raise: async () => {}, report: () => ({}), watch () {} }) },
    './actions': { eat: async () => { eatCalls++ } },
    './pick': { canHit: () => true, aim: () => ({ point: new Vec3(119, 63, 150) }), eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0) },
    './build': { towerUp: async () => ({ ok: true, placed: 3 }), placeBlockAt: async () => ({ ok: true }) },
    './sealed': { digCell: async () => 'ok' },
    './blaze/cover': { coverCell: () => null, exposure: () => ({ n: 0, w: 0 }) },
    './blaze/radar': { floorBelow: () => true },
    './blaze': {
      makeRadar: () => ({
        charged: () => !!opts.charged,
        quietFor: () => opts.charged ? 800 : 9000,
        incoming: () => [],
        stop () {},
        stats: { balls: 0, offMax: 0, offN: 0, offSum: 0, lagN: 0, lagSum: 0 }
      }),
      fightMoves: () => ({ maxDropDown: 2, canDig: false, digCost: 1, allow1by1towers: false, scafoldingBlocks: [], blocksCantBreak: new Set() }),
      hasEffect: () => false,
      liveBlazes: () => opts.blazes || [],
      seesMe: () => !!opts.seesMe,
      reachTo: (b: any, e: any) => e.position.distanceTo(b.entity.position),
      blazeEye: (e: any) => e.position.offset(0, 1.4, 0),
      droppedRods: () => opts.droppedRods ?? 0,
      collectRods: async () => { collectCalls++ },
      digInNear: async () => { pitCalls++; return { ok: true, sealed: true, depth: 3 } },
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
    entity: { position: pos.clone(), onGround: true, velocity: new Vec3(0, 0, 0), isInWater: false },
    entities: {},
    registry: { blocksByName: { spawner: { id: 52 } } },
    inventory: { items: () => opts.items ?? [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }] },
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
      if (ctrl === 'jump' && on) jumps++
      if (ctrl === 'back' && on) backsteps++
    },
    clearControlStates () {},
    on () {},
    removeListener () {},
    pathfinder: {
      movements: { scafoldingBlocks: [] },
      isMoving: () => false,
      setMovements (m: any) { bot.pathfinder.movements = m },
      setGoal () {}
    }
  }

  return {
    bot,
    run: () => mod.meleeCamp({ bot }, ctl, { spawner, want: 7, deadline: 900_000, dead: new Set() }),
    stats: () => ({ pitCalls, eatCalls, collectCalls, jumps, backsteps })
  }
}

test('W127/s24: leave persistent fire before trying to rest or leaving the fight at low HP', async () => {
  const { bot, run } = makeHarness({ hp: 8, food: 17, maxTicks: 3 })
  bot.registry.blocksByName.lava = { id: 27 }
  const feet = bot.entity.position.floored()
  const blockAt = bot.blockAt
  bot.blockAt = p => {
    const q = p.floored()
    if (q.equals(feet)) return { ...blockAt(q), name: 'fire' }
    if (q.equals(feet.offset(1, -1, 0))) return { name: 'air', boundingBox: 'empty' }
    return blockAt(q)
  }
  assert.ok(fireToPunch(bot))
  const moves = []
  bot.pathfinder.setGoal = goal => {
    if (!goal) return
    moves.push([goal.x, goal.y, goal.z, fireToPunch(bot)])
    bot.entity.position = new Vec3(goal.x + .5, goal.y, goal.z + .5)
  }
  const result = await run()
  assert.deepEqual(moves, [[feet.x - 1, feet.y, feet.z, null]])
  assert.ok(fireToPunch(bot), 'resume extinguishing once off the fire')
  assert.equal(result.bail, true)
})

// ---------------------------------------------------------------------------
// 1. W17C-1: Zero-food pit & eat anti-loop (fixes slot-4 40+ pits / 275s eat loop)
// ---------------------------------------------------------------------------
test('W17C-1: meleeCamp with 0 food & food=14 & hp=8 does NOT dig empty healing pits or spin in actions.eat()', async () => {
  const h = makeHarness({
    hp: 8,
    food: 14,
    items: [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }], // 0 food!
    blazes: []
  })
  await h.run()
  const s = h.stats()
  assert.equal(s.pitCalls, 0, 'must NOT dig a healing pit when food < 18 and 0 food in inventory')
  assert.equal(s.eatCalls, 0, 'must NOT loop actions.eat() with 0 food in inventory')
})

test('W17C-1b: meleeCamp throttles pitOffUntil for 30s when a pit heals 0 HP', async () => {
  const h = makeHarness({
    hp: 8,
    food: 19, // >= 18 so pit starts once, but mock doesn't regen hp (hp1 === 8)
    items: [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }],
    blazes: [],
    stepMs: 200,
    maxTicks: 10
  })
  await h.run()
  assert.equal(h.stats().pitCalls, 1, '0-heal pit must set 30s pitOffUntil instead of digging 40 pits in a row')
})

// ---------------------------------------------------------------------------
// 2. W17C-2: Safe rod pickup without FR (fixes slot-3 burning to death in сбор)
// ---------------------------------------------------------------------------
test('W17C-2: meleeCamp without FR skips collectRods when hp < 11 or under charged blaze fireball (<2s)', async () => {
  const hLowHp = makeHarness({ hp: 9, food: 14, blazes: [], droppedRods: 2 })
  await hLowHp.run()
  assert.equal(hLowHp.stats().collectCalls, 0, 'must NOT chase dropped rods without FR at hp=9')

  const hCharged = makeHarness({
    hp: 18,
    food: 20,
    blazes: [{ id: 1, name: 'blaze', position: new Vec3(124, 62, 150.5) }],
    charged: true,
    seesMe: true,
    droppedRods: 2
  })
  await hCharged.run()
  assert.equal(hCharged.stats().collectCalls, 0, 'must NOT enter collectRods while a visible blaze is charged (<2s)')
})

// ---------------------------------------------------------------------------
// 3. W17C-3: No crit-jumping in melee range (<2.3 bl.) without FR + immediate backstep
// ---------------------------------------------------------------------------
test('W17C-3: meleeCamp without FR avoids crit-jump when blaze is <2.3 bl. and backsteps immediately', async () => {
  const h = makeHarness({
    hp: 12,
    food: 20,
    blazes: [{ id: 5, name: 'blaze', position: new Vec3(119.3, 62, 150.5) }], // dist = 1.8 bl.
    charged: false,
    seesMe: true,
    stepMs: 100,
    maxTicks: 12
  })
  await h.run()
  const s = h.stats()
  assert.equal(s.jumps, 0, 'must NOT crit-jump when unarmored/no-FR blaze is within 2.3 bl.')
  assert.equal(s.backsteps >= 1, true, 'must backstep out of d<2 melee strike zone')
})

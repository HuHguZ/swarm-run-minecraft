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

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : local(id), mod, full, path.dirname(full))
  return mod.exports
}

// ---------------------------------------------------------------------------
// 1. W10-1a: fortress/legs.ts legTo prefers guarded open walking FIRST on
//    open Nether terrain even when pickBudget >= 260 (fixing Slot 1's 781
//    netherrack blind-tunneling), falling back to closedBore on threats or walls
// ---------------------------------------------------------------------------
test('W129/s2: after barter a nearby piglin changes the detour before open digging, even in gold', async () => {
  const calls = []
  let nearby = true, walk = true, reveal = false, danger = false
  const bot = {
    entity: { position: new Vec3(137.5, 44, 8.5) }, inventory: { items: () => [{ name: 'ender_pearl', count: 14 }] },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' })
  }
  const session = { bot, journal: { state: { places: { 'бастион (ад)': { x: 99, y: 55, z: 32 } } } } }
  const mod = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
    '../game-clock': { now: () => 0, setTimeout: fn => fn() },
    '../movement': {},
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
    './look': { log () {}, bastionNear: () => true, openDirections: () => [] },
    '../nether': {
      guarded: async () => { calls.push('walk'); nearby = reveal; return { ok: walk } },
      bore: async () => { calls.push('open bore'); return { ok: false, moved: 7, dug: 21, why: 'клетка после шага изменилась — нужен новый обзор' } }
    },
    '../nether-cover': {
      piglinsNearHonest: () => nearby, mouthThreat: () => danger ? { name: 'piglin' } : null,
      closedBore: async (_s, _c, target) => {
        calls.push(target)
        if (danger) bot.entity.position.set(128, 40, -3)
        return { ok: !danger, moved: 11, dug: 21, danger: danger ? 'piglin' : null }
      }
    },
    '../bastion/take-gold-block': { goldWorn: () => true },
    '../perception/eyes': { entities: () => [] },
    '../perception/senses': { heard: () => [] },
    '../tunnel': { lowUses: () => 500, pickBudget: () => ({ total: 1415 }), restockPicks: async () => 0 }
  })
  const old = process.env.ND_BLZ_BASTION_DETOUR
  process.env.ND_BLZ_BASTION_DETOUR = '1'
  try {
    const leg = () => mod.legTo(session, { aborted: false }, 121, 7, 60000)
    await leg()
    assert.deepEqual(calls, [{ x: 127, z: -4 }])
    calls.length = 0; nearby = false
    await leg()
    assert.deepEqual(calls, ['walk'])
    calls.length = 0; walk = false; reveal = true
    await leg()
    assert.deepEqual(calls, ['walk', { x: 127, z: -4 }])
    calls.length = 0; danger = true
    assert.equal((await leg()).ok, false, 'a new opening with a hostile mob needs reassessment even after 11 steps')
    assert.equal(calls.length, 1)
  } finally {
    if (old === undefined) delete process.env.ND_BLZ_BASTION_DETOUR
    else process.env.ND_BLZ_BASTION_DETOUR = old
  }
})

test('W10-1a: legTo walks open Nether terrain first even with pickBudget >= 260, and falls back to closedBore on threats/walls/opt-out', async () => {
  const calls: string[] = []
  let seen: any[] = []
  let heardList: any[] = []
  let openRays = Array.from({ length: 8 }, (_, k) => ({ k, clear: 24 }))
  let walkOk = true
  let picks = 500

  const mod = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
    '../game-clock': { now: () => 0, setTimeout: (fn: any) => fn() },
    '../movement': { travelXZ: async () => ({ ok: walkOk }), gotoPath: async () => ({ ok: walkOk }) },
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
    './look': {
      log () {},
      bastionNear: () => false,
      openDirections: () => openRays
    },
    '../nether': {
      guarded: async () => { calls.push('walk'); return walkOk ? { ok: true } : { ok: false, error: 'blocked by ridge' } },
      bore: async () => { calls.push('bore'); return { ok: true, moved: 16, dug: 32 } }
    },
    '../nether-cover': {
      closedBore: async () => { calls.push('cover'); return { ok: true, moved: 16, dug: 32 } }
    },
    '../bastion/take-gold-block': { goldWorn: () => false, armGold: async () => false },
    '../perception/eyes': { entities: () => seen },
    '../perception/senses': { heard: () => heardList },
    '../perception': { biomeName: () => 'nether_wastes' },
    '../tunnel': { lowUses: () => picks, pickBudget: () => ({ total: picks }), makeToolFilter: () => () => true, restockPicks: async () => 0 }
  })

  const session: any = {
    bot: {
      entity: { position: new Vec3(60, 64, -25) },
      inventory: { items: () => [] },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    },
    journal: { state: {} }
  }

  const oldOpen = process.env.ND_GRAPH2_OPEN_WALK
  const oldBlz = process.env.ND_BLZ_WALK_LEGS
  delete process.env.ND_GRAPH2_OPEN_WALK
  process.env.ND_BLZ_WALK_LEGS = '1'
  try {
    // 1) Open Nether cavern, pickBudget=500 (>=260!), no threats -> guarded open walk FIRST!
    calls.length = 0; seen = []; heardList = []; walkOk = true
    openRays = Array.from({ length: 8 }, (_, k) => ({ k, clear: 24 }))
    await mod.legTo(session, { aborted: false }, 76, -25, 60000)
    assert.deepEqual(calls, ['walk'], 'open Nether terrain must walk open first even at pickBudget >= 260')

    // 2) Piglin spotted within 24 blocks -> immediately uses closedBore
    calls.length = 0; seen = [{ seen: true, name: 'piglin', dist: 14 }]
    await mod.legTo(session, { aborted: false }, 76, -25, 60000)
    assert.deepEqual(calls, ['cover'], 'visible piglin must switch to closedBore')

    // 3) Ghast spotted (or heard close) while unarmored -> switches to closedBore even when ND_BLZ_WALK_LEGS=1
    calls.length = 0; seen = [{ seen: true, name: 'ghast', dist: 32 }]
    await mod.legTo(session, { aborted: false }, 76, -25, 60000)
    assert.deepEqual(calls, ['cover'], 'visible ghast while unarmored must switch to closedBore')

    calls.length = 0; seen = []; heardList = [{ who: 'ghast', band: 'близко' }]
    await mod.legTo(session, { aborted: false }, 76, -25, 60000)
    assert.deepEqual(calls, ['cover'], 'close heard ghast while unarmored must switch to closedBore')

    // 4) Open walk blocked by solid ridge/cliff -> falls back to closedBore
    calls.length = 0; seen = []; heardList = []; walkOk = false
    await mod.legTo(session, { aborted: false }, 76, -25, 60000)
    assert.deepEqual(calls, ['walk', 'cover'], 'failed open walk while unarmored must fall back to closedBore')

    // 5) Enclosed inside solid netherrack (<3 open rays >= 8) -> goes straight to closedBore
    calls.length = 0; walkOk = true
    openRays = Array.from({ length: 8 }, (_, k) => ({ k, clear: k === 0 ? 5 : 1 }))
    await mod.legTo(session, { aborted: false }, 76, -25, 60000)
    assert.deepEqual(calls, ['cover'], 'enclosed netherrack must use closedBore')

    // 6) Explicit opt-out ND_GRAPH2_OPEN_WALK=0 -> preserves closedBore even in open terrain
    calls.length = 0; openRays = Array.from({ length: 8 }, (_, k) => ({ k, clear: 24 }))
    process.env.ND_GRAPH2_OPEN_WALK = '0'
    await mod.legTo(session, { aborted: false }, 76, -25, 60000)
    assert.deepEqual(calls, ['cover'], 'ND_GRAPH2_OPEN_WALK=0 must preserve closedBore')
  } finally {
    if (oldOpen === undefined) delete process.env.ND_GRAPH2_OPEN_WALK
    else process.env.ND_GRAPH2_OPEN_WALK = oldOpen
    if (oldBlz === undefined) delete process.env.ND_BLZ_WALK_LEGS
    else process.env.ND_BLZ_WALK_LEGS = oldBlz
  }
})

test('W10-1a: goldOnTheWay mines visible nether_gold_ore while walking open Nether terrain when no piglins are around', async () => {
  let mined = false
  const mod = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
    '../game-clock': { now: () => 1000, setTimeout: (fn: any) => fn() },
    '../movement': { travelXZ: async () => ({ ok: true }), gotoPath: async () => ({ ok: true }) },
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
    './look': {
      log () {},
      bastionNear: () => false,
      openDirections: () => Array.from({ length: 8 }, (_, k) => ({ k, clear: 20 }))
    },
    '../bastion/take-gold-block': { goldWorn: () => false, armGold: async () => true },
    '../sight': { visibleOf: () => [{ position: new Vec3(62, 64, -25) }] },
    '../perception/eyes': { entities: () => [] },
    '../perception/senses': { heard: () => [] },
    '../actions': {
      mine: async (_s: any, _c: any, opts: any) => {
        mined = true
        assert.equal(opts.avoidPiglinAggro, true)
        return { dug: 1 }
      }
    }
  })

  const bot: any = {
    entity: { position: new Vec3(60, 64, -25) },
    inventory: { items: () => [{ name: 'gold_nugget', count: 32 }] },
    registry: { blocksByName: { nether_gold_ore: { id: 15 }, gilded_blackstone: { id: 16 } } },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' })
  }
  const oldCover = process.env.ND_NE_COVER
  const oldOpen = process.env.ND_GRAPH2_OPEN_WALK
  delete process.env.ND_NE_COVER
  delete process.env.ND_GRAPH2_OPEN_WALK
  try {
    await mod.goldOnTheWay({ bot }, { aborted: false })
    assert.equal(mined, true, 'goldOnTheWay must mine safe visible ore while walking open Nether terrain')
  } finally {
    if (oldCover === undefined) delete process.env.ND_NE_COVER
    else process.env.ND_NE_COVER = oldCover
    if (oldOpen === undefined) delete process.env.ND_GRAPH2_OPEN_WALK
    else process.env.ND_GRAPH2_OPEN_WALK = oldOpen
  }
})

// ---------------------------------------------------------------------------
// 2. W10-1b: portal enter climbs 21 blocks UP from Slot 1's (27,47,-40)
//    to portal (26,68,-41) via covered 2x2 stairs AND open-cavern pillar-up
// ---------------------------------------------------------------------------
test('W10-1b: portal enter climbs 21 blocks up from Slot 1 (27,47,-40) to portal (26,68,-41) through solid netherrack stairs', async () => {
  const { enter } = require('../src/nether/enter')
  const digMod = require('../src/nether/dig')
  const walkMod = require('../src/nether/walk')
  const tools = require('../src/tools')
  const buildMod = require('../src/build')

  const origWalkNear = digMod.walkNear
  const origWalkToward = walkMod.walkToward
  const origBestFor = tools.bestFor
  const origEquipFastest = tools.equipFastest
  const origPlaceBlockAt = buildMod.placeBlockAt

  const blocks = new Map<string, { name: string; boundingBox: 'block' | 'empty'; hardness: number; diggable: boolean; getProperties?: () => any }>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  const setBlock = (x: number, y: number, z: number, name: string, bb: 'block' | 'empty' = 'block', hardness = 0.4, props?: any) => {
    blocks.set(k(x, y, z), {
      name, boundingBox: bb, hardness, diggable: name !== 'obsidian' && name !== 'bedrock',
      ...(props ? { getProperties: () => props } : {})
    })
  }

  // Solid netherrack mountain from y=46..67 around x=24..29, z=-43..-38; open air at y=68..72
  for (let x = 24; x <= 29; x++) {
    for (let z = -43; z <= -38; z++) {
      for (let y = 46; y <= 67; y++) setBlock(x, y, z, 'netherrack', 'block', 0.4)
      for (let y = 68; y <= 72; y++) setBlock(x, y, z, 'air', 'empty', 0)
    }
  }
  // Small starting pocket at (27,47..48,-40)
  setBlock(27, 47, -40, 'air', 'empty', 0)
  setBlock(27, 48, -40, 'air', 'empty', 0)

  // Lit Nether portal at x∈{26,27}, y∈{68,69,70}, z=-42 (doorway at (26,68,-41))
  for (const x of [26, 27]) {
    setBlock(x, 67, -42, 'obsidian', 'block', 50)
    setBlock(x, 71, -42, 'obsidian', 'block', 50)
    for (const y of [68, 69, 70]) setBlock(x, y, -42, 'nether_portal', 'empty', -1, { axis: 'x' })
  }
  for (const y of [68, 69, 70]) {
    setBlock(25, y, -42, 'obsidian', 'block', 50)
    setBlock(28, y, -42, 'obsidian', 'block', 50)
  }

  const readBlock = (p: any) => {
    const f = p.floored()
    const b = blocks.get(k(f.x, f.y, f.z)) || { name: 'air', boundingBox: 'empty', hardness: 0, diggable: true }
    return { ...b, position: f }
  }

  let yaw = 0
  let jumpHeld = false
  let dug = 0
  const session: any = {
    worldChange: { seq: 0, from: 'overworld', to: 'the_nether', ready: true, ms: 10 },
    mcData: { blocksByName: { nether_portal: { id: 90 }, obsidian: { id: 49 }, lava: { id: 10 } } },
    journal: {
      state: { places: { 'портал (ад)': { x: 26, y: 68, z: -41, dimension: 'the_nether', axis: 'x', lit: true } } },
      patch (fn: any) { fn(this.state) },
      append () {}
    }
  }
  const bot: any = {
    health: 20, food: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(27.5, 47, -39.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0 },
    entities: {},
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'netherrack', count: 64 }] },
    blockAt: (p: any) => readBlock(p),
    findBlocks: ({ matching, maxDistance }: any) => {
      if (matching?.includes(90) && bot.game.dimension === 'the_nether') {
        const res: any[] = []
        for (const x of [26, 27]) {
          for (const y of [68, 69, 70]) {
            const p = new Vec3(x, y, -42)
            if (p.distanceTo(bot.entity.position) <= (maxDistance || 16)) res.push(p)
          }
        }
        return res
      }
      return []
    },
    look: async (newYaw: number) => { yaw = newYaw; bot.entity.yaw = newYaw },
    lookAt: async (target: any) => {
      const dx = target.x - bot.entity.position.x
      const dz = target.z - bot.entity.position.z
      yaw = Math.atan2(-dx, -dz)
      bot.entity.yaw = yaw
    },
    dig: async (b: any) => {
      dug++
      setBlock(b.position.x, b.position.y, b.position.z, 'air', 'empty', 0)
    },
    setControlState: (name: string, val: boolean) => {
      if (name === 'jump') { jumpHeld = val; return }
      if (name === 'forward' && val) {
        const sx = -Math.sin(yaw) * 0.22
        const sz = -Math.cos(yaw) * 0.22
        const nx = bot.entity.position.x + sx
        const nz = bot.entity.position.z + sz
        let ny = bot.entity.position.y
        const fx = Math.floor(nx), fz = Math.floor(nz), fy = Math.floor(ny + 1e-6)
        if (jumpHeld && readBlock(new Vec3(fx, fy, fz)).boundingBox === 'block' && readBlock(new Vec3(fx, fy + 1, fz)).boundingBox === 'empty') {
          ny = fy + 1
        }
        if (readBlock(new Vec3(fx, Math.floor(ny + 1e-6), fz)).boundingBox === 'empty') {
          bot.entity.position = new Vec3(nx, ny, nz)
          while (readBlock(new Vec3(Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y + 1e-6) - 1, Math.floor(bot.entity.position.z))).boundingBox === 'empty' && bot.entity.position.y > 46) {
            bot.entity.position = bot.entity.position.offset(0, -1, 0)
          }
          bot.entity.onGround = true
        }
        if (readBlock(bot.entity.position.floored()).name === 'nether_portal' && bot.game.dimension === 'the_nether') {
          bot.game.dimension = 'overworld'
          bot.entity.position = new Vec3(10.5, 64, 10.5)
          session.worldChange = { seq: 1, from: 'the_nether', to: 'overworld', ready: true, ms: 10 }
        }
      }
    },
    clearControlStates: () => { jumpHeld = false },
    pathfinder: { setGoal () {} }
  }
  session.bot = bot

  digMod.walkNear = async () => ({ ok: false, error: 'no path up 21 blocks' })
  walkMod.walkToward = async () => ({ ok: false, error: 'время вышло' })
  tools.bestFor = () => ({ ms: 200, tool: { name: 'iron_pickaxe' } })
  tools.equipFastest = async () => {}
  buildMod.placeBlockAt = async (_b: any, pos: any, opts: any) => {
    setBlock(pos.x, pos.y, pos.z, opts?.item || 'netherrack', 'block', 0.4)
    const bf = bot.entity.position.floored()
    if (jumpHeld && pos.x === bf.x && pos.y === bf.y && pos.z === bf.z) {
      bot.entity.position = new Vec3(bf.x + 0.5, bf.y + 1, bf.z + 0.5)
      bot.entity.onGround = true
    }
    return { ok: true }
  }

  try {
    const res = await enter(session, { aborted: false, onAbort: [] }, { mode: 'enter', timeoutSeconds: 90 })
    assert.equal(res.went, true, `expected 21-block vertical ascent to portal to succeed, got: ${JSON.stringify(res)}`)
    assert.ok(dug >= 20, `expected stair digging up through netherrack (dug=${dug})`)
  } finally {
    digMod.walkNear = origWalkNear
    walkMod.walkToward = origWalkToward
    tools.bestFor = origBestFor
    tools.equipFastest = origEquipFastest
    buildMod.placeBlockAt = origPlaceBlockAt
  }
})

test('W10-1b: portal enter pillars up 21 blocks in an open cavern under overhanging portal (27,47,-40) -> (26,68,-41)', async () => {
  const { enter } = require('../src/nether/enter')
  const digMod = require('../src/nether/dig')
  const walkMod = require('../src/nether/walk')
  const tools = require('../src/tools')
  const buildMod = require('../src/build')

  const origWalkNear = digMod.walkNear
  const origWalkToward = walkMod.walkToward
  const origBestFor = tools.bestFor
  const origEquipFastest = tools.equipFastest
  const origPlaceBlockAt = buildMod.placeBlockAt

  const blocks = new Map<string, { name: string; boundingBox: 'block' | 'empty'; hardness: number; diggable: boolean; getProperties?: () => any }>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  const setBlock = (x: number, y: number, z: number, name: string, bb: 'block' | 'empty' = 'block', hardness = 0.4, props?: any) => {
    blocks.set(k(x, y, z), {
      name, boundingBox: bb, hardness, diggable: name !== 'obsidian' && name !== 'bedrock',
      ...(props ? { getProperties: () => props } : {})
    })
  }

  // Open cavern from y=47..72 with floor only at y=46, and overhanging portal shelf at y=67 around (26..27, 67, -42..-41)
  for (let x = 24; x <= 29; x++) {
    for (let z = -43; z <= -38; z++) {
      setBlock(x, 46, z, 'netherrack', 'block', 0.4)
      for (let y = 47; y <= 72; y++) setBlock(x, y, z, 'air', 'empty', 0)
    }
  }
  for (const x of [26, 27]) {
    setBlock(x, 67, -41, 'netherrack', 'block', 0.4)
    setBlock(x, 67, -42, 'obsidian', 'block', 50)
    setBlock(x, 71, -42, 'obsidian', 'block', 50)
    for (const y of [68, 69, 70]) setBlock(x, y, -42, 'nether_portal', 'empty', -1, { axis: 'x' })
  }
  for (const y of [68, 69, 70]) {
    setBlock(25, y, -42, 'obsidian', 'block', 50)
    setBlock(28, y, -42, 'obsidian', 'block', 50)
  }

  const readBlock = (p: any) => {
    const f = p.floored()
    const b = blocks.get(k(f.x, f.y, f.z)) || { name: 'air', boundingBox: 'empty', hardness: 0, diggable: true }
    return { ...b, position: f }
  }
  const hasSolidNeighbor = (p: any) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
    .some(([dx, dy, dz]) => readBlock(p.offset(dx, dy, dz)).boundingBox === 'block')

  let yaw = 0
  let jumpHeld = false
  let pillarPlacements = 0
  const session: any = {
    worldChange: { seq: 0, from: 'overworld', to: 'the_nether', ready: true, ms: 10 },
    mcData: { blocksByName: { nether_portal: { id: 90 }, obsidian: { id: 49 }, lava: { id: 10 } } },
    journal: {
      state: { places: { 'портал (ад)': { x: 26, y: 68, z: -41, dimension: 'the_nether', axis: 'x', lit: true } } },
      patch (fn: any) { fn(this.state) },
      append () {}
    }
  }
  const bot: any = {
    health: 20, food: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(27.5, 47, -39.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0 },
    entities: {},
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'netherrack', count: 64 }] },
    blockAt: (p: any) => readBlock(p),
    findBlocks: ({ matching, maxDistance }: any) => {
      if (matching?.includes(90) && bot.game.dimension === 'the_nether') {
        const res: any[] = []
        for (const x of [26, 27]) {
          for (const y of [68, 69, 70]) {
            const p = new Vec3(x, y, -42)
            if (p.distanceTo(bot.entity.position) <= (maxDistance || 16)) res.push(p)
          }
        }
        return res
      }
      return []
    },
    look: async (newYaw: number) => { yaw = newYaw; bot.entity.yaw = newYaw },
    lookAt: async (target: any) => {
      const dx = target.x - bot.entity.position.x
      const dz = target.z - bot.entity.position.z
      yaw = Math.atan2(-dx, -dz)
      bot.entity.yaw = yaw
    },
    dig: async (b: any) => { setBlock(b.position.x, b.position.y, b.position.z, 'air', 'empty', 0) },
    setControlState: (name: string, val: boolean) => {
      if (name === 'jump') { jumpHeld = val; return }
      if (name === 'forward' && val) {
        const sx = -Math.sin(yaw) * 0.22
        const sz = -Math.cos(yaw) * 0.22
        const nx = bot.entity.position.x + sx
        const nz = bot.entity.position.z + sz
        let ny = bot.entity.position.y
        const fx = Math.floor(nx), fz = Math.floor(nz), fy = Math.floor(ny + 1e-6)
        if (jumpHeld && readBlock(new Vec3(fx, fy, fz)).boundingBox === 'block' && readBlock(new Vec3(fx, fy + 1, fz)).boundingBox === 'empty') {
          ny = fy + 1
        }
        if (readBlock(new Vec3(fx, Math.floor(ny + 1e-6), fz)).boundingBox === 'empty') {
          bot.entity.position = new Vec3(nx, ny, nz)
          while (readBlock(new Vec3(Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y + 1e-6) - 1, Math.floor(bot.entity.position.z))).boundingBox === 'empty' && bot.entity.position.y > 46) {
            bot.entity.position = bot.entity.position.offset(0, -1, 0)
          }
          bot.entity.onGround = true
        }
        if (readBlock(bot.entity.position.floored()).name === 'nether_portal' && bot.game.dimension === 'the_nether') {
          bot.game.dimension = 'overworld'
          bot.entity.position = new Vec3(10.5, 64, 10.5)
          session.worldChange = { seq: 1, from: 'the_nether', to: 'overworld', ready: true, ms: 10 }
        }
      }
    },
    clearControlStates: () => { jumpHeld = false },
    pathfinder: { setGoal () {} }
  }
  session.bot = bot

  digMod.walkNear = async () => ({ ok: false, error: 'no path up open cavern' })
  walkMod.walkToward = async () => ({ ok: false, error: 'время вышло' })
  tools.bestFor = () => ({ ms: 200, tool: { name: 'iron_pickaxe' } })
  tools.equipFastest = async () => {}
  buildMod.placeBlockAt = async (_b: any, pos: any, opts: any) => {
    // Realistic honest physics: only allow placement against an adjacent solid block!
    if (!hasSolidNeighbor(pos)) return { ok: false, reason: 'no support face' }
    setBlock(pos.x, pos.y, pos.z, opts?.item || 'netherrack', 'block', 0.4)
    // If jumping and placing directly at bot's feet cell -> lift bot onto the new pillar block
    const bf = bot.entity.position.floored()
    if (jumpHeld && pos.x === bf.x && pos.y === bf.y && pos.z === bf.z) {
      pillarPlacements++
      bot.entity.position = new Vec3(bf.x + 0.5, bf.y + 1, bf.z + 0.5)
      bot.entity.onGround = true
    }
    return { ok: true }
  }

  try {
    const res = await enter(session, { aborted: false, onAbort: [] }, { mode: 'enter', timeoutSeconds: 90 })
    assert.equal(res.went, true, `expected open-cavern 21-block pillar-up to portal to succeed, got: ${JSON.stringify(res)}`)
    assert.ok(pillarPlacements >= 15, `expected honest pillar-up placements under overhanging portal (pillarPlacements=${pillarPlacements})`)
  } finally {
    digMod.walkNear = origWalkNear
    walkMod.walkToward = origWalkToward
    tools.bestFor = origBestFor
    tools.equipFastest = origEquipFastest
    buildMod.placeBlockAt = origPlaceBlockAt
  }
})

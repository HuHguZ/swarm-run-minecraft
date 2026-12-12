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
import { campaignVm } from './campaign-source'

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
// 1. W9-1a(1): loopNetherThreat NEVER freezes in passive wait {seconds:1}
//    when unarmored (!goldOn()) or low HP (<=12) — Slot 1 & Slot 4 deaths!
// ---------------------------------------------------------------------------
test('W9-1a: loopNetherThreat immediately calls ne_burrow (not passive wait 1s) on Slot 4 Piglin ambush (hp=6, !goldOn(), BlockOff)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 6, food: 20, pos: { x: 54, y: 79, z: 14 },
      armor: {},
      tactics: { threatLevel: 2, active: true, action: 'BlockOff' },
      inventory: { netherrack: 360, stone_pickaxe: 3, stone_sword: 1, gold_nugget: 35 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 1, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 260,
      fight: { order: [{ name: 'piglin', dist: 4 }] } };
    known.portal = { x: 0, y: 64, z: 0 };
    known.netherPortal = { x: 17, y: 62, z: 11 };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'ne_burrow') return { status: 'done', detail: { ok: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopNetherThreat };
  `, { globals: { testCalls: calls } })

  const loop: any = {
    fails: new Map(), failureKey: (k: string) => k, cooling: () => false,
    netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 20
  }
  await ctx.module.exports.loopNetherThreat(loop)
  assert.ok(calls.some(c => c.method === 'ne_burrow'), `must burrow on first unarmored/low-hp Nether threat, got: ${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.method === 'wait'), false, `must NOT freeze in passive wait {seconds:1}, got: ${JSON.stringify(calls)}`)
})

test('W9-1a: loopNetherThreat falls back to fight (Slot 1: hp=20 armed vs Piglin) or flee (Slot 4: hp=6) when ne_burrow is unavailable/fails', async () => {
  // Slot 1: hp=20, unarmored, armed, Piglin nearby, no soft seal blocks -> fight (never wait 1s)
  const calls1: Array<{ method: string; params: any }> = []
  const ctx1 = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 3, y: 33, z: 47 },
      armor: {},
      tactics: { threatLevel: 2, active: false, action: 'CreateDistance' },
      inventory: { stone_sword: 1, obsidian: 2 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 1, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 0,
      fight: { order: [{ name: 'piglin', dist: 5 }] } };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => { testCalls.push({ method, params }); return { status: 'done', detail: { ok: false } } };
    module.exports = { loopNetherThreat };
  `, { globals: { testCalls: calls1 } })

  await ctx1.module.exports.loopNetherThreat({
    fails: new Map(), failureKey: (k: string) => k, cooling: () => false,
    netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 20
  })
  assert.ok(calls1.some(c => c.method === 'fight'), `armed hp=20 vs Piglin without burrow must fight, got: ${JSON.stringify(calls1)}`)
  assert.equal(calls1.some(c => c.method === 'wait'), false, `must NEVER freeze in wait 1s: ${JSON.stringify(calls1)}`)

  // Slot 4: hp=6, unarmored, ne_burrow fails -> flee (never wait 1s)
  const calls2: Array<{ method: string; params: any }> = []
  const ctx2 = campaignVm(`
    state = {
      dimension: 'the_nether', health: 6, food: 20, pos: { x: 54, y: 79, z: 14 },
      armor: {},
      tactics: { threatLevel: 2, active: false, action: 'BlockOff' },
      inventory: { netherrack: 32, stone_pickaxe: 1, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 1, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 100,
      fight: { order: [{ name: 'piglin', dist: 3 }] } };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => { testCalls.push({ method, params }); return { status: 'done', detail: { ok: false } } };
    module.exports = { loopNetherThreat };
  `, { globals: { testCalls: calls2 } })

  await ctx2.module.exports.loopNetherThreat({
    fails: new Map(), failureKey: (k: string) => k, cooling: () => false,
    netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 6
  })
  assert.ok(calls2.some(c => c.method === 'ne_burrow'), `must try ne_burrow first: ${JSON.stringify(calls2)}`)
  assert.ok(calls2.some(c => c.method === 'flee'), `must flee when ne_burrow fails at hp=6: ${JSON.stringify(calls2)}`)
  assert.equal(calls2.some(c => c.method === 'wait'), false, `must NEVER freeze in wait 1s: ${JSON.stringify(calls2)}`)
})

// ---------------------------------------------------------------------------
// 2. W9-1a(2): Holding 35/36 gold nuggets without gold armor (Slot 4!)
//    triggers ne_gold_first + golden_boots BEFORE entering Piglin territory
// ---------------------------------------------------------------------------
test('W9-1a: loopSelect prioritizes finishing golden_boots when holding 35/36 gold nuggets without gold armor', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 1, y: 75, z: 7 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { gold_nugget: 35, stone_pickaxe: 3, netherrack: 200, crafting_table: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 0, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 260 };
    known.portal = { x: 0, y: 64, z: 0 };
    known.netherPortal = { x: 17, y: 62, z: 11 };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'ne_gold_first') {
        state.inventory.gold_nugget = 39;
        return { status: 'done', detail: { ores: 1, nuggets: 39 } };
      }
      if (method === 'craft' && params.item === 'gold_ingot') {
        state.inventory.gold_nugget -= 36;
        state.inventory.gold_ingot = (state.inventory.gold_ingot || 0) + 4;
        return { status: 'done', detail: { crafted: 4 } };
      }
      if (method === 'craft' && params.item === 'golden_boots') {
        state.inventory.gold_ingot -= 4;
        state.inventory.golden_boots = 1;
        return { status: 'done', detail: { crafted: 1 } };
      }
      if (method === 'armor') {
        state.armor.feet = 'golden_boots';
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    intelligence.select = async () => null;
    module.exports = { loopSelect, getState: () => state };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.loopSelect({
    fails: new Map(), failureKey: (k: string) => k, cooling: () => false,
    netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 20
  })
  assert.ok(calls.some(c => c.method === 'ne_gold_first'), `35/36 nuggets must invoke ne_gold_first, got: ${JSON.stringify(calls)}`)
  assert.equal(ctx.module.exports.getState().armor.feet, 'golden_boots', 'must craft and equip golden_boots once 36+ nuggets are reached')
})

test('W9-1a: ne-gold-first enables safe open ore mining when holding >=18 nuggets even without ND_BAST2_OPEN_GOLD', async () => {
  const savedFlag = process.env.ND_BAST2_OPEN_GOLD
  delete process.env.ND_BAST2_OPEN_GOLD
  try {
    let nuggets = 35
    let worn = false
    let openMineCalled = false
    let tunnelCalled = false
    const orePos = new Vec3(6, 75, 7)
    const bot: any = {
      health: 20,
      world: 'the_nether',
      entity: { position: new Vec3(1, 75, 7) },
      registry: { blocksByName: { nether_gold_ore: { id: 15 } } },
      inventory: {
        items: () => [
          { name: 'iron_pickaxe', count: 1 },
          { name: 'gold_nugget', count: nuggets }
        ]
      },
      blockAt: (p: any) => p && p.equals(orePos) ? { name: 'nether_gold_ore', position: orePos } : { name: 'netherrack', position: p },
      pathfinder: { setGoal () {} }
    }
    const mod = loadModuleWithMocks('daemon/src/ne-gold-first.ts', {
      './game-clock': { now: () => 0, setTimeout: () => 0, clearTimeout () {} },
      './items': { countOf: (_b: any, name: string) => name === 'gold_nugget' ? nuggets : 0 },
      './bastion/take-gold-block': {
        goldWorn: () => worn,
        makeIronPick: async () => true,
        armGold: async () => { worn = true; return true }
      },
      './tunnel': {
        tunnelTo: async () => { tunnelCalled = true; return { ok: false, why: 'blocked' } }
      },
      './sight': {
        visibleOf: (_b: any, ids: number[]) => ids.includes(15) ? [{ position: orePos }] : []
      },
      './perception/eyes': {
        entities: () => [],
        nearest: () => []
      },
      './perception/senses': {
        heard: () => []
      },
      './brute-memory': {
        observe () {},
        spots: () => []
      },
      './actions': {
        reachBlock: async () => ({ ok: true }),
        explore: async () => ({ found: false }),
        mine: async (_s: any, _c: any, opts: any) => {
          openMineCalled = true
          assert.equal(opts.avoidPiglinAggro, true)
          nuggets += 4
          return { dug: 1 }
        }
      }
    })
    const res = await mod.goldFirst({ bot }, { aborted: false }, { timeoutSeconds: 60 })
    assert.equal(openMineCalled, true, 'must mine visible ore via safe openOre at 35/36 nuggets')
    assert.equal(tunnelCalled, false, 'should not fall back to blocked tunnel when open ore succeeds')
    assert.equal(res.worn, true, `must equip golden_boots after reaching >=36 nuggets: ${JSON.stringify(res)}`)
    worn = openMineCalled = false
    nuggets = 21
    delete bot._ndGoldFirst
    bot.entity.position = new Vec3(6, 41, -38)
    orePos.set(6, 35, -52)
    await mod.goldFirst({ bot }, { aborted: false }, { timeoutSeconds: 60 })
    assert.equal(openMineCalled, false, 'W120: avoid running down the open ledge over the lava sea')
    assert.equal(tunnelCalled, true)
    // W128/s28: the next vein was high above the sea, but 13 blocks below the first.
    bot.pathfinder.movements = { maxDropDown: 3 }
    for (const [y, covered] of [[52, true], [63, false]] as const) {
      worn = openMineCalled = tunnelCalled = false
      nuggets = 32
      delete bot._ndGoldFirst
      bot.entity.position = new Vec3(-20, 65, 8)
      orePos.set(-9, y, 28)
      await mod.goldFirst({ bot }, { aborted: false }, { timeoutSeconds: 60 })
      assert.equal(tunnelCalled, covered, 'route to ore at y=' + y)
      assert.equal(openMineCalled, !covered)
    }
  } finally {
    if (savedFlag === undefined) delete process.env.ND_BAST2_OPEN_GOLD
    else process.env.ND_BAST2_OPEN_GOLD = savedFlag
  }
})

// ---------------------------------------------------------------------------
// 3. W9-2a: portal enter closeApproach reaches Slot 3's portal 15 blocks away
//    (47,87,-31) -> (32,88,-32) across a gap + wall (widened from 12 -> 24 blocks)
// ---------------------------------------------------------------------------
test('W9-2a: portal enter bridges and tunnels 15 blocks from Slot 3 (47,87,-31) to portal (32,88,-32) and enters overworld', async () => {
  const { enter } = require('../src/nether/enter')
  const digMod = require('../src/nether/dig')
  const walkMod = require('../src/nether/walk')
  const tools = require('../src/tools')
  const placeMod = require('../src/build')

  const origWalkNear = digMod.walkNear
  const origWalkToward = walkMod.walkToward
  const origBestFor = tools.bestFor
  const origEquipFastest = tools.equipFastest
  const origPlaceBlockAt = placeMod.placeBlockAt

  const blocks = new Map<string, { name: string; boundingBox: 'block' | 'empty'; hardness: number; diggable: boolean; getProperties?: () => any }>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  const setBlock = (x: number, y: number, z: number, name: string, bb: 'block' | 'empty' = 'block', hardness = 0.4, props?: any) => {
    blocks.set(k(x, y, z), {
      name, boundingBox: bb, hardness, diggable: name !== 'obsidian' && name !== 'bedrock',
      ...(props ? { getProperties: () => props } : {})
    })
  }

  // Build Slot 3 geometry: bot at (47,87,-31), portal at x∈{32,33}, y∈{88,89,90}, z=-33, doorway at (32,88,-32)
  for (let x = 30; x <= 49; x++) {
    for (let z = -35; z <= -29; z++) {
      for (let y = 85; y <= 92; y++) setBlock(x, y, z, 'air', 'empty', 0)
      // Solid floor at y=86 for x>=42 and x<=36; 5-block ravine gap at x∈{37..41}!
      if (x >= 42 || x <= 36) setBlock(x, 86, z, 'netherrack', 'block', 0.4)
      // Step up to portal's y=88 level starting at x<=35 (floor at y=87)
      if (x <= 35) setBlock(x, 87, z, 'netherrack', 'block', 0.4)
    }
  }
  // Netherrack wall at x=44 blocking straight walk (3 blocks tall so stepping up still requires digging 2 blocks)
  for (let z = -34; z <= -30; z++) {
    setBlock(44, 87, z, 'netherrack', 'block', 0.4)
    setBlock(44, 88, z, 'netherrack', 'block', 0.4)
    setBlock(44, 89, z, 'netherrack', 'block', 0.4)
  }
  // Lit Nether portal at x∈{32,33}, y∈{88,89,90}, z=-33 (doorway (32,88,-32))
  for (const x of [32, 33]) {
    setBlock(x, 87, -33, 'obsidian', 'block', 50)
    setBlock(x, 91, -33, 'obsidian', 'block', 50)
    for (const y of [88, 89, 90]) setBlock(x, y, -33, 'nether_portal', 'empty', -1, { axis: 'x' })
  }
  for (const y of [88, 89, 90]) {
    setBlock(31, y, -33, 'obsidian', 'block', 50)
    setBlock(34, y, -33, 'obsidian', 'block', 50)
  }

  const readBlock = (p: any) => {
    const f = p.floored()
    const b = blocks.get(k(f.x, f.y, f.z)) || { name: 'air', boundingBox: 'empty', hardness: 0, diggable: true }
    return { ...b, position: f }
  }

  let yaw = 0
  let jumpHeld = false
  let placedBridges = 0
  let dugWalls = 0
  const session: any = {
    worldChange: { seq: 0, from: 'overworld', to: 'the_nether', ready: true, ms: 10 },
    mcData: { blocksByName: { nether_portal: { id: 90 }, obsidian: { id: 49 }, lava: { id: 10 } } },
    journal: {
      state: { places: { 'портал (ад)': { x: 32, y: 88, z: -32, dimension: 'the_nether', axis: 'x', lit: true } } },
      patch (fn: any) { fn(this.state) },
      append () {}
    }
  }
  const bot: any = {
    health: 20, food: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(47.5, 87, -31.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0 },
    entities: {},
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'netherrack', count: 64 }] },
    blockAt: (p: any) => readBlock(p),
    findBlocks: ({ matching, maxDistance }: any) => {
      if (matching?.includes(90) && bot.game.dimension === 'the_nether') {
        const res: any[] = []
        for (const x of [32, 33]) {
          for (const y of [88, 89, 90]) {
            const p = new Vec3(x, y, -33)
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
      dugWalls++
      setBlock(b.position.x, b.position.y, b.position.z, 'air', 'empty', 0)
    },
    setControlState: (name: string, val: boolean) => {
      if (name === 'jump') jumpHeld = val
      if (name === 'forward' && val) {
        const sx = -Math.sin(yaw) * 0.55
        const sz = -Math.cos(yaw) * 0.55
        const nx = bot.entity.position.x + sx
        const nz = bot.entity.position.z + sz
        let ny = bot.entity.position.y
        const fx = Math.floor(nx), fz = Math.floor(nz), fy = Math.floor(ny + 1e-6)
        if (jumpHeld && readBlock(new Vec3(fx, fy, fz)).boundingBox === 'block' && readBlock(new Vec3(fx, fy + 1, fz)).boundingBox === 'empty') {
          ny = fy + 1
        }
        if (readBlock(new Vec3(fx, Math.floor(ny + 1e-6), fz)).boundingBox === 'empty') {
          bot.entity.position = new Vec3(nx, ny, nz)
          // Snap onto floor if standing on air with floor 1 block below
          while (readBlock(new Vec3(Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y + 1e-6) - 1, Math.floor(bot.entity.position.z))).boundingBox === 'empty' && bot.entity.position.y > 85) {
            bot.entity.position = bot.entity.position.offset(0, -1, 0)
          }
          bot.entity.onGround = true
        }
        // Trigger dimension change once inside portal
        const inside = readBlock(bot.entity.position.floored()).name === 'nether_portal'
        if (inside && bot.game.dimension === 'the_nether') {
          bot.game.dimension = 'overworld'
          bot.entity.position = new Vec3(222.5, -54, -393.5)
          session.worldChange = { seq: 1, from: 'the_nether', to: 'overworld', ready: true, ms: 10 }
        }
      }
    },
    clearControlStates: () => { jumpHeld = false },
    pathfinder: { setGoal () {} }
  }
  session.bot = bot

  // Simulate Slot 3 failure: pathfinder walkToward & walkNear both fail across the Nether gap/wall
  digMod.walkNear = async () => ({ ok: false, error: 'path blocked by gap' })
  walkMod.walkToward = async () => ({ ok: false, error: 'время вышло' })
  tools.bestFor = () => ({ ms: 200, tool: { name: 'iron_pickaxe' } })
  tools.equipFastest = async () => {}
  placeMod.placeBlockAt = async (_b: any, pos: any, opts: any) => {
    placedBridges++
    setBlock(pos.x, pos.y, pos.z, opts?.item || 'netherrack', 'block', 0.4)
    return { ok: true }
  }

  try {
    const res = await enter(session, { aborted: false, onAbort: [] }, { mode: 'enter', timeoutSeconds: 60 })
    assert.equal(res.went, true, `expected closeApproach to bridge+tunnel 15 blocks to portal and enter overworld, got: ${JSON.stringify(res)}`)
    assert.ok(placedBridges >= 5, `expected bridging across the 5-block gap (placedBridges=${placedBridges})`)
    assert.ok(dugWalls >= 2, `expected tunneling through the wall (dugWalls=${dugWalls})`)
  } finally {
    digMod.walkNear = origWalkNear
    walkMod.walkToward = origWalkToward
    tools.bestFor = origBestFor
    tools.equipFastest = origEquipFastest
    placeMod.placeBlockAt = origPlaceBlockAt
  }
})

// ---------------------------------------------------------------------------
// 4. W9-2b: fortress/sweep.ts breakoutFromEnclosed at Slot 4's (1,75,7)
//    descends via stairs toward Y=56..64 AND falls back to rotated nether.bore
// ---------------------------------------------------------------------------
test('W9-2b: fortress sweep at (1,75,7) descends toward open mid-Nether when initial legTo stalls', async () => {
  const pos = new Vec3(1, 75, 7)
  let stairSteps = 0
  let openNow = false
  const bot: any = {
    entity: { position: pos },
    health: 20,
    _ndAvoidDeltas: false
  }
  const savedFlag = process.env.ND_BLZ_BLIND_LEGS
  process.env.ND_BLZ_BLIND_LEGS = '1'
  try {
    const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
      '../game-clock': { now: () => 0 },
      '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
      '../worlds': { worldOf: () => 'the_nether', portalKey: () => 'портал (ад)' },
      '../perception/senses': { pie: () => ({ byType: {} }) },
      '../perception': { biomeName: () => 'nether_wastes' },
      '../endportal-descent': {
        stairStep: async (_s: any, _c: any, k: number) => {
          stairSteps++
          pos.y -= 1
          pos.x += 1
          if (pos.y <= 68) openNow = true
          return { moved: true, k: (k + 1) % 4 }
        }
      },
      '../nether-cover': { onNarrowLedge: () => false },
      '../cast': { hearLava: () => [] },
      '../nether': { bore: async () => ({ ok: false, moved: 0 }) },
      './look': {
        PLACE: 'крепость (ад)',
        DIRS: { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] },
        WORDS: { east: 'восток', west: 'запад', south: 'юг', north: 'север' },
        log () {}, BASTION_KEYS_ALL: [], bastionSpentNear: () => false,
        highLook: async () => ({ up: 0, seen: 0, v: { seen: 0 } }),
        placeOf: () => null,
        openDirections: () => openNow
          ? Array.from({ length: 8 }, (_, k) => ({ k, clear: 24 }))
          : Array.from({ length: 8 }, (_, k) => ({ k, clear: k === 0 ? 5 : 1 })),
        rayClear: () => 2
      },
      './legs': {
        legTo: async () => ({ ok: false, covered: true, error: 'закрытый штрек: 2 раз без шага' }),
        keepBlocks: async () => {}, goldOnTheWay: async () => {}, woodOnTheWay: async () => {}, stoneOnTheWay: async () => {},
        climbWalk: async () => ({ ok: false })
      }
    })

    const legs: any[] = []
    const res = await mod.sweep({ bot, journal: { state: { places: {} }, patch () {} } }, { aborted: false }, {
      deadline: 300000, high: false, forBastion: false, legs,
      glance: async () => ({ seen: openNow ? 10 : 0 }),
      hit: (v: any) => !!(v && v.seen > 0)
    })
    assert.equal(res.stopped, null, `must break out by descending instead of stopping enclosed: ${res.stopped}`)
    assert.ok(stairSteps >= 6, `must step down into mid-Nether cavity (stairSteps=${stairSteps}, y=${pos.y})`)
    assert.ok(legs.some(l => l.breakout === true && l.descent === true), `expected descent breakout recorded in legs: ${JSON.stringify(legs)}`)
  } finally {
    if (savedFlag === undefined) delete process.env.ND_BLZ_BLIND_LEGS
    else process.env.ND_BLZ_BLIND_LEGS = savedFlag
  }
})

test('W9-2b: fortress sweep falls back to rotated nether.bore when descent is blocked and persists breakout bearing', async () => {
  const pos = new Vec3(1, 75, 7)
  const boreTargets: Array<{ x: number; z: number; minY: number }> = []
  let openNow = false
  const bot: any = {
    entity: { position: pos },
    health: 20,
    _ndAvoidDeltas: false
  }
  const savedFlag = process.env.ND_BLZ_BLIND_LEGS
  process.env.ND_BLZ_BLIND_LEGS = '1'
  try {
    const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
      '../game-clock': { now: () => 0 },
      '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
      '../worlds': { worldOf: () => 'the_nether', portalKey: () => 'портал (ад)' },
      '../perception/senses': { pie: () => ({ byType: {} }) },
      '../perception': { biomeName: () => 'nether_wastes' },
      '../endportal-descent': {
        stairStep: async () => ({ moved: false, k: 0 })
      },
      '../nether-cover': { onNarrowLedge: () => false },
      '../cast': { hearLava: () => [] },
      '../nether': {
        bore: async (_s: any, _c: any, target: any, opts: any) => {
          boreTargets.push({ x: target.x, z: target.z, minY: opts.minY })
          if (boreTargets.length === 1) return { ok: false, moved: 0, why: 'лава' }
          // Second rotated cardinal bearing breaks through!
          pos.x = target.x; pos.z = target.z; pos.y = 63
          openNow = true
          return { ok: true, moved: 16 }
        }
      },
      './look': {
        PLACE: 'крепость (ад)',
        DIRS: { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] },
        WORDS: { east: 'восток', west: 'запад', south: 'юг', north: 'север' },
        log () {}, BASTION_KEYS_ALL: [], bastionSpentNear: () => false,
        highLook: async () => ({ up: 0, seen: 0, v: { seen: 0 } }),
        placeOf: () => null,
        openDirections: () => openNow
          ? Array.from({ length: 8 }, (_, k) => ({ k, clear: 24 }))
          : Array.from({ length: 8 }, (_, k) => ({ k, clear: 1 })),
        rayClear: () => 1
      },
      './legs': {
        legTo: async () => ({ ok: false, covered: true, error: 'закрытый штрек: 2 раз без шага' }),
        keepBlocks: async () => {}, goldOnTheWay: async () => {}, woodOnTheWay: async () => {}, stoneOnTheWay: async () => {},
        climbWalk: async () => ({ ok: false })
      }
    })

    const legs: any[] = []
    const res = await mod.sweep({ bot, journal: { state: { places: {} }, patch () {} } }, { aborted: false }, {
      deadline: 300000, high: false, forBastion: false, legs,
      glance: async () => ({ seen: openNow ? 8 : 0 }),
      hit: (v: any) => !!(v && v.seen > 0)
    })
    assert.equal(res.stopped, null, `must break out on rotated nether.bore bearing: ${res.stopped}`)
    assert.equal(boreTargets.length, 2, `expected 2 rotated bore attempts, got: ${JSON.stringify(boreTargets)}`)
    assert.notDeepEqual(
      { x: boreTargets[0].x, z: boreTargets[0].z },
      { x: boreTargets[1].x, z: boreTargets[1].z },
      'rotated bore attempts must target distinct cardinal bearings'
    )
    assert.equal(boreTargets[0].minY, 58, 'high Y (>68) bore must target mid-Nether minY=58')
    assert.equal(typeof bot._ndBreakoutTurn, 'number', 'must persist _ndBreakoutTurn on bot across calls')
  } finally {
    if (savedFlag === undefined) delete process.env.ND_BLZ_BLIND_LEGS
    else process.env.ND_BLZ_BLIND_LEGS = savedFlag
  }
})

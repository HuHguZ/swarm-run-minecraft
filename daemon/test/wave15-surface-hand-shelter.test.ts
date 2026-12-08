'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import vm = require('node:vm')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'

const { Physics, PlayerState } = require('prismarine-physics')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const Block: any = (require('prismarine-block') as typeof import('prismarine-block'))('1.21.11')
import pick = require('../src/pick')
import clutch = require('../src/clutch')

const IDLE = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
const key = (p: any) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`

function mkBlock (name: string, p: any) {
  const def = mcData.blocksByName[name]
  const b = Block.fromStateId(def.defaultState, 0)
  b.position = p.floored()
  return b
}

// ---------- W15-2: surface hand:true & false x-ray "верстак рядом" ----------

async function runSurface ({
  hand = false,
  preferPillar = false,
  overheadAir = true,
  shortMsg = 'Кирки нет вовсе — останавливаюсь заранее. можно скрафтить stone_pickaxe: cobblestone×116, палок 7, верстак рядом',
  tableMode = 'occluded' as 'occluded' | 'visible' | 'none',
  pickBudget = 0,
  stock = [['cobblestone', 116], ['stick', 7]] as Array<[string, number]>
} = {}) {
  const file = path.join(__dirname, '../src/survival/surface-body.ts')
  const realRequire = createRequire(file)
  const inventory = stock.map(([name, count], idx) => ({ name, count, type: name, slot: 9 + idx }))
  const moves = { pillar: 0, stairs: 0, shortfallCalls: 0 }
  const bot: any = {
    entity: { position: new Vec3(68.5, 24, 45.5), effects: {} },
    health: 20,
    food: 20,
    game: { minY: -64, height: 384, dimension: 'overworld' },
    inventory: { items: () => inventory.filter(i => i.count > 0) },
    entities: {},
    nearestEntity: () => null,
    clearControlStates () {},
    stopDigging () {},
    blockAt (p: any) {
      const pos = p.floored()
      // Visible crafting_table directly in front at (70, 24, 45), clear air between (69, 24..25, 45)
      if (tableMode === 'visible' && pos.x === 70 && pos.y === 24 && pos.z === 45) {
        return { position: pos, name: 'crafting_table', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
      }
      // Occluded crafting_table at (71, 24, 45) behind a solid stone wall at x=69..70
      if (tableMode === 'occluded' && pos.x === 71 && pos.y === 24 && pos.z === 45) {
        return { position: pos, name: 'crafting_table', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
      }
      if (tableMode === 'occluded' && (pos.x === 69 || pos.x === 70) && pos.y >= 24 && pos.y <= 26 && pos.z === 45) {
        return { position: pos, name: 'stone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
      }
      if (pos.x === 68 && pos.z === 45) {
        if (pos.y < 24) return { position: pos, name: 'stone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
        if (pos.y >= 24 && pos.y <= 25) return { position: pos, name: 'air', boundingBox: 'empty', shapes: [] }
        if (overheadAir) return { position: pos, name: 'air', boundingBox: 'empty', shapes: [] }
        return { position: pos, name: 'stone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], digTime: () => 7500 }
      }
      return { position: pos, name: 'air', boundingBox: 'empty', shapes: [] }
    }
  }
  const { pickFiller } = realRequire('../build') as typeof import('../src/build')
  const countItems = () => Object.fromEntries(bot.inventory.items().map((i: any) => [i.name, i.count]))
  const context: any = {
    module: { exports: {} },
    process: { env: {} },
    bot,
    moves,
    require (name: string) {
      if (name === './enter-shelter') return {
        Vec3,
        SIDES: [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)],
        gameClock: { now: () => 0 },
        xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
        countItems,
        diffItems: () => ({}),
        pickFiller,
        missingHarvestTool: () => null,
        toolBudget: () => pickBudget,
        SWINGS_PER_LEVEL: 4,
        toolShortfall: () => { moves.shortfallCalls++; return shortMsg },
        inWater: () => false,
        nearestHostile: () => null,
        digUp: async () => {
          moves.pillar++
          bot.entity.position = bot.entity.position.offset(0, 1, 0)
          return { dug: 0 }
        }
      }
      if (name === './recover-loot') return {
        worldTop: () => 319,
        pitCheck: () => ({ out: false, free: false, sky: false }),
        openSky: () => false,
        seenBy: () => null,
        wet: () => null,
        looseOver: () => null,
        FALLS: new Set(),
        legLevels: () => 10,
        levelWord: (n: number) => String(n),
        flat: (a: any, b: any) => Math.hypot(a.x - b.x, a.z - b.z)
      }
      if (name === './out-of-water') return {
        stepUpInto: async () => false,
        AGAIN_WONT_HELP: /нечем/
      }
      return realRequire(name)
    }
  }
  vm.runInNewContext(bodySource(file) + `
    stairStep = async (_b, _d, _ctl, feet, dir) => {
      moves.stairs++;
      bot.entity.position = feet.plus(dir).offset(0.5, 1, 0.5);
      return { ok: true, dug: 3 };
    };
    stepAside = async () => undefined;
  `, cjsContext(context))
  const res = await context.module.exports.surface(
    { bot, mcData: {}, journal: { append () {} } },
    { aborted: false, onAbort: [] },
    { targetY: 25, hand, preferPillar, timeoutSeconds: 30 }
  )
  return { res, moves }
}

test('W15-2: surface hand:true never aborts on "Кирки нет вовсе" and pillars up open air with cobblestone', async () => {
  const { res, moves } = await runSurface({ hand: true, preferPillar: false, overheadAir: true, tableMode: 'occluded' })
  assert.equal(res.climbed, 1, 'should climb 1 block without refusing')
  assert.equal(moves.pillar, 1, 'open air + hand:true + 0 pickaxe pillars up directly with cobblestone')
  assert.equal(moves.shortfallCalls, 0, 'toolShortfall must be skipped when hand:true')
  assert.equal(res.stopped, undefined)
})

test('W15-2: surface hand:true with solid stone overhead climbs by hand stairs without toolShortfall refusal', async () => {
  const { res, moves } = await runSurface({ hand: true, preferPillar: false, overheadAir: false, tableMode: 'occluded' })
  assert.equal(res.climbed, 1)
  assert.equal(moves.stairs, 1)
  assert.equal(moves.shortfallCalls, 0)
  assert.equal(res.stopped, undefined)
})

test('W15-2: surface hand:false ignores false x-ray "верстак рядом" when table is occluded behind walls', async () => {
  const { res, moves } = await runSurface({ hand: false, preferPillar: false, overheadAir: false, tableMode: 'occluded' })
  assert.equal(moves.shortfallCalls, 1)
  assert.equal(res.climbed, 1, 'occluded crafting_table must NOT freeze surface')
  assert.equal(res.stopped, undefined)
})

test('W15-2: surface hand:false still stops cleanly when a crafting_table is genuinely visible & reachable', async () => {
  const { res, moves } = await runSurface({ hand: false, preferPillar: false, overheadAir: false, tableMode: 'visible' })
  assert.equal(moves.shortfallCalls, 1)
  assert.equal(res.climbed, 0)
  assert.match(String(res.stopped || ''), /Кирки нет вовсе/)
})

// ---------- W15-1b: enterShelter Nether thin-crust & mid-fall protection ----------

async function runNetherShelter ({
  blockMap,
  startPos = new Vec3(24.5, 45, 42.5),
  depth = 3,
  box = false,
  onDig = null as null | ((bot: any, b: any) => void)
}: {
  blockMap: (p: any) => string
  startPos?: any
  depth?: number
  box?: boolean
  onDig?: null | ((bot: any, b: any) => void)
}) {
  const file = path.join(__dirname, '../src/survival/enter-shelter.ts')
  const realRequire = createRequire(file)
  const overrides = new Map<string, string>()
  let digs = 0
  let sealedAttempts = 0
  const bot: any = {
    entity: { position: startPos.clone(), onGround: true },
    health: 20,
    food: 20,
    game: { dimension: 'minecraft:the_nether' },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1, slot: 36 }, { name: 'cobbled_deepslate', count: 64, slot: 37 }] },
    entities: {},
    blockAt (p: any) {
      const k = key(p)
      const name = overrides.has(k) ? overrides.get(k)! : blockMap(p.floored())
      if (name === 'null') return null
      return mkBlock(name, p)
    },
    async dig (b: any) {
      digs++
      overrides.set(key(b.position), 'air')
      if (onDig) onDig(bot, b)
      else bot.entity.position = bot.entity.position.offset(0, -1, 0)
    },
    on () {},
    once () {},
    removeListener () {}
  }
  const context: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      const actual = realRequire(name)
      if (name === '.././movement') return { ...actual, sleep: async () => {}, inWater: () => false }
      if (name === '.././items') return { ...actual, equipBestTool: async () => {}, missingHarvestTool: () => null }
      if (name === '.././build') return {
        ...actual,
        placeBlockAt: async () => { sealedAttempts++; return { ok: true } }
      }
      return actual
    }
  }
  vm.runInNewContext(bodySource(file), cjsContext(context))
  const session: any = { bot, mcData, journal: { append () {}, patch () {} }, bus: { emit () {} } }
  const res = await context.module.exports.enterShelter(session, { aborted: false, onAbort: [] }, { depth, torch: false, box })
  return { res, digs, sealedAttempts, finalY: bot.entity.position.y }
}

test('W15-1b: enterShelter in Nether refuses to dig through a 1-block shelf over an 11-block drop (Slot 2)', async () => {
  // Slot 2: standing at (24,45,42) on 1-block netherrack floor (24,44,42), air below y<=43 down to y=32.
  const { res, digs, finalY } = await runNetherShelter({
    blockMap: p => (p.y === 44 && Math.abs(p.x - 24) <= 1 && Math.abs(p.z - 42) <= 1) ? 'netherrack' : (p.y <= 32 ? 'netherrack' : 'air')
  })
  assert.equal(digs, 0, 'must NOT break the 1-block shelf')
  assert.equal(res.depth, 0)
  assert.equal(res.sealed, false)
  assert.equal(finalY, 45, 'bot stays safely at Y=45')
  assert.match(String(res.stopped || ''), /пустота|обрыв|уступе/)
})

test('W15-1b: enterShelter in Nether refuses to dig down a hanging 1x1 pillar over an open cavern', async () => {
  // (24,44,42) and (24,43,42) are netherrack, refuge placed 4 support blocks at y=44,
  // but ALL 4 sides at y=43 are air over a sheer drop (wallsUnder === 0).
  const { res, digs, finalY } = await runNetherShelter({
    blockMap: p => {
      if (p.y === 44 && Math.abs(p.x - 24) + Math.abs(p.z - 42) <= 1) return 'netherrack'
      if (p.x === 24 && p.z === 42 && p.y === 43) return 'netherrack'
      return p.y <= 32 ? 'netherrack' : 'air'
    }
  })
  assert.equal(digs, 0, 'must NOT dig into a 1x1 hanging column with zero wall support at dy=-2')
  assert.equal(res.depth, 0)
  assert.equal(finalY, 45)
  assert.match(String(res.stopped || ''), /тонком уступе/)
})

test('W15-1b: enterShelter in Nether digs normally on thick solid netherrack ground', async () => {
  const { res, digs, finalY } = await runNetherShelter({
    blockMap: p => p.y <= 44 ? 'netherrack' : 'air'
  })
  assert.equal(digs, 3)
  assert.equal(res.depth, 3)
  assert.equal(res.sealed, true)
  assert.equal(finalY, 42)
})

test('W15-1b: enterShelter aborts immediately on unexpected fall-through and never misreports depth mid-air', async () => {
  const { res, digs, sealedAttempts } = await runNetherShelter({
    blockMap: p => p.y <= 44 ? 'netherrack' : 'air',
    onDig (bot) {
      // Simulate unexpected cavern collapse during dig: bot drops 5 blocks mid-air!
      bot.entity.position = bot.entity.position.offset(0, -5, 0)
      bot.entity.onGround = false
    }
  })
  assert.equal(digs, 1)
  assert.equal(res.depth, 0, 'must NOT report "нора на 5 вниз" while falling')
  assert.equal(res.sealed, false)
  assert.equal(sealedAttempts, 0, 'must NOT try to seal a roof mid-fall')
  assert.match(String(res.stopped || ''), /провалился/)
})

// ---------- W15-3b: clutch landing() granite vs water tie & waterStep bucket handoff ----------

function makeClutchWorld (terrain: (p: any) => string) {
  const cells = new Map<string, any>()
  const world = {
    getBlock: (p: any) => cells.get(key(p)) || mkBlock(terrain(p.floored()), p),
    set: (p: any, name: string) => cells.set(key(p), mkBlock(name, p))
  }
  const physics = Physics(mcData, world)
  const api = clutch.create({
    Vec3,
    faceAim: pick.faceAim,
    simulate: (s: any, w: any) => physics.simulatePlayer(s, w),
    makeBlock: (p: any) => mkBlock('cobblestone', p)
  })
  return { world, physics, api }
}

function makeState (p: any, v = new Vec3(0, 0, 0)) {
  return {
    pos: p, vel: v, onGround: false, isInWater: false, isInLava: false, isInWeb: false,
    isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false, jumpTicks: 0, jumpQueued: false,
    fireworkRocketDuration: 0, attributes: {} as Record<string, any>, yaw: 0, pitch: 0, control: { ...IDLE },
    jumpBoost: 0, speed: 0, slowness: 0, dolphinsGrace: 0, slowFalling: 0, levitation: 0, depthStrider: 0, elytraEquipped: false
  }
}

test('W15-3b: landing() treats solid granite at equal Y=2.0 as solid (not water) regardless of corner order', () => {
  // Slot 3 exact geometry: water at (134, 1, 20), granite at (134, 1, 21), bot at (134.50, 20, 20.72)
  // Corner (-0.299, -0.299) hits (134, 1, 20) water (top=2.0); corner (+0.299, +0.299) hits (134, 1, 21) granite (top=2.0).
  const m1 = makeClutchWorld(p => {
    if (p.y < 1) return 'stone'
    if (p.y === 1 && p.x === 134 && p.z === 20) return 'water'
    if (p.y === 1 && p.x === 134 && p.z === 21) return 'granite'
    return 'air'
  })
  const l1: any = m1.api.landing(makeState(new Vec3(134.50, 20, 20.72)), m1.world)
  assert.equal(l1.top, 2)
  assert.ok(!l1.water, 'solid granite corner at top=2.0 MUST override water corner at top=2.0')

  // Reverse corner order: granite on -z (z=20), water on +z (z=21)
  const m2 = makeClutchWorld(p => {
    if (p.y < 1) return 'stone'
    if (p.y === 1 && p.x === 134 && p.z === 20) return 'granite'
    if (p.y === 1 && p.x === 134 && p.z === 21) return 'water'
    return 'air'
  })
  const l2: any = m2.api.landing(makeState(new Vec3(134.50, 20, 21.28)), m2.world)
  assert.equal(l2.top, 2)
  assert.ok(!l2.water, 'solid granite must also win when scanned before water')

  // Pure water under all 4 corners still reports water:true
  const lWater: any = m1.api.landing(makeState(new Vec3(134.50, 20, 20.50)), m1.world)
  assert.equal(lWater.top, 2)
  assert.equal(lWater.water, true)
})

test('W15-3b: active existing_water waterPlan yields to water_bucket MLG before lethal solid granite impact (Slot 3)', () => {
  // Terrain: water at (134,1,20), granite at (134,1,21) and y<=0 stone.
  const m = makeClutchWorld(p => {
    if (p.y <= 0) return 'stone'
    if (p.y === 1 && p.x === 134 && p.z === 20) return 'water'
    if (p.y === 1 && p.x === 134 && p.z === 21) return 'granite'
    return 'air'
  })
  const bot: any = new EventEmitter()
  bot._client = new EventEmitter()
  bot.inventory = new EventEmitter()
  bot.inventory.slots = []
  bot.inventory.slots[36] = { name: 'water_bucket', count: 1, slot: 36 }
  bot.inventory.slots[38] = { name: 'cobblestone', count: 16, slot: 38 }
  bot.inventory.items = () => bot.inventory.slots.filter(Boolean)
  // Bot falling fast toward the granite edge (134.50, 6.5, 20.72), peak was 28.92 (27-block drop!)
  bot.entity = {
    position: new Vec3(134.50, 6.5, 20.72),
    velocity: new Vec3(0, -1.55, 0),
    onGround: false,
    yaw: 0,
    pitch: 0,
    effects: {},
    attributes: {}
  }
  bot.version = '1.21.11'
  bot.health = 20
  bot.game = { dimension: 'minecraft:overworld', gameMode: 'survival' }
  bot.quickBarSlot = 0
  bot.physics = m.physics
  bot.registry = mcData
  bot.blockAt = (p: any) => m.world.getBlock(p)
  bot.entities = {}
  bot.world = { setBlockStateId () {} }
  const cs: any = { ...IDLE }
  bot.controlState = {}
  for (const k of Object.keys(cs)) Object.defineProperty(bot.controlState, k, { get: () => cs[k], set: v => { cs[k] = v } })
  bot.getControlState = (k: string) => cs[k]
  bot.setControlState = (k: string, v: boolean) => { cs[k] = v }
  bot.look = async () => {}
  bot.setQuickBarSlot = (slot: number) => { bot.quickBarSlot = slot }
  bot._genericPlace = async () => {}
  bot._ndFallGuard = { peak: 28.92, barAt: 0 }

  const events: any[] = []
  bot.on('nd_clutch', (ev: any) => events.push(ev))
  const hand = { hold () {}, on: () => false, as: (fn: any) => fn() }
  const guard: any = clutch.install({ bot }, {
    Vec3, PlayerState, faceAim: pick.faceAim, makeBlock: (p: any) => mkBlock('cobblestone', p), hand, prepare: false, now: () => 5000
  })

  try {
    // Inject an active existing_water waterPlan (still within 0.65 of expected state, as in Slot 3 drift)
    guard.peak = 28.92
    guard.waterAttempted = true
    guard.waterPlan = {
      plan: {
        target: new Vec3(134, 1, 20),
        steps: Array.from({ length: 10 }, () => ({ yaw: 0, control: { ...IDLE } })),
        states: Array.from({ length: 10 }, () => ({ pos: new Vec3(134.50, 6.5, 20.55) }))
      },
      index: 3,
      hp: 20
    }

    bot.emit('physicsTick')

    assert.equal(guard.waterPlan, null, 'waterPlan must abort before lethal solid granite impact')
    assert.equal(guard.stats.water_failed, 1)
    assert.equal(guard.lastDecision.action, 'water', 'must hand off directly to water_bucket MLG instead of returning clutch/existing_water')
    assert.ok(events.some(e => e.what === 'water_failed' && e.why === 'solid_impact_fallback'))
  } finally {
    guard.stop()
  }
})

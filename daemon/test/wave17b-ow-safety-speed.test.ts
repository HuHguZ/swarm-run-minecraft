'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'

const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const Block = require('prismarine-block')(mcData)

import { boxShelter } from '../src/survival/enter-shelter'
import { digStairs } from '../src/actions/dig-down'
import { partSource, statementOf, bodySource } from './source-fixture'
import { CAMPAIGN, campaignRequire, campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

function mkSimpleBlock (name: string, pos: any) {
  const f = pos.floored()
  const solid = name !== 'air' && name !== 'water' && name !== 'lava' && name !== 'cave_air'
  return {
    name,
    type: name === 'air' ? 0 : 1,
    position: f,
    boundingBox: solid ? 'block' : 'empty',
    diggable: solid,
    hardness: solid ? 1.5 : 0,
    shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [],
    material: name === 'stone' ? 'mineable/pickaxe' : undefined
  }
}

function mkNightWorkFixture (env: Record<string, string> = {}) {
  const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
  const calls: Array<{ method: string; params?: any }> = []
  const logs: string[] = []
  const inventory: Record<string, number> = {
    water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 1, cobblestone: 12, oak_planks: 16
  }
  const ctx: any = {
    process: { env: { ND_NIGHT_WORK_SAFE: '1', ...env } },
    require: campaignRequire,
    path,
    __dirname: path.join(__dirname, '..'),
    state: { pos: { x: 0, y: 61, z: 0 }, health: 14, food: 18, inventory, dimension: 'overworld' },
    sit: {
      surface: false, night: true, pickLeft: 100, foes: 0, buried: false, inWater: false,
      work: { sealed: false, floor: true, walls: 2, roof: true, block: 0, sky: 0, coverSeconds: 0.66 },
      fight: { order: [] }
    },
    known: {},
    knownWater: null,
    died: false,
    strategyInterrupted: false,
    stage: '-',
    OW_HEAR: true,
    heardLava: null,
    DEEP_Y: -54,
    LOGS: /_log$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    PICK_STONE: /^(stone|iron|diamond)_pickaxe$/,
    PICK_IRON: /^iron_pickaxe$/,
    CAVE_FOES: /^(zombie|skeleton|creeper)$/,
    MOB_BLOCKED: /дойдёт до меня|блоках (впереди|позади|снизу|сверху)|бл. (снизу|сверху)|CAST_UNSAFE/,
    FOOD: /cooked_/,
    RAW: /^(beef|porkchop)$/,
    lavaSourceKnown: false,
    stairEntrance: { y: 64 },
    surfaceShaft: null,
    gameClock: { now: () => 1000 },
    log: (line: string) => logs.push(line),
    dim: () => ctx.state.dimension,
    y: () => ctx.state.pos.y,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
    lighter: () => inventory.flint_and_steel || inventory.fire_charge || 0,
    portalBuckets: () => 1,
    READY: { nether: () => true, cast: () => !!ctx.have(/bucket$/) && !!ctx.lighter() },
    portalFar: () => ctx.known.portal ? Math.hypot(ctx.known.portal.x - ctx.state.pos.x, ctx.known.portal.z - ctx.state.pos.z) : 0,
    near3: (q: any, d: number) => !!q && Math.hypot(q.x - ctx.state.pos.x, q.y - ctx.state.pos.y, q.z - ctx.state.pos.z) <= d,
    lavaApproachSeconds: (q: any) => Math.hypot(q.x - ctx.state.pos.x, q.y - ctx.state.pos.y, q.z - ctx.state.pos.z),
    shieldOn: () => !!inventory.shield,
    netherFoodNeed: () => 3,
    readMemory: async () => {},
    refresh: async () => {},
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => !!ctx.have(/_pickaxe$/),
    spendIron: async () => {},
    torches: async () => {},
    smeltAll: async () => {},
    cook: async () => {},
    kitWaterHere: async () => false,
    approachCastLava: async () => {},
    castForKit: async () => ({ detail: {} }),
    enterNether: async () => {},
    leaveWater: async () => { calls.push({ method: 'leaveWater' }); ctx.sit.inWater = false },
    waitDugOut: async () => { calls.push({ method: 'waitDugOut' }); ctx.sit.buried = false },
    intelligence: {
      environment: { observe: async () => ({ health: ctx.state.health }) },
      registry: { get: () => ({ estimateRisk: () => 0.02 }) }
    },
    structureValue: { SECONDS: { iron: 152 } },
    call: async () => ({ detail: { spots: [] } }),
    act: async (method: string, params?: any) => {
      calls.push({ method, params })
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(
    transformSync(nightWork + '\nthis.work = nightWorkStep', { loader: 'ts' }).code,
    cjsContext(withSetters(ctx))
  )
  return { ctx, calls, inventory, logs }
}

// ============================================================================
// W17B-1: nightWorkStep calls waitDugOut() when buried, NEVER shelter box
// ============================================================================

test('W17B-1: nightWorkStep escapes burial via waitDugOut instead of calling shelter box (w17a-l2-ow slot 1 suffocated@33.7m)', async () => {
  const f = mkNightWorkFixture()
  f.ctx.sit.buried = true
  f.ctx.state.pos.y = 24

  const r = await f.ctx.work()
  assert.equal(r.progress, false)
  assert.ok(f.calls.some(c => c.method === 'waitDugOut'), 'must call waitDugOut immediately when sit.buried')
  assert.equal(f.calls.some(c => c.method === 'shelter'), false, 'must NEVER call shelter/box while buried')
})

// ============================================================================
// W17B-2: boxShelter refuses to seal when head cell is already a solid block
// ============================================================================

test('W17B-2: boxShelter refuses boxing when bot head is inside a solid block', async () => {
  const bot: any = {
    entity: { position: new Vec3(10.5, 24, 10.5), onGround: true },
    blockAt: (p: any) => {
      const f = p.floored()
      // Head cell at y=25 is gravel (buried)
      return mkSimpleBlock(f.y === 25 ? 'gravel' : 'air', f)
    }
  }
  const session: any = { bot, journal: { append () {} } }
  const ctl: any = { aborted: false, onAbort: [] }

  const nullRes = await boxShelter(session, ctl, false)
  assert.equal(nullRes, null, 'non-explain boxShelter must return null when head is buried')

  const explainRes: any = await boxShelter(session, ctl, true)
  assert.equal(explainRes.sealed, false)
  assert.match(String(explainRes.stopped || ''), /голова в блоке/)
})

// ============================================================================
// W17B-3: nightWorkStep does NOT dig stairs for cobble in shallow beach hole or Endgame transit
// ============================================================================

test('W17B-3: nightWorkStep skips cobble dig_down in shallow hole (y>=52) and in Endgame transit (w17a-l2-end slot 1 suffocated@30.8m)', async () => {
  // Case A: shallow coastal beach hole at y=61 with known.portal and cobblestone=12 (<64)
  {
    const f = mkNightWorkFixture({ ND_NIGHT_WORK_SAFE: '0' })
    f.ctx.known.portal = { x: 100, y: 64, z: 100 }
    f.ctx.state.pos.y = 61
    f.inventory.cobblestone = 12
    await f.ctx.work()
    assert.equal(
      f.calls.some(c => c.method === 'dig_down' || c.method === 'tunnel'),
      false,
      `shallow y=61 hole must NOT dig stairs/tunnel for cobble, got: ${JSON.stringify(f.calls)}`
    )
  }

  // Case B: Endgame transit (ender_eye >= 6) even at y=30 with cobblestone=12 -> must NOT dig for cobble
  {
    const f = mkNightWorkFixture({ ND_NIGHT_WORK_SAFE: '0' })
    f.ctx.known.portal = { x: 100, y: 64, z: 100 }
    f.ctx.state.pos.y = 30
    f.inventory.cobblestone = 12
    f.inventory.ender_eye = 8
    await f.ctx.work()
    assert.equal(
      f.calls.some(c => c.method === 'dig_down' || c.method === 'tunnel'),
      false,
      `endgame transit (8 eyes) must NOT dig stairs/tunnel for cobble, got: ${JSON.stringify(f.calls)}`
    )
  }
})

// ============================================================================
// W17B-4: digStairs refuses collapsing sand column near water or >=2-deep at night
// ============================================================================

function mkStairsBot (world: Map<string, string>, startPos: any) {
  const keyOf = (p: any) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  const dug: string[] = []
  const invItems = [
    { ...mcData.itemsByName.stone_pickaxe, type: mcData.itemsByName.stone_pickaxe.id, count: 1, slot: 36, durabilityUsed: 0 },
    { ...mcData.itemsByName.cobblestone, type: mcData.itemsByName.cobblestone.id, count: 32, slot: 37 }
  ]
  const bot: any = {
    registry: mcData,
    health: 20,
    food: 20,
    entities: {},
    game: { dimension: 'overworld', minY: -64, height: 384 },
    entity: { position: startPos.clone(), onGround: true, height: 1.8, isInWater: false, yaw: -Math.PI / 2, pitch: 0 },
    heldItem: invItems[0],
    inventory: {
      items: () => invItems,
      slots: Object.fromEntries(invItems.map(i => [i.slot, i]))
    },
    blockAt: (p: any) => {
      const pos = p.floored()
      const name = world.get(keyOf(pos)) || 'stone'
      const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0)
      b.position = pos
      b.shapes = b.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []
      return b
    },
    look: async () => {},
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    dig: async (b: any) => {
      dug.push(keyOf(b.position))
      world.set(keyOf(b.position), 'air')
    },
    setControlState: () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    pathfinder: { setGoal: () => {} }
  }
  const session: any = {
    bot,
    mcData,
    cfg: { fairPlay: true },
    journal: { state: { places: {} }, patch: () => {}, append: () => {} }
  }
  return { bot, session, dug }
}

test('W17B-4: digStairs refuses step under sand touching water and under >=2-deep sand column during nightWork', async () => {
  // Case A: beach sand above head (1,62,0) with water beside it at (1,62,1) -> refuse even in daytime
  {
    const world = new Map<string, string>([
      ['0,60,0', 'air'],
      ['0,61,0', 'air'],
      ['1,61,0', 'sand'], // head
      ['1,60,0', 'sand'], // mid
      ['1,59,0', 'sandstone'], // low
      ['1,62,0', 'sand'], // overHead (falling!)
      ['1,62,1', 'water'] // ocean water next to sand column!
    ])
    const { session, dug } = mkStairsBot(world, new Vec3(0.5, 60, 0.5))
    const r: any = await digStairs(session, { aborted: false, onAbort: [] }, { depth: 1, direction: 'east', torchEvery: 0, nightWork: false })
    assert.match(String(r.stopped || ''), /сыпучий sand у жидкости/, `expected wet sand refusal, got: ${r.stopped}`)
    assert.equal(dug.length, 0, 'must not break any block under wet sand column')
  }

  // Case B: dry >=2-deep sand column above head during nightWork -> refuse
  {
    const world = new Map<string, string>([
      ['0,60,0', 'air'],
      ['0,61,0', 'air'],
      ['1,61,0', 'sand'], // head
      ['1,60,0', 'sand'], // mid
      ['1,59,0', 'sandstone'], // low
      ['1,62,0', 'sand'], // overHead dy=1
      ['1,63,0', 'sand']  // overHead dy=2 -> fallDepth=2
    ])
    const { session, dug } = mkStairsBot(world, new Vec3(0.5, 60, 0.5))
    const r: any = await digStairs(session, { aborted: false, onAbort: [] }, { depth: 1, direction: 'east', torchEvery: 0, nightWork: true })
    assert.match(String(r.stopped || ''), /колонна сыпучего sand/, `expected night sand column refusal, got: ${r.stopped}`)
    assert.equal(dug.length, 0, 'must not undercut 2+ sand blocks at night')
  }
})

// ============================================================================
// W17B-5: refuge({shore:true}) under solid ceiling digs air pocket immediately even at full HP/O2
// ============================================================================

test('W17B-5: refuge({shore:true}) submerged under ceiling immediately calls digAirPocket even at hp=20 oxygen=20 (w17a-l2-end slot 2 drowned@41.9m)', async () => {
  const file = path.join(__dirname, '../src/survival/refuge-body.ts')
  const realRequire = createRequire(file)
  let pocketCalls = 0
  let shoreCalls = 0
  const bot: any = {
    entity: { id: 1, position: new Vec3(354.5, 54, 376.5), onGround: false, isInWater: true },
    health: 20,
    oxygenLevel: 20,
    game: { dimension: 'overworld' },
    inventory: { items: () => [], slots: [] },
    entities: {},
    blockAt: (p: any) => mkSimpleBlock(p.floored().y >= 56 ? 'stone' : (p.floored().y >= 54 ? 'water' : 'stone'), p),
    pathfinder: { setGoal () {} },
    clearControlStates () {},
    _client: { on () {}, removeListener () {} }
  }
  const context: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === '../tactics/minecraft/system') return {
        digAirPocket: async () => { pocketCalls++; bot.entity.isInWater = false; return { ok: true, how: 'ceiling_pocket', dug: 1 } }
      }
      if (name === './hold-out') return {
        ...realRequire(name),
        openSkyOver: () => false,
        toShore: async () => { shoreCalls++; return { ok: false, seconds: 4 } }
      }
      return realRequire(name)
    }
  }
  vm.runInNewContext(bodySource(file), cjsContext(context))
  const res = await context.module.exports.refuge(
    { bot, mcData: {}, journal: { append () {} } },
    { aborted: false, onAbort: [] },
    { shore: true, minHp: 16, maxSeconds: 25 }
  )
  assert.equal(pocketCalls, 1, 'must dig ceiling air pocket immediately even at full HP/O2 when ceiling blocks ascent')
  assert.equal(shoreCalls, 0, 'must not burn time in toShore under a solid ceiling')
  assert.equal(res.code, 'OK')
})

// ============================================================================
// W17B-6: iron stage caps optional 8th shield ingot legs, respects fire_charge, avoids surface descent
// ============================================================================

function runIronFixture (opts: {
  inventory: Record<string, number>
  pos: { x: number; y: number; z: number }
  surface: boolean
  skyLavaSeen?: any
}) {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")
  const inventory: Record<string, number> = { ...opts.inventory }
  const pos = { ...opts.pos }
  const calls: Array<{ method: string; params: any }> = []
  let descendCalls = 0
  let spendCalls = 0
  const noop = async () => {}

  const ctx: any = {
    process: {
      env: {
        ND_OW_KIT_PICK: '1',
        ND_OW_KIT_SHIELD: '1',
        ND_OW_IRON_SNAKE: '1',
        ND_IRON_VISIBLE_LEGS: '1',
        ND_OW_IRON_MEMORY: '0',
        ND_OW_FAST_KIT: '1'
      }
    },
    OW_DEEP: true,
    OW_HEAR: false,
    castSurfaceFailed: false,
    fightGearWanted: false,
    known: {},
    skyLavaSeen: opts.skyLavaSeen ?? null,
    state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
    sit: { surface: opts.surface, night: false, pickLeft: 260, free: 20 },
    died: false,
    strategyInterrupted: false,
    ironRuns: 0,
    ironLeg: 0,
    ironBlocked: new Set(),
    stage: 'iron',
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    FOOD: /^(cooked_)/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    ARMOR_SLOT: {},
    ARMOR_COST: {},
    FOOD_STOCK: 6,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    lighter: () => !!(inventory.flint_and_steel || inventory.fire_charge),
    rodsNow: () => 0,
    fightReady: () => false,
    worn: () => true,
    gearWorth: () => ({ missing: false, take: false, line: '' }),
    weakAndHungry: () => false,
    owFastTrack: () => true,
    foodUnits: () => 10,
    woodNow: () => 6,
    goldOn: () => false,
    shieldOn: () => false,
    sense: noop,
    refresh: noop,
    readMemory: noop,
    cook: noop,
    recoverGuard: noop,
    spares: noop,
    lightUp: noop,
    mineSeenAll: noop,
    mobInTheWay: async () => false,
    torches: noop,
    bucketOnTheWay: noop,
    listenForLava: noop,
    ironToSmelt: () => 7,
    smeltAll: async () => {
      if (inventory.raw_iron) {
        inventory.iron_ingot = (inventory.iron_ingot || 0) + inventory.raw_iron
        inventory.raw_iron = 0
      }
    },
    spendIron: async () => {
      spendCalls++
      if ((inventory.iron_ingot || 0) >= 3 && !inventory.bucket) {
        inventory.iron_ingot -= 3
        inventory.bucket = 1
      }
      if ((inventory.iron_ingot || 0) >= 3 && !inventory.iron_pickaxe) {
        inventory.iron_ingot -= 3
        inventory.iron_pickaxe = 1
      }
      if ((inventory.iron_ingot || 0) >= 1 && !inventory.flint_and_steel && !inventory.fire_charge) {
        inventory.iron_ingot -= 1
        inventory.flint_and_steel = 1
      }
    },
    wearGold: noop,
    fastIronAnchor: async () => true,
    earlyFlint: async () => true,
    descend: async () => { descendCalls++ },
    toSurface: async () => false,
    nightGuard: noop,
    nightHold: () => false,
    lumber: noop,
    quickHunt: noop,
    surfaceLavaSurvey: noop,
    setShaftWaterSeen: () => {},
    log: () => {},
    unclutter: noop,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'tunnel') {
        const len = params.length || 16
        pos.x += params.direction === 'east' ? len : 0
        pos.z += params.direction === 'south' ? len : params.direction === 'north' ? -len : 0
        return { status: 'done', detail: { walked: len, dug: len * 2, ores: [] } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(ironStage, ctx)
  return { ctx, calls, inventory, getDescendCalls: () => descendCalls, getSpendCalls: () => spendCalls }
}

test('W17B-6: iron stage caps optional 8th shield ingot at <=2 extra legs (0 with confirmed surface lava) and respects fire_charge', async () => {
  // Part A: underground at y=16 with 6 iron_ingot + fire_charge (7/8 = coreWant complete, missing only shield ingot),
  // NO surface lava yet -> must run <= 2 extra tunnel legs (not 28!) and 0 gravel mines (fire_charge satisfies lighter()).
  {
    const f = runIronFixture({
      inventory: { raw_iron: 0, iron_ingot: 6, fire_charge: 2, stone_pickaxe: 2, stick: 8, torch: 16 },
      pos: { x: 100, y: 16, z: 100 },
      surface: false
    })
    // Set iron_ingot=0 and bucket+iron_pickaxe already crafted would skip iron; keep 6 raw_iron? No, line 351 smelts raw_iron and returns!
    // Simulate arriving at y=16 after collecting 6 raw_iron mid-shaft (Wait: line 351 runs at entry if raw_iron > 0).
    // Give 3 iron_ingot + iron_pickaxe + fire_charge -> ironNow = 3 + 3 + 1 = 7 (coreWant=7, want=8), no bucket yet so line 351 crafts bucket and returns!
    // To exercise the snake loop directly at 7/8, give 2 iron_ingot + iron_pickaxe + fire_charge + 1 iron_ingot? No: 2 iron_ingot + 1 iron_ingot = 3 triggers line 351.
    // Give bucket(3) + 3 iron_ingot + fire_charge(1) -> wait: line 351 returns only if !(kitPick && !have(PICK_IRON))!
    // Give 6 iron_ingot? Line 351 calls spendIron() -> crafts bucket + iron_pickaxe -> returns immediately in 0 legs!
    await f.ctx.iron()
    const tunnels = f.calls.filter(c => c.method === 'tunnel')
    assert.equal(tunnels.length, 0, 'carrying 6 iron_ingot + fire_charge must smelt/spend and return in 0 tunnels (no 8th-ingot descent)')
    assert.equal(f.inventory.bucket, 1)
    assert.equal(f.inventory.iron_pickaxe, 1)
  }

  // Part B: underground at y=16, starts with 2 raw_iron (not enough for bucket+pick), hits 7/8 during tunnel leg 1,
  // then finds no 8th ingot -> must stop within <= 3 total tunnels (1 to hit 7/8 + at most 2 extra for shield) and NEVER mine gravel when fire_charge is held.
  {
    const f = runIronFixture({
      inventory: { stone_pickaxe: 2, stick: 8, torch: 16, fire_charge: 3 },
      pos: { x: 100, y: 16, z: 100 },
      surface: false
    })
    let leg = 0
    const origAct = f.ctx.act
    f.ctx.act = async (method: string, params: any = {}) => {
      const r = await origAct(method, params)
      if (method === 'tunnel') {
        leg++
        if (leg === 1) f.inventory.raw_iron = (f.inventory.raw_iron || 0) + 6 // 6 raw_iron + fire_charge(1) = 7/8 (coreWant=7!)
      }
      return r
    }
    await f.ctx.iron()
    const tunnels = f.calls.filter(c => c.method === 'tunnel')
    const gravelMines = f.calls.filter(c => c.method === 'mine' && paramsIsGravel(c.params))
    assert.ok(tunnels.length <= 3, `must stop after <=2 extra shield legs (<=3 total), got ${tunnels.length}`)
    assert.equal(gravelMines.length, 0, `must NOT mine gravel when fire_charge is held, got ${gravelMines.length}`)
  }

  // Part C: same as Part B, EXCEPT confirmed surface lava (skyLavaSeen) is waiting -> 0 extra shield legs (stops right after leg 1)!
  {
    const f = runIronFixture({
      inventory: { stone_pickaxe: 2, stick: 8, torch: 16, fire_charge: 3 },
      pos: { x: 100, y: 16, z: 100 },
      surface: false,
      skyLavaSeen: { x: 115, y: 66, z: 86 }
    })
    let leg = 0
    const origAct = f.ctx.act
    f.ctx.act = async (method: string, params: any = {}) => {
      const r = await origAct(method, params)
      if (method === 'tunnel') {
        leg++
        if (leg === 1) f.inventory.raw_iron = (f.inventory.raw_iron || 0) + 6 // 7/8 = coreWant
      }
      return r
    }
    await f.ctx.iron()
    const tunnels = f.calls.filter(c => c.method === 'tunnel')
    assert.equal(tunnels.length, 1, `with confirmed skyLavaSeen, must stop immediately once coreWant(7) is hit (0 extra shield legs), got ${tunnels.length}`)
  }
})

function paramsIsGravel (p: any): boolean {
  return !!p && /gravel/.test(String(p.block || ''))
}

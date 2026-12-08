'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'

const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const Block = require('prismarine-block')(mcData)

import { digStairs } from '../src/actions/dig-down'
import { partSource, statementOf } from './source-fixture'
import { CAMPAIGN, campaignRequire, campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W17C-1: deepCast crafts 2 stone pickaxes BEFORE spares(300) / descend(DEEP_Y)
// ============================================================================

test('W17C-1: deepCast mines stone and crafts 2 stone_pickaxes before spares(300) when only wooden_pickaxe is held (w17b-l2-ow slot-3)', async () => {
  const source = campaignTs()
  const deepCastCode = statementOf(source, 'async function deepCast (')
  const order: string[] = []
  const inv: Record<string, number> = {
    water_bucket: 1, flint_and_steel: 1, wooden_pickaxe: 1, cobblestone: 1, acacia_log: 4, stick: 2, crafting_table: 1
  }
  const st: any = { pos: { x: 195, y: 67, z: 4 }, health: 20, food: 20, inventory: inv }
  const sitObj: any = { pickLeft: 51, surface: true }
  const knownObj: any = { portal: null, lava: null }

  const ctx: any = {
    process: { env: { ND_OW_HEAR: '0', ND_OW_KIT_FRAME: '0' } },
    OW_HEAR: false,
    DEEP_Y: -54,
    strategyInterrupted: false,
    state: st,
    sit: sitObj,
    died: false,
    known: knownObj,
    descendLava: null,
    deepLava: null,
    heardLava: null,
    deepBad: [],
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
    y: () => st.pos.y,
    dim: () => 'overworld',
    lighter: () => 1,
    near3: (p: any, r: number) => !!p && Math.hypot(p.x - st.pos.x, p.y - st.pos.y, p.z - st.pos.z) <= r,
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    mobInTheWay: async () => false,
    cavesFoes: () => '',
    recoverGuard: async () => {},
    unclutter: async () => {},
    ensurePreNetherKit: async () => {},
    setWaterDeepFailAt: () => {},
    log: () => {},
    sticks: async (n: number) => {
      order.push(`sticks:${n}`)
      inv.stick = Math.max(inv.stick || 0, n)
    },
    craft: async (item: string) => {
      order.push(`craft:${item}`)
      if (item === 'stone_pickaxe' && (inv.cobblestone || 0) >= 3 && (inv.stick || 0) >= 2) {
        inv.cobblestone -= 3
        inv.stick -= 2
        inv.stone_pickaxe = (inv.stone_pickaxe || 0) + 1
        sitObj.pickLeft += 131
        return true
      }
      return false
    },
    spares: async (swings: number) => {
      order.push(`spares:${swings}:stone=${inv.stone_pickaxe || 0}`)
    },
    descend: async (toY: number) => {
      order.push(`descend:${toY}:stone=${inv.stone_pickaxe || 0}`)
      st.pos.y = toY
      ctx.descendLava = { x: 195, y: -55, z: 4 }
    },
    castForKit: async () => {
      knownObj.portal = { x: 195, y: -54, z: 4 }
      return { status: 'done', detail: { built: true } }
    },
    act: async (skill: string, params: any = {}) => {
      if (skill === 'mine' && params.block === 'stone') {
        order.push(`mine:stone:${params.count}`)
        inv.cobblestone = (inv.cobblestone || 0) + params.count
        return { status: 'done', detail: { dug: params.count } }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(
    transformSync(deepCastCode + '\nthis.deepCast = deepCast', { loader: 'ts' }).code,
    cjsContext(withSetters(ctx))
  )
  await ctx.deepCast()

  assert.equal(inv.stone_pickaxe, 2, `must craft 2 stone_pickaxes before shaft descent, got ${inv.stone_pickaxe}`)
  const sparesEntry = order.find(e => e.startsWith('spares:300:'))
  const descendEntry = order.find(e => e.startsWith('descend:-54:'))
  assert.equal(sparesEntry, 'spares:300:stone=2', `spares(300) must see 2 stone_pickaxes already crafted; order=${JSON.stringify(order)}`)
  assert.equal(descendEntry, 'descend:-54:stone=2', `descend(-54) must start with 2 stone_pickaxes; order=${JSON.stringify(order)}`)
})

// ============================================================================
// W17C-2: digStairs clears oak_trapdoor at feet & rotates 90 deg on blocked face
// ============================================================================

test('W17C-2: digStairs breaks trapping oak_trapdoor at feet and rotates 90 deg clockwise when first direction cannot step (w17b-l2-ow slot-1)', async () => {
  const keyOf = (p: any) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`

  // Part A: oak_trapdoor in feet cell blocks initial forward motion until broken -> digStairs breaks it & steps down!
  {
    const world = new Map<string, string>([
      ['14,63,-1', 'oak_trapdoor'],
      ['14,64,-1', 'air'],
      ['14,65,-1', 'air']
    ])
    const dug: string[] = []
    let clearCalls = 0
    const invItems = [
      { ...mcData.itemsByName.stone_pickaxe, type: mcData.itemsByName.stone_pickaxe.id, count: 1, slot: 36, durabilityUsed: 0 },
      { ...mcData.itemsByName.cobblestone, type: mcData.itemsByName.cobblestone.id, count: 16, slot: 37 }
    ]
    const bot: any = {
      registry: mcData,
      health: 20,
      food: 20,
      entities: {},
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entity: { position: new Vec3(14.5, 63, -0.5), onGround: true, height: 1.8, isInWater: false, yaw: 0, pitch: 0 },
      heldItem: invItems[0],
      inventory: { items: () => invItems, slots: Object.fromEntries(invItems.map(i => [i.slot, i])) },
      blockAt: (p: any) => {
        const pos = p.floored()
        const name = world.get(keyOf(pos)) || 'stone'
        const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0)
        b.position = pos
        b.shapes = b.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []
        return b
      },
      look: async () => {},
      lookAt: async (pt: any) => { bot._lookTarget = pt },
      equip: async (it: any) => { bot.heldItem = it },
      dig: async (b: any) => {
        dug.push(`${b.name}@${keyOf(b.position)}`)
        world.set(keyOf(b.position), 'air')
      },
      setControlState: (k: string, v: boolean) => {
        // While oak_trapdoor is still at (14,63,-1), forward movement is blocked; once broken, bot steps cleanly!
        if (k === 'forward' && v && world.get('14,63,-1') === 'air' && bot._lookTarget) {
          bot.entity.position = new Vec3(14.5, 62, -1.5)
        }
      },
      clearControlStates: () => { clearCalls++ },
      stopDigging: () => {},
      pathfinder: { setGoal: () => {} }
    }
    const session: any = { bot, mcData, cfg: { fairPlay: true }, journal: { state: { places: {} }, patch: () => {}, append: () => {} } }
    const r: any = await digStairs(session, { aborted: false, onAbort: [] }, { depth: 1, direction: 'north', torchEvery: 0, nightWork: false })
    assert.equal(r.stopped, undefined, `must break oak_trapdoor and descend, got: ${r.stopped}`)
    assert.ok(clearCalls >= 1, 'must clear control states before stepping')
    assert.ok(dug.includes('oak_trapdoor@14,63,-1'), `must break trapping oak_trapdoor at feet, dug=${JSON.stringify(dug)}`)
  }

  // Part B: north direction permanently refuses stepping, east works -> digStairs rotates clockwise to east!
  {
    const world = new Map<string, string>([
      ['14,60,-1', 'air'],
      ['14,61,-1', 'air'],
      ['14,62,-1', 'air']
    ])
    const invItems = [
      { ...mcData.itemsByName.stone_pickaxe, type: mcData.itemsByName.stone_pickaxe.id, count: 1, slot: 36, durabilityUsed: 0 },
      { ...mcData.itemsByName.cobblestone, type: mcData.itemsByName.cobblestone.id, count: 16, slot: 37 }
    ]
    const bot: any = {
      registry: mcData,
      health: 20,
      food: 20,
      entities: {},
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entity: { position: new Vec3(14.5, 60, -0.5), onGround: true, height: 1.8, isInWater: false, yaw: 0, pitch: 0 },
      heldItem: invItems[0],
      inventory: { items: () => invItems, slots: Object.fromEntries(invItems.map(i => [i.slot, i])) },
      blockAt: (p: any) => {
        const pos = p.floored()
        const name = world.get(keyOf(pos)) || 'stone'
        const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0)
        b.position = pos
        b.shapes = b.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []
        return b
      },
      look: async () => {},
      lookAt: async (pt: any) => { bot._lookTarget = pt },
      equip: async (it: any) => { bot.heldItem = it },
      dig: async (b: any) => { world.set(keyOf(b.position), 'air') },
      setControlState: (k: string, v: boolean) => {
        // Block stepping north (z < -1), allow stepping east (x > 15)!
        if (k === 'forward' && v && bot._lookTarget && bot._lookTarget.x > 15) {
          bot.entity.position = new Vec3(15.5, 59, -0.5)
        }
      },
      clearControlStates: () => {},
      stopDigging: () => {},
      pathfinder: { setGoal: () => {} }
    }
    const session: any = { bot, mcData, cfg: { fairPlay: true }, journal: { state: { places: {} }, patch: () => {}, append: () => {} } }
    const r: any = await digStairs(session, { aborted: false, onAbort: [] }, { depth: 1, direction: 'north', torchEvery: 0, nightWork: false })
    assert.equal(r.stopped, undefined, `must rotate clockwise from blocked north to east, got: ${r.stopped}`)
    assert.equal(Math.floor(bot.entity.position.x), 15)
    assert.equal(Math.floor(bot.entity.position.y), 59)
  }
})

// ============================================================================
// W17C-3: iron catches descend error in 1x1 open-sky pit, tunnels out, and grabs surface fuel
// ============================================================================

test('W17C-3: iron escapes open-sky 1x1 pit via lateral tunnel when descend throws, and chops surface logs before smelting carried raw_iron', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")

  // Part A: descend(16) throws "не смог отойти от воды" inside open-sky pit (sit.surface=true, y=58) -> tunnels out & re-descends to y=16!
  {
    const inventory: Record<string, number> = { stone_pickaxe: 2, stick: 6, torch: 8, flint_and_steel: 1 }
    const pos = { x: 14, y: 58, z: -1 }
    const sit = { surface: true, night: false, pickLeft: 240, free: 20 }
    const actions: string[] = []
    let descendCount = 0
    const noop = async () => {}

    const ctx: any = {
      process: { env: { ND_OW_IRON_SNAKE: '1', ND_OW_IRON_MEMORY: '0', ND_OW_FAST_KIT: '1' } },
      OW_DEEP: true, OW_HEAR: false, castSurfaceFailed: false, fightGearWanted: false,
      known: {}, skyLavaSeen: null,
      state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
      sit, died: false, strategyInterrupted: false, ironRuns: 0, ironLeg: 0, ironBlocked: new Set(), stage: 'iron',
      LOGS: /_(log|stem)$/, COBBLE: /^cobblestone$/, FOOD: /^cooked_/, PICK_IRON: /^(iron|diamond)_pickaxe$/,
      ARMOR_SLOT: {}, ARMOR_COST: {}, FOOD_STOCK: 6,
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
      y: () => pos.y, dim: () => 'overworld', portalBuckets: () => 1, lighter: () => true, rodsNow: () => 0,
      fightReady: () => false, worn: () => true, gearWorth: () => ({ missing: false, take: false, line: '' }),
      weakAndHungry: () => false, owFastTrack: () => true, foodUnits: () => 10, woodNow: () => 6,
      goldOn: () => false, shieldOn: () => true,
      sense: noop, refresh: noop, readMemory: noop, cook: noop, recoverGuard: noop, spares: noop,
      lightUp: noop, mineSeenAll: noop, mobInTheWay: async () => false, torches: noop, bucketOnTheWay: noop,
      listenForLava: noop, ironToSmelt: () => 4, smeltAll: noop, spendIron: noop, wearGold: noop,
      fastIronAnchor: async () => true, earlyFlint: async () => true, toSurface: async () => false,
      nightGuard: noop, nightHold: () => false, lumber: noop, quickHunt: noop, surfaceLavaSurvey: noop,
      setShaftWaterSeen: () => {}, log: () => {}, unclutter: noop,
      descend: async () => {
        descendCount++
        actions.push(`descend@${pos.x},${pos.y}`)
        if (pos.x === 14) throw new Error('не смог отойти от воды — спуск здесь прекращаю')
        pos.y = 16
        sit.surface = false
        inventory.raw_iron = (inventory.raw_iron || 0) + 4
      },
      act: async (method: string, params: any = {}) => {
        if (method === 'tunnel') {
          actions.push(`tunnel:${params.direction}:${params.length}`)
          pos.x += params.length || 8
          sit.surface = false
          return { status: 'done', detail: { walked: params.length, dug: (params.length || 8) * 2, ores: [] } }
        }
        return { status: 'done', detail: {} }
      },
      defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
    }
    vm.createContext(cjsContext(withSetters(ctx)))
    vm.runInContext(ironStage, ctx)
    await ctx.iron()

    assert.equal(descendCount, 2, `must catch pit error, tunnel out, and re-descend; actions=${JSON.stringify(actions)}`)
    assert.ok(actions.includes('tunnel:east:8'), `must tunnel laterally out of open-sky pit, actions=${JSON.stringify(actions)}`)
    assert.equal(pos.y, 16)
  }

  // Part B: on surface with raw_iron=8 and 0 fuel (slot-2) -> chops 3 logs before smeltAll!
  {
    const inventory: Record<string, number> = { raw_iron: 8, flint: 2, stone_pickaxe: 1 }
    const pos = { x: 29, y: 61, z: -181 }
    const sit = { surface: true, night: false, pickLeft: 120, free: 20 }
    const seq: string[] = []
    const noop = async () => {}
    const ctx: any = {
      process: { env: { ND_OW_FAST_KIT: '1' } },
      OW_DEEP: true, OW_HEAR: false, castSurfaceFailed: false, fightGearWanted: false,
      known: {}, skyLavaSeen: null,
      state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
      sit, died: false, strategyInterrupted: false, ironRuns: 0, ironLeg: 0, ironBlocked: new Set(), stage: 'iron',
      LOGS: /_(log|stem)$/, COBBLE: /^cobblestone$/, FOOD: /^cooked_/, PICK_IRON: /^(iron|diamond)_pickaxe$/,
      ARMOR_SLOT: {}, ARMOR_COST: {}, FOOD_STOCK: 6,
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
      y: () => pos.y, dim: () => 'overworld', portalBuckets: () => 1, lighter: () => !!inventory.flint_and_steel, rodsNow: () => 0,
      fightReady: () => false, worn: () => true, gearWorth: () => ({ missing: false, take: false, line: '' }),
      weakAndHungry: () => false, owFastTrack: () => true, foodUnits: () => 10, woodNow: () => 0,
      goldOn: () => false, shieldOn: () => true,
      sense: noop, refresh: noop, readMemory: noop, cook: noop, recoverGuard: noop, spares: noop,
      lightUp: noop, mineSeenAll: noop, mobInTheWay: async () => false, torches: noop, bucketOnTheWay: noop,
      listenForLava: noop, ironToSmelt: () => 4, wearGold: noop,
      fastIronAnchor: async () => true, earlyFlint: async () => true, descend: noop, toSurface: async () => false,
      nightGuard: noop, nightHold: () => false, quickHunt: noop, surfaceLavaSurvey: noop,
      setShaftWaterSeen: () => {}, log: () => {}, unclutter: noop, act: async () => ({ status: 'done', detail: {} }),
      lumber: async (n: number) => { seq.push(`lumber:${n}`); inventory.oak_log = (inventory.oak_log || 0) + n },
      smeltAll: async () => {
        seq.push(`smelt:logs=${inventory.oak_log || 0}`)
        if ((inventory.oak_log || 0) >= 2) {
          inventory.iron_ingot = 4
          inventory.raw_iron -= 4
        }
      },
      spendIron: async () => {
        if ((inventory.iron_ingot || 0) >= 4) {
          inventory.iron_ingot -= 4
          inventory.bucket = 1
          inventory.flint_and_steel = 1
        }
      },
      defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
    }
    vm.createContext(cjsContext(withSetters(ctx)))
    vm.runInContext(ironStage, ctx)
    await ctx.iron()

    assert.deepEqual(seq, ['lumber:3', 'smelt:logs=3'], `must grab surface wood fuel before smeltAll, got ${JSON.stringify(seq)}`)
    assert.equal(inventory.bucket, 1)
  }
})

// ============================================================================
// W17C-4: nightWorkBlocked clears step stall on Y change & flint stops gravel ping-pong
// ============================================================================

test('W17C-4: nightWorkBlocked clears "не смог шагнуть" on vertical move y=60->58 and flint job does not ping-pong after Digging aborted', async () => {
  const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
  const calls: Array<{ method: string; params?: any }> = []
  const inventory: Record<string, number> = {
    water_bucket: 1, stone_pickaxe: 1, cobblestone: 64, gravel: 1, oak_planks: 8
  }
  const ctx: any = {
    process: { env: { ND_NIGHT_WORK_SAFE: '0' } },
    require: campaignRequire,
    path,
    __dirname: path.join(__dirname, '..'),
    state: { pos: { x: 14, y: 60, z: -1 }, health: 20, food: 20, inventory, dimension: 'overworld' },
    sit: { surface: false, night: true, pickLeft: 100, foes: 0, buried: false, inWater: false },
    known: {},
    knownWater: null,
    died: false,
    strategyInterrupted: false,
    stage: '-',
    OW_HEAR: false,
    heardLava: null,
    DEEP_Y: -54,
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    PICK_STONE: /^(stone|iron|diamond)_pickaxe$/,
    PICK_IRON: /^iron_pickaxe$/,
    CAVE_FOES: /^(zombie|skeleton|creeper)$/,
    MOB_BLOCKED: /дойдёт до меня/,
    FOOD: /cooked_/,
    RAW: /^beef$/,
    lavaSourceKnown: false,
    stairEntrance: { y: 64 },
    surfaceShaft: null,
    gameClock: { now: () => 1000 },
    log: () => {},
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
    lighter: () => 0,
    portalBuckets: () => 1,
    READY: { nether: () => false, cast: () => false },
    portalFar: () => 0,
    near3: () => false,
    lavaApproachSeconds: () => 100,
    shieldOn: () => false,
    netherFoodNeed: () => 3,
    readMemory: async () => {},
    refresh: async () => {},
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => true,
    spendIron: async () => {},
    torches: async () => {},
    smeltAll: async () => {},
    cook: async () => {},
    kitWaterHere: async () => false,
    approachCastLava: async () => {},
    castForKit: async () => ({ detail: {} }),
    enterNether: async () => {},
    leaveWater: async () => {},
    waitDugOut: async () => {},
    intelligence: {
      environment: { observe: async () => ({ health: 20 }) },
      registry: { get: () => ({ estimateRisk: () => 0.02 }) }
    },
    structureValue: { SECONDS: { iron: 152 } },
    call: async () => ({ detail: { spots: [] } }),
    act: async (method: string, params?: any) => {
      calls.push({ method, params })
      if (method === 'observe') {
        return { status: 'done', detail: { entities: [], blocks: [{ name: 'gravel', nearest: { x: 14, y: 60, z: -2 } }] } }
      }
      if (method === 'flint_grind') {
        inventory.gravel = 0
        return { status: 'done', detail: { stopped: 'не копается: Digging aborted' } }
      }
      if (method === 'mine' && params?.block === 'gravel') {
        inventory.gravel = 1
        return { status: 'done', detail: { dug: 1 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(
    transformSync(nightWork + '\nthis.work = nightWorkStep; this.blocked = nightWorkBlocked; this.failures = nightWorkFailures', { loader: 'ts' }).code,
    cjsContext(withSetters(ctx))
  )

  // Part A: "не смог шагнуть" recorded at (14,60,-1) blocks at (14,60,-1) ONLY, NOT at (14,58,-1)!
  ctx.failures.set('down:north', {
    at: { x: 14, y: 60, z: -1 },
    cause: '0',
    why: 'не смог шагнуть на ступеньку',
    need: null,
    mouth: null,
    dependency: ''
  })
  assert.equal(ctx.blocked('down:north', '0'), true, 'must stay blocked on the exact same cell (14,60,-1)')
  ctx.state.pos.y = 58
  assert.equal(ctx.blocked('down:north', '0'), false, 'must unblock after moving 2 blocks down to (14,58,-1)')

  // Part B: flint_grind fails (gravel 1->0), mine gravel picks it up (0->1) -> flint_grind must NOT re-fire at same cell!
  ctx.state.pos.y = 60
  await ctx.work() // runs flint_grind -> fails, gravel becomes 0
  await ctx.work() // runs mine gravel -> gravel becomes 1
  await ctx.work() // must NOT run flint_grind again!
  const flintGrindCalls = calls.filter(c => c.method === 'flint_grind').length
  assert.equal(flintGrindCalls, 1, `flint_grind must NOT ping-pong after Digging aborted, ran ${flintGrindCalls} times`)
})

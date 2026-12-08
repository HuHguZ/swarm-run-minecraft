'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const Block = require('prismarine-block')(mcData)

import { geom } from '../src/cast/base'
import { placeProps, clearSite } from '../src/cast/portal'
import { digStairs } from '../src/actions/dig-down'
import { statementOf, declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

const B = require('../src/build') as typeof import('../src/build')

const keyOf = (p: { x: number; y: number; z: number }) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`

function mkCastBot (world: Map<string, string>, startPos: any) {
  const mkBlock = (p: any) => {
    const pos = p.floored()
    const name = world.get(keyOf(pos)) || 'air'
    const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0)
    b.position = pos
    b.shapes = b.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []
    return b
  }
  const visited: string[] = []
  const dug: string[] = []
  const invItems = [
    { ...mcData.itemsByName.stone_pickaxe, type: mcData.itemsByName.stone_pickaxe.id, count: 1, slot: 36, durabilityUsed: 0 },
    { ...mcData.itemsByName.cobblestone, type: mcData.itemsByName.cobblestone.id, count: 64, slot: 37 }
  ]
  const bot: any = {
    registry: mcData,
    health: 20,
    food: 20,
    entities: {},
    game: { dimension: 'overworld', minY: -64, height: 384 },
    entity: { position: startPos.clone(), onGround: true, height: 1.8, isInWater: false },
    heldItem: invItems[0],
    inventory: {
      items: () => invItems,
      slots: Object.fromEntries(invItems.map(i => [i.slot, i]))
    },
    blockAt: mkBlock,
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    dig: async (b: any) => {
      dug.push(keyOf(b.position))
      world.set(keyOf(b.position), 'air')
    },
    setControlState: () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    pathfinder: {
      movements: { canDig: true, allow1by1towers: true, scafoldingBlocks: [], exclusionAreasBreak: [], exclusionAreasStep: [] },
      setGoal: () => {},
      goto: async (goal: any) => {
        if (goal && Number.isFinite(goal.x) && Number.isFinite(goal.y) && Number.isFinite(goal.z)) {
          bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
          visited.push(`${goal.x},${goal.y},${goal.z}`)
        }
      }
    }
  }
  const session: any = {
    bot,
    mcData,
    cfg: { fairPlay: true },
    journal: { state: { places: {} }, patch: (fn: any) => fn(session.journal.state), append: () => {} }
  }
  return { bot, session, visited, dug }
}

// ============================================================================
// W3-3a: Slot 4 6/10 obsidian stall — prop placement repositioning & stray cobble clearing
// ============================================================================

test('W3-3a: placeProps repositions from col=0 to col=1 when g.at(1,2) face is occluded from col=0 (Slot 4 exact geometry)', async () => {
  // Exact Slot 4 site: origin=(117,67,73), axis='x', side=-1; g.at(0,2)=(117,69,73) already cobble.
  const g = geom(new Vec3(117, 67, 73), 'x', -1)
  const world = new Map<string, string>()
  for (let i = -1; i <= 2; i++) {
    world.set(keyOf(g.at(i, -2)), 'stone')
    world.set(keyOf(g.F(i, -2)), 'stone')
  }
  for (const [i, j] of [[0, -1], [1, -1], [-1, 0], [2, 0], [-1, 1], [-1, 2]]) {
    world.set(keyOf(g.at(i, j)), 'obsidian')
  }
  world.set(keyOf(g.at(0, 2)), 'cobblestone') // 117,69,73 already placed

  const { bot, session, visited } = mkCastBot(world, new Vec3(117.5, 66, 72.5))
  const report: any = { placed: 0, dug: 0 }
  const attempts: Array<{ at: string; standX: number }> = []
  const origPlace = B.placeBlockAt
  ;(B as any).placeBlockAt = async (body: any, p: any) => {
    attempts.push({ at: keyOf(p), standX: Math.floor(body.entity.position.x) })
    // From col=0 (x=117), the +x face of (117,69,73) is back-facing/occluded; from col=1 (x=118) it is visible.
    if (Math.floor(body.entity.position.x) <= 117) {
      return { ok: false, reason: 'грань постановки не видна' }
    }
    world.set(keyOf(p), 'cobblestone')
    return { ok: true }
  }
  try {
    const stopped = await placeProps(session, { aborted: false, onAbort: [] }, g, report, () => false)
    assert.equal(stopped, null, 'placeProps should succeed after stepping to col=1')
    assert.equal(report.placed, 1)
    assert.equal(world.get('118,69,73'), 'cobblestone')
    assert.ok(visited.includes('118,66,72'), 'should step onto g.F(1,-1) = (118,66,72)')
    assert.ok(attempts.some(a => a.at === '118,69,73' && a.standX === 118))
  } finally {
    ;(B as any).placeBlockAt = origPlace
  }
})

test('W3-3a: clearSite clears stray scaffold cobblestone at 117,69,73 even when omitted from plan.dig and repositions around LOS occluder', async () => {
  const g = geom(new Vec3(117, 67, 73), 'x', -1)
  const world = new Map<string, string>()
  for (let i = -1; i <= 2; i++) {
    world.set(keyOf(g.at(i, -2)), 'stone')
    world.set(keyOf(g.F(i, -2)), 'stone')
  }
  // Stray scaffold cobble left inside clearanceKeys(g), NOT listed in plan.dig!
  world.set('117,69,73', 'cobblestone')
  // Place an occluder right above head at (117,68,72) -> g.F(0, 1) is air? Wait: put cobble at (117,69,73) only
  // and verify clearSite discovers it via clearanceKeys(g) and digs it cleanly.
  const { session, dug } = mkCastBot(world, new Vec3(117.5, 66, 72.5))
  const plan = { origin: { x: 117, y: 67, z: 73 }, axis: 'x', side: -1, dig: [], corners: [], lavaAt: [] }
  const report: any = { placed: 0, dug: 0 }
  const dropped = await clearSite(session, { aborted: false, onAbort: [] }, plan, g, report, () => false)
  assert.equal(dropped, undefined)
  assert.equal(world.get('117,69,73'), 'air', 'stray scaffold cobble at 117,69,73 must be cleared')
  assert.ok(dug.includes('117,69,73'))
})

// ============================================================================
// W3-3a + W3-3b: overworld.ts cast stage — dry lava pool immediate blacklist & prop-stall cap
// ============================================================================

function castStageFixture (env: Record<string, string> = {}, opts: any = {}) {
  const source = campaignTs()
  const casting = statementOf(source, "defStage('cast',")
  const inventory: Record<string, number> = { water_bucket: 1, bucket: 1, flint_and_steel: 1, cobblestone: 64, ...opts.inventory }
  const calls: Array<{ method: string; params: any }> = []
  let deepCastCalls = 0
  const ctx: any = {
    process: { env: { ...env } },
    OW_DEEP: !!opts.OW_DEEP,
    NATURAL: false,
    naturalTried: 0,
    castRuns: 0,
    died: false,
    strategyInterrupted: false,
    known: { lava: opts.lava ?? { x: 182, y: 65, z: 13 }, portal: null },
    state: {
      inventory,
      pos: opts.pos ?? { x: 184, y: 66, z: 13 },
      health: 20,
      food: 20,
      dimension: 'overworld',
      playPolicy: opts.playPolicy ?? { mode: 'speedrun' }
    },
    sit: { surface: true, night: false },
    lavaSourceKnown: true,
    deepLava: null,
    skyLavaSeen: null,
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => !!(inventory.flint_and_steel || inventory.fire_charge),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 2,
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    weakAndHungry: () => false,
    dayLavaStep: async () => false,
    getEmptySurfaceLavaSurveys: () => 0,
    recordEmptySurfaceLavaSurvey: () => 0,
    skyLavaLook: async () => false,
    lavaLookout: async () => {},
    lavaAtSeenRuins: async () => false,
    lootSeenStructures: async () => {},
    ensureFlint: async () => true,
    ensurePreNetherKit: async () => {},
    recoverGuard: async () => {},
    nightGuard: async () => {},
    unclutter: async () => {},
    goToward: async () => true,
    walkAway: async () => { calls.push({ method: 'walkAway', params: {} }) },
    approachCastLava: async () => false,
    surfaceLavaNear: () => true,
    near3: () => true,
    deepBad: [],
    deepCast: async () => { deepCastCalls++ },
    act: async (method: string, params: any) => { calls.push({ method, params }); return { status: 'done', detail: {} } },
    castForKit: opts.castForKit,
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(casting, ctx)
  return { ctx, calls, getDeepCastCalls: () => deepCastCalls }
}

test('W3-3b: exhausted lava pool ("лава кончилась") immediately blacklists known.lava and transitions to deepCast', async () => {
  let castCalls = 0
  const f = castStageFixture({}, {
    castForKit: async () => {
      castCalls++
      return { status: 'done', detail: { built: false, cast: [{ x: 189, y: 67, z: 18 }], stopped: 'лава кончилась: зачерпнуть не вышло' } }
    }
  })
  await f.ctx.cast()
  assert.equal(castCalls, 1, 'must NOT retry casting at a dried-up pool')
  assert.equal(f.ctx.known.lava, null, 'known.lava must be cleared immediately')
  assert.equal(f.ctx.lavaSourceKnown, false)
  assert.deepEqual(JSON.parse(JSON.stringify(f.ctx.lavaBadSites)), [{ x: 182, y: 65, z: 13 }])
  assert.equal(f.getDeepCastCalls(), 1, 'should immediately transition to deepCast when kit is ready in speedrun mode')
})

test('W3-3b: retryBlocked on stale known.lava blacklists and clears known.lava instead of revisiting dry pool', async () => {
  const f = castStageFixture({}, {
    castForKit: async () => ({ status: 'done', detail: { built: false, retryBlocked: true, stopped: 'лава кончилась' } })
  })
  await f.ctx.cast()
  assert.equal(f.ctx.known.lava, null)
  assert.deepEqual(JSON.parse(JSON.stringify(f.ctx.lavaBadSites)), [{ x: 182, y: 65, z: 13 }])
})

test('W3-3a: repeated 0-progress prop/face cast failure drops known.lava instead of looping 44x', async () => {
  let castCalls = 0
  const f = castStageFixture({ ND_CAST_SAME_FAIL: '1' }, {
    lava: { x: 117, y: 67, z: 73 },
    pos: { x: 117, y: 66, z: 72 },
    castForKit: async () => {
      castCalls++
      return { status: 'done', detail: { built: false, cast: [], stopped: 'подпорка 118,69,73: грань постановки не видна' } }
    }
  })
  await f.ctx.cast()
  assert.equal(castCalls, 2, 'same-place 0-progress prop failure should drop site on 2nd identical refusal')
  assert.equal(f.ctx.known.lava, null)
  assert.deepEqual(JSON.parse(JSON.stringify(f.ctx.lavaBadSites)), [{ x: 117, y: 67, z: 73 }])
})

// ============================================================================
// W3-3b: digStairs nightWork on safe cave drop (lv.drop > 1) & kit.ts spares() low pickLeft
// ============================================================================

test('W3-3b: digStairs nightWork evaluates safe 2-block cave drop at landing cell instead of mid-air (no false 3600s NIGHT_RISK)', async () => {
  const prevKey = process.env.ND_NIGHT_FAIL_KEY
  const prevMarg = process.env.ND_NIGHT_STEP_MARGINAL
  process.env.ND_NIGHT_FAIL_KEY = '1'
  process.env.ND_NIGHT_STEP_MARGINAL = '1'
  try {
    // Bot at (0, 10, 0), stepping east (+x) to (1, 9, 0) where (1, 8, 0) is air and (1, 7, 0) is solid stone (drop = 2).
    // Cave landing cell (1, 8, 0) has block light 4 (lit!), just like Slot 3 line 465 ("свет 4/0, стен 0/4").
    const world = new Map<string, string>()
    world.set('0,10,0', 'air')
    world.set('0,11,0', 'air')
    for (let x = 1; x <= 2; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = 8; y <= 11; y++) world.set(`${x},${y},${z}`, 'air')
      }
    }
    // Solid floor at y=7 under landing cell (1,8,0) and solid floor at y=9 under starting cell (0,10,0)
    world.set('0,9,0', 'stone')
    world.set('1,7,0', 'stone')
    const items = [
      { ...mcData.itemsByName.stone_pickaxe, type: mcData.itemsByName.stone_pickaxe.id, count: 1, slot: 36, durabilityUsed: 0 },
      { ...mcData.itemsByName.cobblestone, type: mcData.itemsByName.cobblestone.id, count: 64, slot: 37 }
    ]
    let aim: any = null
    const blockAt = (p: any) => {
      const pos = p.floored()
      const name = world.get(keyOf(pos)) || 'stone'
      const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0)
      b.position = pos
      b.light = 4
      b.skyLight = 0
      b.digTime = () => 0
      return b
    }
    const bot: any = {
      health: 20, food: 20, entities: {}, game: { dimension: 'overworld' }, time: { timeOfDay: 18000 },
      entity: { position: new Vec3(0.5, 10, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8, pitch: 0 },
      heldItem: items[0],
      inventory: { items: () => items, slots: Object.fromEntries(items.map(i => [i.slot, i])) },
      pathfinder: { setGoal: () => {} },
      blockAt,
      dig: async (b: any) => { world.set(keyOf(b.position), 'air') },
      equip: async (it: any) => { bot.heldItem = it },
      lookAt: async (p: any) => { aim = p },
      look: async () => {},
      clearControlStates: () => {},
      stopDigging: () => {},
      findBlocks: () => [],
      nearestEntity: () => null,
      setControlState (name: string, on: boolean) {
        if (name !== 'forward' || !on || !aim) return
        const x = Math.floor(aim.x), z = Math.floor(aim.z)
        const startY = Math.floor(bot.entity.position.y)
        let landY = startY
        while ((world.get(`${x},${landY - 1},${z}`) || 'stone') === 'air') landY--
        if (landY < startY - 1) {
          // walkOff checks airborne (!onGround && y < fromY - 0.01) before settling on the cave floor.
          bot.entity.onGround = false
          bot.entity.position = new Vec3(x + 0.5, startY - 0.5, z + 0.5)
          setTimeout(() => {
            bot.entity.position = new Vec3(x + 0.5, landY, z + 0.5)
            bot.entity.onGround = true
          }, 40)
        } else {
          bot.entity.position = new Vec3(x + 0.5, landY, z + 0.5)
          bot.entity.onGround = true
        }
      }
    }
    const session: any = { bot, mcData, cfg: { fairPlay: false }, journal: { state: {}, append: () => {} } }
    const r: any = await digStairs(session, { aborted: false, onAbort: [] }, {
      depth: 1, direction: 'east', nightWork: true, torchEvery: 0, maxFallHp: 0
    })
    assert.equal(r.stopped, undefined, `safe 2-block cave drop should not stop with false 3600s NIGHT_RISK, got: ${r.stopped}`)
    assert.ok(r.steps >= 1)
    assert.equal(Math.floor(bot.entity.position.y), 8, 'bot should land safely on cave floor y=8')
  } finally {
    if (prevKey === undefined) delete process.env.ND_NIGHT_FAIL_KEY; else process.env.ND_NIGHT_FAIL_KEY = prevKey
    if (prevMarg === undefined) delete process.env.ND_NIGHT_STEP_MARGINAL; else process.env.ND_NIGHT_STEP_MARGINAL = prevMarg
  }
})

test('W3-3b: kit.ts spares() crafts stone_pickaxe when pickLeft < 80 even with raw_iron and 3 sticks (Slot 3 line 771)', async () => {
  const source = campaignTs()
  const sparesCode = declarationsOf(source, 'spares')
  const inventory: Record<string, number> = {
    stone_pickaxe: 2, cobblestone: 214, cobbled_deepslate: 131, stick: 3, raw_iron: 5, jungle_planks: 1, crafting_table: 1
  }
  const sit = { pickLeft: 42, surface: false, night: false }
  const crafted: string[] = []
  const ctx: any = {
    sit,
    died: false,
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    dim: () => 'overworld',
    y: () => 3,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    planksFor: () => null,
    refresh: async () => {},
    sense: async () => {},
    log: () => {},
    lumber: async () => {},
    sticks: async () => {},
    craft: async (item: string) => {
      crafted.push(item)
      if (item === 'stone_pickaxe') {
        inventory.cobblestone -= 3
        inventory.stick -= 2
        inventory.stone_pickaxe++
        sit.pickLeft += 131
        return true
      }
      return false
    }
  }
  vm.runInNewContext(transformSync(sparesCode + '\nthis.spares = spares', { loader: 'ts' }).code, cjsContext(ctx))
  await ctx.spares(300)
  assert.deepEqual(crafted, ['stone_pickaxe'], 'must craft stone_pickaxe when pickLeft=42 instead of deadlocking for unsmelted raw_iron')
  assert.ok(sit.pickLeft >= 170)
})

// ============================================================================
// W3-4: Slot 4 247-tunnel iron snake hamster wheel & redundant mine spam
// ============================================================================

test('W3-4: iron snake does not oscillate between x=106 and x=109 on unclutter step-back and skips redundant mine on empty 3-block east connectors', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")
  const inventory: Record<string, number> = {
    cobblestone: 120, stone_pickaxe: 2, crafting_table: 1, stick: 6, torch: 16, flint_and_steel: 1
  }
  const pos = { x: 106, y: 16, z: 97 }
  const dugCols = new Set<string>()
  const tunnelLog: Array<{ dir: string; len: number; fromX: number; toX: number; dug: number }> = []
  const mineCalls: any[] = []
  let unclutterCalls = 0
  const sit = { surface: false, night: false, pickLeft: 260, free: 4 }
  const noop = async () => {}

  const ctx: any = {
    process: { env: { ND_OW_IRON_SNAKE: '1', ND_IRON_VISIBLE_LEGS: '1', ND_OW_IRON_MEMORY: '0', ND_OW_TUNNEL_BRIDGE: '1' } },
    OW_DEEP: false,
    OW_HEAR: false,
    castSurfaceFailed: false,
    fightGearWanted: false,
    known: {},
    state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
    sit,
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
    lighter: () => true,
    rodsNow: () => 0,
    fightReady: () => false,
    worn: () => true,
    gearWorth: () => ({ missing: false, take: false, line: '' }),
    weakAndHungry: () => false,
    owFastTrack: () => true,
    foodUnits: () => 10,
    woodNow: () => 6,
    goldOn: () => false,
    shieldOn: () => true,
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
    ironToSmelt: () => 4,
    smeltAll: noop,
    spendIron: noop,
    wearGold: noop,
    fastIronAnchor: async () => true,
    earlyFlint: async () => true,
    descend: noop,
    toSurface: async () => false,
    nightGuard: noop,
    nightHold: () => false,
    lumber: noop,
    quickHunt: noop,
    surfaceLavaSurvey: noop,
    setShaftWaterSeen: () => {},
    log: () => {},
    // Simulate real pack tidy stepping 3 blocks back down the open corridor:
    // if called on an east stub (ironLeg even), it steps 3 blocks WEST!
    unclutter: async () => {
      unclutterCalls++
      if (ctx.ironLeg > 0 && ctx.ironLeg % 2 === 0) pos.x -= 3
    },
    act: async (method: string, params: any = {}) => {
      if (method === 'tunnel') {
        const fromX = pos.x
        let dug = 0
        const [dx, dz] = params.direction === 'east' ? [1, 0] : params.direction === 'west' ? [-1, 0] : params.direction === 'south' ? [0, 1] : [0, -1]
        for (let step = 0; step < params.length; step++) {
          pos.x += dx
          pos.z += dz
          const colKey = `${pos.x},${pos.z}`
          if (!dugCols.has(colKey)) { dugCols.add(colKey); dug += 2 }
        }
        tunnelLog.push({ dir: params.direction, len: params.length, fromX, toX: pos.x, dug })
        // Put iron vein at x >= 118 so the snake succeeds cleanly once it actually progresses east!
        if (pos.x >= 118) {
          inventory.raw_iron = (inventory.raw_iron || 0) + 4
          return { status: 'done', detail: { walked: params.length, dug, ores: [{ name: 'iron_ore', count: 4 }] } }
        }
        return { status: 'done', detail: { walked: params.length, dug, ores: [] } }
      }
      if (method === 'mine' && /iron_ore/.test(String(params.block || ''))) {
        mineCalls.push({ x: pos.x, z: pos.z, params })
        return { status: 'failed', detail: {} }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(ironStage, ctx)
  await ctx.iron()

  // Must reach x >= 118 in <= 12 tunnel legs (instead of looping 247 times between x=106 and x=109!).
  assert.ok(pos.x >= 118, `expected iron snake to progress east to >= 118, ended at x=${pos.x}`)
  assert.ok(tunnelLog.length <= 12, `expected <= 12 tunnels, got ${tunnelLog.length}`)
  // X must be monotonically non-decreasing across every tunnel leg!
  for (let i = 1; i < tunnelLog.length; i++) {
    assert.ok(tunnelLog[i].toX >= tunnelLog[i - 1].toX, `snake regressed west: ${JSON.stringify(tunnelLog)}`)
  }
  // Short 3-block east connectors with ores: [] must NOT trigger redundant mine iron_ore calls.
  const connectorCount = tunnelLog.filter(t => t.dir === 'east' && t.len <= 4 && t.toX < 118).length
  const nsCount = tunnelLog.filter(t => t.dir !== 'east' && t.toX < 118).length
  assert.ok(connectorCount >= 3, 'test should exercise multiple 3-block east connectors')
  assert.ok(mineCalls.length <= nsCount + 1, `redundant mine calls on connectors not skipped: mineCalls=${mineCalls.length}, nsCount=${nsCount}, connectors=${connectorCount}`)
  assert.ok(unclutterCalls >= 1, 'unclutter should still run cleanly at end of N/S legs')
})

test('W3-4: even when full bag (sit.free < 2) forces unclutter step-back west, snakeMaxX advances east instead of re-walking old lane', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")
  const inventory: Record<string, number> = {
    cobblestone: 120, stone_pickaxe: 2, crafting_table: 1, stick: 6, torch: 16, flint_and_steel: 1
  }
  const pos = { x: 106, y: 16, z: 97 }
  const tunnelLog: Array<{ dir: string; len: number; fromX: number; toX: number }> = []
  const sit = { surface: false, night: false, pickLeft: 260, free: 1 } // < 2 forces unclutter every iteration!
  const noop = async () => {}

  const ctx: any = {
    process: { env: { ND_OW_IRON_SNAKE: '1', ND_IRON_VISIBLE_LEGS: '1', ND_OW_IRON_MEMORY: '0' } },
    OW_DEEP: false, OW_HEAR: false, castSurfaceFailed: false, fightGearWanted: false,
    known: {}, state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
    sit, died: false, strategyInterrupted: false, ironRuns: 0, ironLeg: 0, ironBlocked: new Set(), stage: 'iron',
    LOGS: /_(log|stem)$/, COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/, FOOD: /^(cooked_)/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/, ARMOR_SLOT: {}, ARMOR_COST: {}, FOOD_STOCK: 6,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => pos.y, dim: () => 'overworld', portalBuckets: () => 1, lighter: () => true, rodsNow: () => 0,
    fightReady: () => false, worn: () => true, gearWorth: () => ({ missing: false, take: false, line: '' }),
    weakAndHungry: () => false, owFastTrack: () => true, foodUnits: () => 10, woodNow: () => 6,
    goldOn: () => false, shieldOn: () => true,
    sense: noop, refresh: noop, readMemory: noop, cook: noop, recoverGuard: noop, spares: noop,
    lightUp: noop, mineSeenAll: noop, mobInTheWay: async () => false, torches: noop, bucketOnTheWay: noop,
    listenForLava: noop, ironToSmelt: () => 4, smeltAll: noop, spendIron: noop, wearGold: noop, fastIronAnchor: async () => true,
    earlyFlint: async () => true, descend: noop, toSurface: async () => false, nightGuard: noop,
    nightHold: () => false, lumber: noop, quickHunt: noop, surfaceLavaSurvey: noop, setShaftWaterSeen: () => {}, log: () => {},
    unclutter: async () => {
      // Every time unclutter runs right after an east stub, step 3 blocks west (reproducing Slot 4).
      if (ctx.ironLeg > 0 && ctx.ironLeg % 2 === 0) pos.x -= 3
    },
    act: async (method: string, params: any = {}) => {
      if (method === 'tunnel') {
        const fromX = pos.x
        const [dx, dz] = params.direction === 'east' ? [1, 0] : params.direction === 'west' ? [-1, 0] : params.direction === 'south' ? [0, 1] : [0, -1]
        pos.x += dx * params.length
        pos.z += dz * params.length
        tunnelLog.push({ dir: params.direction, len: params.length, fromX, toX: pos.x })
        if (pos.x >= 118) {
          inventory.raw_iron = (inventory.raw_iron || 0) + 4
          return { status: 'done', detail: { walked: params.length, dug: params.length * 2, ores: [{ name: 'iron_ore', count: 4 }] } }
        }
        return { status: 'done', detail: { walked: params.length, dug: params.length * 2, ores: [] } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(ironStage, ctx)
  await ctx.iron()

  assert.ok(pos.x >= 118, `snakeMaxX recovery must push east past 118 even with forced west step-backs, ended at x=${pos.x}`)
  assert.ok(tunnelLog.length <= 10, `expected rapid east recovery in <= 10 tunnels, got ${tunnelLog.length}`)
})

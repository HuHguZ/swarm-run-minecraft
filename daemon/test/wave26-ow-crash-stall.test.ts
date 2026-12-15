'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import vm = require('node:vm')
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import * as castWalk from '../src/cast/walk'
import * as craftMod from '../src/actions/craft'

const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

// ============================================================================
// W26-1 (P0 — w25-l3-fullrun daemon-2.err.log): cast/walk.ts exclusionAreasStep
//        and exclusionAreasBreak must guard undefined block / block.position
// ============================================================================

test('W26-1: cast/walk exclusionAreasStep and exclusionAreasBreak do not throw on unloaded blocks without position', async () => {
  const results: any = {}
  const mv: any = {
    canDig: true,
    allow1by1towers: true,
    scafoldingBlocks: [1],
    exclusionAreasBreak: [],
    exclusionAreasStep: []
  }
  const bot: any = {
    entity: { position: new Vec3(10, -54, 10), height: 1.8 },
    _ndCastHoles: new Set(['12,-54,10']),
    blockAt: () => ({ name: 'deepslate', boundingBox: 'block' }),
    pathfinder: {
      movements: mv,
      setGoal: () => {},
      goto: async () => {
        const breakFn = mv.exclusionAreasBreak[mv.exclusionAreasBreak.length - 1]
        const stepFn = mv.exclusionAreasStep[mv.exclusionAreasStep.length - 1]
        const unloaded = { replaceable: false, safe: false, physical: false } // Movements.getBlock() dummy object
        results.stepNull = stepFn(null)
        results.stepUnloaded = stepFn(unloaded)
        results.stepHole = stepFn({ position: new Vec3(12, -54, 10) })
        results.stepSafe = stepFn({ position: new Vec3(11, -54, 10) })
        results.breakNull = breakFn(null)
        results.breakUnloaded = breakFn(unloaded)
        results.breakFloor = breakFn({ position: new Vec3(11, -55, 10) })
      }
    }
  }

  const ok = await castWalk.walk(bot, { aborted: false }, { x: 11, y: -54, z: 10 }, 5000)
  assert.equal(ok, true)
  assert.equal(results.stepNull, 0)
  assert.equal(results.stepUnloaded, 0)
  assert.equal(results.stepHole, 100)
  assert.equal(results.stepSafe, 0)
  assert.equal(results.breakNull, 100)
  assert.equal(results.breakUnloaded, 100)
  assert.equal(results.breakFloor, 100)
  assert.equal(mv.exclusionAreasStep.length, 0, 'must restore saved exclusionAreasStep in finally')
  assert.equal(mv.exclusionAreasBreak.length, 0, 'must restore saved exclusionAreasBreak in finally')
})

// ============================================================================
// W26-2 (P0 — w25-l3-fullrun slot-4@42m 9/10 obsidian): refillLava uses
//        bot._ndCastHoles as fallback seeds when castPlan.lavaAt is empty
//        and retries walk with clearance:true when clearance:false fails
// ============================================================================

test('W26-2: refillLava falls back to _ndCastHoles when castPlan.lavaAt is empty and retries walk with clearance:true', async () => {
  const prevSafe = process.env.ND_CAST_SAFE
  const prevFrame = process.env.ND_OW_KIT_FRAME
  process.env.ND_CAST_SAFE = '0'
  process.env.ND_OW_KIT_FRAME = '0'
  try {
    const canDigTrace: boolean[] = []
    const mv: any = {
      canDig: true,
      allow1by1towers: true,
      scafoldingBlocks: [1],
      exclusionAreasBreak: [],
      exclusionAreasStep: []
    }
    const world = new Map<string, any>()
    const setBlk = (x: number, y: number, z: number, name: string, props: any = {}) => {
      const bb = name === 'air' || name === 'lava' ? 'empty' : 'block'
      world.set(`${x},${y},${z}`, { name, boundingBox: bb, position: new Vec3(x, y, z), metadata: 0, getProperties: () => props })
    }
    // Solid floor at y=-55 around bot (70,-54,44) and lava at (74,-55,44) + live connected source at (75,-55,44)
    for (let x = 68; x <= 77; x++) {
      for (let z = 42; z <= 46; z++) {
        setBlk(x, -55, z, 'deepslate')
        setBlk(x, -54, z, 'air')
        setBlk(x, -53, z, 'air')
      }
    }
    // Scooped lava cell at 74,-55,44 (flowing lava level 1) adjacent to live source 75,-55,44 (level 0)
    setBlk(74, -55, 44, 'lava', { level: 1 })
    setBlk(75, -55, 44, 'lava', { level: 0 })

    const inv = [
      { name: 'water_bucket', type: mcData.itemsByName.water_bucket.id, count: 1 },
      { name: 'bucket', type: mcData.itemsByName.bucket.id, count: 1 }
    ]
    const bot: any = {
      registry: mcData,
      game: { dimension: 'overworld', minY: -64, height: 384 },
      world: { getColumn: () => null },
      entity: { position: new Vec3(70.5, -54, 44.5), height: 1.8, onGround: true },
      entities: {},
      _ndCastHoles: new Set(['74,-55,44']),
      inventory: { items: () => inv },
      blockAt: (p: any) => world.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || { name: 'deepslate', boundingBox: 'block', position: p, metadata: 0, getProperties: () => ({}) },
      findBlocks: () => [],
      lookAt: async () => {},
      equip: async () => {},
      activateItem: () => {},
      pathfinder: {
        movements: mv,
        setGoal: () => {},
        goto: async () => {
          canDigTrace.push(mv.canDig)
          throw new Error('No path to the goal!')
        }
      }
    }
    const session: any = {
      bot,
      mcData,
      castPlan: { origin: { x: 70, y: -54, z: 44 }, axis: 'z', side: 1, windows: true, lavaAt: [] },
      journal: { patch: () => {} }
    }
    const report: any = { trace: [], refills: 0, dug: 0 }
    await castWalk.refillLava(session, { aborted: false }, report)

    assert.ok(canDigTrace.includes(false), 'must attempt non-digging walk first')
    assert.ok(canDigTrace.includes(true), 'must fall back to clearance:true (canDig=true) when non-digging walk fails')
    assert.ok(
      session.castPlan.lavaAt.some((p: any) => p.x === 75 && p.y === -55 && p.z === 44),
      `liveLava must discover connected source (75,-55,44) using _ndCastHoles fallback seeds; lavaAt=${JSON.stringify(session.castPlan.lavaAt)}, trace=${JSON.stringify(report.trace)}`
    )
  } finally {
    if (prevSafe === undefined) delete process.env.ND_CAST_SAFE
    else process.env.ND_CAST_SAFE = prevSafe
    if (prevFrame === undefined) delete process.env.ND_OW_KIT_FRAME
    else process.env.ND_OW_KIT_FRAME = prevFrame
  }
})

// ============================================================================
// W26-3 (P0 — w25-l3-fullrun slot-4@99m..101m): overworld cast stage breaks
//        immediately on unmineable top-clearance ore (deepslate_redstone_ore)
//        instead of looping 35x with stone_pickaxe
// ============================================================================

test('W26-3: overworld cast stage drops lava site and pivots to deepCast on unmineable top-clearance ore', async () => {
  const source = campaignTs()
  const castBlock = source.slice(source.indexOf("defStage('cast'"), source.indexOf("defStage('diamond'"))
  const lavaBadSites: any[] = []
  const deepBad: any[] = []
  let castCalls = 0
  let deepCastCalls = 0
  const ctx: any = {
    process: { env: { ND_CAST_NEEDS_WATER: '1', ND_OW_KIT_FRAME: '1' } },
    OW_DEEP: false,
    NATURAL: false,
    naturalTried: 0,
    died: false,
    strategyInterrupted: false,
    castRuns: 0,
    waterMemoryTried: new Set(),
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    lavaBadSites,
    deepBad,
    skyLavaSeen: null,
    lavaSourceKnown: false,
    known: { portal: false, lava: { x: 88, y: -55, z: 5 } },
    state: { pos: { x: 84, y: -54, z: 15 }, health: 20, food: 20, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: false },
    have: (re: any) => {
      const inv: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 1 }
      if (typeof re === 'string') return inv[re] || 0
      return Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0)
    },
    y: () => -54,
    dim: () => 'overworld',
    lighter: () => true,
    goldOn: () => true,
    weakAndHungry: () => false,
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    dayLavaStep: async () => false,
    skyLavaLook: async () => false,
    lavaLookout: async () => {},
    lavaAtSeenRuins: async () => false,
    lootSeenStructures: async () => {},
    ensureFlint: async () => true,
    goToward: async () => {},
    walkAway: async () => {},
    toSurface: async () => true,
    nightGuard: async () => {},
    recoverGuard: async () => {},
    unclutter: async () => {},
    spares: async () => {},
    approachCastLava: async () => false,
    ensurePreNetherKit: async () => {},
    setLavaSourceKnown: (v: boolean) => { ctx.lavaSourceKnown = v },
    setSkyLookAt: () => {},
    setSkyLavaSeen: (v: any) => { ctx.skyLavaSeen = v },
    setCastSurfaceFailed: () => {},
    getEmptySurfaceLavaSurveys: () => 0,
    recordEmptySurfaceLavaSurvey: () => 1,
    log: () => {},
    act: async () => ({ status: 'done', detail: {} }),
    deepCast: async () => { deepCastCalls++ },
    castForKit: async () => {
      castCalls++
      return {
        status: 'done',
        detail: {
          cast: [],
          site: { origin: { x: 86, y: -54, z: 15 }, axis: 'z', side: -1 },
          stopped: 'расчистка верха: для deepslate_redstone_ore нужна кирка получше (iron_pickaxe / diamond_pickaxe), а в рюкзаке только stone_pickaxe'
        }
      }
    },
    defStage: (_name: string, _ready: any, fn: any) => { ctx._fn = fn }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(castBlock, { loader: 'ts' }).code, c)

  await c._fn()
  assert.equal(castCalls, 1, 'must NOT retry 6x on unmineable deepslate_redstone_ore with stone_pickaxe')
  assert.equal(deepCastCalls, 1, 'must immediately pivot to deepCast for clean lava')
  assert.equal(ctx.known.lava, null, 'must clear known.lava')
  assert.equal(lavaBadSites.length, 1, 'must blacklist bad lava site')
  assert.equal(deepBad.length, 1, 'must push bad lava site into deepBad')
})

// ============================================================================
// W26-4 (P0 — w25-l3-fullrun slot-4): deepCast blacklists deepLava and rotates
//        tunnel direction on unmineable top-clearance ore
// ============================================================================

test('W26-4: deepCast blacklists deepLava and tunnels away on unmineable top-clearance ore', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'deepBad', 'deepCast')
  let castCalls = 0
  const tunnelDirs: string[] = []
  const ctx: any = {
    process: { env: { ND_OW_KIT_FRAME: '1' } },
    OW_HEAR: false,
    DEEP_Y: -54,
    died: false,
    strategyInterrupted: false,
    descendLava: null,
    deepLava: { x: 86, y: -55, z: 15 },
    heardLava: null,
    known: { portal: false, lava: null },
    state: { pos: { x: 84, y: -54, z: 15 }, health: 20, food: 20 },
    sit: { surface: false, pickLeft: 200 },
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    have: (re: any) => {
      const inv: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2, cobblestone: 64 }
      if (typeof re === 'string') return inv[re] || 0
      return Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0)
    },
    y: () => -54,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => true,
    lavaBad: () => false,
    log: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    recoverGuard: async () => {},
    unclutter: async () => {},
    spares: async () => {},
    craft: async () => false,
    sticks: async () => {},
    ensurePreNetherKit: async () => {},
    descend: async () => {},
    toSurface: async () => true,
    mobInTheWay: async () => false,
    cavesFoes: () => false,
    deepWater: async () => false,
    toHeardLava: async () => null,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setWaterDeepFailAt: () => {},
    gameClock: { now: () => 1000 },
    castForKit: async () => {
      castCalls++
      return {
        status: 'done',
        detail: {
          cast: [],
          stopped: 'расчистка верха: для deepslate_redstone_ore нужна кирка получше (iron_pickaxe), а в рюкзаке только stone_pickaxe'
        }
      }
    },
    act: async (method: string, params: any = {}) => {
      if (method === 'tunnel') {
        tunnelDirs.push(params.direction)
        ctx.known.portal = true // exit loop after confirming it rotated and tunneled away
        return { status: 'done', detail: { walked: 16, dug: 32 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.deepCast = deepCast; this.deepBad = deepBad', { loader: 'ts' }).code, c)

  await c.deepCast()
  assert.equal(castCalls, 1, 'deepCast must not retry unmineable ore at the same deepLava')
  assert.equal(c.deepBad.length, 1, 'deepCast must blacklist blocked deepLava into deepBad')
  assert.ok(tunnelDirs.length >= 1 && tunnelDirs[0] === 'east', `deepCast must rotate direction and tunnel away, got ${JSON.stringify(tunnelDirs)}`)
})

// ============================================================================
// W26-5 (P0 — w25-l3-fullrun slot-4@130m): craft refuses to place a fresh
//        crafting table when timeoutSeconds < 10 so it never strands our table
// ============================================================================

test('W26-5: craft refuses 3x3 table placement on timeoutSeconds < 10 but still allows 2x2 inventory crafts', async () => {
  const pickId = mcData.itemsByName.stone_pickaxe.id
  const stickId = mcData.itemsByName.stick.id
  const plankId = mcData.itemsByName.oak_planks.id
  const tableId = mcData.itemsByName.crafting_table.id
  const cobbleId = mcData.itemsByName.cobblestone.id

  const inv = [
    { name: 'crafting_table', type: tableId, count: 1 },
    { name: 'cobblestone', type: cobbleId, count: 16 },
    { name: 'stick', type: stickId, count: 4 },
    { name: 'oak_planks', type: plankId, count: 8 }
  ]
  const bot: any = {
    version: '1.21.4',
    registry: mcData,
    entity: { position: new Vec3(41, -54, 101), height: 1.8, onGround: true },
    entities: {},
    currentWindow: null,
    inventory: {
      items: () => inv,
      slots: new Array(46).fill(null),
      emptySlotCount: () => 20
    },
    findBlock: () => null,
    findBlocks: () => [],
    recipesFor: (id: number, _meta: any, _min: any, table: any) => {
      if (id === pickId) return table ? [{ result: { id: pickId, count: 1 }, delta: [{ id: cobbleId, count: -3 }, { id: stickId, count: -2 }], requiresTable: true }] : []
      if (id === stickId) return [{ result: { id: stickId, count: 4 }, delta: [{ id: plankId, count: -2 }, { id: stickId, count: 4 }], requiresTable: false }]
      return []
    },
    craft: async (recipe: any) => {
      if (recipe.result.id === stickId) {
        inv[3].count -= 2
        inv[2].count += 4
      }
    }
  }

  // 3x3 stone_pickaxe with timeoutSeconds: 3 and no table placed nearby -> refuse before placing table!
  await assert.rejects(
    () => craftMod.craft({ bot, mcData } as any, { aborted: false, onAbort: [] } as any, { item: 'stone_pickaxe', count: 1, timeoutSeconds: 3, conversionStep: true }),
    /времени мало .*верстак/
  )
  assert.equal(inv[0].count, 1, 'crafting_table must remain safely in inventory')

  // 2x2 stick craft with timeoutSeconds: 3 -> still succeeds!
  const res = await craftMod.craft({ bot, mcData } as any, { aborted: false, onAbort: [] } as any, { item: 'stick', count: 4, timeoutSeconds: 3, conversionStep: true })
  assert.equal(res.crafted, 'stick')
})

// ============================================================================
// W26-6 (P1 — w25-l3-fullrun slot-3@23.6m): answerThreat stays sealed inside
//        box at hp<=8 instead of walking out into zombie; foodRun does not
//        call fight underground after chasing prey into a cave
// ============================================================================

test('W26-6a: answerThreat stays inside sealed box at hp<=8 and passes stayIn:true on NO_FOOD refuge', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'ENV_DAMAGE', 'refugeRun', 'markSealedBurrow', 'resetSealedBurrow', 'inSealedBurrow', 'defenseOwnsBody', 'respondToThreat', 'answerThreat')
  const calls: Array<{ method: string; params: any }> = []
  const makeCtx = (sealed: boolean, hp: number) => {
    const ctx: any = {
      process: { env: {} },
      died: false,
      fighting: false,
      lastSealedBurrowAt: -Infinity,
      lastSealedBurrowPos: null,
      state: { pos: { x: 227, y: 50, z: -108 }, health: hp, food: 6, offHand: [{ name: 'shield' }] },
      sit: {
        surface: false,
        inWater: false,
        inLava: false,
        foes: 1,
        armed: true,
        first: { name: 'zombie', dist: 4, ranged: false, swelling: false },
        fight: { order: [{ name: 'zombie', dist: 4, ranged: false }] },
        work: sealed ? { sealed: true } : {}
      },
      FOOD: /^cooked_/,
      RAW: /^porkchop$/,
      have: () => 0,
      dim: () => 'overworld',
      y: () => 50,
      log: () => {},
      sense: async () => {},
      setFighting: (v: boolean) => { ctx.fighting = v },
      tunnelAway: async () => false,
      afterRefuge: async () => { calls.push({ method: 'afterRefuge', params: {} }) },
      nearWalkers: async () => 1,
      boxAndDown: async () => false,
      fightOrLeave: async () => {},
      awayFromWater: async () => {},
      gameClock: { now: () => 1000 },
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'refuge') return { status: 'done', detail: { stayed: !!params.stayIn, hp, code: 'NO_FOOD', how: 'box' } }
        return { status: 'done', detail: {} }
      }
    }
    const c = cjsContext(withSetters(ctx))
    vm.createContext(c)
    vm.runInContext(transformSync(code + '\nthis.answerThreat = answerThreat', { loader: 'ts' }).code, c)
    return c
  }

  // Case 1: already sealed at hp 2 -> must wait inside box, NEVER call refuge or break out!
  calls.length = 0
  const c1 = makeCtx(true, 2)
  await c1.answerThreat('mob', 'zombie')
  assert.equal(calls.filter(x => x.method === 'refuge').length, 0, 'must NOT call refuge when already sealed in box at hp2')
  assert.equal(calls.filter(x => x.method === 'wait').length, 1, 'must wait safely inside sealed box')

  // Case 2: not sealed yet at hp 5 with 0 food -> must pass stayIn:true to refuge and skip afterRefuge!
  calls.length = 0
  const c2 = makeCtx(false, 5)
  await c2.answerThreat('mob', 'zombie')
  const ref = calls.find(x => x.method === 'refuge')
  assert.ok(ref, 'must call refuge when unsealed at hp5')
  assert.equal(ref!.params.stayIn, true, 'must pass stayIn:true when NO_FOOD at hp<=8')
  assert.equal(calls.filter(x => x.method === 'afterRefuge').length, 0, 'must NOT call afterRefuge after staying sealed at hp<=8')
})

test('W26-6b: foodRun does not call fight on surface prey after goto drops bot underground (!sit.surface)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'foodRun')
  const fights: any[] = []
  let now = 1000
  const ctx: any = {
    process: { env: {} },
    OW_DEEP: false,
    died: false,
    huntWool: false,
    wantBeds: 0,
    foodSpentMs: 0,
    FOOD_CAP_MS: 180000,
    known: { portal: false },
    state: { pos: { x: 251, y: 71, z: -65 }, health: 20, food: 8, biome: 'plains', inventory: {} },
    sit: { surface: true, night: false, dusk: false, foes: 0 },
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    RAW: /^porkchop$/,
    FOOD: /^cooked_/,
    have: () => 0,
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    foodShort: () => 6,
    entrySupplies: () => true,
    weakAndHungry: () => false,
    netherFoodHave: () => 0,
    netherFoodNeed: () => 6,
    nightWork: () => false,
    log: () => {},
    cook: async () => {},
    makeBed: async () => {},
    sense: async () => {},
    refresh: async () => {},
    unclutter: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    walkAway: async () => ({ status: 'done' }),
    toSurface: async () => true,
    gameClock: { now: () => now },
    act: async (method: string, params: any = {}) => {
      if (method === 'observe') {
        return { status: 'done', detail: { entities: [{ name: 'pig', dist: 28, pos: { x: 206, y: 70, z: -98 } }], blocks: [] } }
      }
      if (method === 'goto') {
        // Simulates slot-3: goto fails with NO_PATH after walking down into a cave!
        ctx.state.pos = { x: 223, y: 57, z: -80 }
        ctx.sit.surface = false
        now += 150000 // end deadline after this iteration
        return { status: 'failed', code: 'NO_PATH' }
      }
      if (method === 'fight') {
        fights.push(params)
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.foodRun = foodRun', { loader: 'ts' }).code, c)

  await c.foodRun()
  assert.equal(fights.length, 0, 'foodRun must NOT call fight while underground (!sit.surface)')
})

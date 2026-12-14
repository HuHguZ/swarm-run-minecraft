'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'
import { REPO_ROOT } from '../src/paths'
import { declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W166-1 (w165-l3-fullrun slot-1@18m): near a lit portal with 0 food items and
// hunger <= 14 (e.g. food=12), foodRun must not immediately break on
// ND_OW_PREP_NEAR after 1 empty observe (which caused immediate Nether entry
// with 0 food -> ReturnHomeForSupply 2m later).
// ============================================================================

test('W166-1: foodRun near lit portal with 0 food and hunger=12 walks 48 bl. and hunts nearby prey instead of exiting empty', async () => {
  const source = campaignTs()
  const body = source.slice(source.indexOf('async function foodRun ('), source.indexOf('async function quickHunt ('))

  const runCase = async (opts: { food: number; night: boolean; preyOnSecondObserve?: { name: string; dist: number } | null; speedrun?: boolean }) => {
    const walks: number[] = []
    const fights: string[] = []
    let observes = 0
    let now = 10000
    const inv: Record<string, number> = { stone_sword: 1, stone_pickaxe: 2 }
    const ctx: any = {
      process: { env: { ND_OW_PREP_NEAR: '1' } },
      OW_DEEP: false,
      FOOD_CAP_MS: 180000,
      foodSpentMs: 0,
      huntWool: false,
      wantBeds: 0,
      died: false,
      known: { portal: { x: 25, y: 64, z: 13 } },
      FOOD: /^cooked_/,
      RAW: /^(beef|porkchop|mutton)$/,
      state: {
        health: 20,
        food: opts.food,
        pos: { x: 21, y: 63, z: 14 },
        inventory: inv,
        playPolicy: opts.speedrun === false ? { mode: 'normal' } : { mode: 'speedrun' }
      },
      sit: { surface: true, night: opts.night, dusk: false, inWater: false, foes: 0 },
      gameClock: { now: () => now },
      dim: () => 'overworld',
      y: () => 63,
      have: (q: any) => typeof q === 'string'
        ? (inv[q] || 0)
        : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
      foodShort: () => (inv.cooked_beef || 0) >= 4 ? 0 : 4,
      entrySupplies: () => true,
      weakAndHungry: () => false,
      netherFoodHave: () => inv.cooked_beef || 0,
      netherFoodNeed: () => 3,
      nightWork: () => false,
      sense: async () => {},
      refresh: async () => {},
      cook: async () => { if (inv.beef) { inv.cooked_beef = (inv.cooked_beef || 0) + inv.beef; inv.beef = 0 } },
      makeBed: async () => {},
      toSurface: async () => true,
      unclutter: async () => {},
      nightGuard: async () => {},
      recoverGuard: async () => {},
      duringNightTrip: async (fn: () => Promise<any>) => fn(),
      walkAway: async (dist: number) => {
        walks.push(dist)
        ctx.state.pos = { x: ctx.state.pos.x + dist, y: 63, z: ctx.state.pos.z }
        now += 5000
        return { status: 'done' }
      },
      log: () => {},
      act: async (method: string, params: any = {}) => {
        now += 1000
        if (method === 'observe') {
          observes++
          if (observes === 2 && opts.preyOnSecondObserve) {
            return { status: 'done', detail: { entities: [opts.preyOnSecondObserve] } }
          }
          return { status: 'done', detail: { entities: [] } }
        }
        if (method === 'fight') {
          fights.push(params.target)
          inv.beef = (inv.beef || 0) + 4
          return { status: 'done', detail: { kills: [params.target] } }
        }
        return { status: 'done', detail: {} }
      }
    }
    vm.runInNewContext(body, cjsContext(ctx))
    await ctx.foodRun()
    return { walks, fights, cooked: inv.cooked_beef || 0 }
  }

  // Exact W165 S1@18m state: calm night (tod=22136), hp=20, food=12, 0 food items, stone_sword ->
  // takes 1 bounded 48-bl. walk, spots cow at 15 bl. (within expanded nightReach=20), hunts & cooks it!
  const s1Night = await runCase({ food: 12, night: true, preyOnSecondObserve: { name: 'cow', dist: 15 } })
  assert.deepEqual(s1Night.walks, [48], 'calm night with 0 food and hunger=12 must take 1 bounded 48-bl. walk')
  assert.deepEqual(s1Night.fights, ['cow'], 'armed healthy bot on calm night must hunt nearby cow at 15 bl.')
  assert.ok(s1Night.cooked >= 4, 'must cook harvested meat before entering Nether')

  // Daytime barren biome with 0 food and hunger=12 caps at 2 bounded 48-bl. walks (no endless wandering).
  const dayBarren = await runCase({ food: 12, night: false, preyOnSecondObserve: null })
  assert.deepEqual(dayBarren.walks, [48, 48], 'daytime empty-bag near portal must try at most 2 bounded 48-bl. walks')

  // Calm night barren biome caps at 1 bounded 48-bl. walk.
  const nightBarren = await runCase({ food: 12, night: true, preyOnSecondObserve: null })
  assert.deepEqual(nightBarren.walks, [48], 'calm night empty-bag near portal must cap at 1 walk')

  // Well-fed bot (food=16) still stays put under ND_OW_PREP_NEAR=1.
  const wellFed = await runCase({ food: 16, night: false, preyOnSecondObserve: null })
  assert.deepEqual(wellFed.walks, [], 'well-fed bot (food=16) near lit portal must stay put')
})

// ============================================================================
// W166-2a (w165-l3-fullrun slot-2@69m): redstone_ore / deepslate_redstone_ore
// overhead with wooden/stone pickaxe must sidestep into a mineable column
// instead of stalling for 21 minutes and breaking pickaxes.
// ============================================================================

test('W166-2a: toSurface tries next cardinal tunnel direction when east also hits deepslate_redstone_ore', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'resetSurfaceStallState', 'isSurfaceZeroProgress', 'parseDryLedge', 'toSurface')
  const tunnelDirs: string[] = []
  let surfaceCalls = 0
  let now = 50000
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    stairEntrance: null,
    owStairNoProgress: '',
    handPillarCarry: false,
    owStairBlocked: null,
    surfaceZeroSpot: null,
    COBBLE: /^cobblestone$/,
    gameClock: { now: () => now },
    state: { pos: { x: 30, y: 0, z: -65 }, health: 20, food: 16, inventory: { wooden_pickaxe: 1, cobblestone: 128 } },
    sit: { surface: false, inWater: false },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: (q: any) => typeof q === 'string'
      ? (ctx.state.inventory[q] || 0)
      : Object.entries(ctx.state.inventory).reduce((s, [k, v]: any) => s + (q.test(k) ? v : 0), 0),
    fillerCount: () => 128,
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => true,
    leaveWater: async () => true,
    shaftHome: async () => false,
    sticks: async () => {},
    craft: async () => false,
    walkAway: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      now += 1000
      if (method === 'surface') {
        surfaceCalls++
        if (ctx.state.pos.x === 30 && ctx.state.pos.z === -65) {
          return {
            status: 'done',
            detail: { out: false, stopped: 'для redstone_ore нужна кирка получше (iron_pickaxe), а в рюкзаке только wooden_pickaxe' }
          }
        }
        ctx.state.pos.y = 65
        ctx.sit.surface = true
        return { status: 'done', detail: { out: true, climbed: 65 } }
      }
      if (method === 'tunnel') {
        tunnelDirs.push(params.direction)
        if (params.direction === 'east') {
          return { status: 'failed', error: 'для deepslate_redstone_ore нужна кирка получше' }
        }
        ctx.state.pos = { x: ctx.state.pos.x, y: ctx.state.pos.y, z: ctx.state.pos.z + 3 }
        return { status: 'done', detail: { walked: 3, dug: 6 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.toSurface = toSurface;', { loader: 'ts' }).code, c)

  const ok = await c.toSurface(4, now + 300000)
  assert.equal(ok, true, 'must sidestep around redstone_ore and reach surface')
  assert.deepEqual(tunnelDirs, ['east', 'south'], 'must immediately try south after east fails on deepslate_redstone_ore')
  assert.equal(surfaceCalls, 2, 'must succeed on the 2nd surface call after sidestepping')
})

test('W166-2a: surface-body stepAside sidesteps unmineable overhead redstone_ore into an adjacent stone column', async () => {
  const srcPath = path.join(REPO_ROOT, 'daemon', 'src', 'survival', 'surface-body.ts')
  const src = fs.readFileSync(srcPath, 'utf8')
  const start = src.indexOf('async function sideStep (')
  const end = src.indexOf('async function surface (', start)
  const stepStart = src.indexOf('async function stepAside (')
  const stepEnd = src.indexOf('// Открытый горизонтальный выход', stepStart)
  const slice = src.slice(start, end) + '\n' + src.slice(stepStart, stepEnd)

  const dugBlocks: string[] = []
  let steppedTo: any = null
  // World around (30, 0, -65):
  // - ceiling at (30, 2, -65) is redstone_ore (unmineable with wooden_pickaxe)
  // - east at (31, 0, -65) is deepslate_redstone_ore (unmineable)
  // - south at (30, 0, -64) & (30, 1, -64) & ceiling (30, 2, -64) are ordinary stone!
  const world = new Map<string, { name: string; boundingBox: string }>([
    ['30,2,-65', { name: 'redstone_ore', boundingBox: 'block' }],
    ['30,3,-65', { name: 'stone', boundingBox: 'block' }],
    ['31,0,-65', { name: 'deepslate_redstone_ore', boundingBox: 'block' }],
    ['31,1,-65', { name: 'deepslate_redstone_ore', boundingBox: 'block' }],
    ['31,2,-65', { name: 'redstone_ore', boundingBox: 'block' }],
    ['29,0,-65', { name: 'stone', boundingBox: 'block' }],
    ['29,1,-65', { name: 'stone', boundingBox: 'block' }],
    ['29,2,-65', { name: 'redstone_ore', boundingBox: 'block' }],
    ['30,0,-66', { name: 'stone', boundingBox: 'block' }],
    ['30,1,-66', { name: 'stone', boundingBox: 'block' }],
    ['30,2,-66', { name: 'redstone_ore', boundingBox: 'block' }],
    ['30,0,-64', { name: 'stone', boundingBox: 'block' }],
    ['30,1,-64', { name: 'stone', boundingBox: 'block' }],
    ['30,2,-64', { name: 'stone', boundingBox: 'block' }],
    ['30,3,-64', { name: 'stone', boundingBox: 'block' }]
  ])
  const bot: any = {
    entity: { position: new Vec3(30.5, 0, -64.5) },
    blockAt: (p: Vec3) => {
      const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
      if (world.has(k)) return world.get(k)
      if (Math.floor(p.y) < 0) return { name: 'deepslate', boundingBox: 'block' }
      return { name: 'air', boundingBox: 'empty' }
    }
  }
  const ctx: any = {
    SIDES: [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)],
    ASIDE_LIMIT: 4,
    gameClock: { now: () => 1000 },
    flat: (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z),
    wet: () => null,
    looseOver: () => null,
    hazardNear: () => null,
    hazardLine: () => '',
    looseLine: () => '',
    pickFiller: () => ({ name: 'cobblestone' }),
    missingHarvestTool: (_bot: any, b: any) => /redstone_ore/.test(b.name) ? `для ${b.name} нужна кирка получше` : null,
    handBreaks: () => false,
    breakAt: async (_bot: any, _mc: any, _ctl: any, pos: Vec3) => {
      const k = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`
      dugBlocks.push(`${k}:${world.get(k)?.name || 'air'}`)
      world.set(k, { name: 'air', boundingBox: 'empty' })
      return { dug: 1 }
    },
    stepUpInto: async (_bot: any, _ctl: any, to: Vec3) => {
      steppedTo = to
      bot.entity.position = to.offset(0.5, 0, 0.5)
      return true
    }
  }
  const c = cjsContext(ctx)
  vm.createContext(c)
  vm.runInContext(transformSync(slice + '\nthis.stepAside = stepAside;', { loader: 'ts' }).code, c)

  const climb: any = { ctl: { aborted: false }, bot, mcData: {}, deadline: 60000, aside: 0, dug: 0, dir: new Vec3(1, 0, 0), stopped: null }
  const turn = await c.stepAside(climb, 'для redstone_ore нужна кирка получше', new Vec3(30, 0, -65))
  assert.equal(turn, 'next', 'stepAside must sidestep unmineable overhead ore and continue climbing')
  assert.equal(climb.aside, 1)
  assert.ok(steppedTo, 'must step into adjacent cell')
  assert.equal(steppedTo.x, 30)
  assert.equal(steppedTo.z, -64, 'must prefer the south column whose ceiling is mineable stone over redstone_ore ceilings')
  assert.ok(dugBlocks.every(s => !/redstone_ore/.test(s)), `must never try to mine redstone_ore: ${dugBlocks.join(',')}`)
})

// ============================================================================
// W166-2b (w165-l3-fullrun slot-2@90..92.2m): after surface emerges under open
// sky at y=114 (or at high mountain altitude y>=90), toSurface must NEVER walk
// across a deadly mountain cliff toward a distant higher stairEntrance (y=143).
// ============================================================================

test('W166-2b: toSurface retires stale stairEntrance on surface out:true and skips high-altitude mountain cliff stairs', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'resetSurfaceStallState', 'isSurfaceZeroProgress', 'parseDryLedge', 'toSurface')
  const gotoCalls: any[] = []
  let clearedStair = false
  let now = 10000
  const ctx: any = {
    process: { env: { ND_OW_BURIAL_STEP: '1', ND_OW_STAIR_HOME: '1' } },
    died: false,
    strategyInterrupted: false,
    stairEntrance: { x: 57, y: 143, z: -54, dim: 'overworld' },
    setStairEntrance: (v: any) => { ctx.stairEntrance = v; if (v === null) clearedStair = true },
    owStairNoProgress: '',
    handPillarCarry: false,
    owStairBlocked: null,
    surfaceZeroSpot: null,
    COBBLE: /^cobblestone$/,
    gameClock: { now: () => now },
    state: { pos: { x: 31, y: 114, z: -56 }, health: 20, food: 20, inventory: { cobblestone: 128 } },
    sit: { surface: false, inWater: false },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: () => 0,
    fillerCount: () => 128,
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => false,
    leaveWater: async () => true,
    shaftHome: async () => false,
    sticks: async () => {},
    craft: async () => false,
    walkAway: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'goto') {
        gotoCalls.push(params)
        return { status: 'done', detail: {} }
      }
      if (method === 'surface') {
        return { status: 'done', detail: { out: true, note: 'вылез под открытое небо' } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.toSurface = toSurface; this.resetSurfaceStallState = resetSurfaceStallState;', { loader: 'ts' }).code, c)
  c.resetSurfaceStallState()

  // Exact W165 S2@90m position: y=114, stairEntrance=(57,143,-54) (dy=+29, dist=26 bl.) ->
  // must skip walking across the mountain cliff AND retire stairEntrance once surface returns out:true!
  const ok1 = await c.toSurface(4, now + 60000)
  assert.equal(ok1, true)
  assert.equal(gotoCalls.length, 0, 'must NOT call goto(57,143,-54) across mountain cliff from y=114')
  assert.equal(clearedStair, true, 'must retire stale distant stairEntrance once surface reaches open sky')

  // Even a follow-up call from foodRun loop must never touch the old stairEntrance.
  const ok2 = await c.toSurface(4, now + 60000)
  assert.equal(ok2, true)
  assert.equal(gotoCalls.length, 0, 'follow-up toSurface must not call goto to retired stairEntrance')
})

// ============================================================================
// W166-3 (w165-l3-fullrun slot-4@48.5m: hp 17->0 fleeing 2 cave zombies):
//   A) When box fails with 2 cave zombies at 4.5 bl. (no shooters/creepers) and
//      pillar is available, tryRefuge climbs pillar instead of skipping to flee!
//   B) Inside fleeRefuge, smartFlee receives chaseExit:true (when no creeper),
//      and when cave zombies prevent outrunning (chased:true), fleeRefuge
//      recovers via pillar or defensive fight instead of looping smartFlee to death!
// ============================================================================

test('W166-3: refuge climbs pillar or fights back when cave zombies block box/flee instead of dying on foot', async () => {
  const srcPath = path.join(REPO_ROOT, 'daemon', 'src', 'survival', 'refuge-body.ts')
  const source = fs.readFileSync(srcPath, 'utf8')
  const start = source.indexOf('async function refugeBody (')
  const end = source.indexOf('\nasync function takeHole', start)
  const slice = source.slice(start, end) + '\nthis.refugeBody = refugeBody;'

  // Subcase A: box fails with 2 cave zombies at 4.5 bl., pillar is available -> must pillar instead of fleeing!
  {
    const actions: string[] = []
    const bot: any = {
      health: 17,
      food: 20,
      entity: { position: new Vec3(183, 19, -266), onGround: true },
      inventory: { items: () => [{ name: 'cobbled_deepslate', count: 128 }, { name: 'stone_sword', count: 1 }], slots: [] },
      pathfinder: { setGoal: () => {} },
      clearControlStates: () => {}
    }
    const lookState = {
      dim: 'overworld', nether: false, stayIn: false, water: false, lava: false, onFire: false, hotFloor: false,
      foes: 2, walkers: 2, shooters: 0, creeper: null, foeClose: true,
      nearest: { name: 'zombie', d: 4.5, etaMs: 1200 },
      blocks: 128, filler: 'cobbled_deepslate', canBreakOut: true,
      cell: { cell: new Vec3(183, 19, -266), dist: 0, blocks: 8, walls: 0 },
      hole: { depth: 3, ms: 3500 },
      pillar: { height: 3 },
      pocket: 0, niche: null, ms: 5
    }
    const ctx: any = {
      gameClock: { now: () => 1000 },
      REFUGE_FLEE_MS: 2500,
      CLOSE_ARCHERS: /^skeleton$/,
      CLOSE_HOGLIN: /^hoglin$/,
      TUNNEL_MELEE: /^zombie$/,
      aliveHp: (h: number) => Math.round(h),
      xyz: (p: Vec3) => ({ x: p.x, y: p.y, z: p.z }),
      inWater: () => false,
      isOnFire: () => false,
      isOnHotFloor: () => false,
      refugeFoe: () => true,
      refugeLook: () => ({ ...lookState }),
      lookLine: () => 'cave 2 zombies',
      chooseRefuge: () => ({ how: 'box', why: 'box' }),
      outrun: () => false,
      buildMsOf: () => 2000,
      takeBox: async () => { actions.push('box_fail'); return null },
      takeNiche: async () => null,
      takePillar: async () => { actions.push('pillar'); bot.health = 20; return { height: 3 } },
      leavePillar: async () => ({ ok: true }),
      holdOut: async (_s: any, _c: any, opts: any) => { actions.push(`hold:${opts.kind}`); return { why: 'healed' } },
      sitTight: async () => ({ sat: 0 }),
      waitClear: async () => true,
      leaveBox: async () => ({ ok: true }),
      planksFromLogs: async () => 0,
      emergencyCoverWall: async () => ({ placed: 0 }),
      require: (id: string) => {
        if (/flee$/.test(id)) return {
          hostilesAround: () => [],
          smartFlee: async () => { actions.push('flee'); return { mode: 'оторвался', ran: 10 } }
        }
        if (/fortify$/.test(id)) return { landed: async () => {}, enclosure: () => ({ sealed: true }) }
        if (/items$/.test(id)) return { bestWeapon: () => ({ name: 'stone_sword' }) }
        return {}
      }
    }
    const c = cjsContext(ctx)
    vm.createContext(c)
    vm.runInContext(transformSync(slice, { loader: 'ts' }).code, c)
    const out: any = { how: 'none', code: 'OK', hp0: 17, steps: [] }
    const res = await c.refugeBody({ bot, journal: { append: () => {} } }, { aborted: false, onAbort: [] }, {
      t0: 1000, minHp: 20, deadline: 121000, out, step: () => {}, hurts: []
    })
    assert.equal(res.how, 'pillar', 'must fall back from failed box to pillar against 2 zombies at 4.5 bl.')
    assert.ok(actions.includes('pillar'), 'must climb pillar')
    assert.ok(!actions.includes('flee'), 'must NOT fall through to cave flee when pillar is available')
  }

  // Subcase B: low ceiling (no pillar/box), smartFlee in fleeRefuge gets chaseExit:true and returns chased:true ->
  // must turn and fight with stone_sword instead of looping smartFlee until hp=0!
  {
    const fleeOpts: any[] = []
    const fightCalls: any[] = []
    const zombie = { id: 77, name: 'zombie', position: new Vec3(180, 19, -266), isValid: true }
    const bot: any = {
      health: 17,
      food: 20,
      entity: { position: new Vec3(183, 19, -266), onGround: true },
      inventory: { items: () => [{ name: 'stone_sword', count: 1 }], slots: [] },
      pathfinder: { setGoal: () => {} },
      clearControlStates: () => {}
    }
    const lookNoShelter = {
      dim: 'overworld', nether: false, stayIn: false, water: false, lava: false, onFire: false, hotFloor: false,
      foes: 2, walkers: 2, shooters: 0, creeper: null, foeClose: true,
      nearest: { name: 'zombie', d: 3.0, etaMs: 800 },
      blocks: 0, filler: null, canBreakOut: false,
      cell: null, hole: null, pillar: null, pocket: 0, niche: null, ms: 5
    }
    const ctx: any = {
      gameClock: { now: () => 1000 },
      REFUGE_FLEE_MS: 2500,
      CLOSE_ARCHERS: /^skeleton$/,
      CLOSE_HOGLIN: /^hoglin$/,
      TUNNEL_MELEE: /^zombie$/,
      aliveHp: (h: number) => Math.round(h),
      xyz: (p: Vec3) => ({ x: p.x, y: p.y, z: p.z }),
      inWater: () => false,
      isOnFire: () => false,
      isOnHotFloor: () => false,
      refugeFoe: () => true,
      refugeLook: () => ({ ...lookNoShelter }),
      lookLine: () => 'cave no shelter',
      chooseRefuge: () => ({ how: 'flee', code: 'NO_BLOCKS', why: 'no blocks' }),
      outrun: () => false,
      buildMsOf: () => 0,
      holdOut: async () => ({ why: 'healed' }),
      planksFromLogs: async () => 0,
      require: (id: string) => {
        if (/flee$/.test(id)) return {
          hostilesAround: () => [{ e: zombie, d: 3.0, doc: { radius: 8 } }],
          smartFlee: async (_s: any, _c: any, opts: any) => {
            fleeOpts.push(opts)
            if (fleeOpts.length === 1) return { mode: 'не отрывается', chased: true, ran: 3 }
            return { mode: 'оторвался', ran: 10 }
          }
        }
        if (/combat$/.test(id)) return {
          fight: async (_s: any, _c: any, opts: any) => {
            fightCalls.push(opts)
            bot.health = 20
            return { killed: true }
          }
        }
        if (/fortify$/.test(id)) return { landed: async () => {} }
        if (/items$/.test(id)) return { bestWeapon: () => ({ name: 'stone_sword' }) }
        return {}
      }
    }
    const c = cjsContext(ctx)
    vm.createContext(c)
    vm.runInContext(transformSync(slice, { loader: 'ts' }).code, c)
    const out: any = { how: 'none', code: 'OK', hp0: 17, steps: [] }
    const res = await c.refugeBody({ bot, journal: { append: () => {} } }, { aborted: false, onAbort: [] }, {
      t0: 1000, minHp: 20, deadline: 121000, out, step: () => {}, hurts: []
    })
    assert.equal(fleeOpts.length, 1, 'must exit fleeing loop once chased:true triggers defensive fight')
    assert.equal(fleeOpts[0].chaseExit, true, 'fleeRefuge must pass chaseExit:true when no creeper is present')
    assert.equal(fightCalls.length, 1, 'must fight back with stone_sword when cave zombies cannot be outrun')
    assert.equal(fightCalls[0].target, '#77')
    assert.equal(res.healed, true)
  }
})

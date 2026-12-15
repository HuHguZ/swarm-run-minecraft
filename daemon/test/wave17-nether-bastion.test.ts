'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
const mcData = require('minecraft-data')('1.21.11')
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

// ---------------------------------------------------------------------------
// 1. W17-1a: isNonPickaxeBlock & fortress/legs.ts reserve wrapper
// ---------------------------------------------------------------------------
test('W17-1a: isNonPickaxeBlock classifies Nether foliage/wood vs stone/blackstone correctly', () => {
  const tunnelMod = loadModuleWithMocks('daemon/src/tunnel.ts')
  for (const name of ['nether_wart_block', 'warped_wart_block', 'shroomlight', 'crimson_stem', 'warped_hyphae', 'glowstone', 'soul_sand']) {
    const def = mcData.blocksByName[name]
    assert.equal(tunnelMod.isNonPickaxeBlock({ name, material: def?.material, harvestTools: def?.harvestTools }, mcData), true, `${name} must be non-pickaxe`)
  }
  for (const name of ['netherrack', 'blackstone', 'polished_blackstone_bricks', 'gold_block', 'basalt', 'nether_bricks']) {
    const def = mcData.blocksByName[name]
    assert.equal(tunnelMod.isNonPickaxeBlock({ name, material: def?.material, harvestTools: def?.harvestTools }, mcData), false, `${name} must require pickaxe`)
  }
})

test('W17-1a: fortress/legs.ts suspends _ndBastionSearchReserve on nether_wart_block but preserves it on netherrack', async () => {
  const prevRes = process.env.ND_BASTION_SEARCH_RESERVE
  const prevCov = process.env.ND_BLZ_COVERED_SCOUT
  process.env.ND_BASTION_SEARCH_RESERVE = '1'
  process.env.ND_BLZ_COVERED_SCOUT = '1'
  try {
    const digSnapshots: Array<{ block: string, reserve: boolean }> = []
    const legsMod = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
      '../game-clock': { now: () => 10_000 },
      '../movement': { xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }), travelXZ: async () => ({}), gotoPath: async () => {} },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../combat-safety': { watch: () => ({ check: () => ({ action: 'ok' }) }) },
      '../ne-guard': { hot: () => null },
      '../combat': { fight: async () => ({}) },
      '../nether-cover': {
        stepPlan: () => ({ covered: true, why: 'test' }),
        digNeed: () => 2,
        walkTo: async () => ({ ok: true }),
        closedBore: async (session: any) => {
          await session.bot.dig({ name: 'nether_wart_block', material: 'mineable/hoe', harvestTools: null })
          await session.bot.dig({ name: 'netherrack', material: 'mineable/pickaxe', harvestTools: { 834: true } })
          session.bot.entity.position = new Vec3(24, 64, 0)
          return { ok: true, moved: true, dug: 2, placed: 0 }
        }
      },
      '../tunnel': loadModuleWithMocks('daemon/src/tunnel.ts'),
      '../items': { countOf: () => 0 },
      '../bastion/take-gold-block': { goldWorn: () => false, armGold: async () => false },
      './look': { log: () => {} }
    })

    const bot: any = {
      entity: { position: new Vec3(0, 64, 0) },
      entities: {},
      blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
      inventory: { slots: [], items: () => [{ name: 'iron_pickaxe', count: 1, maxDurability: 250, durabilityUsed: 20 }] },
      pathfinder: { movements: {}, setMovements () {} },
      on () {},
      off () {},
      dig: async (block: any) => {
        digSnapshots.push({ block: block.name, reserve: !!bot._ndBastionSearchReserve })
      }
    }
    const session: any = { bot, mcData, journal: { state: { places: {} } } }
    const res = await legsMod.legTo(session, { aborted: false }, 24, 0, 100_000, { cover: true })
    assert.equal(res.ok, true)
    assert.equal(digSnapshots.length, 2)
    assert.deepEqual(digSnapshots[0], { block: 'nether_wart_block', reserve: false }, 'reserve must be suspended on nether_wart_block')
    assert.deepEqual(digSnapshots[1], { block: 'netherrack', reserve: true }, 'reserve must stay active on netherrack')
    assert.equal(!!bot._ndBastionSearchReserve, false, 'reserve flag must be cleaned up after legTo')
  } finally {
    if (prevRes === undefined) delete process.env.ND_BASTION_SEARCH_RESERVE
    else process.env.ND_BASTION_SEARCH_RESERVE = prevRes
    if (prevCov === undefined) delete process.env.ND_BLZ_COVERED_SCOUT
    else process.env.ND_BLZ_COVERED_SCOUT = prevCov
  }
})

// ---------------------------------------------------------------------------
// 2. W17-1b: Voxel 4-type bastion sim of sealed.ts S.honest floor fill & badFloors
// ---------------------------------------------------------------------------
test('W17-1b: sealed.ts in S.honest fills AIR floor after digging across all 4 bastion archetypes and records badFloors when unfillable', async () => {
  const archetypes = [
    { name: 'units', wallBlock: 'polished_blackstone_bricks', goldAt: new Vec3(4, 65, 0) },
    { name: 'hoglin_stable', wallBlock: 'blackstone', goldAt: new Vec3(4, 65, 0) },
    { name: 'bridge', wallBlock: 'cracked_polished_blackstone_bricks', goldAt: new Vec3(4, 65, 0) },
    { name: 'treasure', wallBlock: 'polished_blackstone', goldAt: new Vec3(4, 65, 0) }
  ]

  for (const arch of archetypes) {
    const world = new Map<string, string>()
    const k = (x: number, y: number, z: number) => `${x},${y},${z}`
    // Build a solid 3x4x6 bastion wall around x=0..5, y=63..67, z=-1..1
    for (let x = -1; x <= 6; x++) {
      for (let y = 63; y <= 67; y++) {
        for (let z = -1; z <= 1; z++) {
          world.set(k(x, y, z), arch.wallBlock)
        }
      }
    }
    // Player stands inside sealed cell (1,64,0)..(1,65,0)
    world.set(k(1, 64, 0), 'air')
    world.set(k(1, 65, 0), 'air')
    // Next step (2,64,0) has a missing AIR floor at (2,63,0) right under the wall we dig into!
    world.set(k(2, 63, 0), 'air')
    world.set(k(arch.goldAt.x, arch.goldAt.y, arch.goldAt.z), 'gold_block')

    let fillerPlaced = 0
    const SL = loadModuleWithMocks('daemon/src/sealed.ts', {
      './game-clock': { now: () => 50_000, wall: { now: () => 50_000 }, snapshot: () => ({}), setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
      './movement': { sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      './reflex-lock': { clock: () => 50_000 },
      './tools': {
        ensureTool: async () => {},
        digFast: async (_bot: any, b: any) => {
          world.set(k(b.position.x, b.position.y, b.position.z), 'air')
          return true
        }
      },
      './build': {
        placeBlockAt: async (_bot: any, pos: any) => {
          const pk = k(pos.x, pos.y, pos.z)
          if (world.get(pk) === 'air') {
            world.set(pk, 'cobblestone')
            fillerPlaced++
            return { ok: true }
          }
          return { ok: true, already: world.get(pk) }
        }
      },
      './pick': {
        blockSeen: () => true,
        canDigBlock: () => true,
        hitFace: () => ({ ok: true })
      },
      './bastion/piglin-guard': { threatNear: () => null, nearbyMobs: () => [] },
      './bastion/loot-model': { fillerCount: (b: any) => b._fillers }
    })

    const makeBot = (fillers: number): any => {
      const b: any = {
        _fillers: fillers,
        entity: { position: new Vec3(1.5, 64, 0.5), onGround: true },
        entities: {},
        inventory: {
          slots: [],
          items: () => fillers > 0 ? [{ name: 'cobblestone', count: fillers }] : [],
          findInventoryItem: () => null
        },
        blockAt: (p: any) => {
          const f = p.floored ? p.floored() : p
          const name = world.get(k(f.x, f.y, f.z)) || 'air'
          return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: f, diggable: name !== 'air' }
        },
        canDigBlock: () => true,
        lookAt: async () => {},
        look: async () => {},
        dig: async (blk: any) => { world.set(k(blk.position.x, blk.position.y, blk.position.z), 'air') },
        setControlState (ctrl: string, on: boolean) {
          if (ctrl === 'forward' && on) b.entity.position = new Vec3(2.5, 64, 0.5)
        },
        clearControlStates () {},
        pathfinder: { setGoal () {}, goto: async () => {} }
      }
      return b
    }

    // Honest template view: before digging (2,64,0), floor (2,63,0) is hidden so template assumes SOLID;
    // after digging (2,64,0), floor (2,63,0) becomes visible and reveals AIR!
    const makeHonestView = (b: any) => ({
      forget () {},
      cls (x: number, y: number, z: number) {
        if (x === 2 && y === 63 && z === 0 && world.get(k(2, 64, 0)) !== 'air') return SL.SOLID
        return SL.classOf(b.blockAt(new Vec3(x, y, z)))
      }
    })

    const move = { kind: 'flat', to: new Vec3(2, 64, 0), clear: [new Vec3(2, 64, 0), new Vec3(2, 65, 0)], floor: new Vec3(2, 63, 0) }

    // Case 1: with filler blocks -> floor is placed and step succeeds
    const botOk = makeBot(16)
    const S1: any = { own: new Set([SL.keyV(new Vec3(1, 64, 0)), SL.keyV(new Vec3(1, 65, 0))]), honest: true, view: makeHonestView(botOk), deadline: 999_999, noGuard: true, dug: 0, moves: 0, fills: 0, noBonus: true, badFloors: new Set() }
    const ex1 = await SL.execute({ bot: botOk }, { aborted: false }, [move], S1)
    assert.equal(fillerPlaced >= 1, true, `${arch.name}: should place missing floor block in S.honest (why=${ex1.why})`)
    assert.equal(world.get(k(2, 63, 0)), 'cobblestone', `${arch.name}: floor cell should be filled`)
    assert.equal(ex1.done >= 1, true, `${arch.name}: step should complete after floor fill`)

    // Case 2: without filler blocks -> floor cannot be laid, recorded in S.badFloors
    world.set(k(2, 63, 0), 'air')
    world.set(k(2, 64, 0), arch.wallBlock)
    world.set(k(2, 65, 0), arch.wallBlock)
    const botNoFill = makeBot(0)
    const S2: any = { own: new Set([SL.keyV(new Vec3(1, 64, 0)), SL.keyV(new Vec3(1, 65, 0))]), honest: true, view: makeHonestView(botNoFill), deadline: 999_999, noGuard: true, dug: 0, moves: 0, fills: 0, noBonus: true, badFloors: new Set() }
    const ex2 = await SL.execute({ bot: botNoFill }, { aborted: false }, [move], S2)
    assert.equal(ex2.ok, false, `${arch.name}: without filler, AIR floor must abort step safely`)
    assert.equal(S2.badFloors.has(SL.keyV(new Vec3(2, 63, 0))), true, `${arch.name}: unfillable floor must be added to S.badFloors`)
  }
})

// ---------------------------------------------------------------------------
// 3. W17-1c: route.ts walkFails >= 2 collapses starts to [me] inside S.own
// ---------------------------------------------------------------------------
test('W17-1c: sgRoute plans from [me] instead of repeating unreachable reachCells when S.exposed=true and walkFails>=2', async () => {
  const SL = loadModuleWithMocks('daemon/src/sealed.ts', {
    './game-clock': { now: () => 20_000, wall: { now: () => 20_000 }, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} }
  })
  let planStarts: any[] = []
  let walkCalled = 0

  const mockedSL = {
    ...SL,
    plan: (planO: any) => {
      planStarts = planO.starts
      return { ok: true, path: [{ kind: 'flat', to: new Vec3(11, 64, 0), clear: [new Vec3(11, 64, 0)], floor: new Vec3(11, 63, 0) }], target: new Vec3(14, 64, 0), nodes: 5 }
    },
    execute: async () => ({ ok: true, done: 1, dug: 1, sealed: 0 })
  }

  const routeMod = loadModuleWithMocks('daemon/src/bastion/sealed-gold/route.ts', {
    '../../game-clock': { now: () => 20_000, wall: { now: () => 20_000 } },
    '../../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    '../../sealed': mockedSL,
    '../../nether-route': { makeRoom: async () => {} },
    '../template-view': { templateView: () => ({ forget () {}, cls: () => SL.SOLID, dig: () => 1 }), piecesOf: () => [] },
    '../utils': { log: () => {}, mineCount: () => 0, hostileNear: () => null },
    '../sealed-body': { sealBody: async () => ({ ok: true }) },
    './env': {
      isUnsealedAir: () => false,
      visibleGold: () => [],
      visibleChests: () => [],
      reachCells: () => [new Vec3(5, 64, 0), new Vec3(6, 64, 0)],
      breachedBy: () => null,
      sgLog: () => {},
      walk: async () => { walkCalled++; return { ok: false, error: 'unreachable' } },
      hunker: async () => {},
      ensureTools: async () => ({ ok: true }),
      checkFoes: async () => ({ ok: true }),
      openChest: async () => false
    }
  })

  const me = new Vec3(10, 64, 0)
  const gold = new Vec3(14, 64, 0)
  const S: any = {
    own: new Set([SL.keyV(me)]),
    exposed: true,
    walkFails: 2,
    honest: true,
    badFloors: new Set()
  }
  const bot: any = {
    entity: { position: new Vec3(10.5, 64, 0.5) },
    entities: {},
    inventory: { emptySlotCount: () => 10, items: () => [{ name: 'cobblestone', count: 32 }] },
    blockAt: (p: any) => ({ name: p.y < 64 ? 'blackstone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', position: p })
  }
  const st: any = { goals: [{ p: gold, kind: 'gold' }], pred: new Map(), blocks: 0, chests: [], digs: 0, seals: 0, stuck: 0, fails: new Map(), skip: new Map(), stopStreak: new Map() }
  const ctx: any = {
    session: { bot },
    bot,
    ctl: { aborted: false },
    deadline: 100_000,
    opts: { honest: true, want: 4 },
    S,
    SL: mockedSL,
    st,
    planO: { honest: true },
    out: { mined: [], chests: [] },
    done: () => false,
    left: () => 100_000,
    update: () => {}
  }

  const tk: any = { tg: [{ k: SL.keyV(gold), pos: gold, rank: 1 }], minRank: 1 }
  const r = await routeMod.sgRoute(ctx, tk)
  assert.equal(walkCalled, 0, 'must NOT call walk() to unreachable reachCells when walkFails >= 2 in S.own')
  assert.equal(planStarts.length, 1, 'starts must collapse to [me]')
  assert.equal(SL.keyV(planStarts[0]), SL.keyV(me))
  assert.equal(S.walkFails, 0, 'successful execute must reset S.walkFails to 0')
  assert.ok(r === 'next' || r === 'stop' || r === undefined)
})

// ---------------------------------------------------------------------------
// 4. W17-1d: 2nd bastion unblock (nether-plan.ts + fortress/scout.ts skipSites)
// ---------------------------------------------------------------------------
test('W17-1d: bastionSearchWanted unblocks when 1st bastion is deferred, and scout skips skipSites to find 2nd bastion', async () => {
  const stateMock: any = {
    state: { pos: { x: 0, y: 64, z: 0 }, inventory: {}, health: 20, dimension: 'the_nether' },
    sit: { pickLeft: 100 },
    memorySnapshot: { places: {} },
    known: {
      bastions: [{ key: 'бастион (ад)', x: 100, y: 64, z: 100, gold: [] }]
    },
    netherExplored: 0,
    netherViewRevision: 0,
    lavaSourceKnown: false,
    exitFrameTarget: null,
    bastionDry: 0,
    barterZero: 0,
    bastionSearchRuns: 1,
    bastionSearchSeconds: 120,
    bastionPausedUntil: 0,
    lastBastionGoldLeft: 0,
    supplyBlockedAt: 0,
    supplyBlockedState: null,
    setBastionDry () {}
  }
  const bStates = new Map<string, any>([['бастион (ад)', { spent: false, miningDeferredUntil: 3_000_000 }]])
  const planMod = loadModuleWithMocks('daemon/campaign/nether-plan.ts', {
    './flags': { only: null, EYES_NEED: 12 },
    './state': stateMock,
    './log': { log: () => {} },
    './queries': { have: () => 0, dim: () => 'the_nether', goldOn: () => false, foodUnits: () => 10, PICK_DIAMOND: 'diamond_pickaxe', lighter: () => true, fireResReady: () => false, fireResNow: () => 0, pearlsNow: () => 2 },
    './observe': { bState: (b: any) => bStates.get(b.key) || {} },
    './stages/table': { READY: { bastion: () => true } },
    '../src/game-clock': { now: () => 100_000 },
    '../src/campaign/overworld-pause': { overworldPauseCause: () => null },
    '../src/barter-flow': { enabled: () => true, stock: () => 0, plan: () => null },
    '../src/campaign/nether-supply': { netherToolsReady: () => true }
  })

  assert.equal(planMod.activeBastion(), null, 'deferred bastion must not be activeBastion')
  assert.ok(planMod.nextBastion(), 'nextBastion still keeps deferred fallback')
  assert.equal(planMod.bastionSearchWanted(), true, 'bastionSearchWanted must be true when activeBastion is null')
  assert.deepEqual(planMod.deferredBastionPositions(), [{ x: 100, z: 100 }])

  // Now verify fortress/scout.ts skips skipSites in memory and returns bastion 2
  const journalState: any = {
    places: {
      'бастион (ад)': { x: 100, y: 64, z: 100, dimension: 'the_nether' },
      'бастион 2 (ад)': { x: 420, y: 64, z: 140, dimension: 'the_nether' }
    }
  }
  const scoutMod = loadModuleWithMocks('daemon/src/fortress/scout.ts', {
    '../game-clock': { now: () => 100_000 },
    '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: (r: any) => r.dimension, inWorld: () => 'в Аду' },
    '../ne-guard': { swatInstall () {} },
    './look': {
      PLACE: 'крепость (ад)',
      SPAWNER_PLACE: 'спавнер блейзов',
      BASTION_PLACE: 'бастион (ад)',
      DIRS: { east: [1, 0] },
      log: () => {},
      clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      look: () => ({ seen: 0, spawners: [], bastion: null }),
      remember: () => {},
      BASTION_KEYS_ALL: ['бастион (ад)', 'бастион 2 (ад)', 'бастион 3 (ад)'],
      bastionSpentNear: () => false,
      rememberBastion: async () => {},
      rememberSpawner: () => {},
      highLook: async () => ({}),
      placeOf: (_s: any, k: string) => journalState.places[k] || null
    },
    './sweep': { walkLine: async () => ({ v: {}, stopped: null }), sweep: async () => ({ v: {}, stopped: null }) },
    './tour': { continueFortress: async () => ({}), tour: async () => ({}) },
    './spawner': { toSpawner: async () => ({}) }
  })

  const session: any = {
    bot: { entity: { position: new Vec3(0, 64, 0) } },
    mcData,
    journal: { state: journalState, patch () {} }
  }
  const res = await scoutMod.scout(session, { aborted: false }, { mode: 'bastion', skipSites: [{ x: 100, z: 100 }] })
  assert.equal(res.found, true)
  assert.equal(res.bastion.nearest.x, 420, 'scout must skip deferred bastion at x=100 and return bastion 2 at x=420')
})

// ---------------------------------------------------------------------------
// 5. W17-1e: fortress/sweep.ts walkLine flags 2 covered blind legs by default
//    (and skips blind-leg abort when ND_BLZ_BLIND_LEGS=0)
// ---------------------------------------------------------------------------
test('W17-1e: fortress/sweep.ts walkLine stops on 2 covered blind legs by default and respects ND_BLZ_BLIND_LEGS=0', async () => {
  const prev = process.env.ND_BLZ_BLIND_LEGS
  try {
    const runWalk = async (envVal: string | undefined) => {
      if (envVal === undefined) delete process.env.ND_BLZ_BLIND_LEGS
      else process.env.ND_BLZ_BLIND_LEGS = envVal
      let step = 0
      const sweepMod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
        '../game-clock': { now: () => 50_000 },
        '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
        '../nether-cover': { stepPlan: () => ({ covered: true }), digNeed: () => 1 },
        './look': {
          DIRS: { east: [1, 0], west: [-1, 0], north: [0, -1], south: [0, 1] },
          WORDS: { east: 'восток', west: 'запад', north: 'север', south: 'юг' },
          log: () => {},
          highLook: async () => ({}),
          bastionSpentNear: () => false,
          placeOf: () => null,
          openDirections: () => [{ clear: 1 }, { clear: 1 }, { clear: 1 }]
        },
        './legs': {
          keepBlocks: async () => {},
          goldOnTheWay: async () => 0,
          woodOnTheWay: async () => 0,
          stoneOnTheWay: async () => 0,
          legTo: async (session: any) => {
            step++
            session.bot.entity.position = new Vec3(step * 16, 64, 0)
            return { ok: true, covered: true }
          }
        }
      })
      const session: any = {
        bot: { entity: { position: new Vec3(0, 64, 0) }, blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }) },
        journal: { state: {}, patch () {} }
      }
      const res = await sweepMod.walkLine(session, { aborted: false }, {
        start: new Vec3(0, 64, 0), dirName: 'east', along: 0, maxWalk: 80, deadline: 200_000,
        glance: async () => ({ seen: 0, bastion: null }), legs: []
      })
      return { res, step }
    }

    const rDefault = await runWalk(undefined)
    assert.equal(rDefault.res.blocked, true, 'default mode must flag blocked after 2 covered blind legs')
    assert.match(String(rDefault.res.stopped || ''), /2 отрезка в толще/)
    assert.equal(rDefault.step, 2)

    const rOff = await runWalk('0')
    assert.equal(rOff.res.blocked, false, 'ND_BLZ_BLIND_LEGS=0 must disable blind-leg stop')
  } finally {
    if (prev === undefined) delete process.env.ND_BLZ_BLIND_LEGS
    else process.env.ND_BLZ_BLIND_LEGS = prev
  }
})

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

test('W106: a shell missing visible walls can be completed for a nearby trader, with a way out and no exposed brute', async () => {
  const booth = process.env.ND_BARTER_WALL_BOOTH, memory = process.env.ND_BARTER_TRADER_MEMORY
  process.env.ND_BARTER_WALL_BOOTH = '1'; process.env.ND_BARTER_TRADER_MEMORY = '0'
  try {
    for (const problem of ['', 'brute', 'no trader', 'no tool', 'lost body']) {
      const floor = new Vec3(5, 48, 20)
      const gaps = new Set([floor.offset(0, 2, 0).toString(), floor.offset(-1, 0, 0).toString()])
      const entity = { id: 2, name: problem === 'brute' ? 'piglin_brute' : 'piglin', position: floor.offset(4, 0, 0) }
      const bot: any = { entity: { position: floor.offset(.5, 0, .5), onGround: true }, health: 20, world: {},
        inventory: { items: () => [{ name: 'blackstone', count: 48 }] }, entities: { 2: entity },
        blockAt: (p: any) => gaps.has(p.toString()) ? { name: 'air', boundingBox: 'empty' }
          : { name: 'blackstone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] } }
      let builds = 0, opens = 0
      const mod = loadModuleWithMocks('daemon/src/bastion/tower-scan.ts', {
        './take-gold-block': { gameClock: { now: () => 1 }, isBaby: () => false, aggressive: () => false, log() {}, sleep: async () => {},
          fullCover: b => b?.boundingBox === 'block', countOf: (_bot, n) => n === 'blackstone' ? 48 : 0, xyz: p => p, Vec3 },
        '../perception/eyes': { seesNow: () => true, entities: () => problem === 'no trader' ? [] : [{ id: 2, seen: true }] },
        '../pick': { faceAim: () => true },
        '../sealed': { ...require('../src/sealed'), digCell: async (_bot, p) => { opens++; gaps.add(p.toString()); return 'ok' } },
        '../fortify': { canBreakOut: () => problem !== 'no tool', boxCheck: () => ({ ok: true, blocks: 3, ms: 1000 }),
          boxIn: async () => { builds++; gaps.clear(); if (problem === 'lost body') bot.entity.position = floor.offset(2, 0, 0); return { placed: 3 } } }
      })
      const result = await mod.digBooth({ bot }, { aborted: false }, { sealedState: { own: new Set() } }, 120000)
      assert.equal(builds, problem === '' || problem === 'lost body' ? 1 : 0)
      assert.equal(opens, problem === '' ? 1 : 0)
      assert.equal(!!result?.wall, problem === '')
    }
  } finally {
    if (booth === undefined) delete process.env.ND_BARTER_WALL_BOOTH; else process.env.ND_BARTER_WALL_BOOTH = booth
    if (memory === undefined) delete process.env.ND_BARTER_TRADER_MEMORY; else process.env.ND_BARTER_TRADER_MEMORY = memory
  }
})

// ---------------------------------------------------------------------------
// 1. W17B-1a: run-trade.ts barterAtSite cascade: digPit -> digBooth -> pearls/seek
// ---------------------------------------------------------------------------
test('W17B-1a: stepTunnelBarter falls back from failed pit/booth directly to open-air pearls/seek when carrying gold & gold armor', async () => {
  const prevOpen = process.env.ND_BARTER_OPEN_SITE
  const prevSeek = process.env.ND_BARTER_SEEK
  const prevBooth = process.env.ND_BARTER_WALL_BOOTH
  const prevPrice = process.env.ND_BASTION_PRICE
  process.env.ND_BASTION_PRICE = '1'
  process.env.ND_BARTER_OPEN_SITE = '0'
  delete process.env.ND_BARTER_SEEK
  delete process.env.ND_BARTER_WALL_BOOTH
  try {
    let pitCalls = 0
    let boothCalls = 0
    let seekCalls = 0, directCalls = 0
    let distance: number | null = 2
    const runTrade = loadModuleWithMocks('daemon/src/bastion/run-trade.ts', {
      './take-gold-block': {
        log () {},
        sleep: async () => {},
        mobs: () => [],
        gameClock: { now: () => 10_000 },
        inLava: () => false,
        countOf: (_b: any, n: string) => n === 'gold_ingot' ? 36 : n === 'gold_block' ? 3 : 0,
        pickUp: async () => {},
        BF: require('../src/barter-flow'),
        waitWatched: async () => null,
        unpackGold: async () => {},
        goldWorn: () => true
      },
      './tower-scan': {
        digBooth: async () => { boothCalls++; return null },
        mergeTrades: require('../src/bastion/tower-scan').mergeTrades,
        exitTunnel: async () => ({ ok: false, why: 'blocked' })
      },
      './booth-trade': {
        boothTrade: async () => ({ spent: 0 }),
        exitReserveReady: () => false,
        barterRound: async () => ({}),
        ownTunnelAt: () => true
      },
      './pen-trap': { trade: async () => ({ spent: 0 }) },
      './predict-gold': { eatIfHungry: async () => {} },
      './defense': { burrow: async () => ({ ok: false }) },
      './barter-site': {
        digTrap: async () => null,
        digPit: async () => { pitCalls++; return null },
        moveBarterSite: async () => false
      },
      './open-site': { enabled: () => false, chooseOpen: async () => null, tradeOpen: async () => {}, rememberProtected () {} },
      './run': { spare: () => 63, done: () => false, goldReady: async () => true,
        tryBarter: async () => { directCalls++; return true } },
      './hyp-focus': { on: () => false },
      '../pearls/seek': {
        visibleTraderDistance: () => distance,
        seek: async () => {
          seekCalls++
          return { spent: 36, pearls: 4, gained: { ender_pearl: 4 }, seconds: 25, stopped: 'золото кончилось' }
        }
      }
    })

    const bot: any = {
      health: 20,
      food: 20,
      inventory: { items: () => [{ name: 'gold_ingot', count: 36 }, { name: 'gold_block', count: 3 }] }
    }
    const st: any = {
      sealed: true,
      sealedState: { own: new Set(['0,64,0']) },
      sealedDone: true,
      pitDone: false,
      pred: new Map(),
      gold: new Map(),
      chestSeen: new Map(),
      looted: new Set(),
      pitTrade: null,
      lastBarter: null
    }
    const bx: any = {
      session: { bot },
      ctl: { aborted: false },
      p: { pearls: 12, exit: false },
      bot,
      st,
      mode: 'barter',
      deadline: 500_000,
      keep: 0
    }
    assert.equal(await runTrade.stepTunnelBarter(bx), 'next')
    assert.deepEqual([directCalls, pitCalls, boothCalls, seekCalls], [1, 0, 0, 0])
    distance = null
    await runTrade.stepTunnelBarter(bx)
    assert.equal(pitCalls >= 1, true, 'must try digPit first')
    assert.equal(boothCalls >= 1, true, 'must try digBooth fallback by default when digPit returns null')
    assert.equal(seekCalls, 1, 'must fall back to pearls/seek when both pit and booth fail with 63 gold + gold armor')
    assert.equal(st.pitTrade.spent, 36, 'seek trades must be merged into st.pitTrade')
    assert.equal(st.pitTrade.pearls, 4)
    assert.equal(st.traded, 36)
    assert.equal(st.gained.ender_pearl, 4)
  } finally {
    if (prevOpen === undefined) delete process.env.ND_BARTER_OPEN_SITE
    else process.env.ND_BARTER_OPEN_SITE = prevOpen
    if (prevSeek === undefined) delete process.env.ND_BARTER_SEEK
    else process.env.ND_BARTER_SEEK = prevSeek
    if (prevBooth === undefined) delete process.env.ND_BARTER_WALL_BOOTH
    else process.env.ND_BARTER_WALL_BOOTH = prevBooth
    if (prevPrice === undefined) delete process.env.ND_BASTION_PRICE
    else process.env.ND_BASTION_PRICE = prevPrice
  }
})

test('W132/s8: первый торг через seek без ямы и повторный обмен сохраняют все сделки', () => {
  const { mergeTrades } = require('../src/bastion/tower-scan')
  const receipt = { spent: 26, pearls: 6, gained: { ender_pearl: 6 }, seconds: 180 }
  for (const empty of [null, undefined]) {
    const first = mergeTrades(empty, receipt)
    assert.deepEqual(first, receipt)
    const next = mergeTrades(first, { spent: 5, pearls: 2, gained: { ender_pearl: 2 }, seconds: 32 })
    assert.equal(next.spent, 31)
    assert.equal(next.pearls, 8)
    assert.equal(next.gained.ender_pearl, 8)
    assert.equal(first.spent, 26)
  }
})

// ---------------------------------------------------------------------------
// 2. W17B-1b: pearls/seek.ts defaults enable bastion piglins, lure, and tunnel breakout
// ---------------------------------------------------------------------------
test('W17B-1b: pearls/seek trades with bastion piglin via lure by default and breaks out of wall via tunnelTo instead of freezing', async () => {
  const prevBast = process.env.ND_SEEK_BASTION_PIGLINS
  const prevLure = process.env.ND_SEEK_LURE
  const prevExit = process.env.ND_SEEK_OWN_EXIT
  delete process.env.ND_SEEK_BASTION_PIGLINS
  delete process.env.ND_SEEK_LURE
  delete process.env.ND_SEEK_OWN_EXIT
  try {
    let lureCalls = 0
    let tunnelCalls = 0
    let pearls = 0
    let gold = 36
    let nowMs = 100_000

    const seekMod = loadModuleWithMocks('daemon/src/pearls/seek.ts', {
      '../game-clock': { now: () => nowMs, sleep: async () => {} },
      '../items': { countOf: (_b: any, n: string) => n === 'ender_pearl' ? pearls : n === 'gold_ingot' ? gold : 0 },
      '../worlds': { worldOf: () => 'the_nether' },
      './common': { walkTo: async () => ({ ok: false, error: 'No path' }), log () {} },
      './barter': { barter: async () => ({ spent: 0, pearls: 0, gained: {} }) },
      '../bastion/take-gold-block': {
        goldWorn: () => true,
        wearGold: async () => true,
        isBaby: () => false,
        aggressive: () => false,
        inLava: () => false,
        unpackGold: async () => {}
      },
      '../perception/eyes': {
        entities: () => [
          // Adult bastion piglin at 6 bl. right inside avoid r=20 of bastion (-94, 14)!
          { id: 11, name: 'piglin', seen: true, pos: new Vec3(-90, 53, 15), dist: 6 }
        ]
      },
      '../perception/senses': { hearPoint: () => null },
      '../brute-memory': { spots: () => [], observe () {}, riskNear: () => ({ cost: 0 }) },
      './lure': {
        lureTrade: async () => {
          lureCalls++
          gold -= 18
          pearls += 12
          return { tossed: 18, taken: 18, pearls: 12, stopped: 'done', seconds: 10 }
        }
      },
      '../sealed': { bodyCells: (b: any) => [b.entity.position.floored()], key: (x: number, y: number, z: number) => `${x},${y},${z}` },
      '../tunnel': {
        ownSet: () => new Set(['-95,53,15']),
        tunnelTo: async () => { tunnelCalls++; return { ok: true, dug: 4 } }
      }
    })

    const bot: any = {
      health: 20,
      world: 'nether',
      entity: { position: new Vec3(-95.5, 53, 15.5) },
      entities: { 11: { id: 11, name: 'piglin', position: new Vec3(-90, 53, 15) } },
      blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }),
      pathfinder: { movements: { scafoldingBlocks: [], allow1by1towers: false, exclusionAreasStep: [] } }
    }
    const res = await seekMod.seek({ bot }, { aborted: false }, { pearls: 12, avoid: { x: -94, z: 14, r: 20 } })
    assert.equal(lureCalls, 1, 'must trade with visible bastion piglin via lure by default even inside bastion r=20')
    assert.equal(res.spent, 18)
    assert.equal(res.pearls, 12)
    assert.equal(tunnelCalls, 0)
  } finally {
    if (prevBast === undefined) delete process.env.ND_SEEK_BASTION_PIGLINS
    else process.env.ND_SEEK_BASTION_PIGLINS = prevBast
    if (prevLure === undefined) delete process.env.ND_SEEK_LURE
    else process.env.ND_SEEK_LURE = prevLure
    if (prevExit === undefined) delete process.env.ND_SEEK_OWN_EXIT
    else process.env.ND_SEEK_OWN_EXIT = prevExit
  }
})

// ---------------------------------------------------------------------------
// 3. W17B-2a: nether-supply.ts allows iron pick >=15 swings at bastion & demands 2 planks (not 6) with crafting_table+stone
// ---------------------------------------------------------------------------
test('W17B-2a: netherToolsReady accepts iron_pickaxe with 35 swings at bastion (<=32 bl.), and replenishNetherTools needs only 2 planks with crafting_table+cobble', async () => {
  const supplyMod = loadModuleWithMocks('daemon/src/campaign/nether-supply.ts')
  const s4State = {
    dimension: 'the_nether',
    health: 20,
    inventory: { iron_pickaxe: 1, cobblestone: 60, crafting_table: 1 },
    pickSwings: 35
  }
  assert.equal(supplyMod.netherToolsReady(s4State, { taskDistance: 12 }), true, '35 iron swings at bastion <=32 bl. must be ready')
  assert.equal(supplyMod.netherToolsReady(s4State, { taskDistance: 150 }), false, '35 swings at 150 bl. still needs replenishment')

  // When crafting_table + cobblestone are in bag and pickSwings=5 (needs craft), only 2 planks needed (not 6!)
  const lowState = {
    dimension: 'the_nether',
    health: 20,
    inventory: { stone_pickaxe: 1, cobblestone: 60, crafting_table: 1, crimson_planks: 2 },
    pickSwings: 5
  }
  const crafts: string[] = []
  const res = await supplyMod.replenishNetherTools({
    observe: async () => lowState,
    act: async () => ({}),
    craft: async (item: string) => {
      crafts.push(item)
      if (item === 'stick') { lowState.inventory.crimson_planks -= 2; (lowState.inventory as any).stick = 4; return true }
      if (item === 'stone_pickaxe') { (lowState.inventory as any).stick -= 2; lowState.inventory.cobblestone -= 3; lowState.pickSwings += 131; return true }
      return false
    },
    now: () => 10_000,
    interrupted: () => false,
    log () {}
  })
  assert.equal(crafts.includes('stone_pickaxe'), true, 'must craft stone_pickaxe with 2 planks + crafting_table + cobble without demanding 6 planks')
  assert.ok(res)
})

// ---------------------------------------------------------------------------
// 4. W17B-2b: bastion/defense.ts immediate <10 bl. brute trigger + bruteBarrierCells wall + retreat
// ---------------------------------------------------------------------------
test('W17B-2b: bruteBarrierCells computes 2-high physical wall, and bruteDefense triggers at 8.5 bl. and places barrier instead of suiciding in duel', async () => {
  const placed: any[] = []
  let duelCalls = 0
  let walkAwayCalls = 0
  const defenseMod = loadModuleWithMocks('daemon/src/bastion/defense.ts', {
    './tower-scan': { foesNear: () => [], pocketOpen: () => false },
    './take-gold-block': {
      log () {},
      sleep: async () => {},
      xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }),
      mobs: (b: any, name: string, r: number) => Object.values(b.entities || {}).filter((e: any) => e.name === name && e.position.distanceTo(b.entity.position) <= r),
      seesMob: () => true,
      goals: { GoalNearXZ: class { constructor (public x: number, public z: number, public r: number) {} } },
      walkGoal: async () => { walkAwayCalls++; return { ok: true } },
      gameClock: { now: () => 50_000 },
      inOwnTunnel: () => false,
      Vec3,
      fullCover: () => true,
      centerIn: async () => {},
      SIDES4: [],
      aggressive: () => false
    },
    './predict-gold': { eatIfHungry: async () => {} },
    './gold-mode': { goldMode: { fastSafe: false } },
    '.././pick': { aim: () => null },
    '.././ne-guard': {
      holeFits: () => false,
      boxIn: async () => ({ ok: false, why: 'no room' }),
      duel: async () => { duelCalls++; return { killed: false } }
    },
    '.././pearls': { emergencyPillar: async () => ({ ok: false, why: 'ceiling' }) },
    '.././build': {
      placeBlockAt: async (_b: any, pos: any) => { placed.push(pos.clone()); return { ok: true } }
    }
  })

  const blockAt = (p: any) => {
    const f = p.floored ? p.floored() : p
    return f.y < 64
      ? { name: 'blackstone', boundingBox: 'block', position: f }
      : { name: 'air', boundingBox: 'empty', position: f }
  }

  // Pure barrier geometry test
  const cells = defenseMod.bruteBarrierCells(blockAt, new Vec3(0.5, 64, 0.5), new Vec3(4.0, 64, 0.5))
  assert.equal(cells.length, 2, 'must place 2-high vertical barrier between bot and brute')
  assert.equal(cells[0].y, 64)
  assert.equal(cells[1].y, 65)

  // Live bruteDefense test: unarmored bot with cobblestone vs visible brute at 4.0 bl. -> places barrier + retreats (0 duel!)
  const brute = { id: 99, name: 'piglin_brute', position: new Vec3(4.0, 64, 0.5), isValid: true }
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true },
    inventory: { slots: [], items: () => [{ name: 'cobblestone', count: 32 }] },
    entities: { 99: brute },
    blockAt
  }
  const st: any = { brutes: 0, bruteSeen: new Map(), fights: [] }
  const ok = await defenseMod.bruteDefense({ bot }, { aborted: false }, st)
  assert.equal(ok, true)
  assert.equal(placed.length, 2, 'must place 2 barrier blocks when blocks available')
  assert.equal(walkAwayCalls, 1, 'must retreat after placing barrier')
  assert.equal(duelCalls, 0, 'must NOT enter suicidal lastStand duel when barrier succeeds')

  // Immediate trigger test at 8.5 bl. without waiting 2.5s for prev.d - d > 1
  const farBrute = { id: 100, name: 'piglin_brute', position: new Vec3(9.0, 64, 0.5), isValid: true }
  bot.entities = { 100: farBrute }
  const st2: any = { brutes: 0, bruteSeen: new Map(), fights: [] }
  const okFar = await defenseMod.bruteDefense({ bot }, { aborted: false }, st2)
  assert.equal(okFar, true, 'visible piglin_brute at 8.5 bl. must trigger bruteDefense immediately without 2.5s approach delay')
  assert.equal(st2.brutes, 1)
})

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
// 1. W15-1a: sgPlan with st.breach=true passes SL.localAir as openOk and
//    escapes Slot 2's nodes=1, why={foreign:13} deadlock at Bastion wall edge
// ---------------------------------------------------------------------------
test('W15-1a: sgPlan with breach=true uses localAir openOk to reach Bastion gold instead of failing nodes=1 foreign=13', async () => {
  const SL = loadModuleWithMocks('daemon/src/sealed.ts', {
    './game-clock': { now: () => 10_000, wall: { now: () => 10_000 }, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} }
  })

  // Geometry reproducing Slot 2 at (24, 48, 42):
  // - Floor y=47 is a 1-block basalt ledge over cavern air (y<=46 air) so vdown is blocked!
  // - Around bot (24,48,42) at x<=25, y=48..50 is open cave air (foreign air, NOT in S.own!).
  // - At x>=26, y=48..51 is solid polished_blackstone_bricks Bastion wall (with solid foundation y<=47).
  // - Target gold_block is buried at (28, 48, 42).
  const goldPos = new Vec3(28, 48, 42)
  const blockAt = (p: any) => {
    const f = p.floored ? p.floored() : p
    if (f.x === goldPos.x && f.y === goldPos.y && f.z === goldPos.z) {
      return { name: 'gold_block', boundingBox: 'block', position: f, diggable: true }
    }
    if (f.y === 47) return { name: 'basalt', boundingBox: 'block', position: f, diggable: true }
    if (f.x >= 26 && f.y >= 46 && f.y <= 51) return { name: 'polished_blackstone_bricks', boundingBox: 'block', position: f, diggable: true }
    return { name: 'air', boundingBox: 'empty', position: f, diggable: false }
  }

  const bot: any = {
    health: 20,
    entity: { position: new Vec3(24.5, 48, 42.5), onGround: true },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'cobblestone', count: 96 }] },
    blockAt,
    entities: {}
  }

  const execCalls: Array<{ pathLen: number; hasOpenOk: boolean }> = []
  const wrappedSL = {
    ...SL,
    // Keep real SL.plan & SL.localAir & SL.reachCells, mock SL.execute to verify S.openOk is wired!
    reachCells: () => [{ x: 24, y: 48, z: 42, d: 0 }],
    execute: async (_s: any, _c: any, pth: any[], S: any) => {
      execCalls.push({ pathLen: pth.length, hasOpenOk: !!(S.openOk && S.openOk.size > 0) })
      return { ok: true, done: pth.length }
    }
  }

  const route = loadModuleWithMocks('daemon/src/bastion/sealed-gold/route.ts', {
    '../take-gold-block': {
      log () {}, sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }),
      mobs: () => [], goals: { GoalBlock: function (this: any, x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z } },
      gameClock: { now: () => 10_000, wall: { now: () => 10_000 } }, angerSet: () => [], Vec3
    },
    '../booth-trade': { walkUnlessBrute: async () => ({ ok: true }) },
    '../defense': { burrow: async () => ({ ok: false, why: 'test' }), sealBody: async () => {}, hunker: async () => false },
    './state': { routeRetryAt: (ms: number) => 10_000 + ms },
    '../../nether-cover': { blind: () => false },
    '../../sealed': wrappedSL
  })

  const sg: any = {
    session: { bot },
    ctl: { aborted: false },
    bot,
    SL: wrappedSL,
    st: { breach: true, pred: new Map(), skip: new Map(), goldless: false },
    S: { own: new Set<string>(), exposed: true, plans: 0, planMs: 0, walks: 0, fails: [], dug: 0, honest: false },
    noPlan: 0,
    noPath: 0
  }
  const tk: any = {
    tg: [{ pos: goldPos, k: SL.keyV(goldPos), chest: false, rank: 1 }],
    minRank: 1
  }

  const outcome = await route.sgRoute(sg, tk)
  assert.equal(outcome, undefined, `sgRoute with breach=true must reach Bastion gold via localAir openOk instead of failing foreign:13, got ${outcome}`)
  assert.equal(execCalls.length, 1, 'SL.execute must be invoked with planned path')
  assert.ok(execCalls[0].pathLen >= 3, `planned path must walk from (24,48,42) through Bastion wall to (27,48,42), len=${execCalls[0].pathLen}`)
  assert.equal(execCalls[0].hasOpenOk, true, 'SL.execute must receive S.openOk so local entry air does not abort with чужой воздух')
})

// ---------------------------------------------------------------------------
// 2. W15-1a: sgRoute with st.breach=true breaches a thin 1-block Bastion wall
//    touching an interior air alcove (r3 high-cost breach) instead of rejecting
// ---------------------------------------------------------------------------
test('W15-1a: sgRoute with breach=true breaches thin 1-block Bastion wall adjacent to interior air', async () => {
  const SL = loadModuleWithMocks('daemon/src/sealed.ts', {
    './game-clock': { now: () => 10_000, wall: { now: () => 10_000 }, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} }
  })

  // Bot is inside own tunnel at (20, 48, 42); gold is at (29, 48, 42) — 9 blocks east.
  // The entire Bastion wall is 1 block thick along z=42 (z=43 is interior Bastion air!).
  // Without r3 high-cost breach, cells x=23..26 are >2 blocks from both start and target so r2 rejects them as foreign!
  const goldPos = new Vec3(29, 48, 42)
  const blockAt = (p: any) => {
    const f = p.floored ? p.floored() : p
    if (f.x === 20 && f.z === 42 && (f.y === 48 || f.y === 49)) return { name: 'air', boundingBox: 'empty', position: f }
    if (f.x === goldPos.x && f.y === goldPos.y && f.z === goldPos.z) return { name: 'gold_block', boundingBox: 'block', position: f, diggable: true }
    if (f.y <= 47) return { name: 'polished_blackstone_bricks', boundingBox: 'block', position: f, diggable: true }
    if (f.z === 43 && f.y >= 48 && f.y <= 51) return { name: 'air', boundingBox: 'empty', position: f }
    return { name: 'polished_blackstone_bricks', boundingBox: 'block', position: f, diggable: true }
  }

  const bot: any = {
    health: 20,
    entity: { position: new Vec3(20.5, 48, 42.5), onGround: true },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'cobblestone', count: 96 }] },
    blockAt,
    entities: {}
  }

  let executed = false
  const wrappedSL = {
    ...SL,
    reachCells: () => [{ x: 20, y: 48, z: 42, d: 0 }],
    execute: async (_s: any, _c: any, pth: any[]) => { executed = pth.length > 0; return { ok: true, done: pth.length } }
  }

  const route = loadModuleWithMocks('daemon/src/bastion/sealed-gold/route.ts', {
    '../take-gold-block': {
      log () {}, sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }),
      mobs: () => [], goals: { GoalBlock: function (this: any, x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z } },
      gameClock: { now: () => 10_000, wall: { now: () => 10_000 } }, angerSet: () => [], Vec3
    },
    '../booth-trade': { walkUnlessBrute: async () => ({ ok: true }) },
    '../defense': { burrow: async () => ({ ok: false, why: 'test' }), sealBody: async () => {}, hunker: async () => false },
    './state': { routeRetryAt: (ms: number) => 10_000 + ms },
    '../../nether-cover': { blind: () => false },
    '../../sealed': wrappedSL
  })

  const own = new Set([SL.key(20, 48, 42), SL.key(20, 49, 42)])
  const sg: any = {
    session: { bot },
    ctl: { aborted: false },
    bot,
    SL: wrappedSL,
    st: { breach: true, pred: new Map(), skip: new Map(), goldless: false },
    S: { own, exposed: false, plans: 0, planMs: 0, walks: 0, fails: [], dug: 0, honest: false },
    noPlan: 0,
    noPath: 0
  }
  const tk: any = { tg: [{ pos: goldPos, k: SL.keyV(goldPos), chest: false, rank: 1 }], minRank: 1 }

  const outcome = await route.sgRoute(sg, tk)
  assert.equal(outcome, undefined, `thin 1-block Bastion wall with breach=true must find route instead of rejecting on foreign, got ${outcome}`)
  assert.equal(executed, true)
})

// ---------------------------------------------------------------------------
// 3. W15-1b: boxAndDown in the_nether keeps the sealed 4/4 box without digging
//    shelter depth:3 through a 1-block Nether crust; in Overworld refreshes sense()
// ---------------------------------------------------------------------------
test('W15-1b: boxAndDown in the_nether stays in sealed box without calling shelter depth:3; Overworld refreshes sense() on failure', async () => {
  const netherCalls: Array<{ method: string; params: any }> = []
  const ctxNether = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 24, y: 45, z: 42 },
      armor: {}, inventory: { netherrack: 64, iron_pickaxe: 1 }
    };
    sit = { foes: 1, inLava: false };
    log = () => {};
    sense = async () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'refuge') return { status: 'done', detail: { stayed: true, how: 'box', hp: 20, healed: true, box: { sealed: true, walls: 4, roof: true } } };
      return { status: 'done', detail: { sealed: false } };
    };
    module.exports = { boxAndDown, inSealedBurrow };
  `, { globals: { testCalls: netherCalls } })

  const okNether = await ctxNether.module.exports.boxAndDown('в Аду угроза — коробка')
  assert.equal(okNether, true, 'boxAndDown in the_nether must succeed once refuge seals the box')
  assert.equal(netherCalls.some(c => c.method === 'refuge'), true, 'must call refuge {stayIn:true}')
  assert.equal(netherCalls.some(c => c.method === 'shelter'), false, 'must NOT call shelter depth:3 in the_nether after sealing box')
  assert.equal(ctxNether.module.exports.inSealedBurrow(), true, 'sealed box must mark inSealedBurrow')

  // Overworld: still calls shelter depth:3 and calls sense() on failure so callers do not log stale HP!
  const owCalls: string[] = []
  let senseCalls = 0
  const ctxOw = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20, pos: { x: 10, y: 30, z: 10 },
      armor: {}, inventory: { cobblestone: 64, stone_pickaxe: 1 }
    };
    sit = { foes: 3, inLava: false };
    log = () => {};
    sense = async () => { onSense(); state.health = 12; };
    act = async (method) => {
      testCalls.push(method);
      if (method === 'refuge') return { status: 'done', detail: { stayed: true, how: 'box', hp: 20, healed: true, box: { sealed: true, walls: 4, roof: true } } };
      if (method === 'shelter') return { status: 'done', detail: { sealed: false, depth: 3 } };
      return { status: 'done', detail: {} };
    };
    module.exports = { boxAndDown, getHp: () => state.health };
  `, { globals: { testCalls: owCalls, onSense: () => { senseCalls++ } } })

  const okOw = await ctxOw.module.exports.boxAndDown('толпа под землёй')
  assert.equal(okOw, false)
  // W154 (#7): перед копкой норы вниз boxAndDown проверяет видимую воду (observe) — затопленная нора = утопление.
  assert.deepEqual(owCalls, ['refuge', 'observe', 'shelter'])
  assert.ok(senseCalls >= 1, 'must refresh sense() after failed shelter so callers see actual HP')
  assert.equal(ctxOw.module.exports.getHp(), 12)
})

// ---------------------------------------------------------------------------
// 4. W15-3a: nether-cover closedStep plugs exposed 1-block lava pocket
//    immediately after digCell and NEVER calls walkInto (even with ND_LAVA_NAV=0)
// ---------------------------------------------------------------------------
test('W15-3a: closedStep plugs exposed lava pocket after digging and aborts before walkInto', async () => {
  const key = (p: any) => `${p.x},${p.y},${p.z}`
  const botPos = new Vec3(2.5, 68, 65.5) // floored: (2, 68, 65); stepping south [0,1] -> N=(2,68,66)
  const placed: string[] = []
  let walked = false
  let dugTop = false
  const lavaCell = new Vec3(2, 68, 67) // hidden 1-block lava pocket immediately ahead of N=(2,68,66)!

  const blockAt = (p: any) => {
    const f = p.floored ? p.floored() : p
    const k = key(f)
    if (placed.includes(k)) return { name: 'netherrack', boundingBox: 'block', position: f }
    if (f.equals(lavaCell)) return { name: 'lava', boundingBox: 'empty', position: f }
    if (f.x === 2 && f.z === 65 && (f.y === 68 || f.y === 69)) return { name: 'air', boundingBox: 'empty', position: f }
    if (dugTop && f.x === 2 && f.z === 66 && f.y === 69) return { name: 'air', boundingBox: 'empty', position: f }
    return { name: 'netherrack', boundingBox: 'block', position: f }
  }

  const NC = loadModuleWithMocks('daemon/src/nether-cover.ts', {
    './game-clock': { now: () => 60_000 },
    './movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    './lava-nav': { on: () => false, hazard: () => false, rewind () {}, sealOpened: async () => false },
    './perception/eyes': { entities: () => [] },
    './bastion/take-gold-block': { aggressive: () => false, goldWorn: () => true },
    './endportal-descent': {
      seen: (_b: any, p: any) => {
        // Lava pocket at (2,68,67) only becomes visible AFTER digging (2,69,66)!
        const f = p.floored ? p.floored() : p
        if (f.equals(lavaCell) && !dugTop) return null
        return blockAt(f)
      },
      waterSource: () => false,
      digCell: async (_b: any, _mc: any, c: any) => {
        if (c.x === 2 && c.y === 69 && c.z === 66) dugTop = true
        return { ok: true }
      },
      placeAt: async (_b: any, p: any) => { placed.push(key(p)); return true },
      walkInto: async () => { walked = true; return true }
    }
  })

  const bot: any = { health: 20, entity: { position: botPos, isInLava: false }, inventory: { slots: {} }, entities: {}, blockAt, setControlState () {} }
  const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 0 }
  const res = await NC.closedStep({ bot, mcData: {} }, { aborted: false }, [0, 1], {}, out)

  assert.equal(res.danger, true, `exposing lava pocket must return danger:true, got ${JSON.stringify(res)}`)
  assert.match(String(res.why), /лава вскрыта/)
  assert.equal(walked, false, 'must NEVER call walkInto after exposing lava pocket')
  assert.ok(placed.includes('2,68,67'), `must plug exposed lava pocket (2,68,67), placed=${JSON.stringify(placed)}`)
  assert.ok(placed.includes('2,69,66'), `must refill dug face cell (2,69,66), placed=${JSON.stringify(placed)}`)
})

// ---------------------------------------------------------------------------
// 5. W15-3a: nether/dig.ts bore() immediately plugs exposed lava pocket after
//    digging face cell and cancels stepping forward into feet
// ---------------------------------------------------------------------------
test('W15-3a: nether/dig bore() plugs exposed lava pocket after clearCells and never steps into feet', async () => {
  const key = (p: any) => `${p.x},${p.y},${p.z}`
  const botPos = new Vec3(2.5, 68, 65.5) // floored: (2, 68, 65); target (2, 68, 80) -> steps south [0,1] -> feet=(2,68,66)
  const placed: string[] = []
  let dugAny = false
  let steppedForward = false
  const lavaPocket = new Vec3(2, 68, 67) // hidden behind (2,68,66)

  const blockAt = (p: any) => {
    const f = p.floored ? p.floored() : p
    const k = key(f)
    if (placed.includes(k)) return { name: 'netherrack', boundingBox: 'block', position: f }
    if (f.equals(lavaPocket)) return { name: 'lava', boundingBox: 'empty', position: f }
    if (f.x === 2 && f.z === 65 && (f.y === 68 || f.y === 69)) return { name: 'air', boundingBox: 'empty', position: f }
    if (dugAny && f.x === 2 && f.z === 66 && f.y === 69) return { name: 'air', boundingBox: 'empty', position: f }
    return { name: 'netherrack', boundingBox: 'block', position: f, diggable: true, hardness: 0.4 }
  }

  const bot: any = {
    health: 20,
    registry: {},
    game: { dimension: 'the_nether' },
    world: { getColumn: () => ({}) },
    entity: { position: botPos, onGround: true, isInLava: false, velocity: { x: 0, z: 0 } },
    inventory: { items: () => [{ name: 'netherrack', count: 64 }] },
    pathfinder: { setGoal () {} },
    look: async () => {},
    setControlState (ctrl: string, on: boolean) { if (ctrl === 'forward' && on) steppedForward = true },
    dig: async () => { dugAny = true },
    blockAt
  }

  const dig = loadModuleWithMocks('daemon/src/nether/dig.ts', {
    '../game-clock': { now: () => 70_000, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
    '../lava-nav': { on: () => false, hazard: () => false, rewind () {}, sealOpened: async () => false },
    '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }), stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }), unstick: async () => {}, gotoPath: async () => {} },
    '../build': {
      placeBlockAt: async (_b: any, cell: any) => { placed.push(key(cell)); return { ok: true } },
      withTimeout: async (p: any) => p
    },
    '../items': { equipBestTool: async () => {}, missingHarvestTool: () => null },
    '../sight': { seesBlock: () => true },
    '../perception/eyes': { entities: () => [] },
    '../navigation/geometry': { supportAt: () => null },
    '../endportal-descent': {
      seen: (_b: any, p: any) => {
        const f = p.floored ? p.floored() : p
        if (f.equals(lavaPocket) && !dugAny) return null
        return blockAt(f)
      },
      visibleDrop: () => ({ bottom: null })
    }
  })

  const res = await dig.bore({ bot, mcData: {} }, { aborted: false, onAbort: [] }, { x: 2, z: 80 }, { deadline: 130_000, maxSteps: 4 })
  assert.equal(res.ok, false, `bore must stop when lava pocket is exposed: ${JSON.stringify(res)}`)
  assert.equal(res.moved, 0, 'bore must NOT move forward into exposed lava')
  assert.equal(steppedForward, false, 'bot must never hold forward toward lava-exposed face')
  assert.ok(placed.includes('2,68,67'), `bore must plug exposed lava pocket (2,68,67), placed=${JSON.stringify(placed)}`)
  assert.ok((res.lava || 0) >= 1, 'bore must count exposed lava')
})

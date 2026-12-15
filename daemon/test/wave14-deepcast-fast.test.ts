'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
const mcData = require('minecraft-data')('1.21.11')

import { runDeepLava } from '../src/campaign/deep-lava'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'

const CAST1_FILE = path.join(__dirname, '../src/cast1.js')

function loadCast1Vm(stubs: Record<string, any> = {}) {
  const realRequire = createRequire(CAST1_FILE)
  const merged: Record<string, any> = {
    './fauna': { castHazard: () => null },
    '../fauna': { castHazard: () => null },
    ...stubs
  }
  const context: any = {
    module: { exports: {} },
    console: { log () {}, error () {} },
    process,
    require (name: string) {
      if (merged[name]) return merged[name]
      return realRequire(name)
    }
  }
  const src = bodySource(CAST1_FILE) + `
    module.exports._test = {
      getC: () => C,
      setC: fn => { C = fn },
      shiftPillar,
      castCell,
      onePlan,
      oneCells,
      clearLavaRay,
      geom1,
      geomOf1,
      cells,
      plan1,
      castOne,
      sourceState1,
      keyOf
    };
  `
  vm.runInNewContext(src, cjsContext(context))
  return context.module.exports._test
}

function makeBlock(p: any, name: string, level = 0) {
  return {
    name,
    position: p,
    boundingBox: /^(air|cave_air|void_air|water|lava|fire)$/.test(name) ? 'empty' : 'block',
    getProperties: () => ({ level })
  }
}

// ============================================================================
// W14-3a: shiftPillar at want=0 under underground Y=-54 deepslate ceiling &
//         digging safe ceiling blocks at want=2 (Slot 4 L431)
// ============================================================================

test('W14-3a: shiftPillar(ox, 0) shifts under Y=-54 deepslate ceiling [j=2,3] without "место занято"', async () => {
  const t = loadCast1Vm()
  const origin = new Vec3(73, -54, -81)
  const g = t.geom1(origin, 'z', 1)
  const blocks = new Map<string, string>()
  const k = (p: any) => `${p.x},${p.y},${p.z}`
  // Solid floor under G(0), G(1), G(-1)
  for (const col of [-1, 0, 1]) blocks.set(k(g.G(col, -1)), 'deepslate')
  // Underground deepslate ceiling at j=2,3 above G(±1) (Slot 4 L431 exact geometry!)
  for (const col of [-1, 1]) for (const j of [2, 3]) blocks.set(k(g.G(col, j)), 'deepslate')
  // Lava source reachable from G(1, 0)
  for (const cell of t.cells(g).filter((c: any) => c.h > 0)) blocks.set(k(cell.c), 'obsidian')
  blocks.set(k(g.H(1, -1)), 'lava')

  const botPos = g.G(0, 0).offset(0.5, 0, 0.5)
  let bot: any
  const movedTo: any[] = []
  t.setC(() => ({
    eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
    levelOf: (b: any) => b.getProperties().level,
    hasFluid: (b: any) => !!b && /^(water|lava)$/.test(b.name),
    isSolid: (b: any) => !!b && b.boundingBox === 'block',
    digRisk: () => null,
    digVisible: async (_b: any, blk: any) => { blocks.delete(k(blk.position)) },
    walk: async (b: any, _ctl: any, goal: any) => {
      b.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
      movedTo.push({ x: goal.x, y: goal.y, z: goal.z })
      return true
    },
    centreOn: async () => {},
    scoopAim: (b: any, p: any) => b.entity.position.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.8, 0.5)) <= 4.35 ? p.offset(0.5, 0.8, 0.5) : null,
    countOf: () => 0
  }))
  bot = {
    entity: { position: botPos },
    blockAt: (p: any) => makeBlock(p, blocks.get(k(p)) || 'air'),
    inventory: { items: () => [] },
    pathfinder: { setGoal () {} }
  }
  const ox: any = {
    session: { mcData },
    ctl: { aborted: false, onAbort: [] },
    p: {},
    bot,
    t0: Date.now(),
    deadline: Date.now() + 60000,
    report: { trace: [], dug: 0, placed: 0 },
    g,
    g0: g.G(0, 0),
    own: new Set(),
    h: 0,
    col: 0,
    pc: g.G(0, 0),
    used: new Set(),
    digKeys: new Set(),
    shifted: new Set(['0:0'])
  }

  const ok = await t.shiftPillar(ox, 0)
  assert.equal(ok, true, 'shiftPillar(ox, 0) must succeed when G(1,0..1) is air even if G(1,2..3) is deepslate')
  assert.equal(ox.col, 1)
  assert.equal(ox.report.dug, 0, 'ground shift (want=0) should not even need to dig j=2,3')
  assert.ok(!ox.report.trace.some((s: string) => /место занято/.test(s)), `unexpected trace: ${ox.report.trace.join(' | ')}`)
})

test('W14-3a: shiftPillar(ox, 2) digs safe deepslate ceiling in G(±1,2..3) and still refuses fluid/obsidian', async () => {
  const itemsStub = { missingHarvestTool: () => null, equipBestTool: async () => {} }
  const buildStub = {
    placeBlockAt: async () => ({ ok: true }),
    towerUp: async (b: any) => { b.entity.position = b.entity.position.offset(0, 1, 0); return { placed: 1 } }
  }
  const t = loadCast1Vm({ './items': itemsStub, '../items': itemsStub, './build': buildStub, '../build': buildStub })
  const origin = new Vec3(73, -54, -81)
  const g = t.geom1(origin, 'z', 1)
  const blocks = new Map<string, string>()
  const k = (p: any) => `${p.x},${p.y},${p.z}`
  for (const col of [-1, 0, 1]) blocks.set(k(g.G(col, -1)), 'deepslate')
  // G(1) has lava at j=2 (MUST be refused!); G(-1) has safe deepslate at j=2,3 (MUST be dug and climbed!).
  blocks.set(k(g.G(1, 2)), 'lava')
  blocks.set(k(g.G(-1, 2)), 'deepslate')
  blocks.set(k(g.G(-1, 3)), 'deepslate')
  blocks.set(k(g.H(-1, -1)), 'lava')

  t.setC(() => ({
    eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
    levelOf: (b: any) => b.getProperties().level,
    hasFluid: (b: any) => !!b && /^(water|lava)$/.test(b.name),
    isSolid: (b: any) => !!b && b.boundingBox === 'block',
    digRisk: () => null,
    digVisible: async (_b: any, blk: any) => { blocks.delete(k(blk.position)) },
    dryFeet: async () => {},
    descend: async (b: any, _ctl: any, toY: number) => { b.entity.position = new Vec3(b.entity.position.x, toY, b.entity.position.z) },
    walk: async (b: any, _ctl: any, goal: any) => { b.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5); return true },
    centreOn: async () => {},
    scoopAim: (b: any, p: any) => b.entity.position.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.8, 0.5)) <= 4.35 ? p.offset(0.5, 0.8, 0.5) : null,
    countOf: () => 0
  }))
  const bot: any = {
    entity: { position: g.G(0, 0).offset(0.5, 0, 0.5) },
    blockAt: (p: any) => makeBlock(p, blocks.get(k(p)) || 'air'),
    inventory: { items: () => [] },
    pathfinder: { setGoal () {} }
  }
  const ox: any = {
    session: { mcData },
    ctl: { aborted: false, onAbort: [] },
    p: {},
    bot,
    t0: Date.now(),
    deadline: Date.now() + 60000,
    report: { trace: [], dug: 0, placed: 0 },
    g,
    g0: g.G(0, 0),
    own: new Set(),
    h: 0,
    col: 0,
    pc: g.G(0, 0),
    used: new Set(),
    digKeys: new Set(),
    shifted: new Set(['2:0'])
  }

  const ok = await t.shiftPillar(ox, 2)
  assert.equal(ok, true, 'shiftPillar(ox, 2) must skip fluid-blocked G(1) and dig safe deepslate in G(-1)')
  assert.equal(ox.col, -1)
  assert.equal(ox.h, 2)
  assert.ok(ox.report.dug >= 2, `expected >=2 ceiling blocks dug, got ${ox.report.dug}`)
})

// ============================================================================
// W14-3b: castCell invokes clearLavaRay even at ox.h === 0
// ============================================================================

test('W14-3b: castCell clears overhanging deepslate blocking lava ray at ground level (ox.h === 0)', async () => {
  const itemsStub = { missingHarvestTool: () => null, equipBestTool: async () => {} }
  const t = loadCast1Vm({ './items': itemsStub, '../items': itemsStub })
  const origin = new Vec3(10, -54, 10)
  const g = t.geom1(origin, 'z', 1)
  const blocks = new Map<string, string>()
  const k = (p: any) => `${p.x},${p.y},${p.z}`
  // Lava at I(0, -1), overhang deepslate at H(0, 0) blocking ray from G(0, 0) eyes!
  // Note: H(0,0) has NO lava adjacent (lava is at I(0,-1), diagonally below, not SIDES4/UP/DOWN of H(0,0)).
  // Mark upper cells obsidian so topLeft(ox)===0 (testing ray-clearing, not pillar-lava reservation).
  for (const c of t.cells(g).filter((x: any) => x.h > 0)) blocks.set(k(c.c), 'obsidian')
  blocks.set(k(g.I(0, -1)), 'lava')
  blocks.set(k(g.H(0, 0)), 'deepslate')
  blocks.set(k(g.F(0, -2)), 'deepslate')
  blocks.set(k(g.at(0, -2)), 'deepslate')

  let clearedBlock = false
  t.setC(() => ({
    eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
    levelOf: (b: any) => b.getProperties().level,
    hasFluid: (b: any) => !!b && /^(water|lava)$/.test(b.name),
    isSolid: (b: any) => !!b && b.boundingBox === 'block',
    digRisk: () => null,
    digVisible: async (_b: any, blk: any) => { blocks.delete(k(blk.position)); clearedBlock = true },
    aimFor: (_b: any, ref: any) => ref.offset(0.5, 1, 0.5),
    scoopAim: (_b: any, p: any) => blocks.has(k(g.H(0, 0))) ? null : p.offset(0.5, 0.8, 0.5),
    countOf: (_b: any, name: string) => name === 'water_bucket' ? 1 : 0,
    hold: async () => false
  }))
  const bot: any = {
    entity: { position: g.G(0, 0).offset(0.5, 0, 0.5) },
    blockAt: (p: any) => makeBlock(p, blocks.get(k(p)) || 'air'),
    inventory: { items: () => [{ name: 'water_bucket', count: 1 }] },
    pathfinder: { setGoal () {} }
  }
  const ox: any = {
    session: { mcData },
    ctl: { aborted: false, onAbort: [] },
    p: {},
    bot,
    t0: Date.now(),
    deadline: Date.now() + 60000,
    report: { trace: [], dug: 0, placed: 0, refills: 0, cast: [] },
    g,
    g0: g.G(0, 0),
    own: new Set(),
    h: 0,
    col: 0,
    pc: g.G(0, 0),
    used: new Set(),
    digKeys: new Set(),
    shifted: new Set(['0:0'])
  }
  const cell0 = t.cells(g)[0]
  const res = await t.castCell(ox, cell0)
  assert.equal(clearedBlock, true, 'castCell at ox.h===0 must call clearLavaRay to dig overhanging deepslate')
  assert.ok(!/лавы в досягаемости нет/.test(res.why || ''), `should have found lava after clearing overhang, got: ${res.why}`)
})

// ============================================================================
// W14-3c: onePlan abandons dead castOneSourceFailure frame when >6 bl. away at a new lava lake
// ============================================================================

test('W14-3c: onePlan switches to a fresh lava lake when >6 blocks from a dead 9/10 frame (Slot 4 L330-390)', async () => {
  const t = loadCast1Vm()
  const deadOrigin = new Vec3(78, -54, 44)
  const deadG = t.geom1(deadOrigin, 'z', -1)
  const freshOrigin = new Vec3(60, -54, 44)
  const freshG = t.geom1(freshOrigin, 'z', -1)

  const blocks = new Map<string, string>()
  const k = (p: any) => `${p.x},${p.y},${p.z}`
  // Build dead 9/10 frame at (78,-54,44) with 0 lava left around it
  for (const c of t.cells(deadG).slice(0, 9)) blocks.set(k(c.c), 'obsidian')

  // Build a completely valid fresh lava pool + solid bank around (60,-54,44) (18 blocks away, < 24!)
  for (let i = -2; i <= 3; i++) {
    blocks.set(k(freshG.G(i, -1)), 'deepslate')
    blocks.set(k(freshG.G(i, -2)), 'deepslate')
    blocks.set(k(freshG.F(i, -2)), 'deepslate')
    blocks.set(k(freshG.at(i, -2)), 'deepslate')
  }
  for (const i of [-2, 3]) blocks.set(k(freshG.F(i, -1)), 'deepslate')
  for (const i of [0, 1]) blocks.set(k(freshG.B(i, -1)), 'deepslate')
  for (const i of [-1, 2]) blocks.set(k(freshG.at(i, -1)), 'deepslate')
  const freshLava: any[] = []
  for (let i = -2; i <= 3; i++) {
    for (const row of ['H', 'I', 'J']) {
      const lp = freshG[row](i, -1)
      blocks.set(k(lp), 'lava')
      freshLava.push(lp)
    }
  }

  t.setC(() => ({
    eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
    levelOf: (b: any) => b.getProperties().level,
    hasFluid: (b: any) => !!b && /^(water|lava)$/.test(b.name),
    isSolid: (b: any) => !!b && b.boundingBox === 'block',
    digRisk: () => null,
    countOf: () => 0,
    lavaSources: () => freshLava.map(position => ({ position }))
  }))

  const deadPlan = { origin: { x: 78, y: -54, z: 44 }, axis: 'z', side: -1, dig: [], place: [] }
  const bot: any = {
    entity: { position: freshG.G(0, 0).offset(0.5, 0, 0.5) },
    game: { dimension: 'overworld' },
    blockAt: (p: any) => makeBlock(p, blocks.get(k(p)) || 'air'),
    inventory: { items: () => [{ name: 'water_bucket', count: 1 }] }
  }
  const deadState = t.sourceState1(bot, deadPlan)
  assert.equal(deadState.short, true)
  const session: any = {
    bot,
    castPlan1: deadPlan,
    castOneSourceFailure: { plan: deadPlan, key: deadState.key, report: { built: false, frame: '9/10 обсидиан', stopped: 'лавы со столба не достать' } },
    journal: { state: { places: {} }, patch (fn: any) { fn(this.state) } }
  }

  // Case 1: Standing right next to the dead frame (dist = 0 <= 6) MUST keep deadPlan (preserves ow6-frame-sources contract).
  bot.entity.position = deadG.G(0, 0).offset(0.5, 0, 0.5)
  const stayRes = await t.onePlan({ session, p: {}, bot, report: {} })
  assert.equal(stayRes.plan, deadPlan, 'at dist<=6 from dead frame, onePlan must preserve deadPlan for retryBlocked')

  // Case 2: Moved 18 blocks away (> 6, <= 24) to fresh lake (60,-54,44): onePlan MUST switch to a fresh frame!
  bot.entity.position = freshG.G(0, 0).offset(0.5, 0, 0.5)
  const freshRes = await t.onePlan({ session, p: { maxDig: 80 }, bot, report: {} })
  assert.ok(freshRes.plan, 'onePlan must find a fresh frame at the new lake')
  assert.notDeepEqual(freshRes.plan.origin, deadPlan.origin, 'new frame must NOT reuse the dead 9/10 origin')
  assert.equal(session.castOneSourceFailure, null, 'castOneSourceFailure must clear after switching to fresh frame')
})

// ============================================================================
// W14-3d: oneCells re-centers back onto G(ox.col, 0) when slipped into trough (Slot 4 L593)
// ============================================================================

test('W14-3d: oneCells steps back onto G(ox.col,0) when slipped to y=-55 trough on non-fatal ray failure', async () => {
  const t = loadCast1Vm()
  const origin = new Vec3(145, -54, -259)
  const g = t.geom1(origin, 'z', -1)
  const blocks = new Map<string, string>()
  const k = (p: any) => `${p.x},${p.y},${p.z}`
  // Mark 9/10 already obsidian except cell 4 (145,-53,-260, h=0)
  const allCells = t.cells(g)
  for (let i = 0; i < allCells.length; i++) if (i !== 4) blocks.set(k(allCells[i].c), 'obsidian')
  blocks.set(k(g.G(0, -1)), 'deepslate')
  blocks.set(k(g.F(-2, 1)), 'deepslate')
  blocks.set(k(g.at(-1, 0)), 'obsidian')
  blocks.set(k(g.H(0, -1)), 'lava')

  let returnedToShore = false
  let bucketState: 'water' | 'empty' | 'lava' = 'water'
  t.setC(() => ({
    eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
    levelOf: (b: any) => b.getProperties().level,
    hasFluid: (b: any) => !!b && /^(water|lava)$/.test(b.name),
    isSolid: (b: any) => !!b && b.boundingBox === 'block',
    aimFor: (b: any, ref: any) => {
      // Fail when slipped to y=-55 (trough), succeed once back at G(0,0) y=-54!
      if (Math.floor(b.entity.position.y) < -54) return null
      return ref.offset(0.5, 1, 0.5)
    },
    landing: (_b: any, c: any) => ({ hit: c.floored(), cell: bucketState === 'water' ? allCells[4].w : allCells[4].c }),
    scoopAim: (_b: any, p: any) => p.offset(0.5, 0.8, 0.5),
    walk: async (b: any, _ctl: any, goal: any) => {
      b.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
      returnedToShore = true
      return true
    },
    centreOn: async () => {},
    countOf: (_b: any, name: string) =>
      (name === 'water_bucket' && bucketState === 'water') ||
      (name === 'bucket' && bucketState === 'empty') ||
      (name === 'lava_bucket' && bucketState === 'lava') ? 1 : 0,
    hold: async () => true
  }))

  // Bot starts slipped 1 block down into the trough at (144,-55,-259)!
  const bot: any = {
    entity: { position: new Vec3(144.5, -55, -258.5), yaw: 0, pitch: 0 },
    entities: {},
    blockAt: (p: any) => makeBlock(p, blocks.get(k(p)) || 'air'),
    inventory: { items: () => [{ name: 'water_bucket', count: 1 }] },
    lookAt: async () => {},
    activateItem: () => {
      if (bucketState === 'water') {
        blocks.set(k(allCells[4].w), 'water')
        bucketState = 'empty'
      } else if (bucketState === 'empty') {
        if (blocks.get(k(allCells[4].c)) === 'obsidian') {
          blocks.delete(k(allCells[4].w))
          bucketState = 'water'
        } else bucketState = 'lava'
      } else {
        bucketState = 'empty'
        blocks.set(k(allCells[4].c), 'obsidian')
      }
    },
    pathfinder: { setGoal () {} }
  }
  const ox: any = {
    session: { mcData },
    ctl: { aborted: false, onAbort: [] },
    p: {},
    bot,
    t0: Date.now(),
    deadline: Date.now() + 60000,
    report: { trace: [], dug: 0, placed: 0, refills: 0, cast: [] },
    g,
    g0: g.G(0, 0),
    highDigs: [],
    own: new Set(),
    h: 0,
    col: 0,
    pc: g.G(0, 0),
    used: new Set(),
    digKeys: new Set(),
    shifted: new Set(['0:0'])
  }
  // Stub hazard off for this pure geometry unit test
  const prevSafe = process.env.ND_CAST1_SAFE
  process.env.ND_CAST1_SAFE = '0'
  try {
    assert.equal(await t.oneCells(ox), null, 'the recovered position must allow completion of the last cell')
  } finally {
    if (prevSafe === undefined) delete process.env.ND_CAST1_SAFE
    else process.env.ND_CAST1_SAFE = prevSafe
  }
  assert.equal(returnedToShore, true, 'oneCells retry must step back onto G(ox.col,0) after trough slip')
  assert.equal(Math.floor(bot.entity.position.y), -54, 'bot must be back on shore y=-54')
})

// ============================================================================
// W14-3e: runDeepLava steps back up from Y=-55 (lava surface) to Y=-54 shore (Slot 4 L447-476)
// ============================================================================

test('W14-3e: runDeepLava steps up from y=-55 back to Y=-54 shore level and bounds blocked step-ups', async () => {
  let time = 0
  let at = { x: 75, y: -55, z: -78 }
  const calls: Array<{ method: string; params: any }> = []
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => false,
    water: () => true,
    prepare: async () => {},
    hear: false,
    act: async (method: string, params: any) => {
      calls.push({ method, params })
      time += 5000
      if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
      if (method === 'tunnel' && params.direction === 'up') {
        at = { ...at, y: at.y + params.length }
        return { status: 'done', detail: { dug: 2, walked: 1 } }
      }
      if (method === 'tunnel') {
        at = { ...at, z: at.z - params.length }
        return { status: 'done', detail: { dug: 16, walked: 8 } }
      }
      return { status: 'done' }
    },
    cast: async () => ({ status: 'done' })
  }
  await runDeepLava(port, 20)
  const firstTunnel = calls.find(c => c.method === 'tunnel')
  assert.ok(firstTunnel, 'expected a tunnel call')
  assert.equal(firstTunnel!.params.direction, 'up', 'must step up from y=-55 back to Y=-54 before horizontal drifting')
  assert.equal(firstTunnel!.params.length, 1)
  assert.equal(at.y, -54, 'position must stay on Y=-54 shore level')

  // Blocked ceiling above y=-55 must not infinite-loop tunnel up (capped at 2 attempts, then tunnels horizontally).
  let time2 = 0
  const calls2: Array<{ method: string; params: any }> = []
  const at2 = { x: 75, y: -55, z: -78 }
  await runDeepLava({
    now: () => time2,
    stopped: () => false,
    position: () => ({ ...at2 }),
    portal: () => false,
    water: () => true,
    prepare: async () => {},
    hear: false,
    act: async (method: string, params: any) => {
      calls2.push({ method, params })
      time2 += 5000
      if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
      if (method === 'tunnel' && params.direction === 'up') return { status: 'done', detail: { stopped: 'над головой лава' } }
      if (method === 'tunnel') { at2.z -= 8; return { status: 'done', detail: { dug: 16, walked: 8 } } }
      return { status: 'done' }
    },
    cast: async () => ({ status: 'done' })
  }, 40)
  const upCalls = calls2.filter(c => c.method === 'tunnel' && c.params.direction === 'up')
  const horizCalls = calls2.filter(c => c.method === 'tunnel' && c.params.direction !== 'up')
  assert.equal(upCalls.length, 2, 'blocked step-up must be bounded to 2 attempts')
  assert.ok(horizCalls.length >= 1, 'after bounded blocked step-ups, must fall back to horizontal tunneling')
})

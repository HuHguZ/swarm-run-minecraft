'use strict'
// Wave 140 (impl-fortress-nav): fortress/bastion search over real walking — fortress skips portal-centred
// rings/axes (distant fortress 202–226 blk is not chunk-loaded at view-distance=8) and walks region stripes;
// passed points are recorded in the sweep plan and written to skipSites/reset (not the failure position);
// reset is anchored to the Nether portal with the stripe cursor restarted at 0; the search budget covers
// 1–2 regions of real walking; the tower (вышка) is allowed without gold when open overhead and quiet; a
// tactical abort retries the same point instead of drifting. Verified against 1.21.11 nether_complexes.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

// Minimal Vec3 stand-in for the fortress mocks (vec3 exports the class as module.exports; look.ts does
// `const Vec3 = require('vec3'); new Vec3(...)`). Explicit x/y/z fields so the typecheck sees them.
class MockVec3 {
  x: number; y: number; z: number
  constructor (x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z }
  floored () { return new MockVec3(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z)) }
  offset (a: number, b: number, c: number) { return new MockVec3(this.x + a, this.y + b, this.z + c) }
  minus (v: any) { return new MockVec3(this.x - v.x, this.y - v.y, this.z - v.z) }
  dot (v: any) { return this.x * v.x + this.y * v.y + this.z * v.z }
  distanceTo (o: any) { return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z) }
  clone () { return new MockVec3(this.x, this.y, this.z) }
}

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
// W140/1: stripesOf enumerates the 6 stripe points of a nether_complex region (snake, nearest stripe first).
// ---------------------------------------------------------------------------
test('W140/1: stripesOf enumerates 6 region-stripe points in snake order, nearest stripe and edge first', () => {
  const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
    '../game-clock': { now: () => 0 },
    '../movement': { xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }), sleep: async () => {} },
    '../worlds': { worldOf: () => '', worldOfRecord: () => '', portalKey: (d: string) => d },
    './look': { PLACE: '', DIRS: {}, WORDS: {}, log: () => {}, BASTION_KEYS_ALL: [], bastionSpentNear: () => false, highLook: async () => ({}), placeOf: () => null, openDirections: () => [], rayClear: () => 0 },
    './legs': { legTo: async () => null, keepBlocks: () => {}, goldOnTheWay: () => false, woodOnTheWay: () => false, stoneOnTheWay: () => false, climbWalk: async () => null },
  })
  const stripesOf = mod.stripesOf
  // region (0,0): x0=-16, x1=384; stripes z=48/176/304; me at origin → west first, south stripe first.
  const wps = stripesOf(0, 0, { x: 0, z: 0 })
  assert.equal(wps.length, 6, 'a region stripe walk has 6 points')
  assert.deepEqual(wps, [
    { x: -16, z: 48 }, { x: 384, z: 48 },
    { x: 384, z: 176 }, { x: -16, z: 176 },
    { x: -16, z: 304 }, { x: 384, z: 304 },
  ])
  // me near the north stripe (z=304) → that stripe walked first (snake reverses).
  const north = stripesOf(0, 0, { x: 0, z: 300 })
  assert.equal(north[0].z, 304, 'nearest stripe (304) is walked first when the body is near it')
  assert.equal(north.length, 6)
  // region (1,0): shifted bounds x0=416, x1=816.
  const shifted = stripesOf(1, 0, { x: 400, z: 0 })
  assert.equal(shifted.length, 6)
  assert.equal(shifted[0].x, 416, 'region (1,0) west edge is rx*432-16 = 416')
  assert.equal(shifted[1].x, 816, 'region (1,0) east edge is rx*432+384 = 816')
  // every point stays inside the region bounds (x0..x1, z rows inside rz*432..rz*432+432).
  for (const p of shifted) {
    assert.ok(p.x >= 416 && p.x <= 816, `stripe x ${p.x} inside region (1,0)`)
    assert.ok(p.z >= 48 && p.z <= 304, `stripe z ${p.z} inside region rows`)
  }
})

// ---------------------------------------------------------------------------
// W140/2: sweep records passed points (dedupe <8 blk, cap 96) and exposes them in the returned plan;
// fortress fresh search builds stripes only (rings/axes gated on forBastion).
// ---------------------------------------------------------------------------
test('W140/2: sweep gates portal rings/axes on forBastion and records passed points in the plan', () => {
  const sweepSrc = read('daemon/src/fortress/sweep.ts')
  // Fortress no longer builds portal-centred rings (distant fortress not chunk-loaded); rings are bastion-only.
  assert.match(sweepSrc, /if \(forBastion && high && !plan\.rings\)/, 'portal observation rings are gated on forBastion (bastion-only)')
  assert.match(sweepSrc, /if \(axes && !plan\.rings\)/, 'axis views run when axes enabled (fixed W158 dead !forBastion && forBastion branch)')
  // Passed points are noted (dedupe + cap) at the timeout-skip and walked-complete paths.
  assert.match(sweepSrc, /function notePassed \(plan, p\)/, 'notePassed records passed points')
  assert.match(sweepSrc, /Math\.hypot\(q\.x - p\.x, q\.z - p\.z\) < 8/, 'passed points dedupe within 8 blocks')
  assert.match(sweepSrc, /plan\.passed\.length > 96/, 'passed points capped at 96')
  assert.match(sweepSrc, /notePassed\(plan, to\)/, 'notePassed is called on the stripe loop')
  // The returned plan exposes passed points so scout/nether can write them to skipSites.
  assert.match(sweepSrc, /passed: plan\.passed/, 'returned plan carries passed points')
  // stripesOf is exported (scout reset rebuilds the stripe cursor from it).
  assert.match(sweepSrc, /export \{[^}]*\bstripesOf\b[^}]*\}/, 'stripesOf is exported for the scout reset')
})

// ---------------------------------------------------------------------------
// W140/3: nether fortress search budget covers real walking (1–2 regions), reset writes passed points
// (not the failure position), and a supply dead-end crafts a pick locally before falling back.
// ---------------------------------------------------------------------------
test('W140/3: nether fortress search budget, passed-point skipSites, and local pick craft on supply fail', () => {
  const src = read('daemon/campaign/stages/nether.ts')
  // Budget: a fortress search pass gets enough time to actually walk 1–2 region stripes (~24 min/region).
  assert.match(src, /timeoutSeconds: 480/, 'fortress search timeout raised to 480 s (real walking budget, 6 calls ≈ 48 min ≈ 2 regions)')
  // Reset writes the points the sweep actually passed (search.passed), not the bot's failure position.
  assert.match(src, /f\.detail\.search\.passed/, 'reset reads the sweep passed points from search.passed')
  assert.match(src, /for \(const q of passed\) fortressEmptySites\.push/, 'passed points are written to fortressEmptySites (skipSites)')
  assert.doesNotMatch(src, /fortressEmptySites\.push\(\{ x: state\.pos\.x, z: state\.pos\.z \}\)/, 'no longer records the failure position as an empty site')
  // Supply dead-end: craft a stone pick locally first (material may exist), then replenishNetherSupply.
  assert.match(src, /const supply = await replenishNetherSupply\(\)/, 'replenishNetherSupply still called (wave19 contract)')
  assert.match(src, /await craftNetherStonePick\(\)\.catch\(\(\) => null\)/, 'local craftNetherStonePick on the supply dead-end before replenish')
  assert.match(src, /await tryNetherPickRecovery\(\)\.catch\(\(\) => null\)/, 'local tryNetherPickRecovery on the supply dead-end')
  // Plan B hand-off preserved.
  assert.match(src, /крепость известна и fightReady: иду за стержнями \(план B\)/, 'plan B (rods) hand-off preserved')
})

// ---------------------------------------------------------------------------
// W140/4: scout reset is anchored to the Nether portal (not the drifted body) and restarts the stripe cursor at 0.
// ---------------------------------------------------------------------------
test('W140/4: scout reset anchors origin to the Nether portal and restarts the stripe cursor at 0', async () => {
  const PORTAL = { x: 100, y: 40, z: 200, world: 'the_nether' }
  const mod = loadModuleWithMocks('daemon/src/fortress/scout.ts', {
    '../game-clock': { now: () => 1000000 },
    'vec3': MockVec3,
    '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }), sleep: async () => {} },
    '../worlds': { worldOf: () => 'the_nether', portalKey: (d: string) => (d === 'the_nether' ? 'портал в Ад (ад)' : d), worldOfRecord: (r: any) => (r && r.world) || 'the_nether' },
    './look': { PLACE: 'крепость (ад)', SPAWNER_PLACE: 's', BASTION_PLACE: 'b', DIRS: {}, log: () => {}, clamp: (v: number, a: number, b: number) => v, look: () => ({ seen: 0 }), remember: () => {}, BASTION_KEYS_ALL: [], bastionSpentNear: () => false, rememberBastion: async () => {}, rememberSpawner: () => {}, highLook: async () => ({}), placeOf: (_s: any, key: string) => (key === 'портал в Ад (ад)' ? PORTAL : null) },
    './sweep': { regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)], stripesOf: (rx: number, rz: number) => [{ x: rx * 432, z: rz * 432 }], walkLine: async () => ({ v: { seen: 0 } }), sweep: async () => ({ plan: {}, stopped: null }) },
    './legs': { makeBastionSearchToolFilter: () => null, retraceHome: async () => null },
    './tour': { continueFortress: async () => null, tour: async () => null },
    './spawner': { toSpawner: async () => null },
  })
  // Body has drifted far from the portal (500,900) — reset must anchor to the portal, not here.
  const bot: any = {
    entity: { position: { x: 500, y: 60, z: 900, floored () { return this }, offset () { return this }, distanceTo () { return 0 } } },
    inventory: { slots: {}, items: () => [] },
    game: { dimension: 'the_nether' },
  }
  const jState: any = {
    fortressSearch: { world: 'the_nether', origin: { x: 500, z: 900 }, region: [1, 2], wps: [{ x: 1 }, { x: 2 }, { x: 3 }], i: 2, done: [[0, 0]] },
    places: {},
  }
  const session: any = { bot, mcData: {}, journal: { state: jState, patch: (fn: any) => fn(jState), append: () => {} } }
  const ctl = { aborted: false }
  const res = await mod.scout(session, ctl, { mode: 'reset', timeoutSeconds: 300 })
  assert.equal(res.mode, 'reset')
  assert.equal(jState.fortressSearch.origin.x, 100, 'reset origin anchored to the portal x, not the drifted body')
  assert.equal(jState.fortressSearch.origin.z, 200, 'reset origin anchored to the portal z, not the drifted body')
  assert.equal(jState.fortressSearch.i, 0, 'stripe cursor restarts at 0 (not past the end)')
  assert.equal(jState.fortressSearch.region.join(','), '0,0', 'region recomputed from the portal anchor')
  assert.equal(jState.fortressSearch.resets, 1, 'reset counter increments')
  assert.equal(jState.fortressSearch.exhausted, false, 'reset clears exhausted')
  assert.ok(!('rings' in jState.fortressSearch), 'reset drops stale rings')
})

// ---------------------------------------------------------------------------
// W140/5: highLook tower gate — without gold, builds when open overhead (>=2 rays clear>=8) and quiet;
// skips when piglins are heard or when enclosed/noisy.
// ---------------------------------------------------------------------------
test('W140/5: highLook builds the tower without gold when open+quiet, skips when noisy or enclosed', async () => {
  let heardList: any[] = []
  let towerReqUp = 0
  const mod = loadModuleWithMocks('daemon/src/fortress/look.ts', {
    '../game-clock': { now: () => 1000000 },
    'vec3': MockVec3,
    '../movement': { xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }), sleep: async () => {} },
    '../perception': { canSeePoint: () => false },
    '../sight': { seesBlock: () => false },
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: (r: any) => (r && r.world) || '', portalKey: (d: string) => d },
    '../pick': { eyeOf: (b: any) => b.entity.position },
    'prismarine-world': { iterators: { RaycastIterator: class { constructor () {} intersect () { return null } next () { return null } } } },
    '../perception/senses': { heard: (_b: any, o: any) => (o && o.match ? heardList.filter(h => o.match.test(h.who || '')) : heardList) },
    '../perception/eyes': { entities: () => [] },
    '../build': { towerUp: async (b: any, _c: any, n: number) => { towerReqUp = n; b.entity.position = b.entity.position.offset(0, n, 0); return { ok: true, placed: n } }, pickFiller: () => null },
  })
  const highLook = mod.highLook
  const mkBot = (open: boolean) => ({
    game: { dimension: 'the_nether' }, health: 20, food: 20, entities: {},
    entity: { position: new MockVec3(10.5, 47, 10.5), onGround: true },
    inventory: { slots: {}, items: () => [] },   // NO gold armor
    clearControlStates: () => {}, setControlState: () => {},
    blockAt: (p: any) => {
      const q = p.floored()
      if (!open) return null                       // enclosed / no loaded rays
      if (q.y <= 46) return { name: 'netherrack', position: q, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
      return { name: 'air', position: q, boundingBox: 'empty' }
    },
    dig: async () => {},
  })
  const session = (bot: any) => ({ bot, mcData: {}, journal: { state: { places: {} }, patch: (fn: any) => fn({}), append: () => {} } })
  const ctl = { aborted: false }
  const glance = async () => ({ seen: 0 })

  // Open overhead + quiet → tower built (no gold needed for the stripe search).
  heardList = []; towerReqUp = 0
  const open = await highLook(session(mkBot(true)), ctl, glance)
  assert.equal(towerReqUp, 14, 'open+quiet builds the tower without gold (towerUp asked for 14)')
  assert.equal(open.skipped, undefined, 'open+quiet does not skip')
  assert.equal(open.up, 14)

  // Piglin heard → skip (hostile crossbowmen without gold).
  heardList = [{ who: 'piglin', band: 'близко' }]; towerReqUp = 0
  const noisy = await highLook(session(mkBot(true)), ctl, glance)
  assert.equal(towerReqUp, 0, 'heard piglin → no tower')
  assert.match(String(noisy.skipped), /пиглины слышны/, 'heard piglin skips the tower')

  // Enclosed (no open rays) + quiet → skip (нет открытости/тишины).
  heardList = []; towerReqUp = 0
  const enclosed = await highLook(session(mkBot(false)), ctl, glance)
  assert.equal(towerReqUp, 0, 'enclosed → no tower')
  assert.match(String(enclosed.skipped), /нет открытости\/тишины/, 'enclosed/quiet gate skips without gold')
})

// ---------------------------------------------------------------------------
// W140/6: tactical abort retries the same point — legs resets the bore-stall counter and flags tactical;
// sweep stripe loop does not accumulate spentMs on abort and retries the point.
// ---------------------------------------------------------------------------
test('W140/6: tactical abort retries the same point (legs stall reset, sweep no spentMs on abort)', () => {
  const legsSrc = read('daemon/src/fortress/legs.ts')
  assert.match(legsSrc, /bot\._ndCoverStall = null/, 'tactical abort resets the bore-stall counter (closedBore can retry the cell)')
  assert.match(legsSrc, /tactical: true/, 'tactical abort is flagged tactical in the result')
  const sweepSrc = read('daemon/src/fortress/sweep.ts')
  assert.match(sweepSrc, /тактический срыв — повторяю ту же точку/, 'stripe loop logs retrying the same point on tactical abort')
  // The tactical-abort break precedes the spentMs accumulation (fight time is not search progress): the abort
  // block returns before `to.spentMs = (to.spentMs || 0) + elapsed` runs.
  const abortLogIdx = sweepSrc.indexOf('тактический срыв — повторяю ту же точку')
  const spentIdx = sweepSrc.indexOf('to.spentMs = (to.spentMs || 0) + elapsed', abortLogIdx)
  assert.ok(abortLogIdx >= 0 && spentIdx > abortLogIdx, 'the stripe loop accumulates spentMs only after the tactical-abort break')
})
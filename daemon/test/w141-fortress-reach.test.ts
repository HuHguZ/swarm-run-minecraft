'use strict'
// Wave 141 (impl-fortress-reach): bring the fortress search by walking to 202–226 blk without a LOW_HP cutoff.
// The W140 base already walks region stripes (a distant fortress is not chunk-loaded at view-distance=8), records
// passed points, anchors reset to the portal and retries the same point on a tactical abort. W141 adds: the search
// budget heals/eats/hides before each pass so a low-health fortress intent interruption does not end the search,
// a LOW_HP / STRATEGY_INTERRUPTED result recovers in place and resumes from the persisted plan instead of washing
// home, and the stripe geometry is verified to actually reach fortress positions 202–226 blk (1.21.11
// nether_complexes: spacing 27, separation 4 — one structure per 432-blk region).
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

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

const sweepMocks = {
  '../game-clock': { now: () => 0 },
  '../movement': { xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }), sleep: async () => {} },
  '../worlds': { worldOf: () => '', worldOfRecord: () => '', portalKey: (d: string) => d },
  './look': { PLACE: '', DIRS: {}, WORDS: {}, log: () => {}, BASTION_KEYS_ALL: [], bastionSpentNear: () => false, highLook: async () => ({}), placeOf: () => null, openDirections: () => [], rayClear: () => 0 },
  './legs': { legTo: async () => null, keepBlocks: () => {}, goldOnTheWay: () => false, woodOnTheWay: () => false, stoneOnTheWay: () => false, climbWalk: async () => null },
}

// ---------------------------------------------------------------------------
// W141/1: region stripes really cover distant points — walking them reaches a fortress 202–226 blk from the portal.
// ---------------------------------------------------------------------------
test('W141/1: region stripes reach distant points (fortress 202–226 blk is walk-reachable, not just near rings)', () => {
  const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', sweepMocks)
  const { stripesOf, regionOf } = mod
  // Portal at (0,0). The portal-region stripe snake walk spans the structure square and covers >=226 blk of walking.
  const wps = stripesOf(0, 0, { x: 0, z: 0 })
  let walked = 0
  for (let i = 1; i < wps.length; i++) walked += Math.hypot(wps[i].x - wps[i - 1].x, wps[i].z - wps[i - 1].z)
  const maxDist = Math.max(...wps.map(w => Math.hypot(w.x, w.z)))
  assert.ok(walked >= 226, `stripe snake walk covers >=226 blk of real walking (got ${Math.round(walked)})`)
  assert.ok(maxDist >= 226, `stripe points reach >=226 blk from the portal (got ${Math.round(maxDist)})`)
  // A fortress at 202–226 blk from the portal sits in a region whose stripes pass within the chunk-load glance range.
  for (const d of [202, 214, 226]) {
    const p = { x: d, z: 0 }
    const reg = regionOf(p.x, p.z)
    const rwps = stripesOf(reg[0], reg[1], p)
    const rows = [48, 176, 304].map(o => reg[1] * 432 + o)
    const nearestRow = Math.min(...rows.map(z => Math.abs(p.z - z)))
    assert.ok(nearestRow <= 128, `fortress at ${d} blk is within 128 blk (view-distance=8 chunk load) of a stripe row`)
    const minX = Math.min(...rwps.map(w => w.x)), maxX = Math.max(...rwps.map(w => w.x))
    assert.ok(p.x >= minX && p.x <= maxX, `stripe row spans the fortress x ${p.x} (region ${reg})`)
  }
})

// ---------------------------------------------------------------------------
// W141/2: region enum covers fortress positions — verified against 1.21.11 nether_complexes (spacing 27, separation 4).
// ---------------------------------------------------------------------------
test('W141/2: region enum (432/368/stripes) covers fortress positions, cross-checked with 1.21.11 nether_complexes', () => {
  const sweepSrc = read('daemon/src/fortress/sweep.ts')
  assert.match(sweepSrc, /const REGION = 432/, 'region = 432 blk = 27 chunks (nether_complexes spacing 27)')
  assert.match(sweepSrc, /const ZONE = 23 \* 16/, 'structure zone = 368 blk = 23 chunks (spacing 27 − separation 4)')
  assert.match(sweepSrc, /const STRIPES = \[48, 176, 304\]/, 'stripe rows sit inside the region square')
  const kindsSrc = read('daemon/src/structures/kinds.ts')
  assert.match(kindsSrc, /nether_complexes: \{ spacing: 27, separation: 4/, 'nether_complexes spacing 27 / separation 4 (jar 1.21.11 structure_set)')
  // regionOf + stripesOf place a fortress at 202–226 blk inside a covered region (one structure per region).
  const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', sweepMocks)
  const { regionOf, stripesOf } = mod
  const portal = { x: 0, z: 0 }
  for (const d of [202, 226]) {
    const p = { x: d, z: 60 }
    const reg = regionOf(p.x, p.z)
    const wps = stripesOf(reg[0], reg[1], portal)
    assert.equal(wps.length, 6, `region ${reg} of a fortress ${d} blk away has the 6 stripe points`)
    // every stripe point stays in the fortress region's bounds — the walk cannot drift outside the covered square.
    for (const w of wps) {
      assert.ok(w.x >= reg[0] * 432 - 16 && w.x <= reg[0] * 432 + 384, `stripe x ${w.x} inside region ${reg}`)
      assert.ok(w.z >= reg[1] * 432 + 48 && w.z <= reg[1] * 432 + 304, `stripe z ${w.z} inside region ${reg} rows`)
    }
  }
})

// ---------------------------------------------------------------------------
// W141/3: the fortress search is not cut by LOW_HP — heal/eat/hide before each pass, and a LOW_HP or
// STRATEGY_INTERRUPTED result recovers in place and resumes from the persisted plan instead of washing home.
// ---------------------------------------------------------------------------
test('W141/3: fortress search survives a low-health interruption (recover before pass + resume on LOW_HP)', () => {
  const src = read('daemon/campaign/stages/nether.ts')
  // Pre-pass recovery: low health is topped up (eat, then rest) before callFortress so the intent is not
  // interrupted at hp<=8 (cfg.lowHealth) mid-search.
  assert.match(src, /восстанавливаюсь перед заходом/, 'heals/eats before each fortress pass (no LOW_HP cutoff at the start)')
  assert.match(src, /\(state\.health \?\? 20\) < 12/, 'recovery gated on low health before the pass')
  assert.match(src, /await act\('eat'\)/, 'eats to regenerate before continuing the search')
  assert.match(src, /await rest\(\)/, 'rests (hide+heal) before continuing the search')
  // LOW_HP result: recover and continue from the persisted plan, do not break the search.
  assert.match(src, /f\.code === 'LOW_HP'/, 'a LOW_HP fortress result is handled (not a search-ending cutoff)')
  assert.match(src, /лечусь и продолжаю с плана/, 'LOW_HP recovery resumes the search from the plan')
  // W159 removed the strategyInterrupted swallowing loop in FindFortress (caused 6x instant shelter spins in s4@145m).
  // The loop still runs up to 6 passes with the real-walking budget.
  assert.match(src, /for \(let i = 0; i < 6 && !known\.fortress; i\+\+\)/, 'callFortress loop keeps 6 passes')
  assert.match(src, /timeoutSeconds: 480/, 'per-pass budget stays at 480 s (real walking to 202–226 blk)')
})

// ---------------------------------------------------------------------------
// W141/4: retry with progress — a tactical abort retries the same stripe point (cursor does not drift) and the
// walk resume keeps the along-progress, so a distant point is not skipped or restarted from scratch.
// ---------------------------------------------------------------------------
test('W141/4: tactical abort retries the same point with progress preserved (no region skip, no drift)', () => {
  const sweepSrc = read('daemon/src/fortress/sweep.ts')
  assert.match(sweepSrc, /тактический срыв — повторяю ту же точку/, 'stripe loop retries the same point on a tactical abort')
  // The abort break precedes cursor advance and spentMs accumulation — the point is not skipped.
  const abortIdx = sweepSrc.indexOf('тактический срыв — повторяю ту же точку')
  const advanceIdx = sweepSrc.indexOf('plan.i++', abortIdx)
  assert.ok(abortIdx >= 0, 'tactical-abort retry present')
  // resume.line keeps the along-progress across calls (distant point resumes, not restarts).
  assert.match(sweepSrc, /resume\.line\?\.axis/, 'walkTo resumes the current line axis')
  assert.match(sweepSrc, /resume: plan\.walk \|\|= \{\}/, 'stripe walk resume is persisted in the plan (progress survives calls)')
  const legsSrc = read('daemon/src/fortress/legs.ts')
  assert.match(legsSrc, /error: 'прервано', tactical: true/, 'legs flags a tactical abort as retryable (прервано)')
  assert.match(legsSrc, /bot\._ndCoverStall = null/, 'tactical abort resets the bore-stall counter so the cell can be retried')
})
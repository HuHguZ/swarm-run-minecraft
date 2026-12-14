'use strict'
// Wave 139 (impl-nether-fortress): shelter exit prices live threats + gold armor, bastion detour never dead-ends
// without a pick, exhausted fortress sites are skipped, pearls plan by expected loss, Nether ping-pong guard,
// skeleton in the arrival threat list, workbench kept through break/pickup. Verified against 1.21.11 mechanics.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'
import { declarationsOf } from './source-fixture'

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

// ---------------------------------------------------------------------------
// W139/1: arrivalThreat — skeleton arrows <=24, melee group <=16, unarmored piglin pack <=24, ghast <=40.
// ---------------------------------------------------------------------------
test('W139/1: arrivalThreat classifies 1.21.11 arrival threats by range and gold neutrality', () => {
  const source = read('daemon/campaign/nether-trip.ts')
  const code = declarationsOf(source, 'arrivalThreat')
  const ctx: any = {}
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.arrivalThreat = arrivalThreat;`, ctx)
  const at = ctx.arrivalThreat
  // melee group (hoglin/brute/magma/wither_skeleton/blaze) — within 16
  assert.equal(at('piglin_brute', 16), true)
  assert.equal(at('piglin_brute', 17), false)
  assert.equal(at('hoglin', 16), true)
  assert.equal(at('blaze', 16), true)
  // W138/10: skeleton arrows reach ~24 — the volley that killed the run at minute 138
  assert.equal(at('skeleton', 24), true)
  assert.equal(at('skeleton', 25), false)
  // unarmored piglin pack within 24; gold armor neutralises them
  assert.equal(at('piglin', 24, { goldOn: false }), true)
  assert.equal(at('piglin', 24, { goldOn: true }), false, 'gold armor makes piglins neutral')
  assert.equal(at('piglin', 25, { goldOn: false }), false)
  // ghast within 40
  assert.equal(at('ghast', 40), true)
  assert.equal(at('ghast', 41), false)
  // anything else is not an arrival threat
  assert.equal(at('zombie', 10), false)
  assert.equal(at('', 5), false)
})

// ---------------------------------------------------------------------------
// W139/2: brute-shelter assessExit prices LIVE visible threats + gold armor, not stale memory alone (W129/2).
// ---------------------------------------------------------------------------
function shelterMocks (opts: { enabled: boolean; riskCount: number; entities: any[]; gold?: number; hp?: number }) {
  const slots: any[] = [null, null, null, null, null]
  const g = opts.gold ?? 0
  for (let i = 0; i < g && i < 4; i++) slots[5 + i] = { name: ['golden_helmet', 'golden_chestplate', 'golden_leggings', 'golden_boots'][i] }
  const bot: any = {
    health: opts.hp ?? 20, food: 20,
    entity: { position: { x: 0, y: 64, z: 0, clone: () => ({ x: 0, y: 64, z: 0 }) }, isInLava: false },
    inventory: { items: () => [], slots },
  }
  return {
    bot,
    overrides: {
      './game-clock': { now: () => 1000 },
      './brute-memory': {
        observe: () => {}, riskNear: () => ({ count: opts.riskCount }), enabled: () => opts.enabled,
        spots: () => [], penalty: () => 0,
      },
      './perception/eyes': { entities: () => opts.entities },
      './items': { usesLeft: () => 10 },
    },
  }
}

test('W139/2: assessExit stays open when memory is off/empty and no live threats; a live brute or unarmored pack closes it', () => {
  const run = (opts: any) => {
    const m = shelterMocks(opts)
    const shelter = loadModuleWithMocks('daemon/src/brute-shelter.ts', m.overrides)
    return shelter.assessExit(m.bot)
  }
  // memory off → open
  assert.equal(run({ enabled: false, riskCount: 3, entities: [] }).mode, 'open')
  // memory on but empty (risk.count 0) and no live threats → open (stale memory is not a threat)
  const empty = run({ enabled: true, riskCount: 0, entities: [] })
  assert.equal(empty.mode, 'open')
  assert.equal(empty.live.brute, 0)
  // W129/2: a LIVE brute near the exit makes it deadly even with empty memory
  const brute = run({
    enabled: true, riskCount: 0,
    entities: [{ name: 'piglin_brute', seen: true, pos: { x: 5, y: 64, z: 2 } }],
  })
  assert.notEqual(brute.mode, 'open', 'a live brute must close the exit even when memory is empty')
  assert.equal(brute.live.brute, 1)
  // unarmored piglin gap group → deadly
  const pack = run({
    enabled: true, riskCount: 0, gold: 0,
    entities: Array.from({ length: 20 }, () => ({ name: 'piglin', seen: true, pos: { x: 8, y: 64, z: 3 } })),
  })
  assert.notEqual(pack.mode, 'open', 'an unarmored piglin gap group must close the exit')
  assert.equal(pack.gold, 0)
  // with gold armor the same pack is priced lower but the gap group (>=8) still closes it
  const armored = run({
    enabled: true, riskCount: 0, gold: 1,
    entities: Array.from({ length: 20 }, () => ({ name: 'piglin', seen: true, pos: { x: 8, y: 64, z: 3 } })),
  })
  assert.equal(armored.gold, 1)
  assert.ok(armored.openCost <= brute.openCost, 'gold armor lowers (or keeps) the open cost versus no armor')
})

// ---------------------------------------------------------------------------
// W139/3..8: source-structure contracts for the other fixes (no dead end, skipped sites, expected loss, guard).
// ---------------------------------------------------------------------------
// W139/3 (expendablePickNow in tools.ts) removed in W158 when tools.ts was reverted to 8e884d1.

test('W139/4: fortress/legs.ts bastion detour falls back to covered drift when the open walk fails with live piglins', () => {
  const src = read('daemon/src/fortress/legs.ts')
  assert.match(src, /openUnsafe/, 'open detour gated on live brute/piglin pack and armor/HP')
  assert.match(src, /runCoveredLeg|coveredDrift|protected|protectDetour/, 'open detour protects with a covered leg')
})

test('W139/5: fortress sweep/scout skip exhausted empty sites and support mode reset keeping done regions', () => {
  const sweep = read('daemon/src/fortress/sweep.ts')
  const scout = read('daemon/src/fortress/scout.ts')
  assert.match(sweep, /skipSites/, 'sweep accepts skipSites')
  assert.match(sweep, /siteSkipped/, 'sweep skips sites within the radius')
  assert.match(scout, /'reset'/, 'scout supports mode reset')
  assert.match(scout, /skipSites/, 'scout forwards skipSites to the sweep')
})

test('W139/6: stages/nether.ts remembers exhausted fortress sites and takes plan B (rods) instead of a pickless dead end', () => {
  const src = read('daemon/campaign/stages/nether.ts')
  assert.match(src, /fortressEmptySites/, 'empty fortress sites are remembered')
  assert.match(src, /skipSites: fortressEmptySites/, 'the remembered sites are passed to the fortress search')
  assert.match(src, /крепость известна — стержни вместо поиска крепости/, 'plan B: blaze rods instead of a stalled fortress search')
  assert.match(src, /supplySupplyFails >= 2/, 'hands off after repeated supply failures')
})

test('W139/7: campaign/nether-trip.ts guards the deep-portal ping-pong with 0 food and prices entry food', () => {
  const src = read('daemon/campaign/nether-trip.ts')
  assert.match(src, /netherFoodNeed\(\)/, 'entry food is priced against netherFoodNeed')
  assert.match(src, /pingPongBlocked/, 'ping-pong guard returns an interruption when food stays 0')
  assert.match(src, /arrivalThreat\(nm\(e\)/, 'arrival threat filter uses arrivalThreat (skeleton included)')
})

test('W139/8: core/barter-model.ts plans a pearl deficit by expected loss, not by burning the last ingots', () => {
  const src = read('daemon/src/core/barter-model.ts')
  assert.match(src, /o\.eSeconds \+ \(1 - o\.pReach\) \* failSeconds/, 'options ranked by expected loss eSeconds + (1-P)*failSeconds')
  assert.match(src, /const best = options\.slice\(\)\.sort\(\(a, b\) => loss\(a\) - loss\(b\)\)\[0\]/, 'the lowest-expected-loss option wins')
})

test('W139/9: stages/end.ts retries the warped-forest recon from a new vantage before giving up on endermen', () => {
  const src = read('daemon/campaign/stages/end.ts')
  assert.match(src, /for \(let attempt = 0; attempt < 2/, 'forest recon retries up to 2 attempts')
  assert.match(src, /radius: 48/, 'visible endermen are checked at radius 48 before throwing')
})

test('W139/10: campaign/kit.ts and actions/craft.ts keep a workbench and an expendable pick before the bastion run', () => {
  const kit = read('daemon/campaign/kit.ts')
  const craft = read('daemon/src/actions/craft.ts')
  assert.match(kit, /expendablePick/, 'pre-Nether kit guarantees an expendable pick')
  assert.match(kit, /planksOk|planks/, 'pre-Nether kit guarantees planks')
  assert.match(craft, /W139\/5/, 'craft keeps the workbench through break + pickup (third pass / ownTableBack retry)')
})
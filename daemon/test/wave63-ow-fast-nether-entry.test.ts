'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W63-1 (P0 — w62-l3-fullrun s1/s3/s4 50–80m deepCast black hole):
//       1a) deepCast crafts a 2nd bucket from carried iron when 1-bucket cast
//           fails on y=-54 shore geometry, then retries direct 2-bucket cast!
//       1b) deepCast stops tunneling after 6-min game-clock budget and surfaces
//           during daytime (>=5 min elapsed without portal) instead of digging
//           10x32 deepslate tunnels forever!
// ============================================================================

test('W63-1a: deepCast crafts 2nd bucket from carried iron on y=-54 shore fail and finishes with 2-bucket window cast', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let castForKitCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 500, y: -54, z: 44 }, armor: {}, tactics: { threatLevel: 0 },
      inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, iron_ingot: 3, cobblestone: 64 }
    };
    sit = { surface: false, night: false, foes: 0, pickLeft: 200, inLava: false, onFire: false, inWater: false };
    died = false;
    strategyInterrupted = false;
    known.portal = null; known.lava = null;
    deepLava = { x: 499, y: -55, z: 44 };
    log = () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    ensurePreNetherKit = async () => {};
    craft = async (item) => {
      testCalls.push({ m: 'craft', p: { item } });
      if (item === 'bucket') { state.inventory.iron_ingot -= 3; state.inventory.bucket = (state.inventory.bucket || 0) + 1; return true; }
      return false;
    };
    castForKit = async (params) => {
      testCastKit();
      testCalls.push({ m: 'castForKit', p: params });
      return { status: 'done', detail: { cast: [], stopped: 'места на берегу нет: берег не твёрдый (12)' } };
    };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'portal' && p?.mode === 'cast' && p?.windows && !p?.one) {
        known.portal = { x: 502, y: -54, z: 33 };
        return { status: 'done', detail: { built: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast, getPortal: () => known.portal };
  `, { globals: { testCalls: calls, testCastKit: () => { castForKitCalls++ } } })

  await ctx.module.exports.deepCast()
  assert.equal(castForKitCalls, 1, '1st try uses castForKit with 1 bucket')
  assert.ok(calls.some(c => c.m === 'craft' && c.p.item === 'bucket'), 'must craft 2nd bucket from carried iron')
  assert.ok(calls.some(c => c.m === 'portal' && c.p?.mode === 'cast' && c.p?.windows === true && !c.p?.one),
    'must immediately retry direct 2-bucket window cast')
  assert.ok(ctx.module.exports.getPortal(), 'portal must be completed at the same lava lake')
})

test('W63-1b: deepCast enforces 6-min tunnel budget and surfaces during daytime instead of burning 40m underground', async () => {
  let nowMs = 1_000_000
  let tunnels = 0
  let surfaced = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 200, y: -54, z: 100 }, armor: {}, tactics: { threatLevel: 0 },
      inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 2, cobblestone: 64 }
    };
    sit = { surface: false, night: false, foes: 0, pickLeft: 400, inLava: false, onFire: false, inWater: false };
    died = false;
    strategyInterrupted = false;
    known.portal = null; known.lava = null;
    deepLava = null;
    log = () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    refresh = async () => {};
    mobInTheWay = async () => false;
    toSurface = async () => { testSurf(); sit.surface = true; return true; };
    act = async (m, p) => {
      if (m === 'tunnel') { testTunnel(); testAdvance(180000); state.pos.z -= 24; return { status: 'done', detail: { walked: 24, dug: 48 } }; }
      return { status: 'done', detail: { blocks: [], heard: [] } };
    };
    module.exports = { deepCast };
  `, {
    globals: {
      testAdvance: (ms: number) => { nowMs += ms },
      testTunnel: () => { tunnels++ },
      testSurf: () => { surfaced++ }
    },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  await ctx.module.exports.deepCast()
  assert.equal(tunnels, 2, 'must stop tunneling after 6-min (360s) budget instead of running all 10 legs')
  assert.equal(surfaced, 1, 'must surface during daytime after >=5m underground without casting')
})

// ============================================================================
// W63-2 (P0 — w62-l3-fullrun s4@21m "всего 8", s4@37m "всего 9", s1@30m "всего 8"):
//       On a near-miss aquifer shore (5-9/10 sources reachable), deepCast
//       shifts once along the lava edge before abandoning the lake!
// ============================================================================

test('W63-2: deepCast shifts once along lava shore on near-miss (5-9/10 sources) and casts on wider angle', async () => {
  const calls: string[] = []
  let castAttempts = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 300, y: -54, z: -97 }, armor: {}, tactics: { threatLevel: 0 },
      inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, cobblestone: 64 }
    };
    sit = { surface: false, night: false, foes: 0, pickLeft: 200, inLava: false, onFire: false, inWater: false };
    died = false;
    strategyInterrupted = false;
    known.portal = null; known.lava = null;
    deepLava = { x: 301, y: -55, z: -97 };
    log = () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    ensurePreNetherKit = async () => {};
    castForKit = async () => {
      const n = testCastAttempt();
      testPush('cast:' + n);
      if (n === 1) return { status: 'done', detail: { cast: [], stopped: 'места на берегу нет: лавы в досягаемости: с земли 9, со столба 6, всего 9 (22)' } };
      known.portal = { x: 298, y: -54, z: -94 };
      return { status: 'done', detail: { built: true } };
    };
    act = async (m, p) => {
      testPush(m + ':' + (p?.block || p?.direction || ''));
      if (m === 'tunnel' && p?.length === 6) { state.pos.x -= 4; state.pos.z += 2; return { status: 'done', detail: { walked: 4 } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast, getPortal: () => known.portal };
  `, { globals: { testPush: (s: string) => calls.push(s), testCastAttempt: () => ++castAttempts } })

  await ctx.module.exports.deepCast()
  assert.equal(castAttempts, 2, 'must retry cast once after lateral shore shift')
  assert.ok(calls.some(c => c.startsWith('tunnel:')), 'must shift along lava shore via safe lateral tunnel before blacklisting')
  assert.ok(ctx.module.exports.getPortal(), 'portal must succeed from shifted shore angle')
})

// ============================================================================
// W63-3 (P0 — w62-l3-fullrun s3@39..41m, s4@7..19m):
//       3a) loopSelect caps daytime underground ScoutLava -> deepCast hijack
//           at 1 pass (preserving W21-1 on 1st pass, letting ScoutLava run on 2nd).
//       3b) On daytime surface (!OW_DEEP), loopSelect runs 1 quick surface lava
//           scan before diving into DeepLavaPortal, cancelling descent if found.
// ============================================================================

test('W63-3: loopSelect caps ScoutLava->deepCast hijack at 1 daytime pass and scouts surface lava before DeepLavaPortal', async () => {
  let deepCalls = 0
  const surfCalls: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 220, y: -1, z: 72 }, armor: {}, tactics: { threatLevel: 0 },
      inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1 }
    };
    sit = { surface: false, night: false, dusk: false, foes: 0, inLava: false, onFire: false, inWater: false };
    died = false;
    known.portal = null; known.lava = null;
    skyLavaSeen = null;
    log = () => {};
    deepCast = async () => { testDeep(); state.pos.x += 20; };
    let chosen = 'ScoutLava';
    intelligence.select = async () => ({ stage: { name: 'cast', pauseKey: chosen }, strategy: { id: chosen } });
    act = async (m, p) => {
      testSurf(m + ':' + (p?.block || ''));
      if (m === 'explore' && p?.block === 'lava' && p?.surface) {
        known.lava = { x: -73, y: 62, z: 23 };
        return { status: 'done', detail: { found: 'lava' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = {
      loopSelect,
      setSurfaceDeep: () => { sit.surface = true; state.pos = { x: 223, y: 63, z: 64 }; chosen = 'DeepLavaPortal'; }
    };
  `, {
    env: { ND_OW_DEEP_LAVA: '1' },
    globals: { testDeep: () => { deepCalls++ }, testSurf: (s: string) => surfCalls.push(s) }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false }

  // 1st underground ScoutLava -> redirects to deepCast (W21-1 preserved!)
  const r1 = await ctx.module.exports.loopSelect(loop)
  assert.equal(r1, 'continue')
  assert.equal(deepCalls, 1)

  // 2nd underground ScoutLava during daytime (even though moved >= 4 bl.) -> stops hijacking, lets ScoutLava run!
  const r2 = await ctx.module.exports.loopSelect(loop)
  assert.equal(deepCalls, 1, 'must NOT hijack ScoutLava into deepCast a 2nd time in daytime')
  assert.equal(r2.s?.pauseKey, 'ScoutLava')

  // Daytime surface DeepLavaPortal -> tries 1 quick surface lava scan; when lava is found, cancels descent!
  ctx.module.exports.setSurfaceDeep()
  const r3 = await ctx.module.exports.loopSelect(loop)
  assert.equal(r3, 'continue', 'must cancel DeepLavaPortal descent when surface lava scan finds a surface lake')
  assert.ok(surfCalls.includes('explore:lava'), 'must run daytime surface lava explore before diving to -54')
})

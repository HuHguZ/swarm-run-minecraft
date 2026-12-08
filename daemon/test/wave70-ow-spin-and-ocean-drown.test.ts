'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W70-1 (P0 #1 — w69-l3-fullrun slot-3, 4 947 lines):
//       loopNight throttles and stops spinning shelter(box) + shelter(enter)
//       when both fail to seal with 0 foes (e.g. lava in wall at y=-54),
//       falling through to nightWorkStep after 3 failed attempts!
// ============================================================================

test('W70-1: loopNight throttles failed unsealed shelter box/enter spin at 0 foes and yields to nightWorkStep', async () => {
  const calls: string[] = []
  let nwCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 9, food: 8, armor: {},
      pos: { x: 448, y: -54, z: -46 }, inventory: { stone_pickaxe: 2, cobblestone: 32 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false, work: { sealed: false, walls: 2 } };
    died = false;
    known.portal = null; known.lava = null;
    log = () => {};
    sense = async () => {};
    nightWorkStep = async () => { testNw(); return { progress: true }; };
    act = async (m, p) => {
      testCall(m + ':' + (p?.mode || p?.seconds || ''));
      if (m === 'shelter' && p?.mode === 'enter') return { status: 'done', detail: { stopped: 'лава в стенке ямы — тут не копаю' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { testCall: (s: string) => calls.push(s), testNw: () => { nwCalls++ } }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, lastProgressAt: 0 }

  await ctx.module.exports.loopNight(loop) // streak 1
  await ctx.module.exports.loopNight(loop) // streak 2 -> wait:15
  assert.ok(calls.includes('wait:15'), 'must throttle with 15s wait on 2nd failed unsealed shelter at 0 foes')
  await ctx.module.exports.loopNight(loop) // streak 3 -> wait:15
  await ctx.module.exports.loopNight(loop) // streak >= 3 -> falls through to nightWorkStep!
  assert.equal(nwCalls, 1, 'must yield to nightWorkStep after 3 failed unsealed attempts instead of 4947-line spin')
})

// ============================================================================
// W70-2 (P0 #2 — w69-l3-fullrun slot-1@24.5m drown at (14,57,15)):
//       2a) loopChores NEVER launches lootSeenStructures (shipwreck!) while
//           sit.inWater is true!
//       2b) leaveWater records IN_WATER shore failure even at y=62 and treats
//           submerged y<61 as underwater so the next call at (14,57,15) skips
//           refuge(shore) and swims straight up via surface/unstuck!
// ============================================================================

test('W70-2a: loopChores does NOT call lootSeenStructures while sit.inWater is true', async () => {
  let lootCalls = 0
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 20, pos: { x: 15, y: 62, z: 15 }, tactics: { threatLevel: 0 }, inventory: { stone_pickaxe: 1 } };
    sit = { surface: true, night: false, inWater: true, foes: 0 };
    died = false;
    known.portal = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    lootSeenStructures = async () => { testLoot(); };
    skyLavaLook = async () => false;
    earlyLavaLookout = async () => true;
    quickHunt = async () => {};
    module.exports = { loopChores };
  `, { globals: { testLoot: () => { lootCalls++ } } })
  const loop: any = { cooling: () => false, lastProgressAt: 0 }

  await ctx.module.exports.loopChores(loop)
  assert.equal(lootCalls, 0, 'must NEVER dive into shipwreck/structure looting while sit.inWater is true')
})

test('W70-2b: leaveWater skips repeat refuge(shore) when submerged at y=57 after IN_WATER at y=62 and swims up', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 500_000
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 20, pos: { x: 15, y: 62, z: 15 }, inventory: {} };
    sit = { surface: true, inWater: true, foes: 0, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    walkAway = async () => ({ status: 'done' });
    act = async (m, p) => {
      testCall(m, p);
      if (m === 'refuge') return { status: 'done', detail: { code: 'IN_WATER' } };
      if (m === 'surface') { sit.inWater = false; state.pos.y = 64; return { status: 'done', detail: { out: true } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = {
      leaveWater, resetUndergroundWaterState,
      submerge: () => { sit.inWater = true; sit.surface = true; state.pos = { x: 14, y: 57, z: 15 }; }
    };
  `, {
    globals: { testCall: (m: string, p: any) => calls.push({ m, p }) },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  ctx.module.exports.resetUndergroundWaterState()
  await ctx.module.exports.leaveWater() // IN_WATER at (15,62,15) recorded!

  calls.length = 0
  nowMs += 2000
  ctx.module.exports.submerge() // now at (14,57,15), y < 61!
  const ok = await ctx.module.exports.leaveWater()
  assert.equal(ok, true, 'must swim up out of ocean at y=57')
  assert.equal(calls.some(c => c.m === 'refuge'), false, 'must NOT re-run refuge(shore) after IN_WATER at (15,62,15)')
  assert.ok(calls.some(c => c.m === 'surface' && c.p?.targetY >= 64), 'must immediately swim up to y>=64')
})

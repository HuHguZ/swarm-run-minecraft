'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W65-1 (P0 #1 — w63-l3-fullrun slot-1@108m & w64-l3-fullrun slot-1@29.1m):
//       1a) Underground leaveWater caps refuge(shore) at 8s, expands
//           recentShoreFail to 12 bl. XZ/Y (so bobbing y=52 <-> y=56 doesn't
//           burn another 18s underwater!), aims surface targetY >= 64 from
//           y>=48, and calls TACTICAL-immune `unstuck` toward dry ledge when
//           surface/goto are TACTICAL-aborted underwater!
// ============================================================================

test('W65-1a: leaveWater uses 8s refuge cap, suppresses repeat shore in same 12-bl column, and runs TACTICAL-immune unstuck toward dry ledge', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 200_000
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 16, food: 13, pos: { x: 61, y: 52, z: 6 }, inventory: {} };
    sit = { surface: false, inWater: true, foes: 0, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'refuge') return { status: 'interrupted', code: 'TACTICAL', detail: { code: 'IN_WATER' } };
      if (m === 'surface') return {
        status: 'interrupted', code: 'TACTICAL',
        detail: { out: false, note: 'Я всё ещё в воде на 61,58,6: ближайшее сухое место 60,63,5 — уведи меня туда mc_goto x=60 y=63 z=5' }
      };
      if (m === 'goto') return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      if (m === 'unstuck') { sit.inWater = false; state.pos = { x: 60, y: 63, z: 5 }; sit.surface = true; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater, resetUndergroundWaterState, setBobPos: () => { sit.inWater = true; sit.surface = false; state.pos = { x: 63, y: 56, z: 6 }; } };
  `, {
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  ctx.module.exports.resetUndergroundWaterState()
  const ok = await ctx.module.exports.leaveWater()
  assert.equal(ok, true, 'must escape underwater TACTICAL loop via unstuck')
  const refugeCall = calls.find(c => c.m === 'refuge')
  assert.equal(refugeCall?.p?.maxSeconds, 8, 'underground refuge(shore) must cap maxSeconds at 8s (<15s breath bar)')
  const surfCall = calls.find(c => c.m === 'surface')
  assert.ok((surfCall?.p?.targetY ?? 0) >= 64, 'surface targetY from y=52 must aim >=64 (above sea level)')
  const unstuckCall = calls.find(c => c.m === 'unstuck')
  assert.deepEqual({ x: unstuckCall?.p?.x, y: unstuckCall?.p?.y, z: unstuckCall?.p?.z }, { x: 60, y: 63, z: 5 },
    'must pass parsed dry ledge to TACTICAL-immune unstuck')
})

test('W65-1b: leaveWater does NOT re-run refuge(shore) after vertical bobbing (y=52 -> y=56) in the same water column', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 300_000
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 16, food: 13, pos: { x: 61, y: 52, z: 6 }, inventory: {} };
    sit = { surface: false, inWater: true, foes: 0, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'refuge') return { status: 'interrupted', code: 'TACTICAL', detail: { code: 'IN_WATER' } };
      return { status: 'done', detail: { stopped: 'вода' } };
    };
    module.exports = { leaveWater, resetUndergroundWaterState, bobUp: () => { state.pos = { x: 63, y: 56, z: 6 }; } };
  `, {
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  ctx.module.exports.resetUndergroundWaterState()
  await ctx.module.exports.leaveWater()
  assert.equal(calls.filter(c => c.m === 'refuge').length, 1)

  // Bob up 4 blocks in same column (61,52,6 -> 63,56,6) within 60s -> MUST skip refuge(shore)!
  calls.length = 0
  nowMs += 5000
  ctx.module.exports.bobUp()
  await ctx.module.exports.leaveWater()
  assert.equal(calls.filter(c => c.m === 'refuge').length, 0, 'must NOT re-run refuge(shore) in the same 12-bl column')
})

// ============================================================================
// W65-2 (P0 #2 — w64-l3-fullrun slot-3@32..34m):
//       deepCast blacklists `пол берега ... не встал` on 1st failure instead
//       of repeating 5x at the same broken y=-54 lava bank!
// ============================================================================

test('W65-2: deepCast blacklists "пол берега ... не встал" on 1st 0-progress failure and rotates away', async () => {
  let castCalls = 0
  let tunnels = 0
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 18, pos: { x: 92, y: -54, z: 27 }, inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, cobblestone: 64 } };
    sit = { surface: false, night: false, foes: 0, pickLeft: 200, inWater: false };
    died = false;
    strategyInterrupted = false;
    known.portal = null; known.lava = null;
    deepLava = { x: 93, y: -55, z: 27 };
    log = () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    castForKit = async () => {
      testCast();
      return { status: 'done', detail: { cast: [], stopped: 'пол берега 93,-55,27 не встал: не к чему прислонить' } };
    };
    act = async (m) => {
      if (m === 'tunnel') { testTunnel(); return { status: 'interrupted', code: 'TACTICAL', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast, getDeepBadLen: () => deepBad.length, getDeepLava: () => deepLava };
  `, { globals: { testCast: () => { castCalls++ }, testTunnel: () => { tunnels++ } } })

  await ctx.module.exports.deepCast()
  assert.equal(castCalls, 1, 'must NOT repeat cast 5x on "пол берега ... не встал"')
  assert.equal(ctx.module.exports.getDeepBadLen(), 1, 'must blacklist failed bank in deepBad')
  assert.equal(ctx.module.exports.getDeepLava(), null, 'must clear deepLava and rotate away')
  assert.equal(tunnels, 1)
})

// ============================================================================
// W65-3 (P1 — w64-l3-fullrun slot-4@13.4m suffocated in a wall):
//       loopNight calls sense() + waitDugOut() immediately if kitWaterHere()
//       leaves bot buried, and yields on TACTICAL-interrupted kitWaterHere(null).
// ============================================================================

test('W65-3: loopNight frees burial immediately after interrupted kitWaterHere instead of re-entering wall', async () => {
  let dugOut = 0
  let kitCalls = 0
  const ctx = campaignVm(`
    state = { dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 19, food: 17, armor: {}, pos: { x: 101, y: 27, z: -50 }, inventory: { bucket: 1, flint_and_steel: 1, stone_pickaxe: 2 } };
    sit = { surface: false, night: true, foes: 0, inWater: false, buried: false, work: { sealed: false, walls: 4 } };
    died = false;
    known.portal = null; known.lava = null;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    waitDugOut = async () => { testDugOut(); sit.buried = false; };
    module.exports = { loopNight, setBuried: () => { sit.buried = true; } };
  `, {
    env: { ND_OW_NIGHT_KIT: '1', ND_OW_NIGHT_WORK: '0', ND_ROUTE_ONE: '1', ND_NIGHT_HOLD: '1' },
    globals: { testDugOut: () => { dugOut++ } },
    require: (name: string) => /portal-kit/.test(name) ? {
      kitWaterHere: async () => {
        kitCalls++
        ctx.module.exports.setBuried()
        return null
      }
    } : undefined
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, lastProgressAt: 0 }

  const flow = await ctx.module.exports.loopNight(loop)
  assert.equal(flow, 'continue')
  assert.equal(kitCalls, 1)
  assert.equal(dugOut, 1, 'must immediately call waitDugOut() when buried after kitWaterHere()')
})

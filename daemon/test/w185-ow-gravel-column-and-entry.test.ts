'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignSocket, campaignVm, rpcDone } from './campaign-source'

// ============================================================================
// W185-1a (P0 — w184-l3 s4@44.4m suffocated in a wall):
//   After surface(hand:true) stops at (159,38,33) on "колонка gravel в 4 бл.
//   над 159,40,33 — сыплется в забой", act() invokes rest() (hp=6, 0 pickaxes,
//   0 food). Even if bare-hand tunnel(north) moves 1 bl. to (159,38,32) and
//   hits stone (and remaining tunnels/gotos cannot move >= 3 bl. away),
//   restEscapeClimb MUST NOT run tunnel(up) or surface(preferPillar:true)
//   under the gravel column!
// ============================================================================

test('W185-1a: rest() refuses tunnel(up)/pillar under falling gravel column when sidestep moves < 3 bl.', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const st = {
    dimension: 'overworld', health: 6, food: 15,
    pos: { x: 159, y: 38, z: 33 },
    inventory: { cobblestone: 307, dirt: 75, stone_sword: 1 },
    tactics: { threatLevel: 0 }
  }
  const sitNow = { surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 0, work: { sealed: false } }
  const socket = campaignSocket((m, p) => {
    if (m === 'situation') return rpcDone({ ...sitNow }, { ...st, pos: { ...st.pos } })
    if (m === 'status') return rpcDone({}, { ...st, pos: { ...st.pos } })
    if (m === 'recall') return rpcDone({ places: {}, deaths: [] }, { ...st, pos: { ...st.pos } })
    calls.push({ m, p })
    if (m === 'surface' && !p.preferPillar) {
      return rpcDone({
        out: false,
        stopped: 'колонка gravel в 4 бл. над 159,40,33 — сыплется в забой быстрее, чем я копаю, уведи меня mc_goto блоков на 6 в сторону',
        note: 'не в яме — вокруг открыто'
      }, { ...st, pos: { ...st.pos } })
    }
    if (m === 'tunnel' && p.direction === 'north') {
      st.pos.z = 32 // moved 1 bl. only — still under gravel overhang!
      return rpcDone({ walked: 1, dug: 0, stopped: 'stone голыми руками не ломается' }, { ...st, pos: { ...st.pos } })
    }
    if (m === 'tunnel') {
      return rpcDone({ walked: 0, dug: 0, stopped: 'stone голыми руками не ломается' }, { ...st, pos: { ...st.pos } })
    }
    if (m === 'goto') {
      return rpcDone({ stopped: 'NO_PATH' }, { ...st, pos: { ...st.pos } })
    }
    return rpcDone({}, { ...st, pos: { ...st.pos } })
  })

  const ctx = campaignVm(`
    resetFallingCeiling();
    state = {
      dimension: 'overworld', health: 6, food: 15,
      pos: { x: 159, y: 38, z: 33 },
      inventory: { cobblestone: 307, dirt: 75, stone_sword: 1 },
      tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 0, work: { sealed: false } };
    died = false;
    resting = false;
    fighting = false;
    setRestIdleUntil(0);
    log = () => {};
    module.exports = { act, nearFallingCeiling, resetFallingCeiling };
  `, { socket })

  await ctx.module.exports.act('surface', { timeoutSeconds: 120, hand: true, preferPillar: false })
  assert.equal(ctx.module.exports.nearFallingCeiling(), true, 'gravel column must remain recorded while bot is within 2.6 bl.')
  const upCalls = calls.filter(c => c.m === 'tunnel' && c.p?.direction === 'up')
  const pillarCalls = calls.filter(c => c.m === 'surface' && c.p?.preferPillar === true)
  const gotoCalls = calls.filter(c => c.m === 'goto' && c.p?.surface === false)
  assert.equal(upCalls.length, 0, 'must NEVER run tunnel(up) directly under a gravel column after < 3 bl. sidestep')
  assert.equal(pillarCalls.length, 0, 'must NEVER run surface(preferPillar:true) under a gravel column')
  assert.ok(gotoCalls.length >= 1, 'must attempt sideways goto(surface:false) when bare-hand tunnels hit stone')
})

// ============================================================================
// W185-1b (P0 — w184-l3 s4@44.4m):
//   When bare-hand tunnels hit stone under the gravel column, sideways
//   goto(surface:false) moves the bot 6 bl. away to (165,38,33) where
//   nearFallingCeiling() is false — THEN restEscapeClimb safely climbs up!
// ============================================================================

test('W185-1b: rest() climbs up only AFTER sideways goto(surface:false) clears the gravel column by >= 3 bl.', async () => {
  const calls: Array<{ m: string; p: any; at: { x: number; y: number; z: number } }> = []
  const st = {
    dimension: 'overworld', health: 6, food: 15,
    pos: { x: 159, y: 38, z: 33 },
    inventory: { cobblestone: 307, dirt: 75, stone_sword: 1 },
    tactics: { threatLevel: 0 }
  }
  const sitNow = { surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 0, work: { sealed: false } }
  const socket = campaignSocket((m, p) => {
    if (m === 'situation') return rpcDone({ ...sitNow }, { ...st, pos: { ...st.pos } })
    if (m === 'status') return rpcDone({}, { ...st, pos: { ...st.pos } })
    if (m === 'recall') return rpcDone({ places: {}, deaths: [] }, { ...st, pos: { ...st.pos } })
    calls.push({ m, p, at: { ...st.pos } })
    if (m === 'surface' && !p.preferPillar) {
      return rpcDone({ out: false, stopped: 'колонка gravel в 4 бл. над 159,40,33 — сыплется в забой' }, { ...st, pos: { ...st.pos } })
    }
    if (m === 'tunnel' && p.direction !== 'up') {
      return rpcDone({ walked: 0, dug: 0, stopped: 'stone голыми руками не ломается' }, { ...st, pos: { ...st.pos } })
    }
    if (m === 'goto' && p.surface === false) {
      st.pos.x = p.x
      st.pos.z = p.z
      return rpcDone({}, { ...st, pos: { ...st.pos } })
    }
    if (m === 'tunnel' && p.direction === 'up') {
      st.pos.y = 64
      sitNow.surface = true
      return rpcDone({ climbed: 26 }, { ...st, pos: { ...st.pos } })
    }
    return rpcDone({}, { ...st, pos: { ...st.pos } })
  })

  const ctx = campaignVm(`
    resetFallingCeiling();
    state = {
      dimension: 'overworld', health: 6, food: 15,
      pos: { x: 159, y: 38, z: 33 },
      inventory: { cobblestone: 307, dirt: 75, stone_sword: 1 },
      tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 0, work: { sealed: false } };
    died = false;
    resting = false;
    fighting = false;
    setRestIdleUntil(0);
    log = () => {};
    module.exports = { act };
  `, { socket })

  await ctx.module.exports.act('surface', { timeoutSeconds: 120, hand: true, preferPillar: false })
  const upCall = calls.find(c => c.m === 'tunnel' && c.p?.direction === 'up')
  assert.ok(upCall, 'must climb up once safely shifted away from the gravel column')
  const distFromGravel = Math.hypot(upCall.at.x - 159, upCall.at.z - 33)
  assert.ok(distFromGravel >= 3, `tunnel(up) must start >= 3 bl. away from gravel column, got ${distFromGravel}`)
})

// ============================================================================
// W185-2 (P0 — w184-l3 s4@43m toSurface gravel dodge):
//   When surface(hand:true) stops on "колонка gravel ... сыплется в забой",
//   toSurface tries length:4 bare-hand tunnels (not length:2) and falls back
//   to goto(surface:false) 6 bl. sideways when stone blocks bare-hand digging.
// ============================================================================

test('W185-2: toSurface bare-hand gravel dodge uses length>=4 and falls back to sideways goto(surface:false)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 10, food: 15,
      pos: { x: 159, y: 38, z: 33 },
      inventory: { cobblestone: 150, dirt: 40 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    spares = async () => {};
    ensurePick = async () => false;
    act = async (m, p) => {
      testCall(m, p);
      if (m === 'surface') {
        if (Math.hypot(state.pos.x - 159, state.pos.z - 33) >= 3) {
          state.pos.y = 65;
          sit.surface = true;
          return { status: 'done', detail: { out: true } };
        }
        return { status: 'done', detail: { out: false, stopped: 'колонка gravel в 4 бл. над 159,40,33 — сыплется в забой' } };
      }
      if (m === 'tunnel') {
        return { status: 'done', detail: { walked: 0, dug: 0, stopped: 'stone голыми руками не ломается' } };
      }
      if (m === 'goto' && p.surface === false) {
        state.pos.x = p.x;
        state.pos.z = p.z;
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, {
    globals: { testCall: (m: string, p: any) => calls.push({ m, p }) }
  })

  const ok = await ctx.module.exports.toSurface(3)
  assert.equal(ok, true, 'must sidestep out from under gravel via goto and surface cleanly')
  const sideTunnels = calls.filter(c => c.m === 'tunnel')
  assert.ok(sideTunnels.length >= 2 && sideTunnels.some(c => (c.p?.length ?? 0) >= 4),
    'bare-hand gravel sidestep must rotate dirs with length >= 4 when initial tunnel stalls on stone')
  assert.ok(calls.some(c => c.m === 'goto' && c.p?.surface === false),
    'must fall back to goto(surface:false) 6 bl. sideways when bare-hand tunnels hit stone')
})

// ============================================================================
// W185-3 (P1 — w184-l3 s1@26..42m riverbed water trap):
//   A) toSurface: when lateral tunnel(east) hits water (tMoved < 2), dig_down
//      must descend AWAY from the water wall (oppDir='west' / tunnel down),
//      NOT re-dig dig_down(direction:'east') straight into the same water!
//   B) leaveWater: when tunnel(up) hits "water за потолком" and all 4 cardinal
//      tunnels hit water with 0 movement, leaveWater must call unstuck on
//      pass 1 instead of returning false for 12 minutes!
// ============================================================================

test('W185-3: toSurface descends away from riverbed water wall, and leaveWater runs unstuck when all 4 lateral tunnels hit water', async () => {
  // Subcase A: toSurface water dodge
  {
    const calls: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 20,
        pos: { x: 47, y: 59, z: 33 },
        inventory: { iron_pickaxe: 1, cobblestone: 100 }
      };
      sit = { surface: false, night: false, inWater: false, foes: 0, buried: false };
      died = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      spares = async () => {};
      ensurePick = async () => true;
      act = async (m, p) => {
        testCall(m, p);
        if (m === 'surface') {
          if (state.pos.x <= 35) {
            state.pos.y = 65;
            sit.surface = true;
            return { status: 'done', detail: { out: true } };
          }
          return { status: 'done', detail: { out: false, stopped: 'вода у 46,62,33 — туда не копаю' } };
        }
        if (m === 'tunnel' && p.direction === 'east') {
          return { status: 'done', detail: { walked: 0, stopped: 'вода на 48,60,34 (в 1 впереди) — не копаю' } };
        }
        if (m === 'dig_down') {
          // Suppose stairs west is also blocked near y=59 so tunnel(down) must kick in
          return { status: 'done', detail: { stopped: 'вода у 45,60,33 — дальше не копаю' } };
        }
        if (m === 'tunnel' && p.direction === 'down') {
          state.pos.y -= 3;
          return { status: 'done', detail: { dug: 3 } };
        }
        if (m === 'tunnel' && p.direction === 'west') {
          state.pos.x -= 16;
          return { status: 'done', detail: { walked: 16 } };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { toSurface };
    `, {
      globals: { testCall: (m: string, p: any) => calls.push({ m, p }) }
    })

    const ok = await ctx.module.exports.toSurface(3)
    assert.equal(ok, true, 'must drop below riverbed and tunnel out to dry surface')
    const digDowns = calls.filter(c => c.m === 'dig_down')
    assert.ok(digDowns.some(c => c.p.direction === 'west'),
      'when dig_down(east) stops on water, must fall back to dig_down(west) away from east water wall')
    assert.ok(calls.some(c => c.m === 'tunnel' && c.p?.direction === 'down'),
      'must fall back to straight tunnel(down) when dig_down stairs did not descend')
    assert.ok(calls.some(c => c.m === 'tunnel' && c.p?.direction === 'west' && c.p?.length === 16),
      'must tunnel 16 bl. in oppDir (west) out from under the river')
  }

  // Subcase B: leaveWater riverbed pocket where all 4 lateral tunnels hit water
  {
    const calls: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      resetUndergroundWaterState();
      state = {
        dimension: 'overworld', health: 20, food: 20,
        pos: { x: 46, y: 59, z: 34 },
        inventory: { iron_pickaxe: 1, cobblestone: 100 }
      };
      sit = { surface: false, night: false, inWater: true, inLava: false, foes: 0, buried: false };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      walkAway = async () => ({ status: 'done' });
      act = async (m, p) => {
        testCall(m, p);
        if (m === 'refuge') return { status: 'done', detail: { code: 'IN_WATER' } };
        if (m === 'surface') return { status: 'done', detail: { out: false, stopped: 'время вышло', note: 'ближайшее сухое место 45,63,33 — уведи меня туда mc_goto x=45 y=63 z=33' } };
        if (m === 'goto') return { status: 'done', detail: { stopped: 'время вышло' } };
        if (m === 'tunnel' && p.direction === 'up') return { status: 'done', detail: { stopped: 'water за потолком — не вскрываю' } };
        if (m === 'tunnel') return { status: 'done', detail: { walked: 0, stopped: 'вода на 47,58,34 — не копаю' } };
        if (m === 'unstuck') {
          state.pos = { x: 45, y: 63, z: 33 };
          sit.inWater = false;
          sit.surface = true;
          return { status: 'done', detail: {} };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { leaveWater };
    `, {
      globals: { testCall: (m: string, p: any) => calls.push({ m, p }) }
    })

    const ok = await ctx.module.exports.leaveWater()
    assert.equal(ok, true, 'leaveWater must escape riverbed trap via unstuck on pass 1 when up + all 4 walls are water')
    const unstuckCall = calls.find(c => c.m === 'unstuck')
    assert.ok(unstuckCall, 'must invoke unstuck after all 4 cardinal tunnels hit water')
    assert.deepEqual({ x: unstuckCall.p.x, y: unstuckCall.p.y, z: unstuckCall.p.z }, { x: 45, y: 63, z: 33 },
      'unstuck must target the dry bank when not yet failed')
  }
})

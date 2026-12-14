'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W190-1 (P1 #1 — w189-l3/slot-2@51m: freshly lit portal at y=-54 at night,
//   0 food & hunger=9 -> nightWorkStep exhausted 3x -> loopNight returned
//   undefined to graph -> EnterNether entered Nether hungry -> immediate
//   ReturnHomeForSupply -> Piglin death at 52.4m):
//   A) loopNight at deep y=-54 portal with 0 food & food=9 stays in nightHold
//      ('continue' + wait) instead of returning to graph or firing unstuck{}.
//   B) Control: carrying food (cooked_beef: 3) still enters Nether immediately.
// ============================================================================

test('W190-1: loopNight does not exit to EnterNether at night beside deep portal with 0 food & food=9', async () => {
  const acts: Array<{ m: string; p: any }> = []
  let nowMs = 3_000_000
  let entered = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 9,
      pos: { x: 61, y: -54, z: -139 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: {
        stone_pickaxe: 3, iron_pickaxe: 1, stone_sword: 1,
        cobblestone: 93, cobbled_deepslate: 308, crafting_table: 1,
        flint_and_steel: 1, water_bucket: 1
      }
    };
    sit = {
      surface: false, night: true, dusk: false, tod: 18000,
      inWater: false, buried: false, foes: 0,
      work: { sealed: true, walls: 4, roof: true }
    };
    died = false;
    known.portal = { x: 61, y: -54, z: -137 };
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    enterNether = async () => { onEnter(); };
    nightWorkStep = async () => ({ progress: false, stationaryOnly: false });
    act = async (m, p) => { onAct(m, p); return { status: 'done', detail: {} }; };
    module.exports = { loopNight, state };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: {
      onAct: (m: string, p: any) => acts.push({ m, p }),
      onEnter: () => { entered++ }
    },
    require: (name: string) => /game-clock/.test(name)
      ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } }
      : undefined
  })

  const loop: any = { lastProgressAt: 0 }
  const r1 = await ctx.module.exports.loopNight(loop)
  const r2 = await ctx.module.exports.loopNight(loop)
  const r3 = await ctx.module.exports.loopNight(loop)

  assert.equal(r1, 'continue', '1st empty nightWorkStep must stay in nightHold')
  assert.equal(r2, 'continue', '2nd empty nightWorkStep beside deep portal with 0 food must stay in nightHold (not drop to graph)')
  assert.equal(r3, 'continue', '3rd empty nightWorkStep beside deep portal with 0 food must stay in nightHold (not drop to graph)')
  assert.equal(entered, 0, 'must NOT enter Nether hungry with 0 food & hunger=9')
  assert.equal(acts.filter(a => a.m === 'unstuck').length, 0, 'must NOT fire unstuck{} beside deep portal waiting for dawn')
  assert.ok(acts.some(a => a.m === 'wait' && a.p?.seconds >= 15), `must wait safely until dawn; acts=${JSON.stringify(acts)}`)

  // Control: once food is carried, night portal entry works immediately
  ctx.module.exports.state.inventory.cooked_beef = 3
  const rFed = await ctx.module.exports.loopNight(loop)
  assert.equal(rFed, 'continue')
  assert.equal(entered, 1, 'carrying cooked_beef at deep portal must still enter Nether immediately')
})

// ============================================================================
// W190-2 (P1 #2 — w189-l3/slot-3@53.1m Zombie y=9):
//   Underground at night with hp=11, foes=1, walls=0/4: shelter(box) returned
//   unclosable -> boxOrDigDown dug shelter(enter, depth:2) while being hit by
//   Zombie (hp 11 -> 5 -> DIED).
//   A) With foes > 0 & hp <= 14, unclosable box MUST immediately flee(15) and
//      MUST NOT dig shelter(enter, depth:2).
//   B) Control: with foes === 0 (calm cave), boxOrDigDown still digs
//      shelter(enter, depth:2) cleanly (preserving W147/W154).
// ============================================================================

test('W190-2: unclosable underground box with hp<=14 and live foe flees instead of digging shelter(enter)', async () => {
  // Subcase A: wounded (hp=11) with live Zombie (foes=1) in unclosable cave
  const actsThreat: Array<{ m: string; p: any }> = []
  const ctxThreat = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 11,
      food: 16,
      pos: { x: 42, y: 9, z: -18 },
      armor: {},
      tactics: { threatLevel: 2 },
      inventory: { stone_pickaxe: 2, cobblestone: 32, stone_sword: 1 }
    };
    sit = {
      surface: false, night: true, dusk: false, inWater: false, buried: false, foes: 1,
      work: { sealed: false, walls: 0, roof: false },
      fight: { first: { name: 'zombie', dist: 4, ranged: false }, order: [{ name: 'zombie', dist: 4, ranged: false }] }
    };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    waterNear = async () => false;
    answerThreat = async () => { onAct('answerThreat', {}); };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') {
        return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } };
      }
      if (m === 'flee') {
        sit.foes = 0;
        state.pos.x += 12;
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { onAct: (m: string, p: any) => actsThreat.push({ m, p }) }
  })

  const res = await ctxThreat.module.exports.loopNight({ lastProgressAt: 0 })
  assert.equal(res, 'continue')
  assert.ok(actsThreat.some(a => a.m === 'flee' && a.p?.timeoutSeconds >= 15),
    `unclosable box at hp=11 under Zombie must call flee(15); acts=${JSON.stringify(actsThreat)}`)
  assert.equal(actsThreat.some(a => a.m === 'shelter' && a.p?.mode === 'enter'), false,
    `must NOT dig slow shelter(enter, depth:2) while being hit at hp=11; acts=${JSON.stringify(actsThreat)}`)

  // Subcase B (control): calm cave (foes=0) still uses W147 boxOrDigDown -> shelter(enter, depth:2)
  const actsCalm: Array<{ m: string; p: any }> = []
  const ctxCalm = campaignVm(`
    state = {
      dimension: 'overworld', health: 10, food: 16, pos: { x: 42, y: 9, z: -18 },
      inventory: { stone_pickaxe: 2, cobblestone: 32 }
    };
    sit = { surface: false, night: true, inWater: false, buried: false, foes: 0, work: { sealed: false, walls: 0 } };
    died = false;
    log = () => {};
    waterNear = async () => false;
    act = async (m, p = {}) => { onAct(m, p); return { status: 'done', detail: {} }; };
    module.exports = { boxOrDigDown };
  `, { globals: { onAct: (m: string, p: any) => actsCalm.push({ m, p }) } })

  await ctxCalm.module.exports.boxOrDigDown({
    status: 'done',
    detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' }
  }, 'ночь под землёй')
  assert.ok(actsCalm.some(a => a.m === 'shelter' && a.p?.mode === 'enter' && a.p?.depth === 2),
    `calm cave (foes=0) must keep W147 shelter(enter, depth:2); acts=${JSON.stringify(actsCalm)}`)
  assert.equal(actsCalm.some(a => a.m === 'flee'), false, 'calm cave must not flee')
})

// ============================================================================
// W190-3 (P1 #3 — w189-l3/slot-4@6.3m Skeleton y=45 during iron descend()):
//   tunnel(down) stopped 16x in a row on "spider в 5.x блоках снизу — колодец
//   бросаю" with dy=0 because mobInTheWay saw foes=0 behind floor rock and
//   returned true -> continue! Then stageIron pushed straight into the 3-mob
//   pack without a shield -> DIED.
//   A) After 2 consecutive mob-blocked tunnel(down) stops with dy=0, descend()
//      stops looping, steps up 3 bl. + tunnels 8 bl. laterally away from the
//      monster cave, and resumes safely.
//   B) If all 4 lateral shifts after tunnel(up, 3) are also mob-blocked
//      without a shield, descend() aborts cleanly returning 'mobBlocked'
//      (never looping 16x into the mob pack).
// ============================================================================

test('W190-3: descend() stops 16x mob-blocked tunnel(down) loop, shifts up+laterally, or returns mobBlocked', async () => {
  // Subcase A: 2 mob-blocked tunnel(down) stops -> tunnel(up, 3) + clean lateral tunnel(8) -> resumes safely to y=16
  const callsA: Array<{ m: string; p: any }> = []
  let downAtBlockedSpot = 0
  let shiftedAway = false
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20, armor: {}, offHand: null,
      pos: { x: 127, y: 47, z: 2 },
      inventory: { stone_pickaxe: 3, stone_sword: 1, cobblestone: 64 }
    };
    sit = { surface: false, night: false, inWater: false, buried: false, foes: 0 };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    ensurePick = async () => true;
    mineSeenAll = async () => {};
    mobInTheWay = async (r) => /колодец бросаю/.test(String(r?.detail?.stopped || ''));
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'tunnel' && p.direction === 'down') {
        if (!isShifted()) {
          bumpDown();
          return { status: 'done', detail: { stopped: 'spider в 5.5 блоках снизу — колодец бросаю' } };
        }
        state.pos.y = 16;
        return { status: 'done', detail: { descended: 34 } };
      }
      if (m === 'tunnel' && p.direction === 'up') {
        state.pos.y += 3;
        return { status: 'done', detail: { walked: 3 } };
      }
      if (m === 'tunnel' && ['east', 'south', 'west', 'north'].includes(p.direction)) {
        markShifted();
        state.pos.x += 8;
        return { status: 'done', detail: { walked: 8 } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { descend };
  `, {
    env: { ND_OW_SHAFT_DESCENT: '1' },
    globals: {
      onAct: (m: string, p: any) => callsA.push({ m, p }),
      bumpDown: () => { downAtBlockedSpot++ },
      isShifted: () => shiftedAway,
      markShifted: () => { shiftedAway = true }
    }
  })

  const resA = await ctxA.module.exports.descend(16)
  assert.notEqual(resA, 'mobBlocked')
  assert.equal(downAtBlockedSpot, 2, `must shift after exactly 2 mob-blocked tunnel(down) stops (not 16x); got ${downAtBlockedSpot}`)
  assert.ok(callsA.some(c => c.m === 'tunnel' && c.p?.direction === 'up' && c.p?.length === 3),
    `must step up 3 bl. before shifting sideways; calls=${JSON.stringify(callsA)}`)
  assert.ok(callsA.some(c => c.m === 'tunnel' && ['east', 'south', 'west', 'north'].includes(c.p?.direction) && c.p?.length === 8),
    `must shift 8 bl. laterally away from monster cave; calls=${JSON.stringify(callsA)}`)

  // Subcase B: all 4 lateral shifts are also mob-blocked without shield -> returns 'mobBlocked' after 2 down stops
  const callsB: Array<{ m: string; p: any }> = []
  let downCallsB = 0
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20, armor: {}, offHand: null,
      pos: { x: 127, y: 47, z: 2 },
      inventory: { stone_pickaxe: 3, stone_sword: 1, cobblestone: 64 }
    };
    sit = { surface: false, night: false, inWater: false, buried: false, foes: 0 };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    ensurePick = async () => true;
    mineSeenAll = async () => {};
    mobInTheWay = async (r) => /колодец бросаю/.test(String(r?.detail?.stopped || ''));
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'tunnel' && p.direction === 'down') {
        bumpDownB();
        return { status: 'done', detail: { stopped: 'spider в 5.4 блоках снизу — колодец бросаю' } };
      }
      if (m === 'tunnel' && p.direction === 'up') {
        state.pos.y += 3;
        return { status: 'done', detail: { walked: 3 } };
      }
      if (m === 'tunnel' && ['east', 'south', 'west', 'north'].includes(p.direction)) {
        return { status: 'done', detail: { walked: 0, stopped: 'spider в 5 блоках впереди, дойдёт до меня за 11 шаг.' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { descend };
  `, {
    env: { ND_OW_SHAFT_DESCENT: '1' },
    globals: {
      onAct: (m: string, p: any) => callsB.push({ m, p }),
      bumpDownB: () => { downCallsB++ }
    }
  })

  const resB = await ctxB.module.exports.descend(16)
  assert.equal(resB, 'mobBlocked', `when all 4 lateral exits are mob-blocked without shield, descend() must return 'mobBlocked'; got ${String(resB)}`)
  assert.equal(downCallsB, 2, `must abort after 2 mob-blocked tunnel(down) stops (not 16x); got ${downCallsB}`)
})

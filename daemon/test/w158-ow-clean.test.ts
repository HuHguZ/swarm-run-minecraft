'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W158 Behavioral Contract Tests (ZERO source-regex checks!)
// Verifies cleanup of Qwen W139-W157 OW regressions and seam fixes:
//   1) foodRun does NOT abort hunting on starvingLow when prey > 20 bl. away.
//   2) nightDownStairs actually consumes r.detail.ledge on status:'done'.
//   3) Night isolation holds: no wood-for-pick at night, no deadEnd dropping nightHold.
//   4) guards.rest() never climbs out underground at night (hp<10, 0 food).
//   5) danger.ts: no combat mine(stone_like) topUpFiller; no bare-hand underwater tunnel.
//   6) underground.ts: walkOwn TACTICAL interrupt returns false instead of tunnel up 24.
// ============================================================================

test('W158-1: foodRun walks to distant prey (>20 bl.) when starving with 0 food instead of aborting', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let observeCount = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 10,
      food: 7,
      pos: { x: 0, y: 64, z: 0 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_sword: 1, stone_pickaxe: 1, cobblestone: 16 }
    };
    sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    unclutter = async () => {};
    makeBed = async () => {};
    cook = async () => {};
    nightGuard = async () => {};
    recoverGuard = async () => {};
    toSurface = async () => true;
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'observe') {
        if (nextObs() === 1) {
          return { status: 'done', detail: { entities: [{ name: 'cow', dist: 28, pos: { x: 28, y: 64, z: 0 } }] } };
        }
        return { status: 'done', detail: { entities: [] } };
      }
      if (m === 'goto') {
        state.pos.x = 24;
        return { status: 'done', detail: {} };
      }
      if (m === 'fight' && p?.target === 'cow') {
        state.inventory.cooked_beef = 6;
        return { status: 'done', detail: { kills: 2 } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { foodRun };
  `, { globals: { testCalls: calls, nextObs: () => ++observeCount } })

  await ctx.module.exports.foodRun()
  assert.equal(calls.some(c => c.m === 'goto' && c.p?.x === 28), true,
    'starving bot with 0 food MUST walk to cow at 28 bl. instead of starvingLow break')
  assert.equal(calls.some(c => c.m === 'fight' && c.p?.target === 'cow'), true, 'must fight/hunt prey after approaching')
})

test('W158-2: nightDownStairs consumes r.detail.ledge.shaft when dig_down returns status:"done" with stopped+ledge', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let digCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 20,
      pos: { x: 10, y: 50, z: 10 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 2, cobblestone: 32, torch: 8 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, work: { sealed: false, walls: 3 } };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'dig_down') {
        if (nextDig() === 1) {
          return { status: 'done', detail: { stopped: 'под ступенькой пусто', ledge: { shaft: true } } };
        }
        return { status: 'done', detail: { dug: 4 } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { nightDownStairs };
  `, { globals: { testCalls: calls, nextDig: () => ++digCalls } })

  await ctx.module.exports.nightDownStairs('north', 6)
  assert.equal(calls.length, 2, 'must retry with mode:"shaft" after stairs returns status:"done" with ledge.shaft')
  assert.equal(calls[0].p?.mode, 'stairs')
  assert.equal(calls[1].p?.mode, 'shaft')
})

test('W158-3: loopNight keeps nightHold active (no deadEnd 90s drop-out) and nightWorkStep skips wood-for-pick at night', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 1_000_000
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 16, y: 40, z: 16 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 1, cobblestone: 32 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false, pickLeft: 10, work: { sealed: false, walls: 4, roof: true } };
    died = false;
    known.portal = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    nightWorkStep = async () => ({ progress: false, stationaryOnly: false });
    act = async (m, p) => { testCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  const loop: any = { lastProgressAt: 0 }
  const r1 = await ctx.module.exports.loopNight(loop)
  assert.equal(r1, 'continue', '1st empty nightWorkStep must stay in nightHold (no W146/W147 1-step deadEnd drop-out)')
  assert.equal(calls.some(c => c.m === 'surface' || c.m === 'mine'), false, 'must never surface or mine logs at night')

  // Verify real nightWorkStep does NOT schedule wood-for-pick when sit.night is true (even unsealed with worn pick!)
  const nwCalls: Array<{ m: string; p: any }> = []
  const ctxNw = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 16, y: 40, z: 16 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 1, cobblestone: 32 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false, pickLeft: 10, work: { sealed: false, walls: 4, roof: true, floor: true } };
    died = false;
    known.portal = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    toSurface = async () => { testNwCalls.push({ m: 'toSurface', p: {} }); return true; };
    lumber = async () => { testNwCalls.push({ m: 'lumber', p: {} }); };
    act = async (m, p) => { testNwCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    module.exports = { nightWorkStep };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { testNwCalls: nwCalls }
  })
  await ctxNw.module.exports.nightWorkStep()
  assert.equal(nwCalls.some(c => c.m === 'toSurface' || c.m === 'lumber'), false,
    'nightWorkStep must NOT climb to surface for wood-for-pick at night')
})

test('W158-4: guards.rest() does NOT climb out underground at night when hp<10 and 0 food', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 6,
      food: 10,
      pos: { x: 20, y: 24, z: 20 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 1, cobblestone: 32 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => { testCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    module.exports = { rest };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.rest(16)
  assert.equal(calls.some(c => c.m === 'tunnel' || c.m === 'surface'), false,
    'guards.rest() must NOT climb to the night surface at hp=6 with 0 food')
})

test('W158-5a: answerThreat at hp=7 with 0 food and close zombie NEVER calls mine(stone_like) in combat', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 7,
      food: 12,
      pos: { x: 10, y: 40, z: 10 },
      armor: {},
      tactics: { threatLevel: 2 },
      inventory: { stone_sword: 1, stone_pickaxe: 1 }
    };
    sit = {
      surface: false, night: true, inWater: false, foes: 1, armed: true, verdict: 'уходить',
      first: { name: 'zombie', dist: 3, ranged: false },
      fight: { order: [{ name: 'zombie', dist: 3, ranged: false }] }
    };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'refuge') return { status: 'done', code: 'NO_FOOD', detail: { code: 'NO_FOOD', stopped: 'NO_FOOD' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.answerThreat('mob_attack', 'zombie')
  assert.equal(calls.some(c => c.m === 'mine'), false, 'must NEVER mine stone_like while a zombie is hitting us at hp=7')
  assert.equal(calls.some(c => c.m === 'flee'), true, 'must flee immediately when unsealed refuge fails on NO_FOOD with 0 food')
})

test('W158-5b: leaveWater underwater with 0 pickaxes does NOT spin bare-handed tunnel on stone/cobblestone', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 15,
      food: 20,
      pos: { x: 9, y: 47, z: -175 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { cobblestone: 16 }
    };
    sit = { surface: false, night: false, inWater: true, foes: 0 };
    died = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'refuge') return { status: 'interrupted', code: 'TACTICAL', detail: { code: 'IN_WATER' } };
      if (m === 'surface') return { status: 'interrupted', code: 'TACTICAL', detail: { out: false, note: 'всё ещё в воде' } };
      if (m === 'unstuck') { sit.inWater = false; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.leaveWater()
  assert.equal(calls.some(c => c.m === 'tunnel'), false, 'bare-handed underwater leaveWater must NOT call tunnel')
  assert.equal(calls.some(c => c.m === 'unstuck'), true, 'must run TACTICAL-immune unstuck underwater')
})

test('W158-6: toSurface returns false immediately when walkOwn stairs goto is interrupted by TACTICAL (no tunnel up under hits)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 14,
      food: 18,
      pos: { x: 10, y: 20, z: 10 },
      armor: {},
      tactics: { threatLevel: 2 },
      inventory: { stone_pickaxe: 1, cobblestone: 32 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 1 };
    stairEntrance = { dim: 'overworld', x: 10, y: 64, z: 10 };
    died = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'goto') return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'tactical' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, {
    env: { ND_OW_BURIAL_STEP: '1' },
    globals: { testCalls: calls }
  })

  const ok = await ctx.module.exports.toSurface(1)
  assert.equal(ok, false, 'walkOwn TACTICAL interrupt must abort toSurface immediately')
  assert.equal(calls.some(c => c.m === 'tunnel'), false, 'must NOT launch tunnel up 24 while under TACTICAL mob attack')
})

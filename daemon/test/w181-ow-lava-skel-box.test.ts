'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W181-1 (w180-l3 s2@32.4m: portal(cast) interrupted by lava damage at
//   (37,-50,-106), threat=4 -> leaveWater ran criticalAirUnderground
//   tunnel(up, 3) straight inside lava -> hp 16->0 DIED):
//   leaveWater MUST run escape_fire first when sit.inLava is true and NEVER
//   launch tunnel(up) while in lava or burning at threat>=3 without low oxygen!
// ============================================================================

test('W181-1: leaveWater in lava calls escape_fire first and never runs tunnel(up, 3) in lava', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 16, food: 18, oxygen: 20,
      pos: { x: 37, y: -50, z: -106 },
      inventory: { iron_pickaxe: 1, cobblestone: 64 },
      tactics: { threatLevel: 4 }
    };
    sit = {
      surface: false, night: false, inWater: true, inLava: true, onFire: true,
      foes: 0, work: { roof: true, sealed: false }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p) => {
      onAct(m, p);
      if (m === 'escape_fire') { sit.inLava = false; sit.inWater = false; sit.onFire = false; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater, resetUndergroundWaterState };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }) } })

  ctx.module.exports.resetUndergroundWaterState()
  const ok = await ctx.module.exports.leaveWater()
  assert.equal(ok, true)
  assert.equal(calls[0]?.m, 'escape_fire', `escape_fire must run FIRST when in lava; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'tunnel'), false, `must NEVER run tunnel(up) inside lava; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W181-2 (w180-l3 s1@20.6m: refuge started at hp=10 and returned NO_FOOD
//   pocket with hp 4->4 after taking -6 HP during refuge -> tunnelAwayBody
//   claimed "закрыт под землёй (хп 4)" -> shelter(enter):TACTICAL -> DIED):
//   refugeRun passes hpBefore to tunnelAway; when hp dropped during refuge
//   (hpAfter < hpBefore - 1), tunnelAwayBody MUST NOT treat cover as sealed!
// ============================================================================

test('W181-2: tunnelAwayBody does not treat pocket/box as sealed when refuge lost HP (10 -> 4)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 10, food: 13,
      pos: { x: 14, y: -11, z: -79 },
      inventory: { iron_pickaxe: 1, cobblestone: 55 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false,
      foes: 2, armed: true, work: { sealed: false },
      fight: { first: { name: 'zombie', dist: 4 }, order: [{ name: 'zombie', dist: 4 }] }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 2;
    act = async (m, p) => {
      onAct(m, p);
      if (m === 'refuge') {
        state.health = 4;
        return { status: 'done', detail: { code: 'NO_FOOD', how: 'pocket', stayed: true, hp0: 4, hp: 4 } };
      }
      if (m === 'tunnel') return { status: 'done', detail: { walked: 6 } };
      return { status: 'done', detail: {} };
    };
    module.exports = { refugeRun };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.refugeRun('под землёй без брони против 3 врагов, хп 10', { minHp: 18, maxSeconds: 60 })
  assert.equal(calls.some(c => c.m === 'shelter' && c.p?.mode === 'enter'), false, `must NOT claim sealedLowHp after hp 10->4 drop in refuge; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'tunnel'), `expected tunnel retreat instead of sealedLowHp shelter; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W181-3 (w180-l3 s4@14.3m: tunnel(east) stopped safely before rock hiding
//   Skeleton at 3.5 bl. "порода между нами есть ... свободно: west, north, south",
//   yet mobInTheWay dragged unshielded bot into open fight(30) -> hp 18->7->0):
//   When rock separates an unshielded bot from a Skeleton/ranged mob,
//   mobInTheWay MUST return false with 0 fight calls so caller rotates!
// ============================================================================

test('W181-3: mobInTheWay returns false with 0 fight when rock shields unshielded bot from Skeleton', async () => {
  const stopMsg = 'skeleton в 3.5 блоках впереди на 160,8,-96: порода между нами есть, но штрек идёт прямо на него и вскроет её'
  const acts: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 18, food: 20, offHand: null,
      pos: { x: 157, y: 6, z: -96 },
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 43 }
    };
    sit = {
      surface: false, night: true, inWater: false, inLava: false,
      foes: 1, armed: true, verdict: 'бить', work: { sealed: false },
      fight: { first: { name: 'skeleton', dist: 3.5, ranged: true }, order: [{ name: 'skeleton', dist: 3.5, ranged: true }] }
    };
    died = false;
    log = () => {};
    sense = async () => {};
    act = async (m) => { onAct(m); return { status: 'done', detail: {} }; };
    module.exports = { mobInTheWay };
  `, { globals: { onAct: (m: string) => acts.push(m) } })

  const handled = await ctx.module.exports.mobInTheWay({
    status: 'done',
    detail: { stopped: stopMsg, walked: 0, dug: 0, threat: { rockBetween: true, inPath: true } }
  })
  assert.equal(handled, false, 'must return false so iron/tunnel caller rotates to free direction')
  assert.deepEqual(acts, [], `must NOT launch open fight/refuge against Skeleton behind rock; acts=${JSON.stringify(acts)}`)
})

// ============================================================================
// W181-4 (w180-l3 s3@68.8m):
//   A) guards.ts rest(): inSealedBurrow is a function — calling it properly
//      prevents open-cave dawn-wait refugeRun("сижу, пока не сгорят") -> flees!
//   B) underground.ts toSurface(): canShaftStarve requires foes===0 so hp=1
//      doesn't pillar straight into a visible Skeleton!
// ============================================================================

test('W181-4: rest() calls inSealedBurrow() properly (flees when unsealed) and toSurface() blocks starve-pillar under foes', async () => {
  // Subcase A: rest() unsealed at daytime hp=1, food=0, foes=1 -> flees instead of dawn-wait refugeRun
  const restCalls: Array<{ m: string; p: any }> = []
  const rCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 0,
      pos: { x: 363, y: 15, z: -152 },
      inventory: { iron_pickaxe: 1, cobblestone: 22 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false,
      buried: false, foes: 1, work: { sealed: false },
      fight: { first: { name: 'skeleton', dist: 6, ranged: true }, order: [{ name: 'skeleton', dist: 6, ranged: true }] }
    };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    setRestIdleUntil = () => {};
    resetSealedBurrow();
    act = async (m, p) => {
      onAct(m, p);
      if (m === 'refuge') return { status: 'done', detail: { code: 'NO_FOOD', how: 'pocket', hp: 1 } };
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string, p: any) => restCalls.push({ m, p }) } })

  await rCtx.module.exports.rest(16)
  assert.equal(restCalls.some(c => c.m === 'refuge' && /рассвет/.test(String(c.p?.why || ''))), false,
    `unsealed rest() must NOT run dawn-wait refugeRun; calls=${JSON.stringify(restCalls)}`)
  assert.ok(restCalls.some(c => c.m === 'flee'), `unsealed rest() must flee; calls=${JSON.stringify(restCalls)}`)

  // Subcase B: toSurface() at daytime hp=1, food=0 with foes=1 does NOT tunnel(up) into visible Skeleton
  const surfCalls: Array<{ m: string; p: any }> = []
  const sCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 0,
      pos: { x: 363, y: 17, z: -152 },
      inventory: { iron_pickaxe: 1, cobbled_deepslate: 174 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, foes: 1 };
    stage = 'food';
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    spares = async () => {};
    act = async (m, p) => {
      onAct(m, p);
      if (m === 'surface') return { status: 'done', detail: { stopped: 'здоровья 1 — критически мало, дальше не лезу' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, { globals: { onAct: (m: string, p: any) => surfCalls.push({ m, p }) } })

  const ok = await sCtx.module.exports.toSurface(3)
  assert.equal(ok, false)
  assert.equal(surfCalls.some(c => c.m === 'tunnel' && c.p?.direction === 'up'), false,
    `must NOT starve-pillar up into visible foes at hp=1; calls=${JSON.stringify(surfCalls)}`)
})

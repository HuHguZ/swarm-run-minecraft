'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W191-1 (P0 #1 — w190-l3/slot-3@47.7m Zombie in cave at y=28..36):
//   A) Shielded ranged fight interrupted by TACTICAL with 0 swings (undefined)
//      sets rangedStallAt so the next answerThreat disengages instead of
//      re-launching a 2nd open fight into the cave ambush.
//   B) Shielded ranged fight with 1 whiffed swing (swings=1, landed=0) taking
//      -4 hp (20->16) underground with blocks immediately seals shelter(box).
//   C) Underground swelling-creeper flee(15) interrupted by TACTICAL with -4 hp
//      (16->12) immediately seals via TACTICAL-immune refuge(stayIn:true) once
//      sense() shows no swelling creeper, instead of chaining another flee.
// ============================================================================

test('W191-1: cave ranged TACTICAL-stall, 1-swing 0-hit damage box, and TACTICAL-interrupted creeper flee cover', async () => {
  // Subcase A: TACTICAL interrupt with undefined swings sets rangedStall -> 2nd call flees instead of fighting
  const callsA: Array<{ m: string; p: any }> = []
  let nowMsA = 1_000_000
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 18, armor: {}, offHand: { name: 'shield' },
      pos: { x: 202, y: 28, z: 2 },
      inventory: { stone_sword: 1, stone_pickaxe: 4, shield: 1, cobbled_deepslate: 120, cooked_porkchop: 5 }
    };
    sit = {
      surface: false, night: false, inWater: false, foes: 2, armed: true, verdict: 'бить',
      work: { sealed: false },
      first: { name: 'skeleton', dist: 8, ranged: true },
      fight: {
        first: { name: 'skeleton', dist: 8, ranged: true },
        order: [{ name: 'skeleton', dist: 8, ranged: true }, { name: 'zombie', dist: 6, ranged: false }]
      }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 1;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'fight') return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, {
    globals: { onAct: (m: string, p: any) => callsA.push({ m, p }) },
    require: (name: string) => /game-clock/.test(name)
      ? { now: () => nowMsA, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } }
      : undefined
  })

  await ctxA.module.exports.answerThreat('mob_attack')
  nowMsA += 2000
  await ctxA.module.exports.answerThreat('mob_attack')
  const fightsA = callsA.filter(c => c.m === 'fight')
  assert.equal(fightsA.length, 1, `TACTICAL 0-swing ranged fight must NOT re-enter fight on next tick; calls=${JSON.stringify(callsA)}`)
  assert.ok(callsA.some(c => c.m === 'flee'), `2nd tick after TACTICAL 0-swing stall must disengage via flee; calls=${JSON.stringify(callsA)}`)

  // Subcase B: 1 swing, 0 landed hits, hp 20->16 underground with blocks -> seals fast shelter(box)
  const callsB: Array<{ m: string; p: any }> = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 18, armor: {}, offHand: { name: 'shield' },
      pos: { x: 204, y: 31, z: 8 },
      inventory: { stone_sword: 1, stone_pickaxe: 4, shield: 1, cobbled_deepslate: 120, cooked_porkchop: 5 }
    };
    sit = {
      surface: false, night: false, inWater: false, foes: 2, armed: true, verdict: 'бить',
      work: { sealed: false },
      first: { name: 'skeleton', dist: 7, ranged: true },
      fight: {
        first: { name: 'skeleton', dist: 7, ranged: true },
        order: [{ name: 'skeleton', dist: 7, ranged: true }, { name: 'zombie', dist: 5, ranged: false }]
      }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 1;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'fight') {
        state.health = 16;
        return { status: 'interrupted', code: 'TACTICAL', detail: { swings: 1, landed: 0, kills: [] } };
      }
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }) } })

  await ctxB.module.exports.answerThreat('mob_attack')
  assert.ok(callsB.some(c => c.m === 'shelter' && c.p?.mode === 'box'),
    `1-swing 0-hit -4hp ranged fight underground must seal fast shelter(box); calls=${JSON.stringify(callsB)}`)

  // Subcase C: underground swelling-creeper flee interrupted by TACTICAL dropping hp 16->12 -> TACTICAL-immune refuge(stayIn:true)
  const callsC: Array<{ m: string; p: any }> = []
  const ctxC = campaignVm(`
    state = {
      dimension: 'overworld', health: 16, food: 16, armor: {},
      pos: { x: 205, y: 32, z: 9 },
      inventory: { stone_sword: 1, stone_pickaxe: 4, cobbled_deepslate: 120, cooked_porkchop: 5 }
    };
    sit = {
      surface: false, night: false, inWater: false, foes: 2, armed: true, verdict: 'бить',
      work: { sealed: false },
      first: { name: 'creeper', dist: 3.5, swelling: true },
      fight: {
        first: { name: 'creeper', dist: 3.5, swelling: true },
        order: [{ name: 'creeper', dist: 3.5, swelling: true }, { name: 'zombie', dist: 4, ranged: false }]
      }
    };
    died = false;
    fighting = false;
    log = () => {};
    let fled = false;
    sense = async () => {
      if (fled) {
        sit.first = { name: 'zombie', dist: 4, swelling: false };
        sit.fight.first = sit.first;
      }
    };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'flee') {
        fled = true;
        state.health = 12;
        return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' } };
      }
      if (m === 'refuge') {
        state.health = 18;
        return { status: 'done', detail: { stayed: true, how: 'box', box: { sealed: true }, hp: 18 } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsC.push({ m, p }) } })

  await ctxC.module.exports.answerThreat('mob_attack')
  assert.ok(callsC.some(c => c.m === 'refuge' && c.p?.stayIn === true),
    `TACTICAL-interrupted underground creeper flee dropping hp 16->12 must call refuge(stayIn:true); calls=${JSON.stringify(callsC)}`)
})

// ============================================================================
// W191-2 (P0 #2 — w190-l3/slot-4@47.0m drowned at y=32 with stone_pickaxe×5,
//   iron_pickaxe×1, roof=false, threatLevel=3):
//   A) When unstuck{} is interrupted by TACTICAL in a deep underwater cave
//      (y < 58) with stone/iron pickaxe, leaveWater() immediately runs
//      TACTICAL-immune refuge({ shore: true, maxSeconds: 8 }) to dig a wall
//      air pocket instead of burning remaining HP in surface/tunnel(up).
//   B) Control: shallow water (y=59) with wooden_pickaxe still preserves W186-1.
// ============================================================================

test('W191-2: leaveWater runs TACTICAL-immune refuge(shore) air pocket when unstuck is TACTICAL-aborted at deep y=32', async () => {
  // Subcase A: exact w190-l3/slot-4 at y=32, roof=false, fast pickaxes, unstuck aborted by TACTICAL
  const callsDeep: Array<{ m: string; p: any }> = []
  const ctxDeep = campaignVm(`
    resetUndergroundWaterState();
    state = {
      dimension: 'overworld', health: 13, food: 16, oxygen: 6,
      pos: { x: 173, y: 32, z: -110 },
      inventory: { stone_pickaxe: 5, iron_pickaxe: 1, cobblestone: 123 },
      tactics: { threatLevel: 3 }
    };
    sit = {
      surface: false, night: false, inWater: true, inLava: false, onFire: false, foes: 0,
      work: { roof: false, sealed: false }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'unstuck') return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' } };
      if (m === 'refuge' && p.shore) {
        sit.inWater = false;
        return { status: 'done', detail: { how: 'shore', code: 'OK', dry: false } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater };
  `, { globals: { onAct: (m: string, p: any) => callsDeep.push({ m, p }) } })

  const ok = await ctxDeep.module.exports.leaveWater()
  assert.equal(ok, true, 'leaveWater must succeed via refuge(shore) air pocket after TACTICAL-aborted unstuck')
  assert.equal(callsDeep[0]?.m, 'unstuck')
  assert.equal(callsDeep[1]?.m, 'refuge', `must immediately call TACTICAL-immune refuge(shore) after TACTICAL unstuck at y=32; calls=${JSON.stringify(callsDeep)}`)
  assert.equal(callsDeep[1]?.p?.shore, true)
  assert.equal(callsDeep.some(c => c.m === 'surface' || c.m === 'tunnel'), false,
    `must NOT fall through to TACTICAL-vulnerable surface/tunnel once refuge(shore) recovers air; calls=${JSON.stringify(callsDeep)}`)

  // Subcase B (control): shallow y=59 with wooden_pickaxe + TACTICAL unstuck does NOT call refuge(shore) before surface
  const callsShallow: Array<{ m: string; p: any }> = []
  const ctxShallow = campaignVm(`
    resetUndergroundWaterState();
    state = {
      dimension: 'overworld', health: 18, food: 18, oxygen: 6,
      pos: { x: 15, y: 59, z: 11 },
      inventory: { wooden_pickaxe: 1, dirt: 6 },
      tactics: { threatLevel: 3 }
    };
    sit = {
      surface: false, night: false, inWater: true, inLava: false, onFire: false, foes: 0,
      work: { roof: false, sealed: false }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'unstuck') return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      if (m === 'surface') { sit.inWater = false; sit.surface = true; return { status: 'done', detail: { out: true } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater };
  `, { globals: { onAct: (m: string, p: any) => callsShallow.push({ m, p }) } })

  await ctxShallow.module.exports.leaveWater()
  assert.equal(callsShallow.some(c => c.m === 'refuge'), false,
    `shallow y=59 with wooden_pickaxe must preserve W186-1 and skip refuge(shore); calls=${JSON.stringify(callsShallow)}`)
})

// ============================================================================
// W191-3 (P1 #3 — w190-l3/slot-2@46.7m Hoglin at y=47):
//   ne_burrow unsealed + boxAndDown refuge:CORNERED (hp 20->16) -> open
//   flee(10) killed bot via Hoglin knockback (hp 16->0).
//   A) Against Hoglin with blocks, loopNetherThreat seals fast shelter(box)
//      after boxAndDown fails instead of open flee(10).
//   B) If shelter(box) cannot seal on the slope at safe y>=42 with pickaxe,
//      loopNetherThreat digs a 2-deep 1x1 shelter(enter) (Hoglin 1.4x1.4
//      cannot fit) before falling back to flee!
// ============================================================================

test('W191-3: loopNetherThreat seals shelter(box) or 1x1 shelter(enter) against Hoglin after boxAndDown CORNERED instead of open flee', async () => {
  const runHoglinCase = async (boxSeals: boolean) => {
    const calls: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether', health: 20, food: 20, armor: {},
        pos: { x: 50, y: 47, z: -37 },
        tactics: { threatLevel: 3, active: true, action: 'LastStand' },
        inventory: { stone_pickaxe: 3, iron_pickaxe: 1, stone_sword: 1, netherrack: 56, cobblestone: 83, cooked_mutton: 5 },
        playPolicy: { mode: 'speedrun' }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 1, armed: true, pickLeft: 300,
        work: { sealed: false },
        fight: { order: [{ name: 'hoglin', dist: 6, ranged: false }] }
      };
      died = false;
      sense = async () => {};
      refresh = async () => {};
      readMemory = async () => {};
      log = () => {};
      boxAndDown = async () => {
        onAct('boxAndDown', {});
        state.health = 16;
        return false;
      };
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'ne_burrow') return { status: 'done', detail: { ok: false, sealed: false } };
        if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: boxSealsIn } };
        if (m === 'shelter' && p.mode === 'enter') return { status: 'done', detail: { sealed: true, depth: 2 } };
        return { status: 'done', detail: {} };
      };
      module.exports = { loopNetherThreat };
    `, {
      globals: {
        boxSealsIn: boxSeals,
        onAct: (m: string, p: any) => calls.push({ m, p })
      }
    })
    await ctx.module.exports.loopNetherThreat({
      fails: new Map(), failureKey: (k: string) => k, cooling: () => false,
      netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 20
    })
    return calls
  }

  // Subcase A: shelter(box) succeeds -> 0 flee calls!
  const callsBox = await runHoglinCase(true)
  assert.ok(callsBox.some(c => c.m === 'shelter' && c.p?.mode === 'box'),
    `Hoglin after boxAndDown CORNERED must try shelter(box); calls=${JSON.stringify(callsBox)}`)
  assert.equal(callsBox.some(c => c.m === 'flee'), false,
    `sealed shelter(box) against Hoglin must NOT fall into open flee; calls=${JSON.stringify(callsBox)}`)

  // Subcase B: shelter(box) unclosable -> 2-deep 1x1 shelter(enter) succeeds -> 0 flee calls!
  const callsPit = await runHoglinCase(false)
  assert.ok(callsPit.some(c => c.m === 'shelter' && c.p?.mode === 'enter' && c.p?.depth === 2),
    `when shelter(box) fails against Hoglin at y=47, must dig 1x1 shelter(enter, depth:2); calls=${JSON.stringify(callsPit)}`)
  assert.equal(callsPit.some(c => c.m === 'flee'), false,
    `sealed 1x1 pit against Hoglin must NOT fall into open flee; calls=${JSON.stringify(callsPit)}`)
})

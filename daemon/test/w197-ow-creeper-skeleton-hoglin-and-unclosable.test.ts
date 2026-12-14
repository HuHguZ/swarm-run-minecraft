'use strict'
// Wave 197 Overworld / danger / guards regression tests (pure behavioral, 0 source-regex):
// - W197-1: answerThreat & stageIron keep breaking distance when Creeper remains <=6 bl. after flee:TACTICAL (w196-l3/s4@22.2m)
// - W197-2: afterRefuge on CORNERED at hp<=7 vs unshielded Skeleton seals shelter(box) or flees instead of shelter(enter)/refuge (w196-l3/s3@26.7m)
// - W197-3: mobInTheWay in Nether against Hoglin re-seals shelter(box) instead of open flee(15) (w196-l25/s1@53.9m)
// - W197-4: rest() in Nether steps off an unclosable fire cell via goto(maxFallHp:0) when flee is a 0-move noop and skips repeat burrow/box on same cell (w196-l25/s2@15.1m)
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W197-1 (w196-l3/s4@22.2m Creeper 2 bl. after flee:TACTICAL -> tunnel -> DIED):
//   A) answerThreat() underground against Creeper: when flee(15) is interrupted
//      by TACTICAL at full HP and sense() still shows Creeper <=6 bl., it runs
//      a 2nd flee(15) instead of returning straight to tunnel()!
//   B) stageIron() refuses to launch tunnel() when Creeper is <=6 bl. away,
//      running flee(15) first!
// ============================================================================

test('W197-1: answerThreat continues fleeing when Creeper stays <=6 bl. after TACTICAL flee, and stageIron skips tunnel with Creeper <=6 bl.', async () => {
  // Part A: answerThreat()
  const callsA: string[] = []
  let fleeCount = 0
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 18,
      pos: { x: 252, y: 2, z: -84 },
      inventory: { stone_pickaxe: 2, stone_sword: 1, cobblestone: 64 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 1, armed: true, verdict: 'драться',
      first: { name: 'creeper', dist: 2.0, ranged: false, swelling: false },
      fight: {
        first: { name: 'creeper', dist: 2.0, ranged: false, swelling: false },
        order: [{ name: 'creeper', dist: 2.0, ranged: false, swelling: false }]
      }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {
      // After 1st TACTICAL flee, Creeper is STILL 3.5 bl. away!
      const n = getFleeN();
      if (n === 1) {
        sit.first.dist = 3.5;
        sit.fight.first.dist = 3.5;
        sit.fight.order[0].dist = 3.5;
      } else if (n >= 2) {
        sit.foes = 0;
        sit.first = {};
        sit.fight = { order: [] };
      }
    };
    act = async (m) => {
      onAct(m);
      if (m === 'flee') {
        onFlee();
        if (getFleeN() === 1) return { status: 'interrupted', code: 'TACTICAL', detail: {} };
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, {
    globals: {
      getFleeN: () => fleeCount,
      onFlee: () => { fleeCount++ },
      onAct: (m: string) => callsA.push(m)
    }
  })

  await ctxA.module.exports.answerThreat('mob_attack')
  assert.equal(callsA.filter(m => m === 'flee').length, 2, `must run 2nd flee when Creeper remains <=6 bl. after TACTICAL flee; calls=${JSON.stringify(callsA)}`)

  // Part B: stageIron() sees Creeper at 3.5 bl. before tunnel -> calls flee, NOT tunnel!
  const callsB: string[] = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 18,
      pos: { x: 252, y: 2, z: -84 },
      inventory: { stone_pickaxe: 2, stone_sword: 1, cobblestone: 64, crafting_table: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 1, pickLeft: 120,
      first: { name: 'creeper', dist: 3.5, ranged: false },
      fight: { first: { name: 'creeper', dist: 3.5, ranged: false }, order: [{ name: 'creeper', dist: 3.5, ranged: false }] }
    };
    known.portal = null;
    died = false; strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    descend = async () => true;
    spares = async () => {};
    smeltAll = async () => {};
    spendIron = async () => {};
    mineSeenAll = async () => 0;
    recoverGuard = async () => {};
    act = async (m) => {
      onAct(m);
      if (m === 'flee' || m === 'tunnel') {
        sit.foes = 0; sit.first = {}; sit.fight = { order: [] };
        strategyInterrupted = true;
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { runIron: stageRun('iron') };
  `, { globals: { onAct: (m: string) => callsB.push(m) } })

  await ctxB.module.exports.runIron(true)
  assert.equal(callsB.includes('flee'), true, `stageIron must flee when Creeper is <=6 bl.; calls=${JSON.stringify(callsB)}`)
  assert.equal(callsB.includes('tunnel'), false, `stageIron must NOT start tunnel with Creeper 3.5 bl. away; calls=${JSON.stringify(callsB)}`)
})

// ============================================================================
// W197-2 (w196-l3/s3@26.7m Skeleton CORNERED hp=7->3 -> shelter(enter) reflex -> refuge DIED):
//   A) CORNERED at hp=3 vs 1 unshielded Skeleton with >=6 blocks -> fast shelter(box),
//      NO shelter(enter), NO 2nd refuge!
//   B) CORNERED at hp=3 vs 1 unshielded Skeleton with 0 blocks -> immediate flee(20),
//      NO shelter(enter), NO boxAndDown/refuge!
// ============================================================================

test('W197-2: afterRefuge on CORNERED at hp<=7 vs unshielded Skeleton seals shelter(box) or flees without shelter(enter)/refuge', async () => {
  const runCase = async (blocks: number) => {
    const calls: Array<{ m: string; p: any }> = []
    let burrowMarked = false
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 7, food: 16,
        pos: { x: 81, y: 20, z: -45 },
        inventory: { stone_pickaxe: 2, cobblestone: blocksIn },
        playPolicy: { mode: 'speedrun' }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
        foes: 1, armed: true, verdict: 'уходить',
        first: { name: 'skeleton', dist: 8, ranged: true },
        fight: { first: { name: 'skeleton', dist: 8, ranged: true }, order: [{ name: 'skeleton', dist: 8, ranged: true }] }
      };
      died = false; fighting = false;
      log = () => {};
      sense = async () => {};
      tunnelAway = async () => false;
      markSealedBurrow = () => { onBurrow(); };
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'refuge') {
          state.health = 3;
          return { status: 'interrupted', code: 'TACTICAL', detail: { code: 'CORNERED', how: 'укрыться не вышло', hp: 3 } };
        }
        if (m === 'shelter' && p.mode === 'box') {
          return { status: 'done', detail: { sealed: true } };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { refugeRun };
    `, {
      globals: {
        blocksIn: blocks,
        onAct: (m: string, p: any) => calls.push({ m, p }),
        onBurrow: () => { burrowMarked = true }
      }
    })

    await ctx.module.exports.refugeRun('мало хп (7), врагов 2', { minHp: 16, maxSeconds: 60, stayIn: true })
    return { calls, burrowMarked }
  }

  // Part A: >=6 blocks -> fast shelter(box), NO shelter(enter), NO 2nd refuge!
  const withBlocks = await runCase(64)
  assert.ok(withBlocks.calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `must seal shelter(box); calls=${JSON.stringify(withBlocks.calls)}`)
  assert.equal(withBlocks.calls.some(c => c.m === 'shelter' && c.p?.mode === 'enter'), false, `must NOT dig shelter(enter) under Skeleton at hp=3; calls=${JSON.stringify(withBlocks.calls)}`)
  assert.equal(withBlocks.calls.filter(c => c.m === 'refuge').length, 1, `must NOT call a 2nd refuge; calls=${JSON.stringify(withBlocks.calls)}`)
  assert.equal(withBlocks.burrowMarked, true)

  // Part B: 0 blocks -> immediate flee(20), NO shelter(enter), NO 2nd refuge!
  const noBlocks = await runCase(0)
  assert.ok(noBlocks.calls.some(c => c.m === 'flee'), `must flee when 0 blocks vs unshielded Skeleton at hp=3; calls=${JSON.stringify(noBlocks.calls)}`)
  assert.equal(noBlocks.calls.some(c => c.m === 'shelter' && c.p?.mode === 'enter'), false, `must NOT dig shelter(enter); calls=${JSON.stringify(noBlocks.calls)}`)
  assert.equal(noBlocks.calls.filter(c => c.m === 'refuge').length, 1, `must NOT call a 2nd refuge; calls=${JSON.stringify(noBlocks.calls)}`)
})

// ============================================================================
// W197-3 (w196-l25/s1@53.9m Hoglin 8 bl. outside shelter(enter) in Nether):
//   mobInTheWay() on dig_down stop "hoglin в 8 бл. ... закрыться не вышло"
//   in Nether with foes=0 MUST re-seal shelter(box) instead of open flee(15)!
// ============================================================================

test('W197-3: mobInTheWay in Nether against Hoglin re-seals shelter(box) instead of running open flee(15)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let burrowMarked = false
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20,
      pos: { x: -117, y: 51, z: 45 },
      inventory: { netherrack: 178, stone_pickaxe: 4, iron_sword: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 0, work: { sealed: false, walls: 3, roof: true, floor: true }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    inSealedBurrow = () => false;
    markSealedBurrow = () => { onBurrow(); };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { mobInTheWay };
  `, {
    globals: {
      onAct: (m: string, p: any) => calls.push({ m, p }),
      onBurrow: () => { burrowMarked = true }
    }
  })

  const stopped = 'hoglin в 8 бл. на моём уровне, дойдёт до меня за 12 шаг. — закрыться не вышло (между нами нет ни одной открытой клетки)'
  const handled = await ctx.module.exports.mobInTheWay({ detail: { stopped } })
  assert.equal(handled, true)
  assert.equal(calls.some(c => c.m === 'flee'), false, `must NEVER flee out of Nether pocket into Hoglin; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `must re-seal pocket with shelter(box); calls=${JSON.stringify(calls)}`)
  assert.equal(burrowMarked, true)
})

// ============================================================================
// W197-4 (w196-l25/s2@15.1m fire on unclosable (12,64,64) -> 0-move flee ->
//   repeated ne_burrow + shelter(box) on same cell -> DIED):
//   1st rest(): ne_burrow fails ("потолок открыт") + shelter(box) fails
//     ("клетка не закрывается") + flee moves 0 bl. (foes=0) -> steps 5 bl. off
//     the unclosable cell via goto(descent:false, maxFallHp:0)!
//   2nd rest() on same cell within 15s: skips repeating ne_burrow & shelter(box)!
// ============================================================================

test('W197-4: rest() in Nether steps off unclosable fire cell via goto(maxFallHp:0) when flee is 0-move and skips repeat burrow/box', async () => {
  const calls1: Array<{ m: string; p: any }> = []
  const calls2: Array<{ m: string; p: any }> = []
  let activeCalls = calls1
  let nowMs = 900_000
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 2, food: 20, fireResistance: false, onFire: true,
      pos: { x: 12, y: 64, z: 64 },
      inventory: { iron_pickaxe: 1, netherrack: 69, cooked_mutton: 4 },
      tactics: { threatLevel: 2, state: { fireResistance: false } },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: true, night: false, inWater: false, inLava: false, onFire: true, buried: false,
      foes: 0, work: { sealed: false }
    };
    known.netherPortal = { x: 0, y: 70, z: 0 };
    died = false; resting = false; fighting = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    setRestIdleUntil = () => {};
    recentDryEscapeFire = () => true;
    inSealedBurrow = () => false;
    refugeRun = async () => { onAct('refugeRun', {}); return { status: 'done', detail: {} }; };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: false, why: 'потолок открыт' } };
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: false, stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } };
      if (m === 'flee') return { status: 'done', detail: {} }; // 0-block noop (foes=0)
      if (m === 'goto') return { status: 'done', detail: {} };
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, {
    globals: { onAct: (m: string, p: any) => activeCalls.push({ m, p }) },
    require: (name: string) => /game-clock/.test(name)
      ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } }
      : undefined
  })

  // Call 1: fails ne_burrow + shelter(box) + 0-move flee -> MUST step off cell via safe goto(descent:false, maxFallHp:0)!
  await ctx.module.exports.rest(16)
  const stepOff1 = calls1.find(c => c.m === 'goto' && c.p?.descent === false && c.p?.maxFallHp === 0)
  assert.ok(stepOff1, `must step off unclosable cell via goto(descent:false, maxFallHp:0) after 0-move flee; calls=${JSON.stringify(calls1)}`)
  assert.equal(calls1.some(c => c.m === 'refugeRun'), false, `must NOT fall into open refugeRun on unclosable cell; calls=${JSON.stringify(calls1)}`)

  // Call 2: still on (12,64,64) 500ms later -> MUST NOT repeat ne_burrow or shelter(box) on same unclosable cell!
  activeCalls = calls2
  nowMs += 500
  await ctx.module.exports.rest(16)
  assert.equal(calls2.some(c => c.m === 'ne_burrow'), false, `must NOT repeat ne_burrow on same unclosable cell within 15s; calls=${JSON.stringify(calls2)}`)
  assert.equal(calls2.some(c => c.m === 'shelter'), false, `must NOT repeat shelter(box) on same unclosable cell within 15s; calls=${JSON.stringify(calls2)}`)
  assert.ok(calls2.some(c => c.m === 'goto' && c.p?.maxFallHp === 0), `must keep trying to step off unclosable cell; calls=${JSON.stringify(calls2)}`)
})

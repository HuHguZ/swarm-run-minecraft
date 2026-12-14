'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W184-1 (w183-l3 s3@43.6m: at hp=5 with Zombie in melee + Skeleton and 434
//   cobblestone, rest() called shelter(enter, depth:2) which stood still
//   digging cobblestone -> DIED mid-dig; also 0 pickaxes cannot dig stone):
//   At hp<=8 under a ranged foe without shield, when a melee foe is <=5 bl.
//   OR pickaxes===0, rest() MUST use fast shelter(box) (if blocks>=6) or
//   flee(15) — NEVER slow shelter(enter, depth:2)!
// ============================================================================

test('W184-1: rest() at hp=5 with melee Zombie or 0 pickaxes uses shelter(box)/flee instead of shelter(enter,2)', async () => {
  const runCase = async ({ picks, blocks, foes }: { picks: number; blocks: number; foes: Array<{ name: string; dist: number; ranged: boolean }> }) => {
    const calls: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 5, food: 15, offHand: null,
        pos: { x: 382, y: 12, z: -320 },
        inventory: { ...(picksIn > 0 ? { stone_pickaxe: picksIn } : {}), ...(blocksIn > 0 ? { cobblestone: blocksIn } : {}) },
        playPolicy: { mode: 'speedrun' }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false, buried: false,
        foes: foesIn.length, pickLeft: picksIn > 0 ? 189 : 0,
        fight: { first: foesIn[0], order: foesIn }
      };
      died = false;
      resting = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      setRestIdleUntil = () => {};
      act = async (m, p) => {
        onCall(m, p);
        if (m === 'shelter' && p?.mode === 'box') return { status: 'done', detail: { sealed: true } };
        if (m === 'refuge') return { status: 'done', detail: { code: 'NO_FOOD', how: 'box', stayed: true, hp: 5, box: { sealed: true } } };
        return { status: 'done', detail: {} };
      };
      module.exports = { rest };
    `, { globals: { picksIn: picks, blocksIn: blocks, foesIn: foes, onCall: (m: string, p: any) => calls.push({ m, p }) } })

    await ctx.module.exports.rest(16)
    return calls
  }

  // Subcase A: close melee Zombie (3.2 bl.) + Skeleton (8 bl.), carrying 2 stone picks & 434 cobble -> FIRST action is fast box, NOT enter(2)!
  const melee = await runCase({
    picks: 2, blocks: 434,
    foes: [{ name: 'zombie', dist: 3.2, ranged: false }, { name: 'skeleton', dist: 8, ranged: true }]
  })
  assert.equal(melee[0]?.m, 'shelter', `first action must be fast shelter(box); calls=${JSON.stringify(melee)}`)
  assert.equal(melee[0]?.p?.mode, 'box', `must build fast box FIRST under melee Zombie, NOT dig enter(2); calls=${JSON.stringify(melee)}`)

  // Subcase B: 0 pickaxes + Skeleton + 64 cobble -> FIRST action is fast box, NOT enter(2)!
  const noPick = await runCase({
    picks: 0, blocks: 64,
    foes: [{ name: 'skeleton', dist: 8, ranged: true }]
  })
  assert.equal(noPick[0]?.m, 'shelter')
  assert.equal(noPick[0]?.p?.mode, 'box', `must build fast box FIRST with 0 pickaxes; calls=${JSON.stringify(noPick)}`)

  // Subcase C: 0 pickaxes + 0 blocks + melee Zombie + Skeleton -> FIRST action is flee(15), NOT enter(2)!
  const bare = await runCase({
    picks: 0, blocks: 0,
    foes: [{ name: 'zombie', dist: 3.2, ranged: false }, { name: 'skeleton', dist: 8, ranged: true }]
  })
  assert.equal(bare[0]?.m, 'flee', `first action must be flee(15) with 0 picks and 0 blocks; calls=${JSON.stringify(bare)}`)
  assert.equal(bare.some(c => c.m === 'shelter' && c.p?.mode === 'enter'), false)
})

// ============================================================================
// W184-2 (w183-l3 s2@11.1m Drowned in flooded iron cave):
//   A) answerThreat flees from Drowned (never melee-chases into water).
//   B) fightOrLeave after "ни одного удара за 7 с, а потерял 5 хп — бросил бой"
//      at hp=15 flees immediately instead of standing in refugeRun on ledge.
// ============================================================================

test('W184-2: answerThreat flees from underground Drowned and fightOrLeave flees on no-hit bail at hp=15', async () => {
  // Subcase A: answerThreat with Drowned at 6 bl. underground -> flee, 0 fight
  const aCalls: string[] = []
  const aCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 76, y: 26, z: 28 },
      inventory: { stone_sword: 1, stone_pickaxe: 2 }
    };
    sit = {
      surface: false, night: true, inWater: false, inLava: false,
      foes: 2, armed: true, verdict: 'бить',
      fight: {
        first: { name: 'zombie', dist: 4.7, ranged: false },
        order: [{ name: 'zombie', dist: 4.7, ranged: false }, { name: 'drowned', dist: 6, ranged: false }]
      }
    };
    died = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 1;
    act = async (m) => { onCall(m); return { status: 'done', detail: {} }; };
    module.exports = { answerThreat };
  `, { globals: { onCall: (m: string) => aCalls.push(m) } })

  await aCtx.module.exports.answerThreat()
  assert.ok(aCalls.includes('flee'), `answerThreat must flee when underground Drowned <=10 bl.; calls=${JSON.stringify(aCalls)}`)
  assert.equal(aCalls.includes('fight'), false, `must NEVER melee-fight near Drowned; calls=${JSON.stringify(aCalls)}`)

  // Subcase B: fightOrLeave bailed with 0 hits at hp=15 -> flee(20), 0 refuge
  const fCalls: string[] = []
  const fCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 15, food: 20,
      pos: { x: 73, y: 25, z: 29 },
      inventory: { stone_sword: 1, cooked_mutton: 2 }
    };
    sit = { surface: false, inWater: false, inLava: false, foes: 1, armed: true };
    died = false;
    log = () => {};
    sense = async () => {};
    act = async (m) => {
      onCall(m);
      if (m === 'fight') return { status: 'done', detail: { swings: 0, kills: [], stopped: 'ни одного удара за 7 с, а потерял 5 хп — бросил бой' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { fightOrLeave };
  `, { globals: { onCall: (m: string) => fCalls.push(m) } })

  await fCtx.module.exports.fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: 7 })
  assert.deepEqual(fCalls, ['fight', 'flee'], `no-hit bail at hp=15 must flee instead of refugeRun; calls=${JSON.stringify(fCalls)}`)
})

// ============================================================================
// W184-3 (w183-l3 s2@11.1m: dig_down stopped on "вода у 77,25,25" -> descend
//   still called lookIron -> mine(iron_ore) walked onto flooded cave edge):
//   descend() MUST skip lookIron when dig_down stops on water and tunnel away!
// ============================================================================

test('W184-3: descend skips lookIron when dig_down stops on water and tunnels away instead', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 77, y: 26, z: 26 },
      inventory: { stone_pickaxe: 2, cobblestone: 40, torch: 7 }
    };
    sit = { surface: false, night: true, inWater: false, inLava: false, foes: 0, pickLeft: 180 };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    recoverGuard = async () => {};
    spares = async () => {};
    torches = async () => {};
    mobInTheWay = async () => false;
    act = async (m, p) => {
      onCall(m);
      if (m === 'dig_down') return { status: 'done', detail: { dug: 0, steps: 0, stopped: 'вода у 77,25,25 — дальше не копаю' } };
      if (m === 'tunnel') { state.pos.y = 14; return { status: 'done', detail: { walked: 12, dug: 24 } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { descend };
  `, { globals: { onCall: (m: string) => calls.push(m) } })

  await ctx.module.exports.descend(16, { oreRemaining: () => 5, ironLook: () => 5 })
  assert.equal(calls.includes('mine'), false, `must skip lookIron mine(iron_ore) after dig_down stops on water; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.includes('tunnel'), `must immediately tunnel away from underground water; calls=${JSON.stringify(calls)}`)
})

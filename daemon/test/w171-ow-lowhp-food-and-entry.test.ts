'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'
import * as gameClock from '../src/game-clock'

// ============================================================================
// W171-1a (w170-l3-fullrun s1@83m):
//   At critical HP (<=4) with active tactical threatLevel>=2 (Skeleton!),
//   foodRun() must NOT launch a 64-bl. open walkAway/goto march — it defers
//   immediately ('low-hp-threat'). When calm (threatLevel=0, foes=0) at hp<=4,
//   walkAway is capped to a single cautious <=16-bl. step (vs 64 bl. at hp=16).
// ============================================================================

test('W171-1a: foodRun defers at hp<=4 under tactical threat and caps calm hp<=4 walkAway to <=16 bl.', async () => {
  const runFood = async ({ hp, threatLevel, food = 16 }: { hp: number; threatLevel: number; food?: number }) => {
    const walks: number[] = []
    const acts: Array<{ method: string; params: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: hpIn, food: foodIn,
        pos: { x: 86, y: 63, z: 20 },
        inventory: { stone_sword: 1, iron_pickaxe: 1, cobblestone: 40 },
        playPolicy: { mode: 'speedrun' },
        tactics: { threatLevel: threatIn }
      };
      sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
      known.portal = { x: 26, y: 64, z: 14 };
      died = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      cook = async () => {};
      makeBed = async () => {};
      unclutter = async () => {};
      nightGuard = async () => {};
      recoverGuard = async () => {};
      toSurface = async () => true;
      walkAway = async (dist) => { onWalk(dist); return { status: 'done', detail: {} }; };
      act = async (method, params = {}) => {
        onAct(method, params);
        if (method === 'observe') return { status: 'done', detail: { entities: [], blocks: [] } };
        return { status: 'done', detail: {} };
      };
      module.exports = { foodRun };
    `, {
      env: { ND_OW_PREP_NEAR: '1' },
      globals: {
        hpIn: hp, threatIn: threatLevel, foodIn: food,
        onWalk: (d: number) => walks.push(d),
        onAct: (method: string, params: any) => acts.push({ method, params })
      }
    })
    const res = await ctx.module.exports.foodRun()
    return { res, walks, acts }
  }

  // Exact S1@83m snapshot: hp=2, food=16, threatLevel=3 -> MUST defer without walking!
  const underThreat = await runFood({ hp: 2, threatLevel: 3 })
  assert.equal(underThreat.res, 'low-hp-threat')
  assert.deepEqual(underThreat.walks, [], 'must NOT launch walkAway at hp=2 under threatLevel=3')

  // Calm hp=2, food=16 -> capped to 1 cautious 16-bl. step (NOT 64 bl.!)
  const calmCrit = await runFood({ hp: 2, threatLevel: 0 })
  assert.equal(calmCrit.walks.length, 1, `expected at most 1 cautious step at hp=2, got ${JSON.stringify(calmCrit.walks)}`)
  assert.ok(calmCrit.walks[0] <= 16, `walk distance at hp=2 must be <=16, got ${calmCrit.walks[0]}`)

  // Contrast: healthy starving (hp=10, threatLevel=0) still walks normal 64 bl.
  const healthySearch = await runFood({ hp: 10, threatLevel: 0 })
  assert.ok(healthySearch.walks.some(d => d >= 48), `expected normal >=48 bl. search at hp=10, got ${JSON.stringify(healthySearch.walks)}`)
})

// ============================================================================
// W171-1b (w170-l3-fullrun s1@80..83m):
//   In danger.ts answerThreat(), a shielded ranged fight that lands 0 swings
//   and 0 kills against an unreachable Skeleton must disengage via flee
//   (immediately if hp<=10, or on the next call at the same spot within 60s)
//   instead of repeating 4 minutes of 0-swing fights until hp=2 & shield breaks!
// ============================================================================

test('W171-1b: answerThreat disengages via flee after 0-swing shielded ranged stall instead of looping 4x', async () => {
  const clock = { t: 100000 }
  const calls: string[] = []
  let hp = 17
  let nextSwings = 0
  let nextHpAfter = 10

  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 17, food: 17, pos: { x: 95, y: 63, z: 21 },
      inventory: { stone_sword: 1, cobblestone: 64 }, offHand: { item: 'shield', count: 1 }, armor: {},
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: true, night: false, inWater: false, foes: 1, armed: true, verdict: 'бить',
      first: { name: 'skeleton', dist: 12, ranged: true },
      fight: { first: { name: 'skeleton', dist: 12, ranged: true }, order: [{ name: 'skeleton', dist: 12, ranged: true }], expectedDamage: 4 }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    eatTo = async () => {};
    refugeRun = async () => { onCall('refugeRun'); return { status: 'done', detail: {} }; };
    fightOrLeave = async (opts) => {
      onCall('fight:' + (opts && opts.shield));
      const step = nextFight();
      state.health = step.hpAfter;
      return { status: 'done', detail: { swings: step.swings, kills: step.kills || [] } };
    };
    act = async (method) => { onCall('act:' + method); return { status: 'done', detail: {} }; };
    module.exports = { answerThreat, state };
  `, {
    globals: {
      onCall: (s: string) => calls.push(s),
      nextFight: () => ({ swings: nextSwings, hpAfter: nextHpAfter, kills: [] })
    },
    require: id => id.endsWith('/game-clock') ? { ...gameClock, now: () => clock.t } : undefined
  })

  // Case 1: 0 swings and HP drops 17 -> 10 (exact S1@80m) -> MUST immediately flee after the stalled fight!
  ctx.module.exports.state.health = hp
  await ctx.module.exports.answerThreat()
  assert.deepEqual(calls, ['fight:always', 'act:flee'])

  // Case 2: 0 swings at hp=15 (doesn't drop <=10) -> 1st call records stall, 2nd call within 60s at same spot flees immediately!
  calls.length = 0
  clock.t += 90000
  ctx.module.exports.state.health = 18
  nextSwings = 0
  nextHpAfter = 15
  await ctx.module.exports.answerThreat()
  assert.deepEqual(calls, ['fight:always'])
  clock.t += 10000
  await ctx.module.exports.answerThreat()
  assert.deepEqual(calls, ['fight:always', 'act:flee'])

  // Contrast: real fight with swings=4 does NOT trigger flee!
  calls.length = 0
  clock.t += 90000
  ctx.module.exports.state.health = 18
  nextSwings = 4
  nextHpAfter = 14
  await ctx.module.exports.answerThreat()
  assert.deepEqual(calls, ['fight:always'])
})

// ============================================================================
// W171-2 (w170-l3-fullrun s1@21..23m):
//   When ensurePreNetherKit() carries iron_ingot×1 + raw_iron×2 (3 iron total)
//   and the first smeltAll fails on an obstructed portal-shore cell, it steps
//   4 bl. aside (goto surface:strict) and retries smeltAll once so iron_pickaxe
//   crafts cleanly before entering the Nether!
// ============================================================================

test('W171-2: ensurePreNetherKit steps 4 bl. aside and retries iron smelt once when obstructed at portal rim', async () => {
  const events: string[] = []
  let smeltTries = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 19, pos: { x: 28, y: 63, z: 15 },
      inventory: {
        iron_ingot: 1, raw_iron: 2, cobblestone: 44, coal: 2,
        crafting_table: 1, stick: 7, oak_log: 4, stone_pickaxe: 3
      },
      offHand: null, playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: true, night: false, inWater: false, foes: 0 };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensureTable = async () => true;
    lumber = async () => {};
    sticks = async () => {};
    smeltAll = async (raw, out, opts) => {
      const attempt = onSmelt();
      if (attempt >= 2) {
        state.inventory.raw_iron = 0;
        state.inventory.iron_ingot = 3;
      }
      return attempt >= 2;
    };
    craft = async (item) => {
      onEvent('craft:' + item);
      if (item === 'iron_pickaxe' && state.inventory.iron_ingot >= 3) {
        state.inventory.iron_ingot -= 3;
        state.inventory.iron_pickaxe = 1;
        return true;
      }
      return false;
    };
    act = async (method, params = {}) => {
      onEvent(method + ':' + (params.x ?? '') + ',' + (params.z ?? ''));
      if (method === 'goto') {
        state.pos = { x: params.x, y: 63, z: params.z };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { ensurePreNetherKit, state };
  `, {
    globals: {
      onEvent: (e: string) => events.push(e),
      onSmelt: () => { smeltTries++; events.push('smelt:' + smeltTries); return smeltTries }
    }
  })

  await ctx.module.exports.ensurePreNetherKit()
  assert.equal(smeltTries, 2, 'must retry smeltAll once after stepping aside')
  assert.ok(events.includes('goto:32,19'), `must step 4 bl. aside before 2nd smelt; events=${JSON.stringify(events)}`)
  assert.ok(events.includes('craft:iron_pickaxe'), 'must craft iron_pickaxe once iron_ingot reaches 3')
  assert.equal(ctx.module.exports.state.inventory.iron_pickaxe, 1)
})

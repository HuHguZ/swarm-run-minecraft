'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W188-1 (P1 #2 — w187-l3 s1@23.9m Zombie at (35,16,33), hp=1, NO_FOOD: карман):
//   When refugeRun seals a 1-HP bot in an underground pocket/box (0 damage taken
//   during refuge, stayed:true), tunnelAwayBody MUST keep the sealed pocket
//   intact (markSealedBurrow + wait(8) + return true) instead of calling
//   shelter(enter, depth:2) -> reflex TACTICAL -> afterRefuge -> flee(20) into Zombie!
// ============================================================================

test('W188-1: refugeRun/tunnelAway keeps sealed pocket intact at hp=1 instead of shelter(enter)->flee into Zombie', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    resetSealedBurrow();
    state = {
      dimension: 'overworld', health: 1, food: 12,
      pos: { x: 35, y: 16, z: 33 },
      inventory: { stone_pickaxe: 2, cobblestone: 53, stone_sword: 1 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false,
      foes: 1, armed: true, work: { sealed: true },
      fight: { first: { name: 'zombie', dist: 3.5 }, order: [{ name: 'zombie', dist: 3.5 }] }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 1;
    act = async (m, p = {}) => {
      onCall(m, p);
      if (m === 'refuge') {
        return {
          status: 'done',
          detail: { code: 'NO_FOOD', how: 'карман', stayed: true, hp0: 1, hp: 1 }
        };
      }
      if (m === 'wait') return { status: 'done', detail: {} };
      return { status: 'done', detail: {} };
    };
    module.exports = { refugeRun, inSealedBurrow };
  `, { globals: { onCall: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.refugeRun('после боя рядом zombie, хп 1', { minHp: 20, maxSeconds: 120 })
  assert.equal(calls.some(c => c.m === 'shelter'), false, `must NOT dig shelter(enter) from sealed pocket at hp=1; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'flee'), false, `must NOT fall through to flee(20) into Zombie at hp=1; calls=${JSON.stringify(calls)}`)
  assert.equal(ctx.module.exports.inSealedBurrow(), true, 'pocket must be marked sealed')
})

// ============================================================================
// W188-2 (P1 #1a — w187-l3 s3@88m: 7/10 obsidian cast + 6 obsidian in bag +
//   diamond_pickaxe + flint_and_steel -> abandoned frame into 110m WATCHDOG):
//   When partial cast + carried obsidian >= 10 with a diamond/netherite pickaxe
//   and lighter, deepCast harvests the remaining obsidian from the poured frame
//   and immediately builds & lights the portal on the spot!
// ============================================================================

test('W188-2: deepCast finishes 7/10 partial cast via mine(obsidian) + portal(build) when carrying 6 obsidian and diamond_pickaxe', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let kitPrepared = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 5,
      pos: { x: 620, y: -54, z: -21 },
      inventory: {
        obsidian: 6, diamond_pickaxe: 1, flint_and_steel: 1,
        water_bucket: 1, bucket: 1, stone_pickaxe: 2, cobbled_deepslate: 200
      }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, pickLeft: 1200 };
    died = false;
    strategyInterrupted = false;
    known.portal = null;
    setDeepLava({ x: 620, y: -55, z: -21 });
    deepCast._dryRuns = 0;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    ensurePreNetherKit = async () => { onKit(); };
    castForKit = async () => ({
      status: 'done',
      detail: {
        stopped: 'лава кончилась: зачерпнуть не вышло',
        cast: [1, 2, 3, 4, 5, 6, 7]
      }
    });
    act = async (m, p = {}) => {
      onCall(m, p);
      if (m === 'mine' && p.block === 'obsidian') {
        state.inventory.obsidian += p.count;
        return { status: 'done', detail: { dug: p.count } };
      }
      if (m === 'portal' && p.mode === 'build') {
        known.portal = { x: 620, y: -54, z: -21 };
        return { status: 'done', detail: { lit: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast, getPortal: () => known.portal };
  `, {
    globals: {
      onCall: (m: string, p: any) => calls.push({ m, p }),
      onKit: () => { kitPrepared++ }
    }
  })

  await ctx.module.exports.deepCast()
  const mineObs = calls.find(c => c.m === 'mine' && c.p?.block === 'obsidian')
  assert.ok(mineObs, `must mine remaining obsidian from poured 7/10 frame; calls=${JSON.stringify(calls)}`)
  assert.equal(mineObs.p.count, 4, 'must mine exact deficit (10 - 6 = 4) obsidian blocks')
  assert.ok(calls.some(c => c.m === 'portal' && c.p?.mode === 'build'), 'must build and light portal immediately')
  assert.ok(ctx.module.exports.getPortal(), 'portal must be lit and remembered')
  assert.equal(kitPrepared, 1, 'must run ensurePreNetherKit once portal is lit')
})

// ============================================================================
// W188-3 (P1 #1b — w187-l3 s3@104..109m ocean-island starvation deadlock):
//   A) When starving on daytime surface with visible hay_block (0 animals),
//      foodRun harvests hay_block -> crafts wheat & bread -> eats!
//   B) When starving on an ocean island with >=2 sameSpot stalls, foodRun
//      escapes inland via awayFromWater(48, { shore: true }) instead of
//      repeating walkAway(64, pi/2) straight into the ocean!
// ============================================================================

test('W188-3: foodRun harvests visible surface hay_block/crops when starving, and breaks ocean-island stalls via awayFromWater', async () => {
  // Subcase A: visible hay_block on daytime surface when 0 animals
  {
    const calls: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 1, food: 0,
        pos: { x: 640, y: 63, z: 12 },
        playPolicy: { mode: 'speedrun' },
        inventory: { stone_sword: 1, crafting_table: 1 }
      };
      sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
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
      craft = async (item, count = 1) => {
        onCall('craft', { item, count });
        if (item === 'wheat') { state.inventory.hay_block = 0; state.inventory.wheat = (state.inventory.wheat || 0) + count; }
        if (item === 'bread') { state.inventory.wheat = 0; state.inventory.bread = (state.inventory.bread || 0) + count; }
        return true;
      };
      act = async (m, p = {}) => {
        onCall(m, p);
        if (m === 'observe') return { status: 'done', detail: { entities: [], blocks: [{ name: 'hay_block', nearest: { x: 650, y: 63, z: 15 } }] } };
        if (m === 'mine' && p.block === 'hay_block') { state.inventory.hay_block = 2; return { status: 'done', detail: { dug: 2 } }; }
        if (m === 'eat') { state.food = 20; return { status: 'done', detail: {} }; }
        return { status: 'done', detail: {} };
      };
      module.exports = { foodRun, getFood: () => state.food, getBread: () => state.inventory.bread || 0 };
    `, { globals: { onCall: (m: string, p: any) => calls.push({ m, p }) } })

    await ctx.module.exports.foodRun()
    assert.ok(calls.some(c => c.m === 'mine' && c.p?.block === 'hay_block'), 'must harvest visible hay_block when starving with 0 animals')
    assert.ok(calls.some(c => c.m === 'craft' && c.p?.item === 'bread'), 'must craft bread from harvested hay_block')
    assert.ok(calls.some(c => c.m === 'eat'), 'must eat crafted bread immediately when food=0')
    assert.equal(ctx.module.exports.getFood(), 20)
  }

  // Subcase B: ocean-island starvation with >=2 sameSpot stalls -> awayFromWater(48, { shore: true })!
  {
    let awayCalls = 0
    const walkAngles: number[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 1, food: 1,
        pos: { x: 636, y: 63, z: 13 },
        playPolicy: { mode: 'speedrun' },
        inventory: { stone_sword: 1, white_bed: 1 }
      };
      sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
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
      foodRun._w34 = { badPrey: new Map(), lastWalk: { x: 636, z: 13, at: gameClock.now() - 10000 }, sameSpotCount: 1 };
      awayFromWater = async (dist, opts) => {
        onAway(dist, opts);
        state.pos.x += 48;
        state.inventory.bread = 10; // stop loop cleanly after escaping island
        return { status: 'done', detail: {} };
      };
      walkAway = async (_d, ang) => {
        onWalk(ang);
        return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      };
      act = async (m) => {
        if (m === 'observe') return { status: 'done', detail: { entities: [], blocks: [] } };
        return { status: 'done', detail: {} };
      };
      module.exports = { foodRun };
    `, {
      globals: {
        onAway: () => { awayCalls++ },
        onWalk: (ang: number) => walkAngles.push(ang)
      }
    })

    await ctx.module.exports.foodRun()
    assert.equal(awayCalls, 1, 'must call awayFromWater(48, { shore: true }) on 2nd sameSpot starving stall')
    assert.equal(walkAngles.length, 0, 'must NOT walk blind into ocean when awayFromWater succeeds')
  }
})

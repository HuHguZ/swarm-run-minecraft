'use strict'
// Wave 200 Overworld / guards / danger / loopSelect / stageObsidian behavioral tests (0 source-regex):
// - W200-1: rest() seals instant shelter(box) at hp=8 under >=2 Blazes before ne_burrow (w199-l3/s4@80.7m),
//           and refuses open act('eat') at hp=5 while burning unsealed in Nether (w199-l25/s1@12.1m)
// - W200-2: Nether never calls open refuge in answerThreat (Ghast player_explosion, Brute hp=7)
//           or loopNetherThreat (Skeleton !hoglinAfter) — seals shelter(box) / ne_burrow / flee instead
// - W200-3: loopSelect dry Nether escape_fire FAILED takes cautious 3-block goto(descent:false, maxFallHp:0)
//           instead of wait(1) or 6-block step (w199-l25/s1@12.1m)
// - W200-4: stageObsidian on y=-54 with 0 lava stops after 5 dry legs, climbs via multi-leg surface to y>=58,
//           and relocates 64 bl. horizontally on surface (w199-l3/s2@142..150m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W200-1 (w199-l3/s4@80.7m blaze_rod x3, hp=8, foes=3 Blazes -> ne_burrow 8->2 -> DIED;
//         w199-l25/s1@12.1m hp=5 burning in Nether -> open eat {} -> DIED):
// ============================================================================

test('W200-1: rest() seals instant shelter(box) at hp=8 under 3 Blazes before ne_burrow and blocks open burning eat at hp=5', async () => {
  // Part A: hp=8, foes=3 Blazes, carrying nether_bricks -> fast shelter(box), 0 ne_burrow, 0 refuge
  const callsA: Array<{ m: string; p: any }> = []
  const ctxA = campaignVm(`
    state = {
      dimension: 'the_nether', health: 8, food: 18, onFire: false,
      pos: { x: 50, y: 55, z: -169 },
      inventory: { nether_bricks: 12, iron_pickaxe: 1, cooked_beef: 4 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 3, armed: true,
      first: { name: 'blaze', dist: 9, ranged: true },
      fight: {
        first: { name: 'blaze', dist: 9, ranged: true },
        order: [
          { name: 'blaze', dist: 9, ranged: true },
          { name: 'blaze', dist: 12, ranged: true },
          { name: 'blaze', dist: 15, ranged: true }
        ]
      }
    };
    died = false; resting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') {
        state.health = 16;
        return { status: 'done', detail: { sealed: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string, p: any) => callsA.push({ m, p }) } })

  await ctxA.module.exports.rest(16)
  assert.ok(callsA.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `must seal instant shelter(box) at hp=8 under 3 Blazes; calls=${JSON.stringify(callsA)}`)
  assert.equal(callsA.some(c => c.m === 'ne_burrow'), false, `must NOT run slow ne_burrow before shelter(box) at hp=8 under 3 Blazes; calls=${JSON.stringify(callsA)}`)
  assert.equal(callsA.some(c => c.m === 'refuge'), false, `must NOT call refuge in Nether; calls=${JSON.stringify(callsA)}`)

  // Part B: hp=5, burning in open Nether with cooked_porkchop & 0 foes -> NEVER eat before sealing cover!
  const callsB: Array<{ m: string; p: any }> = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'the_nether', health: 5, food: 16, onFire: true,
      pos: { x: 32, y: 73, z: -12 },
      inventory: { netherrack: 20, cooked_porkchop: 4, stone_pickaxe: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: true, buried: false,
      foes: 0, armed: true, work: { sealed: false }, fight: { order: [] }
    };
    died = false; resting = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: false, why: 'тело в огне при малом хп' } };
      if (m === 'shelter' && p.mode === 'box') {
        sit.work = { sealed: true };
        sit.onFire = false;
        state.onFire = false;
        return { status: 'done', detail: { sealed: true } };
      }
      if (m === 'eat') { state.food = 20; state.health = 16; return { status: 'done', detail: {} }; }
      if (m === 'wait') { state.health = 16; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }) } })

  await ctxB.module.exports.rest(16)
  const firstEatIdx = callsB.findIndex(c => c.m === 'eat')
  const firstBoxIdx = callsB.findIndex(c => c.m === 'shelter' && c.p?.mode === 'box')
  assert.ok(firstBoxIdx >= 0, `must seal shelter(box) when burning at hp=5 in Nether; calls=${JSON.stringify(callsB)}`)
  assert.ok(firstEatIdx === -1 || firstBoxIdx < firstEatIdx, `must NOT eat in the open BEFORE sealing shelter(box) while burning at hp=5; calls=${JSON.stringify(callsB)}`)
})

// ============================================================================
// W200-2 (w199-l3/s3@99.3m Ghast y=46->27 lava; w199-l25/s3@48.2m Brute hp=7;
//         w199-l25/s2@5.7m Skeleton boxAndDown->refuge hp 20->0):
//   Never run open refuge in Nether on invisible damage, critical hp<=8 with foes,
//   or non-hoglin loopNetherThreat!
// ============================================================================

test('W200-2: Nether bans open refuge in answerThreat (Ghast & Brute hp=7) and loopNetherThreat (Skeleton)', async () => {
  // Part A: Ghast invisible damage (player_explosion, foes=0, hp=14, y=46) -> shelter(box), 0 refuge
  const callsA: Array<{ m: string; p: any }> = []
  const ctxA = campaignVm(`
    state = {
      dimension: 'the_nether', health: 14, food: 20,
      pos: { x: -47, y: 46, z: 24 },
      inventory: { netherrack: 32, stone_pickaxe: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 0, armed: true, first: {}, fight: { order: [] }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsA.push({ m, p }) } })

  await ctxA.module.exports.answerThreat('player_explosion', 'ghast')
  assert.ok(callsA.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `Ghast invisible damage in Nether must seal shelter(box); calls=${JSON.stringify(callsA)}`)
  assert.equal(callsA.some(c => c.m === 'refuge'), false, `Ghast invisible damage in Nether must NEVER call open refuge; calls=${JSON.stringify(callsA)}`)

  // Part B: Piglin Brute at hp=7, foes=3 -> shelter(box), 0 refuge
  const callsB: Array<{ m: string; p: any }> = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'the_nether', health: 7, food: 18,
      pos: { x: -84, y: 63, z: 18 },
      inventory: { blackstone: 24, iron_pickaxe: 1, cooked_beef: 4 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 3, armed: true,
      first: { name: 'piglin_brute', dist: 4.5, ranged: false },
      fight: {
        first: { name: 'piglin_brute', dist: 4.5, ranged: false },
        order: [
          { name: 'piglin_brute', dist: 4.5, ranged: false },
          { name: 'piglin', dist: 7, ranged: false },
          { name: 'piglin', dist: 9, ranged: true }
        ]
      }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }) } })

  await ctxB.module.exports.answerThreat('mob_attack', 'piglin_brute')
  assert.ok(callsB.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `Brute hp=7 in Nether must seal shelter(box); calls=${JSON.stringify(callsB)}`)
  assert.equal(callsB.some(c => c.m === 'refuge'), false, `Brute hp=7 in Nether must NEVER call refuge; calls=${JSON.stringify(callsB)}`)

  // Part C: loopNetherThreat vs Skeleton (not Hoglin) after unsealed ne_burrow -> shelter(box), 0 boxAndDown/refuge
  const callsC: Array<{ m: string; p: any }> = []
  let boxAndDownCalled = false
  const srcC = declSource(require.resolve('../campaign/loop/select'), 'loopNetherThreat')
  const ctxC: any = vm.createContext(cjsContext({
    state: {
      dimension: 'the_nether', health: 20, food: 20,
      pos: { x: 24, y: 85, z: 25 },
      inventory: { netherrack: 32, stone_pickaxe: 1 },
      tactics: { threatLevel: 2, activeAction: 'none' }
    },
    sit: {
      foes: 1, inLava: false, surface: false, work: { sealed: false },
      fight: { order: [{ name: 'skeleton', dist: 9, ranged: true }] }
    },
    died: false,
    known: { fortress: null },
    blazeDugInAt: 0,
    memorySnapshot: { places: {} },
    gameClock: { now: () => 50_000 },
    dim: () => 'the_nether',
    y: () => 85,
    setStage: () => {},
    log: () => {},
    have: (pat: any) => (String(pat).includes('netherrack') ? 32 : 0),
    goldOn: () => true,
    fireResReady: () => false,
    foodUnits: () => 8,
    rodsWanted: () => true,
    bastionPearlsPending: () => false,
    bastionSearchWanted: () => false,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    fightReady: () => true,
    shouldBurrowInNether: () => ({ allow: true, sealBlock: 'netherrack' }),
    markSealedBurrow: () => {},
    inSealedBurrow: () => false,
    sense: async () => {},
    boxAndDown: async () => { boxAndDownCalled = true; return false },
    act: async (m: string, p: any = {}) => {
      callsC.push({ m, p })
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: false, sealed: false } }
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } }
      return { status: 'done', detail: {} }
    }
  }))
  vm.runInContext(`${srcC}; this.loopNetherThreat = loopNetherThreat;`, ctxC)
  await ctxC.loopNetherThreat({ netherThreatWaits: 2, threatBurrowAt: 0, threatHp0: 20 })
  assert.equal(boxAndDownCalled, false, `Skeleton (!hoglinAfter) in loopNetherThreat must NOT call open boxAndDown/refuge; calls=${JSON.stringify(callsC)}`)
  assert.ok(callsC.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `Skeleton in loopNetherThreat must seal shelter(box); calls=${JSON.stringify(callsC)}`)
})

// ============================================================================
// W200-3 (w199-l25/s1@12.1m: dry Nether escape_fire FAILED "некуда" ->
//   loopSelect must take short 3-block cautious goto(descent:false, maxFallHp:0)
//   instead of wait(1) or 6-block leap!):
// ============================================================================

test('W200-3: loopSelect takes short 3-block cautious goto(maxFallHp:0) when dry Nether escape_fire returns FAILED', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const stateObj: any = {
    dimension: 'the_nether', health: 16, food: 18, onFire: true,
    pos: { x: 32, y: 73, z: -12 },
    tactics: { threatLevel: 0, activeAction: 'none' }
  }
  const ctx: any = vm.createContext(cjsContext({
    state: stateObj,
    sit: {
      inLava: false, onFire: true, inWater: false, foes: 0, surface: false,
      work: { sealed: false }, fight: { order: [] }
    },
    died: false,
    only: null,
    known: { dragonWon: false },
    STAGES: [],
    OTHER_WORLD: new Set(),
    READY: {},
    intelligence: { select: async () => null },
    gameClock: { now: () => 200_000 },
    dim: () => 'the_nether',
    y: () => 73,
    setStage: () => {},
    log: () => {},
    have: () => 16,
    fireResNow: () => false,
    leaveBlazeFire: async () => false,
    markDryEscapeFire: () => {},
    act: async (m: string, p: any = {}) => {
      calls.push({ m, p })
      if (m === 'escape_fire') return { status: 'failed', code: 'FAILED', error: 'некуда' }
      return { status: 'done', detail: {} }
    }
  }))
  vm.runInContext(`${src}; this.loopSelect = loopSelect;`, ctx)
  await ctx.loopSelect({ netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 12 })

  const step = calls.find(c => c.m === 'goto')
  assert.ok(step, `must call short cautious goto after dry escape_fire FAILED; calls=${JSON.stringify(calls)}`)
  assert.equal(step.p?.descent, false)
  assert.equal(step.p?.maxFallHp, 0)
  const dist = Math.abs(Number(step.p.x) - 32) + Math.abs(Number(step.p.z) - (-12))
  assert.equal(dist, 3, `cautious sidestep must be 3 blocks (not 6); got dist=${dist}, p=${JSON.stringify(step.p)}`)
  assert.equal(calls.some(c => c.m === 'wait'), false, `must NOT fall through to wait(1) after escape_fire FAILED; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W200-4 (w199-l3/s2@142..150m stuck in stageObsidian on y=-54 with 0 lava):
//   After 5 dry tunnel(24) legs with 0 lava/sound/obsidian, stageObsidian stops
//   early, climbs via multi-leg surface(targetY:64, preferPillar:true) to y>=58,
//   and relocates 64 bl. horizontally on surface (goto surface:'strict')!
// ============================================================================

test('W200-4: stageObsidian on y=-54 with 0 lava stops after 5 dry legs, climbs to surface, and relocates 64 bl.', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let surfaceLeg = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 100, y: -54, z: 200 },
      inventory: { diamond_pickaxe: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 128, torch: 16 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 0, armed: true, fight: { order: [] }
    };
    known.portal = null;
    known.lava = null;
    died = false; strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'obsidian') return { status: 'done', detail: { got: 0, stopped: 'не вижу лавы' } };
      if (m === 'portal') return { status: 'done', detail: { heard: [] } };
      if (m === 'tunnel') {
        const d = String(p.direction || 'north');
        const step = Number(p.length) || 24;
        if (d === 'north') state.pos.z -= step;
        else if (d === 'east') state.pos.x += step;
        else if (d === 'south') state.pos.z += step;
        else if (d === 'west') state.pos.x -= step;
        return { status: 'done', detail: { walked: step, dug: step * 2 } };
      }
      if (m === 'surface') {
        const leg = nextSurfaceLeg();
        state.pos.y = leg === 1 ? 10 : 64;
        if (state.pos.y >= 60) sit.surface = true;
        return { status: 'done', detail: {} };
      }
      if (m === 'goto') {
        state.pos.x = Number(p.x ?? state.pos.x);
        state.pos.z = Number(p.z ?? state.pos.z);
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { runObs: stageRun('obsidian'), getPos: () => ({ ...state.pos }) };
  `, {
    globals: {
      onAct: (m: string, p: any) => calls.push({ m, p }),
      nextSurfaceLeg: () => ++surfaceLeg
    }
  })

  await ctx.module.exports.runObs()
  const tunnels = calls.filter(c => c.m === 'tunnel')
  const surfaces = calls.filter(c => c.m === 'surface')
  const relocGoto = calls.find(c => c.m === 'goto' && c.p?.surface === 'strict')

  assert.equal(tunnels.length, 5, `must stop after 5 dry legs instead of grinding 10; got ${tunnels.length}`)
  assert.equal(surfaces.length, 2, `must run 2 multi-leg surface climbs y=-54->+10->+64; got ${surfaces.length}`)
  assert.ok(surfaces.every(s => s.p?.targetY === 64 && s.p?.preferPillar === true), `surface climb must pass targetY:64, preferPillar:true; surfaces=${JSON.stringify(surfaces)}`)
  assert.ok(ctx.module.exports.getPos().y >= 58, `must reach surface y>=58; pos=${JSON.stringify(ctx.module.exports.getPos())}`)
  assert.ok(relocGoto, `must relocate 64 bl. horizontally on surface (surface:'strict'); calls=${JSON.stringify(calls.slice(-4))}`)
})

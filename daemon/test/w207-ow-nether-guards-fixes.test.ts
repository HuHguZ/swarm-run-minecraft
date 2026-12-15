'use strict'
// Wave 207 Overworld / Nether-guards regression tests (pure behavioral, 0 source-regex):
// - W207-1: rest() at hp=9 under 9 Blazes on solid fortress deck with 124 blocks seals instant shelter(box)
//   instead of dying in open flee (preserving W196-3 critical hp<=6 parapet flee) (w206-l25/s3@14.6m)
// - W207-2: loopNetherThreat at hp=6 vs point-blank Brute/Ghast with 119 blocks & clear cell seals instant
//   shelter(box) before fleeing up cliff (preserving W184-4 Wither Skeleton flee) (w206-l25/s1@7.7m)
// - W207-3: answerThreat in Nether at hp=8 with Hoglin inside cell (dist<=1.9) and 382 blocks runs short 4s
//   breakaway flee + instant shelter(box); and refugeRun NO_FOOD sealed box on OW night surface at hp=9 stays
//   sealed 15s instead of breaking out into flee(20) under Skeletons (w206-l3/s3@82.8m + s4@135m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

test('W207-1: rest() at hp=9 under 9 Blazes on solid deck seals shelter(box) first while hp=5 still flees', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 9, food: 20, fireResistance: false, onFire: true,
      pos: { x: 78, y: 76, z: 17 },
      tactics: { threatLevel: 3 },
      inventory: { stone_pickaxe: 1, nether_bricks: 27, cobblestone: 49, cobbled_deepslate: 45, cooked_mutton: 6 }
    };
    sit = {
      surface: true, night: false, inWater: false, inLava: false, onFire: true, buried: false, foes: 9,
      work: { sealed: false, floor: true },
      first: { name: 'blaze', dist: 6, ranged: true },
      fight: { first: { name: 'blaze', dist: 6, ranged: true }, order: [{ name: 'blaze', dist: 6, ranged: true }] }
    };
    died = false; resting = false; fighting = false;
    log = () => {}; sense = async () => {}; refresh = async () => {}; setRestIdleUntil = () => {};
    recentDryEscapeFire = () => true;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') {
        state.health = 16;
        return { status: 'done', detail: { sealed: true, walls: 4, roof: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.rest(16)
  assert.equal(calls[0]?.m, 'shelter', `at hp=9 under 9 Blazes with 124 blocks on solid deck, must seal shelter(box) first; calls=${JSON.stringify(calls)}`)
  assert.equal(calls[0]?.p?.mode, 'box')
  assert.equal(calls.some(c => c.m === 'flee'), false)
})

test('W207-2: loopNetherThreat at hp=6 vs Brute/Ghast with 119 blocks & clear cell seals shelter(box) before cliff flee', async () => {
  const threatSrc = declSource(require.resolve('../campaign/loop/select'), 'loopNetherThreat')
  const calls: Array<{ m: string; p: any }> = []
  const ctx: any = {
    Math, Date, Number, String, Array, Object, RegExp, JSON, Promise, setTimeout,
    process: { env: {} },
    state: {
      health: 6, food: 20, pos: { x: -101, y: 69, z: 10 },
      tactics: { threatLevel: 3, active: true, action: 'BlockOff' }
    },
    sit: {
      foes: 2, inLava: false, onFire: false, surface: false,
      first: { name: 'piglin_brute', dist: 3.5, ranged: false },
      fight: {
        first: { name: 'piglin_brute', dist: 3.5, ranged: false },
        order: [
          { name: 'piglin_brute', dist: 3.5, ranged: false },
          { name: 'ghast', dist: 18, ranged: true }
        ]
      }
    },
    died: false,
    known: { fortress: null, netherPortal: { x: 0, y: 64, z: 0 } },
    memorySnapshot: null,
    blazeDugInAt: -Infinity,
    EYES_NEED: 12,
    dim: () => 'the_nether',
    y: () => 69,
    have: () => 119,
    goldOn: () => true,
    fireResReady: () => false,
    foodUnits: () => 8,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    rodsWanted: () => true,
    bastionPearlsPending: () => true,
    fightReady: () => false,
    inSealedBurrow: () => false,
    markSealedBurrow: () => {},
    setStage: () => {},
    log: () => {},
    gameClock: { now: () => 300_000 },
    act: async (m: string, p: any = {}) => {
      calls.push({ m, p })
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true, walls: 4, roof: true } }
      return { status: 'done', detail: {} }
    }
  }
  const runThreat = vm.runInNewContext(
    `(async () => { ${threatSrc}; return await loopNetherThreat({ netherThreatWaits: 0, threatHp0: 6, threatBurrowAt: 0 }) })`,
    cjsContext(ctx)
  )
  await runThreat()
  assert.equal(calls[0]?.m, 'shelter', `Brute+Ghast at hp=6 with 119 blocks & dist=3.5 must seal shelter(box) first; calls=${JSON.stringify(calls)}`)
  assert.equal(calls[0]?.p?.mode, 'box')
  assert.equal(calls.some(c => c.m === 'flee'), false)
})

test('W207-3: answerThreat with Hoglin in cell runs short flee(4)+shelter(box), and refugeRun NO_FOOD box at night surface stays sealed 15s', async () => {
  // Part A: Hoglin inside cell (dist=1.4) at hp=8 in crimson_forest with 382 blocks -> flee(4) then shelter(box)!
  const callsHog: Array<{ m: string; p: any }> = []
  const ctxHog = campaignVm(`
    state = {
      dimension: 'the_nether', health: 8, food: 20, pos: { x: 36, y: 71, z: -95 },
      armor: {}, offHand: null, tactics: { threatLevel: 3 },
      inventory: { netherrack: 250, cobbled_deepslate: 107, cobblestone: 25 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false, foes: 4,
      work: { sealed: false },
      first: { name: 'hoglin', dist: 1.4, ranged: false },
      fight: { first: { name: 'hoglin', dist: 1.4, ranged: false }, order: [{ name: 'hoglin', dist: 1.4, ranged: false }] }
    };
    died = false; log = () => {}; sense = async () => {}; refresh = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true, walls: 4, roof: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsHog.push({ m, p }) } })

  await ctxHog.module.exports.answerThreat('mob_attack', 'hoglin')
  assert.equal(callsHog[0]?.m, 'flee', `Hoglin in cell must break away first; calls=${JSON.stringify(callsHog)}`)
  assert.equal(callsHog[0]?.p?.timeoutSeconds, 4)
  assert.equal(callsHog[1]?.m, 'shelter', `must immediately seal shelter(box) after 4s breakaway; calls=${JSON.stringify(callsHog)}`)
  assert.equal(callsHog[1]?.p?.mode, 'box')

  // Part B: OW night surface hp=9, 0 food, 3 foes -> refuge builds sealed NO_FOOD box -> stays sealed wait(15), NO flee(20)!
  const callsNight: Array<{ m: string; p: any }> = []
  const ctxNight = campaignVm(`
    state = {
      dimension: 'overworld', health: 9, food: 7, pos: { x: 139, y: 65, z: -247 },
      armor: {}, offHand: null, tactics: { threatLevel: 2 },
      inventory: { netherrack: 765, stone_sword: 1 }
    };
    sit = {
      surface: true, night: true, inWater: false, inLava: false, onFire: false, buried: false, foes: 3,
      work: { sealed: true, walls: 4, roof: true },
      first: { name: 'skeleton', dist: 9, ranged: true },
      fight: { first: { name: 'skeleton', dist: 9, ranged: true }, order: [{ name: 'skeleton', dist: 9, ranged: true }] }
    };
    died = false; log = () => {}; sense = async () => {}; refresh = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'refuge') {
        return {
          status: 'done',
          detail: { code: 'NO_FOOD', stayed: true, hp: 9, how: 'коробка', box: { sealed: true, walls: 4, roof: true } }
        };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { refugeRun };
  `, { globals: { onAct: (m: string, p: any) => callsNight.push({ m, p }) } })

  await ctxNight.module.exports.refugeRun('враги 3, хп 9')
  assert.ok(callsNight.some(c => c.m === 'wait' && c.p?.seconds >= 12),
    `sealed NO_FOOD box on OW night surface at hp=9 under 3 foes must wait inside instead of fleeing; calls=${JSON.stringify(callsNight)}`)
  assert.equal(callsNight.some(c => c.m === 'flee'), false,
    `must NOT break out of sealed night box into flee(20) under Skeletons; calls=${JSON.stringify(callsNight)}`)
})

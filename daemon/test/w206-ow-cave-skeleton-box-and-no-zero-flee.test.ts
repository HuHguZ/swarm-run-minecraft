'use strict'
// Wave 206 Overworld / danger / guards / loopSelect regression tests (pure behavioral, 0 source-regex):
// - W206-1: underground cave Skeleton at hp<=12 (and hp<=8) with >=6 blocks seals instant shelter(box)
//   BEFORE slow shelter(enter) / open refuge (w205-l3/s3@12.6m + s4@16.6m)
// - W206-2: rest() in Nether fire at hp=1 with 0-move flee NEVER repeats flee 2x/3x on the same cell —
//   immediately places shelter(box) (or steps 3 bl. maxFallHp:0) (w205-l3/s1@53.9m)
// - W206-3: loopSelect in Nether dry fire after escape_fire:FAILED + 0-move flee at hp=1 places shelter(box)
//   or steps 3 bl. (maxFallHp:0) instead of repeating 0-move flee on the next turn (w205-l3/s1@53.9m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

test('W206-1: underground cave Skeleton at hp<=12 and hp<=8 seals instant shelter(box) before shelter(enter) or refuge', async () => {
  // Part A: hp=2 in cave (y=17) vs Skeleton with pickaxe & cobblestone -> instant shelter(box) BEFORE shelter(enter)!
  const callsCrit: Array<{ m: string; p: any }> = []
  const ctxCrit = campaignVm(`
    state = {
      dimension: 'overworld', health: 2, food: 14, pos: { x: 144, y: 17, z: -73 },
      armor: {}, offHand: null, tactics: { threatLevel: 2 },
      inventory: { stone_pickaxe: 1, cobblestone: 32 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false, foes: 1,
      work: { sealed: false, walls: 1, roof: false },
      first: { name: 'skeleton', dist: 7, ranged: true },
      fight: { first: { name: 'skeleton', dist: 7, ranged: true }, order: [{ name: 'skeleton', dist: 7, ranged: true }] }
    };
    died = false; log = () => {}; sense = async () => {}; refresh = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true, walls: 4, roof: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsCrit.push({ m, p }) } })

  await ctxCrit.module.exports.answerThreat('arrow', 'skeleton')
  assert.equal(callsCrit[0]?.m, 'shelter', `cave Skeleton at hp=2 must seal shelter(box) first; calls=${JSON.stringify(callsCrit)}`)
  assert.equal(callsCrit[0]?.p?.mode, 'box', `must use instant box before slow enter; calls=${JSON.stringify(callsCrit)}`)
  assert.equal(callsCrit.some(c => c.m === 'shelter' && c.p?.mode === 'enter'), false)

  // Part B: hp=10 in cave (y=22) vs Skeleton with cobblestone -> instant shelter(box) BEFORE refuge!
  const callsMid: Array<{ m: string; p: any }> = []
  const ctxMid = campaignVm(`
    state = {
      dimension: 'overworld', health: 10, food: 16, pos: { x: 241, y: 22, z: -65 },
      armor: {}, offHand: null, tactics: { threatLevel: 2 },
      inventory: { stone_pickaxe: 1, stone_sword: 1, cobblestone: 32 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false, foes: 1, armed: true,
      work: { sealed: false, walls: 1, roof: false },
      first: { name: 'skeleton', dist: 8, ranged: true },
      fight: { first: { name: 'skeleton', dist: 8, ranged: true }, order: [{ name: 'skeleton', dist: 8, ranged: true }] }
    };
    died = false; log = () => {}; sense = async () => {}; refresh = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true, walls: 4, roof: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsMid.push({ m, p }) } })

  await ctxMid.module.exports.answerThreat('arrow', 'skeleton')
  assert.equal(callsMid[0]?.m, 'shelter', `cave Skeleton at hp=10 must seal shelter(box) before refuge; calls=${JSON.stringify(callsMid)}`)
  assert.equal(callsMid[0]?.p?.mode, 'box')
  assert.equal(callsMid.some(c => c.m === 'refuge'), false)
})

test('W206-2: rest() in Nether at hp=1 does NOT repeat 0-move flee 2x/3x — seals shelter(box) or steps 3 bl.', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 1, food: 12, fireResistance: false, onFire: true,
      pos: { x: 13, y: 74, z: 2 },
      tactics: { threatLevel: 3 },
      inventory: { netherrack: 300, cobblestone: 21, stone_pickaxe: 1 }
    };
    known.netherPortal = { x: 1, y: 74, z: 6 };
    sit = {
      surface: true, night: false, inWater: false, inLava: false, onFire: true, buried: false, foes: 5,
      work: { sealed: false, floor: true },
      first: { name: 'blaze', dist: 9, ranged: true },
      fight: { first: { name: 'blaze', dist: 9, ranged: true }, order: [{ name: 'blaze', dist: 9, ranged: true }] }
    };
    died = false; resting = false; fighting = false;
    log = () => {}; sense = async () => {}; refresh = async () => {}; setRestIdleUntil = () => {};
    recentDryEscapeFire = () => true;
    act = async (m, p = {}) => {
      onAct(m, p);
      // flee returns done with 0 movement (exact w205-l3/s1@53.9m stall!)
      if (m === 'flee') return { status: 'done', detail: {} };
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true, walls: 4, roof: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.rest(16)
  const fleeCount = calls.filter(c => c.m === 'flee').length
  assert.equal(fleeCount, 1, `must NEVER repeat 0-move flee 2x/3x at hp=1; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'),
    `after 0-move flee at hp=1 with 300 blocks, must immediately seal shelter(box); calls=${JSON.stringify(calls)}`)
})

test('W206-3: loopSelect in Nether fire after escape_fire:FAILED and 0-move flee at hp=1 seals box or steps 3 bl.', async () => {
  const selectSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: Array<{ m: string; p: any }> = []
  let clockMs = 500_000
  const ctx: any = {
    Math, Date, Number, String, Array, Object, RegExp, JSON, Promise, setTimeout,
    process: { env: {} },
    state: {
      health: 1, food: 12, fireResistance: false, onFire: true,
      pos: { x: 13, y: 74, z: 2 },
      tactics: { threatLevel: 3 },
      inventory: { netherrack: 200 }
    },
    sit: { foes: 5, onFire: true, inLava: false, inWater: false, surface: true, first: { name: 'blaze', dist: 8, ranged: true }, fight: { order: [] } },
    died: false,
    only: null,
    known: { dragonWon: false },
    STAGES: [],
    OTHER_WORLD: new Set(),
    EYES_NEED: 12,
    dim: () => 'the_nether',
    fireResNow: () => false,
    fireResPotion: () => false,
    useFireResPotion: async () => false,
    inSealedBurrow: () => false,
    have: () => 200,
    foodUnits: () => 0,
    goldOn: () => true,
    pearlsNow: () => 0,
    gameClock: { now: () => clockMs },
    setStage: () => {},
    log: () => {},
    markDryEscapeFire: () => {},
    act: async (m: string, p: any = {}) => {
      calls.push({ m, p })
      if (m === 'escape_fire') return { status: 'failed', code: 'FAILED', error: 'некуда' }
      if (m === 'flee') return { status: 'done', detail: {} } // 0-move flee!
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { stopped: 'клетка не закрывается' } }
      return { status: 'done', detail: {} }
    }
  }
  // Turn 1: escape_fire:FAILED -> 1st flee (0-move!) records _zeroFleePos without repeating flee
  // Turn 2 (same cell 2s later): sees _zeroFleePos -> SKIPS 2nd flee, tries shelter(box) -> unclosable -> 3-bl. cautious goto!
  const runTwo = vm.runInNewContext(
    `(async () => { ${selectSrc}; const l = { fails: new Map(), failureKey: (n) => n, cooling: () => false, netherThreatWaits: 0 }; await loopSelect(l); advanceClock(2000); return await loopSelect(l) })`,
    cjsContext({ ...ctx, advanceClock: (ms: number) => { clockMs += ms } })
  )
  await runTwo()
  assert.equal(calls.filter(c => c.m === 'flee').length, 1, `must run at most 1 flee across 2 turns on same cell; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `on 2nd turn after 0-move flee must try shelter(box); calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'goto' && c.p?.descent === false && c.p?.maxFallHp === 0),
    `if box unclosable on 2nd turn after 0-move flee, must step 3 bl. (maxFallHp:0); calls=${JSON.stringify(calls)}`)
})

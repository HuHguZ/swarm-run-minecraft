'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W192-1 (P0 #1 — w191-l25/slot-3@7.7m Blaze on dry ground hp 16->9->4->0):
//   A) loopSelect at y=72, hp=16, threat=2, foes=2 on dry ground (!inLava,
//      onFire=true) takes shelter(box) cover instead of burning hp 16->9 in
//      heavyFireVolley escape_fire + open flee!
//   B) rest() in Nether on dry ground (!inLava, onFire=true, hp=9, Blaze)
//      within 12s of a prior dry escape_fire skips a pointless 2nd escape_fire
//      and goes straight into ne_burrow! (Control: sit.inLava still calls
//      escape_fire immediately.)
// ============================================================================

test('W192-1: dry Nether fire takes box cover at threat=2/foes=2/hp=16 and skips repeat escape_fire in rest()', async () => {
  // Subcase A: loopSelect at y=72, hp=16, threatLevel=2, foes=2 takes shelter(box) instead of escape_fire + flee
  const selCalls: Array<{ m: string; p: any }> = []
  const ctxSel = campaignVm(`
    state = {
      dimension: 'the_nether', health: 16, food: 20,
      pos: { x: 93, y: 72, z: 20 },
      fireResistance: false,
      inventory: { netherrack: 27, cobblestone: 52, cobbled_deepslate: 55, stone_pickaxe: 2, cooked_mutton: 7 },
      tactics: { threatLevel: 2, state: { fireResistance: false, contact: false } }
    };
    sit = { inLava: false, onFire: true, foes: 2, inWater: false, surface: true, fight: { order: [{ name: 'blaze', dist: 14, ranged: true }] } };
    died = false;
    log = () => {};
    sense = async () => {};
    leaveBlazeFire = async () => false;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter') return { status: 'done', detail: { sealed: true } };
      if (m === 'refuge') return { status: 'done', detail: { stayed: true, hp: 18 } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopSelect };
  `, {
    globals: { onAct: (m: string, p: any) => selCalls.push({ m, p }) },
    require: (name: string) => /game-clock/.test(name)
      ? { now: () => 500_000, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } }
      : undefined
  })

  await ctxSel.module.exports.loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(selCalls[0]?.m, 'shelter', `moderate y=72 threat=2 foes=2 hp=16 dry fire must cover via shelter(box); calls=${JSON.stringify(selCalls)}`)
  assert.equal(selCalls.some(c => c.m === 'escape_fire'), false, `must NOT run heavyFireVolley escape_fire at threat=2/foes=2/hp=16; calls=${JSON.stringify(selCalls)}`)

  // Subcase B: rest() within 12s of prior dry escape_fire skips 2nd escape_fire and burrows via ne_burrow
  const restCalls: string[] = []
  const ctxRest = campaignVm(`
    state = {
      dimension: 'the_nether', health: 9, food: 20, onFire: true, fireResistance: false,
      _lastDryEscapeFireAt: 499000,
      pos: { x: 91, y: 73, z: 21 },
      inventory: { iron_pickaxe: 1, stone_pickaxe: 2, netherrack: 26, cobblestone: 52, cooked_mutton: 7 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: true, buried: false, foes: 2,
      first: { name: 'blaze', dist: 12, ranged: true },
      fight: { first: { name: 'blaze', dist: 12, ranged: true }, order: [{ name: 'blaze', dist: 12, ranged: true }] }
    };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m) => {
      onAct(m);
      if (m === 'ne_burrow') { state.health = 16; sit.foes = 0; return { status: 'done', detail: { ok: true, sealed: true } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest, sit, state };
  `, {
    globals: { onAct: (m: string) => restCalls.push(m) },
    require: (name: string) => /game-clock/.test(name)
      ? { now: () => 500_000, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } }
      : undefined
  })

  await ctxRest.module.exports.rest(16)
  assert.equal(restCalls.includes('escape_fire'), false, `must NOT repeat dry escape_fire within 12s; calls=${JSON.stringify(restCalls)}`)
  assert.ok(restCalls[0] === 'shelter' || restCalls[0] === 'ne_burrow', `must go straight to cover (shelter box or ne_burrow) after recent dry escape_fire; calls=${JSON.stringify(restCalls)}`)

  // Control: sit.inLava === true ALWAYS calls escape_fire immediately even with _lastDryEscapeFireAt set!
  restCalls.length = 0
  ctxRest.module.exports.state.health = 9
  ctxRest.module.exports.sit.inLava = true
  await ctxRest.module.exports.rest(16)
  assert.equal(restCalls[0], 'escape_fire', `sit.inLava must ALWAYS call escape_fire immediately; calls=${JSON.stringify(restCalls)}`)
})

// ============================================================================
// W192-2 (P0 #2 — w191-l3/slot-2@60..90.3m Phantom on mountain peak (65,121,10)):
//   With hp=1, food=0, 0 pickaxes, foes=0 on a steep peak where walkAway
//   (descent:false) fails with NO_PATH and 0 movement, loopIdle descends
//   carefully via goto(descent:true, maxFallHp:0, bridge:true), falling back
//   to hand dig_down(stairs, maxFallHp:0) so FindFood/AcquireWood can proceed!
// ============================================================================

test('W192-2: loopIdle escapes steep mountain peak (y=121, hp=1, food=0) via maxFallHp:0 descent when walkAway stalls', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 0,
      pos: { x: 65, y: 121, z: 10 },
      inventory: { flint_and_steel: 1, gravel: 58, stone_sword: 1, bucket: 1 },
      tactics: { threatLevel: 0 }
    };
    sit = { surface: true, night: false, dusk: false, inWater: false, inLava: false, onFire: false, buried: false, foes: 0 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    walkAway = async () => { onAct('walkAway', {}); return { status: 'failed', code: 'NO_PATH' }; };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'goto' && p.descent === true) return { status: 'failed', code: 'NO_PATH' };
      if (m === 'dig_down' && p.mode === 'stairs') {
        state.pos.x += 4;
        state.pos.y -= 4;
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { loopIdle };
  `, {
    env: { ND_OW_PAUSE_CAUSE: '1' },
    globals: { onAct: (m: string, p: any) => calls.push({ m, p }) }
  })

  const probe: any = { owPause: true, views: 2 }
  const fails = new Map<string, any>([['FindFood', probe]])
  const loop: any = {
    fails,
    failureKey: (n: string) => n,
    cooling: ({ name }: any) => fails.has(name),
    resetPauses: () => {},
    lastProgressAt: 0
  }

  const flow = await ctx.module.exports.loopIdle(loop, [], 0)
  assert.equal(flow, 'continue')
  const descGoto = calls.find(c => c.m === 'goto' && c.p?.descent === true)
  assert.ok(descGoto, `must try cautious goto(descent:true, maxFallHp:0) after 0-move walkAway; calls=${JSON.stringify(calls)}`)
  assert.equal(descGoto?.p?.maxFallHp, 0, 'mountain descent at hp=1 must enforce maxFallHp:0')
  const stairs = calls.find(c => c.m === 'dig_down' && c.p?.mode === 'stairs')
  assert.ok(stairs, `must fall back to hand stair descent off y=121 peak when goto(descent:true) stalls; calls=${JSON.stringify(calls)}`)
  assert.equal(stairs?.p?.maxFallHp, 0)
  assert.equal(stairs?.p?.hand, true)
  assert.equal(probe.views, 0, 'moving >=2 bl. off the peak must reset probe.views')
})

// ============================================================================
// W192-3 (P0 #3 — w191-l3/slot-4@9.5m Zombie at y=44):
//   A) In a cave (!sit.surface), when 1st melee fight does 1 swing / 0 hits /
//      0 kills, answerThreat flees immediately instead of chaining a 2nd fight
//      into the cave zombie pack.
//   B) In afterRefuge(cornered:true) at hp=3 surrounded by 5 cave zombies with
//      76 blocks, seal a fast shelter(box) (or flee if unclosable) instead of
//      digging a slow open shelter(enter, depth:2) under 5 melee attackers!
// ============================================================================

test('W192-3: 1-swing 0-hit cave fight flees instead of chaining, and hp=3 CORNERED in 5-zombie crowd boxes/flees instead of digging enter', async () => {
  // Subcase A: 1 swing, 0 hits, 0 kills underground -> flee(15), NO 2nd fight!
  const callsA: Array<{ m: string; p: any }> = []
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20, armor: {}, offHand: null,
      pos: { x: 143, y: 44, z: -155 },
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 38, dirt: 38, cooked_beef: 5 }
    };
    sit = {
      surface: false, night: false, inWater: false, foes: 2, armed: true, verdict: 'бить',
      work: { sealed: false },
      first: { name: 'zombie', dist: 4, ranged: false },
      fight: {
        first: { name: 'zombie', dist: 4, ranged: false },
        order: [{ name: 'zombie', dist: 4, ranged: false }, { name: 'zombie', dist: 6, ranged: false }]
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
        state.health = 19;
        return { status: 'done', detail: { swings: 1, landed: 0, kills: [] } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsA.push({ m, p }) } })

  await ctxA.module.exports.answerThreat('mob_attack')
  assert.equal(callsA.filter(c => c.m === 'fight').length, 1,
    `must NOT chain a 2nd fight after 1-swing 0-hit cave whiff; calls=${JSON.stringify(callsA)}`)
  assert.ok(callsA.some(c => c.m === 'flee'),
    `must flee immediately after 1-swing 0-hit cave whiff; calls=${JSON.stringify(callsA)}`)

  // Subcase B: afterRefuge(CORNERED) at hp=3 with 5 cave zombies & 76 blocks -> shelter(box), NOT shelter(enter, depth:2)!
  const callsB: Array<{ m: string; p: any }> = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 3, food: 17, armor: {}, offHand: null,
      pos: { x: 143, y: 44, z: -155 },
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 38, dirt: 38, cooked_beef: 5 }
    };
    sit = {
      surface: false, night: true, inWater: false, foes: 5, armed: true, verdict: 'уходить',
      work: { sealed: false },
      first: { name: 'zombie', dist: 2.5, ranged: false },
      fight: {
        first: { name: 'zombie', dist: 2.5, ranged: false },
        order: [
          { name: 'zombie', dist: 2.5 }, { name: 'zombie', dist: 3 },
          { name: 'zombie', dist: 3.5 }, { name: 'zombie', dist: 4 }, { name: 'zombie', dist: 5 }
        ]
      }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { afterRefuge };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }) } })

  await ctxB.module.exports.afterRefuge(false, true, false)
  assert.ok(callsB.some(c => c.m === 'shelter' && c.p?.mode === 'box'),
    `CORNERED at hp=3 in 5-zombie cave crowd must use fast shelter(box); calls=${JSON.stringify(callsB)}`)
  assert.equal(callsB.some(c => c.m === 'shelter' && c.p?.mode === 'enter'), false,
    `must NOT stand still digging shelter(enter, depth:2) at hp=3 in 5-zombie crowd; calls=${JSON.stringify(callsB)}`)
})

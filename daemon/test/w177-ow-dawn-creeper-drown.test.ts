'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W177-1 (w176-l3 s3@4.4m Skeleton: after refuge:CORNERED on open ground at
//   hp=5 with 4 foes, rest() logged "сижу, пока не сгорят" and re-ran refuge
//   in open air -> killed by Skeleton):
//   rest() MUST NOT sit waiting for dawn outside a confirmed sealed shelter
//   (!sit.work?.sealed) or after refuge just failed; it breaks distance via
//   flee instead! Inside a confirmed sealed shelter, dawn wait still runs.
// ============================================================================

test('W177-1: rest() flees instead of dawn-waiting on open ground after refuge:CORNERED; waits only inside sealed shelter', async () => {
  // Subcase A: exact s3@4.4m state (open cell, hp=5, foes=4, 0 food, refuge returns CORNERED)
  const openCalls: string[] = []
  const openCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 9, food: 15, pos: { x: 156, y: 60, z: -79 },
      inventory: { stone_sword: 1, stone_pickaxe: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 2 }
    };
    sit = {
      surface: true, night: false, inWater: false, buried: false, foes: 4,
      work: { block: 0, sky: 14, walls: 0, roof: false, floor: true, sealed: false },
      fight: { first: { name: 'skeleton', dist: 10, ranged: true }, order: [{ name: 'skeleton', dist: 10, ranged: true }] }
    };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    setRestIdleUntil = () => {};
    refugeRun = async (why) => {
      onCall('refuge:' + why);
      state.health = 5;
      return { status: 'interrupted', code: 'TACTICAL', detail: { code: 'CORNERED' } };
    };
    act = async (m) => {
      onCall(m);
      if (m === 'flee') sit.foes = 0;
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onCall: (s: string) => openCalls.push(s) } })

  await openCtx.module.exports.rest(16)
  assert.equal(openCalls.filter(c => c.startsWith('refuge:рассвет')).length, 0,
    `must NOT sit waiting for dawn in open air after CORNERED; calls=${JSON.stringify(openCalls)}`)
  assert.ok(openCalls.includes('flee'), `must flee when unsealed at dawn with foes; calls=${JSON.stringify(openCalls)}`)

  // Subcase B: inside a confirmed sealed shelter with !refugeFailed -> dawn refuge wait still runs
  const sealedCalls: string[] = []
  const sealedCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 7, food: 15, pos: { x: 156, y: 60, z: -79 },
      inventory: { stone_sword: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = {
      surface: false, night: false, inWater: false, buried: false, foes: 2,
      work: { block: 0, sky: 0, walls: 4, roof: true, floor: true, sealed: true },
      fight: { first: { name: 'zombie', dist: 5, ranged: false }, order: [{ name: 'zombie', dist: 5, ranged: false }] }
    };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    setRestIdleUntil = () => {};
    refugeRun = async (why) => {
      onCall('refuge:' + why);
      return { status: 'done', detail: {} };
    };
    act = async (m) => { onCall(m); return { status: 'done', detail: {} }; };
    module.exports = { rest };
  `, { globals: { onCall: (s: string) => sealedCalls.push(s) } })

  await sealedCtx.module.exports.rest(16)
  assert.equal(sealedCalls.filter(c => c.startsWith('refuge:рассвет')).length, 1,
    `sealed shelter must keep dawn wait; calls=${JSON.stringify(sealedCalls)}`)
})

// ============================================================================
// W177-2 (w176-l3 s4@67.7m Drowned at (37,50,203): submerged under cave ceiling
//   with threatLevel=3 critical air -> refuge(shore, 8s) burned 13.6s -> DIED):
//   Under a flooded cave ceiling with threatLevel>=3 (or oxygen<=6), leaveWater
//   skips refuge(shore) completely and immediately carves an upward air pocket
//   via tunnel(up, length:3)! Calm underground water keeps refuge(shore).
// ============================================================================

test('W177-2: leaveWater skips refuge(shore) and digs upward air pocket immediately under critical air', async () => {
  const runWater = async (threatLevel: number) => {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 20, pos: { x: 37, y: 50, z: 203 },
        inventory: { iron_pickaxe: 1, stone_pickaxe: 3, cobblestone: 35 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: threatIn }
      };
      sit = {
        surface: false, night: false, inWater: true, foes: 0,
        work: { block: 0, sky: 0, walls: 0, roof: true, floor: false, sealed: false }
      };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'tunnel' && p.direction === 'up') sit.inWater = false;
        if (m === 'refuge' && p.shore) sit.inWater = false;
        return { status: 'done', detail: {} };
      };
      module.exports = { leaveWater, resetUndergroundWaterState };
    `, { globals: { threatIn: threatLevel, onAct: (m: string, p: any) => acts.push({ m, p }) } })
    ctx.module.exports.resetUndergroundWaterState()
    await ctx.module.exports.leaveWater()
    return acts
  }

  // Critical air (threatLevel=3, exact s4@67.7m) -> 0 refuge(shore), immediate tunnel(up, 3)!
  const critActs = await runWater(3)
  assert.equal(critActs.some(a => a.m === 'refuge'), false,
    `must NOT burn drowning ticks in refuge(shore) at threatLevel=3; acts=${JSON.stringify(critActs)}`)
  assert.equal(critActs[0]?.m, 'tunnel')
  assert.equal(critActs[0]?.p?.direction, 'up')

  // Calm underground water (threatLevel=0) -> preserves normal refuge(shore, 8s)!
  const calmActs = await runWater(0)
  assert.equal(calmActs[0]?.m, 'refuge')
  assert.equal(calmActs[0]?.p?.shore, true)
})

// ============================================================================
// W177-3 (w176-l3 s2@22.9m Creeper: hp=11, armor=0, no shield on OW surface ->
//   answerThreat ran melee fight against creeper -> blast DIED):
//   Wounded (hp<=14) unarmored/unshielded surface creeper must trigger flee
//   (0 melee fight), while healthy hp=20 surface creeper preserves W168-1C!
// ============================================================================

test('W177-3: answerThreat flees wounded unarmored surface creeper (hp=11) instead of melee fight', async () => {
  const runThreat = async (hp: number) => {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: hpIn, food: 7, armor: {},
        pos: { x: 225, y: 64, z: -44 }, inventory: { stone_sword: 1, stone_pickaxe: 2 }
      };
      sit = {
        surface: true, foes: 1, armed: true, verdict: 'бить', inWater: false,
        fight: {
          first: { name: 'creeper', dist: 5.5, ranged: false, swelling: false },
          order: [{ name: 'creeper', dist: 5.5, ranged: false, swelling: false }]
        }
      };
      died = false;
      sense = async () => {};
      log = () => {};
      act = async (m) => {
        onCall(m);
        if (m === 'fight') { sit.fight.order = []; sit.foes = 0; }
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, { globals: { hpIn: hp, onCall: (m: string) => calls.push(m) } })
    await ctx.module.exports.answerThreat()
    return calls
  }

  const wounded = await runThreat(11)
  assert.deepEqual(wounded, ['flee'], `hp=11 unarmored surface creeper must flee, never fight; got ${JSON.stringify(wounded)}`)

  const healthy = await runThreat(20)
  assert.equal(healthy[0], 'fight', `healthy hp=20 surface creeper preserves W168-1C; got ${JSON.stringify(healthy)}`)
})

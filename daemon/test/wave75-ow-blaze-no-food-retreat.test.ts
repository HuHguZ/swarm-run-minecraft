'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W75 (P0 — w74-l3-fullrun slot-2@56m):
//       blaze-melee bailed on noRegenLowHpNoFr (hp=10, food=17, 0 food, !FR),
//       but loopNetherThreat in loop/select.ts intercepted retreat 19x in a row
//       ("ифриты рядом, стержни нужны — бой у спавнера") and kept calling
//       stageRun('nether')() while standing open in Blaze fire until ne_recover
//       DIED! Guard the Blaze-fight override when !fireResReady() && 0 FOOD &&
//       (hp <= 12 || food < 18) so the bot seals in cover for safe retreat.
// ============================================================================

test('W75-1a: loopSelect/loopNetherThreat does NOT re-enter Blaze fight with 0 food and no FR at hp=10/food=17; seals in ne_burrow instead', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let netherStageCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether',
      health: 10,
      food: 17,
      pos: { x: -42, y: 82, z: 94 },
      armor: { feet: 'golden_boots' },
      potions: {},
      fireResistance: false,
      tactics: { threatLevel: 2, active: true, action: 'Hold' },
      inventory: { stone_sword: 1, stone_pickaxe: 2, netherrack: 64, cobblestone: 32 }
    };
    sit = {
      foes: 2, inLava: false, onFire: false, inWater: false, armed: true,
      fight: { order: [{ name: 'blaze', ranged: true }] }
    };
    known.portal = { x: -4, y: -54, z: 130 };
    known.netherPortal = { x: 14, y: 40, z: 7 };
    known.fortress = { x: -41, y: 83, z: 91 };
    memorySnapshot = { places: { 'спавнер блейзов': { x: -41, y: 83, z: 91 } } };
    died = false;
    log = () => {};
    intelligence.select = async () => null;
    sense = async () => {};
    STAGES.find(s => s.name === 'nether').run = async () => { onNetherStage(); return false; };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: true, sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopSelect, sit, state };
  `, {
    globals: { testCalls: calls, onNetherStage: () => { netherStageCalls++ } }
  })

  const loop = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, netherThreatWaits: 0, threatHp0: 20, threatBurrowAt: 0 }

  // 1st turn under Blaze threat at hp=10, food=17, 0 FOOD, !FR -> must NOT call stageRun('nether'); must burrow!
  const r1 = await ctx.module.exports.loopSelect(loop)
  assert.equal(r1, 'continue')
  assert.equal(netherStageCalls, 0, 'must NOT intercept into Blaze fight when 0 food, !FR, hp=10')
  assert.equal(calls[0]?.m, 'ne_burrow', 'must seal in ne_burrow for safe retreat instead of looping Blaze fight')

  // 2nd turn: already sealed in burrow with 0 visible foes -> must NOT break cover or re-enter Blaze fight!
  calls.length = 0
  ctx.module.exports.sit.foes = 0
  const r2 = await ctx.module.exports.loopSelect(loop)
  assert.equal(r2, 'continue')
  assert.equal(netherStageCalls, 0, 'must stay out of Blaze fight while sealed waiting for threat drop')
  assert.equal(calls[0]?.m, 'wait', 'sealed in burrow with 0 foes should wait for threat drop instead of re-burrowing')
})

test('W75-1b: loopNetherThreat ALSO skips Blaze fight at hp=14, food=15, 0 food, !FR (no regen without FR) and covers immediately', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let netherStageCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether',
      health: 14,
      food: 15,
      pos: { x: -42, y: 82, z: 94 },
      armor: { feet: 'golden_boots' },
      potions: {},
      fireResistance: false,
      tactics: { threatLevel: 2, active: true, action: 'Hold' },
      inventory: { stone_sword: 1, stone_pickaxe: 2, netherrack: 64 }
    };
    sit = {
      foes: 1, inLava: false, onFire: false, inWater: false, armed: true,
      fight: { order: [{ name: 'blaze', ranged: true }] }
    };
    known.portal = { x: -4, y: -54, z: 130 };
    known.netherPortal = { x: 14, y: 40, z: 7 };
    known.fortress = { x: -41, y: 83, z: 91 };
    died = false;
    log = () => {};
    intelligence.select = async () => null;
    STAGES.find(s => s.name === 'nether').run = async () => { onNetherStage(); return false; };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: true, sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopSelect };
  `, {
    globals: { testCalls: calls, onNetherStage: () => { netherStageCalls++ } }
  })

  const loop = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, netherThreatWaits: 0, threatHp0: 20, threatBurrowAt: 0 }
  await ctx.module.exports.loopSelect(loop)
  assert.equal(netherStageCalls, 0, 'must NOT enter Blaze fight without regen (food=15 < 18), 0 food, !FR')
  assert.equal(calls[0]?.m, 'ne_burrow', 'must burrow immediately even at hp=14 when food<18, 0 food, !FR')
})

test('W75-1c: loopNetherThreat STILL fights Blazes when Fire Resistance is ready OR carried food is available', async () => {
  let netherStageCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether',
      health: 10,
      food: 15,
      pos: { x: -42, y: 82, z: 94 },
      armor: { feet: 'golden_boots' },
      potions: {},
      fireResistance: true,
      tactics: { threatLevel: 2, active: true, action: 'Hold' },
      inventory: { stone_sword: 1, stone_pickaxe: 2, netherrack: 64 }
    };
    sit = {
      foes: 1, inLava: false, onFire: false, inWater: false, armed: true,
      fight: { order: [{ name: 'blaze', ranged: true }] }
    };
    known.portal = { x: -4, y: -54, z: 130 };
    known.netherPortal = { x: 14, y: 40, z: 7 };
    known.fortress = { x: -41, y: 83, z: 91 };
    died = false;
    log = () => {};
    intelligence.select = async () => null;
    STAGES.find(s => s.name === 'nether').run = async () => { onNetherStage(); return true; };
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { loopSelect, state };
  `, {
    globals: { onNetherStage: () => { netherStageCalls++ } }
  })

  const loop = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, netherThreatWaits: 0, threatHp0: 20, threatBurrowAt: 0 }

  // With active Fire Resistance -> allowed to fight Blazes
  await ctx.module.exports.loopSelect(loop)
  assert.equal(netherStageCalls, 1, 'with active FR, Blaze fight override must still work')

  // Without FR, but with carried food (cooked_mutton: 3) -> allowed to fight Blazes
  ctx.module.exports.state.fireResistance = false
  ctx.module.exports.state.inventory.cooked_mutton = 3
  await ctx.module.exports.loopSelect(loop)
  assert.equal(netherStageCalls, 2, 'with carried food, Blaze fight override must still work')
})

test('W75-1d: loopSelect seals in ne_burrow once before ReturnHomeForSupply when 0 food, !FR, hp=10 under visible foes, then proceeds', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether',
      health: 10,
      food: 17,
      pos: { x: -42, y: 82, z: 94 },
      armor: {},
      potions: {},
      fireResistance: false,
      tactics: { threatLevel: 1 },
      inventory: { stone_sword: 1, stone_pickaxe: 2, netherrack: 64 }
    };
    sit = { foes: 1, inLava: false, onFire: false, inWater: false };
    died = false;
    log = () => {};
    intelligence.select = async () => ({ stage: { name: 'ReturnHomeForSupply', pauseKey: 'ReturnHomeForSupply' }, strategy: { id: 'ReturnHomeForSupply' } });
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: true, sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopSelect, sit };
  `, { globals: { testCalls: calls } })

  const loop = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, netherThreatWaits: 0 }

  // 1st call: exposed to foes with 0 food, !FR, hp=10 -> burrows before ReturnHomeForSupply
  const r1 = await ctx.module.exports.loopSelect(loop)
  assert.equal(r1, 'continue')
  assert.equal(calls[0]?.m, 'ne_burrow')

  // 2nd call: now sealed -> ReturnHomeForSupply proceeds immediately!
  calls.length = 0
  const r2 = await ctx.module.exports.loopSelect(loop)
  assert.equal(r2?.s?.name, 'ReturnHomeForSupply', 'once sealed, ReturnHomeForSupply must proceed cleanly')
  assert.equal(calls.length, 0)
})

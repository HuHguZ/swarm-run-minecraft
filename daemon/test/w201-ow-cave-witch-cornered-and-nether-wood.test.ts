'use strict'
// Wave 201 Overworld cave survival & pre-Nether wood reserve behavioral tests (0 source-regex):
// - W201-1: answerThreat against Witch in an early unarmored cave (w200-l3/s3@7.0m) breaks LOS via shelter(box)
//           or flees immediately and NEVER charges melee fight
// - W201-2: answerThreat underground unarmored wounded vs 3 foes (w200-l3/s4@18.2m) seals fast shelter(box) first
//           instead of open refuge, and afterRefuge on underground CORNERED at hp<=8 seals shelter(box) instead of depth:2 pit
// - W201-3: ensurePreNetherKit and surface spares(>=210) stock >= 8 logs (32 planks-eq) before Nether/deep descent,
//           and ensurePreNetherKit converts stripped_*_log cleanly to *_planks for shield crafting
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W201-1 (w200-l3/s3@7.0m Witch on y=22: fight:TACTICAL -> flee:DIED):
//   Early unarmored cave vs Witch at dist=4 -> NEVER melee fight!
//   A) With >=6 blocks & clear cell -> seals fast shelter(box) to break potion LOS.
//   B) When box cannot seal (or <6 blocks) -> immediately breaks distance via flee(15).
// ============================================================================

test('W201-1: answerThreat vs cave Witch seals shelter(box) or flees and never fights', async () => {
  // Part A: y=22, armor=0, hp=20, Witch at 4 bl., cobblestone=43 -> shelter(box), 0 fight
  const callsA: Array<{ m: string; p: any }> = []
  let sealedA = false
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 146, y: 22, z: -69 },
      armor: {},
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 43, dirt: 27 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 1, armed: true, verdict: 'драться',
      first: { name: 'witch', dist: 4, ranged: true, swelling: false },
      fight: {
        first: { name: 'witch', dist: 4, ranged: true, swelling: false },
        order: [{ name: 'witch', dist: 4, ranged: true, swelling: false }]
      }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    markSealedBurrow = () => { onSeal(); };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsA.push({ m, p }), onSeal: () => { sealedA = true } } })

  await ctxA.module.exports.answerThreat('mob_attack', 'witch')
  assert.ok(callsA.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `cave Witch with blocks must seal shelter(box); calls=${JSON.stringify(callsA)}`)
  assert.equal(callsA.some(c => c.m === 'fight'), false, `must NEVER melee-fight cave Witch; calls=${JSON.stringify(callsA)}`)
  assert.equal(sealedA, true)

  // Part B: 0 blocks (or box unclosable) -> immediate flee(15), 0 fight
  const callsB: Array<{ m: string; p: any }> = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 146, y: 22, z: -69 },
      armor: {},
      inventory: { stone_sword: 1, stone_pickaxe: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 1, armed: true, verdict: 'драться',
      first: { name: 'witch', dist: 4, ranged: true, swelling: false },
      fight: {
        first: { name: 'witch', dist: 4, ranged: true, swelling: false },
        order: [{ name: 'witch', dist: 4, ranged: true, swelling: false }]
      }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }) } })

  await ctxB.module.exports.answerThreat('mob_attack', 'witch')
  assert.ok(callsB.some(c => c.m === 'flee'), `cave Witch without blocks must flee; calls=${JSON.stringify(callsB)}`)
  assert.equal(callsB.some(c => c.m === 'fight'), false, `must NEVER melee-fight cave Witch without blocks; calls=${JSON.stringify(callsB)}`)
})

// ============================================================================
// W201-2 (w200-l3/s4@18.2m Zombie on y=25: hp=11, armor=0, 3 foes, 264 blocks ->
//   open refuge got CORNERED hp 11->5->2):
//   A) answerThreat underground unarmored wounded vs 3 foes seals fast shelter(box)
//      FIRST instead of open refuge.
//   B) afterRefuge on underground CORNERED at hp=5 with blocks seals fast shelter(box)
//      instead of digging an open depth:2 pit.
// ============================================================================

test('W201-2: underground unarmored crowd at hp=11 and underground CORNERED at hp=5 both seal fast shelter(box)', async () => {
  // Part A: answerThreat at y=25, hp=11, armor=0, foes=3, cobblestone=245 -> shelter(box), 0 refuge
  const callsA: Array<{ m: string; p: any }> = []
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 11, food: 16,
      pos: { x: 87, y: 25, z: -29 },
      armor: {},
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 245 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: true, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 3, armed: true, verdict: 'уходить',
      first: { name: 'zombie', dist: 3.5, ranged: false, swelling: false },
      fight: {
        first: { name: 'zombie', dist: 3.5, ranged: false, swelling: false },
        order: [
          { name: 'zombie', dist: 3.5, ranged: false },
          { name: 'zombie', dist: 5, ranged: false },
          { name: 'zombie', dist: 11, ranged: false }
        ]
      }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 2;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsA.push({ m, p }) } })

  await ctxA.module.exports.answerThreat('mob_attack', 'zombie')
  assert.ok(callsA.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `underground unarmored hp=11 vs 3 foes must seal fast shelter(box); calls=${JSON.stringify(callsA)}`)
  assert.equal(callsA.some(c => c.m === 'refuge'), false, `must NOT fall through to open refuge when shelter(box) seals; calls=${JSON.stringify(callsA)}`)

  // Part B: afterRefuge on underground CORNERED at hp=5, foes=3, cobblestone=245 -> shelter(box), 0 shelter(enter)
  const callsB: Array<{ m: string; p: any }> = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 5, food: 16,
      pos: { x: 87, y: 25, z: -29 },
      armor: {},
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 245 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: true, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 3, armed: true, verdict: 'уходить',
      first: { name: 'zombie', dist: 3.0, ranged: false, swelling: false },
      fight: {
        first: { name: 'zombie', dist: 3.0, ranged: false, swelling: false },
        order: [
          { name: 'zombie', dist: 3.0, ranged: false },
          { name: 'zombie', dist: 4.5, ranged: false },
          { name: 'zombie', dist: 6.0, ranged: false }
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
    module.exports = { afterRefuge };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }) } })

  await ctxB.module.exports.afterRefuge(false, true, false, true)
  assert.ok(callsB.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `underground CORNERED at hp=5 with blocks must seal fast shelter(box); calls=${JSON.stringify(callsB)}`)
  assert.equal(callsB.some(c => c.m === 'shelter' && c.p?.mode === 'enter'), false, `must NOT dig open depth:2 pit at hp=5 underground when box seals; calls=${JSON.stringify(callsB)}`)
})

// ============================================================================
// W201-3 (Pre-Nether wood reserve >= 8 logs / 32 planks-eq + stripped_*_log):
//   A) ensurePreNetherKit on calm surface with only 4 oak_logs (16 planks-eq)
//      chops up to >= 8 logs (32 planks-eq), and converts stripped_oak_log to
//      oak_planks (never stripped_oak_planks) when crafting shield.
//   B) spares(240) on calm daytime surface with 6 logs (24 planks-eq) tops up
//      logs toward 32 planks-eq (8 logs) before DeepLavaPortal descent.
// ============================================================================

test('W201-3: ensurePreNetherKit and surface spares(>=210) stock >= 8 logs (32 planks-eq) and handle stripped logs', async () => {
  // Part A: ensurePreNetherKit with 4 oak_logs on surface -> tops up to >= 32 planks-eq
  let choppedA = 0
  const craftedA: string[] = []
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 20, y: 65, z: 10 },
      inventory: {
        crafting_table: 1, iron_pickaxe: 1, stone_pickaxe: 4,
        stripped_oak_log: 4, iron_ingot: 1, bread: 8
      },
      offHand: null, playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: true, night: false, inWater: false, foes: 0 };
    died = false; strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensureTable = async () => true;
    smeltAll = async () => true;
    sticks = async () => {};
    lumber = async (n) => {
      onChop(n);
      state.inventory.oak_log = (state.inventory.oak_log || 0) + n;
    };
    craft = async (item, count = 1) => {
      onCraft(item);
      if (item === 'oak_planks') {
        state.inventory.oak_planks = (state.inventory.oak_planks || 0) + count;
        return true;
      }
      if (item === 'shield') {
        state.inventory.shield = 1;
        state.inventory.oak_planks = Math.max(0, (state.inventory.oak_planks || 0) - 6);
        state.inventory.iron_ingot = Math.max(0, (state.inventory.iron_ingot || 0) - 1);
        return true;
      }
      return false;
    };
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { ensurePreNetherKit, getInv: () => ({ ...state.inventory }) };
  `, {
    globals: {
      onChop: (n: number) => { choppedA += n },
      onCraft: (item: string) => { craftedA.push(item) }
    }
  })

  const resA = await ctxA.module.exports.ensurePreNetherKit()
  const invA = ctxA.module.exports.getInv()
  const planksEqA = ((invA.oak_log || 0) + (invA.stripped_oak_log || 0)) * 4 + (invA.oak_planks || 0)
  assert.ok(choppedA >= 4, `must chop >=4 more logs when only 4 logs (16 planks-eq) in bag; chopped=${choppedA}`)
  assert.ok(planksEqA >= 32, `must carry >=32 planks-eq (8 logs) before Nether; got ${planksEqA}, inv=${JSON.stringify(invA)}`)
  assert.equal(resA.woodOk, true)
  assert.equal(craftedA.some(i => /^stripped_/.test(i)), false, `must never try to craft stripped_*_planks; crafted=${JSON.stringify(craftedA)}`)

  // Part A2: stripped_oak_log only (8 logs -> woodOk=true, 0 planks) -> crafts oak_planks for shield!
  const craftedStrip: string[] = []
  const ctxStrip = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 20, y: 65, z: 10 },
      inventory: {
        crafting_table: 1, iron_pickaxe: 1, stone_pickaxe: 4,
        stripped_oak_log: 8, iron_ingot: 1, bread: 8
      },
      offHand: null, playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: true, night: false, inWater: false, foes: 0 };
    died = false; strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensureTable = async () => true;
    smeltAll = async () => true;
    sticks = async () => {};
    lumber = async () => {};
    craft = async (item, count = 1) => {
      onCraft(item);
      if (item === 'oak_planks') {
        state.inventory.stripped_oak_log -= Math.ceil(count / 4);
        state.inventory.oak_planks = (state.inventory.oak_planks || 0) + count;
        return true;
      }
      if (item === 'shield') {
        state.inventory.shield = 1;
        return true;
      }
      return false;
    };
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { ensurePreNetherKit };
  `, { globals: { onCraft: (item: string) => craftedStrip.push(item) } })

  const resStrip = await ctxStrip.module.exports.ensurePreNetherKit()
  assert.ok(craftedStrip.includes('oak_planks'), `stripped_oak_log must craft oak_planks for shield; crafted=${JSON.stringify(craftedStrip)}`)
  assert.equal(resStrip.shield, true)

  // Part B: spares(240) on calm daytime surface with 6 oak_logs (24 planks-eq < 32) tops up logs before deep descent
  let choppedB = 0
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 10, y: 68, z: -10 },
      inventory: { crafting_table: 1, iron_pickaxe: 1, stone_pickaxe: 2, oak_log: 6, cobblestone: 64 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: true, night: false, inWater: false, foes: 0, pickLeft: 300 };
    died = false; strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensureTable = async () => true;
    lumber = async (n) => {
      onChop(n);
      state.inventory.oak_log = (state.inventory.oak_log || 0) + n;
    };
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { spares, getInv: () => ({ ...state.inventory }) };
  `, { globals: { onChop: (n: number) => { choppedB += n } } })

  await ctxB.module.exports.spares(240)
  const invB = ctxB.module.exports.getInv()
  assert.ok(choppedB >= 2, `spares(240) on calm surface with 6 logs (24 planks-eq) must top up to >=8 logs; chopped=${choppedB}`)
  assert.ok((invB.oak_log || 0) >= 8, `must hold >=8 logs before deep descent; got ${invB.oak_log}`)
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W66-1 (P0 — w65-l3-fullrun slot-4@31..64m, 33 min lost after cast@31m):
//       1a) At night right next to a lit portal (<=24 bl.) with food & gear,
//           loopNight enters the Nether BEFORE nightWorkStep instead of
//           idling 8 min until dawn in nightWork!
//       1b) At a deep y=-54 portal with wooden_pickaxe + cobble + table + food
//           (1 stick short of stone_pickaxe), both night & dawn enter Nether
//           on the spot instead of climbing 118 blocks up with bare hands!
//       1c) Still respects W37-1 (refuses night entry with 0 food & low hunger).
// ============================================================================

test('W123/s8: a newly cast surface portal with no food returns to the planner, including on the next turn', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 13, armor: {},
      pos: { x: 68, y: 71, z: -13 }, inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, cobblestone: 11 } };
    sit = { surface: false, night: true, foes: 0 };
    known.lava = { x: 66, y: 70, z: -13 };
    died = false;
    sense = async () => { sit.surface = !!known.portal };
    refresh = async () => {};
    log = () => {};
    STAGES.find(s => s.name === 'cast').run = async () => { calls.push('cast'); known.portal = { ...state.pos } };
    enterNether = async () => { calls.push('enter') };
    nightWorkStep = async () => { calls.push('nightWork'); return { progress: false } };
    module.exports = { loopNight, state };
  `, { env: { ND_OW_NIGHT_KIT: '1', ND_OW_PREP_NEAR: '1', ND_OW_NIGHT_WORK: '1' }, globals: { calls } })
  const api = ctx.module.exports
  assert.equal(await api.loopNight({}), undefined)
  assert.equal(await api.loopNight({}), undefined)
  assert.deepEqual(calls, ['cast'])
  api.state.inventory.bread = 4
  assert.equal(await api.loopNight({}), 'continue')
  assert.deepEqual(calls, ['cast', 'enter'])
})

test('W66-1a: loopNight enters nearby lit portal immediately at night BEFORE nightWorkStep', async () => {
  let entered = 0
  let nightWorkCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 20, armor: {},
      pos: { x: 208, y: -54, z: 104 },
      inventory: { stone_sword: 1, cooked_beef: 3, cobblestone: 164, wooden_pickaxe: 1, crafting_table: 1, stick: 1, flint_and_steel: 1 }
    };
    sit = { surface: false, night: true, foes: 0, inWater: false, buried: false, work: { sealed: true, walls: 4 } };
    died = false;
    known.portal = { x: 208, y: -54, z: 104 };
    log = () => {};
    sense = async () => {};
    enterNether = async () => { testEnter(); };
    nightWorkStep = async () => { testNw(); return { progress: false }; };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { testEnter: () => { entered++ }, testNw: () => { nightWorkCalls++ } }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, lastProgressAt: 0 }

  const flow = await ctx.module.exports.loopNight(loop)
  assert.equal(flow, 'continue')
  assert.equal(entered, 1, 'must enter nearby y=-54 portal immediately at night instead of idling in nightWork')
  assert.equal(nightWorkCalls, 0, 'must NOT call nightWorkStep when ready to enter nearby portal')
})

test('W66-1b: loopNight at dawn next to y=-54 portal with wooden_pickaxe + cobble + table + food enters Nether instead of climbing 118 bl.', async () => {
  let entered = 0
  let surfaced = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 20, armor: {},
      pos: { x: 208, y: -54, z: 104 },
      inventory: { stone_sword: 1, cooked_beef: 3, cobblestone: 164, wooden_pickaxe: 1, crafting_table: 1, stick: 1, flint_and_steel: 1 }
    };
    sit = { surface: false, night: false, foes: 0, inWater: false, buried: false };
    died = false;
    nightHeld = true;
    known.portal = { x: 208, y: -54, z: 104 };
    log = () => {};
    sense = async () => {};
    nightWorkHere = () => false;
    enterNether = async () => { testEnter(); };
    tryNightSurface = async () => { testSurf(); return true; };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { testEnter: () => { entered++ }, testSurf: () => { surfaced++ } }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, lastProgressAt: 0 }

  const flow = await ctx.module.exports.loopNight(loop)
  assert.equal(flow, 'continue')
  assert.equal(entered, 1, 'must enter y=-54 portal at dawn on the spot')
  assert.equal(surfaced, 0, 'must NOT climb 118 blocks to surface abandoning lit portal')
})

test('W66-1c: loopNight STILL refuses immediate night portal entry when 0 food and hungry (preserves W37-1)', async () => {
  let entered = 0
  let nightWorkCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 14, food: 10, armor: {},
      pos: { x: 208, y: -54, z: 104 },
      inventory: { stone_sword: 1, cobblestone: 64, stone_pickaxe: 2, crafting_table: 1, flint_and_steel: 1 }
    };
    sit = { surface: false, night: true, foes: 0, inWater: false, buried: false, work: { sealed: true, walls: 4 } };
    died = false;
    known.portal = { x: 208, y: -54, z: 104 };
    log = () => {};
    sense = async () => {};
    enterNether = async () => { testEnter(); };
    nightWorkStep = async () => { testNw(); return { progress: true }; };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { testEnter: () => { entered++ }, testNw: () => { nightWorkCalls++ } }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, lastProgressAt: 0 }

  await ctx.module.exports.loopNight(loop)
  assert.equal(entered, 0, 'must NOT enter Nether at night with 0 food and hunger 10')
  assert.equal(nightWorkCalls, 1)
})

// ============================================================================
// W66-2 (w65-l3-fullrun slot-4@53m):
//       wood stage when portal exists and cobble>=3 is already carried crafts
//       stone_pickaxe directly instead of wasting sticks on wooden_pickaxe.
// ============================================================================

test('W66-2: wood stage crafts stone_pickaxe when portal exists and cobble is already in hand', async () => {
  const crafted: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20, pos: { x: 202, y: 64, z: 75 },
      inventory: { oak_log: 5, cobblestone: 57, crafting_table: 1, stick: 2 }
    };
    sit = { surface: true, night: false, foes: 0, inWater: false };
    died = false;
    known.portal = { x: 208, y: -54, z: 104 };
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    nightGuard = async () => {};
    recoverGuard = async () => {};
    sticks = async (n) => { state.inventory.stick = Math.max(state.inventory.stick || 0, n); };
    craft = async (item, count = 1) => {
      testCraft(item);
      if (item === 'stone_pickaxe') { state.inventory.cobblestone -= 3; state.inventory.stick -= 2; state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1; return true; }
      state.inventory[item] = (state.inventory[item] || 0) + count;
      return true;
    };
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { runWood: stageRun('wood') };
  `, { globals: { testCraft: (s: string) => crafted.push(s) } })

  await ctx.module.exports.runWood()
  assert.ok(crafted.includes('stone_pickaxe'), 'must craft stone_pickaxe directly when portal exists and cobble>=3')
  assert.equal(crafted.includes('wooden_pickaxe'), false, 'must NOT waste sticks on wooden_pickaxe when cobble>=3')
})

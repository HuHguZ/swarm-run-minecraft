'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W77-1 (P0 #1 — w76-l3-fullrun slot-4@77..132m: entered Nether with 1 worn
//        stone_pickaxe, snapped it in 2m, bounced to OW y=-54 for 49m):
//       1) enterNether cooks carried RAW meat when ready FOOD < 6 (not only 0).
//       2) enterNether crafts spare stone_pickaxe(s) from bag cobble+wood
//          before stepping in when lacking iron_pickaxe.
//       3) enterNether does NOT snap a lone worn stone_pickaxe (<45 swings,
//          no wood) mining wall iron_ore right before entering.
// ============================================================================

test('W77-1a: enterNether cooks raw meat when ready FOOD < 6 and crafts spare stone_pickaxe from bag before portal enter', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let cookedCalled = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 19,
      pos: { x: 80, y: -53, z: -76 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 1, cobblestone: 32, oak_planks: 6, crafting_table: 1, cooked_chicken: 1, porkchop: 4 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, pickLeft: 30 };
    known.portal = { x: 80, y: -53, z: -76 };
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    cook = async () => {
      onCook();
      state.inventory.cooked_porkchop = 4;
      state.inventory.porkchop = 0;
    };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'craft' && p?.item === 'stick') {
        state.inventory.oak_planks -= 2;
        state.inventory.stick = (state.inventory.stick || 0) + 4;
      }
      if (m === 'craft' && p?.item === 'stone_pickaxe') {
        state.inventory.cobblestone -= 3;
        state.inventory.stick -= 2;
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1;
      }
      if (m === 'portal' && p?.mode === 'enter') {
        state.dimension = 'the_nether';
        return { status: 'done', detail: { went: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { enterNether, state };
  `, { globals: { testCalls: calls, onCook: () => { cookedCalled++ } } })

  await ctx.module.exports.enterNether()
  assert.equal(cookedCalled, 1, 'must cook carried raw porkchop when ready FOOD < 6 (even with 1 cooked_chicken & hunger 19)')
  assert.ok(ctx.module.exports.state.inventory.stone_pickaxe >= 2, 'must craft spare stone_pickaxe before entering Nether')
  const craftIdx = calls.findIndex(c => c.m === 'craft' && c.p?.item === 'stone_pickaxe')
  const enterIdx = calls.findIndex(c => c.m === 'portal' && c.p?.mode === 'enter')
  assert.ok(craftIdx >= 0 && enterIdx > craftIdx, 'spare stone_pickaxe must be crafted BEFORE portal enter')
})

test('W77-1b: enterNether does NOT risk snapping lone worn stone_pickaxe (<45 swings, no wood) on wall iron_ore', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 18,
      pos: { x: 80, y: -53, z: -76 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 1, cobblestone: 88, stick: 1, jungle_planks: 1, crafting_table: 1, cooked_mutton: 6 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, pickLeft: 25 };
    known.portal = { x: 80, y: -53, z: -76 };
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'portal' && p?.mode === 'enter') {
        state.dimension = 'the_nether';
        return { status: 'done', detail: { went: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { enterNether };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.enterNether()
  assert.equal(calls.some(c => c.m === 'mine' && /iron_ore/.test(String(c.p?.block || ''))), false,
    'must NOT mine wall iron_ore with lone worn stone_pickaxe (<45 swings) and no wood to replace it')
})

// ============================================================================
// W77-2 (P0 #2 — w76-l3-fullrun slot-1@25.3m lava death at y=-54):
//       1) deepCast near-miss 5–9/10 shore shift uses safe lateral tunnel
//          (built-in lava-edge stop), NEVER explore(block:'lava', surface:false).
//       2) cast stage at y<=-40 approaches remembered lava (horiz 5..24) via
//          safe controlled tunnel before castForKit, and clears occluded lava
//          instead of triggering portal-kit explore(surface:false) into y=-57 lava.
// ============================================================================

test('W77-2a: deepCast shifts along 5-9/10 aquifer shore with safe lateral tunnel instead of explore(surface:false)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let castCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 20,
      pos: { x: 55, y: -54, z: -23 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2, cobblestone: 64 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, pickLeft: 200 };
    deepLava = { x: 50, y: -55, z: -23 };
    died = false;
    log = () => {};
    refresh = async () => {};
    readMemory = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    recoverGuard = async () => {};
    ensurePreNetherKit = async () => {};
    castForKit = async (p) => {
      testCalls.push({ m: 'castForKit', p });
      const n = nextCast();
      if (n === 1) return { status: 'done', detail: { stopped: 'места на берегу нет: всего 8 (10)' } };
      known.portal = { x: 52, y: -54, z: -20 };
      return { status: 'done', detail: { cast: [1,2,3,4,5,6,7,8,9,10] } };
    };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'tunnel') {
        state.pos.z += 4;
        return { status: 'done', detail: { walked: 4 } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast };
  `, { globals: { testCalls: calls, nextCast: () => ++castCalls } })

  await ctx.module.exports.deepCast()
  assert.equal(calls.some(c => c.m === 'explore'), false, 'deepCast must NEVER call explore(surface:false) next to y=-54 lava')
  assert.equal(calls.some(c => c.m === 'tunnel' && c.p?.length === 6), true, 'must shift via safe 6-bl. lateral tunnel')
})

test('W77-2b: cast stage at y=-54 approaches remembered lava via safe tunnel before castForKit and avoids explore(surface:false) when occluded', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 19,
      pos: { x: 55, y: -54, z: -23 },
      armor: { head: 'golden_helmet' },
      tactics: { threatLevel: 0 },
      inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2, cobblestone: 64 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, pickLeft: 200 };
    known.lava = { x: 48, y: -56, z: -24 };
    died = false;
    log = () => {};
    refresh = async () => {};
    readMemory = async () => {};
    sense = async () => {};
    unclutter = async () => {};
    recoverGuard = async () => {};
    ensureFlint = async () => true;
    ensurePreNetherKit = async () => {};
    castForKit = async (p) => {
      testCalls.push({ m: 'castForKit', p });
      known.portal = { x: 50, y: -54, z: -23 };
      return { status: 'done', detail: { cast: [1,2,3,4,5,6,7,8,9,10] } };
    };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'tunnel' && p?.direction === 'west') {
        state.pos.x = 50;
        return { status: 'done', detail: { walked: 5, stopped: 'лава на 49,-55,-23' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { runCast: () => STAGES.find(s => s.name === 'cast').run() };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.runCast()
  assert.equal(calls.some(c => c.m === 'explore'), false, 'must NEVER call explore(surface:false) at y=-54')
  const tunIdx = calls.findIndex(c => c.m === 'tunnel' && c.p?.direction === 'west')
  const castIdx = calls.findIndex(c => c.m === 'castForKit')
  assert.ok(tunIdx >= 0 && castIdx > tunIdx, 'must dig safe west tunnel to expose remembered lava BEFORE castForKit')
})

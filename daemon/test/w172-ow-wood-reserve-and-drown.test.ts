'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W172-1a (w171-l3 s2/s3/s4 entered Nether from y=-54 with 0 logs/planks):
//   Before diving from daytime surface (y>=40) to y=-54, deepCast() guarantees
//   >= 32 planks-equiv (8 logs) even when already carrying some planks/sticks,
//   so the bot still enters the Nether with >= 16-24 planks for stone pickaxes!
// ============================================================================

test('W172-1a: deepCast gathers >=32 planks-equiv (8 logs) on daytime surface before diving to y=-54', async () => {
  // Subcase A: carries oak_planks×4 + stick×8 (would have slipped past W167) -> must mine 7 logs to reach 32 planks-equiv!
  {
    const mineCalls: any[] = []
    let descended = false
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 18,
        pos: { x: 80, y: 64, z: 0 },
        inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, stone_pickaxe: 2, cobblestone: 64, oak_planks: 4, stick: 8 }
      };
      sit = { surface: true, night: false, foes: 0, inWater: false, pickLeft: 400 };
      died = false;
      strategyInterrupted = false;
      spares = async () => {};
      refresh = async () => {};
      log = () => {};
      descend = async () => { onDescend(); state.pos.y = -54; strategyInterrupted = true; };
      act = async (method, params) => {
        if (method === 'mine') {
          onMine(params);
          state.inventory.oak_log = (state.inventory.oak_log || 0) + (params.count || 0);
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { deepCast, state };
    `, {
      globals: {
        onMine: (p: any) => mineCalls.push(p),
        onDescend: () => { descended = true }
      }
    })
    await ctx.module.exports.deepCast()
    assert.ok(mineCalls.some(m => m.block === 'any_log' && m.count === 7),
      `must mine 7 logs to reach 32 planks-equiv from 4 planks; got ${JSON.stringify(mineCalls)}`)
    assert.equal(descended, true)
  }

  // Subcase B: already carrying oak_log×8 (32 planks-equiv) -> skips extra mining and descends immediately!
  {
    const mineCalls: any[] = []
    let descended = false
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 18,
        pos: { x: 80, y: 64, z: 0 },
        inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, stone_pickaxe: 2, cobblestone: 64, oak_log: 8 }
      };
      sit = { surface: true, night: false, foes: 0, inWater: false, pickLeft: 400 };
      died = false;
      strategyInterrupted = false;
      spares = async () => {};
      refresh = async () => {};
      log = () => {};
      descend = async () => { onDescend(); state.pos.y = -54; strategyInterrupted = true; };
      act = async (method, params) => {
        if (method === 'mine') onMine(params);
        return { status: 'done', detail: {} };
      };
      module.exports = { deepCast };
    `, {
      globals: {
        onMine: (p: any) => mineCalls.push(p),
        onDescend: () => { descended = true }
      }
    })
    await ctx.module.exports.deepCast()
    assert.deepEqual(mineCalls, [], 'already carrying 8 logs (32 planks) should descend directly without extra mining')
    assert.equal(descended, true)
  }
})

// ============================================================================
// W172-1b (w171-l3 s2/s4):
//   ensurePreNetherKit preserves >= 12 planks-equiv of wood in bag once >= 2
//   stone pickaxes are ready, instead of spending the last logs/planks before
//   entering the Nether!
// ============================================================================

test('W172-1b: ensurePreNetherKit preserves >=12 planks wood reserve when crafting spare stone pickaxes at y=-54', async () => {
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20, pos: { x: 100, y: -54, z: -40 },
      inventory: {
        iron_pickaxe: 1, stone_pickaxe: 2, cobblestone: 200,
        crafting_table: 1, oak_planks: 14, stick: 0
      },
      offHand: null, playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0 };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensureTable = async () => true;
    lumber = async () => {};
    smeltAll = async () => true;
    sticks = async (need) => {
      while ((state.inventory.stick || 0) < need && (state.inventory.oak_planks || 0) >= 2) {
        state.inventory.oak_planks -= 2;
        state.inventory.stick = (state.inventory.stick || 0) + 4;
      }
    };
    craft = async (item, count = 1) => {
      if (item === 'stone_pickaxe') {
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + count;
        state.inventory.stick = Math.max(0, (state.inventory.stick || 0) - 2 * count);
        state.inventory.cobblestone = Math.max(0, (state.inventory.cobblestone || 0) - 3 * count);
        return true;
      }
      return false;
    };
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { ensurePreNetherKit, state };
  `)

  await ctx.module.exports.ensurePreNetherKit()
  const inv = ctx.module.exports.state.inventory
  assert.ok((inv.oak_planks || 0) >= 12,
    `must preserve >=12 planks for Nether pickaxe crafting, left with ${inv.oak_planks} planks`)
  assert.ok((inv.stone_pickaxe || 0) >= 3, 'should still craft 1 spare stone_pickaxe from the 2 spendable planks above reserve')
})

// ============================================================================
// W172-1c (w171-l3 s2@36..150m):
//   toSurface() underground below y=0 with 0 pickaxes and stone+wood in bag
//   calls ensurePick() BEFORE climbing so it never climbs bare-handed through deepslate!
// ============================================================================

test('W172-1c: toSurface crafts a pickaxe before climbing from y=-54 when bag has stone and wood', async () => {
  const order: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 18, pos: { x: 95, y: -54, z: -53 },
      inventory: { cobbled_deepslate: 150, oak_planks: 8, crafting_table: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    spares = async () => {};
    ensurePick = async () => {
      onStep('ensurePick');
      state.inventory.stone_pickaxe = 1;
      return true;
    };
    act = async (method) => {
      onStep('act:' + method);
      sit.surface = true;
      state.pos.y = 64;
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, { globals: { onStep: (s: string) => order.push(s) } })

  const ok = await ctx.module.exports.toSurface(2)
  assert.equal(ok, true)
  assert.equal(order[0], 'ensurePick', `ensurePick must run BEFORE any climb action; got ${JSON.stringify(order)}`)
})

// ============================================================================
// W172-2a (w171-l3 s1@66..67.3m drowned at (-40,60,-105)):
//   When foodRun's walkAway() lands in water and is TACTICAL-interrupted,
//   foodRun must break immediately and NEVER chain a 2nd walkAway(48, Math.PI)
//   underwater!
// ============================================================================

test('W172-2a: foodRun breaks immediately when walkAway lands in water or is TACTICAL-interrupted', async () => {
  const walks: number[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 11, food: 11, pos: { x: -26, y: 64, z: -105 },
      inventory: { stone_sword: 1, cobblestone: 81 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
    known.portal = { x: 20, y: 64, z: 10 };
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
    walkAway = async (dist) => {
      onWalk(dist);
      sit.inWater = true;
      state.pos = { x: -44, y: 61, z: -111 };
      return { status: 'interrupted', code: 'TACTICAL', detail: {} };
    };
    act = async (method) => {
      if (method === 'observe') return { status: 'done', detail: { entities: [], blocks: [] } };
      return { status: 'done', detail: {} };
    };
    module.exports = { foodRun };
  `, { env: { ND_OW_PREP_NEAR: '1' }, globals: { onWalk: (d: number) => walks.push(d) } })

  await ctx.module.exports.foodRun()
  assert.deepEqual(walks, [64], `must NOT chain a 2nd walkAway underwater after TACTICAL; got ${JSON.stringify(walks)}`)
})

// ============================================================================
// W172-2b (w171-l3 s1@62..64m):
//   In guards.ts rest(), when floating in surface water (y=62) and
//   surface(preferPillar:false) reports a dry bank (-28,65,-102) in note,
//   walk directly to that dry bank (and pillar out if needed) BEFORE blind
//   walkAway(12) back into open water!
// ============================================================================

test('W172-2b: rest() in surface water uses dry bank from surface note before blind walkAway into ocean', async () => {
  const actions: Array<{ m: string; p: any }> = []
  let walkAways = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 11, food: 11, pos: { x: -27, y: 62, z: -101 },
      inventory: { cobblestone: 81, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: true, night: false, inWater: true, foes: 0, buried: false };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    walkAway = async () => { onWalkAway(); return { status: 'done', detail: {} }; };
    refugeRun = async () => ({ status: 'done', detail: {} });
    quickHunt = async () => {};
    cook = async () => {};
    act = async (method, params = {}) => {
      onAct(method, params);
      if (method === 'surface' && !params.preferPillar) {
        return {
          status: 'done',
          detail: {
            note: 'Я всё ещё в воде на -27,62,-101: ближайшее сухое место -28,65,-102 — уведи меня туда mc_goto x=-28 y=65 z=-102'
          }
        };
      }
      if (method === 'goto' && params.x === -28 && params.y === 65 && params.z === -102) {
        sit.inWater = false;
        state.pos = { x: -28, y: 65, z: -102 };
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, {
    globals: {
      onAct: (m: string, p: any) => actions.push({ m, p }),
      onWalkAway: () => { walkAways++ }
    }
  })

  await ctx.module.exports.rest(16)
  const dryGoto = actions.find(a => a.m === 'goto' && a.p.x === -28 && a.p.y === 65 && a.p.z === -102)
  assert.ok(dryGoto, `must walk directly to parsed dry bank (-28,65,-102); actions=${JSON.stringify(actions)}`)
  assert.equal(walkAways, 0, 'must NOT blindly walkAway back into open ocean once dry bank exits water')
})

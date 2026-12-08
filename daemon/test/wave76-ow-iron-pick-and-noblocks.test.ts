'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W76-1 (P0 #1 — w75-l3-fullrun slot-3@79..149m: 69 min lost climbing y=-54
//        bare-handed with raw_iron×3, coal×3, furnace×1, crafting_table×1, stick×2):
//       1) loopChores smelts raw_iron->iron_pickaxe in place after Nether return
//          (and handles logs->planks for stone_pickaxe too).
//       2) toSurface smelts raw_iron->iron_pickaxe before falling back to
//          bare-handed surface(hand:true).
// ============================================================================

test('W76-1a: loopChores smelts raw_iron×3 and crafts iron_pickaxe on Nether return instead of bare-handed climb', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 20,
      pos: { x: 175, y: -54, z: -109 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { raw_iron: 3, coal: 3, furnace: 1, crafting_table: 1, stick: 2, crimson_planks: 1, netherrack: 60 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0 };
    known.portal = { x: 175, y: -54, z: -109 };
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'smelt' && p?.input === 'raw_iron') {
        state.inventory.raw_iron -= p.count;
        state.inventory.iron_ingot = (state.inventory.iron_ingot || 0) + p.count;
      }
      if (m === 'craft' && p?.item === 'iron_pickaxe') {
        state.inventory.iron_ingot -= 3;
        state.inventory.stick -= 2;
        state.inventory.iron_pickaxe = 1;
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { loopChores, state };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.loopChores({ cooling: () => false })
  assert.equal(calls.some(c => c.m === 'smelt' && c.p?.input === 'raw_iron' && c.p?.count === 3), true, 'must smelt 3 raw_iron')
  assert.equal(calls.some(c => c.m === 'craft' && c.p?.item === 'iron_pickaxe'), true, 'must craft iron_pickaxe')
  assert.equal(ctx.module.exports.state.inventory.iron_pickaxe, 1)
})

test('W76-1b: toSurface smelts raw_iron×3 and crafts iron_pickaxe before calling surface(hand:false)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 20,
      pos: { x: 175, y: -54, z: -109 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { raw_iron: 3, coal: 3, furnace: 1, crafting_table: 1, stick: 2, netherrack: 60 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0 };
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    spares = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'smelt' && p?.input === 'raw_iron') {
        state.inventory.raw_iron -= p.count;
        state.inventory.iron_ingot = (state.inventory.iron_ingot || 0) + p.count;
        return { status: 'done', detail: {} };
      }
      if (m === 'craft' && p?.item === 'iron_pickaxe') {
        state.inventory.iron_ingot -= 3;
        state.inventory.stick -= 2;
        state.inventory.iron_pickaxe = 1;
        return { status: 'done', detail: {} };
      }
      if (m === 'surface') {
        sit.surface = true;
        return { status: 'done', detail: { out: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, { globals: { testCalls: calls } })

  const ok = await ctx.module.exports.toSurface(1)
  assert.equal(ok, true)
  const surfCall = calls.find(c => c.m === 'surface')
  assert.ok(surfCall, 'must call surface after crafting iron_pickaxe')
  assert.equal(surfCall.p?.hand, false, 'must climb WITH iron_pickaxe (hand:false), never bare-handed!')
  assert.equal(surfCall.p?.preferPillar, true, 'must allow preferPillar:true once iron_pickaxe is crafted')
})

// ============================================================================
// W76-2 (P0 #2 — w75-l3-fullrun slot-1@130..150m):
//       At hp=2, 0 food, 0 blocks at night, loopNight must NOT spin
//       shelter/refuge NO_BLOCKS every 20s; after 1 NO_BLOCKS at the same spot
//       with foes===0, it skips refuge and waits calmly until dawn.
// ============================================================================

test('W76-2: loopNight throttles repeated refuge NO_BLOCKS at critical hp=2 without foes at night', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 1_000_000
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 2,
      food: 13,
      pos: { x: 17, y: 85, z: -1 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 1 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, tod: 18000 };
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'refuge') return { status: 'done', code: 'NO_BLOCKS', detail: { stopped: 'NO_BLOCKS: лечиться нечем' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopNight, sit };
  `, {
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  const loop = { lastProgressAt: 0 }

  // 1st turn: calls refuge -> gets NO_BLOCKS -> records spot & waits 45s
  await ctx.module.exports.loopNight(loop)
  assert.equal(calls.filter(c => c.m === 'refuge').length, 1, '1st turn tries refuge once')
  assert.equal(calls[calls.length - 1]?.m, 'wait')
  assert.equal(calls[calls.length - 1]?.p?.seconds, 45)

  // 2nd turn (45s later, same spot, foes===0): skips refuge NO_BLOCKS completely -> clean wait!
  calls.length = 0
  nowMs += 45_000
  await ctx.module.exports.loopNight(loop)
  assert.equal(calls.filter(c => c.m === 'refuge').length, 0, '2nd turn at same NO_BLOCKS spot must NOT spam refuge')
  assert.equal(calls[0]?.m, 'wait')
  assert.equal(calls[0]?.p?.seconds, 60)

  // If a foe appears -> still allowed to invoke refuge immediately!
  calls.length = 0
  ctx.module.exports.sit.foes = 1
  await ctx.module.exports.loopNight(loop)
  assert.equal(calls.filter(c => c.m === 'refuge').length, 1, 'must still run refuge when foes > 0')
})

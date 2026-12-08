'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W67-1 (P0 — w66-l3-fullrun slot-1@11..16.3m, historic Nether@11m record
//       killed by "БЛОКЕР: Ад — 12 циклов восстановления подряд без прогресса"
//       on floating portal platform (1,73,6) with oak_log + stripped_oak_log
//       and 0 solid full blocks!):
//       1a) loopIdle converts carried logs/stems into planks (>=4 solid blocks),
//           retries nearby portal enter, resets pauses & netherRecoveryEmpty!
//       1b) When blocks>=4 exist and recovery still stalls on floating platform,
//           loopIdle tries explicit bridge:true goto breakout and resets pauses
//           on >=2.5 bl. movement instead of hitting 12-cycle blocker!
// ============================================================================

test('W67-1a: loopIdle converts carried oak_log/stripped_oak_log into planks on stalled Nether recovery and retries portal enter', async () => {
  const crafted: Array<{ item: string; count: number }> = []
  const acts: Array<{ m: string; p: any }> = []
  let resets = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 1, y: 73, z: 6 },
      inventory: { oak_log: 1, stripped_oak_log: 1, stone_pickaxe: 1, bread: 6, oak_stairs: 2, sand: 2 }
    };
    sit = { inLava: false, onFire: false, inWater: false, buried: false, foes: 0 };
    died = false;
    known.netherPortal = { x: 1, y: 74, z: 6 };
    log = () => {};
    refresh = async () => {};
    changeNetherCause = async () => true;
    continueFortressChoice = async () => false;
    craft = async (item, count) => {
      testCraft(item, count);
      if (item === 'oak_planks') {
        state.inventory.oak_planks = (state.inventory.oak_planks || 0) + count;
        return true;
      }
      return false;
    };
    act = async (m, p) => {
      testAct(m, p);
      if (m === 'portal' && p?.mode === 'enter') state.dimension = 'overworld';
      return { status: 'done', detail: {} };
    };
    module.exports = { loopIdle, getDim: () => state.dimension, getPlanks: () => state.inventory.oak_planks || 0 };
  `, {
    env: { ND_NE_RECOVER: '1' },
    globals: {
      testCraft: (item: string, count: number) => crafted.push({ item, count }),
      testAct: (m: string, p: any) => acts.push({ m, p })
    }
  })
  const loop: any = {
    fails: new Map(), failureKey: (n: string) => n, cooling: () => false,
    resetPauses: () => { resets++ }, lastProgressAt: 0, netherRecoveryEmpty: 0
  }

  const flow = await ctx.module.exports.loopIdle(loop, [], 0)
  assert.equal(flow, 'continue', 'must NOT abort run with 12-cycle blocker when logs can become planks')
  assert.equal(ctx.module.exports.getPlanks(), 8, 'must convert oak_log + stripped_oak_log into 8 oak_planks')
  assert.ok(acts.some(a => a.m === 'portal' && a.p?.mode === 'enter'), 'must retry portal enter after crafting floor blocks')
  assert.equal(ctx.module.exports.getDim(), 'overworld')
  assert.equal(loop.netherRecoveryEmpty, 0)
  assert.equal(resets, 1)
})

test('W67-1b: loopIdle tries bridge:true breakout when stalled in Nether with blocks>=4 and resets counter on movement', async () => {
  const acts: Array<{ m: string; p: any }> = []
  let resets = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 1, y: 73, z: 6 },
      inventory: { oak_planks: 8, stone_pickaxe: 1, bread: 6 }
    };
    sit = { inLava: false, onFire: false, inWater: false, buried: false, foes: 0 };
    died = false;
    known.netherPortal = { x: 1, y: 74, z: 6 };
    log = () => {};
    refresh = async () => {};
    changeNetherCause = async () => true;
    continueFortressChoice = async () => false;
    act = async (m, p) => {
      testAct(m, p);
      if (m === 'goto' && p?.bridge === true) { state.pos.x += 8; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { loopIdle };
  `, {
    env: { ND_NE_RECOVER: '1' },
    globals: { testAct: (m: string, p: any) => acts.push({ m, p }) }
  })
  const loop: any = {
    fails: new Map(), failureKey: (n: string) => n, cooling: () => false,
    resetPauses: () => { resets++ }, lastProgressAt: 0, netherRecoveryEmpty: 1
  }

  const flow = await ctx.module.exports.loopIdle(loop, [], 0)
  assert.equal(flow, 'continue')
  assert.ok(acts.some(a => a.m === 'goto' && a.p?.bridge === true), 'must attempt explicit bridge:true goto off floating platform')
  assert.equal(loop.netherRecoveryEmpty, 0, 'must reset empty recovery counter after >=2.5 bl. breakout')
  assert.equal(resets, 1)
})

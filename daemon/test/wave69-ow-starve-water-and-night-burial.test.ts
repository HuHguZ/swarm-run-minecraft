'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'
import { quickBreak } from '../src/mining/dig-core'

test('emergency drift can pay the native hand-dig time for granite under water without consuming ore', () => {
  const registry = require('minecraft-data')('1.21.11')
  const Block = require('prismarine-block')('1.21.11')
  const granite = Block.fromStateId(registry.blocksByName.granite.defaultState)
  const ore = Block.fromStateId(registry.blocksByName.iron_ore.defaultState)
  const bot = { inventory: { items: () => [] } }
  const ms = granite.digTime(null, false, false, false, [], {})
  assert.ok(ms > 1500 && ms < 20000)
  assert.equal(quickBreak(bot, granite), false)
  assert.equal(quickBreak(bot, granite, ms - 1), false)
  assert.equal(quickBreak(bot, granite, ms), true)
  assert.equal(quickBreak(bot, ore, 20000), false)
})

// ============================================================================
// W69-1 (P0 #1 — w68-l3-fullrun slot-3@64.1m WATCHDOG:food, 2 551 lines):
//       At hp=1, food=13, 0 carried food underground during daytime, when
//       tunnel up (allowLowHp:true) stops on "water за потолком — не вскрываю",
//       toSurface digs a sealed 8-bl. horizontal shift (allowLowHp:true) out
//       from under the overhead water and retries tunnel up to the surface!
// ============================================================================

test('W69-1: toSurface shifts 8 bl. horizontally (allowLowHp) when starving hp=1 tunnel up hits overhead water', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let shifted = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 13,
      pos: { x: 356, y: 24, z: -144 },
      inventory: { stone_pickaxe: 2, cobblestone: 139, dirt: 32 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensurePick = async () => true;
    spares = async () => {};
    act = async (m, p) => {
      testCall(m, p);
      if (m === 'surface') return { status: 'done', detail: { out: false, stopped: 'здоровья 1 — критически мало, дальше не лезу' } };
      if (m === 'tunnel' && p?.direction === 'up') {
        if (!isShifted()) return { status: 'done', detail: { stopped: 'water за потолком — не вскрываю' } };
        state.pos.y = 64;
        sit.surface = true;
        return { status: 'done', detail: { climbed: 40 } };
      }
      if (m === 'tunnel' && p?.direction !== 'up' && p?.allowLowHp === true) {
        markShifted();
        state.pos.x += 8;
        return { status: 'done', detail: { walked: 8, dug: 16 } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, {
    globals: {
      testCall: (m: string, p: any) => calls.push({ m, p }),
      isShifted: () => shifted >= 2,
      markShifted: () => { shifted++ }
    }
  })

  const ok = await ctx.module.exports.toSurface(4)
  assert.equal(ok, true, 'must shift out from under overhead water and climb to surface')
  const horiz = calls.find(c => c.m === 'tunnel' && c.p?.direction !== 'up')
  assert.ok(horiz, 'must run horizontal sealed tunnel shift')
  assert.equal(horiz.p.allowLowHp, true, 'horizontal shift must pass allowLowHp:true')
  assert.equal(horiz.p.length, 8)
  const ups = calls.filter(c => c.m === 'tunnel' && c.p?.direction === 'up')
  assert.equal(ups.length, 3, 'must retry tunnel up after each horizontal shift')
  assert.deepEqual(calls.filter(c => c.m === 'tunnel' && c.p?.direction !== 'up').map(c => c.p.direction),
    [horiz.p.direction, horiz.p.direction], 'W127/s26: two clear legs continue out from under the same lake')
})

// ============================================================================
// W69-2 (P1 — w68-l3-fullrun slot-2@13.6m crash from loopNight -> waitDugOut):
//       loopNight catches non-stopCampaign errors from waitDugOut() (e.g.
//       death interrupt from act) instead of crashing the campaign process,
//       while still propagating stopCampaign!
// ============================================================================

test('W69-2: loopNight safely catches non-stopCampaign waitDugOut throw and still propagates stopCampaign', async () => {
  let stopFlag = false
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 7, food: 12, armor: {},
      pos: { x: 35, y: 69, z: -9 }, inventory: { stone_pickaxe: 1 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: true, work: { sealed: false, walls: 4 } };
    died = false;
    log = () => {};
    sense = async () => {};
    waitDugOut = async () => {
      const err = new Error('умер — этап прерван');
      if (isStop()) err.stopCampaign = true;
      else died = true;
      throw err;
    };
    module.exports = { loopNight, resetDied: () => { died = false; } };
  `, {
    env: { ND_NIGHT_HOLD: '1' },
    globals: { isStop: () => stopFlag }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, lastProgressAt: 0 }

  const flow = await ctx.module.exports.loopNight(loop)
  assert.equal(flow, 'continue', 'must return continue cleanly when waitDugOut throws death error')

  stopFlag = true
  ctx.module.exports.resetDied()
  await assert.rejects(() => ctx.module.exports.loopNight(loop), /умер/)
})

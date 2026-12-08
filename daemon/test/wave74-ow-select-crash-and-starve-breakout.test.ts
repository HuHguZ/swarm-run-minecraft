'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W74-1 (P0 CRASH — w73-l3-fullrun slot-2@22.3m exit=1):
//       loopSelect surface lava scan before DeepLavaPortal must:
//       1a) skip when hp<=8 / weakAndHungry (no crash after water@22m hp=7!),
//       1b) catch any non-stopCampaign throw from act() cleanly if it runs!
// ============================================================================

test('W74-1a: loopSelect skips surface lava scan before DeepLavaPortal when hp<=8 (no water@22m crash)', async () => {
  let obsCalls = 0
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 7, food: 14, pos: { x: 38, y: 61, z: -190 }, inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 1 } };
    sit = { surface: true, night: false, dusk: false, inLava: false, onFire: false, inWater: false, foes: 0 };
    died = false;
    known.portal = null; known.lava = null;
    log = () => {};
    intelligence.select = async () => ({ stage: { name: 'cast', pauseKey: 'DeepLavaPortal' }, strategy: { id: 'DeepLavaPortal' } });
    act = async (m) => { if (m === 'observe') testObs(); throw new Error('хп 7 и еды нет — бросаю «water», сначала еда'); };
    module.exports = { loopSelect };
  `, { globals: { testObs: () => { obsCalls++ } } })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false }

  const res = await ctx.module.exports.loopSelect(loop)
  assert.equal(obsCalls, 0, 'must NOT launch surface lava observe/explore at hp=7')
  assert.equal(res.s?.pauseKey, 'DeepLavaPortal')
})

test('W74-1b: loopSelect catches non-stopCampaign act throw during daytime surface lava scan without crashing', async () => {
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 16, food: 18, pos: { x: 38, y: 63, z: -190 }, inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 1 } };
    sit = { surface: true, night: false, dusk: false, inLava: false, onFire: false, inWater: false, foes: 0 };
    died = false;
    known.portal = null; known.lava = null;
    log = () => {};
    intelligence.select = async () => ({ stage: { name: 'cast', pauseKey: 'DeepLavaPortal' }, strategy: { id: 'DeepLavaPortal' } });
    act = async () => { throw new Error('хп 7 и еды нет — бросаю «water», сначала еда'); };
    module.exports = { loopSelect };
  `)
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false }

  const res = await ctx.module.exports.loopSelect(loop)
  assert.equal(res, 'continue', 'must catch non-stopCampaign throw and return continue cleanly')
})

// ============================================================================
// W74-2 (P0 — w73-l3-fullrun slot-1@73m, hp=7 food=0 foes=0 12-cycle blocker):
//       loopIdle runs calm physical breakout even at hp=7 (5<=hp<12, foes===0)
//       aimed toward known.netherPortal and resets counter on movement!
// ============================================================================

test('W74-2: loopIdle runs portal-directed breakout at hp=7 food=0 foes=0 instead of hitting 12-cycle blocker', async () => {
  const acts: Array<{ m: string; p: any }> = []
  let resets = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 7, food: 0, pos: { x: -76, y: 77, z: 77 },
      inventory: { netherrack: 32, stone_pickaxe: 1 }
    };
    sit = { inLava: false, onFire: false, inWater: false, buried: false, foes: 0 };
    died = false;
    known.netherPortal = { x: 1, y: 74, z: 7 };
    log = () => {};
    refresh = async () => {};
    changeNetherCause = async () => true;
    continueFortressChoice = async () => false;
    act = async (m, p) => {
      testAct(m, p);
      if (m === 'goto' && p?.bridge === true) { state.pos.x += 10; return { status: 'done', detail: {} }; }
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
  const g = acts.find(a => a.m === 'goto' && a.p?.bridge === true)
  assert.ok(g, 'must run bridge breakout at hp=7 when foes===0')
  assert.ok(g.p.x > -76, 'must aim breakout east toward portal (1,74,7) from (-76,77,77)')
  assert.equal(loop.netherRecoveryEmpty, 0)
  assert.equal(resets, 1)
})

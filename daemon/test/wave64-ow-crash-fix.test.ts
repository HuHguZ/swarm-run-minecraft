'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

test('night shelter after returning home no longer belongs to the completed supply trip', async () => {
  const stages: string[] = []
  const ctx = campaignVm(`
    detached = true
    ws.close = () => {}
    state = { dimension: 'overworld', inventory: {}, health: 20, playPolicy: { mode: 'speedrun' } }
    sit = { night: true }
    act = refresh = readMemory = sense = loopChores = async () => {}
    seamSnapshot = log = () => {}
    let turns = 0
    loopNight = async () => recordStage(stage)
    loopSelect = async () => ++turns === 1 ? { s: {} } : 'break'
    loopStage = async () => { setStage('ReturnHomeForSupply'); state.health = 5 }
    module.exports = { runCampaign }
  `, { globals: { recordStage: (stage: string) => { stages.push(stage) } } })
  await ctx.module.exports.runCampaign()
  assert.deepEqual(stages, ['-', '-'])
})

// ============================================================================
// W64-1 (P0 CRASH — w63-l3-fullrun slot-3@26.9m exit=1):
//       Error: не вышел наверх — отход поверху не запускаю
//       at awayFrom -> descend (underground.ts) -> deepCast -> loopSelect.
//       Verify all three layers safely catch & normalize non-stopCampaign
//       errors without crashing the campaign process, while still propagating
//       stopCampaign errors and preserving campaign-travel's /воды/ contract!
// ============================================================================

test('W64-1a: descend catches awayFrom surface-exit throw and normalizes to /не смог отойти от воды/', async () => {
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 18, pos: { x: 318, y: 13, z: -127 }, inventory: { stone_pickaxe: 2, cobblestone: 32 } };
    sit = { surface: false, night: false, foes: 0, inWater: false, pickLeft: 200 };
    died = false;
    log = () => {};
    recoverGuard = async () => {};
    spares = async () => {};
    refresh = async () => {};
    ensurePick = async () => true;
    sense = async () => {};
    awayFrom = async () => { throw new Error('не вышел наверх — отход поверху не запускаю'); };
    act = async (m) => {
      if (m === 'dig_down') return { status: 'done', detail: { stopped: 'вода у 318,13,-129 — дальше не копаю' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { descend };
  `)

  await assert.rejects(
    ctx.module.exports.descend(-54, { stopAtLava: true }),
    /не смог отойти от воды.*не вышел наверх/,
    'descend must normalize awayFrom surface-exit error into /не смог отойти от воды/'
  )
})

test('W64-1b: deepCast catches descend water/awayFrom throw and bypasses laterally instead of crashing', async () => {
  let descendCalls = 0
  let tunnelCalls = 0
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 18, pos: { x: 308, y: 43, z: -95 }, inventory: { stone_pickaxe: 2, water_bucket: 1, flint_and_steel: 1, cobblestone: 32 } };
    sit = { surface: false, night: false, foes: 0, inWater: false, pickLeft: 200 };
    died = false;
    strategyInterrupted = false;
    known.portal = null; known.lava = null;
    deepLava = null;
    log = () => {};
    spares = async () => {};
    descend = async () => {
      testDescend();
      throw new Error('не смог отойти от воды — спуск здесь прекращаю (не вышел наверх — отход поверху не запускаю)');
    };
    act = async (m) => {
      if (m === 'tunnel') { testTunnel(); return { status: 'interrupted', code: 'TACTICAL', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast };
  `, { globals: { testDescend: () => { descendCalls++ }, testTunnel: () => { tunnelCalls++ } } })

  await assert.doesNotReject(() => ctx.module.exports.deepCast(), 'deepCast must NEVER crash on descend throw')
  assert.equal(descendCalls, 1)
  assert.equal(tunnelCalls, 1, 'must try lateral bypass tunnel after descend failure')
})

test('W64-1c: loopSelect catches non-stopCampaign deepCast throw cleanly and still rethrows stopCampaign', async () => {
  const logs: string[] = []
  let throwStop = false
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 18, pos: { x: 308, y: 20, z: -95 }, inventory: { stone_pickaxe: 2, water_bucket: 1, flint_and_steel: 1 } };
    sit = { surface: false, night: false, foes: 0, inLava: false, onFire: false, inWater: false };
    died = false;
    known.portal = null; known.lava = null;
    skyLavaSeen = null;
    log = (s) => testLog(s);
    deepCast = async () => {
      const err = new Error('не вышел наверх — отход поверху не запускаю');
      if (isStop()) err.stopCampaign = true;
      throw err;
    };
    intelligence.select = async () => ({ stage: { name: 'cast', pauseKey: 'ScoutLava' }, strategy: { id: 'ScoutLava' } });
    module.exports = { loopSelect };
  `, {
    env: { ND_OW_DEEP_LAVA: '1' },
    globals: { testLog: (s: string) => logs.push(s), isStop: () => throwStop }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false }

  const res = await ctx.module.exports.loopSelect(loop)
  assert.equal(res, 'continue', 'loopSelect must recover cleanly to main loop on deepCast error')
  assert.ok(logs.some(l => l.includes('глубокое литьё из loopSelect прервалось')), 'must log caught error')

  // stopCampaign must STILL propagate!
  throwStop = true
  loop.deepRedirectCount = 0
  loop.deepRedirectStall = null
  await assert.rejects(() => ctx.module.exports.loopSelect(loop), /не вышел наверх/)
})

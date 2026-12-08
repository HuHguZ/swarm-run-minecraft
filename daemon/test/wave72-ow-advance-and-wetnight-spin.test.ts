'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W72-1 (P0 #1 — w71-l3-fullrun slot-3, 13 562 lines):
//       loopIdle stops 0-move / 0-ms `fortress mode=advance` spin when
//       !cooling('nether') by marking emptyProbe + blockedSearch.frontier
//       and falling through to changeNetherCause instead of returning continue!
// ============================================================================

test('W72-1: loopIdle stops 0-move 0-ms fortress advance spin and falls through to changeNetherCause', async () => {
  let advCalls = 0
  let recoverCalls = 0
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 8, food: 6, pos: { x: -7, y: 47, z: 0 }, inventory: { stone_pickaxe: 1 } };
    sit = { inLava: false, onFire: false, inWater: false, buried: false, foes: 0 };
    died = false;
    known.fortress = { x: -20, y: 50, z: 10 };
    log = () => {};
    refresh = async () => {};
    readMemory = async () => {};
    continueFortressChoice = async () => false;
    changeNetherCause = async (onProg) => { testRecover(); onProg('ok'); return true; };
    act = async (m, p) => {
      if (m === 'fortress' && p?.mode === 'advance') { testAdv(); return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { loopIdle };
  `, {
    env: { ND_NE_RECOVER: '1', ND_FORTRESS_FRONTIER: '1' },
    globals: { testAdv: () => { advCalls++ }, testRecover: () => { recoverCalls++ } }
  })
  const blocked = { observed: 'prev', origin: { x: -7, y: 47, z: 0 }, frontier: 'other' }
  const loop: any = {
    fails: new Map([['nether', blocked]]),
    failureKey: (n: string) => n,
    cooling: () => false, // !cooling('nether') previously caused infinite continue spin!
    resetPauses: () => {},
    lastProgressAt: 0,
    netherRecoveryEmpty: 0
  }

  await ctx.module.exports.loopIdle(loop, [], 0)
  assert.equal(advCalls, 1, 'runs fortress advance once')
  assert.equal(recoverCalls, 1, 'must fall through to changeNetherCause on 0-move advance')

  // Second call at same cell -> emptyProbe suppresses repeat fortress advance completely!
  await ctx.module.exports.loopIdle(loop, [], 0)
  assert.equal(advCalls, 1, 'must NOT repeat 0-move fortress advance at the same cell')
  assert.equal(recoverCalls, 2)
})

// ============================================================================
// W72-2 (P0 #2 — w71-l3-fullrun slot-1, 9 555 lines):
//       loopNight when wet shelter enter/box/refuge fails and flee() moves 0
//       blocks (foes===0) steps off the wet cell via walkAway(12) (or wait 10s
//       if blocked) instead of spinning 9 555 lines in 1 second!
// ============================================================================

test('W72-2: loopNight steps off wet surface cell via goto or throttles wait(10) when flee moves 0 bl.', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 18, armor: {}, pos: { x: -25, y: 64, z: 11 }, inventory: { stone_pickaxe: 1 } };
    sit = { surface: true, night: true, inWater: false, foes: 0, buried: false };
    died = false;
    known.portal = null;
    log = () => {};
    sense = async () => {};
    nightWorkStep = async () => null;
    act = async (m, p) => {
      testCall(m + ':' + (p?.mode || p?.seconds || ''));
      if (m === 'shelter' && p?.mode === 'enter') return { status: 'done', detail: { stopped: 'вода в стенке ямы — тут не копаю' } };
      if (m === 'shelter' && p?.mode === 'box') return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: не хватит блоков' } };
      if (m === 'refuge') return { status: 'done', detail: { stayed: false } };
      return { status: 'done', detail: {} };
    };
    module.exports = { loopNight };
  `, {
    env: { ND_NIGHT_HOLD: '1', ND_OW_NIGHT_WORK: '0' },
    globals: { testCall: (s: string) => calls.push(s) }
  })
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, lastProgressAt: 0 }

  await ctx.module.exports.loopNight(loop)
  assert.ok(calls.includes('flee:'), 'still calls flee first (preserves W21-4)')
  assert.ok(calls.includes('goto:'), 'must call goto off wet cell when flee moves 0 blocks at foes===0')
  assert.ok(calls.includes('wait:10'), 'must throttle with wait(10) if still unable to move off wet cell')
})

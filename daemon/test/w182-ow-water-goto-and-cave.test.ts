'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W182-1 (w181-l3 s3@21.8m drowned at (214,48,-294): surface(preferPillar:true)
//   was interrupted by TACTICAL with "Я всё ещё в воде ... голова под водой ...
//   ближайшее сухое место 205,45,-293" -> toSurface ran goto(205,45,-293,
//   surface:false) underwater -> DIED on preflight):
//   When surface is interrupted while submerged ("голова под водой" / inWater),
//   toSurface MUST call leaveWater() FIRST and NEVER launch underwater goto!
// ============================================================================

test('W182-1: toSurface calls leaveWater() instead of underwater goto(dryLedge) after submerged TACTICAL surface', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let surfCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 19, oxygen: 6,
      pos: { x: 213, y: 45, z: -293 },
      inventory: { stone_pickaxe: 2, cobblestone: 66 },
      tactics: { threatLevel: 3 }
    };
    sit = { surface: false, night: false, inWater: true, inLava: false, foes: 0, work: { roof: true } };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    spares = async () => {};
    ensurePick = async () => true;
    shaftHome = async () => false;
    leaveWater = async () => {
      onCall('leaveWater', {});
      sit.inWater = false;
      state.pos.y = 48;
      return true;
    };
    act = async (m, p) => {
      onCall(m, p);
      if (m === 'surface') {
        if (nextSurf() === 1) {
          return {
            status: 'interrupted',
            code: 'TACTICAL',
            detail: {
              stopped: 'прервано',
              note: 'вверх ни на блок: прервано. Я всё ещё в воде на 213,45,-293, голова под водой, и сама она с меня не сойдёт: ближайшее сухое место 205,45,-293 — уведи меня туда mc_goto x=205 y=45 z=-293 и зови подъём'
            }
          };
        }
        sit.surface = true;
        return { status: 'done', detail: { out: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, { globals: { onCall: (m: string, p: any) => calls.push({ m, p }), nextSurf: () => ++surfCalls } })

  const ok = await ctx.module.exports.toSurface(3)
  assert.equal(ok, true, `toSurface must escape water via leaveWater and surface cleanly; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'goto'), false, `must NEVER call underwater goto(dryLedge) when head is submerged after TACTICAL; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'leaveWater'), `must invoke leaveWater() first; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W182-2 (leaveWater oxygen<=8 critical-air margin):
//   Under a flooded cave ceiling with oxygen=8 (4 bubbles) and pickaxe,
//   leaveWater skips slow refuge(shore) and digs upward air pocket immediately.
// ============================================================================

test('W182-2: leaveWater at oxygen=8 under flooded cave ceiling skips refuge(shore) and digs air pocket', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 18, oxygen: 8,
      pos: { x: 213, y: 45, z: -293 },
      inventory: { stone_pickaxe: 1, cobblestone: 32 },
      tactics: { threatLevel: 1 }
    };
    sit = { surface: false, night: false, inWater: true, inLava: false, onFire: false, foes: 0, work: { roof: true } };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p) => {
      onCall(m, p);
      if (m === 'tunnel' && p?.direction === 'up') { sit.inWater = false; state.pos.y += 3; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater, resetUndergroundWaterState };
  `, { globals: { onCall: (m: string, p: any) => calls.push({ m, p }) } })

  ctx.module.exports.resetUndergroundWaterState()
  const ok = await ctx.module.exports.leaveWater()
  assert.equal(ok, true)
  assert.equal(calls.some(c => c.m === 'refuge'), false, `must skip refuge(shore) at oxygen=8; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'tunnel' && c.p?.direction === 'up'), `expected immediate tunnel(up) air pocket; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W182-3 (w181-l3 s4@106.7m: y=-32, hp=3, 0 pickaxes, 0 food):
//   A) rest() bare-hand tunnel(up) loop breaks immediately when tunnel stops
//      with "рядом враг — подъём бросаю" even if y increased by >=2.
//   B) wood stage skips shelter(mode:'exit') deep underground (y<40) without
//      a pickaxe at critical hp<=4 so it doesn't break out into a Skeleton!
// ============================================================================

test('W182-3: bare-hand rest climb stops on "рядом враг" and wood skips deep shelter(exit) at hp=3 without pickaxe', async () => {
  // Subcase A: rest() bare-hand tunnel(up) stops after 1st "рядом враг" even when y climbed +2
  const restCalls: Array<{ m: string; p: any }> = []
  const rCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 3, food: 6,
      pos: { x: -41, y: -35, z: -81 },
      inventory: { netherrack: 567, cobbled_deepslate: 115, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' },
      tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 0 };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    setRestIdleUntil = () => {};
    act = async (m, p) => {
      onCall(m, p);
      if (m === 'tunnel' && p?.direction === 'up') {
        state.pos.y += 2;
        return { status: 'done', detail: { stopped: 'рядом враг — подъём бросаю' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onCall: (m: string, p: any) => restCalls.push({ m, p }) } })

  await rCtx.module.exports.rest(16)
  const upTunnels = restCalls.filter(c => c.m === 'tunnel' && c.p?.direction === 'up')
  assert.equal(upTunnels.length, 1, `must break bare-hand climb loop on first "рядом враг"; upTunnels=${JSON.stringify(upTunnels)}`)

  // Subcase B: wood stage at y=-32, hp=3, 0 pickaxes skips shelter(exit)
  const woodCalls: Array<{ m: string; p: any }> = []
  const wCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 3, food: 6,
      pos: { x: -41, y: -32, z: -81 },
      inventory: { stick: 1, cobblestone: 29, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' },
      tactics: { threatLevel: 1 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, foes: 0 };
    known.portal = { x: -41, y: -54, z: -81 };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    nightGuard = async () => {};
    recoverGuard = async () => {};
    toSurface = async () => { onCall('toSurface', {}); return false; };
    act = async (m, p) => { onCall(m, p); return { status: 'done', detail: {} }; };
    module.exports = { stageWood: STAGES.find(s => s.name === 'wood').run };
  `, { globals: { onCall: (m: string, p: any) => woodCalls.push({ m, p }) } })

  await assert.rejects(() => wCtx.module.exports.stageWood(), /брёвен нет/)
  assert.equal(woodCalls.some(c => c.m === 'shelter' && c.p?.mode === 'exit'), false,
    `wood stage must NOT call shelter(exit) deep underground at y=-32, hp=3, 0 pickaxes; calls=${JSON.stringify(woodCalls)}`)
})

// ============================================================================
// W182-4 (#900, w181-l25 s3@20m: shelter(box) on open Nether cliff burned
//   hp 13->0 because boxShelter ran fortify.patch() even after boxIn returned
//   unclosable:true):
//   boxShelter MUST skip fortify.patch() when boxIn returns unclosable:true!
// ============================================================================

test('W182-4: boxShelter skips fortify.patch() when boxIn returns unclosable:true', async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const vm = require('node:vm')
  const { createRequire } = require('node:module')
  const { transformSync } = require('esbuild')
  const { cjsContext } = require('./cjs-context')

  const { REPO_ROOT } = require('../src/paths')
  const file = path.join(REPO_ROOT, 'daemon/src/survival/enter-shelter.ts')
  const req = createRequire(require.resolve('../src/survival/enter-shelter'))
  let patchCalls = 0
  const fakeFortify = {
    boxIn: async () => ({
      sealed: false,
      unclosable: true,
      why: 'клетка не закрывается целыми стенами',
      cell: { x: 66, y: 96, z: 50 },
      plan: [{ x: 67, y: 96, z: 50 }]
    }),
    patch: async () => { patchCalls++; return 0 },
    enclosure: () => ({ sealed: false })
  }
  const context: any = {
    module: { exports: {} },
    console,
    process,
    require: (name: string) => name === '.././fortify' ? fakeFortify : req(name)
  }
  vm.runInNewContext(
    transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code,
    cjsContext(context),
    { filename: file }
  )
  const { boxShelter } = context.module.exports
  const session = {
    bot: {
      entity: { position: { x: 66.5, y: 96, z: 50.5, offset: () => ({ floored: () => ({ x: 66, y: 97, z: 50 }) }) } },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    },
    journal: { append: () => {} }
  }
  const res = await boxShelter(session, { aborted: false }, true)
  assert.equal(res.sealed, false)
  assert.equal(patchCalls, 0, `boxShelter must NOT call fortify.patch() when boxIn returned unclosable:true; patchCalls=${patchCalls}`)
})

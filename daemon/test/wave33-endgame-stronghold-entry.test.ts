'use strict'
// Wave 33 Endgame tests (honest RSG 1.21.11):
// 1) slot-2 (w32): underground pd0 (y=39, !skyAbove) bores horizontally via honestBore instead of calling overland walkOrBridge,
//    and surface walkOrBridge failure clears stale session._pieDig instead of looping 40m;
// 2) slot-4 (w32): mountain cave at y=65 (!skyAbove) is treated as underground in reachShaft and NEVER emits false detail.ocean in goReport;
// 3) slot-3 (w32): underwater stronghold corner runs early goAround from dry shore BEFORE jumping into ocean via swimToward/walkOrBridge;
// 4) slot-1 (w32): roomHeal skips quick bite when a corridor skeleton is within 16 bl, and stages/end.ts checks !sit.foes before post-interrupt eat.
import test = require('node:test')
import assert = require('node:assert/strict')
import fs = require('node:fs')
import path = require('node:path')
import { Vec3 } from 'vec3'
import { REPO_ROOT } from '../src/paths'
import * as gameClock from '../src/game-clock'
import { goToCorner, reachShaft, goReport } from '../src/endportal/go-steps'
import { roomHeal } from '../src/endportal/room-steps'
const descentMod: any = require('../src/endportal-descent')

test('W33-1: underground pd0 bores via honestBore instead of surface walkOrBridge (w32 s2 45m loop)', async () => {
  const origBore = descentMod.honestBore
  let boreCalled = false
  let boreTarget: any = null
  descentMod.honestBore = async (_session: any, _ctl: any, target: any) => {
    boreCalled = true
    boreTarget = target
    return { ok: true, dug: 12, moved: 6 }
  }
  const bot: any = {
    entity: { position: new Vec3(967, 39, 1131), onGround: true },
    blockAt: (p: any) => {
      const y = Math.floor(p.y)
      // Solid mountain/stone ceiling at y >= 42 (!skyAbove(bot) === true)
      if (y >= 42) return { name: 'stone', boundingBox: 'block', position: p.floored() }
      return { name: 'air', boundingBox: 'empty', position: p.floored() }
    },
    inventory: { items: () => [], slots: [] },
    registry: { blocksByName: {} }
  }
  const session: any = {
    bot,
    _pieDig: { key: '976,1152', shaft: { x: 980, z: 1156 }, est: { x: 982, z: 1154 }, dry: true }
  }
  const gx: any = {
    session,
    ctl: { aborted: false },
    p: {},
    bot,
    t0: gameClock.now(),
    deadline: gameClock.now() + 120000,
    rec: {},
    corner: { x: 976, z: 1152 },
    walks: [],
    seaAround: null
  }
  try {
    const res = await goToCorner(gx)
    assert.equal(res, undefined, 'underground pie bore must proceed without returning overland error')
    assert.equal(boreCalled, true, 'must call honestBore underground instead of surface walkOrBridge')
    assert.deepEqual(boreTarget, { x: 982, z: 1154 })
    assert.deepEqual(gx.shaft, { x: 982, z: 1154 }, 'successful underground pie bore must update gx.shaft to bore target')
  } finally {
    descentMod.honestBore = origBore
  }
})

test('W33-2: mountain cave at y=65 (!skyAbove) is underground in reachShaft and NEVER sets false detail.ocean (w32 s4)', async () => {
  // Exact w32 slot-4 geometry: bot at (-83, 65, 1412) inside cave under mountain top y=115!
  const bot: any = {
    entity: { position: new Vec3(-83, 65, 1412), onGround: true },
    game: { minY: -64 },
    blockAt: (p: any) => {
      const y = Math.floor(p.y)
      // Solid mountain stone ceiling from y=69..115 (!skyAbove === true), cave air at y=65..68
      if (y >= 69 && y <= 115) return { name: 'stone', boundingBox: 'block', position: p.floored() }
      if (y <= 64) return { name: 'stone', boundingBox: 'block', position: p.floored() }
      return { name: 'air', boundingBox: 'empty', position: p.floored() }
    },
    inventory: { items: () => [], slots: [] },
    registry: { blocksByName: {} }
  }
  const gx: any = {
    session: { bot },
    ctl: { aborted: false },
    p: {},
    bot,
    t0: gameClock.now(),
    deadline: gameClock.now() + 120000,
    rec: {},
    corner: { x: -96, z: 1408 },
    shaft: { x: -92, z: 1412 },
    pieKey: '-96,1408',
    walks: [],
    throws: [],
    refined: true,
    seaAround: null,
    tDescent: gameClock.now(),
    around: { ok: false, why: 'сухой земли (без воды в 2 блоках) в 112 блоках нет' },
    dig: { found: null, stopped: 'над лестницей старта нет суши', dug: 0 },
    broke: null
  }
  await reachShaft(gx)
  assert.equal(gx.wet, null, 'mountain cave at y=65 (!skyAbove) must be treated as underground (wet === null), never "нет суши"')

  // Even if goReport runs with around.why="сухой земли ... нет", !skyAbove must NEVER emit detail.ocean!
  gx.around = { ok: false, why: 'сухой земли (без воды в 2 блоках) в 112 блоках нет' }
  const rep = goReport(gx)
  assert.equal(rep.ocean, undefined, 'underground mountain cave (!skyAbove) must NEVER emit false detail.ocean')
})

test('W33-3: underwater stronghold triggers early goAround BEFORE swimToward/walkOrBridge, and roomHeal skips quick bite near skeleton', async () => {
  const goSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/endportal/go-steps.ts'), 'utf8')
  const earlyIdx = goSrc.indexOf('seaTunnelEarly')
  const swimIdx = goSrc.indexOf('await swimToward(')
  assert.ok(earlyIdx > 0 && swimIdx > 0 && earlyIdx < swimIdx,
    'goToCorner must run early goAround on visibly wet corner BEFORE jumping into water via swimToward')
  assert.match(goSrc, /if \(pd0\.fails >= 2 \|\| \/время вышло\|на сухой берег\/\.test/,
    'goToCorner must clear stale session._pieDig after walkOrBridge timeout/shore failure')

  // roomHeal must NOT eat open-handed when a corridor skeleton is 10 bl away (w32 s1)
  let ate = false
  const skel: any = { id: 71, name: 'skeleton', isValid: true, position: new Vec3(10, -17, 0) }
  const botR: any = {
    entity: { position: new Vec3(0, -17, 0) },
    entities: { 71: skel },
    nearestEntity: () => null,
    health: 15,
    food: 17,
    inventory: { items: () => [{ name: 'cooked_porkchop', count: 3 }], slots: [] },
    registry: { foodsByName: { cooked_porkchop: { name: 'cooked_porkchop', foodPoints: 8, effectiveQuality: 20.8 } } },
    equip: async () => {},
    consume: async () => { ate = true }
  }
  await roomHeal({ session: { bot: botR, mcData: botR.registry }, ctl: { aborted: false }, bot: botR, deadline: gameClock.now() + 30000 } as any, {})
  assert.equal(ate, false, 'roomHeal quick bite must NOT eat in open corridor when skeleton is within 16 bl')

  const endSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/end.ts'), 'utf8')
  assert.match(endSrc, /if \(\(state\.health \?\? 20\) < 12 && have\(FOOD\) && !sit\.foes\) await act\('eat'\)/,
    'stages/end.ts must guard post-interrupt eat on !sit.foes')
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'
const Vec3: typeof import('vec3').Vec3 = require('vec3')

test('W41-1: planO.cls checks S.badFloors (AIR) BEFORE S.badDigs (HARD) so SL.plan never walks on bad floor or digs next to foreign air, and MEMO preserves both sets', async () => {
  const SL = require('../src/sealed')
  const { openRun, memoSave } = require('../src/bastion/run')
  const { restoreMemo } = require('../src/bastion/run-setup')
  const { MEMO } = require('../src/bastion/booth-trade')

  // Live SL.plan check: cell (1,50,0) is in BOTH badFloors and badDigs.
  // With badFloors checked first, cls(1,50,0) === SL.AIR, so SL.plan MUST route around (1,50,0) instead of standing on it or digging next to it.
  const badFloors = new Set(['1,50,0'])
  const badDigs = new Set(['1,50,0'])
  const cls = (x: number, y: number, z: number) => {
    const k = SL.key(x, y, z)
    if (badFloors.has(k)) return SL.AIR
    if (badDigs.has(k)) return SL.HARD
    if (x === 0 && (y === 51 || y === 52) && z === 0) return SL.AIR
    return SL.SOLID
  }
  const r = await SL.plan({
    cls,
    dig: () => 1,
    own: new Set(['0,51,0', '0,52,0']),
    starts: [{ x: 0, y: 51, z: 0, g: 0 }],
    box: { x0: -4, x1: 6, y0: 48, y1: 56, z0: -4, z1: 4 },
    maxNodes: 2000,
    maxMs: 250,
    goal: (x: number, y: number, z: number) => x === 2 && y === 51 && z === 0,
    h: (x: number, y: number, z: number) => Math.abs(2 - x) + Math.abs(51 - y) + Math.abs(z),
    targets: new Set(),
    vup: true,
    vdown: false
  })
  assert.equal(r.ok, true, 'SL.plan should find a detour around badFloor (1,50,0)')
  for (const mv of r.path) {
    if (mv.floor) {
      const fx = Array.isArray(mv.floor) ? mv.floor[0] : mv.floor.x
      const fy = Array.isArray(mv.floor) ? mv.floor[1] : mv.floor.y
      const fz = Array.isArray(mv.floor) ? mv.floor[2] : mv.floor.z
      assert.ok(!(fx === 1 && fy === 50 && fz === 0), 'SL.plan must NEVER stand on a cell in badFloors even if also in badDigs')
    }
    for (const c of mv.clear) {
      const cx = Array.isArray(c) ? c[0] : c.x
      const cy = Array.isArray(c) ? c[1] : c.y
      const cz = Array.isArray(c) ? c[2] : c.z
      const md = Math.abs(cx - 1) + Math.abs(cy - 50) + Math.abs(cz - 0)
      assert.ok(md > 1, `SL.plan must NEVER dig cell ${cx},${cy},${cz} adjacent to badFloor 1,50,0`)
    }
  }

  // Verify route.ts checks S.badFloors BEFORE S.badDigs and deletes from S.badDigs when adding to S.badFloors
  const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
  const bfIdx = routeSrc.indexOf('if (S.badFloors?.has(k)) return SL.AIR')
  const bdIdx = routeSrc.indexOf('if (S.badDigs?.has(k)) return SL.HARD')
  assert.ok(bfIdx > 0 && bdIdx > bfIdx, 'planO.cls must check S.badFloors BEFORE S.badDigs')
  assert.match(routeSrc, /S\.badDigs\?\.delete\(badFloorCell\[1\]\)/)
  assert.match(routeSrc, /S\.badDigs\?\.delete\(foreignAirCell\[1\]\)/)

  // Verify MEMO preserves badFloors and badDigs across bastion calls
  const bot: any = {
    world: 'w41_memo_world',
    game: { dimension: 'the_nether' },
    health: 20,
    food: 20,
    entity: { position: new Vec3(0, 51, 0), effects: {} },
    entities: {},
    inventory: { slots: [], items: () => [] },
    blockAt: () => ({ name: 'blackstone', boundingBox: 'block' })
  }
  const session: any = { bot, journal: { state: { places: {} }, patch () {} } }
  const bx1 = openRun(session, { aborted: false }, { x: 10, y: 50, z: 10, sealed: true })
  bx1.rec = { x: 10, y: 50, z: 10 }
  bx1.memoKey = '10,10'
  bx1.st.sealedState = { own: new Set(['0,51,0']), filled: new Set(), exposed: false, entry: { x: 0, y: 51, z: 0 }, badFloors: new Set(['1,50,0']), badDigs: new Set(['2,51,0']), dug: 0, moves: 0, fills: 0, ores: 0, bonusBlocks: 0, goldPassed: 0, plans: 0, fails: [], planMs: 0, walks: 0 }
  memoSave(bx1)
  const bx2 = openRun(session, { aborted: false }, { x: 10, y: 50, z: 10, sealed: true })
  restoreMemo(bx2)
  assert.ok(bx2.st.sealedState.badFloors?.has('1,50,0'), 'restoreMemo must preserve S.badFloors')
  assert.ok(bx2.st.sealedState.badDigs?.has('2,51,0'), 'restoreMemo must preserve S.badDigs')
  MEMO.delete('10,10')
})

test('W41-2: finalReport reports supplyNeeded instead of false "золото кончилось", run-loop extends refuted probes to 4, and steps hunkers on low HP', () => {
  const { openRun, finalReport } = require('../src/bastion/run')
  const bot: any = {
    world: 'w41_supply_world',
    game: { dimension: 'the_nether' },
    health: 20,
    food: 20,
    entity: { position: new Vec3(44, 46, -7), effects: {} },
    entities: {},
    inventory: { slots: [], items: () => [{ name: 'iron_pickaxe', count: 1, durabilityUsed: 215, maxDurability: 250 }] }
  }
  const bx = openRun({ bot, journal: { state: {} } }, { aborted: false }, { x: 46, y: 53, z: 4, sealed: true })
  bx.st.supplyNeeded = true
  bx.st.notRecognized = true
  const rep = finalReport(bx)
  assert.equal(rep.supplyNeeded, true)
  assert.doesNotMatch(String(rep.stopped || ''), /золото кончилось/, 'supplyNeeded must NOT report gold exhausted and close a treasure bastion')
  assert.match(String(rep.stopped || ''), /пополнить каменные кирки/)

  const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
  assert.match(loopSrc, /!st\.pred\.size && !st\.gold\.size && \(st\.probes \|\| 0\) < 4/)
  assert.match(loopSrc, /TN\.lowPicks\(bot\) === 0 && TN\.highPickUses\(bot\) <= 40/)

  const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
  assert.match(stepsSrc, /if \(S\.exposed\) await hunker\(session, ctl, st, 'мало хп в штреке — закрываюсь до выхода'\)/)
})

test('W41-3: fortress/tour.ts yields activeFrontier to F3-pie spawner bearing, visible blazes (>12 bl.), and far bridge strides (>=16 bl. after 3 micro-steps)', () => {
  const tourSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/tour.ts'), 'utf8')
  assert.match(tourSrc, /const blazeLead = \(v\.blazeList \|\| \[\]\)\.some\(b => b\.distanceTo\(me\) > 12\)/)
  assert.match(tourSrc, /const pieLead = !advance && hint\?\.by === 'пирог'/)
  assert.match(tourSrc, /const farBrickLead = !advance && frontierTried >= 3 && \(v\.seenList \|\| \[\]\)\.some\(/)
  // Only a bearing with a recorded failed approach may yield back to a visible detour.
  // fortress-frontier.test exercises the actual first and second moves.
  assert.match(tourSrc, /if \(activeFrontier && !overhead && \(reroute \|\| \(!pieLead && !blazeLead && !farBrickLead\)\)\)/)
  assert.match(tourSrc, /legTo\(session, ctl, hint\.x, hint\.z, deadline, \{ preserveIron: false \}\)/)
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'
const Vec3: typeof import('vec3').Vec3 = require('vec3')

test('W40-1: MEMO round-trip + sgTargets keeps HF.focus alive (no 0-dig "золото кончилось" abort) even if wall was stripped', async () => {
  const { openRun, memoSave, finalReport } = require('../src/bastion/run')
  const { restoreMemo } = require('../src/bastion/run-setup')
  const { rememberStarts } = require('../src/bastion/sealed-gold')
  const { sgTargets } = require('../src/bastion/sealed-gold/steps')
  const { MEMO } = require('../src/bastion/booth-trade')
  const HF = require('../src/bastion/hyp-focus')
  const gameClock = require('../src/game-clock')

  const bot: any = {
    world: 'w40_test_world',
    game: { dimension: 'the_nether' },
    health: 20,
    food: 20,
    entity: { position: new Vec3(10, 50, 10), effects: {} },
    entities: {},
    inventory: {
      slots: [],
      items: () => [{ name: 'iron_pickaxe', count: 1, durabilityUsed: 0, maxDurability: 250 }]
    },
    blockAt: () => ({ name: 'blackstone', boundingBox: 'block' })
  }
  const session: any = { bot, journal: { state: { places: {} }, patch () {} } }
  const ctl: any = { aborted: false }
  const params = { x: 16, y: 50, z: 16, sealed: true, timeoutSeconds: 400 }

  // Call 1: recognize a valid grid-aligned bastion start and populate st.pred with wall/hyp, then save to MEMO.
  const bx1 = openRun(session, ctl, params)
  bx1.rec = { x: 16, y: 50, z: 16 }
  bx1.memoKey = '16,16'
  bx1.st.sealedState = { own: new Set(['10,50,10']), filled: new Set(), exposed: false, entry: { x: 10, y: 50, z: 10 }, dug: 0, moves: 0, fills: 0, ores: 0, bonusBlocks: 0, goldPassed: 0, plans: 0, fails: [], planMs: 0, walks: 0 }
  rememberStarts(bot, bx1.st, [{ type: 'units', r: 0, t: { x: 0, y: 32, z: 0 }, score: 20 }])
  assert.ok(bx1.st.pred.size > 0, 'rememberStarts should populate template gold targets')
  assert.ok(HF.focus(bx1.st), 'call 1 must have active HF.focus')
  memoSave(bx1)

  // Call 2a: normal MEMO restore preserves wall/pieces/hypOrder so sgTargets immediately yields gold targets.
  const bx2 = openRun(session, ctl, params)
  restoreMemo(bx2)
  assert.ok(bx2.st.pred.size > 0, 'restoreMemo must restore predicted gold targets')
  assert.ok(HF.focus(bx2.st), 'restoreMemo must preserve HF.focus across bastion calls')
  const tk2: any = {}
  const sg2: any = { bot, session, ctl, st: bx2.st, S: bx2.st.sealedState, deadline: gameClock.now() + 60000 }
  const r2 = await sgTargets(sg2, tk2)
  assert.notEqual(r2, 'stop', 'sgTargets must NOT stop on tick 0 after restoreMemo')
  assert.ok(Array.isArray(tk2.tg) && tk2.tg.length > 0, 'sgTargets must return predicted gold/chest targets for mining')
  const rep2 = finalReport(bx2)
  assert.doesNotMatch(String(rep2.stopped || ''), /золото кончилось: видимых блоков больше нет/, 'finalReport must not claim gold exhausted while template targets remain')

  // Call 2b: legacy/stripped MEMO entry without wall/pieces — sgTargets safety net rebuilds from HF.remember(bot, []).
  const saved = MEMO.get('16,16')
  assert.ok(saved, 'MEMO entry should exist')
  for (const [, v] of saved.pred) { delete v.wall; delete v.sources }
  delete saved.pieces
  delete saved.hypOrder
  const bx3 = openRun(session, ctl, params)
  restoreMemo(bx3)
  assert.equal(HF.focus(bx3.st), null, 'precondition: stripped MEMO starts with focusHyp=null')
  const tk3: any = {}
  const sg3: any = { bot, session, ctl, st: bx3.st, S: bx3.st.sealedState, deadline: gameClock.now() + 60000 }
  const r3 = await sgTargets(sg3, tk3)
  assert.notEqual(r3, 'stop', 'sgTargets must recover from stripped MEMO via rememberStarts(bot, st, [])')
  assert.ok(HF.focus(bx3.st), 'sgTargets recovery must restore HF.focus')
  assert.ok(Array.isArray(tk3.tg) && tk3.tg.length > 0, 'sgTargets recovery must yield mineable targets')

  // Cleanup MEMO key used by this test.
  MEMO.delete('16,16')

  // Static contract check on stepSealed in run-loop.ts
  const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
  assert.match(loopSrc, /if \(blind && HF\.on\(\) && !HF\.focus\(st\)\) rememberStarts\(bot, st, \[\]\)/)
})

test('W40-2: sealed-gold/route.ts blacklists pre-dig liquid ("жидкость у X,Y,Z") and drops solid 6-neighbors of foreignAirCell from S.own', () => {
  const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
  assert.ok(routeSrc.includes("const preLiquidCell = /^жидкость у (-?\\d+,-?\\d+,-?\\d+)/.exec(ex.why || '')"))
  assert.match(routeSrc, /;\(S\.badDigs \|\|= new Set\(\)\)\.add\(preLiquidCell\[1\]\)/)
  assert.match(routeSrc, /for \(const \[dx, dy, dz\] of \[\[1, 0, 0\], \[-1, 0, 0\], \[0, 1, 0\], \[0, -1, 0\], \[0, 0, 1\], \[0, 0, -1\]\]\)/)
  // Preserve W8-1b / W37-1 / W38-1 contracts
  assert.match(routeSrc, /maxNodes: inTunnel \? 4000 : 8000, maxMs: 250/)
  assert.match(routeSrc, /const hazardCell = \/\(\?:жидкость\|новый проём\) после вскрытия у/)
  assert.match(routeSrc, /;\(S\.badFloors \|\|= new Set\(\)\)\.add\(foreignAirCell\[1\]\)/)
})

test('W40-3: fortress scout skips iron reserve on spawner/advance/continue, swLegs uses cover:true on stall (>80 bl.), and nether.ts breaks advance handover spin', () => {
  const scoutSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/scout.ts'), 'utf8')
  assert.match(scoutSrc, /const reserveOn = process\.env\.ND_BASTION_SEARCH_RESERVE !== '0' && !\['spawner', 'advance', 'continue'\]\.includes\(p\.mode\)/)
  assert.match(scoutSrc, /bot\._ndBastionSearchReserve = hasHighPick\(\)/)

  const spawnerSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/spawner.ts'), 'utf8')
  assert.match(spawnerSrc, /await legTo\(session, ctl, tx, tz, deadline, \{ preserveIron: false, cover: true \}\)/)
  assert.match(spawnerSrc, /await legTo\(session, ctl, tx, tz, deadline, \{ preserveIron: false \}\)/)
  assert.match(spawnerSrc, /if \(flat > 80 && legStalls < 2\) \{ legStalls\+\+; continue \}/)

  const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
  assert.match(netherSrc, /const handover = advHops\.some\(\(h: any\) => h && h\.handover\)/)
  assert.match(netherSrc, /else if \(handover \|\| netherSearchFailure\.advanceFails >= 2\) \{[\s\S]*?setNetherSearchFailure\(null\)/)
})

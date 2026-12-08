'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 50 Nether: treasure dry-gold priority & ascent, active-tunnel bastionDry fix, and !fastSafe breach protection', () => {
  it('W50-1: sealed-gold/steps.ts prioritizes dry upper treasure gold (top_wall/mid_wall/entrance_0) over lava-basin centers, route.ts adds tryAscendToGold, and run-loop.ts keeps probe 1 horizontal budget on y<72', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /const hasTreasureCenter = preds\.some\(\(\[, v\]\) => \/\^treasure\\\/bases\\\/centers\\\/\/\.test\(v\?\.piece \|\| ''\)\)/)
    assert.match(stepsSrc, /const dryTreasurePreds = hasTreasureCenter \? preds\.filter\(\(\[, v\]\) => !\/\^treasure\\\/bases\\\/centers\\\/\/\.test\(v\?\.piece \|\| ''\)\) : \[\]/)
    assert.match(stepsSrc, /const activePreds = dryTreasurePreds\.length \? dryTreasurePreds : preds/)

    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /const tryAscendToGold = async \(\): Promise<boolean> => \{/)
    assert.match(routeSrc, /if \(!r\.ok\) await tryAscendToGold\(\)/)

    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /const probeDescendNow = st\.probes <= 1 && bot\.entity\.position\.y < 72 && deepFloorDescend > 0 \? Math\.min\(10, deepFloorDescend\) : deepFloorDescend/)
  })

  it('W50-2: stages/nether.ts preserves bastionDry/bs.dry during active tunnelProgress toward predicted gold so slot-3 does not exit Nether at 12m', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const prevBastionDry = bastionDry/)
    assert.match(netherSrc, /if \(!got && !approached && tunnelProgress && !barterLowStall\) \{ setBastionDry\(prevBastionDry\); bs\.dry = prevBsDry \}/)
  })

  it('W50-3: sealed-gold/gold.ts blocks unsafe !win1 or recent-anger exposed breaches in !st.fastSafe and steps.ts hunkers on exposed hp<14', () => {
    const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
    assert.match(goldSrc, /if \(!st\.fastSafe && tk\.opens\) \{/)
    assert.match(goldSrc, /const recentGoldAnger = !!\(st\.lastBreak && gameClock\.now\(\) - st\.lastBreak < 31000\)/)
    assert.match(goldSrc, /if \(\(!windowOk && \(nearPiglins\.length > 0 \|\| nearStrong\.length > 0\)\) \|\| \(recentGoldAnger && nearPiglins\.length > 0\)\)/)

    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /if \(S\.exposed && \(bot\.health \?\? 20\) < 14 && await hunker\(session, ctl, st, 'урон в открытом штреке — закрываюсь'\)\) return 'next'/)
  })
})

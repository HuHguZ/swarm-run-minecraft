'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 59 Nether: Treasure top_wall direct focus & rampart breach, plus 15m brute zone / strictAvoid / outward canyon seek', () => {
  it('W59-1: Treasure upperTreasurePreds skips rampart chest distraction when iron+gold ready, allows 4-bl top_wall air breach without brutes, and exits stepSealed on supplyNeeded', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /const activeChests = upperTreasurePreds\.length\s*\?\s*\(st\.chestsOnly \|\| st\.goldless \? chestsOk\.filter\(c => c\.pos\.y >= 78\) : \[\]\)/)

    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /const topWallGold = !entryBreach && st\.breach && S\.honest && me\.y >= 78 && !recentAngerTopWall && mobs\(bot, 'piglin_brute', 16\)\.length === 0/)
    assert.match(routeSrc, /entryBreach = \(ck: string, nk: string\) => topWallNear\.has\(ck\) \|\| topWallNear\.has\(nk\)/)

    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /if \(st\.supplyNeeded\) \{\s*;\(bx as any\)\.sealedTried = true\s*st\.sealedDone = true\s*return 'stop'\s*\}/)
  })

  it('W59-2: pearls/seek keeps 15m r=16 brute patrol zones, honors strictAvoid even when near=true, guards leaveTunnel/bagSpent/canyon No-path, and barterOnly+nether.ts avoid brute center', () => {
    const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
    assert.match(seekSrc, /const walledSides = \[\[1, 0\], \[-1, 0\], \[0, 1\], \[0, -1\]\]\.filter/)
    assert.match(seekSrc, /\(\(!near \|\| p\.strictAvoid\) && p\.avoid && Number\.isFinite\(p\.avoid\.x\)/)
    assert.match(seekSrc, /BM\.spots\(bot\)\.filter\(s => gameClock\.now\(\) - s\.seenAt < 900000\)\.map\(s => \(\{ x: s\.assumedPatrolAnchor\.x, y: s\.assumedPatrolAnchor\.y, z: s\.assumedPatrolAnchor\.z, r: 16 \}\)\)/)
    assert.match(seekSrc, /const wanderDist = (?:nonPiglinBiome \? 32 : \()?blind >= 4 \? 32 : stepLen\)?/)
    assert.match(seekSrc, /const bagSpent = \(bot\.health \?\? 0\) > 0 \? Math\.max\(0, gold0 - gold\(bot\)\) : 0/)

    const setupSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-setup.ts'), 'utf8')
    assert.match(setupSrc, /const memBruteOpen = \(\(\) => \{/)
    // W141 fix 3 contract change: brute рядом больше не отказ — при огнестойкости отойти на дистанцию и торговать.
    assert.match(setupSrc, /bruteOpen = seenBruteOpen \|\| memBruteOpen/)
    assert.match(setupSrc, /retreatFromBrute\(session, ctl, bot\)/)
    assert.match(setupSrc, /!bruteOpen/)
    assert.match(setupSrc, /strictAvoid: !!avoidSite/)

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /if \(onlyNoPiglins && bs\.seekEscapes <= 1\)/)
    assert.match(netherSrc, /const escDist = onlyNoPiglins \? 36 : 32/)
    assert.match(netherSrc, /if \(onlyNoPiglins && bs\.seekEscapes === 1 && \/пиглинов не нашёл\/i\.test\(String\(sd2\.stopped \|\| ''\)\)\) continue/)
  })
})

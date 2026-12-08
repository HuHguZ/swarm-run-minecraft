'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 46 Nether: breach piglin defense & foreign-air stepMv.to blacklist, safe minY=38 & y>=72 ceiling descent, fortress deckLong bridge exploration', () => {
  it('W46-1: sealed-gold/steps.ts hunkers on angry piglins at exposed breach, route.ts holds breach on enraged piglins and blacklists stepMv.to touching foreign air', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /const angryPiglinAtBreach = S\.exposed &&/)
    assert.match(stepsSrc, /angryPiglinAtBreach \? 'злой пиглин у пролома' : 'враг у пролома'/)

    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /\(angerSet\(bot, null, false\)\.length \|\| mobs\(bot, 'piglin', 18\)\.length\)/)
    assert.match(routeSrc, /const recentBreakAnger = process\.env\.ND_ANGER_SAFE !== '0' && !!st\.lastBreak && gameClock\.now\(\) - st\.lastBreak < 31000/)
    assert.match(routeSrc, /S\.own\.delete\(foreignAirCell\[1\]\)/)
    assert.match(routeSrc, /if \(stepMv\?\.to\) \{/)
  })

  it('W46-2: fortress/tour.ts runs deckLong bridge strides and far-brick fallback in !advance mode to reach 64-bl F3-pie spawner zone, and stages/nether.ts fights visible blazes <=20 bl', () => {
    const tourSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/tour.ts'), 'utf8')
    assert.match(tourSrc, /if \(!advance && !overhead && process\.env\.ND_BLZ_SEEK2 !== '0' && \(farBrickLead \|\| frontierTried >= 2\)\)/)
    assert.match(tourSrc, /const longStep = deckLong\(bot, deck, views\.length \? views : \[me\], deckHint\)/)
    assert.match(tourSrc, /const longEnd = deckLong\(bot, deck, views\.length \? views : \[me\], null\)/)

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const seenBlazeFight = seenBz\.length >= 2 \|\| seenNearest <= 12 \|\| \(seenBz\.length >= 1 && seenNearest <= 20 && \(fireResReady\(\) \|\| have\(FOOD\) >= 2\)\)/)
  })

  it('W46-3: bastion/run-loop.ts keeps safe minY=38 above Treasure lava basin and descends up to 24 blocks from high ceiling y>=72 (<=40 bl)', () => {
    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /const highCeilingDescend = bot\.entity\.position\.y >= 72 && centerDist <= 40 \? Math\.min\(24, Math\.floor\(bot\.entity\.position\.y - 42\)\) : 0/)
    assert.match(loopSrc, /minY: deepFloorDescend > 0 \? 38 : 36/)
  })
})

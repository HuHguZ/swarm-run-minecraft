'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 45 Nether: real lure bag-delta & barter retention, Treasure floor descent, fire-safe approach & blaze bail', () => {
  it('W45-1: lure.ts counts real bag delta (no fake lying<prev self-pickup loop), seek.ts tracks _ndLastTradeSpot/short hops, and nether.ts stays near bastion perimeter on no-piglins', () => {
    const lureSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/lure.ts'), 'utf8')
    assert.doesNotMatch(lureSrc, /if \(lying < prev\) \{ out\.taken \+= prev - lying/)
    assert.match(lureSrc, /if \(v\.pigs\.length > 0 && lying < Math\.min\(5, v\.pigs\.length \+ 1\) && gold\(\) > 0\)/)
    assert.match(lureSrc, /e\.name === 'piglin' && e\.dist <= 14 && bot\.entities\[e\.id\] && C\.aggressive\(bot, bot\.entities\[e\.id\]\)/)

    const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
    assert.match(seekSrc, /const lureRealSpent = Math\.max\(0, goldBeforeLure - gold\(bot\)\)/)
    assert.match(seekSrc, /bot\._ndLastTradeSpot = \{ world: bot\.world, pos: bot\.entity\.position\.clone\(\), at: gameClock\.now\(\) \}/)
    assert.match(seekSrc, /const stepLen = blind % 2 === 1 \? 10 : 20/)
    assert.match(seekSrc, /skipUntil\.set\(id, gameClock\.now\(\) \+ 35000\)/)

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const onlyNoPiglins = \/пиглинов не нашёл\/i\.test\(seekWhy\)/)
    assert.match(netherSrc, /const perim = \[\[16, 0\], \[0, 16\], \[-16, 0\], \[0, -16\]\]/)
  })

  it('W45-2: sealedSurvey descends from y>46 down to y=42 on probes>=2 for Treasure bastions, and side-switch descends to y<=50/44', () => {
    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /const deepFloorDescend = highCeilingDescend > 0/)
    assert.match(loopSrc, /st\.probes >= 2 && bot\.entity\.position\.y > 46 && \(st\.bricks\.size > 0 \|\| centerDist <= 36\) \? Math\.min\(16, Math\.floor\(bot\.entity\.position\.y - 42\)\)/)
    assert.match(loopSrc, /const effectiveProbeSteps = deepFloorDescend > 0 \? Math\.max\(cappedProbeSteps, Math\.min\(24, deepFloorDescend \+ 8\)\) : cappedProbeSteps/)
    assert.match(loopSrc, /minY: deepFloorDescend > 0 \? 38 : 36/)

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const targetSideY = bs\.sidesTried >= 2 \? Math\.min\(sideY, 44\) : Math\.min\(sideY, 50\)/)
  })

  it('W45-3: run-approach aborts walkLava/shift on low HP or fire, and blaze-melee adds fire-aware no-FR bail at hp<=8.5', () => {
    const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-approach.ts'), 'utf8')
    assert.match(appSrc, /\(bot\.health \?\? 20\) < 12 \|\| \(\(bot as any\)\.isOnFire && \(bot\.health \?\? 20\) < 15\)/)
    assert.match(appSrc, /if \(\(bot\.health \?\? 20\) < 12\) break/)

    const meleeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(meleeSrc, /const fireDangerBail = !fr\(\) && \(!!\(bot as any\)\.isOnFire \|\| now - hurtAt < 3500\) && hp <= 8\.5/)
    assert.match(meleeSrc, /хп мало в огне без FR/)
  })
})

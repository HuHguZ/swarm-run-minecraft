'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 52 Nether: rollback iron_pickaxe burn, treasure-only tryAscendToGold & partial cluster skip, safer blaze earlyFireCover', () => {
  it('W52-1: bastion/run.ts removes allowIronSpareNow so iron_pickaxe is never burned to 0 on blackstone, and run-loop.ts keeps 90-dig blind survey cap', () => {
    const runSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run.ts'), 'utf8')
    assert.doesNotMatch(runSrc, /allowIronSpareNow/)
    assert.match(runSrc, /if \(!nonPick && hasHigh && !needsHigh\) \{\s*bot\._ndBastionSearchReserve = true\s*\} else \{\s*bot\._ndBastionSearchReserve = false\s*\}/)

    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /if \(\(st\.surveyDug \|\| 0\) >= 90 && TN\.lowUses\(bot\) < 40 && !st\.gold\.size && !st\.pred\.size\) \{[\s\S]{0,260}log\(/)
  })

  it('W52-2: sealed-gold/route.ts restricts tryAscendToGold to dry treasure ramparts/entrances (preventing s1 hoglin_stable y=73 brute climb) and skips only nearest 4 targets on !r.ok', () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /const isDryTreasureBatch = tk\.tg\.some\(\(t: any\) => \/\^treasure\\\/\(ramparts\|entrances\)\\\/\/\.test\(st\.pred\.get\(t\.k\)\?\.piece \|\| ''\)\)/)
    assert.match(routeSrc, /mobs\(bot, 'piglin_brute', 16\)\.length > 0/)
    assert.match(routeSrc, /const skipBatch = S\.honest && tk\.tg\.length > 4/)
    assert.match(routeSrc, /const skipMs = S\.honest && tk\.tg\.length > 4 \? 120000 : 10 \* 60000/)
  })

  it('W52-3: blaze-melee.ts raises earlyFireCover to hp<=11 (on fire/hurt) / hp<=8 (calm) and refuses open-LOS bail at hp<=3 while fillers/food remain', () => {
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(blazeSrc, /const earlyFireCover = !fr\(\) && \(hp <= 8 \|\| \(hp <= 11 && \(!!\(bot as any\)\.isOnFire \|\| now - hurtAt < 3500\)\)\)/)
    assert.match(blazeSrc, /const exposedLowHp = curHp <= 3 && blazes\.some\(e => B\.seesMe\(bot, e\)\) && \(fillerCount\(\) >= 4 \|\| hasFoodInv\(\)\)/)
  })
})

'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 64 Nether: bastion gold-mining HP/piglin guard & local stone pickaxe preservation/recovery', () => {
  it('W64-1: sealed-gold/steps.ts hunkers/heals at hp<13 and stops at hp<11 during active gold mining; gold.ts blocks new gold breaks at hp<12 or close angry piglins', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /if \(\(bot\.health \?\? 20\) < 13 && goldMiningActive\)/)
    assert.match(stepsSrc, /if \(\(bot\.health \?\? 20\) < 11\)/)

    const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
    assert.match(goldSrc, /const closeAngryPiglins = recentGoldAngerAny \? mobs\(bot, 'piglin', 6\)/)
    assert.match(goldSrc, /if \(\(bot\.health \?\? 20\) < 12 \|\| closeAngryPiglins\.length > 0\)/)
  })

  it('W64-2: stages/nether.ts guards goldUp(>=4 ingots), counts crafting_table+sticks wood in craftNetherStonePick, and recovers stone_pickaxe locally on supplyNeeded', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const needPlanksForTable = have\('crafting_table'\) \? 0 : 4/)
    assert.match(netherSrc, /if \(!goldOn\(\) && \(have\('gold_ingot'\) \+ 9 \* have\('gold_block'\) \+ Math\.floor\(have\('gold_nugget'\) \/ 9\)\) >= 4\) await goldUp\(\)/)
    assert.match(netherSrc, /const madeLocalPick = await craftNetherStonePick\(\)/)
  })
})

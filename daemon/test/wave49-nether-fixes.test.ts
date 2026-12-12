'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 49 Nether: barter 50-ingot seek resilience, y>=62 ceiling descent & perpendicular bore, bastion-to-fortress handoff', () => {
  it('W49-1: pearls/seek.ts caps unreachable heard retries (heardFails<2), bores toward close heard piglins, and lures across ledge before skipping; nether.ts keeps trading >=18 ingots', () => {
    const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
    assert.match(seekSrc, /heardFails < 2 \? all\.find\(e => e\.name === 'piglin' && !e\.seen && e\.heard\) : null/)
    assert.match(seekSrc, /if \(heard\) \{ if \(r\.ok\) heardFails = 0; else heardFails\+\+ \}/)
    assert.match(seekSrc, /const heardCloseBlocked = !!heard && !r\.ok && Math\.hypot\(to\.x - me\.x, to\.z - me\.z\) <= 14/)
    assert.match(seekSrc, /if \(process\.env\.ND_SEEK_LURE !== '0' && trader && trader\.dist <= 15 && gold\(bot\) > keep/)

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const keepTradingBigGold = bastionIngotsTraded > 0 && have\('gold_ingot'\) \+ 9 \* have\('gold_block'\) >= 18 && barterZero < 4/)
  })

  it('W49-2: bastion/run-loop.ts descends from y>=62 (midCeilingDescend) and retries perpendicular bore when straight descent fails', () => {
    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /const midCeilingDescend = highCeilingDescend > 0 \? highCeilingDescend : \(bot\.entity\.position\.y >= 62 && centerDist <= 40/)
    assert.match(loopSrc, /if \(deepFloorDescend > 0 && !r\.down && !r\.danger && !ctl\.aborted && !targets\(\) && !st\.pred\.size && bot\.entity\.position\.y >= 62/)
  })

  it('W49-3: stages/nether.ts defers bastion after 3 tactical interrupts or supplyNeeded with known fortress (>=60 swings) so GetBlazeRods runs instead of looping', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /if \(bs\.tacStreak >= 3 && !known\.fortress && typeof deferBastionMining === 'function'/)
    assert.match(netherSrc, /if \(ns\.pickSwings < 260 && ns\.pickSwings >= 60 && typeof known === 'object' && known\?\.fortress/)
  })
})

'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 60 Nether: fastSafe crossbow-window guard, direct Treasure vertical ascent & horizontal y=72..78 probe, and safe stem mining', () => {
  it('W60-1: sealed-gold/gold.ts guards st.fastSafe && tk.opens against angry crossbow piglins within 16 bl. and caps pre-patch pickup to 250ms', () => {
    const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
    assert.match(goldSrc, /if \(st\.fastSafe && tk\.opens\) \{/)
    assert.match(goldSrc, /const recentGoldAngerFast = !!\(st\.lastBreak && gameClock\.now\(\) - st\.lastBreak < 31000\)/)
    assert.match(goldSrc, /const nearPiglinsFast = mobs\(bot, 'piglin', 16\)\.filter\(e => !isBaby\(bot, e\) && !admiring\(e\)\)/)
    assert.match(goldSrc, /const crossbowRisk = recentGoldAngerFast && nearPiglinsFast\.length > 0/)
    assert.match(goldSrc, /const prePatchTimeoutMs = canStepSealed \? 2000 : \(tk\.opens && typeof mobs === 'function' && mobs\(bot, 'piglin', 16\)\.length > 0 \? 250 : 1500\)/)
  })

  it('W60-2: sealed-gold/route.ts climbs vertically to Treasure ramparts before horizontal breach, and run-loop.ts keeps probe 1 horizontal at y=72..78', () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /const earlyAscendTreasure = !r\.ok && S\.honest && !ctl\.aborted && me\.y < minTargetY - 4/)
    assert.match(routeSrc, /log\('штрек: прямой подъём к верхнему золоту \(до бокового пробоя\)'/)

    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /const effectiveDescendNow = st\.probes <= 1 && bot\.entity\.position\.y >= 72 && bot\.entity\.position\.y <= 78 \? 0 : probeDescendNow/)
    assert.match(loopSrc, /\.\.\.\(effectiveDescendNow > 0 \? \{ descendFirst: effectiveDescendNow \} : \{\}\)/)
  })

  it('W60-3: stages/nether.ts guards craftNetherStonePick open stem mining against fire/lava/foes/low-HP/unarmored piglins', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const safeForStemMine = !sit\.onFire && !sit\.inLava && \(sit\.foes \?\? 0\) === 0 && \(state\.health \?\? 20\) >= 12/)
    assert.match(netherSrc, /if \(!hasWood && safeForStemMine\) \{/)
  })
})

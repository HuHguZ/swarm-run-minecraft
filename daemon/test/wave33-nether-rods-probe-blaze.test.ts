'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 33 Nether: fortress rods unblock, bastion long-range probe, and blaze wither/micro-rod fixes', () => {
  it('W33-1a: stages/nether.ts does not burn bastionSearchRuns on STRATEGY_INTERRUPTED/CANCELLED and proceeds to known fortress when fightReady even if nether pick supply fails', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(src, /status: \(e\?\.strategyInterrupted \|\| e\?\.code === 'STRATEGY_INTERRUPTED' \|\| e\?\.code === 'CANCELLED'\) \? 'interrupted' : undefined/)
    assert.match(src, /if \(known\.fortress && fightReady\(\) && \(state\.health \?\? 20\) >= 12\)/)
  })

  it('W33-1b: bastion/run-loop.ts avoids premature descendFirst when >18 blocks from bastion wall and scales probeSteps up to 36', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(src, /const effectiveDescend = centerDist <= 18 \? probeDescend : 0/)
    assert.match(src, /const probeSteps = Math\.min\(36, Math\.max\(st\.probes <= 1 \? 22 : 16, Math\.ceil\(centerDist\) \+ 10\)\)/)
  })

  it('W33-1c: blaze-melee.ts guards wither pit against close wither/blaze, raises thin-bridge boxRest to hp<14.5, and adds microRodReady scoop at <=3.5 bl.', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(src, /const safeWitherPit = feetDist\(groundFoe\) >= 4\.5 && !blazes\.some\(b => feetDist\(b\) < 4\)/)
    assert.match(src, /if \(witherNeedsDefense && safeWitherPit && now >= \(out\.witherPitOffUntil \|\| 0\)\)/)
    assert.match(src, /if \(thinBridgeFail && hp < 14\.5 && canRegenInPit/)
    assert.match(src, /const microRodReady = !pickupClear && !closeRodReady && microRodSafe && B\.droppedRods\(bot, 3\.5/)
    assert.match(src, /const scoopDist = microRodReady \? 3\.5 : closeRodReady \? closeRodRadius : 12/)
    assert.match(src, /const scoopMs = microRodReady \? 1200 : \(closeRodReady \? \(hp >= 13 \? 3000 : 2500\) : 5000\)/)
  })
})

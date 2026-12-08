'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 47 Nether: reserve pick swings for barter exit & bare-hand plug break, roof ledge shift, fortress digUp breakout & advance fire safety', () => {
  it('W47-1a: sealed-gold/steps.ts stops mining gold with >=36 ingots & <=28 swings left to preserve pickaxe for exitTunnel and barter', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /const bagGoldTotal = typeof countOf === 'function'/)
    assert.match(stepsSrc, /if \(bagGoldTotal >= 36 && totalPickSwings <= 28\)/)
    assert.match(stepsSrc, /st\.sealedDone = true\s*return 'stop'/)

    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /const pickReserveLow = \(countOf\(bot, 'gold_ingot'\) \+ 9 \* countOf\(bot, 'gold_block'\)\) >= 36/)
    assert.match(loopSrc, /if \(!st\.sealedDone && !pickReserveLow && HF\.on\(\)/)
  })

  it('W47-1b: bastion/tower-scan.ts exitTunnel breaks 1-block tunnel plug bare-handed when pickaxe is broken', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/tower-scan.ts'), 'utf8')
    assert.match(src, /async function breakTunnelPlug \(bot: any, ctl: any, S: any, toward: \{ x: number, y: number, z: number \}\)/)
    assert.match(src, /if \(await breakTunnelPlug\(bot, ctl, S, E\)\) return \{ ok: true, why: 'пробка разобрана рукой' \}/)
    assert.match(src, /if \(await breakTunnelPlug\(bot, ctl, S, E\)\) return \{ ok: true, why: 'пробка разобрана рукой после отказа кирки', moves: r\.path\.length \}/)
  })

  it('W47-2: bastion/run-loop.ts allows open ledge shift when stuck on roof within 16 bl of bastion with gold armor', () => {
    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /centerDist <= 16 && !st\.ledgeShiftTried/)
    assert.match(loopSrc, /бастион: открытый сдвиг с уступа крыши к стене/)
  })

  it('W47-3: fortress/sweep.ts breaks UP (digUp) out of low y<58 pockets, and stages/nether.ts detects stuckBoreLoop & guards low-HP/TACTICAL advance', () => {
    const sweepSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/sweep.ts'), 'utf8')
    assert.match(sweepSrc, /if \(!hit\(view\) && moved < 6 && !openNow && bot\.entity\.position\.y < 58/)
    assert.match(sweepSrc, /толща: подъём вверх из нижнего кармана \(digUp\)/)

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const stuckBoreLoop = !f\.detail\?\.found && fortMoved < 2 && \/2 раз без шага с этой клетки\|дороги нет ни прямо\/i\.test\(fStop\)/)
    assert.match(netherSrc, /if \(!atSpawner && needsView && \(state\.health \?\? 20\) < 14\)/)
    assert.match(netherSrc, /else if \(s\.status === 'interrupted' \|\| s\.code === 'TACTICAL'\)/)
  })
})

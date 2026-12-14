import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '..', '..')

describe('Wave 28 Nether: bastion approach without gold & rescan with <8 leftover ingots', () => {
  it('W28-1a: stepTunnelBarter rescans instead of stopping with "золота на торг мало (2 сл.)" when spare < 8 and 0 blocks', async () => {
    const { stepTunnelBarter } = require('../src/bastion/run-trade')
    const bot = {
      health: 20,
      food: 20,
      inventory: {
        items: () => [{ name: 'gold_ingot', count: 2 }],
        slots: []
      },
      entities: {},
      entity: { position: { x: 0, y: 64, z: 0 } }
    }
    const st: any = {
      sealed: true,
      sealedState: { own: new Set(['0,64,0']) },
      sealedDone: true,
      pitDone: false,
      blocks: 0,
      probes: 0,
      pred: new Map([['1,64,1', { pos: { x: 1, y: 64, z: 1 } }]]),
      gold: new Map(),
      chestSeen: new Map(),
      looted: new Set()
    }
    const bx: any = {
      session: { bot },
      ctl: { aborted: false },
      p: { pearls: 12 },
      bot,
      st,
      mode: 'both',
      deadline: Date.now() + 600_000,
      keep: 0,
      rescanned: false,
      minedSinceRetry: false,
      goldPhaseEnd: Date.now() + 300_000
    }
    const res = await stepTunnelBarter(bx)
    assert.equal(res, 'next', 'should return next to rescan/probe instead of stopping')
    assert.equal(bx.rescanned, true, 'should mark rescanned=true (max 1 rescan per call)')
    assert.equal(st.sealedDone, false, 'should clear sealedDone so stepSealed runs again')
    assert.equal(st.lastBarter, undefined, 'must not abort with золота на торг мало (2 сл.) before rescan')
  })

  it('W28-1b: stepSealed runs sealedSurvey probe on 0 blocks even with single hypothesis', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(src, /!bx\.minedSinceRetry && st\.blocks === 0 && \(!st\.chests \|\| !st\.chests\.length\) &&\s*\(st\.probes \|\| 0\) < 2/)
    assert.doesNotMatch(src, /\(!st\.pred\.size \|\| \(st\.hypotheses\?\.length \|\| 0\) > 1\)/)
  })

  it('W28-1c: stages/nether.ts runs sealed nether_tunnel blindApproach even without goldOn() and counts barterLowStall toward sideSwitch', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(src, /const canBlindApproach = goldOn\(\) \|\| process\.env\.ND_NE_SEALED_APPROACH !== '0'/)
    // W158: цель подхода — доступная грань тела бастиона через bastionEntryFace (y clamp [32, b.y]), а не верх y=73
    assert.match(src, /const face = bastionEntryFace\(\{ x: b\.x, y: b\.y \?\? 64, z: b\.z \}/)
    assert.match(src, /act\('nether_tunnel', \{ x: b\.x, y: bodyY, z: b\.z, radius: 20, ironOk: false/)
    assert.match(src, /const barterLowStall = !got && dugInTunnel === 0 && \/золота на торг мало\|бартер встал\//)
    // Preserve Wave 19/21/24 test invariants
    assert.match(src, /const sideEvery = hasPredGold \? 4 : 2/)
    assert.match(src, /const closeThreshold = hasPredGold \? 6 : 3/)
    assert.match(src, /ns\.pickSwings < 260/)
  })

  it('W28-1d: run-approach.ts uses radius 20 in blind mode and skips open shiftAngles <=56 blocks without gold armor', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/bastion/run-approach.ts'), 'utf8')
    assert.match(src, /radius: nearG \? 10 : NC\.blind\(\) \? 20 : 5/)
    assert.match(src, /if \(!goldWorn\(bot\) && d1Rec <= 56\) break/)
  })
})

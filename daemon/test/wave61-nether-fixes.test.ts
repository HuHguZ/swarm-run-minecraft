'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 61 Nether: Treasure y>=64 probe & y<96 ascent ceiling, plus 63-72 ingot Visit #1 minBatchGold stopMining fix', () => {
  it('W61-1: run-loop.ts keeps probe 1 horizontal at y=64..78 and route.ts caps Treasure ascent ceiling at y<96', () => {
    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(loopSrc, /st\.probes <= 1 && bot\.entity\.position\.y >= 64 && bot\.entity\.position\.y <= 78 \? \{ descendFirst: 0 \} : \{\}/)

    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /me\.y < minTargetY - 4 && me\.y < 96/)
    assert.match(routeSrc, /const stepY0 = Math\.min\(96, minTargetY, me\.y \+ 12\)/)
    assert.match(routeSrc, /me\.y >= Math\.min\(96, minTargetY - 4\)/)
    assert.match(routeSrc, /const stepY = Math\.min\(96, minTargetY, me\.y \+ 12\)/)
  })

  it('W61-2: run-trade.ts raises st.minBatchGold to 63..72 and run.ts planGold stopMining respects st.minBatchGold (preventing 4-block tick-0 abort)', () => {
    const tradeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-trade.ts'), 'utf8')
    assert.match(tradeSrc, /st\.minBatchGold = Math\.max\(Number\(st\.minBatchGold\) \|\| 0, pickSwings2 > 120 && \(st\.pred\.size \+ st\.gold\.size\) >= 4 \? 72 : 63\)/)

    const { planGold } = require('../src/bastion/run')
    let goldBlocks = 4 // 36 ingots
    const bot: any = {
      entity: { position: { x: 0, y: 50, z: 0 } },
      inventory: { items: () => [{ name: 'gold_block', count: goldBlocks }] }
    }
    const bx: any = {
      p: { gold: 36 },
      bot,
      mode: 'auto',
      wantPearls: 12,
      wantFire: 0,
      wantObs: 0,
      keep: 0,
      t0: 0,
      deadline: 600000,
      st: { pred: new Map([['100,50,100', { pos: { x: 100, y: 50, z: 100 } }]]), gold: new Map(), chestSeen: new Map(), skip: new Map(), looted: new Set(), sealed: true, minBatchGold: 72 }
    }
    planGold(bx)
    assert.equal(bx.st.stopMining(), false, 'with 36 ingots and minBatchGold=72, stopMining must return false so Visit #1 mines 7-8 blocks')

    goldBlocks = 8 // 72 ingots
    assert.equal(bx.st.stopMining(), true, 'once 72 ingots reached, stopMining must return true and exit to barter')
  })
})

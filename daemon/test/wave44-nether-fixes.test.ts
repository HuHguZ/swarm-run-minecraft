import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 44 Nether: Piglin anger cooldown & seek foes, 1-ingot stall fix, honest blind notRecognized', () => {
  it('W44-1a: seek.ts treats visible angry piglins as threats (radius 14) while keeping calm piglins tradeable', () => {
    const { isSeekFoe, seekFoeRadius, pickTrader } = require('../src/pearls/seek')
    assert.equal(isSeekFoe({ name: 'piglin', angry: true }), true, 'angry piglin must be treated as a threat')
    assert.equal(isSeekFoe({ name: 'piglin', angry: false }), false, 'calm piglin must remain tradeable')
    assert.equal(isSeekFoe({ name: 'piglin_brute', angry: false }), true)
    assert.equal(isSeekFoe({ name: 'hoglin' }), true)
    assert.equal(seekFoeRadius({ name: 'piglin_brute' }), 20)
    assert.equal(seekFoeRadius({ name: 'piglin' }), 14)
    assert.equal(seekFoeRadius({ name: 'hoglin' }), 12)

    const calm = { id: 1, name: 'piglin', baby: false, angry: false, dist: 5, pos: { x: 5, y: 40, z: 0 } }
    const angryFar = { id: 2, name: 'piglin', pos: { x: 25, y: 40, z: 0 } }
    const angryNear = { id: 3, name: 'piglin', pos: { x: 10, y: 40, z: 0 } }
    assert.equal(pickTrader([calm], [angryFar])?.id, 1, 'angry piglin 20 bl away must not block calm trader')
    assert.equal(pickTrader([calm], [angryNear]), null, 'angry piglin 5 bl from trader must block trade')
  })

  it('W44-1b: ND_ANGER_SAFE defaults ON in route.ts/gold.ts, sgChest sets lastBreak, and run-trade waits out anger before exitTunnel', () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
    const tradeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-trade.ts'), 'utf8')
    assert.match(routeSrc, /process\.env\.ND_ANGER_SAFE !== '0' && st\.lastBreak/)
    assert.match(goldSrc, /if \(sg\.bot\) sg\.bot\._ndGoldBreakAt = now/)
    assert.match(goldSrc, /S\.exposed && \(process\.env\.ND_ANGER_SAFE !== '0'/)
    assert.match(tradeSrc, /выход к торговцам: пиглины злы после золота\/сундука — жду остывания в штреке/)
    assert.ok(
      tradeSrc.indexOf('выход к торговцам: пиглины злы') < tradeSrc.indexOf('await exitTunnel(session, ctl, st, deadline)'),
      'anger cooldown wait must run BEFORE exitTunnel'
    )
  })

  it('W44-2: finalReport does not mask template gold or blind notRecognized behind "бартер встал: золота на торг мало (1 сл.)"', () => {
    const { finalReport } = require('../src/bastion/run')
    const prevBlind = process.env.ND_KNOWLEDGE
    process.env.ND_KNOWLEDGE = 'rsg'
    try {
      const makeBx = (opts: { ingots: number, tplLeft: number, blocks: number, lastBarter?: string }) => {
        const bot = {
          health: 20,
          food: 20,
          inventory: {
            items: () => opts.ingots > 0 ? [{ name: 'gold_ingot', count: opts.ingots }] : [],
            slots: []
          },
          entities: {},
          entity: { position: { x: 49, y: 42, z: 26 } }
        }
        const pred = new Map()
        for (let i = 0; i < opts.tplLeft; i++) pred.set(`10,40,${i}`, { pos: { x: 10, y: 40, z: i }, piece: 'treasure' })
        return {
          ctl: { aborted: false },
          bot,
          p: { pearls: 12 },
          t0: Date.now(),
          wantPearls: 12,
          wantFire: 0,
          wantObs: 0,
          keep: 0,
          mode: 'both',
          deadline: Date.now() + 600_000,
          st: {
            t0: Date.now(),
            sealed: true,
            blocks: opts.blocks,
            bribed: 0,
            traded: 0,
            pearls0: 0,
            gold: new Map(),
            pred,
            chests: [],
            looted: new Set(),
            gained: {},
            fights: [],
            tossed: [],
            lastBarter: opts.lastBarter
          }
        }
      }
      const r1 = finalReport(makeBx({ ingots: 1, tplLeft: 12, blocks: 0, lastBarter: 'золота на торг мало (1 сл.)' }))
      assert.match(String(r1.stopped), /золото по шаблону осталось \(12\)/, '1 leftover ingot must not hide remaining template gold')

      const r2 = finalReport(makeBx({ ingots: 1, tplLeft: 0, blocks: 0 }))
      assert.match(String(r2.stopped), /бастион не узнан/, '0 blocks mined in blind sealed mode must report notRecognized, not low-gold stall')

      const r3 = finalReport(makeBx({ ingots: 0, tplLeft: 0, blocks: 0 }))
      assert.match(String(r3.stopped), /бастион не узнан/, '0 blocks mined in blind sealed mode must NOT falsely claim золото кончилось')

      const r4 = finalReport(makeBx({ ingots: 0, tplLeft: 0, blocks: 4 }))
      assert.match(String(r4.stopped), /золото кончилось/, 'after mining >=1 gold block with 0 left, золото кончилось must still report')
    } finally {
      if (prevBlind === undefined) delete process.env.ND_KNOWLEDGE
      else process.env.ND_KNOWLEDGE = prevBlind
    }
  })

  it('W44-3: run-approach tightens nearMemo to <40 when pred is empty, run-loop propagates probeRes stop, and stages/nether caps zeroGoldStreak', () => {
    const approachSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-approach.ts'), 'utf8')
    const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(approachSrc, /st\.pred\.size > 0 \? 96 : 40/)
    assert.match(loopSrc, /if \(probeRes === 'next' \|\| probeRes === 'stop'\) return probeRes/)
    assert.match(netherSrc, /bs\.zeroGoldStreak = got \? 0 : \(bs\.zeroGoldStreak \|\| 0\) \+ 1/)
  })
})

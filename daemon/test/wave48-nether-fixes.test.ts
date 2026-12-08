'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 48 Nether: batch >=36 gold before seek, deeper Treasure gold descent, plug exposed gold before pickUp, portal ping-pong backoff', () => {
  it('W48-1a: run-trade.ts mines more predicted gold up to >=36 ingots before exiting to seek when pick swings > 28', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-trade.ts'), 'utf8')
    assert.match(src, /spare\(bx\) >= 8 && spare\(bx\) < 36 && \(st\.pred\.size > 0 \|\| st\.gold\.size > 0\)/)
    assert.match(src, /if \(pickSwings > 28\) \{/)
    assert.match(src, /штрек: добираю золото до >=36 слитков перед выходом в seek/)
  })

  it('W48-1b: sealed-gold/route.ts allows up to 5 descents of 16 blocks (minY>=38) to reach Treasure gold from roof y=79', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(src, /\(st\.descendsSG \|\| 0\) >= 5/)
    assert.match(src, /const drop = Math\.min\(16, Math\.max\(6, Math\.floor\(me\.y - Math\.max\(38, minTargetY\)\)\)\)/)
    assert.match(src, /minY: Math\.max\(38, minTargetY - 2\)/)
  })

  it('W48-2: sealed-gold/gold.ts plugs exposed gold holes immediately before any pickUp in !st.fastSafe mode (preventing (-97,41,42) piglin breach) and requires >=3 fillers', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
    assert.match(src, /if \(!st\.fastSafe && tk\.opens && SL\.fillerCount\(bot\) < 3\)/)
    assert.match(src, /if \(!st\.fastSafe\) \{[\s\S]*?if \(tk\.opens\) \{[\s\S]*?const closed = await SL\.fillCell\(bot, tk\.t\.pos\)/)
    assert.match(src, /await hunker\(session, ctl, st, 'золото: заплатка не встала'\)/)
  })

  it('W48-3: stages/nether.ts backs off 5s when enterNether returns went=false in overworld to stop 1137x portal ping-pong spin', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    const hits = src.match(/if \(dim\(\) === 'overworld' && !died\) await act\('wait', \{ seconds: 5 \}\)\.catch\(\(\) => null\)/g) || []
    assert.equal(hits.length, 2, 'both bastion and nether enterNether guards must back off 5s')
  })
})

'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 54 Nether: wither-safe spawner box/lintel hold in blaze-melee & entryBreach propagation in tryAscendToGold', () => {
  it('W54-1: blaze-melee.ts handles wither_skeleton within 10 bl. in earlyFireCover (backstep + witherLintelCells + boxRest to hp>=15) and forbids hp<=6 bail into open refuge under threat', () => {
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(blazeSrc, /const earlyWitherNear = others\.filter\(e => e\.name === 'wither_skeleton' && feetDist\(e\) <= 10\)/)
    assert.match(blazeSrc, /const earlyWitherCover = hp <= 11 && !!earlyWitherNear/)
    assert.match(blazeSrc, /Ww\.witherLintelCells\(p => bot\.blockAt\(p\), bot\.entity\.position, earlyWitherNear\.position\)/)
    assert.match(blazeSrc, /const hostileHoldLowHp = curHp <= 6 && \(!!earlyWitherNear \|\| blazes\.some\(e => B\.seesMe\(bot, e\)\)\) && \(fillerCount\(\) >= 4 \|\| hasFoodInv\(\)\)/)
    assert.match(blazeSrc, /if \(curHp <= 7\.5 && !earlyWitherNear\)/)
  })

  it('W54-2: sealed-gold/route.ts propagates entryBreach=() => true when tryAscendToGold plans via breachOk (fixing s2 Treasure y=75..77 foreign-air aborts) and allows up to 5 ascent steps', () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /\(st\.ascendsSG \|\| 0\) >= 5/)
    assert.match(routeSrc, /if \(rUpB\.ok\) \{ rUp = rUpB; entryBreach = \(\) => true \}/)
  })
})

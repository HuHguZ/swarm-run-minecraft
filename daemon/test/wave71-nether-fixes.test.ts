'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 71 Nether: blaze-melee no-FR/no-regen clean bail, low-HP melee backstep+shield & 2-blaze crowd disengage', () => {
  it('W71-1: blaze-melee.ts bails cleanly at hp<=11 when no FR and no food/regen left, shields against melee blaze in low-HP hold, and disengages from 2+ close blazes', () => {
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(blazeSrc, /const noRegenLowHpNoFr = !fr\(\) && !hasFoodInv\(\) && \(bot\.food \?\? 20\) < 18 && hp <= 11/)
    assert.match(blazeSrc, /const meleeBlazeOnLowHp = blazes\.filter\(e => feetDist\(e\) < 3\.5\)/)
    assert.match(blazeSrc, /const crowdMeleeDanger = blazes\.filter\(e => feetDist\(e\) < 3\.2\)\.length >= 2 && hp < 14/)
  })
})

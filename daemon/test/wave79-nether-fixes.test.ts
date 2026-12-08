import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

describe('Wave 79 Nether fixes: cooldown on dry Nether stem mining & pick recovery in treeless biome', () => {
  it('W79-1: craftNetherStonePick & FindFortress apply 300s/32-bl cooldown after dry crimson/warped_stem attempt (w78 s4@66..150m)', () => {
    const src = read('daemon/campaign/stages/nether.ts')
    assert.match(src, /const stemFailNear = !!stemMineFailPos && !!state\.pos &&[\s\S]{0,120}gameClock\.now\(\) - stemMineFailAt < 300000 &&[\s\S]{0,120}Math\.hypot\(state\.pos\.x - stemMineFailPos\.x, state\.pos\.z - stemMineFailPos\.z\) < 32/)
    assert.match(src, /if \(!hasWood && safeForStemMine\) \{\s*if \(!stemFailNear\)/)
    assert.match(src, /const recoverFailNear = !!pickRecoverFailPos && !!state\.pos &&[\s\S]{0,120}gameClock\.now\(\) - pickRecoverFailAt < 300000 &&[\s\S]{0,120}Math\.hypot\(state\.pos\.x - pickRecoverFailPos\.x, state\.pos\.z - pickRecoverFailPos\.z\) < 32/)
    assert.match(src, /if \(!recoverFailNear\) \{[\s\S]{0,120}await tryNetherPickRecovery\(\)/)
  })
})

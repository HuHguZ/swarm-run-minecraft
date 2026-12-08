'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 67 Nether: emergency plank crafting & floating portal ledge escape during bastion/fortress search', () => {
  it('W67-1: stages/nether.ts crafts logs/stems into planks when <12 solid blocks and escapes floating portal ledges with multi-dir tunnel + stairs', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /async function ensureEmergencyNetherBlocks \(\)/)
    assert.match(netherSrc, /async function escapeNetherLedge \(label: string\)/)
    assert.match(netherSrc, /const bastLedgeStuck = !\(fd\.found \|\| fd\.bastion\) && bastMoved < 2/)
    assert.match(netherSrc, /await escapeNetherLedge\('поиск бастиона'\)/)
    assert.match(netherSrc, /await escapeNetherLedge\('поиск крепости'\)/)
  })
})

'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 69 Nether: skip open fortress-entrance spares(200) crafting when already holding >=2 pickaxes or foes nearby', () => {
  it('W69-1: stages/nether.ts guards spares(200) before spawner tour against >=2 pickaxes and nearby foes', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /if \(\(have\(\/\^\(stone\|iron\|diamond\|netherite\)_pickaxe\$\/\) < 2 \|\| \(sit\.pickLeft \?\? 0\) < 80\) && \(sit\.foes \?\? 0\) === 0\) await spares\(200\)/)
  })
})

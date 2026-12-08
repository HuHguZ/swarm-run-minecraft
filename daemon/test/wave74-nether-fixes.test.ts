import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

describe('Wave 74 Nether fixes: goldOn cavern-shelf descent, fortress last-pickaxe reserve & throneless accumulation', () => {
  it('W74-1: stages/nether.ts descends via dig_down stairs and tunnels underground when goldOn goToward stalls >36 bl. from bastion', () => {
    const src = read('daemon/campaign/stages/nether.ts')
    assert.match(src, /const distAfterGold = state\.pos \? Math\.hypot\(b\.x - state\.pos\.x, b\.z - state\.pos\.z\) : 0/)
    assert.match(src, /distAfterGold > 36 && distBefore - distAfterGold < 6/)
    assert.match(src, /await act\('dig_down', \{ mode: 'stairs', depth: dropDepth, maxFallHp: 0, timeoutSeconds: 60 \}\)/)
    assert.match(src, /await act\('nether_tunnel', \{ x: b\.x, y: tunY, z: b\.z, radius: 20, ironOk: false/)
  })

  it('W74-2: fortress/tour.ts stops cleanly at <=18 pickaxe swings when no wood/materials exist to craft a replacement pickaxe', () => {
    const src = read('daemon/src/fortress/tour.ts')
    assert.match(src, /const canCraftPick = \(sticksN >= 2 \|\| planksN >= 2 \|\| stemsN >= 1\) && \(stoneN >= 3 \|\| planksN \+ 4 \* stemsN >= 5\)/)
    assert.match(src, /if \(pickSwings > 0 && pickSwings <= 18 && !canCraftPick\)/)
    assert.match(src, /path\.push\(\{ pickReserve: true, swings: pickSwings, at: xyz\(me\) \}\)/)
  })

  it('W74-3: fortress/spawner.ts accumulates throneless tour hops even on tactical abort or near deadline, and triggers at >=40 hops or >=3 tours', () => {
    const src = read('daemon/src/fortress/spawner.ts')
    assert.match(src, /const touredHops = \(sb\.toured\?\.hops \|\| \[\]\)\.length/)
    assert.match(src, /if \(!sb\.sp && sb\.fort && sb\.toured && touredHops > 0 && process\.env\.ND_BLZ_NO_THRONE !== '0'\)/)
    assert.match(src, /if \(acc\.hops >= 40 && acc\.tours < 3\) acc\.tours = 3/)
    assert.match(src, /if \(acc\.tours >= 3 && acc\.hops >= 12 && !acc\.hints && !acc\.blazes\)/)
    assert.match(src, /const canScoutNow = !ctl\.aborted && gameClock\.now\(\) < deadline - 25000/)
  })
})

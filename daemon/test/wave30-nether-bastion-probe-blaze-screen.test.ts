import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '..', '..')

describe('Wave 30 Nether: bastion blindTower + horizontal probe fallback & blaze early screen/cover reset', () => {
  it('W30-2a: run-loop.ts enables 1 safe blindTower in gold armor without visible brute and retries horizontal probe when descendFirst stalls', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/bastion/run-loop.ts'), 'utf8')
    assert.match(src, /const blindTower = blind && process\.env\.ND_BASTION_BLIND_TOWER !== '0' && st\.towered < 1 && goldWorn\(bot\) && !mobs\(bot, 'piglin_brute', 20\)\.some\(e => seesMob\(bot, e\)\)/)
    assert.match(src, /if \(probeDescend > 0 && !r\.moved && !r\.down && !r\.danger && !ctl\.aborted && !targets\(\) && !st\.pred\.size/)
  })

  it('W30-2b: blaze-melee.ts raises early wall screen window to 3100ms and resets coverCell on damage taken in cover', () => {
    const src = fs.readFileSync(path.join(REPO, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(src, /if \(phase === 'в укрытии'\) \{ out\.coverAt = 0; out\.coverCell = null \}/)
    assert.match(src, /radar\.quietFor\(e\) <= \(blazes\.some\(x => B\.reachTo\(bot, x\) <= REACH\) \? 1500 : 3100\)/)
    assert.match(src, /const urgent = blazes\.some\(e => B\.reachTo\(bot, e\) <= REACH\) \? 1500 : 3100/)
  })
})

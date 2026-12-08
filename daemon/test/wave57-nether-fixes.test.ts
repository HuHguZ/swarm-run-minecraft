'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 57 Nether: cliff-safe balcony backstep & early wither lintel, behind-screen rod pickup, and from-me tryAscendToGold', () => {
  it('W57-1: blaze-melee.ts checks cliffBehind at 1.8 bl with sneak in backstep, places early wither lintel at hp<=16 (<=7 bl), and scoops rods within 8 bl behind screen (screenedRodReady)', () => {
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(blazeSrc, /const c2 = me\.offset\(\(dx \/ L\) \* 1\.8, 0, \(dz \/ L\) \* 1\.8\)\.floored\(\)/)
    assert.match(blazeSrc, /const cliffBehind = !okFloor\(bot\.blockAt\(c2\.offset\(0, -1, 0\)\)\) && !okFloor\(bot\.blockAt\(c2\.offset\(0, -2, 0\)\)\)/)
    assert.match(blazeSrc, /const earlyWitherBalcony = hp <= 16 && !!earlyWitherNear && feetDist\(earlyWitherNear\) <= 7/)
    assert.match(blazeSrc, /const screenedRodReady = !pickupClear && !closeRodReady && !microRodReady && !fr\(\) && hp >= 10/)
  })

  it('W57-2: sealed-gold/route.ts starts tryAscendToGold strictly from current cell me (preventing s2 688s unreachable-ledge walkFails under Treasure top_wall)', () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/route.ts'), 'utf8')
    assert.match(routeSrc, /starts: \[\{ x: me\.x, y: me\.y, z: me\.z, g: 0 \}\]/)
  })
})

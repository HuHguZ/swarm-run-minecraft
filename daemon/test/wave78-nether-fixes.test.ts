import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

describe('Wave 78 Nether fixes: dead <=4-swing iron_pickaxe reserve bypass & FindFortress local stone pick craft', () => {
  it('W78-1: fortress/scout.ts & fortress/legs.ts ignore <=4-durability iron_pickaxe in hasHighPick reserve guard (w77 s4@116m)', () => {
    const scoutSrc = read('daemon/src/fortress/scout.ts')
    const legsSrc = read('daemon/src/fortress/legs.ts')
    for (const [name, src] of [['scout.ts', scoutSrc], ['legs.ts', legsSrc]] as const) {
      assert.match(src, /const max = Number\(i\.maxDurability\)/, `${name} must inspect maxDurability`)
      assert.match(src, /const used = Number\(i\.durabilityUsed \?\? 0\)/, `${name} must inspect durabilityUsed`)
      assert.match(src, /return !\(Number\.isFinite\(max\) && max > 0 && max - used <= 4\)/, `${name} must exclude <=4-swing dead iron_pickaxe`)
      assert.match(src, /bot\._ndBastionSearchReserve = hasHighPick\(\)/, `${name} must preserve W31-2a contract`)
    }
    const isUsable = (i: any) => {
      if (!/^(iron|diamond|netherite)_pickaxe$/.test(i?.name || '')) return false
      const max = Number(i.maxDurability)
      const used = Number(i.durabilityUsed ?? 0)
      return !(Number.isFinite(max) && max > 0 && max - used <= 4)
    }
    assert.equal(isUsable({ name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 249 }), false, '1-swing iron_pickaxe must not block search')
    assert.equal(isUsable({ name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 246 }), false, '4-swing iron_pickaxe must not block search')
    assert.equal(isUsable({ name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 245 }), true, '5-swing iron_pickaxe stays protected')
    assert.equal(isUsable({ name: 'iron_pickaxe' }), true, 'mock iron_pickaxe without durability metadata stays protected')
  })

  it('W78-2: stages/nether.ts crafts expendable stone pickaxe before FindFortress and retries on BASTION_SEARCH_SUPPLY', () => {
    const src = read('daemon/campaign/stages/nether.ts')
    assert.match(src, /if \(!have\(\/\^\(stone\|wooden\)_pickaxe\$\/\) \|\| \(sit\.pickLeft \?\? 0\) < 45\) \{\s*await craftNetherStonePick\(\)\s*\}/)
    // W78-2 retry contract kept; W132/8 removes the dead end (no blind `break`): recovery, then plan B (rods),
    // then hand off only after repeated supply failures.
    assert.match(src, /if \(f\.code === 'BASTION_SEARCH_SUPPLY' \|\| \/BASTION_SEARCH_SUPPLY\/\.test\(String\(f\.error \|\| ''\)\)\) \{\s*if \(await craftNetherStonePick\(\)\) continue/,
      'W78-2: crafts expendable stone pick and retries on BASTION_SEARCH_SUPPLY')
    assert.match(src, /const rec = await tryNetherPickRecovery\(\)/, 'W132/8: pick recovery before plan B')
    assert.match(src, /крепость известна — стержни вместо поиска крепости/, 'W132/8 plan B: blaze rods instead of a stalled fortress search')
    assert.match(src, /if \(supplySupplyFails >= 2\)/, 'W132/8: hand off to the graph after repeated supply failures')
  })
})

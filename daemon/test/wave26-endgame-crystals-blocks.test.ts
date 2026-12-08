'use strict'
// Wave 26 Endgame (w25-l2-sh-dragon/slot-2 & slot-4):
// 1) FILLER_RE accepts dripstone_block, stone_bricks variants, sandstone, calcite, basalt, all planks (rejects sand/gravel/obsidian/slabs);
// 2) dfKit & crystalKitState preserve island:true near fountain (<40 bl), eliminating cobblestone 0/16 deadlock on End island (slot-4);
// 3) stages/end.ts stays in mode:'full' while lastCrystalsLeft > 0 and canTowerCrystals, then switches to mode:'dragon' at 0 crystals (slot-2);
// 4) dfCenter mines end_stone when <16 blocks on island with pickaxe, allocates 70% crystal budget at 0 arrows, and stages/end.ts refreshes after End entry.
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import { FILLER_RE } from '../src/dragon/dig-down-to'
import { crystalKitState, missing } from '../src/dragon/bridge-to-island'
import { dfOpen, dfKit } from '../src/dragon/dragon/state'
import { load, ready } from './campaign-seams-fixture'

test('W26-1: FILLER_RE accepts stronghold/cave solid building blocks and rejects gravity/non-solid/obsidian blocks', () => {
  for (const ok of [
    'cobblestone', 'end_stone', 'netherrack', 'dripstone_block', 'sandstone', 'red_sandstone',
    'stone_bricks', 'mossy_stone_bricks', 'cracked_stone_bricks', 'chiseled_stone_bricks',
    'calcite', 'basalt', 'smooth_basalt', 'terracotta', 'oak_planks', 'jungle_planks', 'cherry_planks', 'crimson_planks'
  ]) {
    assert.equal(FILLER_RE.test(ok), true, `expected FILLER_RE to accept ${ok}`)
  }
  for (const bad of ['sand', 'gravel', 'obsidian', 'bedrock', 'pointed_dripstone', 'smooth_stone_slab', 'stone_brick_stairs', 'iron_bars']) {
    assert.equal(FILLER_RE.test(bad), false, `expected FILLER_RE to reject ${bad}`)
  }
})

test('W26-2: dfKit and crystalKitState preserve island:true near fountain (<40 bl) so slot-4 never stalls on cobblestone 0/16', () => {
  const mkEndBot = (invItems: any[]): any => ({
    entity: { id: 1, position: new Vec3(9.5, 63, 7.5), onGround: true },
    health: 20,
    food: 20,
    game: { dimension: 'the_end' },
    entities: {
      10: { id: 10, name: 'end_crystal', position: new Vec3(40, 80, 0), isValid: true },
      20: { id: 20, name: 'ender_dragon', position: new Vec3(0.5, 64, 0.5), isValid: true }
    },
    inventory: { items: () => invItems, slots: [] },
    blockAt: (p: Vec3) => ({ name: p.y < 63 ? 'end_stone' : 'air', boundingBox: p.y < 63 ? 'block' : 'empty', position: p.floored() })
  })

  // Case A: 0 filler blocks, 0 pickaxe, stone_sword, on End island near fountain with flexible:true -> NO cobblestone 0/16 stop!
  const botBare = mkEndBot([{ name: 'stone_sword', count: 1 }, { name: 'water_bucket', count: 1 }])
  const dfBare = dfOpen({ bot: botBare }, { aborted: false, onAbort: [] }, { mode: 'dragon', flexible: true })
  assert.equal(dfKit(dfBare), undefined, 'dfKit must NOT stop with cobblestone 0/16 on End island when flexible:true + sword')

  // Case B: slot-4 exact inventory with dripstone_block x17 -> blocks === 17 (>= 16), passes even strict mode:dragon!
  const botDrip = mkEndBot([{ name: 'stone_sword', count: 1 }, { name: 'dripstone_block', count: 17 }, { name: 'water_bucket', count: 1 }])
  const dfDrip = dfOpen({ bot: botDrip }, { aborted: false, onAbort: [] }, { mode: 'dragon', flexible: false })
  assert.equal(dfDrip.kit.blocks, 17)
  assert.equal(dfKit(dfDrip), undefined, 'dfKit must count dripstone_block x17 as valid filler blocks')

  // Case C: crystalKitState preserves island:true when seenAt lacks explicit island property
  const st = crystalKitState(botBare, { crystals: 8, caged: 2 }, true)
  assert.equal(st.island, true)
  assert.deepEqual(missing(dfBare.kit, 'dragon', st, { flexible: true }), [])
})

test('W26-3: stages/end.ts keeps mode:full while lastCrystalsLeft > 0 and canTowerCrystals, then switches to mode:dragon at 0 crystals', async () => {
  const state = ready({ red_bed: 0, bow: 1, spectral_arrow: 12 })
  state.dimension = 'the_end'
  state.health = 20
  state.food = 20
  let callIdx = 0
  const c = load(state, (method: string) => {
    if (method === 'dragon') {
      callIdx++
      // Call 1 spends all 12 arrows and leaves 3 crystals alive (slot-2 w25)
      if (callIdx === 1) {
        state.inventory.spectral_arrow = 0
        return { dragon: { hpNow: 200, won: false }, crystals: { left: 3 } }
      }
      // Call 2 (must STILL be mode:full!) clears the last 3 crystals -> left: 0
      if (callIdx === 2) {
        return { dragon: { hpNow: 185, won: false }, crystals: { left: 0 } }
      }
      // Call 3 (0 crystals left, 0 arrows -> mode:dragon!) kills the dragon
      return { dragon: { hpNow: 0, won: true }, crystals: { left: 0 } }
    }
    return {}
  })
  c.known.endPortal = { x: 100, y: 30, z: 100 }
  await c.run('dragon')

  const dCalls = c.calls.filter((x: any) => x.method === 'dragon')
  assert.equal(c.known.dragonWon, true)
  assert.deepEqual(
    dCalls.map((x: any) => x.params.mode),
    ['full', 'full', 'dragon'],
    'must stay in mode:full while crystals.left > 0 with water_bucket+pickaxe, then switch to mode:dragon at 0 crystals'
  )
})

test('W26-4: route.ts mines end_stone when <16 blocks on island and stages/end.ts refreshes after End entry', () => {
  const routeSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/dragon/route.ts'), 'utf8')
  assert.match(routeSrc, /countOf\(bot, FILLER_RE\) < 16 && findItem\(bot, \/_pickaxe\$\/\)/)
  assert.match(routeSrc, /mineEndStone\(session, ctl, 24, df\.stats\)/)
  assert.match(routeSrc, /hasBowArrows \? 0\.50 : 0\.70/)

  const endSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/end.ts'), 'utf8')
  assert.match(endSrc, /let lastCrystalsLeft: number \| null = null/)
  assert.match(endSrc, /if \(!\(f\.detail && f\.detail\.entered\)\) throw new Error\('в Энд не вошёл'\)\r?\n\s*await refresh\(\)/)
  assert.equal(/const progressed\s*=/.test(endSrc), false)
})

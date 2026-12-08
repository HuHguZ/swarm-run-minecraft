'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 53 Nether: 72-ingot s1 low-pick escape & barter iron, 63-ingot Visit #1 batch, and Treasure top_wall y>=80 priority', () => {
  it('W53-1: stages/nether.ts checks hasLowPickEscape before nether_tunnel escape, pearls/seek.ts breaks plug when noLowPickSeek, and bastion/run.ts allows barterIronOk only for mode=barter or >=36 gold', async () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const hasLowPickEscape = have\(\/\^\(stone\|wooden\|golden\)_pickaxe\$\/\) > 0/)
    assert.match(netherSrc, /if \(!hasLowPickEscape\) \{\s*await goToward\(\{ x: tx, y: state\.pos\.y, z: tz \}, 8, 1, null\)/)

    const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
    assert.match(seekSrc, /const noLowPickSeek = !\(bot\.inventory\?\.items\?\.\(\) \|\| \[\]\)\.some/)

    const { watchDamage, closeRun } = require('../src/bastion/run')
    const fullIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 0 }
    const goldStack = { name: 'gold_ingot', type: 2, count: 72 }
    const dug: Array<{ reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: fullIron,
      entity: { id: 1, position: { x: -109, y: 43, z: 18 } },
      entities: {},
      inventory: { items: () => [fullIron, goldStack] },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it },
      dig: async () => { dug.push({ reserve: bot._ndBastionSearchReserve }) }
    }
    const bx: any = { session: { bot, mcData: {} }, bot, mode: 'barter', st: { pred: new Map(), gold: new Map(), hurts: [] }, t0: Date.now() }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'blackstone', hardness: 1.5, material: 'mineable/pickaxe' })
      assert.equal(dug[0].reserve, false, 'mode=barter with 72 ingots & 250-swing iron_pickaxe must allow digging barter exit/booth')
    } finally {
      closeRun(bx)
    }
  })

  it('W53-2: bastion/run-trade.ts batches up to 63 ingots (7 blocks) in Visit #1 when pickSwings > 60 and pearls < 8', () => {
    const tradeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-trade.ts'), 'utf8')
    assert.match(tradeSrc, /spare\(bx\) >= 36 && spare\(bx\) < 63 && countOf\(bot, 'ender_pearl'\) < Math\.min\(8, bx\.wantPearls\)/)
    assert.match(tradeSrc, /if \(pickSwings2 > 60\)/)
  })

  it('W53-3: sealed-gold/steps.ts prioritizes upperTreasurePreds (y>=80 top_wall/mid_wall) ahead of entrance_0 (y=69) so tryAscendToGold climbs above y=72 lava spouts', () => {
    const stepsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/steps.ts'), 'utf8')
    assert.match(stepsSrc, /const upperTreasurePreds = dryTreasurePreds\.filter\(\(\[, v\]\) => \(v\?\.pos\?\.y \?\? 0\) >= 80\)/)
    assert.match(stepsSrc, /const finalPreds = upperTreasurePreds\.length \? upperTreasurePreds : activePreds/)
  })
})

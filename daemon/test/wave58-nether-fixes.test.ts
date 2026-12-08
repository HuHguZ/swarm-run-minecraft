'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 58 Nether: Mineflayer bot.entity.isOnFire fix & spawner eyeDy<=4.0, Treasure 72-bl iron finish, and 16-bl piglin breach guard', () => {
  it('W58-1: blaze-melee.ts reads real Mineflayer fire flag (bot.entity.isOnFire / metadata[0]&1) for earlyBurnCover & entityBurnHold, and widens spawner target eyeDy to <=4.0', () => {
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(blazeSrc, /const isBurningNow = !!\(bot\.entity\?\.isOnFire \|\| \(bot\.entity as any\)\?\.onFire \|\| \(bot as any\)\.isOnFire \|\| \(\(\(bot\.entity as any\)\?\.metadata\?\.\[0\] \?\? 0\) & 0x01\)\)/)
    assert.match(blazeSrc, /const earlyBurnCover = !fr\(\) && hp <= 11 && isBurningNow/)
    assert.match(blazeSrc, /const entityBurnHold = isBurningNow && curHp <= 9 && \(fillerCount\(\) >= 4 \|\| hasFoodInv\(\)\)/)
    assert.match(blazeSrc, /const maxEyeDyNoFr = underHit && !fr\(\) \? 4\.2 : \(sortie \|\| !!spawner\) \? 4\.0/)
  })

  it('W58-2: bastion/run.ts widens finishToGoldIronOk to full bastion diagonal (<=72 bl) while keeping >120 iron swing reserve, and gold.ts checks 16-bl piglin anger radius', async () => {
    const { watchDamage, closeRun } = require('../src/bastion/run')
    const fullIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 0 }
    const dug: Array<{ reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: fullIron,
      entity: { id: 1, position: { x: -5, y: 82, z: 107 } },
      entities: {},
      inventory: { items: () => [fullIron] },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it },
      dig: async () => { dug.push({ reserve: bot._ndBastionSearchReserve }) }
    }
    const pred = new Map([['25,88,140', { pos: { x: 25, y: 88, z: 140 }, piece: 'treasure/ramparts/top_wall' }]])
    const bx: any = { session: { bot, mcData: {} }, bot, mode: 'auto', st: { pred, gold: new Map(), hurts: [] }, t0: Date.now() }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'basalt', hardness: 1.25, material: 'mineable/pickaxe' })
      assert.equal(dug[0].reserve, false, '45 bl across 48x48 Treasure bastion with 250 iron swings must allow digging basalt')
    } finally {
      closeRun(bx)
    }

    const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
    assert.match(goldSrc, /const nearPiglins = mobs\(bot, 'piglin', 16\)\.filter/)
  })
})

'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 55 Nether: Treasure final-18bl iron finish & fast stalled side-switch, plus bastion avoid in barterOnly/run-trade seek', () => {
  it('W55-1: bastion/run.ts allows finishToGoldIronOk ONLY within <=18 bl of predicted gold with >120 iron swings remaining, and stages/nether.ts triggers side-switch after 2 zero-dig stalled runs', async () => {
    const { watchDamage, closeRun } = require('../src/bastion/run')
    const fullIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 0 }
    const halfIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 140 }
    let items: any[] = [fullIron]
    const dug: Array<{ reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: fullIron,
      entity: { id: 1, position: { x: -4, y: 81, z: 107 } },
      entities: {},
      inventory: { items: () => items },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it },
      dig: async () => { dug.push({ reserve: bot._ndBastionSearchReserve }) }
    }
    const pred = new Map([['-4,86,107', { pos: { x: -4, y: 86, z: 107 }, piece: 'treasure/ramparts/top_wall' }]])
    const bx: any = { session: { bot, mcData: {} }, bot, mode: 'auto', st: { pred, gold: new Map(), hurts: [] }, t0: Date.now() }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'basalt', hardness: 1.25, material: 'mineable/pickaxe' })
      assert.equal(dug[0].reserve, false, 'within 5 bl of predicted top_wall gold with 250 iron swings must allow digging basalt')

      // With <= 120 swings left (250-140=110), MUST keep _ndBastionSearchReserve=true (never burn iron_pickaxe!)
      items = [halfIron]
      bot.heldItem = halfIron
      await bot.dig({ name: 'basalt', hardness: 1.25, material: 'mineable/pickaxe' })
      assert.equal(dug[1].reserve, true, 'must stop finishToGoldIronOk at <=120 swings so iron_pickaxe is never burned to 0')
    } finally {
      closeRun(bx)
    }

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const stalledAtSpot = !got && dugInTunnel === 0 && movedInBastion < 2/)
    assert.match(netherSrc, /const sideTriggerAt = stalledAtSpot \? Math\.min\(effectiveSideEvery, 2\) : effectiveSideEvery/)
  })

  it('W55-2: bastion/run-setup.ts and run-trade.ts pass bastion avoid (r=20) to fallback seek and check visible brutes (18 bl) before open barter', () => {
    const setupSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-setup.ts'), 'utf8')
    assert.match(setupSrc, /const seenBruteOpen = mobs\(bot, 'piglin_brute', 18\)/)
    assert.match(setupSrc, /const avoidSite = rec && Number\.isFinite\(rec\.x\) && Number\.isFinite\(rec\.z\) \? \{ x: rec\.x, z: rec\.z, r: 20 \} : undefined/)
    assert.match(setupSrc, /\.\.\.\(avoidSite \? \{ avoid: avoidSite \} : \{\}\)/)

    const tradeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-trade.ts'), 'utf8')
    assert.match(tradeSrc, /const avoidSite = bx\.rec && Number\.isFinite\(bx\.rec\.x\) && Number\.isFinite\(bx\.rec\.z\) \? \{ x: bx\.rec\.x, z: bx\.rec\.z, r: 20 \} : undefined/)
  })
})

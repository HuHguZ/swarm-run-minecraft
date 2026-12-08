'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 62 Nether: ceiling stair descent over bastion, <=12bl closeGoldIronOk (>60), and 72-ingot cluster cap + patch seal', () => {
  it('W62-1: stages/nether.ts descends via dig_down stairs when horizontally <=28 bl over bastion with dy>20', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /Math\.hypot\(b\.x - state\.pos\.x, b\.z - state\.pos\.z\) <= 28 &&/)
    assert.match(netherSrc, /state\.pos\.y - \(b\.y \?\? 64\) > 20 &&/)
    assert.match(netherSrc, /await act\('dig_down', \{ mode: 'stairs', depth: stepDepth, direction: dir, maxFallHp: 0, timeoutSeconds: 120 \}\)/)
  })

  it('W62-2: bastion/run.ts allows closeGoldIronOk within <=12 bl of pred gold in active sealedState with >60 swings, and caps HF.clusterLeft at spare<72', async () => {
    const { watchDamage, closeRun, planGold } = require('../src/bastion/run')
    const iron80 = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 170 } // 80 swings left (>60, <=120)
    const iron50 = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 200 } // 50 swings left (<=60)
    let items: any[] = [iron80]
    const dug: Array<{ reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: iron80,
      entity: { id: 1, position: { x: 3, y: 90, z: 153 } },
      entities: {},
      inventory: { items: () => items },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it },
      dig: async () => { dug.push({ reserve: bot._ndBastionSearchReserve }) }
    }
    const pred = new Map([['6,90,153', { pos: { x: 6, y: 90, z: 153 }, piece: 'treasure/ramparts/top_wall' }]])
    const bx: any = {
      session: { bot, mcData: {} },
      bot,
      mode: 'auto',
      p: { gold: 72 },
      wantPearls: 12,
      wantFire: 0,
      wantObs: 0,
      keep: 0,
      t0: Date.now(),
      deadline: Date.now() + 600000,
      st: { pred, gold: new Map(), chestSeen: new Map(), skip: new Map(), looted: new Set(), sealed: true, sealedState: { own: new Set(), dug: 10 }, hurts: [] }
    }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'polished_blackstone_bricks', hardness: 1.5, material: 'mineable/pickaxe' })
      assert.equal(dug[0].reserve, false, 'within 3 bl of top_wall gold in active sealedState with 80 iron swings must allow digging')

      items = [iron50]
      bot.heldItem = iron50
      await bot.dig({ name: 'polished_blackstone_bricks', hardness: 1.5, material: 'mineable/pickaxe' })
      assert.equal(dug[1].reserve, true, 'at <=60 iron swings must restore search reserve')
    } finally {
      closeRun(bx)
    }

    // With 8 gold blocks (72 ingots), stopMining must stop even with a close cluster in 3 bl.!
    items = [{ name: 'gold_block', count: 8 }]
    planGold(bx)
    assert.equal(bx.st.stopMining(), true, 'at >=72 ingots stopMining must return true instead of overstaying to 11 blocks')

    const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/sealed-gold/gold.ts'), 'utf8')
    assert.match(goldSrc, /if \(typeof sealBody === 'function' && !ctl\.aborted && SL\.exposure\(bot, S\.own\)\.length\)/)
  })
})

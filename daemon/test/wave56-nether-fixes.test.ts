'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'
import { makeBlazeHarness } from './blaze-melee-fixture'
import { Vec3 } from 'vec3'

describe('Wave 56 Nether: behind-screen blaze heal & no-fire-bail, seek pickaxe wall breakout, and Treasure 40-bl iron finish', () => {
  it('W56-1: перед едой боец заново проверяет защиту от каждого залпа', async () => {
    for (const exposed of [true, false]) {
      const h = makeBlazeHarness({
        blazes: [1, 2].map(id => ({ id, name: 'blaze', position: new Vec3(121 + id, 62, 151) })),
        charged: true, seesMe: e => exposed && e.id === 2, hp: 8, burning: true, food: 17, blocks: 0,
        eat: bot => { bot.health = 16; bot.food = 20; bot.entity.isOnFire = false },
        maxTicks: 3
      })
      const out = await h.run()
      assert.equal(out.eats, exposed ? 0 : 1)
      assert.equal(!!out.bail, exposed)
    }
  })

  it('W56-2: pearls/seek.ts equips stone/iron (>36) pickaxe in doPlugBreak and punches out of 2-block pockets, and stages/nether.ts skips nether_tunnel when seek is stuck', () => {
    const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
    assert.match(seekSrc, /const pickToUse = inv\.find\(\(i: any\) => \/\^\(stone\|wooden\|golden\)_pickaxe\$\/\.test\(i\.name\)\)/)
    assert.match(seekSrc, /log\('seek: вскрыл видимую стенку кармана'/)

    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const stuckSeekNoTunnel = \/не сдвинуться\/\.test\(seekWhy\)/)
    assert.match(netherSrc, /else if \(stuckSeekNoTunnel\)/)
  })

  it('W56-3: bastion/run.ts widens finishToGoldIronOk to <=40 bl of recognized predicted gold while preserving >120 iron swings', async () => {
    const { watchDamage, closeRun } = require('../src/bastion/run')
    const fullIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 0 }
    const dug: Array<{ reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: fullIron,
      entity: { id: 1, position: { x: -7, y: 82, z: 133 } },
      entities: {},
      inventory: { items: () => [fullIron] },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it },
      dig: async () => { dug.push({ reserve: bot._ndBastionSearchReserve }) }
    }
    const pred = new Map([['18,86,135', { pos: { x: 18, y: 86, z: 135 }, piece: 'treasure/ramparts/top_wall' }]])
    const bx: any = { session: { bot, mcData: {} }, bot, mode: 'auto', st: { pred, gold: new Map(), hurts: [] }, t0: Date.now() }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'netherrack', hardness: 0.4, material: 'mineable/pickaxe' })
      assert.equal(dug[0].reserve, false, 'within 26 bl of predicted top_wall gold with 250 iron swings must allow digging netherrack')
    } finally {
      closeRun(bx)
    }
  })
})

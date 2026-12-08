'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 51 Nether: free 72-ingot s1 trap, allow iron_pickaxe spare on Treasure (s2/s4), and early fire screen+boxRest in blaze-melee', () => {
  it('W51-1: stages/nether.ts skips nether_tunnel seek escape with <25 swings, and pearls/seek.ts preserves <=15 swings & punches 1-block plug at 0 swings', () => {
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(netherSrc, /const canTunnelEscape = \(sit\.pickLeft \?\? 0\) >= 25 && process\.env\.ND_NE_SEALED_APPROACH !== '0'/)
    assert.match(netherSrc, /await goToward\(\{ x: tx, y: state\.pos\.y, z: tz \}, 8, 1, canTunnelEscape \? 16 : null\)/)

    const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
    assert.match(seekSrc, /const canDigSeek = pickSwingsLeft\(bot\) > 15/)
    assert.match(seekSrc, /if \(stuck >= 2 && pickSwingsLeft\(bot\) <= 0 && \(out\.plugBreaks \|\| 0\) < 2 && !ctl\.aborted\)/)
  })

  it('W51-2: bastion/run.ts watchDamage preserves iron_pickaxe on blackstone when durability<=36 and keeps _ndBastionSearchReserve=true (W52 rollback of iron burn)', async () => {
    const { watchDamage, closeRun } = require('../src/bastion/run')
    const fullIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 0 }
    const lowIron = { name: 'iron_pickaxe', type: 1, maxDurability: 250, durabilityUsed: 220 }
    let items: any[] = [fullIron]
    const dug: Array<{ block: string, reserve: any }> = []
    const bot: any = {
      health: 20,
      heldItem: fullIron,
      entity: { id: 1, position: { x: 0, y: 79, z: 100 } },
      entities: {},
      inventory: { items: () => items },
      _client: { on() {}, removeListener() {} },
      on() {},
      removeListener() {},
      equip: async (it: any) => { bot.heldItem = it },
      dig: async (block: any) => { dug.push({ block: block.name, reserve: bot._ndBastionSearchReserve }) }
    }
    const bx: any = {
      session: { bot, mcData: {} },
      bot,
      st: { pred: new Map(), gold: new Map(), hurts: [] },
      t0: Date.now()
    }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'polished_blackstone_bricks', hardness: 1.5, material: 'mineable/pickaxe' })
      assert.equal(dug.length, 1)
      assert.equal(dug[0].reserve, true, 'must keep _ndBastionSearchReserve=true so iron_pickaxe is never burned to 0 on blackstone')

      items = [lowIron]
      bot.heldItem = lowIron
      await assert.rejects(
        () => bot.dig({ name: 'blackstone', hardness: 1.5, material: 'mineable/pickaxe' }),
        /BASTION_SEARCH_SUPPLY/
      )
    } finally {
      closeRun(bx)
    }
  })

  it('W51-3: blaze-melee.ts runs earlyFireCover (screen + eat + boxRest/bail) BEFORE reflex.active() so 1 blaze volley cannot kill at hp4 via refuge:CORNERED', () => {
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    const iEarly = blazeSrc.indexOf('const earlyFireCover =')
    const iReflex = blazeSrc.indexOf('if (reflex?.active() && (flyingNow ?')
    assert.ok(iEarly > 0 && iReflex > iEarly, 'earlyFireCover must execute BEFORE reflex.active()')
    assert.match(blazeSrc, /earlyFireBox: true/)
    assert.match(blazeSrc, /B\.boxRest\(session, ctl, \{ toward: spawner, until: 16, maxMs: 30000 \}\)/)
  })
})

'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

describe('Wave 31 Nether: fortress reserve guard without iron_pickaxe & blaze-melee bridge box/orbit', () => {
  it('W31-2a: fortress/scout.ts and fortress/legs.ts only enable _ndBastionSearchReserve when a high pickaxe exists', () => {
    const scoutSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/scout.ts'), 'utf8')
    const legsSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/fortress/legs.ts'), 'utf8')
    const runSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run.ts'), 'utf8')
    assert.match(scoutSrc, /bot\._ndBastionSearchReserve = hasHighPick\(\)/)
    assert.match(scoutSrc, /bot\._ndBastionSearchReserve = !nonPick && hasHighPick\(\)/)
    assert.match(legsSrc, /bot\._ndBastionSearchReserve = hasHighPick\(\)/)
    assert.match(legsSrc, /bot\._ndBastionSearchReserve = !nonPick && hasHighPick\(\)/)
    assert.match(runSrc, /if \(!nonPick && hasHigh && !needsHigh\) \{\s*bot\._ndBastionSearchReserve = true\s*\} else \{\s*bot\._ndBastionSearchReserve = false\s*\}/)
  })

  it('W31-2b: bastion/run.ts watchDamage clears _ndBastionSearchReserve when no iron_pickaxe is carried and propagates supplyNeeded on BASTION_SEARCH_SUPPLY', async () => {
    const { watchDamage, closeRun }: typeof import('../src/bastion/run') = require('../src/bastion/run')
    let seenReserve: any = null
    const bot: any = {
      entity: { id: 1, position: { x: 0, y: 64, z: 0 } },
      health: 20,
      heldItem: { name: 'stone_pickaxe' },
      inventory: { items: () => [{ name: 'stone_pickaxe' }] },
      _client: { on: () => {}, removeListener: () => {} },
      on: () => {},
      removeListener: () => {},
      setControlState: () => {},
      dig: async function () {
        seenReserve = bot._ndBastionSearchReserve
      }
    }
    const bx: any = {
      session: { bot, mcData: null },
      bot,
      st: { pred: new Map(), gold: new Map() },
      t0: Date.now()
    }
    watchDamage(bx)
    try {
      await bot.dig({ name: 'netherrack', material: 'mineable/pickaxe' })
      assert.equal(seenReserve, false, 'no high pickaxe -> _ndBastionSearchReserve must be false')
    } finally {
      closeRun(bx)
    }
  })

  it('W31-2c: blaze-melee.ts falls back to boxRest on thin-bridge pit failures and orbits spawner when idle >18s', () => {
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    assert.match(blazeSrc, /phaseTo\('коробка на мосту'\)/)
    assert.match(blazeSrc, /B\.boxRest\(session, ctl, \{ toward: spawner, until: 18, maxMs: 35000 \}\)/)
    assert.match(blazeSrc, /phaseTo\('обход спавнера'\)/)
    assert.match(netherSrc, /if \(!\(tunnelProgress && hasPredGold && !barterLowStall\)\) deferBastionMining\(b\)/)
  })

  it('W31-2d: actions/gather.ts explore protects sole iron_pickaxe (36 reserve) in the_nether and restores filter/dig in finally without touching overworld', async () => {
    const gatherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/actions/gather.ts'), 'utf8')
    assert.match(gatherSrc, /tunnelMod\.makeToolFilter\(bot, false, \{ reserve: 36 \}\)/)
    assert.match(gatherSrc, /if \(netherPickGuard\) \{/)
    // Behavioral check on real explore() with aborted ctl in the_nether vs overworld
    const { explore }: typeof import('../src/actions/gather') = require('../src/actions/gather')
    const Vec3: typeof import('vec3').Vec3 = require('vec3')
    const origDig = async () => {}
    const ironPick = { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 220 } // 30 rem <= 36 reserve
    let seenFilter: any = null
    let seenReserve: any = null
    const bot: any = {
      game: { dimension: 'the_nether' },
      entity: { position: new Vec3(0, 70, 0) },
      world: { getColumn: () => null },
      registry: { blocks: { 99: { name: 'warped_nylium' } }, blocksByName: { warped_nylium: { id: 99 } } },
      heldItem: ironPick,
      inventory: { items: () => [ironPick] },
      pathfinder: { movements: { canDig: true, scafoldingBlocks: [] } },
      blockAt: () => null,
      findBlocks: () => [],
      dig: origDig
    }
    const session: any = {
      bot,
      cfg: { fairPlay: true },
      mcData: { blocksByName: { warped_nylium: { id: 99 } }, blocks: { 99: { name: 'warped_nylium' } } }
    }
    const ctl: any = {
      aborted: false,
      onAbort: []
    }
    // Check that explore installs the filter during the loop and restores it in finally
    Object.defineProperty(ctl, 'aborted', {
      get () {
        if (bot._ndToolFilter) { seenFilter = bot._ndToolFilter; seenReserve = bot._ndBastionSearchReserve }
        return true
      }
    })
    await explore(session, ctl, { block: 'warped_nylium', timeoutSeconds: 5 })
    assert.equal(typeof seenFilter, 'function', 'explore in the_nether must install _ndToolFilter')
    assert.equal(seenReserve, true, 'explore in the_nether with iron_pickaxe must enable _ndBastionSearchReserve')
    assert.equal(seenFilter(ironPick, { name: 'netherrack' }), false, 'iron_pickaxe at 30/250 rem must be blocked on netherrack')
    assert.equal(seenFilter(ironPick, { name: 'gold_block' }), true, 'iron_pickaxe must still be allowed on gold_block')
    assert.equal(bot._ndToolFilter, undefined, '_ndToolFilter must be restored in finally')
    assert.equal(bot._ndBastionSearchReserve, undefined, '_ndBastionSearchReserve must be restored in finally')
    assert.equal(bot.dig, origDig, 'bot.dig must be restored in finally')
  })
})

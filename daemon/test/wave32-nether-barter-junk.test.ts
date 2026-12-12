'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

const Vec3: typeof import('vec3').Vec3 = require('vec3')

describe('Wave 32 Nether: live barter junk cleanup (36/36 full bag fix) & s1/s3 tails', () => {
  it('W129/s2: direct barter avoids discarded stacks and rechecks reserves between pickups', async t => {
    const { pickUp } = require('../src/pearls/common') as typeof import('../src/pearls/common')
    const drops = require('../src/drops')
    const bag = [{ name: 'blackstone', count: 64 }, { name: 'fire_charge', count: 1 }, { name: 'spectral_arrow', count: 32 }]
    const bot = { inventory: { items: () => bag } }
    t.mock.method(drops, 'collect', async (_bot, _ctl, opts) => {
      const wants = (name: string) => opts.match({}, { name })
      for (const name of ['quartz', 'gravel', 'nether_brick', 'basalt', 'polished_blackstone_bricks', 'netherrack', 'blackstone', 'spectral_arrow']) {
        assert.equal(wants(name), false, name)
      }
      for (const name of ['ender_pearl', 'potion', 'splash_potion', 'obsidian', 'gold_block', 'gold_ingot', 'iron_nugget']) {
        assert.equal(wants(name), true, name)
      }
      bag.length = 0
      for (const name of ['gravel', 'netherrack', 'blackstone', 'spectral_arrow']) assert.equal(wants(name), true, name)
      return 1
    })
    assert.equal(await pickUp(bot, {}, 8, 4000, 'barter'), 1)
  })

  it('W95: collects and retains enough bartered iron nuggets to replace the harvesting pick', async () => {
    const { dropBarterJunk, isBarterJunkItem }: typeof import('../src/pearls/common') = require('../src/pearls/common')
    const bag = [{ name: 'iron_ingot', count: 2 }, { name: 'iron_nugget', count: 8 }, { name: 'quartz', count: 3 }]
    const bot = {
      inventory: { items: () => [...bag], emptySlotCount: () => 3 - bag.length },
      tossStack: async item => { bag.splice(bag.indexOf(item), 1) }
    }
    assert.equal(isBarterJunkItem('iron_nugget', true, bot), false)
    await dropBarterJunk(bot, 1)
    assert.deepEqual(bag.map(item => item.name), ['iron_ingot', 'iron_nugget'])
    bag[1].count += 16
    assert.equal(isBarterJunkItem('iron_nugget', true, bot), true)
    await dropBarterJunk(bot, 2)
    assert.equal(bag[1].count, 24)
    bag[0].count = 3
    await dropBarterJunk(bot, 2)
    assert.deepEqual(bag.map(item => item.name), ['iron_ingot'])
  })

  it('W32-1a: dropBarterJunk frees >=6 slots from a 36/36 slot-4 barter bag, turns away from piglin, preserves all valuables, and lets pearls + FR potion be picked up', async () => {
    const { dropBarterJunk, barterFreeSlots }: typeof import('../src/pearls/common') = require('../src/pearls/common')
    // Exact 36-slot full inventory modeled after w31-l3-fullrun slot-4 after mining 13 gold blocks + bartering
    const bag: Array<{ name: string, count: number, type: number }> = [
      // Protected valuables (18 slots — NONE of these may ever be dropped!)
      { name: 'gold_ingot', count: 53, type: 1 },
      { name: 'gold_block', count: 4, type: 2 },
      { name: 'obsidian', count: 13, type: 3 },
      { name: 'string', count: 10, type: 4 },
      { name: 'fire_charge', count: 9, type: 5 },
      { name: 'flint_and_steel', count: 1, type: 6 },
      { name: 'iron_ingot', count: 7, type: 7 },
      { name: 'diamond', count: 1, type: 8 },
      { name: 'iron_pickaxe', count: 1, type: 9 },
      { name: 'stone_pickaxe', count: 1, type: 10 },
      { name: 'stone_sword', count: 1, type: 11 },
      { name: 'stone_axe', count: 1, type: 12 },
      { name: 'cooked_mutton', count: 8, type: 13 },
      { name: 'water_bucket', count: 1, type: 14 },
      { name: 'crafting_table', count: 1, type: 15 },
      { name: 'shield', count: 1, type: 16 },
      { name: 'golden_boots', count: 1, type: 17 },
      { name: 'spectral_arrow', count: 27, type: 18 },
      // Barter junk + excess filler stacks (18 slots -> total 36/36 slots full!)
      { name: 'gravel', count: 61, type: 19 },
      { name: 'leather', count: 22, type: 20 },
      { name: 'quartz', count: 49, type: 21 },
      { name: 'soul_sand', count: 12, type: 22 },
      { name: 'nether_brick', count: 13, type: 23 },
      { name: 'magma_cream', count: 6, type: 24 },
      { name: 'crying_obsidian', count: 18, type: 25 },
      { name: 'enchanted_book', count: 1, type: 26 },
      { name: 'iron_nugget', count: 17, type: 27 },
      { name: 'iron_boots', count: 1, type: 28 },
      { name: 'dried_ghast', count: 1, type: 29 },
      { name: 'blackstone', count: 64, type: 30 },
      { name: 'blackstone', count: 64, type: 31 },
      { name: 'blackstone', count: 17, type: 32 },
      { name: 'netherrack', count: 64, type: 33 },
      { name: 'netherrack', count: 64, type: 34 },
      { name: 'cobbled_deepslate', count: 64, type: 35 },
      { name: 'cobbled_deepslate', count: 13, type: 36 }
    ]
    assert.equal(bag.length, 36)
    let lookedAt: any = null
    const bot: any = {
      entity: { position: new Vec3(100, 41, 50), yaw: 0 },
      inventory: {
        items: () => bag.slice(),
        emptySlotCount: () => Math.max(0, 36 - bag.length)
      },
      lookAt: async (pt: any) => { lookedAt = pt },
      tossStack: async (it: any) => {
        const idx = bag.indexOf(it)
        if (idx >= 0) bag.splice(idx, 1)
      }
    }
    const piglinPos = new Vec3(104, 41, 50) // east of bot (+x)
    assert.equal(barterFreeSlots(bot), 0)
    const dropped = await dropBarterJunk(bot, 6, { awayFrom: piglinPos })
    assert.ok(dropped.length >= 6, 'must toss at least 6 junk stacks to free 6 slots')
    assert.ok(barterFreeSlots(bot) >= 6, 'must reach >= 6 free slots')
    assert.ok(lookedAt && lookedAt.x < bot.entity.position.x, 'must turn away from piglin (+x -> look -x) before tossing')
    const keptNames = new Set(bag.map(i => i.name))
    for (const mustKeep of ['gold_ingot', 'gold_block', 'obsidian', 'string', 'fire_charge', 'flint_and_steel', 'iron_ingot', 'diamond', 'iron_pickaxe', 'stone_sword', 'cooked_mutton', 'water_bucket', 'golden_boots', 'spectral_arrow']) {
      assert.ok(keptNames.has(mustKeep), `must never drop ${mustKeep}`)
    }
    // Now simulate picking up ender_pearl + Fire Resistance potion dropped by piglins
    const tryPickup = (item: { name: string, count: number, type: number }) => {
      if (barterFreeSlots(bot) <= 0) return false
      bag.push(item)
      return true
    }
    assert.equal(tryPickup({ name: 'ender_pearl', count: 4, type: 99 }), true, 'ender_pearl must fit in freed slots')
    assert.equal(tryPickup({ name: 'potion', count: 1, type: 100 }), true, 'Fire Resistance potion must fit in freed slots')
    assert.ok(bag.some(i => i.name === 'ender_pearl' && i.count === 4))
    assert.ok(bag.some(i => i.name === 'potion'))
  })

  it('W32-1b: dropBarterJunk preserves gravel when bot has no lighter (flint_and_steel/fire_charge/flint) and keeps >=64 filler blocks', async () => {
    const { dropBarterJunk, barterFreeSlots }: typeof import('../src/pearls/common') = require('../src/pearls/common')
    const bag: Array<{ name: string, count: number, type: number }> = [
      { name: 'gravel', count: 16, type: 1 },
      { name: 'netherrack', count: 64, type: 2 },
      { name: 'netherrack', count: 64, type: 3 },
      { name: 'netherrack', count: 32, type: 4 },
      { name: 'blackstone', count: 64, type: 5 },
      { name: 'spectral_arrow', count: 48, type: 6 },
      { name: 'spectral_arrow', count: 16, type: 7 }
    ]
    // Fill remaining 29 slots with protected items so 36/36 full
    for (let k = 0; k < 29; k++) bag.push({ name: 'obsidian', count: 1, type: 100 + k })
    const bot: any = {
      entity: { position: new Vec3(0, 60, 0), yaw: 0 },
      inventory: {
        items: () => bag.slice(),
        emptySlotCount: () => Math.max(0, 36 - bag.length)
      },
      look: async () => {},
      tossStack: async (it: any) => {
        const idx = bag.indexOf(it)
        if (idx >= 0) bag.splice(idx, 1)
      }
    }
    await dropBarterJunk(bot, 4)
    assert.ok(bag.some(i => i.name === 'gravel'), 'gravel must be kept when bot has no lighter')
    const fillerTotal = bag.filter(i => /^(netherrack|blackstone|cobblestone|cobbled_deepslate)$/.test(i.name)).reduce((n, i) => n + i.count, 0)
    assert.ok(fillerTotal >= 64, `must preserve >= 64 filler blocks (got ${fillerTotal})`)
    const specTotal = bag.filter(i => i.name === 'spectral_arrow').reduce((n, i) => n + i.count, 0)
    assert.ok(specTotal >= 32, `must preserve >= 32 spectral_arrow (got ${specTotal})`)
    assert.ok(barterFreeSlots(bot) >= 4)
  })

  it('W32-1c: barter.ts, lure.ts, seek.ts, bastion/run-trade.ts, and booth-trade.ts all wire dropBarterJunk, plus s1 bread/fillers and s3 blaze urgentBoxHeal', () => {
    const barterSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/barter.ts'), 'utf8')
    const lureSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/lure.ts'), 'utf8')
    const seekSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/pearls/seek.ts'), 'utf8')
    const runTradeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/run-trade.ts'), 'utf8')
    const boothSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/bastion/booth-trade.ts'), 'utf8')
    const netherSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/nether.ts'), 'utf8')
    const blazeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/blaze-melee.ts'), 'utf8')
    assert.match(barterSrc, /dropBarterJunk\(bot, 6/)
    assert.match(lureSrc, /dropBarterJunk\(bot, 6, \{ awayFrom: drop \}\)/)
    assert.match(lureSrc, /!isBarterJunkItem\(st\.name, hasLighter\(\), bot\)/)
    assert.match(seekSrc, /dropBarterJunk\(bot, 6/)
    assert.match(runTradeSrc, /PC\.dropBarterJunk\(bot, 6\)/)
    assert.match(boothSrc, /PC\.dropBarterJunk\(bot, 6\)/)
    assert.match(netherSrc, /if \(have\('wheat'\) >= 3 && have\(FOOD\) < 4/)
    assert.match(blazeSrc, /const urgentBoxHeal = !fr\(\)/)
  })
})

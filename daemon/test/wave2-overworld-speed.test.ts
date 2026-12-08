'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

import { decide, readItemEnchants, readPotionEffect } from '../src/structures/worth'
import { buildChestPreserveSet } from '../src/structures/take'
import { seenChestPartner } from '../src/chest-lid'
import { allCarriedPickaxes, pickaxeBudget, pickaxeShortfall, equipBestDigTool } from '../src/mining/dig-core'
import { lowPicks, lowUses } from '../src/tunnel'
import { findHorizontalExit, gatherSoftBlocksByHand } from '../src/survival/surface-body'
import { isSurfaceZeroProgress, resetSurfaceStallState } from '../campaign/underground'
import { scoreInlandWoodDirection, resetWoodSearchState } from '../campaign/stages/overworld'
import { getEmptySurfaceLavaSurveys, recordEmptySurfaceLavaSurvey, resetEmptySurfaceLavaSurveys } from '../campaign/scout'

function mkItem (name: string, opts: any = {}) {
  const data = mcData.itemsByName[name]
  return {
    name,
    type: opts.type ?? data?.id ?? 1,
    count: opts.count ?? 1,
    slot: opts.slot ?? 36,
    maxDurability: opts.maxDurability ?? data?.maxDurability ?? 0,
    durabilityUsed: opts.durabilityUsed ?? 0,
    enchants: opts.enchants,
    ench: opts.ench,
    components: opts.components,
    componentMap: opts.componentMap,
    potion: opts.potion
  }
}

const FULL_SHAPE = [[0, 0, 0, 1, 1, 1]]

function mkBotRef (invItems: any[] = [], worn: Record<number, any> = {}, held: any = null) {
  const slots: Record<number, any> = {}
  for (const it of invItems) slots[it.slot] = it
  for (const [k, v] of Object.entries(worn)) slots[Number(k)] = v
  const equipped: any[] = []
  const bot: any = {
    registry: mcData,
    game: { dimension: 'overworld', minY: -64, height: 384 },
    entity: { position: new Vec3(0.5, 65, 0.5), onGround: true, effects: {} },
    heldItem: held,
    currentWindow: null,
    equipped,
    inventory: {
      slots,
      items: () => invItems,
      emptySlotCount: () => Math.max(0, 36 - invItems.length)
    },
    equip: async (item: any, dest: string) => {
      equipped.push({ item, dest })
      if (dest === 'hand') bot.heldItem = item
    },
    unequip: async () => {},
    clearControlStates: () => {},
    stopDigging: () => {}
  }
  return bot
}

// ------------------------------------------------------------------ W2-1
test('W2-1: isSurfaceZeroProgress detects zero-progress surface stalls immediately', () => {
  resetSurfaceStallState()
  const from = { x: 157, y: 65, z: -39 }
  const stall = {
    detail: {
      climbed: 0,
      out: false,
      stopped: 'столб строить нечем, а лестницу не вырубить: ступеньку не на что положить, и строить нечем',
      note: 'не поднялся ни на блок; звать ещё раз с этого места бесполезно'
    }
  }
  assert.equal(isSurfaceZeroProgress(stall, from, { x: 157, y: 65, z: -39 }), true)
  assert.equal(isSurfaceZeroProgress({ detail: { climbed: 3, out: false } }, from, { x: 157, y: 68, z: -39 }), false)
  assert.equal(isSurfaceZeroProgress({ detail: { climbed: 0, out: true } }, from, { x: 157, y: 65, z: -39 }), false)
})

test('W2-1: surface-body findHorizontalExit finds open-sky lateral step from overhang', () => {
  // Bot stands at (0, 65, 0) under a stone overhang (ceiling at y=67 for x <= 1),
  // while x = 2 has open sky all the way up and solid grass floor at y = 64.
  const bot: any = {
    registry: mcData,
    entity: { position: new Vec3(0.5, 65, 0.5), height: 1.8 },
    blockAt: (p: any) => {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
      if (y <= 64) return { name: 'grass_block', boundingBox: 'block', shapes: FULL_SHAPE, position: new Vec3(x, y, z) }
      if (y === 67 && x <= 1 && Math.abs(z) <= 1) return { name: 'stone', boundingBox: 'block', shapes: FULL_SHAPE, position: new Vec3(x, y, z) }
      return { name: 'air', boundingBox: 'empty', shapes: [], position: new Vec3(x, y, z) }
    }
  }
  const step = findHorizontalExit(bot, 75, new Set())
  assert.ok(step, 'expected a horizontal exit step out from under overhang')
  assert.ok(step.x > 0 || Math.abs(step.z) > 0, `expected lateral step away from (0,65,0), got ${step.x},${step.y},${step.z}`)
})

test('W2-1: surface-body gatherSoftBlocksByHand mines up to 4 nearby dirt blocks without breaking floor under feet', async () => {
  const broken: string[] = []
  const bag: any[] = []
  const dirtCells = new Set(['1,64,0', '2,64,0', '0,64,1', '0,64,-1', '-1,64,0', '0,64,0'])
  const bot: any = {
    registry: mcData,
    entity: { position: new Vec3(0.5, 65, 0.5), height: 1.8, effects: {} },
    heldItem: null,
    inventory: {
      slots: {},
      items: () => bag
    },
    blockAt: (p: any) => {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
      const k = `${x},${y},${z}`
      if (dirtCells.has(k)) {
        return {
          name: 'dirt',
          boundingBox: 'block',
          shapes: FULL_SHAPE,
          position: new Vec3(x, y, z),
          digTime: () => 750
        }
      }
      return { name: 'air', boundingBox: 'empty', shapes: [], position: new Vec3(x, y, z) }
    },
    equip: async () => {},
    unequip: async () => {},
    dig: async (b: any) => {
      const k = `${b.position.x},${b.position.y},${b.position.z}`
      broken.push(k)
      dirtCells.delete(k)
      const existing = bag.find(i => i.name === 'dirt')
      if (existing) existing.count++
      else bag.push(mkItem('dirt', { count: 1, slot: 36 }))
    },
    stopDigging: () => {}
  }
  const res = await gatherSoftBlocksByHand(bot, mcData, { aborted: false }, Date.now() + 20000, 4)
  assert.equal(res.dug, 4)
  assert.equal(res.gotFiller, true)
  assert.ok(!broken.includes('0,64,0'), 'must never break block directly under bot feet')
})

// ------------------------------------------------------------------ W2-3b
test('W2-3b: scoreInlandWoodDirection avoids ocean/beach/low-ground and prefers inland y>=64 and trees', () => {
  resetWoodSearchState()
  const pos = { x: 30, z: 10 }
  const waterFrom = { x: 40, z: 10 } // water is to the east (+x)

  const eastWater = scoreInlandWoodDirection(
    { dir: 'east', dx: 1, dz: 0 },
    { name: 'water', pos: { y: 62 }, water: true, biome: 'ocean' },
    waterFrom, pos, 0
  )
  const northBeach = scoreInlandWoodDirection(
    { dir: 'north', dx: 0, dz: -1 },
    { name: 'sand', pos: { y: 63 }, water: false, biome: 'beach' },
    waterFrom, pos, 1
  )
  const westInland = scoreInlandWoodDirection(
    { dir: 'west', dx: -1, dz: 0 },
    { name: 'grass_block', pos: { y: 70 }, water: false, biome: 'plains' },
    waterFrom, pos, 2
  )
  const southTree = scoreInlandWoodDirection(
    { dir: 'south', dx: 0, dz: 1 },
    { name: 'oak_leaves', pos: { y: 74 }, water: false, biome: 'forest' },
    waterFrom, pos, 3
  )

  assert.ok(westInland > northBeach, 'inland plains y=70 away from water must beat coastal sand beach')
  assert.ok(northBeach > eastWater, 'beach must beat open water')
  assert.ok(southTree > westInland, 'visible tree canopy on horizon must beat generic plains')
})

// ------------------------------------------------------------------ W2-4a
test('W2-4a: pickaxeBudget sums all carried pickaxes (including offhand) and equipBestDigTool swaps worn pickaxe for fresh same-type pickaxe', async () => {
  const wornPick = mkItem('stone_pickaxe', { slot: 36, maxDurability: 131, durabilityUsed: 125 }) // 6 left
  const freshPick = mkItem('stone_pickaxe', { slot: 37, maxDurability: 131, durabilityUsed: 6 }) // 125 left
  const bot = mkBotRef([wornPick, freshPick], {}, wornPick)

  assert.equal(allCarriedPickaxes(bot).length, 2)
  assert.equal(pickaxeBudget(bot), 131)
  assert.equal(pickaxeShortfall(bot, mcData, { need: 5 }), null, 'combined 131 swings satisfies need=5 + reserve=40')

  // Offhand pickaxe also counted without double-counting
  const offPick = mkItem('stone_pickaxe', { slot: 45, maxDurability: 131, durabilityUsed: 31 }) // 100 left
  const botOff = mkBotRef([wornPick], { 45: offPick }, wornPick)
  assert.equal(pickaxeBudget(botOff), 106)
  assert.equal(pickaxeShortfall(botOff, mcData, { need: 5 }), null)
  assert.equal(lowPicks(botOff), 2)
  assert.equal(lowUses(botOff), 106)

  // Two nearly dead pickaxes (6 + 6 = 12) DO trigger shortfall
  const deadPick2 = mkItem('stone_pickaxe', { slot: 37, maxDurability: 131, durabilityUsed: 125 })
  const botLow = mkBotRef([wornPick, deadPick2], {}, wornPick)
  assert.equal(pickaxeBudget(botLow), 12)
  assert.ok(pickaxeShortfall(botLow, mcData, { need: 5 }), '12 total swings must report shortfall')

  // Auto-equip swaps worn stone_pickaxe (slot 36) to fresh stone_pickaxe (slot 37) even though item.type matches!
  const stoneBlock = { name: 'stone', boundingBox: 'block' }
  const chosen = await equipBestDigTool(bot, stoneBlock)
  assert.equal(chosen.slot, 37)
  assert.equal(bot.heldItem.slot, 37)
})

// ------------------------------------------------------------------ W2-4b
test('W2-4b: empty surface lava survey counter deduplicates nearby views and triggers deepCast threshold at 2', () => {
  resetEmptySurfaceLavaSurveys()
  assert.equal(getEmptySurfaceLavaSurveys(), 0)
  assert.equal(recordEmptySurfaceLavaSurvey({ x: 0, z: 0 }), 1)
  // Same spot (< 24 blocks) does not double-count
  assert.equal(recordEmptySurfaceLavaSurvey({ x: 10, z: 5 }), 1)
  // Distinct spot (>= 24 blocks away) increments to 2 -> triggers deepCast transition
  assert.equal(recordEmptySurfaceLavaSurvey({ x: 80, z: 0 }), 2)
  resetEmptySurfaceLavaSurveys()
  assert.equal(getEmptySurfaceLavaSurveys(), 0)
})

// ------------------------------------------------------------------ Arena P0-4
test('P0-4: structures/worth decide() takes enchanted Golden Armor (1.21.11 componentMap & components), enchanted weapons & Fire Res potions', () => {
  // Bot wears plain iron boots (eff 2.0) and plain iron helmet (eff 2.0) and carries a plain stone sword (score 8.0)
  const wornIronBoots = mkItem('iron_boots', { slot: 8 })
  const wornIronHelmet = mkItem('iron_helmet', { slot: 5 })
  const ownedGoldHelmetPlain = mkItem('golden_helmet', { slot: 38 })
  const ownedStoneSword = mkItem('stone_sword', { slot: 36 })
  const bot = mkBotRef(
    [ownedStoneSword, ownedGoldHelmetPlain],
    { 5: wornIronHelmet, 8: wornIronBoots },
    ownedStoneSword
  )

  // 1) Golden Boots with Fire Protection IV via 1.21.11 componentMap
  const fp4Boots = mkItem('golden_boots', {
    componentMap: new Map([['enchantments', { data: { enchantments: [{ id: 'minecraft:fire_protection', level: 4 }] } }]])
  })
  assert.deepEqual(readItemEnchants(bot, fp4Boots), { fire_protection: 4 })
  const dFp4 = decide(bot, fp4Boots, {})
  assert.equal(dFp4.take, true, 'Fire Prot IV golden boots (eff 2.8) must beat plain iron boots (eff 2.0)')
  assert.ok(dFp4.prio >= 8)

  // 2) Golden Helmet with Protection IV via 1.21.11 components array
  const prot4Helm = mkItem('golden_helmet', {
    components: [{ type: 'enchantments', data: [{ id: 'protection', level: 4 }] }]
  })
  const dProt4 = decide(bot, prot4Helm, {})
  assert.equal(dProt4.take, true, 'Prot IV golden helmet must beat plain iron helmet')
  assert.ok(dProt4.prio >= 8)

  // 3) Golden Boots with Feather Falling IV
  const ff4Boots = mkItem('golden_boots', { ench: { feather_falling: 4 } })
  const dFf4 = decide(bot, ff4Boots, {})
  assert.equal(dFf4.take, true, 'Feather Falling IV golden boots must beat plain iron boots')

  // 4) Plain Golden Boots when bot already wears Iron Boots and already owns a Golden Helmet -> skip
  const plainGoldBoots = mkItem('golden_boots')
  assert.equal(decide(bot, plainGoldBoots, {}).take, false)

  // 5) Enchanted Golden Sword (Sharpness IV + Fire Aspect II) beats plain Stone Sword via weaponScore
  const sharpGoldSword = mkItem('golden_sword', { ench: { sharpness: 4, fire_aspect: 2 } })
  const dSword = decide(bot, sharpGoldSword, {})
  assert.equal(dSword.take, true, 'Sharp IV Fire Aspect II golden sword must beat plain stone sword')
  assert.ok(dSword.prio >= 8)

  // 6) Fire Resistance potion is prio 9, while plain water bottle is rejected
  const frPot = mkItem('potion', {
    componentMap: new Map([['potion_contents', { data: { potion: 'minecraft:long_fire_resistance' } }]])
  })
  assert.equal(readPotionEffect(frPot), 'long_fire_resistance')
  const dFr = decide(bot, frPot, {})
  assert.equal(dFr.take, true)
  assert.equal(dFr.prio, 9)

  const waterPot = mkItem('potion', {
    componentMap: new Map([['potion_contents', { data: { potion: 'minecraft:water' } }]])
  })
  assert.equal(decide(bot, waterPot, {}).take, false)
})

test('P0-4: buildChestPreserveSet protects essential survival & speedrun items while allowing junk eviction', () => {
  const bag = [
    mkItem('water_bucket', { slot: 36 }),
    mkItem('iron_pickaxe', { slot: 37 }),
    mkItem('cooked_beef', { slot: 38, count: 6 }),
    mkItem('iron_sword', { slot: 39 }),
    mkItem('cobblestone', { slot: 40, count: 24 }),
    mkItem('ender_pearl', { slot: 41, count: 4 }),
    mkItem('blaze_rod', { slot: 42, count: 3 }),
    mkItem('flint_and_steel', { slot: 43 }),
    mkItem('rotten_flesh', { slot: 9, count: 12 }),
    mkItem('granite', { slot: 10, count: 32 }),
    mkItem('wheat_seeds', { slot: 11, count: 8 })
  ]
  const bot = mkBotRef(bag)
  const preserve = buildChestPreserveSet(bot)

  for (const keep of ['water_bucket', 'iron_pickaxe', 'cooked_beef', 'iron_sword', 'cobblestone', 'ender_pearl', 'blaze_rod', 'flint_and_steel']) {
    assert.ok(preserve.has(keep), `expected ${keep} to be preserved during full-bag chest unload`)
  }
  for (const drop of ['rotten_flesh', 'granite', 'wheat_seeds']) {
    assert.ok(!preserve.has(drop), `expected junk ${drop} to remain evictable`)
  }
})

test('P0-4: seenChestPartner detects visible partner half of double chest for lid uncovering and dual markLooted', () => {
  const leftBlock = {
    name: 'chest',
    boundingBox: 'block',
    shapes: FULL_SHAPE,
    position: new Vec3(2, 65, 0),
    getProperties: () => ({ facing: 'north', type: 'left' })
  }
  const rightBlock = {
    name: 'chest',
    boundingBox: 'block',
    shapes: FULL_SHAPE,
    position: new Vec3(3, 65, 0),
    getProperties: () => ({ facing: 'north', type: 'right' })
  }
  const bot: any = {
    registry: mcData,
    entity: { position: new Vec3(2.5, 65, 2.5), height: 1.8 },
    blockAt: (p: any) => {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
      if (x === 2 && y === 65 && z === 0) return leftBlock
      if (x === 3 && y === 65 && z === 0) return rightBlock
      return { name: 'air', boundingBox: 'empty', shapes: [], position: new Vec3(x, y, z) }
    }
  }
  const partner = seenChestPartner(bot, leftBlock)
  assert.ok(partner, 'expected double-chest partner half to be detected')
  assert.equal(partner.x, 3)
  assert.equal(partner.y, 65)
  assert.equal(partner.z, 0)
})

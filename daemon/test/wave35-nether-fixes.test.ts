'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

test('W35-1: freeBastionBag frees >=3 slots from a 36/36 mining bag while keeping >=64 fillers and all valuables', async () => {
  const { freeBastionBag } = require('../src/bastion/sealed-gold/steps') as typeof import('../src/bastion/sealed-gold/steps')
  const bag: Array<{ name: string, count: number }> = [
    { name: 'iron_pickaxe', count: 1 },
    { name: 'stone_pickaxe', count: 1 },
    { name: 'gold_ingot', count: 3 },
    { name: 'gold_block', count: 2 },
    { name: 'ender_pearl', count: 4 },
    { name: 'obsidian', count: 6 },
    { name: 'cooked_mutton', count: 8 },
    { name: 'flint_and_steel', count: 1 },
    { name: 'netherrack', count: 64 },
    { name: 'netherrack', count: 64 },
    { name: 'polished_blackstone_bricks', count: 64 },
    { name: 'cracked_polished_blackstone_bricks', count: 14 },
    { name: 'crimson_roots', count: 28 },
    { name: 'weeping_vines', count: 6 },
    { name: 'nether_wart_block', count: 20 }
  ]
  const totalSlots = bag.length // simulate 0 free slots initially
  const tossed: string[] = []
  const bot: any = {
    inventory: {
      items: () => bag.slice(),
      emptySlotCount: () => totalSlots - bag.length
    },
    tossStack: async (it: any) => {
      const idx = bag.indexOf(it)
      if (idx >= 0) {
        bag.splice(idx, 1)
        tossed.push(it.name)
      }
    }
  }
  const dropped = await freeBastionBag(bot, 3)
  assert.ok(dropped >= 3, `expected >=3 stacks dropped, got ${dropped}`)
  assert.ok(bot.inventory.emptySlotCount() >= 3, 'must leave at least 3 free slots for gold_block/chest loot')
  for (const keep of ['iron_pickaxe', 'gold_ingot', 'gold_block', 'ender_pearl', 'obsidian', 'cooked_mutton', 'flint_and_steel']) {
    assert.ok(bag.some(i => i.name === keep), `must preserve valuable ${keep}`)
  }
  const fillersLeft = bag.filter(i => /^(netherrack|cobblestone|cobbled_deepslate|blackstone)$/.test(i.name)).reduce((n, i) => n + i.count, 0)
  assert.ok(fillersLeft >= 64, `must preserve >=64 filler blocks, got ${fillersLeft}`)
})

test('W129/s2: after barter make room for a new stack of gold even when the last 61 building blocks are reserved', async () => {
  const { freeBastionBag } = require('../src/bastion/sealed-gold/steps') as typeof import('../src/bastion/sealed-gold/steps')
  const bag = Object.entries({
    iron_pickaxe: 1, coal: 17, ender_pearl: 6, potion: 5, obsidian: 11, gold_ingot: 4, splash_potion: 1,
    string: 39, raw_iron: 1, bread: 10, magma_cream: 3, stick: 1, stone_sword: 1, torch: 23, oak_fence_gate: 1,
    iron_nugget: 59, spectral_arrow: 48, water_bucket: 1, crossbow: 1, polished_blackstone_brick_stairs: 1,
    arrow: 5, fire_charge: 5, blackstone: 61, stone_pickaxe: 3, stone_brick_slab: 1, oak_planks: 20,
    diamond_pickaxe: 1, stone_axe: 1
  }).flatMap(([name, count]) => /potion|pickaxe/.test(name)
    ? Array.from({ length: count }, () => ({ name, count: 1 })) : [{ name, count }])
  const tossed: string[] = []
  const bot = {
    inventory: { items: () => bag.slice(), emptySlotCount: () => tossed.length },
    tossStack: async it => { bag.splice(bag.indexOf(it), 1); tossed.push(it.name) }
  }
  await freeBastionBag(bot, 3)
  assert.deepEqual(tossed.sort(), ['oak_fence_gate', 'polished_blackstone_brick_stairs', 'stone_brick_slab'])
})

test('W35-2: sgTake & sgChest free bag slots before mining/looting and allow sealed 1-step pickup when !tk.opens', () => {
  const goldSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'sealed-gold', 'gold.ts'), 'utf8')
  assert.match(goldSrc, /if \(typeof freeBastionBag === 'function'\) await freeBastionBag\(sg\.bot, 4\)/, 'sgChest must free >=4 slots before takeWorth')
  assert.match(goldSrc, /if \(typeof freeBastionBag === 'function'\) await freeBastionBag\(bot, 3\)/, 'sgTake must free >=3 slots before breaking gold_block')
  assert.match(goldSrc, /const canStepSealed = !tk\.opens && candidates\.length > 0 && !inFrameNow/, 'sgTake must allow stepping into own sealed tunnel for gold pickup')
  assert.match(goldSrc, /allowMovement: canStepSealed/)
})

test('W35-3: bastion run-loop populates predicted chests on chestsOnly, caps blindTower at y<72, and descends deeper from y>=70 roof', () => {
  const loopSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'run-loop.ts'), 'utf8')
  assert.match(loopSrc, /const probeDescend = bot\.entity\.position\.y > 58 \? Math\.min\(10, Math\.floor\(bot\.entity\.position\.y - 52\)\) : 0/, 'W29-1a literal preserved')
  assert.match(loopSrc, /if \(st\.chestsOnly && st\.lootChests && !\(\[\.\.\.st\.chestSeen\.keys\(\)\]\.some\(k => !st\.looted\.has\(k\)\)\) && Array\.isArray\(st\.pieces\) && st\.pieces\.length\)/, 'chestsOnly must populate predicted piece chests')
  assert.match(loopSrc, /bot\.entity\.position\.y < 72/, 'blindTower must not pillar up when already on roof y>=72')
  assert.match(loopSrc, /const roofDescend = bot\.entity\.position\.y >= 70 && centerDist <= 24 \? Math\.min\(20, Math\.floor\(bot\.entity\.position\.y - 50\)\) : effectiveDescend/)
})

test('W35-4: stages/nether.ts detours blind cave-mouth stalls, breaks 4x bastion tactical roof loop, drops sideY<=56, and guards stray blazes without food/FR', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts'), 'utf8')
  // W24 tunnel progress is exercised in intelligence-bastion-state.test.ts.
  assert.match(src, /const tacShort = \(f\.status === 'interrupted' \|\| f\.code === 'TACTICAL'\) && \(Number\(fd\.seconds\) \|\| 0\) < 25/)
  assert.match(src, /if \(!tacShort\) setBastionSearchRuns\(bastionSearchRuns \+ 1\)/)
  // W35 fixes
  assert.match(src, /distMid > 36 && \/устье в пещеру\|на открытом\/\.test\(ntWhy\)/, 'blind approach must detour on cave mouth / open stall')
  assert.match(src, /if \(bs\.tacStreak >= 4 && state\.pos && dim\(\) === 'the_nether' && !died\)/, 'bastion must break 4x tactical interruption loop')
  assert.match(src, /const sideY = Math\.min\(Math\.round\(state\.pos\.y\), Math\.max\(48, Math\.min\(56, Math\.round\(b\.y \?\? 56\)\)\)\)/, 'side switch must drop off bastion roof to y<=56')
  assert.match(src, /const strayFoodOrFr = fireResReady\(\) \|\| have\(FOOD\) >= 2/, 'stray blazes without spawner require FR or >=2 food')
})

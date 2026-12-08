'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Vec3 } from 'vec3'

const data = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const mcBlock = (require('prismarine-block') as typeof import('prismarine-block'))('1.21.11')

function makePick (name: string, left: number, slot: number) {
  const maxDurability = data.itemsByName[name].maxDurability
  return { name, type: data.itemsByName[name].id, maxDurability, durabilityUsed: maxDurability - left, slot, count: 1 }
}

test('W22-1a (slot-3/4 iron pickaxe conservation): makeToolFilter(bot, false, reserve) protects last iron_pickaxe below reserve on blackstone/netherrack while allowing gold_block', () => {
  const tools: typeof import('../src/tools') = require('../src/tools')
  const T: typeof import('../src/tunnel') = require('../src/tunnel')
  const blackstone = mcBlock.fromStateId(data.blocksByName.blackstone.defaultState, 0)
  const netherrack = mcBlock.fromStateId(data.blocksByName.netherrack.defaultState, 0)
  const gold = mcBlock.fromStateId(data.blocksByName.gold_block.defaultState, 0)

  // 1. Stone pickaxe present -> always chosen for blackstone/netherrack, iron for gold_block
  const stone = makePick('stone_pickaxe', 50, 10)
  const iron = makePick('iron_pickaxe', 200, 11)
  const bot: any = { inventory: { items: () => [stone, iron] }, entity: { onGround: true, effects: {} }, heldItem: stone }
  bot._ndToolFilter = T.makeToolFilter(bot, false, { reserve: 36 })
  assert.equal(tools.bestFor(bot, blackstone).item?.name, 'stone_pickaxe')
  assert.equal(tools.bestFor(bot, gold).item?.name, 'iron_pickaxe')

  // 2. Stone pickaxe broke, iron has 120 left (> 36 reserve) -> iron allowed for tunneling
  const ironMid = makePick('iron_pickaxe', 120, 11)
  bot.inventory.items = () => [ironMid]
  bot.heldItem = ironMid
  assert.equal(tools.bestFor(bot, blackstone).item?.name, 'iron_pickaxe')

  // 3. Iron reaches reserve (<= 36 left) -> BLOCKED on blackstone & netherrack, STILL allowed on gold_block!
  const ironLow = makePick('iron_pickaxe', 36, 11)
  bot.inventory.items = () => [ironLow]
  bot.heldItem = ironLow
  assert.equal(tools.bestFor(bot, blackstone).item, null, 'must protect last 36 iron pick swings from blackstone')
  assert.equal(tools.bestFor(bot, netherrack).item, null, 'must protect last 36 iron pick swings from netherrack')
  assert.equal(tools.bestFor(bot, gold).item?.name, 'iron_pickaxe', 'reserved iron pick must still harvest gold_block')
  assert.equal(T.highPickUses(bot), 36)

  // 4. Two iron picks -> spare one is allowed even when one is low
  const iron2 = makePick('iron_pickaxe', 250, 12)
  bot.inventory.items = () => [ironLow, iron2]
  assert.equal(tools.bestFor(bot, blackstone).item?.name, 'iron_pickaxe')
})

test('W22-1b: sealed.digCell refuses hand-punching blackstone (returns no-pick) when only iron_pickaxe is reserved by _ndToolFilter', async () => {
  const SL: typeof import('../src/sealed') = require('../src/sealed')
  const T: typeof import('../src/tunnel') = require('../src/tunnel')
  const ironLow = makePick('iron_pickaxe', 16, 11)
  const cobble = { name: 'cobblestone', type: data.itemsByName.cobblestone.id, slot: 12, count: 32 }
  const blackstone = mcBlock.fromStateId(data.blocksByName.blackstone.defaultState, 0)
  blackstone.position = new Vec3(1, 64, 0)
  let digCalls = 0
  const bot: any = {
    version: '1.21.11',
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, effects: {} },
    heldItem: ironLow,
    inventory: { items: () => [ironLow, cobble] },
    blockAt: () => blackstone,
    equip: async (it: any) => { bot.heldItem = it },
    unequip: async () => { bot.heldItem = null },
    dig: async () => { digCalls++ },
    digTime: () => 7500
  }
  bot._ndToolFilter = T.makeToolFilter(bot, false, { reserve: 16 })
  const res = await SL.digCell(bot, new Vec3(1, 64, 0))
  assert.equal(res, 'no-pick:blackstone', 'must abort with no-pick instead of punching blackstone by hand for 7.5s')
  assert.equal(digCalls, 0, 'bot.dig must NOT be called with reserved iron pick or bare hand on blackstone')
  assert.equal(bot.heldItem?.name, 'cobblestone', 'must unequip reserved iron pick before returning')
})

test('W22-1c: bastion/run.ts configures dynamic iron reserve (36 blind / 16 recognized) and run-loop.ts guards sealedSurvey probes', () => {
  const runSrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/run.ts'), 'utf8')
  assert.match(runSrc, /makeToolFilter\(bot, false, \{\s*reserve: \(\) => \(st\.pred\.size > 0 \|\| st\.gold\.size > 0\) \? 16 : 36\s*\}\)/)
  const loopSrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/run-loop.ts'), 'utf8')
  assert.match(loopSrc, /TN\.lowPicks\(bot\) === 0 && TN\.highPickUses\(bot\) <= 40/)
  assert.match(loopSrc, /TN\.restockPicks\(session, ctl, 2\)/)
})

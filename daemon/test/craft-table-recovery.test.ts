import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { craft } from '../src/actions/craft'

test('a failed 3×3 window reuses the only tunnel cell or the standing table without charging four more planks', async t => {
  const mcData = require('minecraft-data')('1.21.11')
  const id = (name: string) => mcData.itemsByName[name].id
  const { Recipe } = require('prismarine-recipe')(mcData)
  const table = { name: 'crafting_table', position: new Vec3(1, 64, 0) }
  let standing = false, opens = 0
  let stock: Record<string, number>
  t.mock.method(require('../src/invsync'), 'refresh', async () => true)
  t.mock.method(require('../src/pick'), 'blockAim', (_bot, pos) => pos.offset(0.5, 0.5, 0.5))
  t.mock.method(require('../src/actions/place'), 'place', async () => {
    assert.ok(!standing && stock.crafting_table > 0)
    stock.crafting_table--
    standing = true
    return { placed: 'crafting_table', at: table.position }
  })
  t.mock.method(require('../src/craft-confirmed'), 'craftConfirmed', async (_bot, _recipe, _times, block) => {
    assert.equal(block, table)
    if (++opens === 1) throw new Error('windowOpen: crafting table did not open')
    stock.stick -= 2
    stock.iron_ingot -= 3
    stock.iron_pickaxe = 1
  })
  for (const canDig of [true, false]) {
    opens = 0
    standing = false
    stock = { crafting_table: 1, iron_ingot: 3, stick: 2, oak_planks: 4 }
    const bot = {
      version: '1.21.11', entity: { position: new Vec3(0.5, 64, 0.5) }, entities: {}, registry: mcData,
      inventory: { slots: [], emptySlotCount: () => 10,
        items: () => Object.entries(stock).filter(([, count]) => count).map(([name, count]) => ({ name, count, type: id(name) })) },
      recipesFor: (item, _metadata, _count, bench) => bench || item === id('crafting_table') ? Recipe.find(item, null) : [],
      findBlock: () => standing ? table : null, blockAt: () => standing ? table : { name: 'air' },
      lookAt: async () => {}, canDigBlock: () => canDig,
      dig: async () => { standing = false; stock.crafting_table++ },
      craft: async () => { throw new Error('unexpected second crafting table') }
    }
    const receipt = await craft({ bot, mcData }, { aborted: false, onAbort: [] }, { item: 'iron_pickaxe', conversionStep: true })
    assert.equal(receipt.count, 1)
    assert.equal(receipt.tableBack, canDig)
    assert.equal(stock.crafting_table + Number(standing), 1)
    assert.equal(stock.oak_planks, 4)
    assert.equal(opens, 2)
  }
})

test('W122/s15: reclaiming a crafting table stays within the return budget even if the drop moves', async t => {
  const clock = require('../src/game-clock')
  const runtime = require('../src/conversions/runtime')
  const drops = require('../src/drops')
  let time = 0
  t.mock.method(clock, 'now', () => (time += 2000))
  const origin = new Vec3(-183.5, 64, -15.5)
  const table = { name: 'crafting_table', position: new Vec3(-183, 64, -16) }
  const item = { id: 1, name: 'item', position: origin.offset(3, -5, -1), getDroppedItem: () => table }
  let standing = true, received = false
  const bot = {
    version: '1.21.11', entity: { position: origin }, entities: { 1: item },
    inventory: { items: () => received ? [{ name: 'crafting_table', count: 1 }] : [] },
    blockAt: () => standing ? table : { name: 'air' }, canDigBlock: () => true,
    dig: async () => { standing = false }, pathfinder: { setGoal() {} }
  }
  const run = async () => {
    standing = true
    received = false
    const session = { bot, mcData: { itemsByName: { stone_pickaxe: { id: 1 } } },
      _ndOwnTables: new Map([['-183,64,-16', table.position]]) }
    return craft(session, { aborted: false, onAbort: [] }, { item: 'stone_pickaxe' })
  }
  t.mock.method(runtime, 'craftConverted', async session => {
    session._ndDeferredTables.push(table)
    return { crafted: 'stone_pickaxe' }
  })
  let slide = false
  let waterCost = 0
  t.mock.method(require('../src/movement/water'), 'waterApproachCost', () => waterCost)
  const actions: string[] = []
  t.mock.method(drops, 'restOf', () => item.position)
  t.mock.method(drops, 'collect', async (_b, _ctl, opts) => {
    const verdict = opts.onStack ? await opts.onStack({ e: item, rest: item.position }) : 'go'
    actions.push(verdict)
    if (verdict === 'skip') return 0
    if (slide) item.position = origin.offset(3, -5, -1)
    if (!opts.canContinue()) { actions.push('stop'); return 0 }
    received = true
    return 1
  })
  const deep = await run()
  assert.deepEqual(actions, ['skip', 'skip'])
  assert.equal(deep.tableBack, false)
  assert.doesNotMatch(deep.note, /crafting_table@/, 'kit must not turn a declined pickup into a goto')
  actions.length = 0
  slide = true
  item.position = origin.offset(2, 0, 0)
  assert.equal((await run()).tableBack, false)
  assert.deepEqual(actions, ['go', 'stop', 'skip'])
  actions.length = 0
  slide = false
  item.position = origin.offset(2, 0, 0)
  waterCost = 5
  assert.equal((await run()).tableBack, false)
  assert.deepEqual(actions, ['skip', 'skip'], 'a wet route can exceed the budget even for a nearby table')
  actions.length = 0
  waterCost = 0
  assert.equal((await run()).tableBack, true)
  assert.deepEqual(actions, ['go'])
})

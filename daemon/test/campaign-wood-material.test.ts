import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'
import { worldFromObservation } from '../src/environments/mineflayer'
import { pickCraftable } from '../src/campaign/nether-supply'
import { fixPlanks } from '../src/gamedata'

test('W124/s5: replace a lost pick at depth using the stripped spruce wood in the bag', async () => {
  const calls = []
  const c = campaignVm(`
    state = { health: 20, food: 18, dimension: 'overworld', pos: { x: 296, y: -54, z: 121 },
      inventory: { stripped_spruce_wood: 4, crafting_table: 1, cobbled_deepslate: 177,
        cobblestone: 100, diamond: 2, raw_iron: 2, coal: 2 } };
    sit = { surface: false, foes: 0, pickLeft: 0, free: 8 };
    log = () => {};
    refresh = sense = async () => {};
    act = async (method, p) => {
      calls.push({ method, ...p });
      const inv = state.inventory;
      if (method === 'craft' && p.item === 'spruce_planks') {
        inv.stripped_spruce_wood -= p.count / 4;
        inv.spruce_planks = p.count;
      } else if (method === 'craft' && p.item === 'stick' && inv.spruce_planks >= 2) {
        inv.spruce_planks -= 2;
        inv.stick = 4;
      } else if (method === 'craft' && p.item === 'stone_pickaxe' && inv.stick >= 2) {
        inv.stick -= 2; inv.cobblestone -= 3;
        inv.stone_pickaxe = 1; sit.pickLeft = 131;
      } else if (method === 'surface') {
        sit.surface = true;
        return { status: 'done', detail: { out: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface, state };
  `, { globals: { calls } })
  assert.equal(await c.module.exports.toSurface(1), true)
  assert.deepEqual(calls.filter(a => a.method === 'craft').map(a => a.item), ['spruce_planks', 'stick', 'stone_pickaxe'])
  assert.equal(c.module.exports.state.inventory.stone_pickaxe, 1)
  assert.equal(calls.find(a => a.method === 'surface').hand, false)
})

test('campaign, observation and Nether crafting agree on all four-plank wood items in 1.21.11', () => {
  const data = require('minecraft-data')('1.21.11')
  const registry = { itemsByName: data.itemsByName, recipes: {} }
  fixPlanks(registry)
  const c = campaignVm(`
    module.exports = { recipe(name) { state = { inventory: { oak_log: 0, [name]: 1 } }; return planksFor() } };
  `)
  for (const { name, id } of data.itemsArray.filter(i => /_(log|stem|wood|hyphae)$/.test(i.name))) {
    const plank = data.itemsArray.find(i => registry.recipes[i.id]?.some(r => r.ingredients[0] === id && r.result.count === 4))
    const inventory = { [name]: 1, crafting_table: 1, cobblestone: 3 }
    assert.equal(c.module.exports.recipe(name), plank?.name ?? null, name)
    assert.equal(worldFromObservation({ state: { inventory } }, 0).resources.wood, plank ? 1 : 0, name)
    assert.equal(pickCraftable({ dimension: 'the_nether', inventory, health: 20, pickSwings: 0 }), !!plank, name)
  }
})

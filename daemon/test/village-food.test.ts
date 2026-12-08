import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { extras } from '../src/structures/handlers'
import site = require('../src/structures/site')

test('a village visit gathers the rest of the visible hay pile and counts grain only after pickup', async t => {
  const feet = new Vec3(-6.5, 68, 46.5)
  const pile = [new Vec3(-7, 69, 47), new Vec3(-7, 69, 48), new Vec3(-7, 70, 47), new Vec3(-7, 70, 48)]
  let loose = 0, collected = 0
  const inventory = { bread: 2, hay_block: 0, wheat: 0 }
  const bot = { registry: { blocksByName: {} }, entity: { position: feet },
    inventory: { items: () => Object.entries(inventory).map(([name, count]) => ({ name, count })) } }
  t.mock.method(site, 'seenNear', (_bot, names, _rec, _radius, max) => names.includes('hay_block') ? pile.slice(0, Math.min(2, max)) : [])
  t.mock.method(site, 'digAt', async (_session, _ctl, pos) => {
    pile.splice(pile.indexOf(pos), 1); loose++
    return { ok: true, name: 'hay_block' }
  })
  t.mock.method(site, 'pickUp', async () => { inventory.hay_block += loose; collected += loose; loose = 0 })
  const visit = () => extras({ bot }, { aborted: false }, { kind: 'village' }, { disarmed: [] }, { golem: false, beds: 0 })
  await visit()
  assert.equal(collected, 4)
  assert.equal(inventory.bread + 3 * inventory.hay_block, 14)

  inventory.wheat = 3 // 15 portions including carried grain; the only additional bale is a long detour
  pile.push(feet.offset(48, 0, 0))
  await visit()
  assert.equal(collected, 4)

  inventory.wheat = 6
  pile.push(feet.offset(1, 0, 0))
  await visit()
  assert.equal(collected, 4, 'six wheat and four bales already cover the village food stock')
})

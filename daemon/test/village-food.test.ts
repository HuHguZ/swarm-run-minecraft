import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { extras } from '../src/structures/handlers'
import site = require('../src/structures/site')
import fauna = require('../src/fauna/basics')
import golem = require('../src/fauna/golem')
import pick = require('../src/pick')
import fit = require('../src/structure-fit')
import dig = require('../src/structures/dig')
import water = require('../src/structures/water')
import senses = require('../src/perception/senses')
import { templateFit } from '../src/structures/templates'
import { lootAll } from '../src/structures/take'

test('W124/s3: unfinished golem fight in village extras keeps the perch ahead of beds or hay', async t => {
  const feet = new Vec3(5.5, 71, 38.5)
  const mob = { id: 116, name: 'iron_golem', position: new Vec3(4.75, 68, 39.43) }
  const bot = { health: 20, registry: { blocksByName: { red_bed: {} } }, entity: { position: feet },
    entities: { 116: mob }, inventory: { items: () => [] }, blockAt: () => ({ getProperties: () => ({ part: 'head' }) }) }
  const session: any = { bot }
  const result = { killed: false, hits: 1, hpLost: 0, stopped: 'голем жив' }
  t.mock.method(fauna, 'visible', () => true)
  t.mock.method(golem, 'golemKill', async () => result)
  t.mock.method(site, 'seenNear', () => [feet.offset(8, -3, 0)])
  const dig = t.mock.method(site, 'digAt', async () => ({ ok: false }))
  const pickup = t.mock.method(site, 'pickUp', async () => {})
  const visit = async () => {
    const out: any = { lines: [], disarmed: [], fought: [], took: {} }
    await extras(session, { aborted: false }, { kind: 'village', x: 41, z: 16 }, out, { beds: 1 })
    return out
  }
  const out = await visit()
  assert.equal(dig.mock.callCount(), 0)
  assert.equal(pickup.mock.callCount(), 0)
  assert.equal(out.abort, true)
  assert.equal(out.golemEncounter.hits, 1)
  result.hits = 0
  session._golemAngry = new WeakSet([mob])
  assert.equal((await visit()).abort, true, 'prior hit still matters on a retry')
  assert.equal(dig.mock.callCount(), 0)
  session._golemAngry.delete(mob)
  assert.equal((await visit()).golemEncounter, undefined)
  assert.ok(dig.mock.callCount() > 0, 'neutral golem does not prevent looting')
})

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

test('W121/s19: village hay beats a blind chest circuit and each template cell needs sight', async t => {
  const feet = new Vec3(0, 64, 0)
  const hayAt = [1, 2, 3, 4, 5, 6].map(x => feet.offset(x, 0, 0))
  const rec = { ...feet, kind: 'village', tf: { chests: [], extra: { houses: 8, hay: 6, hayAt } } }
  let hay = 0, walks = 0
  const bot = { registry: { blocksByName: {} }, entity: { position: feet }, entities: {},
    inventory: { items: () => [{ name: 'hay_block', count: hay }] },
    blockAt: q => { assert.ok(q.x <= 5); return { name: 'hay_block' } } }
  const session = { bot, journal: { state: {} } }
  t.mock.method(site, 'containersNear', () => [])
  t.mock.method(site, 'seenNear', () => [])
  t.mock.method(site, 'walk', async () => { walks++ })
  t.mock.method(senses, 'pie', () => ({ byType: { chest: 2 } }))
  t.mock.method(pick, 'blockSeen', (_bot, q) => q.x === hay + 1 && q.x <= 5)
  t.mock.method(site, 'digAt', async (_session, _ctl, q) => {
    assert.equal(q.x, hay + 1)
    return { ok: true, name: 'hay_block' }
  })
  t.mock.method(site, 'pickUp', async (_bot, _ctl, radius) => { if (radius === 6) hay++ })
  await lootAll(session, { aborted: false }, rec, {}, {})
  assert.equal(walks, 0)
  await extras(session, { aborted: false }, rec, { disarmed: [] }, { golem: false, beds: 0 })
  assert.equal(hay, 5)
})

test('W121/s19: a cached ship fit drops only disproven alternatives after seeing terracotta', async t => {
  const rec: any = { kind: 'shipwreck', x: -498, y: 65, z: 140 }
  const bot = { entity: { position: new Vec3(-496, 64, 121) }, entities: {}, inventory: { items: () => [] },
    blockAt: () => ({ name: 'white_terracotta' }) }
  const state: any = { structures: [rec] }
  const session = { bot, journal: { state, patch: fn => fn(state) } }
  t.mock.method(fit, 'fit', () => rec.fit ? null : { best: { name: 'shipwreck/sideways_full' } })
  t.mock.method(fit, 'chestsOf', () => [
    { x: -523, y: 67, z: 126, table: 'shipwreck_map', p: 1, hyps: [0] },
    { x: -526, y: 66, z: 131, table: 'shipwreck_treasure', p: 1, hyps: [0] },
    { x: -527, y: 66, z: 131, table: 'shipwreck_treasure', p: 0.4, hyps: [1] }
  ])
  t.mock.method(site, 'containersNear', () => [])
  t.mock.method(water, 'withAir', async (_session, ctl, fn) => fn(ctl))
  t.mock.method(water, 'headWet', () => false)
  const checked = []
  t.mock.method(dig, 'digToSee', async (_session, _ctl, q) => { checked.push(q.x); return q.x === -523 })
  templateFit(session, rec)
  const tf = templateFit(session, rec)
  assert.equal(tf.old, true)
  await lootAll(session, { aborted: false }, { ...rec, tf }, { chests: [], lines: [] }, {})
  assert.deepEqual(checked, [-523, -527])
  assert.deepEqual(tf.chests.map(c => c.x), [-527])
  assert.deepEqual(state.looted, ['miss:-523,67,126'])
})

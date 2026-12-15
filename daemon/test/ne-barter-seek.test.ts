import test from 'node:test'
import assert from 'node:assert/strict'
import { pickTrader, visibleTraderDistance } from '../src/pearls/seek'
import { Vec3 } from 'vec3'

// ND_BARTER_SEEK: торговец — ближайший видимый взрослый не злой пиглин, у которого нет брута/хоглина в 20 бл.
test('seek: nearest calm adult piglin away from brutes', () => {
  const p = (id, x, extra = {}) => ({ id, name: 'piglin', pos: { x, y: 64, z: 0 }, dist: Math.abs(x), ...extra })
  const brute = { id: 9, name: 'piglin_brute', pos: { x: 6, y: 64, z: 0 }, dist: 6 }
  const seen = [p(1, 4), p(2, 30), p(3, 2, { baby: true }), p(4, 3, { angry: true })]
  assert.equal(pickTrader(seen, [])?.id, 1)
  assert.equal(pickTrader(seen, [brute])?.id, 2, 'piglin 1 stands 2 blocks from a brute')
  assert.equal(pickTrader(seen, [brute], new Set([2])), null)
})

test('the price of an immediate trade follows the same live sight and safety checks as seek', () => {
  const registry = require('minecraft-data')('1.21.11')
  const piglin = { id: 1, name: 'piglin', position: new Vec3(3.5, 64, 0.5), metadata: [], height: 1.95 }
  let wall = false
  const bot: any = {
    game: { dimension: 'the_nether', minY: 0, height: 256 }, registry,
    entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 }, entities: { 1: piglin },
    inventory: { slots: { 8: { name: 'golden_boots' } } },
    world: { getColumn: () => ({ getBlockStateId: q => wall && q.x === 2 ? registry.blocksByName.netherrack.defaultState : 0 }) }
  }
  assert.ok(Number.isFinite(visibleTraderDistance(bot)))
  wall = true
  assert.equal(visibleTraderDistance(bot), null, 'a previous sighting behind a wall is not a trader in sight')
  wall = false
  bot.entities[2] = { ...piglin, id: 2, name: 'piglin_brute', position: new Vec3(4.5, 64, 0.5) }
  assert.equal(visibleTraderDistance(bot), null)
})

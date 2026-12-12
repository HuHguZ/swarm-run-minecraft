import test = require('node:test')
import assert = require('node:assert/strict')
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { situation } from '../src/director'

test('W127/s27: physical water contact survives a false isInWater tick', () => {
  const bot = { entity: { position: new Vec3(166.5, 55, 104.5), isInWater: false }, health: 20, food: 20,
    game: { dimension: 'overworld' }, time: { timeOfDay: 21000 }, inventory: { items: () => [], emptySlotCount: () => 30 },
    entities: {}, blockAt: (p: any) => ({ position: p, name: Math.floor(p.y) === 55 ? 'water' : 'air', boundingBox: 'empty' }) }
  assert.equal(situation({ session: { bot } }).inWater, true)
  bot.entity.position.y = 57
  assert.equal(situation({ session: { bot } }).inWater, false)
})

test('F3 skylight distinguishes a tall cave from the surface when the ceiling is beyond 24 blocks', () => {
  const bot: any = { entity: { position: new Vec3(530, 1, 468), metadata: {} }, health: 20, food: 20,
    game: { dimension: 'overworld' }, time: { timeOfDay: 1000 }, inventory: { items: () => [], emptySlotCount: () => 30 },
    entities: {}, blockAt: p => ({ position: p, skyLight: 0, name: 'air', boundingBox: 'empty' }) }
  assert.equal(situation({ session: { bot } }).surface, false)
  bot.blockAt = p => ({ position: p, skyLight: 15, name: 'air', boundingBox: 'empty' })
  assert.equal(situation({ session: { bot } }).surface, true)
  bot.game.dimension = 'the_nether'
  bot.blockAt = p => ({ position: p, skyLight: 0, name: 'air', boundingBox: 'empty' })
  assert.equal(situation({ session: { bot } }).surface, true, 'Nether uses its existing local roof observation')
})

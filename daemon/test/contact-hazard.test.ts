import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as clock from '../src/game-clock'
import { escapeFire } from '../src/director'

async function contact(name: string, sealed = false) {
  const timer = clock.activate(new clock.GameClock({ manual: true, epoch: 0 }))
  const bot: any = new EventEmitter()
  bot.entity = { id: 1, position: new Vec3(.5, 64, .5), yaw: 0, pitch: 0, onGround: true }
  bot.game = { dimension: 'overworld' }
  bot.inventory = { items: () => [] }
  bot.blockAt = (p: any) => {
    const q = p.floored(), own = q.x === 0 && q.z === 0
    const hazard = own && q.y === (name === 'magma_block' ? 63 : 64)
    const solid = q.y < 64 || sealed && !own && q.y < 66
    return { name: hazard ? name : solid ? 'stone' : 'air', boundingBox: solid ? 'block' : 'empty', position: q }
  }
  bot.lookAt = async (p: any) => { bot.entity.yaw = Math.atan2(-(p.x - bot.entity.position.x), -(p.z - bot.entity.position.z)) }
  let moved = false
  bot.setControlState = (key: string, on: boolean) => {
    if (key === 'forward' && on) { moved = true; bot.entity.position = bot.entity.position.offset(-Math.sin(bot.entity.yaw), 0, -Math.cos(bot.entity.yaw)) }
  }
  bot.clearControlStates = () => {}
  const done = escapeFire({ bot }, { aborted: false, onAbort: [] })
  try {
    for (let n = 0; n < 50; n++) { timer.advanceTicks(1); await new Promise(resolve => setImmediate(resolve)) }
    return { result: await done, moved }
  } finally { timer.dispose(); clock.activate(null) }
}

for (const name of ['sweet_berry_bush', 'cactus', 'wither_rose', 'magma_block']) test(`contact rescue actually leaves ${name}`, async () => {
  const { result, moved } = await contact(name)
  assert.equal(moved, true)
  assert.equal(result.status, 'done')
  assert.equal(result.detail.escaped, true)
})

test('a sealed berry cell is a failed rescue, not a successful zero-distance escape', async () => {
  const { result, moved } = await contact('sweet_berry_bush', true)
  assert.equal(moved, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.detail.escaped, false)
})

test('pathfinding prices berry contact at feet and head without forbidding the route', () => {
  const { tuneMovements }: typeof import('../src/worlds') = require('../src/worlds')
  let hazardY = 64, hazardX = 0
  const bot: any = { entity: { position: new Vec3(.5, 64, .5) }, game: { dimension: 'overworld' },
    registry: { blocksByName: { magma_block: { id: 1 } }, itemsByName: {} },
    blockAt: (p: any) => ({ name: p.x === hazardX && p.z === 0 && p.y === hazardY ? 'sweet_berry_bush' : p.y < 64 ? 'stone' : 'air' }) }
  const movements: any = { exclusionAreasStep: [], exclusionAreasPlace: [], blocksToAvoid: new Set() }
  tuneMovements(bot, movements)
  const cost = () => movements.exclusionAreasStep.reduce((n: number, f: any) => n + f({ position: new Vec3(0, 64, 0) }), 0)
  for (hazardY of [64, 65]) { assert.ok(cost() > 0); assert.ok(Number.isFinite(cost())) }
  hazardY = 64; hazardX = 1
  assert.ok(cost() > 0, 'native diagonal steering can clip an adjacent bush with the body edge')
  hazardY = 100
  assert.equal(cost(), 0)
})

// W127/24: огня нет где ступить безопасным шагом (клетка под ногами горит, безопасной клетки в ±3 нет) —
// отход туда, где огня меньше, а не тупик «failed некуда» без плана.
test('fire all around without a safe cell retreats instead of a planless "некуда"', async () => {
  const timer = clock.activate(new clock.GameClock({ manual: true, epoch: 0 }))
  const bot: any = new EventEmitter()
  bot.entity = { id: 1, position: new Vec3(.5, 64, .5), yaw: 0, pitch: 0, onGround: true }
  bot.game = { dimension: 'the_nether' }
  bot.inventory = { items: () => [] }
  // Своя клетка — огонь; corridor по +x (клетки 1..4 воздух, пол на 3 ниже); всё остальное в радиусе — огонь.
  bot.blockAt = (p: any) => {
    const q = p.floored()
    if (q.x >= 1 && q.x <= 4 && q.z === 0 && q.y >= 61 && q.y <= 66) {
      if (q.y === 61) return { name: 'stone', boundingBox: 'block', position: q }
      return { name: 'air', boundingBox: 'empty', position: q }
    }
    return { name: 'fire', boundingBox: 'empty', position: q }
  }
  bot.lookAt = async (p: any) => { bot.entity.yaw = Math.atan2(-(p.x - bot.entity.position.x), -(p.z - bot.entity.position.z)) }
  let moved = false
  bot.setControlState = (key: string, on: boolean) => {
    if (key === 'forward' && on) { moved = true; bot.entity.position = bot.entity.position.offset(-Math.sin(bot.entity.yaw), 0, -Math.cos(bot.entity.yaw)) }
  }
  bot.clearControlStates = () => {}
  const done = escapeFire({ bot }, { aborted: false, onAbort: [] })
  try {
    for (let n = 0; n < 60; n++) { timer.advanceTicks(1); await new Promise(resolve => setImmediate(resolve)) }
    const result = await done
    assert.equal(moved, true, 'the retreat must actually walk out of the fire')
    assert.equal(result.status, 'done')
    assert.equal(result.detail.escaped, true)
    assert.equal(result.detail.how, 'вышел из огня')
    assert.equal(result.detail.plan, 'retreat', 'the fallback must name its plan instead of a planless dead end')
    assert.equal(result.detail.nether, true)
  } finally { timer.dispose(); clock.activate(null) }
})

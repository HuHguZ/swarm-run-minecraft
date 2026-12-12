import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { rewind, sample, stepAway } from '../src/lava-nav'
import * as clockMod from '../src/game-clock'

// Лавопад с севера (z−1), пол сплошной: шаг прочь — на юг, не под лаву и не к ней.
test('lava-nav: no trail — step to the dry side away from visible lava', () => {
  const lava = new Set(['0,64,-1', '0,65,-1', '0,66,-1', '0,67,-1', '1,67,0'])
  const blockAt = (p: Vec3) => {
    const k = `${p.x},${p.y},${p.z}`
    if (lava.has(k)) return { name: 'lava', boundingBox: 'empty', shapes: [], position: p }
    if (p.y <= 63) return { name: 'netherrack', boundingBox: 'block', position: p }
    return { name: 'air', boundingBox: 'empty', shapes: [], position: p }
  }
  const bot: any = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt }
  const route = stepAway(bot)
  assert.ok(route.length >= 1)
  const end = route[route.length - 1]
  assert.ok(end.z > 1, `ушёл на юг: ${JSON.stringify(route)}`)
  assert.ok(!route.some(p => Math.floor(p.x) === 1 && Math.floor(p.z) === 0), 'не под лаву сверху')
})

async function portalRetreat(flow: boolean) {
  const registry = require('prismarine-registry')('1.21.11')
  const Block = require('prismarine-block')(registry)
  const native = require('../src/tick-plugins').getPhysics()
  const clock = clockMod.activate(new clockMod.GameClock({ manual: true, epoch: 0 }))
  const old = process.env.ND_LAVA_NAV_GUARD
  process.env.ND_LAVA_NAV_GUARD = '1'
  try {
    // Recorded retreat from (-3,35,-30) towards the portal. The breach appears after the inbound walk.
    let tick = -1
    const world: any = { getBlock(p: Vec3) {
      const q = p.floored()
      let name = q.y < 35 ? 'netherrack' : 'air'
      if (q.z === -28 && q.y >= 34 && q.y <= 38 && q.x >= -4 && q.x <= -1)
        name = q.y === 34 || q.y === 38 || q.x === -4 || q.x === -1 ? 'obsidian' : 'nether_portal'
      if (q.z === -30 && (q.x === -4 || q.x === -2) && [35, 36].includes(q.y)) name = 'tuff'
      if (flow && q.y === 35 && tick >= 0 && (q.x === -4 && q.z === -29 || tick >= 16 && q.x === -3 && q.z === -29)) name = 'lava'
      const block = Block.fromStateId(registry.blocksByName[name].defaultState)
      block.position = q
      return block
    } }
    world.getColumn = (x, z) => ({ getBlockStateId: p => world.getBlock(new Vec3(x * 16 + p.x, p.y, z * 16 + p.z)).stateId })
    const idle = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }
    let controls = { ...idle }
    const bot: any = Object.assign(new EventEmitter(), {
      version: '1.21.11', registry, game: { dimension: 'the_nether', minY: 0, height: 256 }, world,
      blockAt: world.getBlock, physics: native.Physics(registry, world), health: 12, food: 12, entities: {},
      inventory: { slots: Array(46).fill(null), items: () => [] },
      entity: { position: new Vec3(-2.54, 35, -27.38), velocity: new Vec3(0, 0, 0), onGround: true,
        yaw: 0, pitch: 0, effects: {}, attributes: {}, width: .6, height: 1.8 },
      look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch },
      setControlState(k, v) { controls[k] = v }, clearControlStates() { controls = { ...idle } }
    })
    const session: any = { bot }
    for (let i = 0; i <= 10; i++) { bot.entity.position.z = -27.38 - i * .2; sample(session) }
    tick = 0
    assert.ok(rewind(session))
    for (; tick <= 16; tick++) {
      await new Promise<void>(resolve => setImmediate(resolve))
      const state = new native.PlayerState(bot, controls)
      bot.physics.simulatePlayer(state, world); state.apply(bot)
      clock.advanceTicks(1)
    }
    assert.equal(bot.entity.onGround, true)
    return bot.entity.position.z
  } finally {
    if (old === undefined) delete process.env.ND_LAVA_NAV_GUARD
    else process.env.ND_LAVA_NAV_GUARD = old
    clock.dispose()
  }
}

test('W137/s15: leave the first dry tile before the lateral lava flow reaches it', async () => {
  const z = await portalRetreat(true)
  assert.ok(z - .3 >= -28, `whole body must clear the flooded tile, got z=${z}`)
  assert.ok(await portalRetreat(false) < -28, 'no exposed flow: keep the original short retreat')
})

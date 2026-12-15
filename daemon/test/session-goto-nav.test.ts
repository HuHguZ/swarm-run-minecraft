import test = require('node:test')
import assert = require('node:assert/strict')
import { Vec3 } from 'vec3'
import { goto } from '../src/session/goto'
import { runIntent } from '../src/session/intent-runner'
import { EventBus } from '../src/events'
import * as locks from '../src/reflex-lock'
import { block, data, testBot } from './tick-plugins-fixture'

// Реальные goto, runIntent, A* и формы 1.21.11. Двойник передвигает тело
// по команде forward или по цели старого pathfinder, считая их раздельно.
async function corridor (wall: boolean, params = {}, dimension = 'the_nether', takeover = false) {
  const bot = testBot()
  const pos = bot.entity.position = new Vec3(.5, 64, .5)
  let aim = pos, forward = 0, legacy = 0, edits = 0
  bot.game.dimension = dimension
  bot.health = bot.food = 20
  bot.heldItem = null
  bot.inventory.slots[36] = { name: 'cobblestone', type: data.itemsByName.cobblestone.id, count: 16 }
  bot.blockAt = (p: Vec3) => {
    const { x, y, z } = p.floored()
    const solid = y < 64 || y >= 66 || Math.abs(z) >= 2 || x < -1 || x >= (wall ? 1 : 7)
    return block(solid ? 'netherrack' : 'air', p)
  }
  bot.lookAt = async (target: Vec3) => {
    aim = target
    if (takeover) {
      takeover = false
      // Защита успела сместить тело и вернуть его до окончания поворота.
      await locks.start(session, async () => { pos.set(2.5, 64, .5) })
    }
  }
  bot.setControlState = (key: string, down: boolean) => {
    if (down && key === 'forward') { forward++; pos.update(aim) }
  }
  bot.clearControlStates = () => {}
  bot.dig = bot.placeBlock = bot._placeBlockWithOptions = async () => { edits++ }
  const follow = goal => {
    if (!goal) return
    legacy++
    pos.set(5.5, 64, .5)
    bot.emit('goal_reached', goal)
  }
  bot.pathfinder = { movements: { emptyBlocks: new Set([0]) }, setGoal: follow, goto: async goal => follow(goal) }
  const session: any = {
    bot, mcData: data, runIntent, require: () => bot, cancel () {}, updateMovements () {}, underSky: () => false,
    bus: new EventBus(), state: () => ({})
  }
  const result = await goto.call(session, { x: 5.9, z: .5, range: 0, descent: false, maxFallHp: 0, ...params })
  return { result, forward, legacy, edits }
}

test('Session.goto — Nav ведёт XZ в Аду до минимального радиуса и различает виды отказа', async t => {
  const prev = process.env.ND_USE_NAV
  t.after(() => { if (prev === undefined) delete process.env.ND_USE_NAV; else process.env.ND_USE_NAV = prev })
  process.env.ND_USE_NAV = '1'
  const route = await corridor(false)
  assert.equal(route.result.status, 'done', route.result.error)
  assert.deepEqual(route.result.detail.arrived, { x: 4, y: 64, z: 0 })
  assert.deepEqual(route.result.detail.target, { x: 5, y: null, z: 0, mode: 'xz' })
  assert.equal(route.forward, 4)
  assert.equal(route.legacy, 0)
  const defaults = await corridor(false, { descent: undefined, maxFallHp: undefined }, 'minecraft:the_nether')
  assert.equal(defaults.forward, 4)
  assert.equal(defaults.legacy, 0)
  const resumed = await corridor(false, {}, 'the_nether', true)
  assert.equal(resumed.result.status, 'done', resumed.result.error)
  assert.equal(resumed.forward, 2, 'устаревший шаг от x=0 после перехвата недействителен')
  assert.equal(resumed.result.detail.arrived.x, 4)

  for (const walkOnly of [true, false]) {
    const blocked = await corridor(true, { walkOnly, sprint: false, sprintJump: false })
    assert.equal(blocked.result.status, walkOnly ? 'done' : 'failed')
    assert.equal(blocked.result.code, walkOnly ? 'ROUTE_BLOCKED' : 'NO_PATH', blocked.result.error)
    assert.equal(blocked.edits, 0)
    assert.equal(blocked.legacy, 0)
  }

  const home = await corridor(false, { viaTrail: true, y: 64 })
  assert.equal(home.legacy, 0)
  assert.deepEqual(home.result.detail.target, { x: 5, y: 64, z: 0, mode: 'trail' })
  const otherFloor = await corridor(false, { viaTrail: true, y: 70, walkOnly: true })
  assert.equal(otherFloor.result.code, 'ROUTE_BLOCKED')
  assert.equal(otherFloor.result.detail.arrived, undefined)
  const precise = await corridor(false, { y: 64 })
  assert.equal(precise.legacy, 0)
  assert.deepEqual(precise.result.detail.arrived, { x: 5, y: 64, z: 0 })
  // При перепаде в один блок радиус 1 достигается только строго под целью.
  const below = await corridor(false, { y: 65, range: 1, walkOnly: true })
  assert.equal(below.result.detail.arrived.x, 5)
  assert.equal(below.result.detail.target.mode, 'near')
  const missed = await corridor(false, { y: 66, range: 1, walkOnly: true })
  assert.equal(missed.result.code, 'ROUTE_BLOCKED')
  assert.equal(missed.legacy, 0)
  assert.equal((await corridor(false, {}, 'the_end')).legacy, 1)
  process.env.ND_USE_NAV = '0'
  assert.equal((await corridor(false)).legacy, 1)
  assert.equal((await corridor(false, { y: 64 })).legacy, 1)
})

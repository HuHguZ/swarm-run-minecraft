import test = require('node:test')
import { navigationMode } from './fixtures/navigation'
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { walkToward } from '../src/nether/walk'
import { entities } from '../src/perception/eyes'
import * as clock from '../src/game-clock'
import type { NavProfile } from '../src/nav'

// Оба маршрута получают одну карту и одинаковые изменения во время ходьбы.
// У legacy заменён ввод pathfinder. У Nav идут настоящие планирование,
// проверка шага и исполнитель, виртуальными остаются только тики и тело.
const situations = [
  { name: 'W182-1 обычный переход с киркой', y: 70, hp: 20, pick: true, drop: 2 },
  { name: 'W192-3 без кирки на высоте', y: 79, hp: 20, pick: false },
  { name: 'W195-4 с киркой при 4 HP', y: 55, hp: 4, pick: true },
  { name: 'W202-2 ограничение спуска при 11 HP', y: 67, hp: 11, pick: true },
  { name: 'W206-2 maxFallHp=0 после сброса настроек', y: 57, hp: 20, pick: true, maxFallHp: 0 },
  { name: 'запрет копки при наличии кирки', y: 57, hp: 20, pick: true, maxFallHp: 0, forbidden: true },
  ...(['fall', 'injury', 'visible'] as const).map(hazard =>
    ({ name: 'остановка ' + hazard, y: 57, hp: 20, pick: true, maxFallHp: 0, hazard }))
]

for (const mode of ['0', '1']) for (const scene of situations) {
  test('walkToward ND_USE_NAV=' + mode + ' ' + scene.name, async t => {
    navigationMode(t, mode === '1', 'rsg')
    const { y, hp, pick } = scene
    const drop = 'drop' in scene ? scene.drop ?? 1 : 1
    const hazard = 'hazard' in scene && scene.hazard
    const canDig = !('forbidden' in scene && scene.forbidden)
    const original = { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true, canDig }
    const movements = { ...original }
    const pos = new Vec3(0.5, y, 0.5)
    const goal = new Vec3(53, y, 0)
    const checked: { drop: number, dig: boolean }[] = []
    let active = false, moves = 0, spent = 0, cleared = 0, ticks = 0
    let look: Vec3
    const solid = (p: Vec3) => p.y < y || (p.z !== 0 && !active)
    const bot = Object.assign(new EventEmitter(), {
      game: { dimension: 'the_nether', minY: 0, height: 256 }, health: hp,
      entity: { position: pos, onGround: true, pitch: 0 },
      entities: hazard === 'visible' ? { 2: { id: 2, name: 'piglin_brute', position: new Vec3(5, y, 3), height: 1.95 } } : {},
      registry: { blocksByStateId: [{ name: 'air', boundingBox: 'empty' }, { name: 'bedrock', boundingBox: 'block' }] },
      world: { getColumn: () => ({ getBlockStateId: (q: Vec3) => Number(solid(q)) }) },
      inventory: { items: () => [{ name: 'netherrack', count: 12 }, ...(pick ? [{ name: 'stone_pickaxe', count: 1 }] : [])] },
      pathfinder: { movements, setGoal(g: unknown) { if (g === null) cleared++ } },
      blockAt(p: Vec3) { return this.registry.blocksByStateId[Number(solid(p.floored()))] },
      async lookAt(p: Vec3) { look = p },
      setControlState(key: string, value: boolean) { if (key === 'forward' && value) move(look.x, look.z) },
      clearControlStates() {},
      async dig() { spent++ }, async placeBlock() { spent++ }, async equip() { spent++ }
    })
    function move (x: number, z: number) {
      moves++
      pos.set(x, y, z)
      active = hazard === 'visible'
      if (hazard === 'fall') pos.y -= 4
      if (hazard === 'injury') bot.health -= 4
      bot.emit('physicsTick')
    }

    const movement = require('../src/movement')
    const leg = (x: number, z: number) => {
      checked.push({ drop: movements.maxDropDown, dig: movements.canDig })
      assert.deepEqual(movements, { maxDropDown: drop, allowParkour: false, allowSprinting: false, allow1by1towers: false,
        canDig: canDig && pick })
      move(x, z)
    }
    t.mock.getter(movement, 'stuckGuard', () => () => ({ promise: new Promise(() => {}), stop() {} }))
    t.mock.getter(movement, 'travelXZ', () => async (_b, _ctl, x: number, z: number) => {
      leg(x, z)
      Object.assign(movements, original)
      return { ok: true }
    })
    t.mock.getter(movement, 'gotoPath', () => async () => { leg(goal.x, goal.z) })
    const driver = require('../src/nav/mineflayer-driver')
    const run = driver.moveWithNav
    t.mock.method(driver, 'moveWithNav', (body, ctl, to, profile: NavProfile, opts) => {
      checked.push({ drop: profile.safety.maxDrop, dig: profile.allowDig })
      assert.ok(!profile.allowHandDig)
      return run(body, ctl, to, profile, { ...opts, now: () => ticks, sleep: async ms => { ticks += ms } })
    })

    const stopIf = hazard === 'visible' ? () => entities(bot).some(e => e.seen && e.name === 'piglin_brute') : null
    if (stopIf) assert.equal(stopIf(), false, 'стоящий за стеной брут невидим')
    const result = await walkToward({ bot }, { aborted: false, onAbort: [] }, goal, clock.now() + 20000,
      { range: 0, maxFallHp: scene.maxFallHp, stopIf })
    assert.equal(result.ok, !hazard, JSON.stringify(result))
    assert.equal(result.via === 'nav', mode === '1')
    assert.equal(checked.length, mode === '1' || hazard ? 1 : 3)
    for (const step of checked) assert.deepEqual(step, { drop, dig: canDig && pick })
    if (hazard) {
      assert.equal(result.stopped, 'stopIf')
      assert.equal(moves, 1)
      if (mode === '0') assert.ok(cleared > 0)
    }
    assert.equal(spent, 0)
    assert.deepEqual(movements, original)
    assert.deepEqual(bot.eventNames(), [])
  })
}

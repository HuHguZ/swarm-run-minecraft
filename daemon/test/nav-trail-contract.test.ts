import test = require('node:test')
import assert = require('node:assert/strict')
import { NavTrail } from '../src/nav/trail'
import { DEFAULT_PROFILES } from '../src/nav/types'
import { executeNav } from '../src/nav/executor'
import { returnCost } from '../src/nav/return-cost'
import { exitChoice } from '../src/campaign/nether-pause'
import { directorMethods } from '../src/rpc/director'
import { Vec3 } from 'vec3'
import { EventEmitter } from 'node:events'
import { campaign } from './campaign-fixture'
import { gotoNether } from '../src/nether/nav'
import * as clock from '../src/game-clock'

const at = (x: number, z = 0, y = 64) => ({ x, y, z })

function priceBot () {
  const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
  const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)
  const items: {name: string; type: number; count: number}[] = []
  const walls = new Set<number>()
  const reads: number[] = []
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(.5, 64, .5), onGround: true, equipment: [], metadata: [0], effects: {} },
    game: { dimension: 'the_nether' }, time: { timeOfDay: 0 }, registry, health: 20, food: 20, entities: {},
    inventory: { items: () => items, slots: [], emptySlotCount: () => 30 },
    blockAt(p: Vec3) {
      p = p.floored()
      reads.push(p.x)
      const name = p.y < 64 || walls.has(p.x) ? 'netherrack' : 'air'
      const block = Block.fromStateId(registry.blocksByName[name].defaultState, 0)
      block.position = p
      return block
    }
  })
  return { bot, items, walls, reads }
}

test('Цена выхода берёт тот же след, что и движение, и меняет решение после потери пути', async t => {
  const { bot } = priceBot()
  const home = at(0, 2)
  const trail = new NavTrail([
    ...Array.from({ length: 61 }, (_, x) => at(x)), at(60, 1),
    ...Array.from({ length: 61 }, (_, x) => at(60 - x, 2))
  ])
  t.mock.method(require('../src/nether-no-giveup'), 'netherPaths', () => trail)
  const session: any = { bot, require: () => bot, immediate: fn => fn() }
  const rpc = directorMethods({ session, director: { session, lastHurt: 0 } } as any)
  const input = { homeDistance: 2, obsidian: 10, lighter: true }
  assert.equal((await rpc.situation()).homeRoute, undefined)
  const observed = (await rpc.situation({ priceHome: home })).homeRoute
  if (process.env.ND_USE_NAV === '1') assert.equal(observed?.distance, 122)
  else assert.equal(observed, undefined)
  const route = returnCost(bot, home, trail)!
  assert.equal(route.viaTrail, true)
  assert.equal(route.walkUnits, 122)
  assert.equal(route.digSeconds, 0)
  assert.equal(exitChoice({ ...input, route }).build, true)
  assert.equal(exitChoice({ ...input, obsidian: 9, route }).build, false)
  trail.blocked(at(0), at(1))
  const fallback = returnCost(bot, home, trail)!
  assert.equal(fallback.viaTrail, false)
  assert.equal(fallback.distance, 2)
  assert.equal(exitChoice({ ...input, route: fallback }).build, false)
  assert.equal(exitChoice({ ...input, route: fallback }).walkSeconds, exitChoice(input).walkSeconds)

  for (const homeRoute of [route, fallback, undefined]) {
    const state = { health: 20, food: 20, dimension: 'the_nether', pos: at(0),
      inventory: { obsidian: 10, flint_and_steel: 1, ender_eye: 12 } }
    const actions: string[] = []
    const run = campaign(state, { homeRoute }, (method, params) => {
      if (method === 'portal') {
        actions.push(params.mode || 'build')
        if (params.mode === 'enter') state.dimension = 'overworld'
        else return { built: true, lit: true }
      }
      return {}
    }, { env: { ND_EYES_NEED: '12', ND_USE_NAV: '1' } })
    run.known.netherPortal = home
    await run.returnFromNether()
    assert.deepEqual(actions, homeRoute === route ? ['build', 'enter'] : ['enter'])
  }
})

test('Цена обратного пути учитывает подъём, спуск и только видимую работу без кирки', () => {
  const { bot, items, walls, reads } = priceBot()
  const route = returnCost(bot, at(3), new NavTrail([at(0), at(1, 0, 65), at(2, 0, 65), at(3)]))!
  assert.equal(route.up, 1)
  assert.equal(route.down, 1)
  assert.ok(route.walkUnits > route.distance)
  assert.equal(route.digSeconds, 0)
  const home = at(84)
  walls.add(1)
  const hand = returnCost(bot, home)!
  assert.ok(hand.byHand)
  assert.equal(hand.digSeconds, 4)
  assert.equal(reads.some(x => x > 1), false)
  items.push({ name: 'stone_pickaxe', type: bot.registry.itemsByName.stone_pickaxe.id, count: 1 })
  const tool = returnCost(bot, home)!
  assert.equal(tool.byHand, false)
  assert.equal(tool.digSeconds, 0.3)
  const input = { homeDistance: 84, obsidian: 10, lighter: true }
  assert.equal(exitChoice({ ...input, route: hand }).build, true)
  assert.equal(exitChoice({ ...input, route: tool }).build, false)
  walls.delete(1)
  assert.equal(returnCost(bot, home)?.digSeconds, 0)
})

test('Из П-образного хода возвращаемся через поворот, хотя первый шаг удаляет от портала', () => {
  const way = [at(0), at(1), at(2), at(3), at(3, 1), at(3, 2), at(2, 2), at(1, 2), at(0, 2)]
  const trail = new NavTrail(way)
  assert.deepEqual(trail.plan(at(.5, 2.5), way[0], 0), way.slice(0, -1).reverse())
  assert.deepEqual(trail.plan(at(0, 2), way[0]), way.slice(1, -1).reverse())
})

test('Петля оставляет запасной путь. Неудачный переход снова доступен после подтверждённого прохода', () => {
  const a = at(0), b = at(1), c = at(2), d = at(1, 1)
  const trail = new NavTrail([a, b, c, d, a, b, c])
  assert.equal(trail.size, 4)
  assert.deepEqual(trail.plan(a, c, 0), [b, c])
  trail.blocked(a, b)
  assert.deepEqual(trail.plan(a, c, 0), [d, c])
  trail.blocked(a, d)
  assert.deepEqual(trail.plan(a, c, 0), [])
  assert.deepEqual(trail.plan(b, a, 0), [a])
  trail.record(b)
  trail.record(a)
  assert.deepEqual(trail.plan(a, b, 0), [])
  trail.record(b)
  assert.deepEqual(trail.plan(a, b, 0), [b])
})

test('Помним этаж и приземления, не соединяем след через телепорт или разрыв записи', () => {
  const low = at(-1), landing = at(2, 0, 65), high = at(-1, 0, 66)
  const trail = new NavTrail([low, landing, high])
  assert.deepEqual(trail.plan(at(-.1, 0, 66), low, 0), [landing, low])
  trail.disconnect()
  trail.record(at(0))
  assert.deepEqual(trail.plan(at(0), low, 0), [])
  trail.record(at(100))
  assert.deepEqual(trail.plan(at(100), at(0), 0), [])
  trail.clear()
  assert.equal(trail.size, 0)
})

test('После вытеснения старых клеток сохранены только переходы в пределах памяти', () => {
  const trail = new NavTrail(Array.from({ length: 4097 }, (_, x) => at(x)))
  assert.equal(trail.size, 4096)
  assert.deepEqual(trail.plan(at(1), at(0), 0), [])
  assert.deepEqual(trail.plan(at(4096), at(4094), 0), [at(4095), at(4094)])
})

for (const why of ['max_nodes', 'search_timeout']) {
  test('После ' + why + ' на следе оцениваем ближайший переход, сохраняем память и общую цель', async t => {
    const trail = new NavTrail([at(0), at(1), at(2), at(3)])
    const bot = { game: { dimension: 'the_nether' }, entity: { position: new Vec3(.5, 64, .5), onGround: true } }
    const calls: [number, boolean, boolean][] = []
    t.mock.method(require('../src/nether-no-giveup'), 'netherPaths', () => trail)
    t.mock.method(require('../src/nav/mineflayer-driver'), 'moveWithNav', async (_b, _ctl, goal, profile) => {
      calls.push([goal.x, profile.allowHandDig, profile.allowPlace])
      if (calls.length < 3) return { ok: false, status: 'blocked', reason: why, moved: 0, stepsCompleted: 0 }
      bot.entity.position.x = 3.5
      return { ok: true, status: 'reached', moved: 3, stepsCompleted: 3 }
    })
    const result = await gotoNether({ bot }, { aborted: false }, at(3), clock.now() + 5000,
      { viaTrail: true, range: 0, allowDig: false, allowHandDig: true, allowPlace: true })
    assert.ok(result.ok)
    assert.deepEqual(calls, [[3, false, false], [1, true, true], [3, true, true]])
    assert.deepEqual(trail.plan(at(0), at(3), 0), [at(1), at(2), at(3)])
  })
}

for (const mode of ['planning', 'detour', 'single']) {
  test('Перехват тактикой сохраняет цену сорванного перехода внутри одного goto — ' + mode, async t => {
    const { bot } = priceBot()
    const session = { bot }
    let ms = 1000, releases = 0, attempts = 0
    const ctl = {
      aborted: false, replanAfterReflex: undefined as { interrupted: boolean } | undefined,
      async waitReflex () { releases++; ms += 4000 }
    }
    t.mock.method(require('../src/game-clock'), 'now', () => ms)
    const world = { blockAt(x: number, y: number, z: number) {
      if (x < 0 || x > 2 || (z !== 0 && (mode !== 'detour' || z !== 1))) return { name: 'bedrock' }
      return { name: y < 64 ? 'netherrack' : 'air' }
    } }
    t.mock.method(require('../src/nav/mineflayer-driver'), 'moveWithNav', async (_b, control, goal, _profile, opts) => {
      if (mode === 'planning' && releases < 7) ctl.replanAfterReflex!.interrupted = true
      return executeNav(world, {
        pos: () => bot.entity.position.floored(),
        isAborted: () => control.aborted,
        now: () => ms,
        async step(step) {
          attempts++
          if (mode !== 'planning' && step.to.x === 1 && step.to.z === 0) {
            ctl.replanAfterReflex!.interrupted = true
            return { ok: false, reason: 'interrupted' }
          }
          bot.entity.position.set(step.to.x + .5, step.to.y, step.to.z + .5)
          return { ok: true }
        }
      }, goal, { ...DEFAULT_PROFILES.nether_cliff_safe, allowPlace: false }, opts)
    })
    const result = await gotoNether(session, ctl, at(2), ms + 60000, { range: 0, maxReplans: 2 })
    assert.equal(result.ok, mode !== 'single', JSON.stringify(result))
    assert.equal(releases, mode === 'planning' ? 7 : mode === 'detour' ? 1 : 3)
    if (mode === 'single') {
      assert.equal(result.reason, 'tactical_stall')
      assert.equal(result.stepsCompleted, 0)
      assert.equal(attempts, 3)
    } else assert.equal(result.moved, 2)
    assert.equal(ctl.replanAfterReflex, undefined)
  })
}

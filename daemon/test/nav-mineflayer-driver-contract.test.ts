'use strict'
// NeuroDown 2.0 Stage 1.3a — 100% behavioral contract tests for MineflayerNavDriver & moveWithNav (daemon/src/nav/mineflayer-driver.ts).
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { navigationMode } from './fixtures/navigation'
import { createMockBot, nativeBody, nativeWorld } from './fixtures/navigation-physics'
import { Vec3 } from 'vec3'
import {
  DEFAULT_PROFILES,
  createMineflayerNavDriver,
  createMineflayerWorldView,
  navFeet,
  moveWithNav,
  type MineflayerItemLike
} from '../src/nav'
import { HAND_PRIORITY, HandLock } from '../src/tactics/hand-lock'

test('DRV-1: moveWithNav executes walk, stepUp, and underwater swim cleanly and clears controls', async () => {
  // Floor at y=63 for x=0..2, stepUp ledge at y=64 for x=3..4
  const sim = createMockBot((x, y, _z) => {
    if (y === 63) return 'stone'
    if (y === 64 && x >= 3) return 'stone'
    return 'air'
  }, { x: 0, y: 64, z: 0 })

  const res = await moveWithNav(
    sim.bot,
    { aborted: false },
    { kind: 'block', x: 4, y: 65, z: 0, radius: 0 },
    DEFAULT_PROFILES.overworldSafe,
    { sleep: sim.sleep, now: sim.now }
  )
  assert.equal(res.ok, true)
  assert.equal(res.status, 'reached')
  assert.ok(sim.actions.includes('ctrl:forward'))
  assert.ok(sim.actions.includes('ctrl:jump'), 'stepUp must press jump')
  assert.equal(sim.controls.forward, false, 'controls must be cleared on completion')
  assert.ok(sim.clearedCount > 0)

  // Underwater swim surfacing from y=19 -> dry air y=22
  const waterSim = createMockBot((_x, y, _z) => (y <= 18 ? 'stone' : y <= 21 ? 'water' : 'air'), { x: 0, y: 19, z: 0 })
  const swimRes = await moveWithNav(
    waterSim.bot,
    { aborted: false },
    { kind: 'surface', y: 22, radius: 0 },
    DEFAULT_PROFILES.waterEscape,
    { sleep: waterSim.sleep, now: waterSim.now }
  )
  assert.equal(swimRes.ok, true)
  assert.equal(swimRes.status, 'reached')
  assert.ok(waterSim.actions.includes('ctrl:jump'), 'swim surfacing must press jump')
})

test('На реальной физике пол и уступ дают одно подтверждённое приземление на шаг, включая песок душ', async () => {
  for (const ground of ['netherrack', 'soul_sand']) for (const height of [0, 1, 2, 6]) {
    const stock = { name: 'netherrack', count: Math.max(0, height - 1) }
    const sim = createMockBot((x, y, z) => z || x < 0 || x > 3 ? 'bedrock' : y < 64 + (x ? height : 0) ? ground : 'air',
      { x: 0, y: ground === 'soul_sand' ? 63.875 : 64, z: 0 }, [stock])
    const { bot } = sim
    const { body, sleep, now } = nativeBody(sim)
    const place = bot.placeBlock.bind(bot)
    bot.placeBlock = async (ref, face) => {
      assert.ok(stock.count > 0)
      await place(ref, face)
      stock.count--
    }
    await sleep(100) // стабилизировать скорость по Y на опоре
    const result = await moveWithNav(bot, { aborted: false },
      { kind: 'near', x: 3, y: 64 + height, z: 0, matchY: true, radius: 0 }, DEFAULT_PROFILES.nether_cliff_safe,
      { sleep, now, maxNodes: 64, maxMs: 10000 })
    assert.ok(result.ok, JSON.stringify({ ground, height, result }))
    assert.equal(result.stepsCompleted, 3 + Math.max(0, height - 1))
    assert.equal(stock.count, 0)
    await sleep(1000)
    assert.equal(body.onGround, true)
    assert.deepEqual(navFeet({ entity: body }), { x: 3, y: 64 + height, z: 0 })
  }
})

test('На границе полного и неполного пола шаг завершается на высоте новой опоры', async () => {
  for (const [ground, top] of [['soul_sand', 0.875], ['polished_blackstone_brick_slab', 0.5]] as const) {
    for (const direction of [1, -1]) {
      const sim = createMockBot((x, y, z) => {
        if (z !== 0 || direction * x < 0 || direction * x > 3) return 'bedrock'
        return y > 63 ? 'air' : y === 63 && x % 2 !== 0 ? ground : 'netherrack'
      }, { x: 0, y: 64, z: 0 })
      const { body, sleep, now } = nativeBody(sim)
      const result = await moveWithNav(sim.bot, { aborted: false }, { kind: 'xz', x: 3 * direction, z: 0, radius: 0 },
        DEFAULT_PROFILES.nether_cliff_safe, { sleep, now, maxMs: 10000 })
      assert.equal(result.ok, true, JSON.stringify({ ground, direction, result, p: body.position }))
      assert.equal(result.stepsCompleted, 3)
      assert.equal(body.onGround, true)
      assert.equal(body.position.y, 63 + top)
      assert.equal(Math.floor(body.position.x), 3 * direction)
    }
  }
})


test('Мост с неполной опоры использует видимую грань до выхода за край или меняет высоту', async () => {
  for (const [ground, top] of [['soul_sand', 0.875], ['polished_blackstone_brick_slab', 0.5]] as const) {
    for (const gap of [1, 2]) {
      const blocks = { name: 'netherrack', count: 5 }
      const sim = createMockBot((x, y, z) => {
        if (y >= 64) return 'air'
        if (x === 0 && z === 0 && y === 63) return ground
        return x > gap && z === 0 ? 'netherrack' : 'air'
      }, { x: 0, y: 63 + top, z: 0 }, [blocks])
      const { body, sleep, now } = nativeBody(sim)
      const place = sim.bot.placeBlock.bind(sim.bot)
      sim.bot.placeBlock = async (ref, face) => {
        assert.ok(blocks.count > 0)
        await place(ref, face)
        blocks.count--
      }
      await sleep(100)
      const result = await moveWithNav(sim.bot, { aborted: false },
        { kind: 'xz', x: gap + 1, z: 0, radius: 0 }, DEFAULT_PROFILES.nether_cliff_safe, { sleep, now, maxMs: 12000 })
      await sleep(500)
      const detail = JSON.stringify({ ground, gap, result, p: body.position, placed: sim.actions.filter(v => v.startsWith('place:')) })
      if (top === 0.5 && gap === 2) {
        // Нет видимой соседней грани, а с плиты до верха столба 1.5.
        assert.equal(result.ok, false, detail)
        assert.equal(result.moved, 0)
        assert.equal(blocks.count, 5)
        assert.ok(body.onGround && body.position.y === 63.5, detail)
        assert.ok(!sim.actions.includes('ctrl:jump'))
        continue
      }
      assert.equal(result.ok, true, detail)
      assert.ok(body.onGround && body.position.y >= 64, detail)
      assert.equal(5 - blocks.count, gap === 1 ? 1 : gap + 1, detail)
    }
  }
})

test('Боковая ступень: спуск с одиночного столба, отказ без видимой грани и без разрешения на спуск', async t => {
  navigationMode(t, true, 'rsg')
  const { walkWithMiniBaritone } = require('../src/nether/nav') as typeof import('../src/nether/nav')
  for (const mode of ['near', 'sphere', 'floating', 'flat', 'no_build']) {
    const stock = { name: 'netherrack', count: 15 }
    const pick = { name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 0 }
    const sim = createMockBot((x, y, z) => y < 64 || x === 0 && z === 0 && y <= 70 && (mode !== 'floating' || y === 70)
      ? 'netherrack' : 'air', { x: 0, y: 71, z: 0 }, [stock, pick])
    const { bot } = sim
    const { body, sleep, now } = nativeBody(sim)
    Object.assign(bot, { game: { dimension: 'the_nether', minY: 0, height: 128 }, entities: {} })
    const place = bot.placeBlock.bind(bot)
    bot.placeBlock = async (ref, face) => {
      assert.equal(body.onGround, true)
      assert.equal(sim.controls.sneak, true)
      assert.ok(stock.count > 0)
      await place(ref, face)
      stock.count--
    }
    const dig = bot.dig.bind(bot)
    bot.dig = async block => {
      const feet = navFeet({ entity: body })
      assert.equal(body.onGround, true)
      assert.notDeepEqual((block as { position: Vec3 }).position, new Vec3(feet.x, feet.y - 1, feet.z))
      await dig(block)
    }
    await sleep(100)
    const to = mode === 'sphere' ? { x: -8, y: 64, z: 0 } : { x: 0, y: 64, z: 8 }
    const r = await walkWithMiniBaritone(bot, { aborted: false }, to, {
      range: 0, sphere: mode === 'sphere', allowDig: true, allowPlace: mode !== 'no_build', maxDrop: mode === 'flat' ? 0 : 1,
      maxFallHp: 0, sleep, now, maxMs: 30000, maxNodes: 100,
      afterStep(step) {
        assert.ok(step.to.y >= step.from.y - 1)
        assert.equal(body.onGround, true)
        return false
      }
    })
    await sleep(1200)
    const detail = JSON.stringify({ mode, r, at: body.position, stock, actions: sim.actions.filter(v => !v.startsWith('ctrl:')) })
    assert.equal(body.onGround, true, detail)
    if (mode === 'near' || mode === 'sphere') {
      assert.equal(r.ok, true, detail)
      assert.deepEqual(navFeet({ entity: body }), to)
      assert.ok(15 - stock.count <= 4, detail)
    } else {
      assert.equal(r.ok, false, detail)
      assert.equal(r.stepsCompleted, 0, detail)
      assert.equal(stock.count, 15, detail)
      assert.equal(sim.actions.some(v => v.startsWith('dig:')), false, detail)
      assert.deepEqual(navFeet({ entity: body }), { x: 0, y: 71, z: 0 })
      assert.ok(Math.hypot(body.position.x - 0.5, body.position.z - 0.5) <= 0.1, detail)
    }
  }
})

// Шагает настоящий исполнитель с физикой 1.21.11. Глаза и Nav
// получают один мир. Тики и заделку устья контролирует тест.
function scoutFixture (t: import('node:test').TestContext, layout: 'passage' | 'open' | 'ledge' = 'passage') {
  navigationMode(t, true, 'rsg')
  const saved = { ND_NE_COVER: process.env.ND_NE_COVER, ND_NE_KEEP_BLOCKS: process.env.ND_NE_KEEP_BLOCKS }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
  Object.assign(process.env, { ND_NE_COVER: '1', ND_NE_KEEP_BLOCKS: '0' })
  const stone = { name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 0 }
  const iron = { name: 'iron_pickaxe', count: 1, maxDurability: 250, durabilityUsed: 0 }
  const stock = { name: 'netherrack', count: 32 }
  const sim = createMockBot((x, y, z) => {
    if (z !== 0 || x < 0 || y > 67 || x > 45) return 'bedrock'
    if (layout === 'ledge' && x >= 9) return 'bedrock'
    if (y < 64) return layout === 'passage' && x === 6 ? 'air' : 'netherrack'
    if (layout === 'passage' && x <= 2 && y >= 66) return 'bedrock'
    if (layout === 'passage' && x === 2) return 'netherrack'
    return 'air'
  }, { x: 0, y: 64, z: 0 }, [iron, stone, stock])
  const { bot } = sim
  const { body, sleep, now } = nativeBody(sim)
  const events = new EventEmitter()
  const entities: Record<number, { id: number; name: string; position: Vec3; height: number }> = {}
  Object.assign(bot, {
    on: events.on.bind(events), removeListener: events.removeListener.bind(events),
    game: { dimension: 'the_nether', minY: 0, height: 128 }, entities, _ndEyes: {},
    world: { getColumn: (cx: number, cz: number) => ({
      getBlockStateId: (q: Vec3) => (bot.blockAt(new Vec3(q.x + cx * 16, q.y, q.z + cz * 16)) as any).stateId
    }) },
    pathfinder: { movements: { canDig: true, maxDropDown: 4 }, setGoal() {} }
  })
  const driver = require('../src/nav/mineflayer-driver')
  const run = driver.moveWithNav
  let searches = 0, covers = 0
  t.mock.method(driver, 'moveWithNav', (actor, ctl, goal, profile, options) => {
    searches++
    return run(actor, ctl, goal, profile, { ...options, now, sleep })
  })
  const clock = require('../src/game-clock')
  let elapsed = 0
  t.mock.method(clock, 'now', () => now() + elapsed)
  t.mock.method(require('../src/nether-cover'), 'closedBore', async () => {
    covers++
    return { ok: true, moved: 1, dug: 0 }
  })
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  const session = { bot, journal: { state: { places: {} } } }
  const { legTo } = require('../src/fortress/legs') as typeof import('../src/fortress/legs')
  return {
    session, bot, body, ctl, events, sim, entities, advance(ms: number) { elapsed += ms },
    get searches () { return searches }, get covers () { return covers },
    run: (options = {}) => legTo(session, ctl, 14, 0, 30000, options)
  }
}

test('Разведка RSG выбирает шаг, вскрытие и мост одним маршрутом и сохраняет дорогую кирку', async t => {
  const f = scoutFixture(t)
  const r = await f.run()
  assert.equal(r.ok, true, JSON.stringify({ r, at: f.body.position, ops: f.sim.actions.filter(v => !v.startsWith('ctrl')) }))
  assert.equal(f.searches, 1)
  assert.equal(f.covers, 0)
  assert.equal(f.sim.actions.filter(v => v.startsWith('dig:')).length, 2)
  assert.ok(f.sim.actions.includes('place:6,63,0'))
  assert.ok(f.sim.actions.includes('equip:stone_pickaxe'))
  assert.ok(!f.sim.actions.includes('equip:iron_pickaxe'))
  assert.equal(f.bot._ndToolFilter, undefined)
  assert.deepEqual(f.events.eventNames(), [])
  assert.deepEqual(f.ctl.onAbort, [])
  assert.ok(f.body.position.x >= 11)
})

test('При вскрытии первой видимой грани разведка останавливается на настоящей опоре по сигналу обзора', async t => {
  const f = scoutFixture(t)
  let calls = 0
  const r = await f.run({
    onOpen: async ({ at }) => {
      calls++
      assert.deepEqual(at, navFeet({ entity: f.body }))
      return { seen: 1 }
    },
    stop: v => v.seen > 0
  })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.observed, true)
  assert.equal(calls, 1)
  assert.equal(f.covers, 0)
  assert.ok(f.body.position.x < 4)
  assert.equal(f.sim.actions.some(v => v.startsWith('place:')), false)
})

test('Открытая верхняя грань показывает угрозу до следующего удара по нижнему блоку', async t => {
  const f = scoutFixture(t)
  f.entities[5] = { id: 5, name: 'hoglin', position: new Vec3(5.5, 64, 0.5), height: 1.4 }
  const r = await f.run()
  assert.equal(f.covers, 1)
  assert.equal(r.covered, true)
  assert.deepEqual(f.sim.actions.filter(v => v.startsWith('dig:')), ['dig:2,65,0'])
  assert.equal(Math.floor(f.body.position.x), 1)
})

test('За стеной разведка помнит последнее место пиглина, затем забывает его без нового контакта', async t => {
  const f = scoutFixture(t, 'open')
  const eyes = require('../src/perception/eyes') as typeof import('../src/perception/eyes')
  f.entities[4] = { id: 4, name: 'piglin', position: new Vec3(19.5, 64, 0.5), height: 1.95 }
  assert.equal(eyes.entities(f.bot)[0].seen, true)
  for (const y of [64, 65]) f.sim.setBlock(15, y, 0, 'bedrock')
  f.advance(7000)
  assert.equal((await f.run()).covered, true)
  assert.equal(f.searches, 0)
  f.advance(9000)
  assert.equal((await f.run()).ok, true)
  assert.equal(f.searches, 1)
  assert.equal(f.covers, 1)
})

test('До видимого контакта разведка идёт, после контакта передаёт управление укрытию', async t => {
  const f = scoutFixture(t, 'open')
  t.mock.method(require('../src/perception/eyes'), 'entities', () => [
    { seen: f.body.position.x > 3, name: 'hoglin', dist: 9 }
  ])
  const r = await f.run()
  assert.equal(f.searches, 1)
  assert.equal(f.covers, 1)
  assert.equal(r.covered, true)
  assert.ok(f.body.position.x > 3 && f.body.position.x < 6, JSON.stringify(f.body.position))
  assert.equal(f.bot._ndToolFilter, undefined)
  assert.deepEqual(f.events.eventNames(), [])
})

test('Разведка RSG не теряет достигнутую часть прямой и не засчитывает тупик как полный отрезок', async t => {
  const f = scoutFixture(t, 'ledge')
  const { walkLine } = require('../src/fortress/sweep') as typeof import('../src/fortress/sweep')
  const legs = []
  const result = await walkLine(f.session, f.ctl, { start: { x: 0, z: 0 }, dirName: 'east', maxWalk: 16,
    deadline: 30000, legs, glance: async () => ({ seen: 1 }) })
  assert.equal(f.searches, 1)
  assert.equal(result.along, 8)
  assert.equal(result.v.seen, 1)
  assert.equal(legs[0].ok, false)
  assert.equal(legs[0].from.x, 0)
  assert.equal(f.covers, 0)
})

test('Две полосы из одного тупика не повторяют пустой поиск и не помечают регион пройденным', async t => {
  const f = scoutFixture(t, 'open')
  const { sweep } = require('../src/fortress/sweep') as typeof import('../src/fortress/sweep')
  const state = f.session.journal.state
  Object.assign(state, { fortressSearch: { world: 'the_nether', origin: { x: 0, z: 0 }, region: [0, 0],
    wps: [{ x: 64, z: 0 }, { x: 96, z: 0 }], i: 0, done: [] } })
  Object.assign(f.session.journal, { patch: fn => fn(state) })
  const legs = []
  const seen = new Set<string>()
  t.mock.method(require('../src/perception/senses'), 'pie', () => ({}))
  t.mock.method(require('../src/fortress/legs'), 'legTo', async (_session, _ctl, x, z) => {
    const key = [x, z].join(',')
    assert.ok(!seen.has(key), key)
    seen.add(key)
    return { via: 'nav', ok: false, error: 'search_timeout', moved: 0, stepsCompleted: 0 }
  })
  const result = await sweep(f.session, f.ctl, { deadline: 30000, legs, glance: async () => ({ seen: 0 }), v: { seen: 0 } })
  assert.ok(seen.size > 1)
  assert.equal(legs.length, seen.size)
  assert.equal(result.plan.regionsDone, 0)
  assert.equal(result.plan.point, 1)
  assert.ok('next' in result.plan)
  assert.deepEqual(result.plan.next, { x: 96, z: 0 })
  assert.ok(!result.plan.exhausted)
})

const recovery = { ...DEFAULT_PROFILES.nether_covered, allowDig: false, allowPlace: false, allowHandDig: true }
const passage = { kind: 'near' as const, x: 3, z: 0, y: 64, matchY: true, radius: 0 }

function pocket (wall = 'netherrack', items: MineflayerItemLike[] = []) {
  return createMockBot((x, y, z) => z || x < 0 || x > 3 ? 'bedrock' :
    x === 0 && (y === 64 || y === 65) ? 'air' : wall, { x: 0, y: 64, z: 0 }, items)
}

test('Возврат без кирки из кармана 1×2 на физике 1.21.11 оплачивает каждый блок и сохраняет опору', async () => {
  for (const dy of [-2, 0, 2]) {
    const sim = pocket()
    const { bot } = sim
    const { body, sleep, now } = nativeBody(sim)
    const handLock = new HandLock()
    body.velocity.x = 0.1
    const dig = bot.dig.bind(bot)
    let ms = 0
    bot.dig = async block => {
      const { position: p } = block as { position: Vec3 }
      const feet = navFeet({ entity: body })
      assert.equal(body.onGround, true)
      assert.notDeepEqual(p, new Vec3(feet.x, feet.y - 1, feet.z))
      await sleep(2000)
      assert.equal(handLock.current(now())?.owner, 'nav')
      await dig(block)
      ms += 2000
    }
    const result = await moveWithNav(bot, { aborted: false }, { ...passage, y: 64 + dy }, recovery,
      { handLock, sleep, now, maxMs: 20000 })
    assert.ok(result.ok, JSON.stringify({ dy, result }))
    assert.equal(ms, (2 * passage.x + Math.abs(dy)) * 2000)
    assert.equal(handLock.current(now()), null)
    await sleep(1000)
    assert.equal(body.onGround, true)
    assert.deepEqual(navFeet({ entity: body }), { x: passage.x, y: 64 + dy, z: 0 })
  }
})

test('Боковой выход из кармана обходит защищённую преграду в нижней или верхней половине прохода', async () => {
  for (const half of [0, 1]) for (const obstacle of ['wall', 'feet', 'head']) {
    const sim = createMockBot((x, y, z) => {
      if (x >= -5 && x <= 0 && z === 0 && (y === 64 || y === 65)) return 'air'
      if (x === 1 && Math.abs(z) <= half && (obstacle === 'wall' || y === (obstacle === 'feet' ? 64 : 65))) return 'gold_block'
      return 'netherrack'
    }, { x: 0, y: 64, z: 0 })
    const { bot } = sim
    const { body, sleep, now } = nativeBody(sim)
    const dig = bot.dig.bind(bot)
    const materials = new Set<string>()
    bot.dig = async block => {
      materials.add(block.name!)
      await sleep(2000)
      await dig(block)
    }
    const result = await moveWithNav(bot, { aborted: false }, { ...passage, x: 17, y: 68, radius: 4 },
      recovery, { sleep, now, maxMs: 150000, maxNodes: 64 })
    assert.ok(result.ok, JSON.stringify({ half, obstacle, result }))
    assert.deepEqual([...materials], ['netherrack'])
    assert.ok(body.onGround)
  }
})

test('Возобновление вертикального возврата с достигнутой высоты. Подмости сохраняют материал кирок и резерв', async () => {
  for (const height of [-8, 8]) {
    const stone = { name: 'cobblestone', count: 64, type: 1 }
    const rock = { name: 'netherrack', count: 6, type: 2 }
    const soil = { name: 'soul_soil', count: 3, type: 3 }
    const sim = createMockBot((x, y, z) => x === 0 && z === 0 && (y === 64 || y === 65) ? 'air' : 'netherrack',
      { x: 0, y: 64, z: 0 }, [stone, rock, soil])
    const { bot } = sim
    const { body, sleep, now } = nativeBody(sim)
    Object.assign(bot, { pathfinder: { movements: {
      scafoldingBlocks: [rock.type, soil.type],
      countScaffoldingItems: () => rock.count + soil.count - 2
    } } })
    const profile = { ...recovery, allowPlace: true }
    const driver = createMineflayerNavDriver(bot, { aborted: false }, { sleep, now })
    assert.equal(driver.inventory!(profile).blocks, 7)
    const dig = bot.dig.bind(bot)
    bot.dig = async block => { await sleep(2000); await dig(block) }
    const equip = bot.equip.bind(bot)
    bot.equip = async item => {
      assert.equal(body.onGround, true)
      assert.notEqual(item, stone)
      await sleep(300)
      await equip(item)
    }
    const place = bot.placeBlock.bind(bot)
    bot.placeBlock = async (ref, face) => {
      await place(ref, face)
      const selected = bot.heldItem === rock ? rock : soil
      selected.count--
    }
    const goal = { ...passage, x: 0, y: 64 + height, radius: 1 }
    const run = (maxMs: number) => moveWithNav(bot, { aborted: false }, goal, profile, { maxMs, sleep, now })
    const partial = await run(13000)
    assert.equal(partial.status, 'timeout')
    assert.ok((body.position.y - 64) * height > 0)
    await sleep(1000)
    const result = await run(50000)
    assert.ok(result.ok, JSON.stringify({ height, result }))
    await sleep(1000)
    assert.equal(body.onGround, true)
    assert.equal(navFeet({ entity: body }).y, goal.y - Math.sign(height))
    assert.equal(stone.count, 64)
    assert.equal(rock.count + soil.count, height < 0 ? 9 : 2)
    assert.ok(sim.actions.filter(a => a.startsWith('dig:')).length <= 2 * Math.abs(height))
  }
})

test('Ручная копка учитывает дедлайн, защиту породы, запрет навыка и даже отфильтрованную кирку', async () => {
  for (const wall of ['bedrock', 'obsidian', 'nether_gold_ore', 'ancient_debris', 'gold_block', 'chest', 'gravel',
    'filtered', 'protected', 'disabled', 'budget']) {
    const sim = pocket(['filtered', 'protected', 'disabled', 'budget'].includes(wall) ? 'netherrack' : wall,
      wall === 'filtered' ? [{ name: 'iron_pickaxe', count: 1 }] : [])
    const { bot } = sim
    const { registry } = nativeWorld(bot)
    if (wall === 'filtered') bot._ndToolFilter = () => false
    if (wall === 'protected') Object.assign(bot, { pathfinder: { movements: {
      blocksCantBreak: new Set([registry.blocksByName.netherrack.id])
    } } })
    const result = await moveWithNav(bot, { aborted: false }, passage, { ...recovery, allowHandDig: wall !== 'disabled' },
      { sleep: sim.sleep, now: sim.now, maxMs: wall === 'budget' ? 3999 : 30000 })
    assert.ok(!result.ok, wall)
    if (wall === 'budget') assert.equal(result.reason, 'dig_budget')
    assert.deepEqual(sim.actions, [], wall)
  }
})

test('Вскрытие требует подтверждения сервера. За видимым блоком могут оказаться лава или обрыв', async () => {
  for (const trouble of ['rejected', 'lava', 'air', 'interrupt']) {
    const sim = pocket()
    const { bot } = sim
    const { registry } = nativeWorld(bot)
    const bus = new EventEmitter()
    const client = new EventEmitter()
    const ctl = { aborted: false }
    let stopped = 0
    Object.assign(bot, { version: '1.21.11', _client: client, on: bus.on.bind(bus), removeListener: bus.removeListener.bind(bus),
      stopDigging() { stopped++ } })
    if (trouble === 'lava' || trouble === 'air') for (let y = 60; y <= 63; y++) sim.setBlock(1, y, 0, trouble)
    const dig = bot.dig.bind(bot)
    bot.dig = async block => {
      const { position: p } = block as { position: Vec3 }
      if (trouble === 'interrupt') {
        Object.assign(bot, { targetDigBlock: block })
        ctl.aborted = true
        bus.emit('physicsTick')
        return
      }
      await dig(block)
      setImmediate(() => {
        if (trouble === 'rejected') sim.setBlock(p.x, p.y, p.z, 'netherrack')
        client.emit('block_change', { location: p,
          type: registry.blocksByName[trouble === 'rejected' ? 'netherrack' : 'air'].defaultState })
      })
    }
    const result = await moveWithNav(bot, ctl, passage, recovery, { sleep: sim.sleep, now: sim.now })
    assert.ok(!result.ok, trouble)
    if (trouble === 'rejected') assert.equal(result.reason, 'dig_unconfirmed')
    if (trouble === 'interrupt') assert.equal(stopped, 1)
    if (trouble === 'lava' || trouble === 'air') assert.ok(sim.actions.includes('dig:1,64,0'))
    assert.ok(!sim.actions.includes('ctrl:forward'), trouble)
    assert.equal(bus.eventNames().length + client.eventNames().length, 0)
  }
})

test('При сносе в прыжке или потере пола Nav сразу отпускает управление и не начинает новый шаг в воздухе', async () => {
  for (const jump of [true, false]) {
    const sim = createMockBot((x, y) => y === 63 || (jump && x > 0 && y === 64) ? 'stone' : 'air',
      { x: 0, y: 64, z: 0 })
    const body = Object.assign(sim.bot.entity!, { onGround: true, velocity: new Vec3(0, 0, 0) })
    sim.bot.look = async () => {}
    let ticks = 0
    const sleep = async (ms: number) => {
      await sim.sleep(ms)
      ticks++
      body.onGround = false
      if (jump) body.position.set(0.7, 64.42, 1.1)
      else {
        sim.setBlock(1, 63, 0, 'air')
        body.position.y = 63.92
      }
    }
    const res = await moveWithNav(sim.bot, { aborted: false }, { kind: 'xz', x: 2, z: 0, radius: 0 },
      DEFAULT_PROFILES.nether_cliff_safe, { sleep, now: sim.now })
    assert.equal(res.reason, 'airborne')
    assert.equal(res.stepsCompleted, 0)
    assert.equal(ticks, 1)
    assert.deepEqual(sim.actions.sort(), jump ? ['ctrl:forward', 'ctrl:jump'] : ['ctrl:forward'])
    assert.ok(!Object.values(sim.controls).some(Boolean))
  }
})

test('Спуск на две клетки без мостов требует видимой опоры и безопасного места для торможения', async () => {
  for (const runout of ['stone', 'lava', null]) {
    const sim = createMockBot((x, y, z) => {
      if (z !== 0 || x < 0) return 'bedrock'
      if (x === 0) return y < 64 ? 'stone' : 'air'
      return y === 61 ? (x === 1 ? 'stone' : runout) : 'air'
    }, { x: 0, y: 64, z: 0 })
    sim.bot.entity!.position.x = 0.07 // на старте опору закрывает край собственной клетки
    const res = await moveWithNav(sim.bot, { aborted: false }, { kind: 'xz', x: 1, z: 0, radius: 0 },
      DEFAULT_PROFILES.nether_cliff_safe, { sleep: sim.sleep, now: sim.now })
    assert.equal(res.ok, runout === 'stone')
    assert.equal(sim.actions.filter(a => a === 'ctrl:sneak').length, 1)
    assert.equal(res.stepsCompleted, runout === 'stone' ? 1 : 0)
    assert.equal(sim.bot.entity!.position.x, runout === 'stone' ? 1.5 : 0.5)
    assert.equal(sim.bot.entity!.position.y, runout === 'stone' ? 62 : 64)
  }
})

test('DRV-2: moveWithNav executes bridge across 2-block lava trench and pillar up with block equip', async () => {
  const bridgeSim = createMockBot((x, y, z) => {
    if (z !== 0) return 'bedrock'
    if (y === 63) return (x === 1 || x === 2) ? 'lava' : 'netherrack'
    return 'air'
  }, { x: 0, y: 64, z: 0 }, [{ name: 'cobblestone', count: 16 }])

  const bRes = await moveWithNav(
    bridgeSim.bot,
    { aborted: false },
    { kind: 'block', x: 3, y: 64, z: 0, radius: 0 },
    DEFAULT_PROFILES.fortressBridge,
    { sleep: bridgeSim.sleep, now: bridgeSim.now }
  )
  assert.equal(bRes.ok, true, 'must bridge across 2-block lava trench')
  assert.ok(bridgeSim.actions.includes('equip:cobblestone'))
  assert.ok(bridgeSim.actions.includes('place:1,63,0'))
  assert.ok(bridgeSim.actions.includes('place:2,63,0'))
  assert.ok(bridgeSim.actions.includes('ctrl:sneak'), 'bridging must sneak')

  // Отказ сервера после выхода на край. XZ уже совпало, но под ногами лава.
  const edge = createMockBot((x, y, z) => z !== 0 ? 'bedrock' : y === 63 ? (x === 1 ? 'lava' : 'stone') : 'air',
    { x: 0, y: 64, z: 0 }, [{ name: 'cobblestone', count: 16 }])
  delete edge.bot._placeBlockWithOptions
  const refusal = await moveWithNav(edge.bot, { aborted: false }, { kind: 'xz', x: 1, z: 0, radius: 0 },
    DEFAULT_PROFILES.fortressBridge, { sleep: edge.sleep, now: edge.now })
  assert.equal(refusal.ok, false)
  assert.equal(edge.controls.sneak, true)
  assert.equal(edge.controls.forward, false)

  const pillarSim = createMockBot((_x, y, _z) => (y === 63 ? 'stone' : 'air'), { x: 0, y: 64, z: 0 }, [{ name: 'cobblestone', count: 8 }])
  const pRes = await moveWithNav(
    pillarSim.bot,
    { aborted: false },
    { kind: 'y', y: 66, radius: 0 },
    DEFAULT_PROFILES.overworldSafe,
    { sleep: pillarSim.sleep, now: pillarSim.now }
  )
  assert.equal(pRes.ok, true, 'must pillar up 2 blocks')
  assert.ok(pillarSim.actions.includes('place:0,64,0'))
  assert.ok(pillarSim.actions.includes('place:0,65,0'))
})

test('Отказ моста и смена задачи на кромке возвращают тело на опору до отпускания приседа', async () => {
  // Тики 13923–13925, nd2-joined-b. Центр на z=55, последние 0.006 блока опоры на z=56.
  for (const phase of ['coast', 'resume', 'refused']) {
    const sim = createMockBot((x, y, z) => x === -1 && z === 56 && y === 74 ? 'netherrack' : 'air',
      { x: -1, y: 75, z: 56 }, [{ name: 'basalt', count: 8 }])
    const { bot } = sim
    const { body, sleep, now } = nativeBody(sim)
    if (phase !== 'refused') {
      body.position.set(-0.498655703, 75, 55.705839234)
      body.velocity.set(0.0004622122, -0.0784000015, -0.0353430632)
    }
    if (phase === 'coast') {
      // Контроль воспроизведения. При простом сбросе клавиш инерция уносит за край.
      await sleep(100)
      assert.equal(body.onGround, false)
      assert.ok(body.position.y < 75)
      continue
    }
    let attempts = 0
    bot._placeBlockWithOptions = async () => {
      attempts++
      assert.equal(sim.controls.sneak, true)
      assert.ok(body.position.z < 56)
      throw new Error('placement refused')
    }
    const result = await moveWithNav(bot, { aborted: false },
      { kind: 'xz', x: -1, z: phase === 'resume' ? 56 : 54, radius: 0 },
      DEFAULT_PROFILES.fortressBridge, { sleep, now, maxMs: 10000 })
    assert.equal(result.ok, phase === 'resume', JSON.stringify(result))
    assert.equal(attempts > 0, phase === 'refused')
    // Следующий навык вправе сразу сбросить ввод.
    bot.clearControlStates()
    await sleep(1500)
    assert.equal(body.onGround, true)
    assert.deepEqual(navFeet({ entity: body }), { x: -1, y: 75, z: 56 })
  }
})

test('DRV-3: moveWithNav tunnels 1x2 through rock with pickaxe equip and aborts cleanly on ctl.aborted', async () => {
  const tunnelSim = createMockBot((x, y, _z) => {
    if (y === 63 || y >= 66) return 'netherrack'
    if (x === 1 && (y === 64 || y === 65)) return 'netherrack'
    return 'air'
  }, { x: 0, y: 64, z: 0 }, [{ name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 10 }])

  const tRes = await moveWithNav(
    tunnelSim.bot,
    { aborted: false },
    { kind: 'block', x: 2, y: 64, z: 0, radius: 0 },
    DEFAULT_PROFILES.netherTunnel,
    { sleep: tunnelSim.sleep, now: tunnelSim.now }
  )
  assert.equal(tRes.ok, true)
  assert.ok(tunnelSim.actions.includes('equip:stone_pickaxe'))
  assert.ok(tunnelSim.actions.includes('dig:1,64,0'))
  assert.ok(tunnelSim.actions.includes('dig:1,65,0'))

  // Та же видимая стена, но за ней нет опоры. Копка сама по себе не даёт права двигаться.
  const gap = createMockBot((x, y, z) => {
    if (z !== 0 || x < 0 || y >= 66) return 'bedrock'
    if (y === 63) return x === 1 ? 'lava' : 'netherrack'
    return x === 1 && y >= 64 ? 'netherrack' : 'air'
  }, { x: 0, y: 64, z: 0 }, [{ name: 'stone_pickaxe', count: 1 }])
  const blocked = await moveWithNav(gap.bot, { aborted: false },
    { kind: 'block', x: 2, y: 64, z: 0, radius: 0 }, DEFAULT_PROFILES.netherTunnel,
    { sleep: gap.sleep, now: gap.now })
  assert.equal(blocked.ok, false)
  assert.ok(gap.actions.includes('dig:1,64,0'))
  assert.ok(!gap.actions.includes('ctrl:forward'))

  // Immediate abort test
  const abortRes = await moveWithNav(
    tunnelSim.bot,
    { aborted: true },
    { kind: 'block', x: 10, y: 64, z: 0, radius: 0 },
    DEFAULT_PROFILES.overworldSafe,
    { sleep: tunnelSim.sleep, now: tunnelSim.now }
  )
  assert.equal(abortRes.ok, false)
  assert.equal(abortRes.status, 'aborted')
})

test('Лава сбоку или сверху останавливает копку, бот закрывает проём и помнит установленный блок', async () => {
  // nd2-return-b, слот 16. До появления потока в самом проходе лава
  // видна на боковой грани только после снятия соответствующего блока.
  // nd2-return-l3, слот 9. Источник прямо над проёмом, глаза под
  // предыдущей плиткой потолка, нижний блок надо оставить целым.
  for (const level of [81, 82, 83]) for (const stock of ['allowed', 'reserved', 'prohibited', 'missing', 'refused']) {
    const sourceX = level === 83 ? 65 : 64
    const openingY = Math.min(level, 82)
    const items: MineflayerItemLike[] = [{ name: 'stone_pickaxe', count: 1 }]
    if (stock !== 'missing') items.push({ name: 'basalt', type: 1, count: 3 })
    const sim = createMockBot((x, y, z) => {
      if (x === sourceX && y === level && z === 112) return 'lava'
      if (x === 65 && z >= 113 && z <= 116 && (y === 81 || y === 82)) return 'air'
      return 'netherrack'
    }, { x: 65, y: 81, z: 113 }, items)
    const { bot } = sim
    const { body, sleep, now } = nativeBody(sim)
    if (level === 83) body.position.z = 113.95
    if (stock === 'reserved') Object.assign(bot, { pathfinder: { movements: { countScaffoldingItems: () => 0 } } })
    if (stock === 'refused') bot._placeBlockWithOptions = async () => { throw new Error('refused') }
    const profile = { ...DEFAULT_PROFILES.netherTunnel, allowPlace: stock !== 'prohibited' }
    const view = createMineflayerWorldView(bot)
    assert.equal(view.blockAt(sourceX, level, 112), null)
    const dig = bot.dig.bind(bot)
    bot.dig = async block => { await sleep(150); await dig(block) }
    const result = await moveWithNav(bot, { aborted: false }, { kind: 'xz', x: 65, z: 110, radius: 0 }, profile,
      { sleep, now, maxMs: 10000 })
    assert.equal(result.reason, stock === 'allowed' ? 'lava_sealed' : 'lava_exposed', JSON.stringify({ level, stock, result, actions: sim.actions }))
    assert.equal(result.moved, 0)
    assert.equal(result.stepsCompleted, 0)
    assert.equal(sim.actions.includes('ctrl:forward'), false)
    assert.equal(sim.actions.includes('dig:65,81,112'), level === 81)
    assert.deepEqual(navFeet({ entity: body }), { x: 65, y: 81, z: 113 })
    if (stock === 'allowed') {
      assert.deepEqual(sim.actions.filter(a => a.startsWith('place:')), [`place:65,${openingY},112`])
      assert.equal(view.blockAt(sourceX, level, 112), null)
      assert.equal(createMineflayerWorldView(bot).blockAt(65, openingY, 112)?.noDig, true)
      sim.setBlock(65, openingY, 112, 'netherrack')
      assert.equal(view.blockAt(65, openingY, 112)?.noDig, undefined)
    } else {
      assert.equal(view.blockAt(sourceX, level, 112)?.name, 'lava')
      assert.equal(sim.actions.some(a => a.startsWith('place:')), false)
    }
  }
})

test('Видимый боковой приток в ещё сухой проход останавливает и план, и уже начатый шаг', async () => {
  for (const early of [true, false]) {
    const sim = createMockBot((x, y, z) => (y === 64 || y === 65) && x >= 0 && x <= 2 && !z ? 'air' : 'bedrock',
      { x: 0, y: 64, z: 0 })
    const { bot } = sim
    const physics = nativeBody(sim)
    const flood = () => sim.setBlock(1, 64, 1, 'lava')
    if (early) flood()
    const sleep = async (ms: number) => {
      await physics.sleep(ms)
      flood()
    }
    const result = await moveWithNav(bot, { aborted: false }, { kind: 'xz', x: 2, z: 0, radius: 0 },
      DEFAULT_PROFILES.nether_cliff_safe, { sleep, now: physics.now, maxMs: 5000 })
    assert.equal(result.ok, false)
    if (!early) assert.equal(result.reason, 'lava_inflow')
    assert.equal(result.stepsCompleted, 0)
    assert.equal(sim.actions.includes('ctrl:forward'), !early)
    await sleep(1000)
    assert.deepEqual(navFeet({ entity: physics.body }), { x: 0, y: 64, z: 0 })
  }
})

test('Бюджет Nav учитывает защищённые инструменты, резерв и фактическую кирку в руке', async () => {
  const iron = { name: 'iron_pickaxe', count: 1 }
  const stone = { name: 'stone_pickaxe', count: 1, durabilityUsed: 106 } // 25 взмахов
  const sim = createMockBot((x, y) => y === 63 || x === 1 ? 'netherrack' : 'air',
    { x: 0, y: 64, z: 0 }, [iron, stone, { name: 'cobblestone', count: 16 }])
  await sim.bot.equip(iron, 'hand')
  const bot = Object.assign(sim.bot, {
    _ndToolFilter: (it: MineflayerItemLike) => it !== iron,
    pathfinder: { movements: { countScaffoldingItems: () => 3 } }
  })
  const driver = createMineflayerNavDriver(bot, { aborted: false }, { sleep: sim.sleep, now: sim.now })
  const profile = DEFAULT_PROFILES.netherTunnel
  const from = { x: 0, y: 64, z: 0 }, to = { ...from, x: 1 }
  const step = { kind: 'reveal' as const, from, to, dig: [to], place: [], cost: 1 }
  assert.deepEqual(driver.inventory!(profile), { pickSwings: 25, blocks: 3 })
  assert.equal((await driver.step(step, profile)).ok, true)
  assert.equal(bot.heldItem, stone)
  stone.durabilityUsed++
  sim.setBlock(1, 64, 0, 'netherrack')
  assert.equal(driver.inventory!(profile).pickSwings, 24)
  assert.equal((await driver.step(step, profile)).reason, 'pick_reserve')
  stone.durabilityUsed--
  bot.lookAt = async () => { bot._ndToolFilter = () => false }
  assert.equal((await driver.step(step, profile)).reason, 'pick_reserve')
  assert.equal(driver.inventory!(profile).pickSwings, 0)
  assert.equal(sim.actions.filter(a => a.startsWith('dig:')).length, 1)
})

test('DRV-4: active CONSUME HandLock blocks bridge and tunnel from stealing the hand (no bot.equip called)', async () => {
  const handLock = new HandLock()
  assert.equal(handLock.acquire('eat', 'consume', HAND_PRIORITY.CONSUME, 5000, 1000), true)

  // Bridge blocked by active CONSUME
  const bSim = createMockBot((x, y, z) => (z !== 0 ? 'bedrock' : y === 63 && x === 1 ? 'lava' : y === 63 ? 'netherrack' : 'air'),
    { x: 0, y: 64, z: 0 }, [{ name: 'cobblestone', count: 16 }])
  const bDriver = createMineflayerNavDriver(bSim.bot, { aborted: false }, { handLock, sleep: bSim.sleep, now: bSim.now })
  const bStep = await bDriver.step({
    kind: 'bridge',
    from: { x: 0, y: 64, z: 0 },
    to: { x: 1, y: 64, z: 0 },
    cost: 3.5,
    dig: [],
    place: [{ x: 1, y: 63, z: 0 }]
  }, DEFAULT_PROFILES.fortressBridge)
  assert.equal(bStep.ok, false)
  assert.equal(bStep.reason, 'hand_locked')
  assert.equal(bSim.actions.some(a => a.startsWith('equip:') || a.startsWith('place:')), false, 'bridge must NOT steal hand or place during CONSUME')

  // Tunnel blocked by active CONSUME
  const tSim = createMockBot((x, y, _z) => (y === 63 ? 'netherrack' : x === 1 && (y === 64 || y === 65) ? 'netherrack' : 'air'),
    { x: 0, y: 64, z: 0 }, [{ name: 'stone_pickaxe', count: 1 }])
  const tDriver = createMineflayerNavDriver(tSim.bot, { aborted: false }, { handLock, sleep: tSim.sleep, now: tSim.now })
  const tStep = await tDriver.step({
    kind: 'tunnel',
    from: { x: 0, y: 64, z: 0 },
    to: { x: 1, y: 64, z: 0 },
    cost: 5.5,
    dig: [{ x: 1, y: 64, z: 0 }, { x: 1, y: 65, z: 0 }],
    place: []
  }, DEFAULT_PROFILES.netherTunnel)
  assert.equal(tStep.ok, false)
  assert.equal(tStep.reason, 'hand_locked')
  assert.equal(tSim.actions.some(a => a.startsWith('equip:') || a.startsWith('dig:')), false, 'tunnel must NOT steal hand or dig during CONSUME')
  assert.equal(handLock.current(1000)?.owner, 'eat', 'CONSUME lock must remain intact')
})

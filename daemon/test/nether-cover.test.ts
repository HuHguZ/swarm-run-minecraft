'use strict'
// Закрытый штрек Ада (nether-cover.around): что видно вокруг новых клеток штрека — проёмы, жидкость под заклад, золото в стенах.
// Скрытое за стеной решений не меняет (только видимое, endportal-descent.seen).
import test = require('node:test')
import assert = require('node:assert/strict')
const Vec3: typeof import('vec3').Vec3 = require('vec3')

// Мир из настоящих чанков 1.21.11 (как в s5e-endgame): незерак y 0..70, воздух выше.
function world (fill: (x: number, y: number, z: number) => string | null = () => null) {
  const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
  const Chunk = (require('prismarine-chunk') as typeof import('prismarine-chunk').default)(registry)
  const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)
  const columns = new Map()
  const w: any = {}
  w.getColumn = (cx: number, cz: number) => {
    if (Math.abs(cx) > 2 || Math.abs(cz) > 2) return null
    const k = `${cx},${cz}`
    if (!columns.has(k)) {
      const c = new Chunk({ minY: 0, worldHeight: 256 } as any)
      for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 0; y <= 70; y++) {
        c.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[fill(cx * 16 + x, y, cz * 16 + z) || 'netherrack'].defaultState)
      }
      columns.set(k, c)
    }
    return columns.get(k)
  }
  const get = (x: number, y: number, z: number) => { const c = w.getColumn(x >> 4, z >> 4); return c ? c.getBlockStateId(new Vec3(x & 15, y, z & 15)) : null }
  const set = (p: any, n: string) => w.getColumn(p.x >> 4, p.z >> 4).setBlockStateId(new Vec3(p.x & 15, p.y, p.z & 15), registry.blocksByName[n].defaultState)
  const bot: any = {
    registry,
    game: { minY: 0, height: 256, dimension: 'the_nether' },
    entity: { position: new Vec3(0.5, 60, 0.5), eyeHeight: 1.62, height: 1.8 },
    world: w,
    health: 20,
    blockAt: (p: any) => { const s = get(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); if (s === null) return null; const b = Block.fromStateId(s, 0); b.position = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); return b }
  }
  return { bot, set }
}

// Тело на (0,60,0)–(0,61,0), забой на восток (1,60,0)–(1,61,0) уже вскрыт.
const body = [new Vec3(0, 60, 0), new Vec3(0, 61, 0)]
const cells = [new Vec3(1, 61, 0), new Vec3(1, 60, 0)]

test('a known floor above the same X/Z uses the observed upward stair until the body enters the requested radius', async t => {
  const W = world(), bot = W.bot
  for (const p of body) W.set(p, 'air')
  bot.entity.onGround = true
  const D = require('../src/endportal-descent')
  let climbed = 0
  t.mock.method(D, 'upStep', async (_session, _ctl, ledge) => {
    const next = new Vec3(ledge.x, Math.floor(bot.entity.position.y) + 1, ledge.z)
    W.set(next, 'air'); W.set(next.offset(0, 1, 0), 'air')
    bot.entity.position = next.offset(0.5, 0, 0.5)
    climbed++
    return { ok: true, dug: 2 }
  })
  t.mock.method(D, 'placeAt', async () => false)
  const result = await require('../src/nether-cover').coveredTo({ bot }, { aborted: false },
    { x: 0, y: 65, z: 0 }, { matchY: true, radius: 2, deadline: require('../src/game-clock').now() + 10000 })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(climbed >= 2)
  assert.ok(Math.hypot(result.at.x, result.at.y - 65, result.at.z) <= 3)
})
function tunnel (W: any) { for (const p of [...body, ...cells]) W.set(p, 'air') }
test('W103: a known bastion across an open ledge can be approached without boots over observed connected ground', async t => {
  const W = world((_x, y) => y >= 60 ? 'air' : null)
  const bot = W.bot
  const { closedBore, shelfApproachPath }: typeof import('../src/nether-cover') = require('../src/nether-cover')
  const ctl = { aborted: false }
  const target = { x: 8, z: 0 }
  bot.entity.onGround = true
  bot.inventory = { items: () => [] }
  W.set(new Vec3(1, 59, 0), 'lava')
  const path = shelfApproachPath(bot, bot.entity.position.floored(), target)
  assert.ok(path.length >= 3)
  assert.ok(path.every(p => W.bot.blockAt(p.offset(0, -1, 0)).name === 'netherrack'))
  assert.ok(!path.some(p => p.x === 1 && p.z === 0))
  const cast = require('../src/cast/plan')
  t.mock.method(cast, 'hearLava', () => [{ below: true, flat: 3 }])
  const eyes = require('../src/perception/eyes')
  let threat = false
  t.mock.method(eyes, 'entities', () => threat ? [{ name: 'piglin', seen: true, dist: 8 }] : [])
  const sealed = require('../src/sealed')
  let steps = 0
  t.mock.method(sealed, 'stepMove', async (_bot, _ctl, move, safe) => {
    assert.ok(safe())
    bot.entity.position = move.to.offset(0.5, 0, 0.5)
    if (++steps === 2) threat = true
    return true
  })
  t.mock.method(require('../src/endportal-descent'), 'placeAt', async () => false)
  bot.entity.onGround = false
  const own = new Set<string>()
  const falling = await closedBore({ bot }, ctl, target, { approachWall: true, own })
  assert.equal(falling.ok, false)
  assert.deepEqual([steps, falling.dug, falling.placed, own.size], [0, 0, 0, 0])
  bot.entity.onGround = true
  const r = await closedBore({ bot }, ctl, target, { approachWall: true })
  assert.equal(steps, 2)
  assert.equal(r.shelfSteps, 2)
  assert.match(r.danger, /угроза/)
})
const xyz = (q: any) => [q.x, q.y, q.z]

test('штрек: порода вокруг — проёмов нет; пещера и лава дальше стены решений не меняют', () => {
  const { around }: typeof import('../src/nether-cover') = require('../src/nether-cover')
  const A = world(); tunnel(A)
  const B = world((x, y, z) => (x === 3 && y >= 59 && y <= 62 && Math.abs(z) <= 1 ? 'air' : x === 1 && z === 2 && y === 60 ? 'lava' : null)); tunnel(B)
  const a = around(A.bot, cells, body); const b = around(B.bot, cells, body)
  assert.equal(a.open.length + a.wet.length + a.gold.length, 0)
  assert.deepEqual(b, a)
})

test('штрек: пещера сразу за забоем — проёмы впереди (устье), снизу вверх', () => {
  const { around }: typeof import('../src/nether-cover') = require('../src/nether-cover')
  const W = world((x, y, z) => (x >= 2 && x <= 5 && y >= 59 && y <= 63 && Math.abs(z) <= 2 ? 'air' : null)); tunnel(W)
  const a = around(W.bot, cells, body)
  assert.deepEqual(a.open.map(xyz), [[2, 60, 0], [2, 61, 0]])
})

test('штрек: лава у забоя — под заклад, руда золота в стене — к копке, портал — не проём', () => {
  const { around }: typeof import('../src/nether-cover') = require('../src/nether-cover')
  const W = world((x, y, z) => (x === 1 && z === 1 && y === 60 ? 'lava' : x === 1 && z === -1 && y === 61 ? 'nether_gold_ore' : x === 1 && y === 62 && z === 0 ? 'nether_portal' : null)); tunnel(W)
  const a = around(W.bot, cells, body)
  assert.deepEqual(a.wet.map(xyz), [[1, 60, 1]])
  assert.deepEqual(a.gold.map(xyz), [[1, 61, -1]])
  assert.equal(a.open.length, 0)
})


test('neP-1: liquid in the body cannot be reported as a sealed healing pocket', async () => {
  const W = world()
  W.set(new Vec3(0,60,0), 'lava'); W.set(new Vec3(0,61,0), 'lava')
  W.bot.entity.isInLava = true
  const result = await (require('../src/nether-cover') as typeof import('../src/nether-cover')).coverHere({ bot: W.bot }, { aborted: false })
  assert.equal(result.ok, false)
  assert.equal(result.sealed, false)
})

test('a vertical probe waits for each landing before digging the next floor block', async t => {
  const W = world()
  for (const cell of body) W.set(cell, 'air')
  const bot = W.bot
  bot.entity.onGround = true
  const descent = require('../src/endportal-descent')
  // Изолируем ожидание приземления. Вертикальная копка разрешена только с видимой второй опорой.
  const seen = descent.seen
  t.mock.method(descent, 'seen', (b, cell) => cell.equals(b.entity.position.floored().offset(0, -2, 0))
    ? b.blockAt(cell) : seen(b, cell))
  t.mock.method(descent, 'digCell', async (_bot, _data, cell) => {
    assert.ok(bot.entity.onGround)
    W.set(cell, 'air')
    bot.entity.position.y -= 0.1
    bot.entity.onGround = false
    setImmediate(() => { bot.entity.position.y = cell.y; bot.entity.onGround = true })
    return { ok: true }
  })
  t.mock.method(descent, 'placeAt', async () => false)
  const bore = require('../src/nether-cover').closedBore
  const result = await bore({ bot }, { aborted: false }, { x: 0, z: 0 }, { descendFirst: 3, maxSteps: 0 })
  assert.equal(result.down, 3)
  assert.equal(descent.digCell.mock.callCount(), 3)
  assert.equal(bot.entity.position.y, 57)
})

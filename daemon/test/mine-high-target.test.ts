import { bodySource } from './source-fixture'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import AStar = require('mineflayer-pathfinder/lib/astar')
import Move = require('mineflayer-pathfinder/lib/move')
const file = path.join(__dirname, '../src/actions.ts')
const realRequire = createRequire(file)
// facade src/actions.ts + части src/actions/** одной областью видимости
const code = bodySource(file)

function fixture({ wall = false, height = 69 }: any = {}) {
  const target = { name: 'oak_log', type: 1, diggable: true, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], position: new Vec3(99, height, 2) }
  const bag: Record<string, number> = {}, paths: any[] = [], dug: any[] = []
  const bot: any = { entity: { position: new Vec3(106.5, 64, 9.5) }, entities: {},
    blockAt(p) {
      p = p.floored()
      const log = p.x === 99 && p.z === 2 && p.y >= 64 && p.y <= height
      const solid = log || p.y < 64 || wall && p.y >= 65
      return { name: log ? 'oak_log' : solid ? 'stone' : 'air', position: p, boundingBox: solid ? 'block' : 'empty', shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [] }
    },
    canDigBlock(b) { return b.position.offset(.5, .5, .5).distanceTo(this.entity.position.offset(0, 1.65, 0)) <= 5.1 },
    async dig(b) { dug.push(b.position); bag.oak_log = 1 }
  }
  bot.world = { raycast: (o, d, range) => realRequire('./pick').blockOnRay(bot, o, d, range)?.block }
  bot.pathfinder = { async goto(goal) {
    const moves = { getNeighbors(n) { return [[1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([dx, dz]) => new Move(n.x + dx, 64, n.z + dz, 0, 1))
      .filter(n => n.x >= 98 && n.x <= 108 && n.z >= 0 && n.z <= 10 && !(n.x === 99 && n.z === 2)) } }
    const p = bot.entity.position.floored()
    const result = new AStar(new Move(p.x, p.y, p.z, 0, 0), moves, goal, 5000, Infinity).compute()
    paths.push(result)
    if (result.status !== 'success') throw new Error('No path')
    const end = result.path.at(-1)
    bot.entity.position = end.offset(.5, 0, .5)
  } }
  const context: any = { module: { exports: {} }, console, process, setTimeout, clearTimeout,
    require: name => name === './items' ? { ...realRequire(name), resolveBlockIds: () => [1], countItems: () => ({ ...bag }),
      diffItems: (_before, after) => after, missingHarvestTool: () => null, equipBestTool: async () => {} }
      : name === './sight' ? { visibleOf: (_bot, _ids, _radius, { skip }) => !skip(target.position) ? [target] : [] } : realRequire(name) }
  vm.runInNewContext(code, cjsContext(context), { filename: file })
  return { bot, paths, dug, target, mine: (block = 'any_log') => context.module.exports.mine({ bot, mcData: {}, cfg: { fairPlay: true } },
    { aborted: false, onAbort: [] }, { block, count: 1, collect: false }) }
}

for (const x of [147.54, 148.2, 148.5]) {
  test(`W138/s11: recheck the gravel under the body after the approach ends at x=${x}`, async () => {
    const f = fixture()
    f.target.name = 'gravel'
    f.target.position = new Vec3(147, 12, -1)
    f.bot.entity.position = new Vec3(152.5, 15, -2.5)
    f.bot.pathfinder.goto = async () => { f.bot.entity.position = new Vec3(x, 13, -.44) }
    if (x < 148.3) {
      await assert.rejects(f.mine('gravel'), /не вижу|под ногами/)
      assert.equal(f.dug.length, 0)
    } else assert.equal((await f.mine('gravel')).dug, 1)
  })
}

test('mine reaches an upper trunk from the ground using the actual visible face and native AStar', async () => {
  const f = fixture()
  const result = await f.mine()
  assert.equal(result.dug, 1)
  assert.equal(f.paths[0].status, 'success')
  assert.equal(f.bot.entity.position.y, 64)
  assert.equal(f.dug[0].y, 69)
})

for (const options of [{ wall: true }, { height: 72 }]) test('mine does not finish a ground approach through a wall or beyond block reach ' + JSON.stringify(options), async () => {
  const f = fixture(options)
  await assert.rejects(f.mine(), /не вижу|не могу подойти/)
  assert.equal(f.dug.length, 0)
  assert.ok(f.paths.every(p => p.status === 'noPath'))
})

// W138/s11: путь к гравию у края завёл тело в воздух — падение y 12.7 → −39 (52 блока), клатч молчал
// (no_blocks + пустое ведро). Гравий над глубокой пустотой не копают (блок потерялся), подход через
// пустоту не заводится, копка сыпучего у края с телом в воздухе над бездной отменяется.
const voidColumn = (x: number, z: number, topY: number, name: string) => (p: any) => {
  const v = p.floored()
  if (v.x === x && v.z === z && v.y === topY) return { name, position: v, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
  if (v.x === x && v.z === z && v.y < topY && v.y >= 40) return { name: 'air', position: v, boundingBox: 'empty', shapes: [] }
  return { name: 'stone', position: v, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
}

test('W138/s11: gravel over a deep void is not mined — the falling block would drop into the abyss', async () => {
  const f = fixture()
  f.target.name = 'gravel'
  f.target.position = new Vec3(100, 63, 2)
  f.bot.entity.position = new Vec3(101.5, 64, 2.5)
  f.bot.blockAt = voidColumn(100, 2, 63, 'gravel')
  await assert.rejects(f.mine('gravel'), /не вижу|не могу подойти|подход через пустоту/)
  assert.equal(f.dug.length, 0)
})

test('W138/s11: an approach that leaves the body in air over a deep void is refused before digging', async () => {
  const f = fixture()
  f.target.name = 'stone'
  f.target.position = new Vec3(100, 63, 2)
  f.bot.entity.position = new Vec3(101.5, 64, 2.5)
  f.bot.canDigBlock = () => false
  f.bot.blockAt = voidColumn(100, 2, 63, 'stone')
  f.bot.pathfinder.goto = async () => { f.bot.entity.position = new Vec3(100.5, 63, 2.5); f.bot.entity.onGround = false }
  await assert.rejects(f.mine('stone'), /не вижу|не могу подойти|подход через пустоту/)
  assert.equal(f.dug.length, 0)
})

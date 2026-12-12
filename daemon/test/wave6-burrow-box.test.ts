'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { campaignVm } from './campaign-source'
import { coverHere, onNarrowLedge, safeStairDir } from '../src/nether-cover'

function makeNetherWorld (fill: (x: number, y: number, z: number) => string) {
  const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
  const Chunk = (require('prismarine-chunk') as typeof import('prismarine-chunk').default)(registry)
  const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)
  const columns = new Map<string, any>()
  const w: any = {}
  w.getColumn = (cx: number, cz: number) => {
    if (Math.abs(cx) > 3 || Math.abs(cz) > 3) return null
    const k = `${cx},${cz}`
    if (!columns.has(k)) {
      const c = new Chunk({ minY: 0, worldHeight: 256 } as any)
      for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 0; y <= 80; y++) {
        c.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[fill(cx * 16 + x, y, cz * 16 + z)].defaultState)
      }
      columns.set(k, c)
    }
    return columns.get(k)
  }
  const get = (x: number, y: number, z: number) => {
    const c = w.getColumn(x >> 4, z >> 4)
    return c ? c.getBlockStateId(new Vec3(x & 15, y, z & 15)) : null
  }
  const bot: any = {
    registry,
    game: { minY: 0, height: 256, dimension: 'the_nether' },
    entity: { position: new Vec3(1.5, 47, 1.5), eyeHeight: 1.62, height: 1.8, onGround: true, isInLava: false, isOnFire: false },
    world: w,
    health: 14,
    inventory: { items: () => [] },
    blockAt: (p: any) => {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
      const s = get(x, y, z)
      if (s === null) return null
      const b = Block.fromStateId(s, 0)
      b.position = new Vec3(x, y, z)
      return b
    }
  }
  return bot
}

test('W129: a visible tunnel face can be opened from the current floor before the adjacent stair floor is visible', () => {
  const bot = makeNetherWorld((x, y, z) => {
    if (x === 1 && z === 1 && (y === 47 || y === 48)) return 'air'
    if (x === 0 && z === 1) return 'bedrock'
    if (x === 1 && z === 0) return 'gold_block'
    return 'netherrack'
  })
  const F = bot.entity.position.floored()
  const D = require('../src/endportal-descent') as typeof import('../src/endportal-descent')
  assert.equal(D.seen(bot, F.offset(1, -1, 0)), null)
  assert.equal(safeStairDir(bot, F, [1, 0], {}), true)
  assert.equal(safeStairDir(bot, F, [-1, 0], {}), false)
  assert.equal(safeStairDir(bot, F, [0, -1], {}), false)
  assert.equal(safeStairDir(bot, F, [1, 0], { mouthSet: new Set(['2,47,1']) }), false)
})

test('W6-1a: safeStairDir & onNarrowLedge reject 1-block shelf / narrow Nether cliff over y=30 lava sea', async () => {
  // Slot 3 geometry: narrow 1-block-wide netherrack ridge at y=46 (x=1..2, z=1) over open air y=31..45 and lava at y=30.
  const bot = makeNetherWorld((x, y, z) => {
    if (y <= 30) return 'lava'
    if (y === 46 && z === 1 && (x === 1 || x === 2)) return 'netherrack'
    return 'air'
  })
  const F = new Vec3(1, 47, 1)
  assert.equal(onNarrowLedge(bot, F), true, '1-block ridge over open drop must be recognized as narrow ledge')
  assert.equal(safeStairDir(bot, F, [1, 0], {}), false, 'stepping east onto 1-block shelf over cliff/lava must be rejected')
  assert.equal(safeStairDir(bot, F, [-1, 0], {}), false)
  assert.equal(safeStairDir(bot, F, [0, 1], {}), false)
  assert.equal(safeStairDir(bot, F, [0, -1], {}), false)

  // coverHere on narrow ridge must NEVER descend off the ridge into lava.
  const res = await coverHere({ bot }, { aborted: false })
  assert.equal(res.down, 0, 'coverHere on narrow ledge must not descend laterally')
  assert.equal(Math.floor(bot.entity.position.y), 47, 'bot must stay at y=47, never dropping to y=30 lava')

  // coverHere while airborne (knockback) must refuse immediately.
  bot.entity.onGround = false
  const airRes = await coverHere({ bot }, { aborted: false })
  assert.equal(airRes.ok, false)
  assert.equal(airRes.sealed, false)
})

test('W6-1b: while sit.inLava in Nether, rest/loopSelect/loopIdle/shouldBurrowInNether/refugeRun never run pack tidy, goto, or ne_burrow', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 10, food: 20, pos: { x: 2, y: 27, z: 38 },
      inventory: { netherrack: 128, iron_pickaxe: 1 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: false, foes: 1, inWater: false, inLava: true, buried: false };
    known.netherPortal = { x: 13, y: 49, z: 30 };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    returnFromNether = async () => { testCalls.push('returnFromNether'); return false };
    act = async (method, params) => { testCalls.push(method); return { status: 'done', detail: {} } };
    module.exports = { rest, loopSelect, loopIdle, shouldBurrowInNether, refugeRun };
  `, { globals: { testCalls: calls } })

  assert.deepEqual(ctx.module.exports.shouldBurrowInNether({ requireThreat: false }).allow, false)
  assert.equal(ctx.module.exports.shouldBurrowInNether({ requireThreat: false }).reason, 'in-lava')
  assert.equal(await ctx.module.exports.refugeRun('in lava'), null)

  await ctx.module.exports.rest(16)
  assert.equal(calls.includes('ne_burrow'), false, `rest in lava must not call ne_burrow: ${JSON.stringify(calls)}`)
  assert.equal(calls.includes('returnFromNether'), false, `rest in lava must not call returnFromNether/pack/goto: ${JSON.stringify(calls)}`)
  assert.equal(calls.includes('pack'), false)
  assert.equal(calls.includes('goto'), false)
  assert.equal(calls.includes('refuge'), false)
  assert.ok(calls.includes('escape_fire'), `expected escape_fire in lava, got ${JSON.stringify(calls)}`)

  calls.length = 0
  const sel = await ctx.module.exports.loopSelect({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false } as any)
  assert.equal(sel, 'continue')
  assert.deepEqual(calls, ['escape_fire', 'wait'])

  calls.length = 0
  const idl = await ctx.module.exports.loopIdle({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false, resetPauses: () => {} } as any, [], 0)
  assert.equal(idl, 'continue')
  assert.deepEqual(calls, ['escape_fire', 'wait'])
})

test('W6-2: sealed underground shelter box at hp<=10 with NO_FOOD and nearby Zombie never tunnels through box walls into foe', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 7, food: 11, pos: { x: -124, y: -14, z: -73 },
      inventory: { stone_pickaxe: 1, cobblestone: 64 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: true, foes: 1, inWater: false, inLava: false,
      fight: { order: [{ name: 'zombie', dist: 2.5 }] } };
    sense = refresh = async () => {};
    log = () => {};
    afterRefuge = async () => { testCalls.push({ method: 'afterRefuge', params: {} }) };
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'refuge') return { status: 'done', detail: { code: 'NO_FOOD', stayed: true, healed: false, how: 'box', hp: 7 } };
      if (method === 'shelter') return { status: 'done', detail: { sealed: false } };
      return { status: 'done', detail: {} };
    };
    module.exports = { refugeRun };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.refugeRun('после боя рядом ещё 1', { minHp: 20 })
  assert.equal(calls.some(c => c.method === 'tunnel'), false, `must NEVER tunnel out of sealed box at hp=7 into waiting Zombie: ${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.method === 'afterRefuge'), false, `must stay sealed instead of fleeing out of box: ${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.method === 'shelter' && c.params?.mode === 'enter' && c.params?.depth === 2))
  assert.ok(calls.some(c => c.method === 'wait'))
})

test('W6-2: tunnelAway with known foe bearing avoids foe quadrant and stops immediately on TACTICAL interrupt', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 7, food: 11, pos: { x: 0, y: -14, z: 0 },
      inventory: { stone_pickaxe: 1, cobblestone: 64 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: true, foes: 1, inWater: false, inLava: false,
      first: { name: 'zombie', pos: { x: 0, y: -14, z: 3 } } };
    sense = refresh = async () => {};
    log = () => {};
    afterRefuge = async () => { testCalls.push({ method: 'afterRefuge', params: {} }) };
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'refuge') return { status: 'done', detail: { code: 'NO_FOOD', stayed: true, healed: false, how: 'pocket', hp: 7 } };
      if (method === 'tunnel') return { status: 'interrupted', code: 'TACTICAL', detail: { walked: 0 } };
      return { status: 'done', detail: {} };
    };
    module.exports = { refugeRun };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.refugeRun('враги рядом', { minHp: 20 })
  const tunnels = calls.filter(c => c.method === 'tunnel')
  assert.equal(tunnels.length, 1, `must stop immediately on first TACTICAL interrupt instead of opening all 4 walls: ${JSON.stringify(tunnels)}`)
  assert.equal(tunnels[0].params.direction, 'north', 'must tunnel strictly opposite to south Zombie, never south')
  assert.equal(calls.some(c => c.method === 'afterRefuge'), false)
  assert.ok(calls.some(c => c.method === 'wait'))
})

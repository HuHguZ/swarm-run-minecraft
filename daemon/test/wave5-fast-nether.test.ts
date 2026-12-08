'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
const { Vec3 } = require('vec3') as typeof import('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const Block = require('prismarine-block')(mcData)

import { runDeepLava } from '../src/campaign/deep-lava'
import { digStairs } from '../src/actions/dig-down'
import { statementOf, declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

const keyOf = (p: { x: number; y: number; z: number }) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`

// ============================================================================
// W5-1a: Underground water ping-pong cap (deep-lava.ts & stages/overworld.ts)
// ============================================================================

test('W5-1a: runDeepLava caps underground empty-bucket water search at 3 legs and breaks overhead sound ping-pong (Slot 4)', async () => {
  let time = 0
  let at = { x: 261, y: 30, z: -198 }
  const calls: Array<{ method: string; params: any }> = []
  const heardDirs = ['south', 'north', 'east', 'west']
  let heardIdx = 0
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => false,
    water: () => false,
    prepare: async () => {},
    hear: true,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      time += 1000
      if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
      if (method === 'portal' && params.listen) {
        const dir = heardDirs[heardIdx++ % heardDirs.length]
        return { status: 'done', detail: { heard: [{ dir, above: true, dist: 10, flat: 4, height: 8 }] } }
      }
      if (method === 'tunnel') {
        const [dx, dz] = params.direction === 'east' ? [1, 0] : params.direction === 'west' ? [-1, 0] : params.direction === 'south' ? [0, 1] : [0, -1]
        at = { ...at, x: at.x + dx * params.length, z: at.z + dz * params.length }
        return { status: 'done', detail: { walked: params.length, dug: params.length * 2 } }
      }
      if (method === 'dig_down') {
        at = { ...at, y: at.y - params.depth }
        return { status: 'done', detail: { steps: params.depth } }
      }
      return { status: 'done', detail: {} }
    },
    cast: async () => ({ status: 'done', detail: {} })
  }

  const res = await runDeepLava(port, 600)
  assert.match(res, /воды под землёй нет/, `expected early surface-water return, got: ${res}`)
  const tunnelsAndDigs = calls.filter(c => c.method === 'tunnel' || c.method === 'dig_down')
  assert.equal(tunnelsAndDigs.length, 3, `must cap underground water search at 3 legs, got ${tunnelsAndDigs.length}`)
  const listens = calls.filter(c => c.method === 'portal' && c.params?.listen === 16)
  assert.ok(listens.length <= 2, `oscillating overhead sound must trigger hearOff cooldown, got ${listens.length} listens`)
})

test('W5-1a: overworld water stage caps deepWater to 2 legs and surfaces instead of staying underground', async () => {
  const source = campaignTs()
  const waterStage = statementOf(source, "defStage('water',")
  const inventory: Record<string, number> = { bucket: 2 }
  let deepWaterLegs: number | null = null
  let surfaced = 0
  const calls: Array<{ method: string; params: any }> = []
  const ctx: any = {
    process: { env: { ND_OW_KIT_WATER: '0' } },
    OW_DEEP: true,
    known: { portal: null },
    knownWater: null,
    shaftWaterSeen: null,
    waterSearchView: '',
    waterMemoryTried: new Set(),
    state: { inventory, pos: { x: 100, y: 20, z: 100 }, health: 20, food: 20, dimension: 'overworld' },
    sit: { surface: false, night: false },
    died: false,
    strategyInterrupted: false,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    sense: async () => {},
    kitWaterHere: async () => false,
    surfaceShaftNear: () => false,
    deepWater: async (opts: any) => { deepWaterLegs = opts?.legs; return false },
    waterViaShaft: async () => false,
    gameClock: { now: () => 5000 },
    log: () => {},
    recoverGuard: async () => {},
    nightGuard: async () => {},
    waterSearchDirection: async () => null,
    walkAway: async () => {},
    toSurface: async () => { surfaced++; ctx.sit.surface = true; ctx.state.pos.y = 64; return true },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'bucket' && ctx.sit.surface) {
        inventory.bucket--
        inventory.water_bucket = 1
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.water = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(waterStage, ctx)
  await ctx.water()
  assert.equal(deepWaterLegs, 2, 'deepWater must be capped at 2 legs')
  assert.equal(surfaced, 1, 'must climb to surface after 2 empty underground water legs')
  assert.equal(inventory.water_bucket, 1, 'should collect abundant surface water')
})

// ============================================================================
// W5-3a: Fast DeepLavaPortal descent listen throttle & straight 24-bl. y=-54 drift
// ============================================================================

test('W5-3a: runDeepLava throttles listen:16 while descending above y=-30 and digs straight 24-block drifts at y=-54 (no 8x8 square!)', async () => {
  let time = 0
  let at = { x: 62, y: 44, z: 68 }
  let portal = false
  const calls: Array<{ method: string; params: any; yBefore: number }> = []
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => portal,
    water: () => true,
    prepare: async () => {},
    hear: true,
    act: async (method: string, params: any = {}) => {
      const yBefore = at.y
      calls.push({ method, params, yBefore })
      time += 1000
      if (method === 'observe') {
        // Place lava aquifer 40 blocks north of descent bottom at y=-54 (unreachable by an 8x8 square!).
        const blocks = at.y <= -54 && at.z <= 28
          ? [{ name: 'lava', nearest: { x: at.x, y: -54, z: at.z - 2 }, remembered: false }]
          : []
        return { status: 'done', detail: { blocks } }
      }
      if (method === 'portal') return { status: 'done', detail: { heard: [] } }
      if (method === 'dig_down') {
        at = { ...at, y: at.y - params.depth }
        return { status: 'done', detail: { steps: params.depth } }
      }
      if (method === 'tunnel') {
        const [dx, dz] = params.direction === 'east' ? [1, 0] : params.direction === 'west' ? [-1, 0] : params.direction === 'south' ? [0, 1] : [0, -1]
        at = { ...at, x: at.x + dx * params.length, z: at.z + dz * params.length }
        return { status: 'done', detail: { walked: params.length, dug: params.length * 2 } }
      }
      return { status: 'done', detail: {} }
    },
    cast: async () => {
      calls.push({ method: 'cast', params: {}, yBefore: at.y })
      portal = true
      return { status: 'done', detail: { built: true } }
    }
  }

  const res = await runDeepLava(port, 600)
  assert.equal(res, 'портал подтверждён', 'must reach deep lava 40+ blocks away and cast portal')
  const descentListens = calls.filter(c => c.method === 'portal' && c.params?.listen === 16 && c.yBefore > -30)
  const descentSteps = calls.filter(c => c.method === 'dig_down' && c.yBefore > -30)
  assert.ok(descentSteps.length >= 9, 'test should exercise full descent above y=-30')
  assert.ok(descentListens.length <= 4, `listen:16 above y=-30 should be throttled (every 3rd leg), got ${descentListens.length} for ${descentSteps.length} steps`)

  const deepTunnels = calls.filter(c => c.method === 'tunnel')
  assert.equal(deepTunnels.length, 2, `should reach lava 40 blocks north in 2 straight 24-block drifts, got ${deepTunnels.length}`)
  assert.ok(deepTunnels.every(c => c.params.direction === 'north' && c.params.length === 24),
    `must dig straight north 24-block drifts at y=-54 instead of 8x8 square, got ${JSON.stringify(deepTunnels)}`)
})

// ============================================================================
// W5-3b: spares(>= 250) smelts carried raw_iron -> iron_pickaxe & digStairs rotates on deepslate_gold_ore
// ============================================================================

test('W5-3b: kit.ts spares(300) smelts carried raw_iron>=3 with coal and crafts iron_pickaxe before deep descent (Slot 1)', async () => {
  const source = campaignTs()
  const sparesCode = declarationsOf(source, 'spares')
  const inventory: Record<string, number> = {
    raw_iron: 11, coal: 14, stone_pickaxe: 6, crafting_table: 1, stick: 4, cobblestone: 200
  }
  const sit = { pickLeft: 600, surface: false, night: false }
  const actions: string[] = []
  const ctx: any = {
    sit,
    died: false,
    strategyInterrupted: false,
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    dim: () => 'overworld',
    y: () => 44,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    planksFor: () => null,
    refresh: async () => {},
    sense: async () => {},
    log: () => {},
    lumber: async () => {},
    sticks: async () => {},
    smeltAll: async (_from: string, _into: string, opts: any) => {
      actions.push(`smelt:${opts.max}`)
      inventory.raw_iron -= opts.max
      inventory.iron_ingot = (inventory.iron_ingot || 0) + opts.max
    },
    craft: async (item: string) => {
      actions.push(`craft:${item}`)
      if (item === 'iron_pickaxe') {
        inventory.iron_ingot -= 3
        inventory.stick -= 2
        inventory.iron_pickaxe = 1
        return true
      }
      return false
    }
  }
  vm.runInNewContext(transformSync(sparesCode + '\nthis.spares = spares', { loader: 'ts' }).code, cjsContext(ctx))
  await ctx.spares(300)
  assert.deepEqual(actions, ['smelt:3', 'craft:iron_pickaxe'], 'must smelt 3 raw_iron and craft iron_pickaxe before deep descent')
  assert.equal(inventory.iron_pickaxe, 1)
})

test('W5-3b: digStairs honestly rotates 90 deg clockwise when hitting unmineable deepslate_gold_ore with stone_pickaxe', async () => {
  const world = new Map<string, string>()
  // Bot stands at (0, -20, 0), floor (0, -21, 0) = deepslate.
  world.set('0,-20,0', 'air')
  world.set('0,-19,0', 'air')
  world.set('0,-21,0', 'deepslate')
  // South step (+z = 1) is blocked by deepslate_gold_ore at (0, -21, 1)!
  world.set('0,-19,1', 'deepslate')
  world.set('0,-20,1', 'deepslate')
  world.set('0,-21,1', 'deepslate_gold_ore')
  world.set('0,-22,1', 'deepslate')
  // 90 deg clockwise from south ([0, 1]) is west ([-1, 0]) -> all mineable deepslate!
  world.set('-1,-19,0', 'deepslate')
  world.set('-1,-20,0', 'deepslate')
  world.set('-1,-21,0', 'deepslate')
  world.set('-1,-22,0', 'deepslate')

  const items = [
    { ...mcData.itemsByName.stone_pickaxe, type: mcData.itemsByName.stone_pickaxe.id, count: 1, slot: 36, durabilityUsed: 0 },
    { ...mcData.itemsByName.cobblestone, type: mcData.itemsByName.cobblestone.id, count: 64, slot: 37 }
  ]
  let aim: any = null
  const blockAt = (p: any) => {
    const pos = p.floored()
    const name = world.get(keyOf(pos)) || 'deepslate'
    const b = Block.fromStateId(mcData.blocksByName[name].defaultState, 0)
    b.position = pos
    b.light = 12
    b.skyLight = 0
    b.digTime = () => 0
    return b
  }
  const bot: any = {
    health: 20, food: 20, entities: {}, game: { dimension: 'overworld' }, time: { timeOfDay: 6000 },
    entity: { position: new Vec3(0.5, -20, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8, pitch: 0 },
    heldItem: items[0],
    inventory: { items: () => items, slots: Object.fromEntries(items.map(i => [i.slot, i])) },
    pathfinder: { setGoal: () => {} },
    blockAt,
    dig: async (b: any) => { world.set(keyOf(b.position), 'air') },
    equip: async (it: any) => { bot.heldItem = it },
    lookAt: async (p: any) => { aim = p },
    look: async () => {},
    clearControlStates: () => {},
    stopDigging: () => {},
    findBlocks: () => [],
    nearestEntity: () => null,
    setControlState (name: string, on: boolean) {
      if (name !== 'forward' || !on || !aim) return
      const x = Math.floor(aim.x), z = Math.floor(aim.z)
      let y = Math.floor(bot.entity.position.y)
      while ((world.get(`${x},${y - 1},${z}`) || 'deepslate') === 'air') y--
      bot.entity.position = new Vec3(x + 0.5, y, z + 0.5)
      bot.entity.onGround = true
    }
  }
  const session: any = { bot, mcData, cfg: { fairPlay: false }, journal: { state: {}, append: () => {} } }
  const r: any = await digStairs(session, { aborted: false, onAbort: [] }, {
    depth: 1, direction: 'south', nightWork: false, torchEvery: 0, maxFallHp: 0
  })
  assert.equal(r.stopped, undefined, `digStairs should rotate clockwise past deepslate_gold_ore, got: ${r.stopped}`)
  assert.equal(r.steps, 1)
  assert.equal(Math.floor(bot.entity.position.x), -1, 'must descend 1 step west after rotating 90 deg clockwise from south')
  assert.equal(Math.floor(bot.entity.position.y), -21)
})

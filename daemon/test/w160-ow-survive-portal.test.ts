'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import * as pathing from '../src/session/pathing'
import { campaignVm, campaignSocket, daemonReply } from './campaign-source'

const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)

// W160-1 (#694, s3@63..126m): wood stage with carried planks + crafting_table + sticks + 0 logs + 0 pickaxes
// crafts a pickaxe immediately instead of throwing "брёвен нет" and deadlocking OW for 63 minutes!
test('W160-1: wood stage with portal, carried crimson_planks and 0 logs/pickaxes crafts pickaxe instead of throwing', async () => {
  const state: any = {
    health: 20, food: 20, dimension: 'overworld',
    pos: { x: 10, y: 64, z: 10 },
    inventory: { crimson_planks: 100, acacia_planks: 4, stick: 7, crafting_table: 1, cobblestone: 2, stone_sword: 1 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: true, night: false, dusk: false, foes: 0, inWater: false }
  const crafted: string[] = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    known.portal = { x: 10, y: -54, z: 10 };
    module.exports = { runWood: () => stageRun('wood')() };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      if (method === 'craft' && params?.item) {
        crafted.push(params.item)
        state.inventory[params.item] = (state.inventory[params.item] || 0) + (params.count || 1)
      }
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.runWood()
  assert.ok(crafted.includes('wooden_pickaxe'), `must craft wooden_pickaxe from carried planks, crafted=${JSON.stringify(crafted)}`)
})

// W160-2 (s4@65..127m): MineBastionIron at y=-54 with lit portal stops early when pickLeft < 180 instead of burning all pickaxes
test('W160-2: iron stage at y=-54 with lit portal preserves pickaxes (<180 swings) instead of burning to 0 in deepslate', async () => {
  const state: any = {
    health: 20, food: 20, dimension: 'overworld',
    pos: { x: 423, y: -54, z: -33 },
    inventory: { stone_pickaxe: 1, crafting_table: 1, stick: 1, cobbled_deepslate: 120, water_bucket: 1, flint_and_steel: 1 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: false, night: false, dusk: false, foes: 0, inWater: false, pickLeft: 130, free: 20 }
  let tunnelCalls = 0
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    known.portal = { x: 423, y: -54, z: -33 };
    module.exports = { runIron: () => stageRun('iron')() };
  `, {
    env: { ND_OW_IRON_SNAKE: '1' },
    socket: campaignSocket(daemonReply(state, sit, (method) => {
      if (method === 'tunnel') tunnelCalls++
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.runIron()
  assert.equal(tunnelCalls, 0, `must NOT dig deepslate tunnels at y=-54 with pickLeft=130 (<180), got ${tunnelCalls}`)
})

// W160-3 (s1@36.3m): loopNight on night surface with active mobs seals with fast box BEFORE slow depth:3 enter
test('W160-3: loopNight on night surface with active foes tries fast shelter box before slow enter depth:3', async () => {
  const state: any = {
    health: 20, food: 14, dimension: 'overworld',
    pos: { x: 79, y: 70, z: -54 },
    inventory: { iron_pickaxe: 1, cobblestone: 64, shield: 1 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: true, night: true, dusk: false, foes: 3, inWater: false, armed: true, work: { sealed: false, walls: 0 } }
  const shelterModes: string[] = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    nightWorkStep = async () => null;
    module.exports = { loopNight };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      if (method === 'shelter') {
        shelterModes.push(`${params?.mode}:${params?.depth ?? ''}`)
        if (params?.mode === 'box') {
          sit.surface = false
          sit.work = { sealed: true, walls: 4, roof: true }
          return { sealed: true }
        }
      }
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.loopNight({ lastProgressAt: 0 })
  assert.equal(shelterModes[0], 'box:', `first night-surface shelter under 3 foes must be fast box, got ${JSON.stringify(shelterModes)}`)
  assert.ok(!shelterModes.some(m => m.startsWith('enter:3')), `must not run slow depth:3 hole when box sealed, got ${JSON.stringify(shelterModes)}`)
})

// W160-4 (s1@36.3m): boxAndDown on surface under >=2 foes when refuge returned unsealed pocket seals with fast box
test('W160-4: boxAndDown under >=2 surface foes with unsealed pocket seals via fast shelter box instead of slow depth:3', async () => {
  const state: any = {
    health: 16, food: 14, dimension: 'overworld',
    pos: { x: 79, y: 70, z: -54 },
    inventory: { iron_pickaxe: 1, cobblestone: 64 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: true, night: true, foes: 3, inWater: false, armed: true }
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    waterNear = async () => false;
    module.exports = { boxAndDown };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      calls.push({ m: method, p: params })
      if (method === 'refuge') return { stayed: true, how: 'pocket', code: 'NO_FOOD', hp: 16, box: { sealed: false } }
      if (method === 'shelter' && params?.mode === 'box') return { sealed: true }
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  const ok = await ctx.module.exports.boxAndDown('толпа 3 моба')
  assert.equal(ok, true)
  const shelters = calls.filter(c => c.m === 'shelter')
  assert.equal(shelters.length, 1)
  assert.equal(shelters[0].p?.mode, 'box', `must use fast shelter box, got ${JSON.stringify(shelters)}`)
})

// W160-5a (s2@60.6m): critical HP <= 3 clamps maxDropDown to SAFE_FALL (3 => max 2-block drop) and disables sprint/parkour
test('W160-5a: pathing updateMovements and refreshDrop at hp=2 clamp maxDropDown=3 and disable sprint & parkour', () => {
  const items = [{ name: 'water_bucket', type: registry.itemsByName.water_bucket.id, count: 1, slot: 40 }]
  const slots = Array(46).fill(null)
  slots[40] = items[0]
  const bot: any = {
    version: '1.21.11', registry, health: 2, food: 14, entities: {},
    game: { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 },
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, effects: {} },
    inventory: { items: () => items, slots }, _ndFallGuard: { barAt: 0 },
    blockAt (pos: any) {
      const p = pos.floored()
      const name = p.y < 64 ? 'stone' : 'air'
      const b = Block.fromStateId(registry.blocksByName[name].defaultState, 0)
      b.position = p
      return b
    },
    pathfinder: { movements: null as any, bestHarvestTool: () => null, isMoving: () => false, setMovements (m: any) { this.movements = m } }
  }
  const s: any = Object.assign({ bot, surfaceWalk: true, surfaceStrict: true, pathGoalY: null,
    bridgeWanted: false, sprintWanted: true, stuckCells: new Map() }, pathing)
  s.updateMovements(true)
  assert.equal(bot.pathfinder.movements.maxDropDown, 3, 'hp=2 must clamp maxDropDown to 3 (max 2-block step-down)')
  assert.equal(bot.pathfinder.movements.allowSprinting, false, 'hp=2 must disable sprinting')
  assert.equal(bot.pathfinder.movements.allowParkour, false, 'hp=2 must disable parkour')

  // Also verify dynamic drop from hp=20 -> hp=2 via refreshDrop
  bot.health = 20
  s.updateMovements(true)
  assert.ok(bot.pathfinder.movements.maxDropDown > 3)
  bot.health = 2
  s.refreshDrop()
  assert.equal(bot.pathfinder.movements.maxDropDown, 3, 'refreshDrop at hp=2 must clamp maxDropDown to 3')
  assert.equal(bot.pathfinder.movements.allowSprinting, false, 'refreshDrop at hp=2 must disable sprinting')
  assert.equal(bot.pathfinder.movements.allowParkour, false, 'refreshDrop at hp=2 must disable parkour')
})

// W160-5b (s2@60.6m): walkAway at hp=2 passes sprint:false, sprintJump:false, descent:false to goto
test('W160-5b: walkAway at hp=2 disables sprint, sprintJump, and descent on goto', async () => {
  const state: any = {
    health: 2, food: 14, dimension: 'overworld',
    pos: { x: -68, y: 47, z: 120 },
    inventory: { iron_pickaxe: 1 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: true, night: false, foes: 0, inWater: false }
  const gotoParams: any[] = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { walkAway };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      if (method === 'goto') gotoParams.push(params)
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.walkAway(32)
  assert.equal(gotoParams.length, 1)
  assert.equal(gotoParams[0].sprint, false)
  assert.equal(gotoParams[0].sprintJump, false)
  assert.equal(gotoParams[0].descent, false)
})

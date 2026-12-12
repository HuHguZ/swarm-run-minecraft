import { campaignSocket, campaignVm, rpcDone } from './campaign-source'
import { campaign } from './campaign-fixture'
import test = require('node:test')
import assert = require('node:assert/strict')
import { withClockFixture } from './clock-fixture'

// Выход из Ада без записи «портал (ад)» (вход прерван тактикой — s1-post08 06.10): идти к x/8, z/8 портала верхнего мира.
function exitFixture() {
  const state = { health: 20, food: 20, dimension: 'the_nether', pos: { x: 106, y: 69, z: -151 },
    armor: {}, potions: {}, inventory: { ender_eye: 10, cooked_beef: 12 } as Record<string, number> }
  const requests: Array<{ method: string; params: Record<string, any> }> = []
  const socket = campaignSocket((method, params) => {
    requests.push({ method, params })
    return rpcDone(method === 'situation' ? { surface: false, foes: 0 } : {}, state)
  })
  const context = campaignVm(`
    state = fixtureState; sit = { surface: false, foes: 0 };
    known.portal = { x: 236, y: 68, z: 170, dimension: 'overworld' };
    known.netherPortal = null;
    module.exports = { leave: returnFromNether };
  `, { socket, env: { ND_NE_ROUTE: '1' }, wrap: withClockFixture, globals: { AbortController, fixtureState: state } })
  return { context, requests }
}

test('leaving the Nether without a recorded arrival portal routes to the overworld portal divided by eight', async () => {
  const { context, requests } = exitFixture()
  await context.module.exports.leave()
  const route = requests.find(r => r.method === 'ne_route')
  assert.ok(route, 'a route toward the linked portal is attempted before portal enter')
  assert.equal(route!.params.x, 30)
  assert.equal(route!.params.z, 21)
  const portal = requests.findIndex(r => r.method === 'portal')
  assert.ok(portal === -1 || requests.findIndex(r => r.method === 'ne_route') < portal, 'portal enter only after the route')
})

test('W122/s12: try another safe staircase at a ledge 42 blocks above home before a shaft or surface detour', async () => {
  const state = { health: 20, food: 8, dimension: 'the_nether', pos: { x: 47, y: 96, z: 1 },
    inventory: { stone_pickaxe: 1, netherrack: 64 } }
  const stairs = [], moves = [], logs = []
  const c = campaign(state, { free: 24 }, (method, p) => {
    if (method === 'dig_down') {
      stairs.push(p)
      if (state.pos.y === 96 && p.direction !== 'east') {
        return { steps: 0, ledge: { direction: p.direction || 'south' }, stopped: 'под ступенькой пусто' }
      }
      const { x, y, z } = state.pos
      const dx = p.direction === 'west' ? -1 : p.direction === 'east' ? 1 : 0
      const dz = p.direction === 'north' ? -1 : p.direction === 'south' ? 1 : 0
      state.pos = { x: x + dx * p.depth, y: y - p.depth, z: z + dz * p.depth }
      return { steps: p.depth }
    }
    if (method === 'tunnel' || method === 'goto') {
      moves.push({ method, y: state.pos.y })
      if (method === 'goto') state.pos = { x: 39, y: 54, z: 6 }
    }
    if (method === 'portal') state.dimension = 'overworld'
    return {}
  }, { logs })
  c.known.netherPortal = { x: 39, y: 54, z: 6 }
  assert.equal(await c.returnFromNether(), true)
  assert.ok(logs.some(line => line.includes('домой 43 бл.')), 'include the known height in the quoted distance')
  assert.ok(stairs.some(s => s.direction === 'east'), 'try the supported side of the ledge')
  assert.ok(stairs.every(s => s.mode === 'stairs' && s.maxFallHp === 0))
  assert.ok(moves.every(m => m.method !== 'tunnel' && m.y <= 66), JSON.stringify(moves))
})

test('a tactical interruption above home yields before any second descent or portal attempt', async () => {
  const state = { health: 20, food: 8, dimension: 'the_nether', pos: { x: 47, y: 96, z: 1 },
    inventory: { stone_pickaxe: 1, netherrack: 64 } }
  const moves = []
  const c = campaign(state, { free: 24 }, method => {
    if (['dig_down', 'tunnel', 'portal', 'goto'].includes(method)) {
      moves.push(method)
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', state, events: [], detail: { ledge: {} } } }
    }
    return {}
  })
  c.known.netherPortal = { x: 39, y: 54, z: 6 }
  assert.equal(await c.returnFromNether(), false)
  assert.deepEqual(moves, ['dig_down'])
})

test('W125/s17: with no pick or drops the bot can still retrace its own route for supplies', async () => {
  const state = { health: 20, food: 20, dimension: 'the_nether', pos: { x: -7, y: 73, z: 84 },
    inventory: { stick: 1, oak_planks: 1, basalt: 175, cobblestone: 64, bread: 16 } }
  const home = { x: 7, y: 87, z: 12 }
  const moves: string[] = []
  const c = campaign(state, { free: 16 }, (method, params) => {
    if (method === 'fortress') {
      moves.push(params.mode)
      state.pos = { ...home }
      return { ok: true, far: 0 }
    }
    if (method === 'goto' || method === 'nether_tunnel') moves.push(method)
    if (method === 'portal') {
      moves.push(params.mode)
      state.dimension = 'overworld'
    }
    return {}
  }, { env: { ND_BLZ_RETRACE: '1' } })
  c.hooks({ ensurePick: async () => false })
  c.known.netherPortal = home
  assert.equal(await c.returnFromNether(), true)
  assert.deepEqual(moves, ['retrace', 'enter'])
})

test('a later campaign turn retraces the recorded portal route with eyes after an interrupted blaze fight', async () => {
  const state = { health: 20, food: 20, dimension: 'the_nether', pos: { x: 74, y: 80, z: -190 },
    armor: {}, inventory: { ender_eye: 11, ender_pearl: 2, blaze_powder: 1, blaze_rod: 4 } }
  const methods: string[] = []
  const socket = campaignSocket((method, params) => {
    methods.push(method)
    if (method === 'craft') {
      assert.equal(params.item, 'ender_eye')
      assert.equal(params.count, 1)
      state.inventory.ender_eye++
      state.inventory.ender_pearl--
      state.inventory.blaze_powder--
      return rpcDone({ crafted: 1 }, state)
    }
    if (method === 'fortress') {
      assert.equal(params.mode, 'retrace')
      if (methods.filter(m => m === 'fortress').length === 1) {
        state.pos = { x: 95, y: 80, z: -195 }
        return rpcDone({ ok: false, far0: 203, far: 216, legs: 3, followed: 28, remaining: 180 }, state)
      }
      state.pos = { x: 2, y: 84, z: 1 }
      return rpcDone({ ok: true, far0: 203, far: 1, legs: 22 }, state)
    }
    if (method === 'flee') { assert.equal(params.portalTrail, true); assert.equal(params.frameEyes, 12) }
    if (method === 'portal') state.dimension = 'overworld'
    return rpcDone(method === 'situation' ? { surface: false, foes: 2, fight: { order: [{ name: 'blaze' }] } } : {}, state)
  })
  const c = campaignVm(`
    state = fixtureState; sit = { surface: false, foes: 2, fight: { order: [{ name: 'blaze' }] } };
    known.netherPortal = { x: 2, y: 84, z: 0, dimension: 'the_nether' };
    module.exports = { leave: returnFromNether };
  `, { socket, env: { ND_BLZ_RETRACE: '1' }, wrap: withClockFixture, globals: { AbortController, fixtureState: state } })
  assert.equal(await c.module.exports.leave(), true)
  assert.equal(methods.filter(m => m === 'fortress').length, 2, 'the second slice follows a proven trail even when the bend first led farther away')
  assert.ok(methods.indexOf('fortress') >= 0 && methods.indexOf('fortress') < methods.indexOf('portal'))
  assert.equal(methods.includes('nether_tunnel'), false)
  assert.equal(state.dimension, 'overworld')
  assert.equal(state.inventory.ender_eye, 12)
  assert.equal(state.inventory.ender_pearl, 1)
  assert.ok(methods.indexOf('flee') >= 0 && methods.indexOf('flee') < methods.indexOf('craft'), 'leave the line of fire before crafting')
  assert.ok(methods.indexOf('craft') < methods.indexOf('fortress'))
})

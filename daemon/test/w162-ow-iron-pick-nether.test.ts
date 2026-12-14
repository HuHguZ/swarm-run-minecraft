'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'

import { campaignVm, campaignTs, campaignSocket, rpcDone } from './campaign-source'
import { declarationsOf } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// Wave 162 OW: Preserve sole iron_pickaxe for Nether bastion gold (W160 slot-2)
// ============================================================================

function makeNightSocket (stateObj: any) {
  return campaignSocket((method: string) => {
    if (method === 'observe') return rpcDone({ blocks: [] }, stateObj)
    if (method === 'mine_seen') return rpcDone({ spots: [] }, stateObj)
    return rpcDone({}, stateObj)
  })
}

test('W162-1: nightWorkStep does NOT burn sole iron_pickaxe on blind stone tunnels when no stone pickaxe can be crafted (W160 slot-2)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const st = {
    dimension: 'overworld',
    playPolicy: { mode: 'speedrun' },
    health: 20,
    food: 20,
    pos: { x: 56, y: 16, z: -66 },
    armor: {},
    tactics: { threatLevel: 0 },
    inventory: {
      iron_pickaxe: 1,
      bucket: 1,
      flint_and_steel: 1,
      shield: 1,
      cooked_mutton: 4,
      cobblestone: 150,
      crafting_table: 1,
      stick: 1
    }
  }
  const ctx = campaignVm(`
    state = testState;
    sit = {
      surface: false,
      night: true,
      inWater: false,
      foes: 0,
      buried: false,
      pickLeft: 250,
      picks: [{ name: 'iron_pickaxe', left: 250 }],
      work: { sealed: true, walls: 4, roof: true, floor: true, block: 12 }
    };
    died = false;
    known.portal = null;
    known.lava = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'observe') return { status: 'done', detail: { blocks: [] } };
      return { status: 'done', detail: {} };
    };
    spares = async (n) => { testCalls.push({ m: 'spares', p: { n } }); };
    module.exports = { nightWorkStep };
  `, {
    env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1', ND_OW_HEAR: '0' },
    socket: makeNightSocket(st),
    globals: { testCalls: calls, testState: st }
  })

  await ctx.module.exports.nightWorkStep()
  const dugRock = calls.filter(c => c.m === 'tunnel' || c.m === 'dig_down')
  assert.equal(dugRock.length, 0,
    `must NOT dig blind stone tunnels with sole iron_pickaxe when no stone pickaxe can be crafted, got: ${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'spares'), false,
    'must NOT schedule no-op spares when stick < 2 and no planks/logs are carried')
  assert.ok(calls.some(c => c.m === 'wait'),
    `expected nightWorkStep to finish cleanly with wait after skipping blind digging, got: ${JSON.stringify(calls)}`)
})

test('W162-2: nightWorkStep crafts a replacement stone_pickaxe via spares(48) BEFORE touching iron_pickaxe when cobble + sticks exist', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const st = {
    dimension: 'overworld',
    playPolicy: { mode: 'speedrun' },
    health: 20,
    food: 20,
    pos: { x: 56, y: 16, z: -66 },
    armor: {},
    tactics: { threatLevel: 0 },
    inventory: {
      iron_pickaxe: 1,
      stone_pickaxe: 1,
      bucket: 1,
      flint_and_steel: 1,
      cobblestone: 32,
      crafting_table: 1,
      stick: 4
    }
  }
  const ctx = campaignVm(`
    state = testState;
    sit = {
      surface: false,
      night: true,
      inWater: false,
      foes: 0,
      buried: false,
      pickLeft: 260,
      picks: [{ name: 'iron_pickaxe', left: 250 }, { name: 'stone_pickaxe', left: 10 }],
      work: { sealed: true, walls: 4, roof: true, floor: true, block: 12 }
    };
    died = false;
    known.portal = null;
    known.lava = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'observe') return { status: 'done', detail: { blocks: [] } };
      return { status: 'done', detail: {} };
    };
    spares = async (n) => {
      testCalls.push({ m: 'spares', p: { n } });
      state.inventory.stone_pickaxe += 1;
      state.inventory.cobblestone -= 3;
      state.inventory.stick -= 2;
      sit.picks.push({ name: 'stone_pickaxe', left: 131 });
      sit.pickLeft += 131;
    };
    module.exports = { nightWorkStep };
  `, {
    env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1', ND_OW_HEAR: '0' },
    socket: makeNightSocket(st),
    globals: { testCalls: calls, testState: st }
  })

  await ctx.module.exports.nightWorkStep()
  const nonObs = calls.filter(c => c.m !== 'observe')
  assert.equal(nonObs[0]?.m, 'spares',
    `must prioritize spares(48) before tunnel/dig_down when only 10 expendable stone swings remain, got: ${JSON.stringify(calls)}`)
  assert.equal(nonObs[0]?.p?.n, 48)
})

test('W162-3: nightWorkStep still digs when carrying a spare second iron_pickaxe (reserves only 1 iron pick)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const st = {
    dimension: 'overworld',
    playPolicy: { mode: 'speedrun' },
    health: 20,
    food: 20,
    pos: { x: 56, y: 16, z: -66 },
    armor: {},
    tactics: { threatLevel: 0 },
    inventory: {
      iron_pickaxe: 2,
      bucket: 1,
      flint_and_steel: 1,
      cobblestone: 32,
      crafting_table: 1,
      stick: 1
    }
  }
  const ctx = campaignVm(`
    state = testState;
    sit = {
      surface: false,
      night: true,
      inWater: false,
      foes: 0,
      buried: false,
      pickLeft: 500,
      picks: [{ name: 'iron_pickaxe', left: 250 }, { name: 'iron_pickaxe', left: 250 }],
      work: { sealed: true, walls: 4, roof: true, floor: true, block: 12 }
    };
    died = false;
    known.portal = null;
    known.lava = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'observe') return { status: 'done', detail: { blocks: [] } };
      if (m === 'tunnel') {
        state.pos.z -= 16;
        return { status: 'done', detail: { dug: 32 } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { nightWorkStep };
  `, {
    env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1', ND_OW_HEAR: '0' },
    socket: makeNightSocket(st),
    globals: { testCalls: calls, testState: st }
  })

  await ctx.module.exports.nightWorkStep()
  assert.ok(calls.some(c => c.m === 'tunnel'),
    `with 2 iron_pickaxes (250 expendable swings above 1-pick reserve), nightWorkStep must still dig tunnels, got: ${JSON.stringify(calls)}`)
})

test('W162-4: kit.ts spares(300) stocks 2 stone_pickaxes (262 expendable swings) from bag when carrying iron_pickaxe before deep descent', async () => {
  const inventory: Record<string, number> = {
    iron_pickaxe: 1,
    stone_pickaxe: 1,
    crafting_table: 1,
    cobblestone: 64,
    stick: 4,
    oak_log: 3
  }
  const picks = [
    { name: 'iron_pickaxe', left: 250 },
    { name: 'stone_pickaxe', left: 131 }
  ]
  const sit = { pickLeft: 381, picks, surface: true, night: false, foes: 0 }
  const crafted: Array<{ name: string; count: number }> = []
  const have = (key: any) => Object.entries(inventory).reduce(
    (n, [k, v]) => n + ((typeof key === 'string' ? k === key : key.test(k)) ? v : 0), 0)
  const ctx: any = cjsContext({
    have,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    LOGS: /_log$/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    dim: () => 'overworld',
    y: () => 64,
    sit,
    died: false,
    strategyInterrupted: false,
    refresh: async () => {},
    sense: async () => {},
    log: () => {},
    sticks: async (want: number) => {
      while (inventory.stick < want && inventory.oak_log > 0) {
        inventory.oak_log -= 1
        inventory.stick += 8
      }
    },
    craft: async (name: string, count = 1) => {
      crafted.push({ name, count })
      if (name === 'stone_pickaxe') {
        inventory.stone_pickaxe += count
        inventory.cobblestone -= 3 * count
        inventory.stick -= 2 * count
        for (let i = 0; i < count; i++) picks.push({ name: 'stone_pickaxe', left: 131 })
        sit.pickLeft += 131 * count
        return true
      }
      return false
    }
  })

  vm.runInNewContext(transformSync(declarationsOf(campaignTs(), 'spares'), { loader: 'ts' }).code, ctx)
  await ctx.spares(300)

  assert.equal(crafted.length, 1, `expected 1 stone_pickaxe craft call from bag, got: ${JSON.stringify(crafted)}`)
  assert.deepEqual(crafted[0], { name: 'stone_pickaxe', count: 1 })
  assert.equal(inventory.stone_pickaxe, 2, 'must have 2 stone_pickaxes (262 expendable swings) before deep descent')
})

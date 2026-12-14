'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'

import { campaignVm } from './campaign-source'

// ============================================================================
// Wave 165 OW:
//   W165-1: ensurePreNetherKit stocks 3-4 stone_pickaxes from carried stone+wood
//           before Nether entry while preserving >= 4 planks-equiv wood (W164 s1)
//   W165-2: loopNight night deep-lava cast runs ensurePreNetherKit before
//           enterNether so S4-style night portals also stock 3-4 stone_pickaxes
//   W165-3: ensureTable & craft(tableBack:false) refuse crafting_table mining
//           under fire / unarmored Nether damage (W164 s4@61.1m), while safe
//           recovery still works normally
//   W165-4: actions/craft.ts reclaimTable refuses breaking/collecting table
//           under visible Nether hostile (no gold) or active attacker
// ============================================================================

test('W165-1: ensurePreNetherKit stocks up to 4 stone_pickaxes from carried stone + wood while keeping >= 4 planks-equiv wood (W164 s1)', async () => {
  const crafted: Array<{ item: string; count: number }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 28, y: 63, z: 15 },
      armor: { head: 'golden_helmet' },
      offHand: { item: 'shield', durability: 100 },
      tactics: { threatLevel: 0 },
      inventory: {
        iron_pickaxe: 1,
        stone_pickaxe: 1,
        wooden_pickaxe: 1,
        stripped_oak_log: 4,
        oak_planks: 5,
        cobblestone: 87,
        crafting_table: 1,
        stick: 2
      }
    };
    sit = { surface: true, night: false, inWater: false, foes: 0, buried: false, pickLeft: 440 };
    died = false;
    known.portal = { x: 23, y: 64, z: 13 };
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    unclutter = async () => {};
    act = async (m, p) => {
      if (m === 'craft') {
        const cnt = p.count || 1;
        testCrafted.push({ item: p.item, count: cnt });
        if (p.item === 'oak_planks') {
          const logs = Math.ceil(cnt / 4);
          state.inventory.stripped_oak_log -= logs;
          state.inventory.oak_planks += logs * 4;
        } else if (p.item === 'stick') {
          const batches = Math.ceil(cnt / 4);
          state.inventory.oak_planks -= batches * 2;
          state.inventory.stick += batches * 4;
        } else if (p.item === 'stone_pickaxe') {
          state.inventory.cobblestone -= 3 * cnt;
          state.inventory.stick -= 2 * cnt;
          state.inventory.stone_pickaxe += cnt;
        }
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { ensurePreNetherKit, getInv: () => state.inventory };
  `, {
    globals: { testCrafted: crafted }
  })

  await ctx.module.exports.ensurePreNetherKit()
  const inv = ctx.module.exports.getInv()
  assert.equal(inv.stone_pickaxe, 4,
    `must craft up to 4 stone_pickaxes from carried cobble+wood before Nether, got ${inv.stone_pickaxe} (crafted=${JSON.stringify(crafted)})`)
  const woodLeft = (inv.oak_planks || 0) + 4 * (inv.stripped_oak_log || 0)
  assert.ok(woodLeft >= 4, `must keep >= 4 planks-equiv of wood for Nether, left=${woodLeft}`)
})

test('W165-2: loopNight night deep-lava cast calls ensurePreNetherKit before enterNether (W164 s4)', async () => {
  const order: string[] = []
  const ctx2 = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 222, y: -54, z: -394 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: {
        water_bucket: 1,
        flint_and_steel: 1,
        iron_pickaxe: 1,
        stone_pickaxe: 1,
        cobbled_deepslate: 200,
        oak_log: 3,
        crafting_table: 1,
        cooked_beef: 4
      }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false, tod: 14000, pickLeft: 381 };
    died = false;
    known.portal = null;
    known.lava = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    enterNether = async () => { testOrder.push('enterNether'); };
    nightWorkStep = async () => ({ progress: false });
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { runNight: () => loopNight({ lastProgressAt: 0 }), setPortal: (p) => { known.portal = p; } };
  `, {
    env: { ND_OW_NIGHT_KIT: '1', ND_OW_NIGHT_DEEP: '1', ND_NIGHT_HOLD: '1', ND_OW_NIGHT_LOOK: '0' },
    require: (id: string) => {
      if (id.includes('deep-lava')) {
        return {
          runDeepLava: async () => {
            ctx2.module.exports.setPortal({ x: 222, y: -54, z: -394 })
            order.push('cast')
            return 'портал подтверждён'
          }
        }
      }
      if (id.endsWith('/kit')) {
        return {
          spares: async () => {},
          sticks: async () => {},
          craft: async () => true,
          ensurePreNetherKit: async () => { order.push('ensurePreNetherKit') }
        }
      }
      return undefined
    },
    globals: { testOrder: order }
  })

  await ctx2.module.exports.runNight()
  assert.deepEqual(order, ['cast', 'ensurePreNetherKit', 'enterNether'],
    `night deep cast must call ensurePreNetherKit before enterNether, got: ${JSON.stringify(order)}`)
})

test('W165-3: ensureTable and craft(tableBack:false) skip mining crafting_table under unarmored Nether fire (W164 s4@61.1m)', async () => {
  const dangerCalls: Array<{ m: string; p: any }> = []
  const ctxDanger = campaignVm(`
    state = {
      dimension: 'the_nether',
      playPolicy: { mode: 'speedrun' },
      health: 16,
      food: 14,
      pos: { x: 6, y: 55, z: -38 },
      armor: {},
      tactics: { threatLevel: 1 },
      inventory: { cobbled_deepslate: 336, stick: 2 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, onFire: false, foes: 1, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    unclutter = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'craft') return { status: 'done', detail: { tableBack: false, note: 'crafting_table@6,55,-37' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { ensureTable, craft };
  `, {
    env: { ND_BAST_TABLE_BACK: '1' },
    globals: { testCalls: dangerCalls }
  })

  await ctxDanger.module.exports.ensureTable()
  assert.equal(dangerCalls.some(c => c.m === 'mine' && c.p?.block === 'crafting_table'), false,
    `ensureTable must NOT mine crafting_table under Nether Piglin attack, got: ${JSON.stringify(dangerCalls)}`)
  assert.equal(dangerCalls.some(c => c.m === 'craft' && c.p?.ownTableBack), false,
    `ensureTable must NOT walk back to ownTableBack under attack, got: ${JSON.stringify(dangerCalls)}`)

  dangerCalls.length = 0
  await ctxDanger.module.exports.craft('stick', 4)
  assert.equal(dangerCalls.some(c => c.m === 'goto' || c.m === 'mine' || c.p?.ownTableBack), false,
    `craft(tableBack:false) must NOT chase/mine dropped crafting_table under attack, got: ${JSON.stringify(dangerCalls)}`)

  // Safe Overworld recovery still works!
  const safeCalls: Array<{ m: string; p: any }> = []
  const ctxSafe = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 10, y: 64, z: 10 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: {}
    };
    sit = { surface: true, night: false, inWater: false, inLava: false, onFire: false, foes: 0, buried: false };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'mine' && p.block === 'crafting_table') state.inventory.crafting_table = 1;
      return { status: 'done', detail: {} };
    };
    module.exports = { ensureTable };
  `, {
    globals: { testCalls: safeCalls }
  })
  const okSafe = await ctxSafe.module.exports.ensureTable()
  assert.equal(okSafe, true)
  assert.ok(safeCalls.some(c => c.m === 'mine' && c.p?.block === 'crafting_table'),
    'safe Overworld ensureTable must still recover nearby crafting_table')
})

test('W165-4: actions/craft.ts reclaimTable refuses breaking table when visible Piglin is near in Nether without gold armor', async () => {
  const file = path.resolve(__dirname, '../src/actions/craft.ts')
  const local = createRequire(file)

  let digCalled = 0
  let hostilePresent = true
  const tablePos = new Vec3(6, 55, -37)

  const overrides = new Map<string, any>([
    [local.resolve('./place'), {
      ...local('./place'),
      isOwnBlock: () => true,
      forgetOwnBlock: () => {}
    }],
    [local.resolve('../combat/foes'), {
      liveAttacker: () => null,
      nearestHostile: (_bot: any, radius: number) => hostilePresent && radius >= 12 ? { name: 'piglin', position: new Vec3(14, 55, -37) } : null
    }],
    [local.resolve('../armor'), {
      readWorn: () => ({ head: null, torso: null, legs: null, feet: null })
    }],
    [local.resolve('../pick'), {
      aim: () => ({ x: 14, y: 56, z: -37 })
    }],
    [local.resolve('../movement'), {
      ...local('../movement'),
      sleep: async () => {}
    }]
  ])

  const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node20' }).code
  const mod = { exports: {} as any }
  vm.runInThisContext((require('node:module') as typeof import('node:module')).wrap(code), { filename: file })(
    mod.exports,
    (id: string) => overrides.get(local.resolve(id)) ?? local(id),
    mod,
    file,
    path.dirname(file)
  )

  const invItems: any[] = []
  const bot: any = {
    version: '1.21.11',
    health: 16,
    game: { dimension: 'minecraft:the_nether' },
    entity: { position: new Vec3(6.5, 55, -38.5) },
    entities: {},
    currentWindow: null,
    heldItem: null,
    inventory: { items: () => invItems },
    blockAt: (p: any) => p.equals(tablePos) ? { name: 'crafting_table', position: tablePos } : { name: 'air', position: p },
    canDigBlock: () => true,
    dig: async () => { digCalled++; invItems.push({ name: 'crafting_table', count: 1 }) },
    equip: async () => {},
    unequip: async () => {},
    pathfinder: { setGoal: () => {} }
  }
  const session: any = { bot, tactics: { last: { threatLevel: 1 } } }
  const ctl: any = { aborted: false }

  const resThreat = await mod.exports.reclaimTable(session, ctl, { position: tablePos })
  assert.equal(digCalled, 0, 'must NOT break crafting_table when visible Piglin is within 16 bl. in Nether without gold')
  assert.equal(resThreat?.kept, false)
  assert.match(String(resThreat?.note || ''), /под огнём|угроз/i)

  // When clear of hostiles, reclaimTable digs normally
  hostilePresent = false
  bot.health = 20
  session.tactics.last.threatLevel = 0
  await mod.exports.reclaimTable(session, ctl, { position: tablePos })
  assert.equal(digCalled, 1, 'when safe (no visible hostiles), reclaimTable must dig table normally')
})

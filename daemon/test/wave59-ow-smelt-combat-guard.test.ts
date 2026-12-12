'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs, campaignVm } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W59-1 (P0 — w58-l25-ne-run slot-3@19.1m):
//       cook() NEVER runs smelt under fire, lava, foes, threatLevel>=1,
//       or in Nether when carrying >=4 cooked food, low hp (<12), or exposed!
// ============================================================================

test('W59-1: cook() refuses smelting under fire/foes/threat or in Nether with cooked food / low hp / exposed', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'cook')
  const smelts: Array<{ from: string; into: string }> = []
  const inv: Record<string, number> = { porkchop: 2, cooked_mutton: 9, oak_planks: 8, cobblestone: 32 }
  const ctx: any = cjsContext({
    OW_DEEP: false,
    RAW: /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/,
    FOOD: /^(cooked_|bread|apple|baked_potato)/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    ROUTE_COOKED_HUNGER: { cooked_porkchop: 8 },
    routeCookedHunger: () => 54,
    known: {},
    state: { dimension: 'the_nether', health: 3, food: 17, inventory: inv, tactics: { threatLevel: 2 } },
    sit: { foes: 2, onFire: false, inLava: false, work: { sealed: false } },
    dim: () => ctx.state.dimension,
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    log: () => {},
    refresh: async () => {},
    sense: async () => {},
    furnaceBack: async () => {},
    act: async () => ({ status: 'done' }),
    smeltAll: async (from: string, into: string) => { smelts.push({ from, into }) }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.cook = cook;`, ctx)

  // Exact slot-3 scenario: Nether fortress, hp=3, foes=2, threatLevel=2, cooked_mutton=9 -> MUST refuse!
  await ctx.cook()
  assert.equal(smelts.length, 0, 'must NOT smelt porkchop under Blaze threat at hp=3')

  // Calm Nether, full HP, sealed, but ALREADY carrying 9 cooked_mutton (>=4) -> MUST refuse!
  ctx.state.health = 20
  ctx.state.tactics.threatLevel = 0
  ctx.sit.foes = 0
  ctx.sit.work.sealed = true
  await ctx.cook()
  assert.equal(smelts.length, 0, 'must NOT smelt in Nether when already carrying >=4 cooked food')

  // Calm Nether, full HP, 0 cooked food, but exposed (!sealed) -> MUST refuse!
  inv.cooked_mutton = 0
  ctx.sit.work.sealed = false
  await ctx.cook()
  assert.equal(smelts.length, 0, 'must NOT smelt in open Nether when work.sealed === false')

  // Overworld on fire -> MUST refuse!
  ctx.state.dimension = 'overworld'
  ctx.sit.onFire = true
  await ctx.cook()
  assert.equal(smelts.length, 0, 'must NOT smelt while on fire in Overworld')

  // Calm Overworld -> ALLOWED to cook!
  ctx.sit.onFire = false
  await ctx.cook()
  assert.equal(smelts.length, 1)
  assert.equal(smelts[0].into, 'cooked_porkchop')
})

// ============================================================================
// W59-2: smeltAll() checks safety before smelting AND breaks immediately on
//        TACTICAL / interrupted without retrying smelt a 2nd time under fire!
// ============================================================================

test('W130/s5: тесный рюкзак сохраняет лишнюю деревянную кирку до плавки железа', async () => {
  const calls: any[] = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 20, pos: { x: 181, y: 63, z: 42 },
      inventory: { furnace: 1, raw_iron: 2, wooden_pickaxe: 1, stone_pickaxe: 2, stick: 2 } };
    sit = { foes: 0, onFire: false, inLava: false, free: 2 };
    died = false; strategyInterrupted = false;
    refresh = sense = async () => {};
    log = () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'pack' && p.also.includes('wooden_pickaxe:0')) delete state.inventory.wooden_pickaxe;
      if (m === 'smelt') {
        delete state.inventory.wooden_pickaxe;
        state.inventory.raw_iron--; state.inventory.iron_ingot = 1;
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { smeltAll };
  `, { globals: { testCalls: calls } })
  await ctx.module.exports.smeltAll('raw_iron', 'iron_ingot')
  assert.ok(calls.some(c => c.m === 'pack'))
  assert.deepEqual(calls.filter(c => c.m === 'smelt').map(c => [c.p.fuel, c.p.count]), [['wooden_pickaxe', 1]])
})

test('W59-2: smeltAll() refuses unsafe smelt and breaks immediately on TACTICAL interrupt without retry', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 90, y: 62, z: 21 },
      tactics: { threatLevel: 0 },
      inventory: { porkchop: 2, oak_planks: 8, furnace: 1 }
    };
    sit = { foes: 0, onFire: false, inLava: false, free: 20 };
    died = false;
    strategyInterrupted = false;
    refresh = async () => {};
    sense = async () => {};
    log = () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'smelt') return { status: 'interrupted', code: 'TACTICAL', error: 'inventory window closed during click' };
      return { status: 'done', detail: {} };
    };
    module.exports = {
      smeltAll,
      setUnsafe: (hp, foes, fire) => { state.health = hp; sit.foes = foes; sit.onFire = fire; }
    };
  `, { globals: { testCalls: calls } })

  // Unsafe (foes=1 or onFire=true or Nether hp=8) -> 0 smelt calls!
  ctx.module.exports.setUnsafe(20, 1, false)
  await ctx.module.exports.smeltAll('porkchop', 'cooked_porkchop', { max: 2 })
  assert.equal(calls.filter(c => c.m === 'smelt').length, 0, 'must NOT call smelt when foes > 0')

  ctx.module.exports.setUnsafe(8, 0, false)
  await ctx.module.exports.smeltAll('porkchop', 'cooked_porkchop', { max: 2 })
  assert.equal(calls.filter(c => c.m === 'smelt').length, 0, 'must NOT call smelt in Nether when hp < 12')

  // Calm start, but smelt interrupted by TACTICAL -> must break after 1 call, NEVER retry a 2nd time!
  ctx.module.exports.setUnsafe(20, 0, false)
  await ctx.module.exports.smeltAll('porkchop', 'cooked_porkchop', { max: 2 })
  assert.equal(calls.filter(c => c.m === 'smelt').length, 1, 'smeltAll must break immediately on TACTICAL without 2nd smelt retry')
})

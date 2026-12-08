'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs, campaignVm } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W55-1 (P0 #1 — w53-l25-ne-run slot-1@29m):
//       unclutter() NEVER calls pack(tidy) while on fire, in lava, hp < 12,
//       or foes > 0; loopSelect immediately calls escape_fire when sit.onFire!
// ============================================================================

test('W55-1a: unclutter() refuses pack(tidy) when onFire, inLava, hp<12, or foes>0, and allows calm tidy', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'unclutter')
  const calls: Array<{ method: string; params: any }> = []
  const ctx: any = cjsContext({
    died: false,
    state: { health: 4, inventory: {} },
    sit: { free: 2, inLava: false, onFire: true, foes: 0 },
    dim: () => 'the_nether',
    have: () => 0,
    sense: async () => {},
    act: async (method: string, params: any = {}) => { calls.push({ method, params }); return { status: 'done' } }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.unclutter = unclutter;`, ctx)

  // On fire at hp=4 -> must NOT call pack(tidy)
  await ctx.unclutter()
  assert.equal(calls.length, 0, 'must NOT call pack(tidy) while on fire at hp=4')

  // Low HP (<12) without fire -> must NOT call pack(tidy)
  ctx.sit.onFire = false
  ctx.state.health = 11
  await ctx.unclutter()
  assert.equal(calls.length, 0, 'must NOT call pack(tidy) when hp<12')

  // Active foes (>0) at full HP -> must NOT call pack(tidy)
  ctx.state.health = 20
  ctx.sit.foes = 1
  await ctx.unclutter()
  assert.equal(calls.length, 0, 'must NOT call pack(tidy) when foes>0')

  // Calm & healthy with free < 8 -> runs pack(tidy)
  ctx.sit.foes = 0
  await ctx.unclutter()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'pack')
  assert.equal(calls[0].params.mode, 'tidy')
})

test('W55-1b: loopSelect runs escape_fire immediately when sit.onFire before returnFromNether/pack', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 4, food: 16, pos: { x: -109, y: 74, z: 9 }, armor: {}, tactics: { threatLevel: 0 }, inventory: {} };
    sit = { foes: 0, inLava: false, onFire: true, inWater: false };
    died = false;
    log = () => {};
    act = async (m) => { testCalls.push(m); return { status: 'done' }; };
    returnFromNether = async () => { testCalls.push('returnFromNether'); return false; };
    module.exports = { loopSelect };
  `, { globals: { testCalls: calls } })
  const res = await ctx.module.exports.loopSelect({ fails: new Map(), failureKey: (n: string) => n, cooling: () => false })
  assert.equal(res, 'continue')
  assert.equal(calls[0], 'escape_fire', 'onFire must immediately invoke escape_fire')
  assert.equal(calls.includes('returnFromNether'), false, 'must NOT call returnFromNether while burning')
})

// ============================================================================
// W55-2 (P0 #2 — w53-l25-ne-run slot-4@16..17m & w54-l25-ne-run slot-2@31..32m):
//       netherArrival skips stale mid-Nether arrival (>24 bl. from portal or
//       <=48 bl. from known bastion); ensureNearGoldBoots skips at y<=40,
//       near bastion, or threatLevel>=1, and stops on TACTICAL without open mine!
// ============================================================================

test('W55-2a: netherArrival skips stale mid-Nether trigger >24 bl. from netherPortal or near bastion', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    process.env.ND_NE_GOLD_FIRST = '1';
    state = { dimension: 'the_nether', health: 20, food: 20, pos: { x: 52, y: 77, z: 22 }, armor: {}, tactics: { threatLevel: 0 }, inventory: { stone_pickaxe: 2, netherrack: 64 } };
    sit = { foes: 0, inLava: false, onFire: false };
    known.netherPortal = { x: 6, y: 85, z: -8, dimension: 'the_nether' };
    known.bastions = [{ x: 45, y: 79, z: 21, dimension: 'the_nether' }];
    died = false;
    refresh = async () => {};
    log = () => {};
    act = async (m) => { testCalls.push(m); return { status: 'done', detail: {} }; };
    module.exports = { netherArrival, setPos: (x, y, z) => { state.pos = { x, y, z }; }, clearPortal: () => { known.netherPortal = null; } };
  `, { globals: { testCalls: calls } })

  // 55 bl. from portal inside bastion -> MUST skip netherArrival & ne_gold_first!
  await ctx.module.exports.netherArrival()
  assert.deepEqual(calls, [], 'must NOT trigger netherArrival / ne_gold_first 55 bl. from portal')

  // Even without netherPortal recorded, standing <=48 bl. from known bastion -> MUST skip!
  ctx.module.exports.clearPortal()
  await ctx.module.exports.netherArrival()
  assert.deepEqual(calls, [], 'must NOT trigger netherArrival / ne_gold_first inside known bastion radius')
})

test('W55-2b: ensureNearGoldBoots skips at y<=40 or threatLevel>=1 and aborts without open mine on TACTICAL', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 2_000_000
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 10, y: 40, z: 59 },
      armor: {}, tactics: { threatLevel: 0 },
      inventory: { gold_nugget: 22, stone_pickaxe: 2, cobblestone: 64 }
    };
    sit = { foes: 0, inLava: false, onFire: false };
    died = false;
    refresh = async () => {};
    log = () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'ne_gold_first') return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      return { status: 'done', detail: { entities: [] } };
    };
    module.exports = {
      ensureNearGoldBoots,
      setY: (y) => { state.pos.y = y; },
      setThreat: (t) => { state.tactics.threatLevel = t; }
    };
  `, {
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  // At y=40 (lava-sea cliff edge, slot-2 death) -> MUST skip!
  await ctx.module.exports.ensureNearGoldBoots()
  assert.equal(calls.length, 0, 'must NOT call ne_gold_first at lava-sea edge y<=40')

  // At y=56 with threatLevel=1 -> MUST skip!
  ctx.module.exports.setY(56)
  ctx.module.exports.setThreat(1)
  await ctx.module.exports.ensureNearGoldBoots()
  assert.equal(calls.length, 0, 'must NOT call ne_gold_first when threatLevel>=1')

  // At y=56 calm: ne_gold_first interrupted by TACTICAL -> must NOT follow up with observe + open mine!
  ctx.module.exports.setThreat(0)
  await ctx.module.exports.ensureNearGoldBoots()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].m, 'ne_gold_first')
  assert.equal(calls.some(c => c.m === 'mine'), false, 'must NOT run open mine right after ne_gold_first TACTICAL')
})

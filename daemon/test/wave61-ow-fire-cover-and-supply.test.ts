'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W61-1 (P0 #1 — w60-l25-ne-run slot-3@32m):
//       In Nether when !sit.inLava && sit.onFire with foes/threat (or repeat
//       within 12s), loopSelect boxes/refuges instead of looping escape_fire
//       8x across an open fortress bridge! Still allows escape_fire on sit.inLava
//       or 1st calm fire-block burn (W55-1b).
// ============================================================================

test('a burning runner under ranged fire uses a carried fire resistance potion before choosing a refuge', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 15, potions: { fire_resistance: 3 }, tactics: { threatLevel: 2, state: { contact: false } } };
    sit = { onFire: true, inLava: false, foes: 1 }; died = false; log = () => {};
    act = async (m,p) => { testCalls.push(m+':'+p.kinds.join(',')); return {status:'done'} };
    sense = async () => { state.fireResistance = true };
    module.exports = { loopSelect };
  `, { globals: { testCalls: calls } })
  assert.equal(await ctx.module.exports.loopSelect({ fails: new Map() }), 'continue')
  assert.deepEqual(calls, ['drink_buffs:fire_resistance'])
})

test('W61-1: loopSelect boxes & refuges on Nether fireball burn under threat or repeat instead of 8x escape_fire', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 500_000
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 15, food: 20, pos: { x: 66, y: 83, z: 11 }, armor: {}, tactics: { threatLevel: 2 }, inventory: { netherrack: 64 } };
    sit = { foes: 1, inLava: false, onFire: true, inWater: false };
    died = false;
    log = () => {};
    act = async (m, p) => { testCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    module.exports = {
      loopSelect,
      setState: (inLava, onFire, foes, threat) => {
        sit.inLava = inLava; sit.onFire = onFire; sit.foes = foes; state.tactics.threatLevel = threat;
      }
    };
  `, {
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })
  const loop = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false }

  // Blaze fireball burn on bridge (foes=1, threat=2, !inLava) -> shelter box + refuge, NO escape_fire!
  const r1 = await ctx.module.exports.loopSelect(loop)
  assert.equal(r1, 'continue')
  assert.equal(calls.some(c => c.m === 'escape_fire'), false, 'must NOT run escape_fire across open bridge under Blaze fire')
  assert.equal(calls[0].m, 'shelter')
  assert.equal(calls[0].p?.mode, 'box')
  assert.equal(calls[1].m, 'refuge')

  // Calm fire-block burn (foes=0, threat=0): 1st call runs escape_fire, 2nd call within 12s switches to shelter box + refuge!
  calls.length = 0
  ctx.module.exports.setState(false, true, 0, 0)
  await ctx.module.exports.loopSelect(loop)
  assert.equal(calls[0].m, 'escape_fire', '1st calm fire-block burn steps off via escape_fire')

  calls.length = 0
  nowMs += 2000
  await ctx.module.exports.loopSelect(loop)
  assert.equal(calls.some(c => c.m === 'escape_fire'), false, 'repeat burn within 12s must shelter box instead of looping escape_fire')
  assert.equal(calls[0].m, 'shelter')

  // Actual lava (sit.inLava=true) -> ALWAYS runs escape_fire!
  calls.length = 0
  ctx.module.exports.setState(true, true, 1, 2)
  await ctx.module.exports.loopSelect(loop)
  assert.equal(calls[0].m, 'escape_fire', 'actual lava must always run escape_fire')
})

// ============================================================================
// W61-2 (P0 #2 — w60-l25-ne-run slot-4@38.9m):
//       At critical HP <= 6 in Nether under active foes/threat, loopSelect
//       seals in cover/refuge FIRST instead of handing ReturnHomeForSupply
//       straight into nether_tunnel under Blaze fireballs!
// ============================================================================

test('W61-2: loopSelect covers & refuges before ReturnHomeForSupply at hp<=6 under active Nether threat', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 3, food: 17, pos: { x: -129, y: 63, z: -99 }, armor: {}, tactics: { threatLevel: 1 }, inventory: { netherrack: 64, stone_pickaxe: 1 } };
    sit = { foes: 2, inLava: false, onFire: false, inWater: false };
    died = false;
    log = () => {};
    act = async (m, p) => { testCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    intelligence.select = async () => ({ stage: { name: 'ReturnHomeForSupply', pauseKey: 'ReturnHomeForSupply' }, strategy: { id: 'ReturnHomeForSupply' } });
    module.exports = { loopSelect };
  `, { globals: { testCalls: calls } })
  const loop = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, netherThreatWaits: 0 }

  const res = await ctx.module.exports.loopSelect(loop)
  assert.equal(res, 'continue', 'must intercept ReturnHomeForSupply at hp=3 under active threat')
  assert.ok(calls.some(c => c.m === 'ne_burrow' || (c.m === 'shelter' && c.p?.mode === 'box')), 'must seal in cover first')
  assert.ok(calls.some(c => c.m === 'refuge'), 'must call refuge before returning')
})

// ============================================================================
// W61-3 (P1 — w59-l25-ne-run slot-1@46.5m):
//       replenishNetherSupply blocks open crimson_stem/warped_stem mining
//       when unarmored in crimson_forest / under threat / onFire / hp<12,
//       while allowing it in gold armor when calm and healthy!
// ============================================================================

test('W61-3: replenishNetherSupply enforces safeForStemMine before open crimson_stem mining', async () => {
  const mined: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', biome: 'crimson_forest', health: 20, food: 20,
      pos: { x: -18, y: 77, z: -20 }, armor: {}, tactics: { threatLevel: 0 },
      inventory: { cobblestone: 12, crafting_table: 1 }
    };
    sit = { foes: 0, onFire: false, inLava: false, pickLeft: 0 };
    died = false;
    refresh = async () => {};
    sense = async () => {};
    log = () => {};
    act = async (m, p) => { testMined.push(m + ':' + (p?.block || '')); return { status: 'done', detail: {} }; };
      module.exports = {
        replenishNetherSupply,
        wearBoots: () => { state.armor = { feet: 'golden_boots' }; },
        setFoes: (n) => { sit.foes = n; },
        setHealth: (hp) => { state.health = hp; }
      };
  `, {
    globals: { testMined: mined },
    require: (name: string) => /nether-supply/.test(name) ? {
      replenishNetherTools: async (io: any) => {
        const r = await io.act('mine', { block: 'crimson_stem,warped_stem', count: 2, radius: 32, dry: true })
        return { ready: r.status === 'done', code: r.code }
      }
    } : undefined
  })

  // W161: unarmored in crimson_forest with hp=20 and foes=0 -> ALLOWED (1.21.11 Piglins don't aggro on chopping stems!)
  const r0 = await ctx.module.exports.replenishNetherSupply()
  assert.equal(r0.ready, true)
  assert.equal(mined.length, 1, 'calm hp=20 foes=0 stem chop is allowed even without gold armor')

  // Unarmored at low hp (<14) -> MUST block!
  mined.length = 0
  ctx.module.exports.setHealth(12)
  const rLow = await ctx.module.exports.replenishNetherSupply()
  assert.equal(rLow.ready, false)
  assert.equal(rLow.code, 'UNSAFE')
  assert.equal(mined.length, 0, 'must NOT mine stems unarmored below hp 14')

  // Wearing golden_boots, calm & hp=12 -> ALLOWED!
  ctx.module.exports.wearBoots()
  const r1 = await ctx.module.exports.replenishNetherSupply()
  assert.equal(r1.ready, true)
  assert.equal(mined.length, 1)

  // Wearing golden_boots, but foes=1 -> MUST block!
  mined.length = 0
  ctx.module.exports.setFoes(1)
  const r2 = await ctx.module.exports.replenishNetherSupply()
  assert.equal(r2.ready, false)
  assert.equal(mined.length, 0, 'must NOT mine stems when foes>0')
})

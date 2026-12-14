'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'
import { runDeepLava } from '../src/campaign/deep-lava'

// ============================================================================
// W183-1 (w182-l3 s2@123m: at (202,-53,-194) castForKit crafted a 2nd bucket,
//   moved to (202,-53,-193) picking up crafting_table, then retried 2-bucket
//   portal(cast) behind the tunnel wall -> "не вижу лавы-источника" ->
//   blacklisted the aquifer lava lake!):
//   castForKit MUST return to castPos via goto(range:1, surface:false) when
//   smelt/craft shifted position >=0.8 bl., then cast the 2-bucket portal!
// ============================================================================

test('W183-1: castForKit steps back to pre-craft shore position before retrying 2-bucket portal(cast)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 12, food: 10,
      pos: { x: 202, y: -53, z: -194 },
      inventory: { water_bucket: 1, iron_ingot: 3, crafting_table: 1 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, work: { sealed: false } };
    known.lava = { x: 203, y: -55, z: -198 };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    intelligence.environment.observe = async () => ({});
    intelligence.registry.get = () => ({ estimateCost: () => 9600, estimateRisk: () => 0 });
    craft = async (item) => {
      onCall('craft', { item });
      if (item === 'bucket') {
        state.inventory.iron_ingot -= 3;
        state.inventory.bucket = (state.inventory.bucket || 0) + 1;
        // Picking up crafting_table stepped 1 block back behind tunnel wall:
        state.pos = { x: 202, y: -53, z: -193 };
      }
      return true;
    };
    act = async (m, p) => {
      onCall(m, p);
      if (m === 'goto') {
        state.pos = { x: p.x, y: p.y, z: p.z };
        return { status: 'done', detail: {} };
      }
      if (m === 'portal') {
        if (p.one) return { status: 'done', detail: { stopped: 'места на берегу нет: берег не твёрдый (25), всего 8 (1)' } };
        const atShore = state.pos.x === 202 && state.pos.y === -53 && state.pos.z === -194;
        return { status: 'done', detail: atShore ? { built: true } : { stopped: 'не вижу лавы-источника в 24 блоках' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { castForKit };
  `, { globals: { onCall: (m: string, p: any) => calls.push({ m, p }) } })

  const r = await ctx.module.exports.castForKit({ mode: 'cast', windows: true, maxDig: 64, keep: 8, radius: 12, timeoutSeconds: 540 })
  assert.equal(r.detail?.built, true, `must step back to shore and build 2-bucket portal; calls=${JSON.stringify(calls)}`)
  assert.ok(
    calls.some(c => c.m === 'goto' && c.p?.x === 202 && c.p?.y === -53 && c.p?.z === -194 && c.p?.surface === false),
    `expected goto back to (202,-53,-194); calls=${JSON.stringify(calls)}`
  )
})

// ============================================================================
// W183-2 (w182-l3 s4@56..63m: hillside lava waterfall caused 5+ repeated
//   30s explore(lavaSource:true) retries as known.lava shifted 1-2 blocks):
//   castSourceRecoveryFailure uses 8-bl. zone keys so shifting 1-2 bl. on the
//   same flowing waterfall immediately returns retryBlocked:true (0 extra explores).
// ============================================================================

test('W183-2: castSourceRecoveryFailure blocks repeated 30s explore loops within the same 8-block lava waterfall zone', async () => {
  const prevEnv = process.env.ND_CAST_SOURCE_RECOVER
  process.env.ND_CAST_SOURCE_RECOVER = '1'
  try {
    let explores = 0
    const ctx = campaignVm(`
      process.env.ND_CAST_SOURCE_RECOVER = '1';
      state = {
        dimension: 'overworld', health: 20, food: 20,
        pos: { x: 340, y: 70, z: 133 },
        inventory: { water_bucket: 1, flint_and_steel: 1 }
      };
      sit = { surface: true, night: false, inWater: false, foes: 0, work: { sealed: false } };
      known.lava = { x: 343, y: 72, z: 126 };
      died = false;
      strategyInterrupted = false;
      log = () => {};
      act = async (m) => {
        if (m === 'explore') { onExplore(); return { status: 'done', detail: { found: null } }; }
        if (m === 'portal') return { status: 'done', detail: { stopped: 'не вижу лавы-источника в 24 блоках — подойди к озеру' } };
        return { status: 'done', detail: {} };
      };
      module.exports = { castForKit, state, known };
    `, { globals: { onExplore: () => { explores++ } } })

    // 1st call at (340,70,133) with known.lava=(343,72,126): runs 1 explore
    const r1 = await ctx.module.exports.castForKit({ mode: 'cast', windows: true, radius: 12, timeoutSeconds: 120 })
    assert.equal(explores, 1)
    assert.notEqual(r1.detail?.retryBlocked, true)

    // 2nd call shifted 2 bl. inside the same 8x8x8 zone around the same waterfall: 0 extra explores, retryBlocked:true!
    ctx.module.exports.state.pos = { x: 342, y: 71, z: 134 }
    ctx.module.exports.known.lava = { x: 344, y: 74, z: 127 }
    const r2 = await ctx.module.exports.castForKit({ mode: 'cast', windows: true, radius: 12, timeoutSeconds: 120 })
    assert.equal(explores, 1, `must NOT re-run explore(30s) inside same 8-bl. waterfall zone; explores=${explores}`)
    assert.equal(r2.detail?.retryBlocked, true, 'must return retryBlocked:true so cast moves on immediately')
  } finally {
    if (prevEnv === undefined) delete process.env.ND_CAST_SOURCE_RECOVER
    else process.env.ND_CAST_SOURCE_RECOVER = prevEnv
  }
})

// ============================================================================
// W183-3 (w182-l3 s2@61..91m & 130..137m: 293-bl. straight east ray in
//   runDeepLava + 108-bl. straight south ray in deepCast):
//   A) runDeepLava rotates saved heading 90 deg when budget exhausts after
//      >=32 bl. straight without lava (no 5x consecutive east budgets!).
//   B) deepCast rotates 90 deg after >=72 bl. straight without lava.
// ============================================================================

test('W183-3: runDeepLava rotates saved heading across dry budgets and deepCast rotates after 72 bl. straight', async () => {
  // Subcase A: runDeepLava across two consecutive 60s budgets at y=-54
  let clockMs = 100000
  let pos = { x: 5000, y: -54, z: 5000 }
  const dirsRun1: string[] = []
  const dirsRun2: string[] = []
  const makePort = (record: string[]) => ({
    now: () => clockMs,
    position: () => ({ ...pos }),
    water: () => true,
    hear: false,
    portal: () => false,
    stopped: () => false,
    prepare: async () => {},
    cast: async () => ({ status: 'done', detail: {} }),
    act: async (method: string, params: any = {}) => {
      if (method === 'tunnel') {
        record.push(String(params.direction))
        clockMs += 35000
        if (params.direction === 'north') pos.z -= 24
        else if (params.direction === 'east') pos.x += 24
        else if (params.direction === 'south') pos.z += 24
        else if (params.direction === 'west') pos.x -= 24
        return { status: 'done', detail: { walked: 24, dug: 48 } }
      }
      return { status: 'done', detail: { blocks: [], heard: [] } }
    }
  })

  // Budget #1: starts north (initialTurn=0), digs 2x24=48 bl. north (>=32, <64), hits 60s budget
  const res1 = await runDeepLava({ ...makePort(dirsRun1), initialTurn: 0 }, 60)
  assert.equal(res1, 'бюджет глубокого пути исчерпан')
  assert.deepEqual(dirsRun1, ['north', 'north'])

  // Budget #2 (no initialTurn -> resumes lastDeepMemo): MUST rotate 90 deg to 'east', NOT stay 'north'!
  clockMs += 1000
  const res2 = await runDeepLava(makePort(dirsRun2), 60)
  assert.equal(res2, 'бюджет глубокого пути исчерпан')
  assert.equal(dirsRun2[0], 'east', `2nd dry budget must rotate 90 deg from north to east; got ${JSON.stringify(dirsRun2)}`)

  // Subcase B: deepCast rotates 90 deg after 3x24=72 bl. straight at y=-54
  const dcDirs: string[] = []
  const dcCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 213, y: -54, z: -156 },
      inventory: { iron_pickaxe: 1, stone_pickaxe: 2, water_bucket: 1, flint_and_steel: 1, cobblestone: 64 }
    };
    sit = { surface: false, night: false, inWater: false, inLava: false, foes: 0, pickLeft: 300 };
    known.portal = null;
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    toSurface = async () => false;
    act = async (m, p) => {
      if (m === 'tunnel') {
        onDir(p.direction);
        if (dirCount() >= 4) known.portal = { x: 213, y: -54, z: -80 };
        return { status: 'done', detail: { walked: 24, dug: 48 } };
      }
      return { status: 'done', detail: { blocks: [], heard: [] } };
    };
    module.exports = { deepCast };
  `, { globals: { onDir: (d: string) => dcDirs.push(d), dirCount: () => dcDirs.length } })

  await dcCtx.module.exports.deepCast()
  assert.equal(dcDirs.length, 4, `expected 4 legs; dcDirs=${JSON.stringify(dcDirs)}`)
  assert.equal(dcDirs[0], dcDirs[1])
  assert.equal(dcDirs[1], dcDirs[2])
  assert.notEqual(dcDirs[3], dcDirs[0], `4th leg after 72 bl. straight must rotate 90 deg; dcDirs=${JSON.stringify(dcDirs)}`)
})

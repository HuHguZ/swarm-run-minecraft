'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'
import { campaign } from './campaign-fixture'

// ============================================================================
// W176-1 (w175-l3 s3@23m -> 42m cast -> 22m bare-hand climb -> Spider 64.2m):
//   ND_OW_DEEP_SHAFT=1 runDeepLava calls spares(238) on daytime surface (y=63)
//   with only acacia_planks x2. spares(238) must gather >= 6 logs via lumber()
//   BEFORE diving to y=-54 so cast 42m never finishes with 0 wood / 0 picks!
//   Default spares(200) must remain unchanged (0 lumber).
// ============================================================================

test('W176-1: spares(238) before ND_OW_DEEP_SHAFT dive gathers wood on daytime surface; default spares(200) untouched', async () => {
  const runSpares = async (wantSwings: number) => {
    const lumberCalls: number[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 12, pos: { x: 303, y: 63, z: -114 },
        inventory: {
          flint_and_steel: 1, acacia_planks: 2, stick: 1, crafting_table: 1,
          water_bucket: 1, stone_pickaxe: 2, iron_pickaxe: 1, cobblestone: 128
        },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
      };
      sit = {
        surface: true, night: false, inWater: false, foes: 0, pickLeft: 512,
        picks: [{ name: 'iron_pickaxe', left: 250 }, { name: 'stone_pickaxe', left: 131 }, { name: 'stone_pickaxe', left: 131 }]
      };
      died = false;
      strategyInterrupted = false;
      log = () => {};
      refresh = async () => {};
      sense = async () => {};
      ensureTable = async () => {};
      lumber = async (n) => {
        onLumber(n);
        state.inventory.oak_log = (state.inventory.oak_log || 0) + n;
      };
      craft = async () => false;
      sticks = async () => {};
      act = async () => ({ status: 'done', detail: {} });
      module.exports = { spares, state };
    `, { globals: { onLumber: (n: number) => lumberCalls.push(n) } })

    await ctx.module.exports.spares(wantSwings)
    return { lumberCalls, logs: ctx.module.exports.state.inventory.oak_log || 0 }
  }

  const deepDive = await runSpares(238)
  assert.equal(deepDive.lumberCalls.length, 1, `spares(238) on daytime surface must lumber before deep dive; got ${JSON.stringify(deepDive)}`)
  assert.ok(deepDive.lumberCalls[0] >= 6, `must gather >= 6 logs for 24-plank deep reserve; got ${deepDive.lumberCalls[0]}`)
  assert.ok(deepDive.logs >= 6)

  const defaultCall = await runSpares(200)
  assert.deepEqual(defaultCall.lumberCalls, [], `default spares(200) with pickLeft=512 must NOT lumber; got ${JSON.stringify(defaultCall.lumberCalls)}`)
})

// ============================================================================
// W176-2 (w175-l3 s4@15..16.3m Zombie: hp=2 in dark cave (195,20,-79) ->
//   food -> toSurface() walked 75 bl. via goto(walkOnly) to stairEntrance
//   (152,72,-45) straight into cave mob -> DIED):
//   A) toSurface() skips distant stairEntrance (>12 bl.) at critical hp<=6
//      (0 walkOnly goto calls), while healthy hp=20 still uses stairEntrance.
//   B) foodRun() underground at night at hp<=4 returns 'night-deferred' with
//      0 toSurface / goto calls!
// ============================================================================

test('W176-2: toSurface skips far stairEntrance at hp<=6 and foodRun defers underground night hunt at hp<=4', async () => {
  // Subcase A: toSurface() at hp=2 vs hp=20
  const runToSurface = async (hp: number) => {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: hpIn, food: 15, pos: { x: 195, y: 20, z: -79 },
        inventory: { stone_pickaxe: 3, cobblestone: 153, stone_sword: 1 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
      };
      sit = { surface: false, night: true, inWater: false, foes: 0 };
      stairEntrance = { dim: 'overworld', x: 152, y: 72, z: -45 };
      died = false;
      strategyInterrupted = false;
      log = () => {};
      sense = async () => {};
      spares = async () => {};
      ensurePick = async () => true;
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'goto' && p.walkOnly) { sit.surface = true; state.pos = { x: 152, y: 72, z: -45 }; }
        if (m === 'surface') return { status: 'done', detail: { stopped: 'здоровья 2 — критически мало, дальше не лезу' } };
        return { status: 'done', detail: {} };
      };
      module.exports = { toSurface };
    `, {
      env: { ND_OW_BURIAL_STEP: '1', ND_OW_STAIR_HOME: '1' },
      globals: { hpIn: hp, onAct: (m: string, p: any) => acts.push({ m, p }) }
    })
    await ctx.module.exports.toSurface(1)
    return acts
  }

  const lowHpActs = await runToSurface(2)
  assert.equal(lowHpActs.some(a => a.m === 'goto' && a.p.walkOnly), false,
    `must NOT march 75 bl. via goto(walkOnly) at hp=2; acts=${JSON.stringify(lowHpActs)}`)

  const healthyActs = await runToSurface(20)
  assert.equal(healthyActs.some(a => a.m === 'goto' && a.p.walkOnly && a.p.x === 152), true,
    `healthy hp=20 must still use stairEntrance; acts=${JSON.stringify(healthyActs)}`)

  // Subcase B: foodRun() underground at night with hp=2 -> defers immediately
  let toSurfaceCalled = false
  const foodCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 2, food: 15, pos: { x: 195, y: 20, z: -79 },
      inventory: { stone_pickaxe: 3, cobblestone: 153, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: true, dusk: false, inWater: false, foes: 0 };
    known.portal = null;
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    cook = async () => {};
    makeBed = async () => {};
    toSurface = async () => { onToSurface(); return true; };
    act = async () => ({ status: 'done', detail: {} });
    module.exports = { foodRun };
  `, { globals: { onToSurface: () => { toSurfaceCalled = true } } })

  const foodRes = await foodCtx.module.exports.foodRun()
  assert.equal(foodRes, 'night-deferred')
  assert.equal(toSurfaceCalled, false, 'foodRun must NOT climb out of dark cave at night on hp=2')
})

// ============================================================================
// W176-3 (w175-l3 s1@90..91.6m Drowned: hp=8, 0 food on night OW surface ->
//   legacy recovery prep launched explore(iron_ore, stepDistance:60) straight
//   into Drowned water -> DIED):
//   act('explore', { block: 'iron_ore', ... }) defers cleanly on night OW
//   surface at hp<=10 with 0 food (0 daemon RPC calls), while daytime hp=20
//   runs normally!
// ============================================================================

test('W176-3: act(explore) defers non-fluid night surface explore at hp<=10 with 0 food; runs normally in daytime', async () => {
  const runExplore = async ({ hp, night }: { hp: number; night: boolean }) => {
    const rpcCalls: Array<{ m: string; p: any }> = []
    const state = {
      dimension: 'overworld', health: hp, food: 12, pos: { x: -44, y: 63, z: -59 },
      inventory: { stone_pickaxe: 3, iron_pickaxe: 1, water_bucket: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    }
    const sit = { surface: true, night, inWater: false, foes: 0 }
    const c = campaign(state, sit, (m, p) => {
      if (m === 'explore') rpcCalls.push({ m, p })
      return { found: false }
    })
    const res = await c.act('explore', { block: 'iron_ore', radius: 48, stepDistance: 60, timeoutSeconds: 120 })
    return { res, rpcCalls }
  }

  const nightWounded = await runExplore({ hp: 8, night: true })
  assert.equal(nightWounded.rpcCalls.length, 0, `must NOT invoke explore RPC on night surface at hp=8, 0 food; calls=${JSON.stringify(nightWounded.rpcCalls)}`)
  assert.equal(nightWounded.res.detail?.found, false)

  const dayHealthy = await runExplore({ hp: 20, night: false })
  assert.equal(dayHealthy.rpcCalls.length, 1, 'healthy daytime explore must still run normally')
})

// ============================================================================
// W176-4 (w175-l3 s1@91.6m Drowned: hp=5 in water under Drowned threat ->
//   leaveWater ran slow refuge(shore) + goto -> TACTICAL DIED):
//   At hp<=6 in water with active threat (foes>0 or threatLevel>=2),
//   leaveWater immediately runs surface(preferPillar:true) instead of slow
//   refuge(shore); when calm at hp=5, still uses refuge(shore).
// ============================================================================

test('W176-4: leaveWater immediately pillars up at hp=5..6 in water under active threat', async () => {
  const runLeaveWater = async (foes: number) => {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 5, food: 12, pos: { x: -44, y: 61, z: -48 },
        inventory: { stone_pickaxe: 3, cobblestone: 11 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: foesIn > 0 ? 2 : 0 }
      };
      sit = { surface: true, night: true, inWater: true, foes: foesIn };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      act = async (m, p = {}) => {
        onAct(m, p);
        sit.inWater = false;
        return { status: 'done', detail: {} };
      };
      module.exports = { leaveWater };
    `, { globals: { foesIn: foes, onAct: (m: string, p: any) => acts.push({ m, p }) } })
    await ctx.module.exports.leaveWater()
    return acts
  }

  const threatened = await runLeaveWater(1)
  assert.equal(threatened[0]?.m, 'surface', `hp=5 under Drowned threat must immediately pillar via surface; acts=${JSON.stringify(threatened)}`)
  assert.equal(threatened[0]?.p?.preferPillar, true)

  const calm = await runLeaveWater(0)
  assert.equal(calm[0]?.m, 'refuge', `calm hp=5 in water keeps normal refuge(shore); acts=${JSON.stringify(calm)}`)
})

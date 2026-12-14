'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W178-1 (w177-l3 s2@44.5m Creeper: dig_down(stairs) stopped on
//   "creeper в 8.5 бл. на моём уровне, видит меня — закрыться не вышло",
//   MOB_BLOCKED missed "видит меня" -> descend() fell through to mine(iron_ore)
//   straight into the creeper -> DIED):
//   A) mobInTheWay() matches "бл. на моём уровне, видит меня", returns true,
//      and flees from an underground creeper (even if foes flickered to 0).
//   B) Real descend() does NOT call lookIron/mine(iron_ore) after dig_down
//      stops on a visible creeper at our level!
// ============================================================================

test('W178-1: mobInTheWay catches "бл. на моём уровне, видит меня" creeper and descend skips mine(iron_ore)', async () => {
  const exactStop = 'creeper в 8.5 бл. на моём уровне, видит меня — закрыться не вышло (не к чему прислонить блок: вокруг клетки нет ни одной твёрдой грани). он тут один — дерись прямо здесь: mc_fight target=creeper'

  // Subcase A: mobInTheWay matches exact s2@44.5m stop string and flees (both with foes=1 and foes=0)
  for (const foes of [1, 0]) {
    const acts: string[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 19, food: 14, armor: {},
        pos: { x: 99, y: 21, z: 13 }, inventory: { stone_sword: 1, stone_pickaxe: 3 }
      };
      sit = {
        surface: false, foes: foesIn, armed: true, verdict: 'бить', inWater: false,
        work: { sealed: false },
        fight: foesIn > 0
          ? { first: { name: 'creeper', dist: 8.5, ranged: false }, order: [{ name: 'creeper', dist: 8.5, ranged: false }] }
          : { first: null, order: [] }
      };
      died = false;
      log = () => {};
      sense = async () => {};
      act = async (m) => { onAct(m); return { status: 'done', detail: {} }; };
      module.exports = { mobInTheWay };
    `, { globals: { foesIn: foes, onAct: (m: string) => acts.push(m) } })

    const handled = await ctx.module.exports.mobInTheWay({ status: 'done', detail: { stopped: exactStop } })
    assert.equal(handled, true, `mobInTheWay must return true for "видит меня" (foes=${foes})`)
    assert.ok(acts.includes('flee'), `mobInTheWay must flee from underground creeper (foes=${foes}); acts=${JSON.stringify(acts)}`)
    assert.equal(acts.includes('fight'), false, `must NEVER melee underground creeper (foes=${foes}); acts=${JSON.stringify(acts)}`)
  }

  // Subcase B: real descend() calls mobInTheWay and skips lookIron (mine iron_ore) after dig_down creeper stop
  const descCalls: Array<{ m: string; p: any }> = []
  let digCalls = 0
  const descCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 19, food: 14, armor: {},
      pos: { x: 99, y: 24, z: 13 }, inventory: { stone_sword: 1, stone_pickaxe: 3, cobblestone: 159 }
    };
    sit = {
      surface: false, night: false, foes: 1, armed: true, verdict: 'бить', inWater: false,
      work: { sealed: false },
      fight: { first: { name: 'creeper', dist: 8.5, ranged: false }, order: [{ name: 'creeper', dist: 8.5, ranged: false }] }
    };
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    ensurePick = async () => true;
    mineSeenAll = async () => {};
    reserve = async () => {};
    torches = async () => {};
    refresh = async () => {};
    stopLava = async () => null;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'dig_down') {
        const n = bumpDig();
        if (n === 1) return { status: 'done', detail: { stopped: stopIn } };
        state.pos.y = 14;
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { descend };
  `, {
    env: { ND_OW_SHAFT_DESCENT: '0' },
    globals: {
      stopIn: exactStop,
      bumpDig: () => ++digCalls,
      onAct: (m: string, p: any) => descCalls.push({ m, p })
    }
  })

  await descCtx.module.exports.descend(16, { ironLook: () => 8 })
  const firstDigIdx = descCalls.findIndex(c => c.m === 'dig_down')
  const firstFleeIdx = descCalls.findIndex(c => c.m === 'flee')
  const mineBetween = descCalls.slice(firstDigIdx + 1, firstFleeIdx >= 0 ? firstFleeIdx : descCalls.length).filter(c => c.m === 'mine')
  assert.ok(firstFleeIdx > firstDigIdx, `descend must flee right after dig_down creeper stop; calls=${JSON.stringify(descCalls.map(c => c.m))}`)
  assert.equal(mineBetween.length, 0, `descend must NOT call mine(iron_ore) into the creeper; calls=${JSON.stringify(descCalls.map(c => c.m))}`)
})

// ============================================================================
// W178-2 (w177-l3 s1@25m->47m: after 4 fails on tiny ruin puddle (21,63,10),
//   cast stage exited via break without calling lavaLookout(), wasting 21 min
//   diving to y=-54 & climbing back up where lookout immediately found lake
//   (-71,63,15) and cast in 60s!):
//   On daytime surface (!OW_DEEP), after dropping a bad puddle, cast runs
//   skyLavaLook()/lavaLookout() and immediately continues casting if a real
//   surface lake is found! If none is found, cast breaks cleanly.
// ============================================================================

test('W178-2: cast stage runs lavaLookout after dropping bad daytime surface puddle and casts found lake immediately', async () => {
  const runCast = async (lookoutFindsLake: boolean) => {
    const calls: Array<{ m: string; p: any }> = []
    let lookoutCalls = 0
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 20, pos: { x: 21, y: 63, z: 18 },
        inventory: { water_bucket: 1, fire_charge: 1, stone_pickaxe: 3, cobblestone: 84, dirt: 20 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
      };
      sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
      known.lava = { x: 21, y: 63, z: 10 };
      known.portal = null;
      died = false;
      strategyInterrupted = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      readMemory = async () => {};
      recoverGuard = async () => {};
      nightGuard = async () => {};
      dayLavaStep = async () => false;
      skyLavaLook = async () => false;
      lavaLookout = async () => {
        onLookout();
        if (findLake) known.lava = { x: -71, y: 63, z: 15 };
      };
      walkAway = async () => ({ status: 'done', detail: {} });
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'goto' && p.x === -71) state.pos = { x: -71, y: 63, z: 15 };
        if (m === 'portal' && p.mode === 'cast') {
          if (known.lava && known.lava.x === -71) {
            known.portal = { x: -71, y: 63, z: 15 };
            return { status: 'done', detail: { lit: true, cast: Array(10).fill(1) } };
          }
          return { status: 'done', detail: { stopped: 'места на берегу нет: лавы в досягаемости: с земли 5, со столба 3, всего 5 (12)', cast: [] } };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { STAGES, known };
    `, {
      env: { ND_OW_DEEP: '0', ND_CAST_SAME_FAIL: '1' },
      globals: {
        findLake: lookoutFindsLake,
        onLookout: () => { lookoutCalls++ },
        onAct: (m: string, p: any) => calls.push({ m, p })
      }
    })

    const castStage = ctx.module.exports.STAGES.find((s: any) => s.name === 'cast')
    await castStage.run()
    return { lookoutCalls, portal: ctx.module.exports.known.portal, calls }
  }

  // Case A: lookout spots (-71,63,15) -> casts portal right away without leaving cast stage!
  const found = await runCast(true)
  assert.equal(found.lookoutCalls, 1, 'must run lavaLookout after dropping bad surface puddle')
  assert.ok(found.portal && found.portal.x === -71, `must immediately cast on found surface lake; portal=${JSON.stringify(found.portal)}`)

  // Case B: lookout finds no surface lake -> breaks cleanly (no infinite loop)
  const none = await runCast(false)
  assert.equal(none.lookoutCalls, 1)
  assert.equal(none.portal, null)
})

// ============================================================================
// W178-3 (#869, w177-l25 s3@9.2m Blaze hp=9 & w177-l3 s4@38.2m Piglin hp=4):
//   rest() in Nether under live foes at hp<=10 MUST burrow (ne_burrow) or
//   break distance via flee(8s, safeDist:16) instead of launching open
//   refugeRun under Blazes/Piglins!
// ============================================================================

test('W178-3: rest() in Nether at hp<=10 with live foes uses ne_burrow/flee instead of open refugeRun', async () => {
  const runNetherRest = async (burrowOk: boolean) => {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether', health: 9, food: 14, pos: { x: 20, y: 65, z: 30 },
        inventory: { stone_pickaxe: 2, cobblestone: 32 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 2 }
      };
      sit = { surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 5 };
      known.netherPortal = null;
      known.portal = null;
      died = false;
      resting = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      setRestIdleUntil = () => {};
      refugeRun = async (why) => { onCall('refuge:' + why); return { status: 'done', detail: {} }; };
      act = async (m) => {
        onCall(m);
        if (m === 'ne_burrow') {
          if (burrowOkIn) { sit.foes = 0; return { status: 'done', detail: { ok: true } }; }
          return { status: 'done', detail: { ok: false, why: 'open bridge' } };
        }
        if (m === 'flee') { sit.foes = 0; return { status: 'done', detail: {} }; }
        return { status: 'done', detail: {} };
      };
      module.exports = { rest };
    `, { globals: { burrowOkIn: burrowOk, onCall: (s: string) => calls.push(s) } })
    await ctx.module.exports.rest(16)
    return calls
  }

  // Case A: ne_burrow succeeds -> seals immediately, 0 open refugeRun!
  const burrowed = await runNetherRest(true)
  assert.equal(burrowed[0], 'ne_burrow')
  assert.equal(burrowed.some(c => c.startsWith('refuge:')), false, `must NOT run open refugeRun; calls=${JSON.stringify(burrowed)}`)

  // Case B: ne_burrow fails on open fortress bridge -> breaks distance via flee, 0 open refugeRun!
  const fled = await runNetherRest(false)
  assert.deepEqual(fled.slice(0, 2), ['ne_burrow', 'flee'], `must fall back to flee when ne_burrow fails; calls=${JSON.stringify(fled)}`)
  assert.equal(fled.some(c => c.startsWith('refuge:')), false, `must NOT run open refugeRun; calls=${JSON.stringify(fled)}`)
})

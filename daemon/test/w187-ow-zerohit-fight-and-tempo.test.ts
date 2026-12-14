'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W187-1 (P0 — w186-l3 s4@16.4m Spider after 16+7=23 zero-hit swings):
//   In answerThreat(), when the 1st fightOrLeave() finishes with 0 kills,
//   >=4 swings, and 0 landed hits (target unreachable behind ledge/wall while
//   Spider bites), NEVER chain a 2nd fight ("после боя рядом ещё ... — и его")
//   — immediately flee(15)! Normal fights with kills/landed hits still chain.
// ============================================================================

test('W187-1: answerThreat flees immediately instead of chaining a 2nd fight after >=4 swings with 0 landed hits', async () => {
  // Subcase A: 16 swings, 0 landed hits -> must flee, NEVER call fight a 2nd time!
  {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 13, food: 18,
        pos: { x: 71, y: 32, z: -12 },
        inventory: { stone_sword: 1, cobblestone: 120 },
        armor: { chest: 'iron_chestplate' }
      };
      sit = {
        surface: false, night: true, inWater: false, inLava: false, buried: false,
        armed: true, verdict: 'бить', foes: 1,
        first: { name: 'zombie', dist: 3, ranged: false },
        fight: { first: { name: 'zombie', dist: 3, ranged: false }, order: [{ name: 'zombie', dist: 3, ranged: false }] }
      };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      nearWalkers = async () => 1;
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'fight') return { status: 'done', detail: { target: 'zombie', swings: 16, landed: 0 } };
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, {
      env: { ND_CROWD_REFUGE: '1', ND_CROWD_CHAIN: '1' },
      globals: { onAct: (m: string, p: any) => acts.push({ m, p }) }
    })

    await ctx.module.exports.answerThreat('mob', 'zombie')
    const fightCalls = acts.filter(a => a.m === 'fight')
    assert.equal(fightCalls.length, 1, `must NOT chain a 2nd fight after 16 swings / 0 landed; acts=${JSON.stringify(acts)}`)
    assert.ok(acts.some(a => a.m === 'flee'), `must flee immediately after 0-hit whiff; acts=${JSON.stringify(acts)}`)
  }

  // Subcase B (control): 1st fight kills zombie with landed hits -> still chains 2nd fight vs remaining zombie!
  {
    const acts: Array<{ m: string; p: any }> = []
    let fightN = 0
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 16, food: 18,
        pos: { x: 71, y: 32, z: -12 },
        inventory: { stone_sword: 1, cobblestone: 120 },
        armor: { chest: 'iron_chestplate' }
      };
      sit = {
        surface: false, night: true, inWater: false, inLava: false, buried: false,
        armed: true, verdict: 'бить', foes: 1,
        first: { name: 'zombie', dist: 3, ranged: false },
        fight: { first: { name: 'zombie', dist: 3, ranged: false }, order: [{ name: 'zombie', dist: 3, ranged: false }] }
      };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      nearWalkers = async () => 1;
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'fight') {
          const n = nextFight();
          if (n === 1) return { status: 'done', detail: { target: 'zombie', swings: 5, landed: 4, kills: ['zombie'] } };
          sit.fight.order = [];
          return { status: 'done', detail: { target: 'zombie', swings: 4, landed: 3, kills: ['zombie'] } };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, {
      env: { ND_CROWD_REFUGE: '1', ND_CROWD_CHAIN: '1' },
      globals: {
        onAct: (m: string, p: any) => acts.push({ m, p }),
        nextFight: () => ++fightN
      }
    })

    await ctx.module.exports.answerThreat('mob', 'zombie')
    assert.equal(acts.filter(a => a.m === 'fight').length, 2, 'normal fight with landed hits & kill must still chain 2nd fight')
  }
})

// ============================================================================
// W187-2 (P1 — w186-l3 s2@46m & 69m deepCast y=-54 yo-yo climb):
//   When well-supplied at y=-54 (water + lighter + >=2 stone picks + food,
//   no skyLavaSeen) and actively sweeping >=40 bl., deepCast must NOT trigger
//   toSurface() after 1 dry 6-min budget (stopping the 118-bl. yo-yo!).
//   After 3 dry passes (or when stalled <40 bl.), it still surfaces cleanly.
// ============================================================================

test('W187-2: deepCast stays at y=-54 across dry pass 1-2 when well-supplied and sweeping >=40 bl., surfacing on pass 3 or stall', async () => {
  const runDeepPass = async (prevDry: number, movePerLeg: number) => {
    let clockMs = 100000
    let surfaced = 0
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 18,
        pos: { x: 100, y: -54, z: 20 },
        inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 3, iron_pickaxe: 1, bread: 4, cobblestone: 120 }
      };
      sit = { surface: false, night: false, inWater: false, foes: 0, pickLeft: 400 };
      died = false;
      strategyInterrupted = false;
      known.portal = null;
      setDeepLava(null);
      setSkyLavaSeen(null);
      deepCast._dryRuns = prevDryIn;
      deepCast._dirOffset = 1; // east
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      readMemory = async () => {};
      recoverGuard = async () => {};
      unclutter = async () => {};
      spares = async () => {};
      toSurface = async () => { onSurf(); return true; };
      act = async (m, p = {}) => {
        if (m === 'tunnel') {
          advanceClock(190000); // 2 legs = 380s >= 360s budget
          state.pos.x += moveIn;
          return { status: 'done', detail: { walked: moveIn } };
        }
        if (m === 'observe') return { status: 'done', detail: { blocks: [], entities: [] } };
        return { status: 'done', detail: {} };
      };
      module.exports = { deepCast };
    `, {
      env: { ND_OW_HEAR: '0', ND_OW_DEEP_LAVA: '1' },
      globals: {
        prevDryIn: prevDry,
        moveIn: movePerLeg,
        onSurf: () => { surfaced++ },
        advanceClock: (ms: number) => { clockMs += ms }
      },
      wrap: (c: any) => {
        const origReq = c.require
        c.require = (id: string) => id.includes('game-clock') ? { ...origReq(id), now: () => clockMs } : origReq(id)
        return c
      }
    })
    await ctx.module.exports.deepCast()
    return surfaced
  }

  // Pass 1 (swept 48 bl., well supplied) -> 0 toSurface() (no yo-yo!)
  assert.equal(await runDeepPass(0, 24), 0, 'pass 1 with >=40 bl. swept and full kit must stay at y=-54')
  // Pass 2 (swept 48 bl., well supplied) -> 0 toSurface()
  assert.equal(await runDeepPass(1, 24), 0, 'pass 2 with >=40 bl. swept and full kit must stay at y=-54')
  // Pass 3 -> surfaces to change sector!
  assert.equal(await runDeepPass(2, 24), 1, 'pass 3 without lava must surface to change sector')
  // Pass 1 when stalled (<40 bl. swept) -> surfaces immediately!
  assert.equal(await runDeepPass(0, 5), 1, 'stalled pass (<40 bl. swept) must still surface on pass 1')
})

// ============================================================================
// W187-3 (P1 — w186-l3 s2@39..40m):
//   After hearing lava "east, ~10 bl., below" and tunneling 13 bl. east then
//   stepping 3 bl. back during unclutter (net 10 bl. from lastDeepListen),
//   deepCast must STILL re-listen (8 bl. threshold while tracking lastHeard)
//   instead of skipping listen and digging 24 bl. past the lava!
// ============================================================================

test('W187-3: deepCast re-listens at 10 bl. net displacement when tracking heard lava instead of skipping listen', async () => {
  const listens: Array<{ x: number; z: number }> = []
  let leg = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 18,
      pos: { x: 97, y: -54, z: 21 },
      inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 3, iron_pickaxe: 1, bread: 4, cobblestone: 120 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, pickLeft: 400 };
    died = false;
    strategyInterrupted = false;
    known.portal = null;
    setDeepLava(null);
    deepCast._dryRuns = 0;
    deepCast._dirOffset = 1;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    recoverGuard = async () => {};
    spares = async () => {};
    toSurface = async () => true;
    unclutter = async () => {
      // Simulates pack(tidy) walking 3 bl. back to pick up drops after 13-bl. east tunnel (net 10 bl.!)
      if (state.pos.x === 110) state.pos.x = 107;
    };
    act = async (m, p = {}) => {
      if (m === 'portal' && p.listen) {
        onListen({ x: state.pos.x, z: state.pos.z });
        if (state.pos.x === 97) {
          return { status: 'done', detail: { heard: [{ dir: 'east', dist: 10, flat: 10, below: true }] } };
        }
        // 2nd listen right over the lava at x=107 -> stop test cleanly!
        strategyInterrupted = true;
        return { status: 'done', detail: { heard: [{ dir: 'west', dist: 3, flat: 2, below: true }] } };
      }
      if (m === 'tunnel') {
        const k = nextLeg();
        if (k === 1) {
          state.pos.x += p.length; // 97 -> 110
          return { status: 'done', detail: { walked: p.length } };
        }
        strategyInterrupted = true;
        return { status: 'done', detail: { walked: 0 } };
      }
      if (m === 'observe') return { status: 'done', detail: { blocks: [], entities: [] } };
      return { status: 'done', detail: {} };
    };
    module.exports = { deepCast };
  `, {
    env: { ND_OW_HEAR: '1' },
    globals: {
      onListen: (p: { x: number; z: number }) => listens.push(p),
      nextLeg: () => ++leg
    }
  })

  await ctx.module.exports.deepCast()
  assert.equal(listens.length, 2, `must re-listen at x=107 (10 bl. from x=97) while tracking heard lava; listens=${JSON.stringify(listens)}`)
  assert.equal(listens[1]?.x, 107)
})

// ============================================================================
// W187-4 (P1 — w186-l3 s1@93.5m Ghast + zombified_piglin, #946):
//   In answerThreat() in the Nether with <4 building blocks AND 0 pickaxes
//   against zPiglinMeleeRisk/Hoglin, skip ne_burrow and refugeRun(stayIn:true)
//   (which eat hp 14->3 with NO_BLOCKS) and immediately flee(safeDist:20)!
// ============================================================================

test('W187-4: answerThreat in Nether with <4 blocks and 0 pickaxes flees immediately instead of ne_burrow/refuge(stayIn)', async () => {
  const acts: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 14, food: 16,
      pos: { x: 10, y: 50, z: 20 },
      armor: { feet: 'golden_boots' },
      inventory: { stone_sword: 1, bread: 2 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, buried: false,
      armed: true, verdict: 'бить', foes: 2,
      fight: {
        first: { name: 'zombified_piglin', dist: 5, ranged: false },
        order: [{ name: 'zombified_piglin', dist: 5, ranged: false }]
      }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => acts.push({ m, p }) } })

  await ctx.module.exports.answerThreat('mob', 'zombified_piglin')
  assert.equal(acts.length, 1)
  assert.equal(acts[0]?.m, 'flee')
  assert.equal(acts[0]?.p?.safeDist, 20)
})

'use strict'
// Wave 202 Overworld / danger / guards / food / kit behavioral tests (0 source-regex):
// - W202-1: fightOrLeave in Nether never calls open refuge on refused fight (w201-l25/s2@9.3m),
//           and answerThreat in OW cave does not fall into "после боя рядом ещё" open refuge after refused fight (w201-l3/s3@5.1m)
// - W202-2: rest() under Blazes steps 3 bl. (descent:false, maxFallHp:0) and retries shelter(box)
//           when 1st shelter(box) fails "клетка не закрывается" on fortress stairs/fence (w201-l25/s3@21.1m)
// - W202-3: foodRun caps consecutive empty surface walks to 3 when full portal kit (water_bucket + lighter) is ready
//           and hp>=10, food>=8 (w201-l3/s2), and smeltAll breaks on first "не из чего плавить" failure (w201-l3/s4)
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W202-1 (w201-l25/s2@9.3m Ghast + w201-l3/s3@5.1m Zombie y=48):
//   A) fightOrLeave in Nether on refused fight at hp=7 seals shelter(box) (0 refuge).
//   B) answerThreat in OW cave at y=48 when fight refuses "нет запаса еды" seals
//      shelter(box) (or flees) and NEVER enters post-fight chain / open refuge!
// ============================================================================

test('W202-1: fightOrLeave in Nether and cave OW never fall into open refuge after refused fight', async () => {
  // Part A: Nether hp=7 refused fight -> shelter(box), 0 refuge
  const callsA: Array<{ m: string; p: any }> = []
  const ctxA = campaignVm(`
    state = {
      dimension: 'the_nether', health: 7, food: 18,
      pos: { x: 15, y: 73, z: 44 },
      inventory: { iron_sword: 1, netherrack: 43, cooked_mutton: 8 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 1, armed: true,
      first: { name: 'ghast', dist: 14, ranged: true },
      fight: { first: { name: 'ghast', dist: 14, ranged: true }, order: [{ name: 'ghast', dist: 14, ranged: true }] }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'fight') return { status: 'done', detail: { swings: 0, kills: [], stopped: 'запас здоровья меньше ближайшего размена' } };
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { fightOrLeave };
  `, { globals: { onAct: (m: string, p: any) => callsA.push({ m, p }) } })

  await ctxA.module.exports.fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: 8 })
  assert.ok(callsA.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `refused fight in Nether must seal shelter(box); calls=${JSON.stringify(callsA)}`)
  assert.equal(callsA.some(c => c.m === 'refuge'), false, `refused fight in Nether must NEVER call refuge; calls=${JSON.stringify(callsA)}`)

  // Part B: OW cave y=48 hp=20 food=19 (0 food), fight refused "нет запаса еды" -> no post-fight chain open refuge!
  const callsB: Array<{ m: string; p: any }> = []
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 19,
      pos: { x: 212, y: 48, z: -82 },
      inventory: { stone_sword: 1, stone_pickaxe: 1, dirt: 2 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 2, armed: true, verdict: 'драться',
      first: { name: 'zombie', dist: 4, ranged: false },
      fight: {
        first: { name: 'zombie', dist: 4, ranged: false },
        order: [{ name: 'zombie', dist: 4, ranged: false }, { name: 'zombie', dist: 6, ranged: false }]
      }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 2;
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'fight') return { status: 'done', detail: { swings: 0, kills: [], stopped: 'нет запаса еды после восстановления сытости' } };
      if (m === 'flee') { state.health = 17; return { status: 'interrupted', code: 'TACTICAL', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }) } })

  await ctxB.module.exports.answerThreat('mob_attack', 'zombie')
  assert.ok(callsB.some(c => c.m === 'flee'), `refused cave fight without blocks must flee; calls=${JSON.stringify(callsB)}`)
  assert.equal(callsB.some(c => c.m === 'refuge'), false, `answerThreat must NOT fall into post-fight chain open refuge after refused fight; calls=${JSON.stringify(callsB)}`)
})

// ============================================================================
// W202-2 (w201-l25/s3@21.1m: fortress stairs/fence y=77 under 4 Blazes):
//   When 1st shelter(box) fails "клетка не закрывается целыми стенами", rest()
//   steps 3 bl. onto a flat tile (descent:false, maxFallHp:0) and retries
//   shelter(box), sealing cleanly!
// ============================================================================

test('W202-2: rest() under Blazes steps 3 bl. (maxFallHp:0) and retries shelter(box) after unclosable stair cell', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let boxN = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 9, food: 20, onFire: false,
      pos: { x: 83, y: 77, z: 12 },
      inventory: { nether_bricks: 34, cobblestone: 52, cooked_mutton: 4, iron_pickaxe: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 4, armed: true,
      first: { name: 'blaze', dist: 8, ranged: true },
      fight: {
        first: { name: 'blaze', dist: 8, ranged: true },
        order: [
          { name: 'blaze', dist: 8, ranged: true },
          { name: 'blaze', dist: 10, ranged: true },
          { name: 'blaze', dist: 12, ranged: true },
          { name: 'blaze', dist: 14, ranged: true }
        ]
      }
    };
    died = false; resting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') {
        const n = nextBox();
        if (n === 1) return { status: 'done', detail: { sealed: false, stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } };
        state.health = 16;
        return { status: 'done', detail: { sealed: true } };
      }
      if (m === 'goto') {
        state.pos.x = p.x;
        state.pos.z = p.z;
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }), nextBox: () => ++boxN } })

  await ctx.module.exports.rest(16)
  const step = calls.find(c => c.m === 'goto')
  assert.ok(step, `must step 3 bl. off unclosable stair/fence cell; calls=${JSON.stringify(calls)}`)
  assert.equal(step.p?.descent, false)
  assert.equal(step.p?.maxFallHp, 0)
  const dist = Math.abs(Number(step.p.x) - 83) + Math.abs(Number(step.p.z) - 12)
  assert.equal(dist, 3, `step off unclosable stair cell must be 3 bl.; got dist=${dist}`)
  assert.equal(calls.filter(c => c.m === 'shelter' && c.p?.mode === 'box').length, 2, `must retry shelter(box) immediately after 3-bl. step; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'ne_burrow' || c.m === 'refuge'), false, `must not fall into ne_burrow/refuge once 2nd shelter(box) seals; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W202-3 (w201-l3/s2 CraftPortalKit 8m -> 900-bl. food drift to (-803,-447);
//         w201-l3/s4 smeltAll 3x spam on "не из чего плавить"):
// ============================================================================

test('W202-3: foodRun caps empty surface walks at 3 with portal kit ready and smeltAll breaks on first non-furnace failure', async () => {
  // Part A: foodRun with water_bucket + flint_and_steel, hp=10, food=13, 0 food, empty surface -> stops after 3 walks!
  let walks = 0
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 10, food: 13,
      pos: { x: -100, y: 64, z: -350 },
      inventory: {
        water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2,
        crafting_table: 1, cobblestone: 60, stone_sword: 1
      },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: true, night: false, dusk: false, inWater: false, inLava: false, onFire: false, foes: 0 };
    known.portal = null;
    died = false; strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    unclutter = async () => {};
    nightGuard = async () => {};
    recoverGuard = async () => {};
    toSurface = async () => true;
    walkAway = async (d) => {
      onWalk();
      state.pos.x -= d;
      return { status: 'done', detail: {} };
    };
    act = async (m) => {
      if (m === 'observe') return { status: 'done', detail: { entities: [], blocks: [] } };
      return { status: 'done', detail: {} };
    };
    module.exports = { foodRun };
  `, { globals: { onWalk: () => { walks++ } } })

  await ctxA.module.exports.foodRun()
  await ctxA.module.exports.foodRun()
  assert.equal(walks, 3, `foodRun with portal kit ready (hp=10, food=13) must cap consecutive empty walks at 3 instead of marching 900 bl.; got ${walks}`)

  // Part B: smeltAll breaks after 1st "не из чего плавить" failure instead of repeating 3x
  let smeltCalls = 0
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 16,
      pos: { x: 189, y: 69, z: -144 },
      inventory: { beef: 2, coal: 8, cobblestone: 134, oak_planks: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: true, night: false, inWater: false, inLava: false, onFire: false, foes: 0 };
    died = false; strategyInterrupted = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    act = async (m) => {
      if (m === 'smelt') {
        onSmelt();
        return { status: 'failed', code: 'FAILED', error: 'не из чего плавить cooked_beef: нужен beef' };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { smeltAll };
  `, { globals: { onSmelt: () => { smeltCalls++ } } })

  await ctxB.module.exports.smeltAll('beef', 'cooked_beef', { max: 2 })
  assert.equal(smeltCalls, 1, `smeltAll must stop on 1st "не из чего плавить" error instead of repeating 3x; got ${smeltCalls}`)
})

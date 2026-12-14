'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W180-1 (w179-l3 s3@18.6m Zombie in OW: hp=10.93 built sealed коробка with
//   0 damage taken -> tunnelAway checked hp<=10 && stayed -> smashed open all
//   4 walls into Zombies -> hp 11->5->0):
//   At hp<=11 inside a freshly built sealed коробка/box (0 damage taken),
//   tunnelAway MUST stay sealed (shelter enter / wait) and NEVER tunnel out!
// ============================================================================

test('W180-1: tunnelAway at hp=10.93 in freshly sealed box stays sealed instead of tunneling into Zombies', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 10.93, food: 17,
      pos: { x: 86, y: 21, z: -19 },
      inventory: { stone_pickaxe: 2, cobblestone: 120, stone_sword: 1 }
    };
    sit = {
      surface: false, night: true, inWater: false, inLava: false,
      foes: 1, armed: true, work: { sealed: true },
      fight: { first: { name: 'zombie', dist: 4.2 }, order: [{ name: 'zombie', dist: 4.2 }] }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 1;
    act = async (m, p) => {
      onAct(m, p);
      if (m === 'refuge') return { status: 'done', detail: { code: 'NO_FOOD', how: 'коробка', hp0: 10.93, hp: 10.93, box: { sealed: true } } };
      if (m === 'shelter') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { refugeRun };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.refugeRun('бьёт невидимый, хп 11', { minHp: 18, maxSeconds: 60 })
  assert.equal(calls.some(c => c.m === 'tunnel'), false, `must NOT smash open sealed box at hp=10.93; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'enter' && c.p?.depth === 2), `expected shelter(enter,2); calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W180-2 (w179-l3 s3@18.6m: mobInTheWay called wait(3) unsealed at walls=0/4
//   4.2 bl. from Zombie -> hp 11->5 TACTICAL -> DIED):
//   A) mobInTheWay when unsealed underground at hp<=12 with foes=0 flees
//      instead of standing still in wait(3).
//   B) tunnelAway when unsealed tunnel hits open MOB_BLOCKED without rockBetween
//      runs flee(15) instead of returning false into wait(3).
// ============================================================================

test('W180-2: mobInTheWay and tunnelAway flee instead of wait(3) when unsealed near underground Zombie', async () => {
  // Subcase A: mobInTheWay after dig_down zombie stop, unsealed at hp=11
  const mobActs: string[] = []
  const mobCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 10.93, food: 17,
      pos: { x: 86, y: 21, z: -22 },
      inventory: { stone_pickaxe: 2, cobblestone: 120, stone_sword: 1 }
    };
    sit = {
      surface: false, night: true, inWater: false, inLava: false,
      foes: 0, armed: true, work: { sealed: false, walls: 0 }
    };
    died = false;
    log = () => {};
    sense = async () => {};
    answerThreat = async () => { onAct('answerThreat'); };
    act = async (m) => { onAct(m); return { status: 'done', detail: {} }; };
    module.exports = { mobInTheWay };
  `, { globals: { onAct: (m: string) => mobActs.push(m) } })

  const handled = await mobCtx.module.exports.mobInTheWay({
    status: 'done',
    detail: { stopped: 'zombie в 8.8 бл. сверху, дойдёт до меня за 11 шаг. — закрыться не вышло' }
  })
  assert.equal(handled, true)
  assert.ok(mobActs.includes('flee'), `unsealed mobInTheWay must flee instead of wait(3); acts=${JSON.stringify(mobActs)}`)
  assert.equal(mobActs.includes('wait'), false, `must NEVER call wait(3) unsealed near Zombie; acts=${JSON.stringify(mobActs)}`)

  // Subcase B: tunnelAway at hp=12 (pocket) hits open zombie without rockBetween -> flees
  const tunActs: string[] = []
  const tunCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 12, food: 17,
      pos: { x: 86, y: 21, z: -22 },
      inventory: { stone_pickaxe: 2, cobblestone: 120 }
    };
    sit = {
      surface: false, night: true, inWater: false, inLava: false,
      foes: 1, work: { sealed: false }
    };
    died = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 1;
    act = async (m) => {
      onAct(m);
      if (m === 'tunnel') {
        return {
          status: 'done',
          detail: { walked: 0, stopped: 'zombie в 4.2 блоках впереди, дойдёт до меня за 5 шаг., закрыться не вышло' }
        };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { tunnelAway };
  `, { globals: { onAct: (m: string) => tunActs.push(m) } })

  const retreated = await tunCtx.module.exports.tunnelAway('NO_FOOD', { how: 'pocket', hp: 12, stayed: false })
  assert.equal(retreated, true)
  assert.ok(tunActs.includes('flee'), `tunnelAway hitting open zombie must flee; acts=${JSON.stringify(tunActs)}`)
})

// ============================================================================
// W180-3 (w179-l3 s2@150m NO_FOOD=32 in Nether ReturnHome at hp=10, food=9,
//   0 food, foes=1):
//   fight(нечем восстановить здоровье) -> fightOrLeave -> refugeRun(NO_FOOD)
//   -> afterRefuge -> fightOrLeave looped 32x in 1s!
//   Both fightOrLeave (no-heal refusal) and refugeRun->afterRefuge (NO_FOOD)
//   MUST break the recursion with flee() and <=1 refuge call.
// ============================================================================

test('W180-3: fightOrLeave and refugeRun(NO_FOOD)->afterRefuge break mutual NO_FOOD=32 recursion via flee', async () => {
  // Subcase A: fightOrLeave refused with "нечем восстановить здоровье" at hp=10, food=9, 0 food
  const fCalls: string[] = []
  const fCtx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 10, food: 9,
      pos: { x: 37, y: 52, z: -55 },
      inventory: { stone_sword: 1, stone_pickaxe: 3, netherrack: 200 }
    };
    sit = {
      surface: false, inWater: false, inLava: false,
      foes: 1, armed: true, verdict: 'бить',
      fight: { first: { name: 'zombified_piglin', dist: 5 }, order: [{ name: 'zombified_piglin', dist: 5 }] }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m) => {
      onAct(m);
      if (fCount() > 10) throw new Error('infinite NO_FOOD recursion detected');
      if (m === 'fight') return { status: 'done', detail: { swings: 0, kills: [], stopped: 'нечем восстановить здоровье' } };
      if (m === 'refuge') return { status: 'done', detail: { code: 'NO_FOOD', how: 'pocket', hp: 10 } };
      return { status: 'done', detail: {} };
    };
    module.exports = { fightOrLeave };
  `, { globals: { onAct: (m: string) => fCalls.push(m), fCount: () => fCalls.length } })

  await fCtx.module.exports.fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: 7 })
  assert.deepEqual(fCalls, ['fight', 'flee'], `fightOrLeave no-heal refusal must flee immediately, not recurse into refuge; calls=${JSON.stringify(fCalls)}`)

  // Subcase B: refugeRun returns NO_FOOD at hp=10, food=9, 0 food -> afterRefuge flees, 0 fight / 0 boxAndDown
  const rCalls: string[] = []
  const rCtx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 10, food: 9,
      pos: { x: 37, y: 52, z: -55 },
      inventory: { stone_sword: 1, stone_pickaxe: 3, netherrack: 200 }
    };
    sit = {
      surface: false, inWater: false, inLava: false,
      foes: 1, armed: true, verdict: 'бить',
      fight: { first: { name: 'zombified_piglin', dist: 5 }, order: [{ name: 'zombified_piglin', dist: 5 }] }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m) => {
      onAct(m);
      if (rCount() > 10) throw new Error('infinite NO_FOOD recursion detected');
      if (m === 'refuge') return { status: 'done', detail: { code: 'NO_FOOD', how: 'pocket', hp: 10 } };
      if (m === 'fight') return { status: 'done', detail: { swings: 0, kills: [], stopped: 'нечем восстановить здоровье' } };
      return { status: 'done', detail: {} };
    };
    module.exports = { refugeRun };
  `, { globals: { onAct: (m: string) => rCalls.push(m), rCount: () => rCalls.length } })

  await rCtx.module.exports.refugeRun('враг в Аду', { minHp: 16 })
  assert.equal(rCalls.filter(c => c === 'refuge').length, 1, `must not re-enter refuge/boxAndDown after NO_FOOD; calls=${JSON.stringify(rCalls)}`)
  assert.equal(rCalls.includes('fight'), false, `must not launch fight after NO_FOOD at hp=10/0 food; calls=${JSON.stringify(rCalls)}`)
  assert.ok(rCalls.includes('flee'), `must flee after NO_FOOD; calls=${JSON.stringify(rCalls)}`)
})

// ============================================================================
// W180-4 (w179-l3 s4@138.8m, #887: Blaze fire at hp=10 -> rest() ran ne_burrow
//   BEFORE escape_fire -> burned hp 10->1 inside ne_burrow -> DIED):
//   rest() in Nether while burning without Fire Resistance MUST run
//   escape_fire BEFORE ne_burrow (and flee instead of ne_burrow if still on fire).
// ============================================================================

test('W180-4: rest() in Nether while burning without FR runs escape_fire BEFORE ne_burrow', async () => {
  const runCase = async ({ staysOnFire }: { staysOnFire: boolean }) => {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether', health: 10, food: 17, fireResistance: false,
        pos: { x: 49, y: 56, z: -180 },
        inventory: { stone_pickaxe: 2, cobblestone: 96, netherrack: 200 },
        playPolicy: { mode: 'speedrun' }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false,
        onFire: true, buried: false, foes: 2
      };
      known.netherPortal = { x: 0, y: 70, z: 0 };
      died = false;
      resting = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      setRestIdleUntil = () => {};
      returnFromNether = async () => { onAct('returnFromNether'); return false; };
      act = async (m) => {
        onAct(m);
        if (m === 'escape_fire' && !staysBurning) { sit.onFire = false; }
        if (m === 'ne_burrow') return { status: 'done', detail: { ok: true } };
        return { status: 'done', detail: {} };
      };
      module.exports = { rest };
    `, { globals: { staysBurning: staysOnFire, onAct: (m: string) => calls.push(m) } })

    await ctx.module.exports.rest(16)
    return calls
  }

  // Subcase A: escape_fire extinguishes -> escape_fire strictly BEFORE ne_burrow
  const ext = await runCase({ staysOnFire: false })
  assert.equal(ext[0], 'escape_fire', `escape_fire must run FIRST; calls=${JSON.stringify(ext)}`)
  assert.equal(ext[1], 'ne_burrow', `ne_burrow may run once extinguished; calls=${JSON.stringify(ext)}`)

  // Subcase B: still burning after escape_fire -> NEVER ne_burrow while burning, use flee!
  const still = await runCase({ staysOnFire: true })
  assert.equal(still[0], 'escape_fire', `escape_fire must run FIRST; calls=${JSON.stringify(still)}`)
  assert.equal(still.includes('ne_burrow'), false, `must NEVER run ne_burrow while still burning without FR; calls=${JSON.stringify(still)}`)
  assert.ok(still.includes('flee'), `must flee if still burning without FR; calls=${JSON.stringify(still)}`)
})

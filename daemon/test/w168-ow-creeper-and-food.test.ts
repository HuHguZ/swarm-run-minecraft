'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignSocket, campaignVm } from './campaign-source'

// ============================================================================
// W168-1 (w167-l3-fullrun s4@17.3m): underground in a cave/tunnel (!sit.surface),
// answerThreat must NEVER melee-charge a Creeper (e.g. after tunnel stopped on
// "creeper в 5.6 бл. позади") -> flee to 7+ bl. (or refuge cover if cornered).
// ============================================================================

test('W168-1: answerThreat flees (or takes cover if cornered) from underground creeper instead of melee fight', async () => {
  // Subcase A: exact W167 S4@17.3m state (cave y=15, creeper 5.6 bl., hp=20, armed) -> flee, 0 fight!
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 20, food: 19, armor: {},
        pos: { x: 253, y: 15, z: -197 }, inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 60 } };
      sit = { surface: false, foes: 1, armed: true, verdict: 'бить', inWater: false,
        fight: { first: { name: 'creeper', dist: 5.6, ranged: false, swelling: false },
                 order: [{ name: 'creeper', dist: 5.6, ranged: false, swelling: false }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      act = async (method) => {
        onCall(method);
        return { status: 'done', detail: { mode: 'оторвался', ran: 9 } };
      };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.deepEqual(calls, ['flee'], 'underground creeper at 5.6 bl. must trigger flee, never melee fight')
  }

  // Subcase B: cornered in dead-end tunnel -> escalates to refuge cover, still 0 melee fight!
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 20, food: 19, armor: {},
        pos: { x: 253, y: 15, z: -197 }, inventory: { stone_sword: 1, cobblestone: 60 } };
      sit = { surface: false, foes: 1, armed: true, verdict: 'бить', inWater: false,
        fight: { first: { name: 'creeper', dist: 4.5, ranged: false, swelling: false },
                 order: [{ name: 'creeper', dist: 4.5, ranged: false, swelling: false }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      refugeRun = async () => { onCall('refuge'); return { status: 'done', detail: { how: 'box' } }; };
      act = async (method) => {
        onCall(method);
        if (method === 'flee') return { status: 'done', detail: { cornered: true } };
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.deepEqual(calls, ['flee', 'refuge'], 'cornered underground creeper must escalate to refuge, never melee fight')
  }

  // Subcase C: open daytime surface (sit.surface=true) non-swelling creeper preserves surface combat
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 20, food: 20, armor: {},
        pos: { x: 10, y: 65, z: 10 }, inventory: { stone_sword: 1 } };
      sit = { surface: true, foes: 1, armed: true, verdict: 'бить', inWater: false,
        fight: { first: { name: 'creeper', dist: 5.6, ranged: false, swelling: false },
                 order: [{ name: 'creeper', dist: 5.6, ranged: false, swelling: false }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      act = async (method) => {
        onCall(method);
        if (method === 'fight') { sit.fight.order = []; sit.foes = 0; }
        return { status: 'done', detail: { kills: ['creeper'], swings: 3 } };
      };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.equal(calls[0], 'fight', 'open surface non-swelling creeper retains normal surface fight')
  }
})

// ============================================================================
// W168-2a (w167-l3-fullrun s3@35..37m): nightWorkStep must NOT dig_down stairs
// deeper into dark caves when carrying 0 food and wounded (hp <= 10) or hungry
// (food < 16).
// ============================================================================

test('W168-2a: nightWorkStep skips dig_down when carrying 0 food and hp<=10 or food<16, but digs normally when fed/healthy', async () => {
  const runCase = async (hp: number, food: number, extraInv: Record<string, number> = {}) => {
    const digDownCalls: any[] = []
    const tunnelCalls: any[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: ${hp}, food: ${food},
        pos: { x: 404, y: 61, z: -230 },
        inventory: ${JSON.stringify({ stone_pickaxe: 2, cobblestone: 64, water_bucket: 1, flint_and_steel: 1, crafting_table: 1, torch: 8, ...extraInv })}
      };
      sit = { surface: false, night: true, foes: 0, inWater: false, buried: false, pickLeft: 200,
        work: { sealed: true, walls: 4, roof: true, floor: true, block: 12, sky: 0 } };
      died = false;
      strategyInterrupted = false;
      sense = async () => {};
      refresh = async () => {};
      readMemory = async () => {};
      log = () => {};
      act = async (method, params) => {
        if (method === 'dig_down') onDigDown(params);
        if (method === 'tunnel') onTunnel(params);
        return { status: 'done', detail: {} };
      };
      module.exports = { nightWorkStep };
    `, {
      env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '0', ND_OW_HEAR: '0' },
      socket: campaignSocket(() => ({ status: 'done', detail: {} })),
      globals: {
        onDigDown: (p: any) => digDownCalls.push(p),
        onTunnel: (p: any) => tunnelCalls.push(p)
      }
    })
    await ctx.module.exports.nightWorkStep()
    return { digDownCalls, tunnelCalls }
  }

  // Exact W167 S3@35m state: hp=7, food=20, 0 food items at y=61 -> must NOT dig_down deeper into zombie caves!
  const wounded = await runCase(7, 20)
  assert.equal(wounded.digDownCalls.length, 0, 'hp=7 with 0 food at y=61 must NOT dig_down into caves')

  // Hungry without food: hp=20, food=12, 0 food items at y=61 -> must NOT dig_down deeper!
  const hungry = await runCase(20, 12)
  assert.equal(hungry.digDownCalls.length, 0, 'food=12 with 0 food at y=61 must NOT dig_down deeper')

  // Healthy + fed (or carrying food): digs down normally!
  const healthy = await runCase(20, 20)
  assert.ok(healthy.digDownCalls.length >= 1, 'healthy fed bot must dig_down normally in nightWork')
})

// ============================================================================
// W168-2b (w167-l3-fullrun s3@44.4m): at hp <= 4 under foes, NEVER sit still
// in wait(6) on a stale inSealedBurrow() latch when sit.work.sealed !== true!
// ============================================================================

test('W168-2b: answerThreat at hp=3 under 2 zombies ignores stale inSealedBurrow latch when walls are unsealed', async () => {
  // Subcase A: stale markSealedBurrow() while sit.work.sealed === false at hp=3, 2 zombies -> must NOT call wait(6)!
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 3, food: 16, armor: {},
        pos: { x: 409, y: 26, z: -241 }, inventory: { stone_sword: 1, stone_pickaxe: 1, cobblestone: 64 } };
      sit = { surface: false, night: false, foes: 2, armed: true, inWater: false,
        work: { sealed: false, walls: 2, roof: false, floor: true },
        fight: { first: { name: 'zombie', dist: 3.5, ranged: false },
                 order: [{ name: 'zombie', dist: 3.5, ranged: false }, { name: 'zombie', dist: 4.5, ranged: false }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      markSealedBurrow();
      refugeRun = async () => { onCall('refuge'); return { status: 'done', code: 'NO_FOOD', detail: { code: 'NO_FOOD', how: 'none' } }; };
      act = async (method) => {
        onCall(method);
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat, inSealedBurrow };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.ok(!calls.includes('wait'), `must NEVER sit in wait(6) when sit.work.sealed===false at hp=3, got: ${calls.join(',')}`)
    assert.equal(ctx.module.exports.inSealedBurrow(), false, 'must reset stale sealed burrow latch when walls are unsealed')
    assert.ok(calls.includes('refuge') || calls.includes('flee'), `must take refuge/flee instead of waiting, got: ${calls.join(',')}`)
  }

  // Subcase B: genuinely sealed (sit.work.sealed === true) and zombies outside (>2.8 bl.) -> safely stays inside (wait)
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 3, food: 16, armor: {},
        pos: { x: 409, y: 26, z: -241 }, inventory: { stone_sword: 1 } };
      sit = { surface: false, night: false, foes: 2, armed: true, inWater: false,
        work: { sealed: true, walls: 4, roof: true, floor: true },
        fight: { first: { name: 'zombie', dist: 5.0, ranged: false },
                 order: [{ name: 'zombie', dist: 5.0, ranged: false }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      act = async (method) => {
        onCall(method);
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.deepEqual(calls, ['wait'], 'genuinely sealed shelter (sit.work.sealed===true, foe>2.8) stays safely inside')
  }
})

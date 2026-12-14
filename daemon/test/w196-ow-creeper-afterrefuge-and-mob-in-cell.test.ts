'use strict'
// Wave 196 Overworld / danger / guards / loopSelect regression tests (pure behavioral, 0 source-regex):
// - W196-1: refugeRun(TACTICAL) -> afterRefuge() with nearby Creeper+Zombie seals shelter(box) (or flees if mob in cell / unsealed) instead of open refuge (w195-l3/s2@47.7m)
// - W196-2: loopSelect() & rest() skip shelter(box)/ne_burrow and flee immediately when a melee mob is inside our cell (dist<=1.9) or box returns "в клетке стоит" (w195-l25/s1@60.2m)
// - W196-3: rest() skips shelter(box)/ne_burrow and flees on open parapet under >=5 Blazes or when box fails "клетка не закрывается" (w195-l25/s3@34.4m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W196-1 (w195-l3/s2@47.7m Zombie + Creeper at y=-52, hp=9, 534 blocks):
//   A) After TACTICAL-interrupted refuge with Creeper (5 bl.) + Zombie (4 bl.)
//      and >=6 blocks, afterRefuge() seals fast shelter({ mode: 'box' }) +
//      markSealedBurrow() instead of running another open act('refuge')!
//   B) When a Zombie is inside our cell (dist=1.4) or shelter(box) fails to
//      seal after TACTICAL refuge, afterRefuge() runs flee(15) — NEVER open refuge!
// ============================================================================

test('W196-1: afterRefuge with nearby Creeper seals shelter(box) or flees after TACTICAL refuge instead of open refuge', async () => {
  const runCase = async ({ mobDist, boxSealed }: { mobDist: number; boxSealed: boolean }) => {
    const calls: Array<{ m: string; p: any }> = []
    let burrowMarked = false
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 17, food: 20,
        pos: { x: 77, y: -52, z: -71 },
        inventory: { cobblestone: 278, cobbled_deepslate: 256, stone_pickaxe: 8, cooked_mutton: 4 },
        playPolicy: { mode: 'speedrun' }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false,
        onFire: false, buried: false, foes: 2,
        first: { name: 'zombie', dist: mobDistIn, ranged: false },
        fight: {
          first: { name: 'zombie', dist: mobDistIn, ranged: false },
          order: [
            { name: 'zombie', dist: mobDistIn, ranged: false },
            { name: 'creeper', dist: 5, ranged: false }
          ]
        }
      };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      tunnelAway = async () => false;
      markSealedBurrow = () => { onBurrow(); };
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'refuge') {
          state.health = 9;
          return { status: 'interrupted', code: 'TACTICAL', detail: { how: 'бегство', hp: 9 } };
        }
        if (m === 'shelter' && p.mode === 'box') {
          return { status: 'done', detail: { sealed: boxSealedIn, stopped: boxSealedIn ? undefined : 'в клетке стоит zombie' } };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { refugeRun };
    `, {
      globals: {
        mobDistIn: mobDist,
        boxSealedIn: boxSealed,
        onAct: (m: string, p: any) => calls.push({ m, p }),
        onBurrow: () => { burrowMarked = true }
      }
    })

    await ctx.module.exports.refugeRun('побег от крипера прерван тактикой в пещере — закрываюсь и лечусь', { minHp: 18, maxSeconds: 30, stayIn: true })
    return { calls, burrowMarked }
  }

  // Part A: clear cell (dist=4) + 534 blocks -> seals fast shelter(box), 0 second refuge calls!
  const boxed = await runCase({ mobDist: 4, boxSealed: true })
  assert.equal(boxed.calls.filter(c => c.m === 'refuge').length, 1, `must NOT call a 2nd open refuge after TACTICAL; calls=${JSON.stringify(boxed.calls)}`)
  assert.ok(boxed.calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `must seal shelter(box); calls=${JSON.stringify(boxed.calls)}`)
  assert.equal(boxed.burrowMarked, true, 'must call markSealedBurrow() once sealed')

  // Part B: mob inside cell (dist=1.4) -> skips shelter(box), runs flee(15), 0 second refuge calls!
  const occupied = await runCase({ mobDist: 1.4, boxSealed: false })
  assert.equal(occupied.calls.filter(c => c.m === 'refuge').length, 1, `must NOT call a 2nd open refuge when mob in cell; calls=${JSON.stringify(occupied.calls)}`)
  assert.equal(occupied.calls.some(c => c.m === 'shelter'), false, `must skip shelter(box) when mob is at dist=1.4; calls=${JSON.stringify(occupied.calls)}`)
  assert.ok(occupied.calls.some(c => c.m === 'flee'), `must flee immediately when mob is in cell; calls=${JSON.stringify(occupied.calls)}`)

  // Part C: shelter(box) failed after TACTICAL -> falls back to flee(15), NOT a 2nd open refuge!
  const boxFailed = await runCase({ mobDist: 3.5, boxSealed: false })
  assert.equal(boxFailed.calls.filter(c => c.m === 'refuge').length, 1, `must NOT loop into 2nd refuge after box fails; calls=${JSON.stringify(boxFailed.calls)}`)
  assert.ok(boxFailed.calls.some(c => c.m === 'flee'), `must flee when shelter(box) fails after TACTICAL; calls=${JSON.stringify(boxFailed.calls)}`)
})

// ============================================================================
// W196-2 (w195-l25/s1@60.2m: Zombified Piglin inside cell broke shelter(box)
//   and 0-pickaxe rest() wasted a turn on ne_burrow before flee -> DIED):
//   A) loopSelect() at hp=5 skips shelter(box) and flees immediately when
//      a melee mob is at dist<=1.9, AND flees (skipping refuge) if box returns
//      "в клетке стоит zombified_piglin".
//   B) rest() in Nether at hp=5 with 8 zombified_piglin (dist=1.2) and 0
//      pickaxes skips shelter(box) and ne_burrow, fleeing immediately!
// ============================================================================

test('W196-2: loopSelect and rest skip shelter(box)/ne_burrow and flee when a melee mob occupies the cell', async () => {
  const selSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const runSelect = async (mobDist: number | undefined) => {
    const calls: string[] = []
    const st: any = {
      dimension: 'the_nether', health: 5, food: 20, pos: { x: -106, y: 60, z: 17 },
      fireResistance: false, tactics: { threatLevel: 3, state: {} }
    }
    const sit: any = {
      inLava: false, onFire: false, foes: 8, inWater: false, surface: false,
      first: mobDist !== undefined ? { name: 'zombified_piglin', dist: mobDist, ranged: false } : {},
      fight: mobDist !== undefined ? { first: { name: 'zombified_piglin', dist: mobDist, ranged: false }, order: [{ name: 'zombified_piglin', dist: mobDist, ranged: false }] } : { order: [] }
    }
    const ctx = cjsContext({
      only: null, state: st, sit, died: false, known: {}, memorySnapshot: { places: {} },
      fightGearWanted: false, homeForGearState: null,
      STAGES: [{ name: 'nether', needed: () => true }],
      OTHER_WORLD: new Set(['nether']),
      READY: { nether: () => false },
      gameClock: { now: () => 3_600_000 },
      dim: () => 'the_nether',
      setStage () {}, log () {},
      have: (pat: any) => (typeof pat?.test === 'function' && pat.test('blackstone') ? 35 : 0),
      goldOn: () => true,
      bastionPearlsPending: () => false,
      netherRetryState: () => 'retry',
      netherLack: () => 'кирка',
      fightReady: () => false,
      fightLack: () => '',
      intelligence: { select: async () => null },
      continueFortressChoice: async () => false,
      act: async (m: string) => {
        calls.push(m)
        if (m === 'shelter') return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: в клетке стоит zombified_piglin' } }
        return { status: 'done', detail: {} }
      }
    })
    const loopSelect = vm.runInNewContext(`${selSrc}; loopSelect`, ctx)
    await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
    return calls
  }

  // Subcase A1: mob known at dist=1.2 -> skips shelter(box) & refuge, immediate flee!
  const knownMob = await runSelect(1.2)
  assert.deepEqual(knownMob, ['flee'], `must skip shelter(box) and flee immediately when mob dist=1.2; calls=${JSON.stringify(knownMob)}`)

  // Subcase A2: dist unknown -> shelter(box) returns "в клетке стоит zombified_piglin" -> immediate flee, NO refuge!
  const boxOccupied = await runSelect(undefined)
  assert.deepEqual(boxOccupied, ['shelter', 'flee'], `when box reports occupied cell, must immediately flee and skip refuge; calls=${JSON.stringify(boxOccupied)}`)

  // Subcase B: rest() in Nether with 0 pickaxes and Zombified Piglin inside cell -> skips box & ne_burrow, immediate flee!
  const restCalls: string[] = []
  const rCtx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 5, food: 20, fireResistance: false, onFire: false,
      pos: { x: -106, y: 60, z: 17 },
      inventory: { blackstone: 35, cobblestone: 18, cobbled_deepslate: 61, cooked_mutton: 6 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false, foes: 8,
      first: { name: 'zombified_piglin', dist: 1.2, ranged: false },
      fight: {
        first: { name: 'zombified_piglin', dist: 1.2, ranged: false },
        order: [{ name: 'zombified_piglin', dist: 1.2, ranged: false }]
      }
    };
    died = false; resting = false; fighting = false;
    log = () => {}; sense = async () => {}; refresh = async () => {}; setRestIdleUntil = () => {};
    act = async (m) => {
      onAct(m);
      if (m === 'flee') { state.health = 16; }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onAct: (m: string) => restCalls.push(m) } })

  await rCtx.module.exports.rest(16)
  assert.equal(restCalls[0], 'flee', `rest() with mob in cell & 0 pickaxes must immediately flee; calls=${JSON.stringify(restCalls)}`)
  assert.equal(restCalls.includes('shelter'), false, `must skip shelter(box) with mob in cell; calls=${JSON.stringify(restCalls)}`)
  assert.equal(restCalls.includes('ne_burrow'), false, `must skip ne_burrow with mob in cell / 0 pickaxes; calls=${JSON.stringify(restCalls)}`)
})

// ============================================================================
// W196-3 (w195-l25/s3@34.4m: hp=5 under 6 Blazes on open parapet (84,78,10),
//   shelter(box) died on "клетка не закрывается целыми стенами"):
//   A) On open parapet (surface:true) under >=5 Blazes at hp=5, rest() skips
//      shelter(box) and ne_burrow and immediately flees!
//   B) On non-surface under 3 Blazes when shelter(box) fails "клетка не
//      закрывается целыми стенами", rest() skips slow ne_burrow and flees!
// ============================================================================

test('W196-3: rest() flees instead of stalling in shelter(box)/ne_burrow on open >=5-Blaze parapet or unclosable deck', async () => {
  const runBlazeRest = async ({ surface, foes }: { surface: boolean; foes: number }) => {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether', health: 5, food: 20, fireResistance: false, onFire: true,
        pos: { x: 84, y: 78, z: 10 },
        inventory: { stone_pickaxe: 2, netherrack: 200, cobblestone: 64, cooked_mutton: 4 }
      };
      sit = {
        surface: surfIn, night: false, inWater: false, inLava: false, onFire: true, buried: false, foes: foesIn,
        first: { name: 'blaze', dist: 8, ranged: true },
        fight: { first: { name: 'blaze', dist: 8, ranged: true }, order: [{ name: 'blaze', dist: 8, ranged: true }] }
      };
      died = false; resting = false; fighting = false;
      log = () => {}; sense = async () => {}; refresh = async () => {}; setRestIdleUntil = () => {};
      recentDryEscapeFire = () => true;
      act = async (m, p = {}) => {
        onAct(m);
        if (m === 'shelter' && p.mode === 'box') {
          return { status: 'done', detail: { sealed: false, stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } };
        }
        if (m === 'flee') { state.health = 16; }
        return { status: 'done', detail: {} };
      };
      module.exports = { rest };
    `, {
      globals: { surfIn: surface, foesIn: foes, onAct: (m: string) => calls.push(m) }
    })

    await ctx.module.exports.rest(16)
    return calls
  }

  // Part A: open parapet (surface:true) under 6 Blazes -> immediate flee, NO shelter(box), NO ne_burrow!
  const parapet = await runBlazeRest({ surface: true, foes: 6 })
  assert.equal(parapet[0], 'flee', `open parapet under 6 Blazes at hp=5 must flee immediately; calls=${JSON.stringify(parapet)}`)
  assert.equal(parapet.includes('shelter'), false, `must skip shelter(box) on open >=5-Blaze parapet; calls=${JSON.stringify(parapet)}`)
  assert.equal(parapet.includes('ne_burrow'), false, `must skip ne_burrow on open >=5-Blaze parapet; calls=${JSON.stringify(parapet)}`)

  // Part B: 3 Blazes on unclosable stair/ledge -> shelter(box) fails -> 3-bl. step retry + flee, NO ne_burrow!
  const unclosable = await runBlazeRest({ surface: false, foes: 3 })
  assert.equal(unclosable[0], 'shelter', `first attempt on unclosable stair must be shelter(box); calls=${JSON.stringify(unclosable)}`)
  assert.equal(unclosable.includes('flee'), true, `when shelter(box) fails unclosable, must flee instead of ne_burrow; calls=${JSON.stringify(unclosable)}`)
  assert.equal(unclosable.includes('ne_burrow'), false, `must NOT run ne_burrow on unclosable cell; calls=${JSON.stringify(unclosable)}`)
})

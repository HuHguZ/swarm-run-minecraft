'use strict'
// Wave 199 Overworld / danger / guards / loopSelect regression tests (pure behavioral, 0 source-regex):
// - W199-1: runDeepLava climbs all the way to surface (>=2 surface legs y=-54->+9->+64) and relocates 64 bl. sideways after 3 dry budgets (w198-l3/s2@66..140m)
// - W199-2: answerThreat ignores far Creeper at 11.5 bl. for creeperUnsafe and seals shelter(box) after heavy-damage underground creeper flee (w198-l3/s4@50.5m)
// - W199-3: fightOrLeave deep underground in OW (y=-50, hp=11, 0 food, 461 blocks) seals shelter(box) on noHealRefusal instead of blind flee (w198-l3/s3@66.6m)
// - W199-4: loopSelect breaks escape_fire -> wait(1):DAMAGE Ghast loop by stepping 6 bl. off cell, and rest() steps off unclosable cell at hp=9 before returnFromNether/refuge (w198-l25/s2@42.6m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { runDeepLava, resetDeepLavaMemory, type DeepLavaPort } from '../src/campaign/deep-lava'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W199-1 (w198-l3/s2@66..140m: 1x surface(120s) stopped halfway at y=+9 ->
//   DeepLavaPortal immediately dove back down into same barren y=-54 sector):
//   After 3 dry budgets, runDeepLava chains surface legs until y>=58 and then
//   walks 64 bl. horizontally on the surface to relocate to a fresh sector!
// ============================================================================

test('W199-1: runDeepLava completes multi-leg climb to surface and relocates 64 bl. sideways after 3 dry budgets', async () => {
  resetDeepLavaMemory()
  let clockMs = 100_000
  const pos = { x: 153, y: -54, z: 228 }
  const acts: Array<{ m: string; p: any }> = []
  let surfaceLeg = 0
  const makePort = (initialTurn?: number): DeepLavaPort => ({
    now: () => clockMs,
    stopped: () => false,
    position: () => ({ ...pos }),
    portal: () => false,
    water: () => true,
    hear: true,
    initialTurn,
    prepare: async () => {},
    cast: async () => ({ status: 'done', detail: {} }),
    act: async (m, p) => {
      acts.push({ m, p })
      clockMs += 2000
      if (m === 'observe') return { status: 'done', detail: { blocks: [] } }
      if (m === 'portal') return { status: 'done', detail: { heard: [] } }
      if (m === 'tunnel') {
        const d = String(p.direction || 'east')
        const step = Number(p.length) || 24
        if (d === 'north') pos.z -= step
        else if (d === 'east') pos.x += step
        else if (d === 'south') pos.z += step
        else if (d === 'west') pos.x -= step
        clockMs += 55_000
        return { status: 'done', detail: { walked: step, dug: step * 2 } }
      }
      if (m === 'surface') {
        surfaceLeg++
        // Leg 1 climbs y=-54 -> +9 (+63 bl., timeout); Leg 2 finishes +9 -> +64!
        pos.y = surfaceLeg === 1 ? 9 : 64
        return { status: 'done', detail: { stopped: surfaceLeg === 1 ? 'время вышло' : undefined } }
      }
      if (m === 'goto') {
        pos.x = Number(p.x ?? pos.x)
        pos.z = Number(p.z ?? pos.z)
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  })

  await runDeepLava(makePort(1), 60)
  clockMs += 1000
  await runDeepLava(makePort(), 60)
  clockMs += 1000
  const r3 = await runDeepLava(makePort(), 60)

  assert.equal(r3, 'сухие проходы на глубине без лавы — выхожу наверх для смены сектора')
  assert.equal(acts.filter(a => a.m === 'surface').length, 2, `must run 2 surface legs to climb y=-54->+9->+64; acts=${JSON.stringify(acts.filter(a => a.m === 'surface'))}`)
  assert.ok(pos.y >= 58, `must actually reach surface before returning; pos=${JSON.stringify(pos)}`)
  const relocGoto = acts.find(a => a.m === 'goto' && a.p?.surface === 'strict')
  assert.ok(relocGoto, `must relocate 64 bl. horizontally on surface after climbing out; acts=${JSON.stringify(acts.slice(-5))}`)
})

// ============================================================================
// W199-2 (w198-l3/s4@50.5m y=-54: CAST_UNSAFE creeper 11.5 bl. -> blind flee
//   dropped hp 20->3 into cave zombies -> DIED):
//   A) Far Creeper at dist=11.5 (not swelling) does NOT trigger creeperUnsafe flee!
//   B) Close Creeper at dist=4 whose flee drops hp 20->3 seals shelter(box)!
// ============================================================================

test('W199-2: answerThreat does not blind-flee a far 11.5-bl. Creeper and seals shelter(box) after heavy-damage creeper flee', async () => {
  // Part A: Creeper at 11.5 bl. -> NOT creeperUnsafe (does not call flee immediately)
  const callsA: string[] = []
  const ctxA = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 122, y: -54, z: -12 },
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 128 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 1, armed: true, verdict: 'драться',
      first: { name: 'creeper', dist: 11.5, ranged: false, swelling: false },
      fight: { first: { name: 'creeper', dist: 11.5, ranged: false, swelling: false }, order: [{ name: 'creeper', dist: 11.5, ranged: false, swelling: false }] }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    nearWalkers = async () => 0;
    act = async (m) => {
      onAct(m);
      if (m === 'fight') { sit.foes = 0; sit.fight.order = []; return { status: 'done', detail: { kills: ['creeper'], swings: 2, landed: 2 } }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string) => callsA.push(m) } })

  await ctxA.module.exports.answerThreat('mob_attack')
  assert.equal(callsA.includes('flee'), false, `far 11.5-bl. Creeper must NOT trigger blind creeperUnsafe flee; calls=${JSON.stringify(callsA)}`)

  // Part B: Close 4-bl. Creeper underground -> flee drops hp 20->3 -> immediately seals shelter(box)!
  const callsB: Array<{ m: string; p: any }> = []
  let burrowB = false
  const ctxB = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20,
      pos: { x: 122, y: -54, z: -12 },
      inventory: { stone_sword: 1, stone_pickaxe: 2, cobblestone: 128 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 2, armed: true, verdict: 'драться',
      first: { name: 'creeper', dist: 4, ranged: false, swelling: false },
      fight: { first: { name: 'creeper', dist: 4, ranged: false, swelling: false }, order: [{ name: 'creeper', dist: 4, ranged: false, swelling: false }, { name: 'zombie', dist: 5, ranged: false }] }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    markSealedBurrow = () => { onBurrow(); };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'flee') { state.health = 3; return { status: 'done', detail: {} }; }
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { answerThreat };
  `, { globals: { onAct: (m: string, p: any) => callsB.push({ m, p }), onBurrow: () => { burrowB = true } } })

  await ctxB.module.exports.answerThreat('mob_attack')
  assert.ok(callsB.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `after heavy-damage underground creeper flee (20->3), must seal shelter(box); calls=${JSON.stringify(callsB)}`)
  assert.equal(burrowB, true)
})

// ============================================================================
// W199-3 (w198-l3/s3@66.6m ReturnHomeForSupply at OW y=-51, hp=11, 0 food,
//   461 blocks -> fight refused "нечем восстановить здоровье" -> open flee -> DIED):
//   fightOrLeave deep underground in OW (y<0, hp<=12, >=6 blocks) seals fast
//   shelter(box) instead of blind open flee(20)!
// ============================================================================

test('W199-3: fightOrLeave deep underground in OW seals shelter(box) on noHealRefusal instead of blind open flee', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let burrowMarked = false
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 11, food: 13,
      pos: { x: 74, y: -50, z: 23 },
      inventory: { stone_sword: 1, netherrack: 205, cobblestone: 128, cobbled_deepslate: 128 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
      foes: 2, armed: true, verdict: 'бить',
      first: { name: 'zombie', dist: 4.5, ranged: false },
      fight: { first: { name: 'zombie', dist: 4.5, ranged: false }, order: [{ name: 'zombie', dist: 4.5, ranged: false }] }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    markSealedBurrow = () => { onBurrow(); };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'fight') return { status: 'done', detail: { swings: 0, kills: [], stopped: 'нечем восстановить здоровье' } };
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: true } };
      return { status: 'done', detail: {} };
    };
    module.exports = { fightOrLeave };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }), onBurrow: () => { burrowMarked = true } } })

  await ctx.module.exports.fightOrLeave({ timeoutSeconds: 45, retreatAtHealth: 7 })
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `must seal shelter(box) deep underground on noHealRefusal; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'flee'), false, `must NOT blind-flee once shelter(box) sealed; calls=${JSON.stringify(calls)}`)
  assert.equal(burrowMarked, true)
})

// ============================================================================
// W199-4 (w198-l25/s2@42.6m Ghast: 8x escape_fire -> wait(1):DAMAGE loop on
//   unclosable (-35,92,134), then hp=9 rest() fell into returnFromNether -> DIED):
//   A) loopSelect breaks escape_fire -> wait(1):DAMAGE loop by stepping 6 bl.
//      off the burning cell via goto(descent:false, maxFallHp:0)!
//   B) rest() at hp=9 in Nether after ne_burrow + shelter(box) unclosable
//      steps 5 bl. off the cell (maxFallHp:0) and retries shelter(box) BEFORE
//      returnFromNether() / refugeRun()!
// ============================================================================

test('W199-4: loopSelect steps off burning cell after wait:DAMAGE and rest() relocates unclosable cell at hp=9 before returnFromNether', async () => {
  // Part A: loopSelect
  const selSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  let nowT = 2_500_000
  const selCalls: Array<{ m: string; p: any }> = []
  const st: any = {
    dimension: 'the_nether', health: 12, food: 20, pos: { x: -35, y: 92, z: 134 },
    fireResistance: false, tactics: { threatLevel: 0, state: { fireResistance: false } }
  }
  const sit: any = { inLava: false, onFire: true, foes: 0, inWater: false, surface: true }
  const ctx = cjsContext({
    only: null, state: st, sit, died: false, known: {}, memorySnapshot: { places: {} },
    gameClock: { now: () => nowT },
    dim: () => 'the_nether',
    setStage () {}, log () {},
    have: () => 0,
    fireResNow: () => 0,
    sense: async () => {},
    markDryEscapeFire () {},
    recentDryEscapeFire: () => false,
    act: async (m: string, p: any = {}) => {
      selCalls.push({ m, p })
      if (m === 'wait') return { status: 'interrupted', code: 'DAMAGE', detail: {} }
      return { status: 'done', detail: {} }
    }
  })
  const loopSelect = vm.runInNewContext(`${selSrc}; loopSelect`, ctx)
  // Tick 1: escape_fire -> wait(1) takes DAMAGE
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  nowT += 300
  // Tick 2: MUST NOT call wait(1) again — steps 6 bl. off via goto(descent:false, maxFallHp:0)!
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(selCalls.filter(c => c.m === 'wait').length, 1, `must NOT repeat wait(1) after DAMAGE under Ghast; calls=${JSON.stringify(selCalls)}`)
  assert.ok(selCalls.some(c => c.m === 'goto' && c.p?.descent === false && c.p?.maxFallHp === 0), `must step 6 bl. off cell after wait:DAMAGE; calls=${JSON.stringify(selCalls)}`)

  // Part B: rest() at hp=9 on unclosable cell (-35,92,134) steps 5 bl. off and seals box before returnFromNether/refugeRun!
  const restCalls: Array<{ m: string; p: any }> = []
  let retCalled = false
  let refCalled = false
  let boxTries = 0
  const rCtx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 9, food: 20, fireResistance: false, onFire: true,
      pos: { x: -35, y: 92, z: 134 },
      inventory: { netherrack: 154, cooked_mutton: 4, iron_pickaxe: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: true, night: false, inWater: false, inLava: false, onFire: true, buried: false, foes: 0, work: { sealed: false } };
    known.netherPortal = { x: 11, y: 67, z: -13 };
    died = false; resting = false; fighting = false;
    log = () => {}; sense = async () => {}; refresh = async () => {}; setRestIdleUntil = () => {};
    recentDryEscapeFire = () => true;
    inSealedBurrow = () => false;
    markSealedBurrow = () => {};
    returnFromNether = async () => { onRet(); return false; };
    refugeRun = async () => { onRef(); return { status: 'done', detail: {} }; };
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'ne_burrow') return { status: 'done', detail: { ok: false, why: 'потолок открыт' } };
      if (m === 'shelter' && p.mode === 'box') {
        const n = bumpBox();
        if (n === 1) return { status: 'done', detail: { sealed: false, stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } };
        return { status: 'done', detail: { sealed: true } };
      }
      if (m === 'goto') { state.pos.x = p.x; state.pos.z = p.z; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, {
    globals: {
      onAct: (m: string, p: any) => restCalls.push({ m, p }),
      onRet: () => { retCalled = true },
      onRef: () => { refCalled = true },
      bumpBox: () => ++boxTries
    }
  })

  await rCtx.module.exports.rest(16)
  assert.ok(restCalls.some(c => c.m === 'goto' && c.p?.descent === false && c.p?.maxFallHp === 0), `at hp=9 on unclosable cell, rest() must step 5 bl. off via safe goto; calls=${JSON.stringify(restCalls)}`)
  assert.equal(boxTries, 2, `after stepping 5 bl. off unclosable cell, must retry shelter(box); boxTries=${boxTries}`)
  assert.equal(retCalled, false, 'must NOT launch returnFromNether once moved shelter(box) sealed')
  assert.equal(refCalled, false, 'must NOT launch open refugeRun once moved shelter(box) sealed')
})

'use strict'
// Wave 204 Overworld / loopNetherThreat / leaveWater behavioral tests (0 source-regex):
// - W204-1: loopNetherThreat NEVER calls fight or slow ne_burrow against piglin_brute — seals shelter(box) or flees (w203-l25/s1)
// - W204-2: loopNetherThreat seals instant shelter(box) BEFORE slow ne_burrow against angry Piglins at hp<=18 (w203-l25/s4, w203-l3/s3)
// - W204-3: leaveWater in deep flooded cave (y=19) with Drowned runs unstuck BEFORE dry-ledge goto and caps goto timeout<=15s (w203-l3/s1)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

function runLoopNetherThreat (opts: {
  hp: number
  blocks: number
  order: Array<{ name: string; dist: number; ranged: boolean }>
  boxSealed: boolean
}) {
  const calls: Array<{ m: string; p: any }> = []
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopNetherThreat')
  const ctx: any = vm.createContext(cjsContext({
    state: {
      dimension: 'the_nether', health: opts.hp, food: 20,
      pos: { x: 40, y: 64, z: 20 },
      inventory: { netherrack: opts.blocks, stone_pickaxe: 1 },
      tactics: { threatLevel: 2, activeAction: 'none' }
    },
    sit: {
      foes: opts.order.length, inLava: false, surface: false, armed: true, work: { sealed: false },
      first: opts.order[0] || {},
      fight: { first: opts.order[0] || {}, order: opts.order }
    },
    died: false,
    known: { fortress: null },
    blazeDugInAt: 0,
    memorySnapshot: { places: {} },
    gameClock: { now: () => 50_000 },
    dim: () => 'the_nether',
    y: () => 64,
    setStage: () => {},
    log: () => {},
    have: (pat: any) => (String(pat).includes('netherrack') ? opts.blocks : 0),
    goldOn: () => true,
    fireResReady: () => false,
    foodUnits: () => 8,
    rodsWanted: () => true,
    bastionPearlsPending: () => false,
    bastionSearchWanted: () => false,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    fightReady: () => true,
    shouldBurrowInNether: () => ({ allow: true, sealBlock: 'netherrack' }),
    markSealedBurrow: () => {},
    inSealedBurrow: () => false,
    sense: async () => {},
    boxAndDown: async () => false,
    act: async (m: string, p: any = {}) => {
      calls.push({ m, p })
      if (m === 'shelter' && p.mode === 'box') return { status: 'done', detail: { sealed: opts.boxSealed } }
      return { status: 'done', detail: {} }
    }
  }))
  vm.runInContext(`${src}; this.loopNetherThreat = loopNetherThreat;`, ctx)
  return ctx.loopNetherThreat({ netherThreatWaits: 2, threatBurrowAt: 0, threatHp0: 20 }).then(() => calls)
}

test('W204-1: loopNetherThreat never calls fight or slow ne_burrow against piglin_brute — seals shelter(box) or flees', async () => {
  // Part A: Brute with >=6 blocks -> fast shelter(box), 0 fight, 0 ne_burrow
  const sealed = await runLoopNetherThreat({
    hp: 20, blocks: 32, boxSealed: true,
    order: [{ name: 'piglin_brute', dist: 6, ranged: false }]
  })
  assert.ok(sealed.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `Brute with blocks must seal shelter(box); calls=${JSON.stringify(sealed)}`)
  assert.equal(sealed.some(c => c.m === 'fight' || c.m === 'ne_burrow'), false, `must NEVER fight or slow ne_burrow vs Brute; calls=${JSON.stringify(sealed)}`)

  // Part B: Brute when shelter(box) fails -> immediate flee, 0 fight, 0 ne_burrow
  const fled = await runLoopNetherThreat({
    hp: 20, blocks: 32, boxSealed: false,
    order: [{ name: 'piglin_brute', dist: 6, ranged: false }]
  })
  assert.ok(fled.some(c => c.m === 'flee'), `Brute when box fails must flee immediately; calls=${JSON.stringify(fled)}`)
  assert.equal(fled.some(c => c.m === 'fight' || c.m === 'ne_burrow'), false, `must NEVER fight or slow ne_burrow vs Brute after box fail; calls=${JSON.stringify(fled)}`)
})

test('W204-2: loopNetherThreat seals instant shelter(box) BEFORE slow ne_burrow against angry Piglins at hp<=18', async () => {
  const calls = await runLoopNetherThreat({
    hp: 16, blocks: 32, boxSealed: true,
    order: [
      { name: 'piglin', dist: 7, ranged: true },
      { name: 'piglin', dist: 9, ranged: false }
    ]
  })
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'box'), `angry Piglins at hp=16 must seal instant shelter(box); calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'ne_burrow'), false, `must NOT run slow blackstone ne_burrow before shelter(box) under angry Piglins at hp=16; calls=${JSON.stringify(calls)}`)
})

test('W204-3: leaveWater in deep flooded cave (y=19) with Drowned runs unstuck BEFORE dry-ledge goto and caps goto<=15s', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 18, food: 20, oxygen: 15,
      pos: { x: 20, y: 19, z: -40 },
      inventory: { stone_pickaxe: 2, cobblestone: 64 },
      tactics: { threatLevel: 2 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: true, inLava: false, onFire: false, buried: false,
      foes: 1, first: { name: 'drowned', dist: 5, ranged: false },
      fight: { order: [{ name: 'drowned', dist: 5, ranged: false }] }
    };
    died = false; fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'refuge') return { status: 'done', code: 'IN_WATER', detail: { code: 'IN_WATER' } };
      if (m === 'surface') return { status: 'done', detail: { out: false, dryAt: { x: 24, y: 22, z: -40 }, note: 'всё ещё в воде' } };
      if (m === 'goto') { sit.inWater = false; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.leaveWater()
  const unstuckIdx = calls.findIndex(c => c.m === 'unstuck')
  const gotoIdx = calls.findIndex(c => c.m === 'goto')
  assert.ok(unstuckIdx >= 0, `must run TACTICAL-immune unstuck in deep y=19 cave with Drowned; calls=${JSON.stringify(calls)}`)
  assert.ok(gotoIdx === -1 || unstuckIdx < gotoIdx, `unstuck must run BEFORE dry-ledge goto; calls=${JSON.stringify(calls)}`)
  if (gotoIdx >= 0) {
    assert.ok(Number(calls[gotoIdx].p?.timeoutSeconds) <= 15, `hostile-cave dry-ledge goto timeout must be <=15s; p=${JSON.stringify(calls[gotoIdx].p)}`)
  }
})

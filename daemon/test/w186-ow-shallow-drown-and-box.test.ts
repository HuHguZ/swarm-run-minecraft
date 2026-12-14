'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W186-1 (P0 — w185-l3 s1@4.2m drowned at (15,59,11) with hp=20, wooden_pickaxe):
//   Under critical air in shallow water (y >= 58) OR with only wooden_pickaxe
//   (no stone/iron/diamond pickaxe), leaveWater() must NOT stall digging
//   tunnel(up, 3) underwater (5x*5x penalty -> drowning from hp=20) — it must
//   immediately run TACTICAL-immune unstuck to swim out to open air!
//   Deep caves (y < 58) with stone/iron/diamond pickaxe keep tunnel(up, 3).
// ============================================================================

test('W186-1: leaveWater uses unstuck under critical air in shallow water (y>=58) or with wooden_pickaxe only, keeping tunnel(up) for deep caves with stone+ pickaxe', async () => {
  const runCase = async (yPos: number, inv: Record<string, number>) => {
    const calls: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      resetUndergroundWaterState();
      state = {
        dimension: 'overworld', health: 20, food: 20, oxygen: 6,
        pos: { x: 15, y: yIn, z: 11 },
        inventory: invIn,
        tactics: { threatLevel: 4 }
      };
      sit = {
        surface: false, night: false, inWater: true, inLava: false, onFire: false, foes: 0,
        work: { roof: true, sealed: false }
      };
      died = false;
      fighting = false;
      log = () => {};
      sense = async () => {};
      act = async (m, p = {}) => {
        onCall(m, p);
        if (m === 'unstuck') { sit.inWater = false; sit.surface = true; state.pos.y = 63; }
        if (m === 'tunnel' && p.direction === 'up') { sit.inWater = false; state.pos.y += 3; }
        return { status: 'done', detail: {} };
      };
      module.exports = { leaveWater };
    `, {
      globals: {
        yIn: yPos,
        invIn: inv,
        onCall: (m: string, p: any) => calls.push({ m, p })
      }
    })
    const ok = await ctx.module.exports.leaveWater()
    return { ok, calls }
  }

  // Exact s1@4.2m: y=59 + wooden_pickaxe -> unstuck immediately, 0 tunnel(up), 0 refuge(shore)!
  const shallowWood = await runCase(59, { wooden_pickaxe: 1, dirt: 6 })
  assert.equal(shallowWood.ok, true)
  assert.equal(shallowWood.calls[0]?.m, 'unstuck', `shallow y=59 + wooden_pickaxe must call unstuck first; calls=${JSON.stringify(shallowWood.calls)}`)
  assert.equal(shallowWood.calls.some(c => c.m === 'tunnel'), false, 'must NOT call tunnel(up) with wooden_pickaxe at y=59')
  assert.equal(shallowWood.calls.some(c => c.m === 'refuge'), false, 'must skip slow refuge(shore) under critical air')

  // Shallow y=59 even with stone_pickaxe -> still unstuck (<=4 bl. under sea level)!
  const shallowStone = await runCase(59, { stone_pickaxe: 1, cobblestone: 16 })
  assert.equal(shallowStone.ok, true)
  assert.equal(shallowStone.calls[0]?.m, 'unstuck', 'shallow y=59 must swim out via unstuck instead of ceiling tunnel')

  // Deep y=45 with ONLY wooden_pickaxe -> unstuck (wooden pickaxe underwater drowns!)
  const deepWood = await runCase(45, { wooden_pickaxe: 1 })
  assert.equal(deepWood.ok, true)
  assert.equal(deepWood.calls[0]?.m, 'unstuck', 'wooden_pickaxe underwater must use unstuck instead of slow tunnel(up)')

  // Deep y=45 with stone_pickaxe -> preserves upward air-pocket tunnel(up, 3) (W177-2 / W182-2)!
  const deepStone = await runCase(45, { stone_pickaxe: 1, cobblestone: 16 })
  assert.equal(deepStone.ok, true)
  assert.equal(deepStone.calls[0]?.m, 'tunnel')
  assert.equal(deepStone.calls[0]?.p?.direction, 'up')
})

// ============================================================================
// W186-2 (P0 — w185-l3 s2@7.9m Skeleton at (50,64,2)):
//   After refuge({stayIn:true}) seals a 4/4 box (NO_FOOD, walls=4, roof=true,
//   floor=true, sealed=true, hp=18) with an unshielded Skeleton outside,
//   boxAndDown() must stay sealed in the box and NEVER open it with
//   shelter({mode:'enter', depth:2})!
// ============================================================================

test('W186-2: boxAndDown keeps already-sealed NO_FOOD box instead of opening roof with shelter(enter) near Skeleton', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    resetSealedBurrow();
    state = {
      dimension: 'overworld', health: 18, food: 16,
      pos: { x: 50, y: 64, z: 2 },
      inventory: { stone_pickaxe: 1, cobblestone: 11, stone_sword: 1 }
    };
    sit = {
      surface: false, night: false, inWater: false, foes: 1,
      first: { name: 'skeleton', dist: 6 },
      work: { walls: 4, roof: true, floor: true, sealed: true }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    act = async (m, p = {}) => {
      onCall(m, p);
      if (m === 'refuge') {
        return {
          status: 'done',
          detail: {
            stayed: true, how: 'коробка', hp: 18, code: 'NO_FOOD',
            note: 'коробка: хп 18 -> 18 (лечиться нечем)'
          }
        };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { boxAndDown, inSealedBurrow };
  `, { globals: { onCall: (m: string, p: any) => calls.push({ m, p }) } })

  const ok = await ctx.module.exports.boxAndDown('после отхода рядом 1 — коробка и вниз')
  assert.equal(ok, true, 'boxAndDown must succeed by keeping the sealed 4/4 box')
  assert.equal(calls.some(c => c.m === 'shelter'), false, `must NOT open sealed box with shelter(enter); calls=${JSON.stringify(calls)}`)
  assert.equal(ctx.module.exports.inSealedBurrow(), true, 'sealed box must be marked as inSealedBurrow')
})

// ============================================================================
// W186-3 (P1 — w185-l3 s4@99.1m Skeleton+Creeper at dawn (170,64,-168)):
//   In restEscapeClimb, when sideways tunnel(north) stops on a mob behind
//   the rock wall ("skeleton в 4.1 блоках впереди: порода между нами есть"),
//   rest() must abort restEscapeClimb immediately — NEVER calling tunnel(east),
//   tunnel(up), or surface(preferPillar:true) to break open the sealed pocket!
// ============================================================================

test('W186-3: restEscapeClimb aborts immediately when sideways tunnel detects mob behind rock wall instead of breaching another wall', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    resetFallingCeiling();
    state = {
      dimension: 'overworld', health: 9, food: 10,
      pos: { x: 170, y: 64, z: -168 },
      inventory: { cobblestone: 64, dirt: 12 },
      tactics: { threatLevel: 0 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, buried: false, foes: 0,
      work: { walls: 4, roof: true, floor: true, sealed: true }
    };
    died = false;
    resting = false;
    fighting = false;
    setRestIdleUntil(0);
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    act = async (m, p = {}) => {
      onCall(m, p);
      if (m === 'tunnel' && p.direction === 'north') {
        return {
          status: 'done',
          detail: {
            walked: 0, dug: 0,
            stopped: 'skeleton в 4.1 блоках впереди на 172,64,-171: порода между нами есть, но штрек идёт прямо на него и вскроет её'
          }
        };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest };
  `, { globals: { onCall: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.rest(16)
  const tunnelDirs = calls.filter(c => c.m === 'tunnel').map(c => c.p?.direction)
  assert.deepEqual(tunnelDirs, ['north'], `must abort climb right after north detects skeleton behind wall, got ${JSON.stringify(tunnelDirs)}`)
  assert.equal(calls.some(c => c.m === 'surface'), false, 'must NOT call surface(preferPillar) after mob detected behind pocket wall')
})

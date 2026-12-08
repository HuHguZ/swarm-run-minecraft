'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

// ============================================================================
// W78-1 (P0 #1 — w77-l3-fullrun slot-1: 140m trapped at (16,58,0) where all 4
//        horizontal tunnels failed with "не смог шагнуть" & surface said "и так на y=58"):
//       1) iron stuckInPit retry unclips via unstuck + tunnel up(4) when horizontal
//          tunnel makes <1 bl. progress.
//       2) loopNight runs one physical unstuck when nightWorkStep stalls at 0 move
//          with 0 foes before sleeping 15s.
// ============================================================================

test('W78-1a: iron stage breaks out of (16,58,0) trap via unstuck + tunnel up(4) when lateral tunnel makes 0 progress', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let descendCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 20,
      food: 18,
      pos: { x: 16, y: 58, z: 0 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 2, cobblestone: 32, oak_log: 6, coal: 4, crafting_table: 1 }
    };
    sit = { surface: true, night: false, inWater: false, foes: 0, pickLeft: 200 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    fastIronAnchor = async () => true;
    earlyFlint = async () => true;
    lightUp = async () => {};
    recoverGuard = async () => {};
    unclutter = async () => {};
    spares = async () => {};
    mineSeenAll = async () => {};
    smeltAll = async () => {};
    spendIron = async () => {};
    torches = async () => {};
    lumber = async () => {};
    descend = async () => {
      const n = nextDesc();
      if (n === 1) throw new Error('не смог отойти от воды — спуск здесь прекращаю');
      state.pos.y = 16;
      state.inventory.raw_iron = 8;
    };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'tunnel' && p?.direction === 'up') {
        state.pos.y += 4;
        return { status: 'done', detail: { walked: 4 } };
      }
      if (m === 'tunnel') {
        return { status: 'done', detail: { walked: 0, stopped: 'не смог шагнуть в 17,58,0: в ногах air, под ногами andesite' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { runIron: () => STAGES.find(s => s.name === 'iron').run() };
  `, { globals: { testCalls: calls, nextDesc: () => ++descendCalls } })

  await ctx.module.exports.runIron()
  assert.equal(calls.some(c => c.m === 'unstuck'), true, 'must try unstuck when lateral tunnel moves 0 bl.')
  assert.equal(calls.some(c => c.m === 'tunnel' && c.p?.direction === 'up' && c.p?.length === 4), true,
    'must climb 4 bl. up via tunnel up when unstuck alone does not move from pit')
  assert.ok(descendCalls >= 2, 'must re-descend cleanly after escaping pit')
})

test('W78-1b: loopNight tries one physical unstuck on repeated 0-move nightWorkStep stalls at 0 foes', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let nowMs = 500_000
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 18,
      pos: { x: 16, y: 58, z: 0 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 2, cobblestone: 32, oak_log: 4 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false, work: { sealed: true, walls: 4 } };
    died = false;
    known.portal = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    nightWorkStep = async () => ({ progress: false });
    act = async (m, p) => { testCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_WORK: '1', ND_NIGHT_HOLD: '1' },
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  const loop = { lastProgressAt: 0 }
  await ctx.module.exports.loopNight(loop)
  await ctx.module.exports.loopNight(loop)
  assert.equal(calls.filter(c => c.m === 'unstuck').length, 1, 'must try unstuck once on 2nd 0-ms nightWorkStep stall')

  // 3rd stall at same cell must NOT spam unstuck again
  calls.length = 0
  assert.equal(await ctx.module.exports.loopNight(loop), undefined)
  assert.equal(calls.filter(c => c.m === 'unstuck').length, 0, 'must NOT repeat unstuck on same stalled cell')
  assert.equal(calls.some(c => c.m === 'wait'), false)
})

// ============================================================================
// W78-2 (P0 #2 — w77-l3-fullrun slot-2@11.9m: kitWaterHere climbed vertically
//        y=39->56 in same 1x1 column, hit TACTICAL, then nightWorkStep shelter box
//        buried bot -> DIED):
//       loopNight steps 2 bl. sideways out of a fresh 1x1 vertical climb column
//       after kitWaterHere before returning to nightWorkStep/shelter box.
// ============================================================================

test('W78-2: loopNight steps sideways 2 bl. after vertical 1x1 kitWaterHere climb before nightWorkStep can box on head', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 19,
      food: 15,
      pos: { x: 47, y: 39, z: -14 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { bucket: 1, flint_and_steel: 1, stone_pickaxe: 2, cobblestone: 64 }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false };
    died = false;
    known.portal = null;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => { testCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    module.exports = { loopNight, state };
  `, {
    env: { ND_OW_NIGHT_KIT: '1', ND_NIGHT_HOLD: '1' },
    globals: { testCalls: calls },
    require: (name: string) => /portal-kit/.test(name) ? {
      kitWaterHere: async () => {
        // Simulate vertical 1x1 climb y=39 -> y=56 interrupted by TACTICAL
        ctx.module.exports.state.pos.y = 56
        return false
      }
    } : undefined
  })

  await ctx.module.exports.loopNight({ lastProgressAt: 0 })
  assert.equal(calls.some(c => c.m === 'tunnel' && c.p?.length === 2), true,
    'must dig 2 bl. sideways out of vertical 1x1 climb column before shelter box')
})

// ============================================================================
// W78-3 (P1 — w77-l3-fullrun slot-4@65..103m: 40 min lost climbing 1 bl./turn
//        at hp=2->1, food=0 because starvation tick stopped tunnel up after dy=1):
//       toSurface chains tunnel up(allowLowHp:true) legs while dy>=1 instead of
//       aborting toSurface() and exiting food stage on every single block!
// ============================================================================

test('W78-3: toSurface chains starving tunnel up legs when each leg climbs dy=1 before starvation tick', async () => {
  let upCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      health: 2,
      food: 0,
      pos: { x: 207, y: 6, z: 93 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { iron_pickaxe: 1, cobblestone: 64 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    spares = async () => {};
    act = async (m, p) => {
      if (m === 'surface') return { status: 'done', detail: { stopped: 'здоровья 2 — критически мало, дальше не лезу' } };
      if (m === 'tunnel' && p?.direction === 'up' && p?.allowLowHp) {
        const n = nextUp();
        state.pos.y += 1;
        state.health = 1;
        if (n >= 3) { sit.surface = true; return { status: 'done', detail: { climbed: 1 } }; }
        return { status: 'done', detail: { stopped: 'хп 1 после урона — подъём бросаю' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface, state };
  `, { globals: { nextUp: () => ++upCalls } })

  const ok = await ctx.module.exports.toSurface(1)
  assert.equal(ok, true, 'must reach surface in a single toSurface() call without aborting on dy=1 starvation ticks')
  assert.equal(upCalls, 3, 'must chain tunnel up legs continuously while dy>=1')
  assert.equal(ctx.module.exports.state.pos.y, 9)
})

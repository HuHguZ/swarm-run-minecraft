'use strict'
// Wave 198 Overworld regression tests (pure behavioral, 0 source-regex):
// - W198-1: descend() & deepCast() abort cleanly after TACTICAL tunnel(down)/dig_down or live cave foes/hp<16 instead of diving into dig_down(stairs) (w197-l3/s2@40.5m)
// - W198-2: loopNight() stays down at dawn when already at iron depth (y -16..28) finishing iron_pickaxe for a surface portal, and climbs once iron>=3 / iron_pickaxe ready (w197-l3/s1@39..43m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { campaignVm } from './campaign-source'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W198-1 (w197-l3/s2@40.5m Zombie at y=-33):
//   A) tunnel(down) interrupted by TACTICAL with foes>0 -> descend() returns
//      'interrupted' and NEVER falls through to dig_down(stairs)!
//   B) dig_down(stairs) interrupted by TACTICAL at hp=16 after 1-zombie fight ->
//      descend() returns 'interrupted' and deepCast() stops WITHOUT launching
//      a 2nd dig_down(depth:12) or lateral tunnel into remaining cave mobs!
//   C) Underground !surface with foes=2 already visible -> descend() checks
//      sense() before dig_down and never launches dig_down into foes!
// ============================================================================

test('W198-1: descend and deepCast abort on TACTICAL/mobs/low HP instead of launching dig_down into cave zombies', async () => {
  const runDeepCast = async ({ shaftTac, stairsTac, initialFoes }: { shaftTac: boolean; stairsTac: boolean; initialFoes: number }) => {
    const calls: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 20,
        pos: { x: 105, y: -33, z: -62 },
        inventory: {
          stone_pickaxe: 6, iron_pickaxe: 1, stone_sword: 1,
          cobblestone: 128, water_bucket: 1, flint_and_steel: 1,
          oak_log: 2, crafting_table: 1, cooked_chicken: 3
        },
        playPolicy: { mode: 'speedrun' }
      };
      sit = {
        surface: false, night: false, inWater: false, inLava: false, onFire: false, buried: false,
        foes: initFoesIn, pickLeft: 500
      };
      known.portal = null;
      known.lava = null;
      died = false; strategyInterrupted = false;
      log = () => {};
      refresh = async () => {};
      readMemory = async () => {};
      recoverGuard = async () => {};
      unclutter = async () => {};
      spares = async () => {};
      reserve = async () => {};
      ensurePick = async () => true;
      answerThreat = async () => { onAct('answerThreat', {}); };
      sense = async () => { onAct('sense', {}); };
      act = async (m, p = {}) => {
        onAct(m, p);
        if (m === 'tunnel' && p.direction === 'down') {
          if (shaftTacIn) {
            sit.foes = 2;
            return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'reflex: действие прервано' } };
          }
          return { status: 'done', detail: { stopped: 'не копается' } };
        }
        if (m === 'dig_down') {
          if (stairsTacIn) {
            state.health = 16;
            sit.foes = 0;
            return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'reflex: действие прервано' } };
          }
          return { status: 'done', detail: {} };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { deepCast };
    `, {
      env: { ND_OW_DEEP: '1', ND_OW_SHAFT: '1', ND_OW_SHAFT_DESCENT: '1' },
      globals: {
        shaftTacIn: shaftTac,
        stairsTacIn: stairsTac,
        initFoesIn: initialFoes,
        onAct: (m: string, p: any) => calls.push({ m, p })
      }
    })
    await ctx.module.exports.deepCast()
    return calls
  }

  // Part A: shaft tunnel(down) hit TACTICAL with foes=2 -> 0 dig_down calls and 0 lateral tunnels!
  const caseA = await runDeepCast({ shaftTac: true, stairsTac: false, initialFoes: 0 })
  assert.equal(caseA.some(c => c.m === 'dig_down'), false, `must NOT fall through to dig_down after TACTICAL tunnel(down); calls=${JSON.stringify(caseA)}`)
  assert.equal(caseA.filter(c => c.m === 'tunnel').length, 1, `must NOT launch lateral tunnel after TACTICAL descend; calls=${JSON.stringify(caseA)}`)

  // Part B: dig_down hit TACTICAL and dropped hp 20->16 -> must NOT launch a 2nd dig_down or lateral tunnel!
  const caseB = await runDeepCast({ shaftTac: false, stairsTac: true, initialFoes: 0 })
  assert.equal(caseB.filter(c => c.m === 'dig_down').length, 1, `must NOT launch a 2nd dig_down after TACTICAL dig_down at hp=16; calls=${JSON.stringify(caseB)}`)
  assert.equal(caseB.filter(c => c.m === 'tunnel' && c.p?.direction !== 'down').length, 0, `must NOT launch lateral tunnel after TACTICAL dig_down; calls=${JSON.stringify(caseB)}`)

  // Part C: foes=2 already present before dig_down -> answerThreat runs, 0 dig_down calls!
  const caseC = await runDeepCast({ shaftTac: false, stairsTac: false, initialFoes: 2 })
  assert.equal(caseC.some(c => c.m === 'dig_down'), false, `must NOT start dig_down when foes=2 underground; calls=${JSON.stringify(caseC)}`)
  assert.ok(caseC.some(c => c.m === 'answerThreat'), `must answer live foes before dig_down; calls=${JSON.stringify(caseC)}`)
})

// ============================================================================
// W198-2 (w197-l3/s1@39..43m: portal already lit at (25,64,13), bot at y=16
//   with iron_ingot=2 mining final 1 iron for iron_pickaxe -> dawn forced a
//   wasted y=16 -> y=62 -> y=16 round trip!):
//   A) At dawn on y=16 with iron_ingot=2 & iron_pickaxe=0, loopNight stays
//      down (0 toSurface calls) to finish iron_pickaxe!
//   B) Control: once iron_pickaxe=1 is ready, loopNight climbs to surface
//      to enter the surface portal!
// ============================================================================

test('W198-2: loopNight stays down at dawn on y=16 when finishing iron_pickaxe for surface portal, and climbs once ready', async () => {
  const nightSrc = declSource(require.resolve('../campaign/loop/night'), 'loopNight')
  const runDawn = async (inv: Record<string, number>) => {
    let surfaced = false
    const ctx = cjsContext({
      process: { env: { ND_OW_DAWN_STAY_DOWN: '1' } },
      state: {
        dimension: 'overworld', health: 20, food: 20, pos: { x: -28, y: 16, z: 2 },
        inventory: inv, playPolicy: { mode: 'speedrun' }
      },
      sit: { surface: false, night: false, dusk: false, inWater: false, buried: false, foes: 0, pickLeft: 300 },
      known: { portal: { x: 25, y: 64, z: 13 }, netherPortal: null },
      died: false, nightHeld: true, lavaSourceKnown: false, skyLavaSeen: null, knownWater: null,
      FOOD: /bread|cooked_/, RAW: /^(beef|porkchop)$/, PICK_STONE: /^(stone|iron|diamond)_pickaxe$/,
      gameClock: { now: () => 2_340_000 },
      dim: () => 'overworld',
      have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
      todNow: () => 23500,
      lighter: () => 1, portalBuckets: () => 1, portalFar: () => 73,
      near3: (q: any, d: number) => !!q && Math.hypot(q.x - (-28), q.y - 16, q.z - 2) <= d,
      nightHold: () => false, nightWorkEnabled: true, nightWorkHere: () => false,
      READY: { nether: () => true, cast: () => false },
      setNightHeld () {}, setStage () {}, log () {},
      sense: async () => {}, refresh: async () => {},
      tryNightSurface: async () => { surfaced = true; return true },
      act: async () => ({ status: 'done', detail: {} })
    })
    const loopNight = vm.runInNewContext(`${nightSrc}; loopNight`, ctx)
    await loopNight({ lastProgressAt: 0 })
    return surfaced
  }

  // Part A: iron_ingot=2, iron_pickaxe=0 at y=16 -> MUST stay down (surfaced = false)!
  const stayed = await runDawn({ stone_pickaxe: 4, iron_ingot: 2, bread: 10 })
  assert.equal(stayed, false, 'at dawn on y=16 with iron_ingot=2 & iron_pickaxe=0, must stay down to finish iron_pickaxe instead of climbing to y=62!')

  // Part B (Control): iron_pickaxe=1 already crafted -> MUST climb up to surface portal (surfaced = true)!
  const climbed = await runDawn({ stone_pickaxe: 3, iron_pickaxe: 1, bread: 10 })
  assert.equal(climbed, true, 'control: once iron_pickaxe=1 is ready, dawn must climb up to surface portal')
})

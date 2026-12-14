'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'

import { campaignVm } from './campaign-source'

// ============================================================================
// Wave 164 OW:
//   W164-1: toSurface immediately yields to leaveWater when surface ends with
//           "голова под водой" / sit.inWater (W163 s2 drown at (177,45,-152))
//   W164-2: toSurface rotates to an unvisited dry cardinal direction when dry
//           overhead-water tunnel hits side water instead of repeating dir 3x
//   W164-3: refuge({ shore: true }) underground with headSubmerged & 8s cap
//           reserves 2.5s for digAirPocket so it always cuts an air pocket
//   W164-4: loopNight dawn stayDown does NOT descend to deep lava from y=1
//           with <90 pick swings and 0 sticks/logs (W163 s3 35m hand-climb),
//           while healthy picks / craftable wood still stay down fast
// ============================================================================

test('W164-1: toSurface immediately calls leaveWater when surface stops with "голова под водой" instead of digging 3x underwater (W163 s2)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let leaveWaterCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 177, y: 45, z: -152 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: {
        stone_pickaxe: 2,
        cobblestone: 330,
        bucket: 1,
        flint_and_steel: 1
      }
    };
    sit = { surface: false, night: false, inWater: true, foes: 0, buried: false, pickLeft: 200 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensurePick = async () => true;
    leaveWater = async () => {
      testOnLeaveWater();
      return false;
    };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'surface') {
        return {
          status: 'done',
          detail: {
            out: false,
            stopped: 'вода у 177,48,-152 — туда не копаю, и в сторону не отойти',
            note: 'вверх ни на блок: вода у 177,48,-152. Я всё ещё в воде на 177,45,-152, голова под водой, и сама она с меня не сойдёт: доступного берега не найдено'
          }
        };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, {
    globals: {
      testCalls: calls,
      testOnLeaveWater: () => { leaveWaterCalls++ }
    }
  })

  const ok = await ctx.module.exports.toSurface(3)
  assert.equal(ok, false, 'toSurface must exit cleanly when leaveWater could not yet dry out')
  assert.equal(leaveWaterCalls, 1, 'must immediately invoke leaveWater to get air')
  assert.equal(calls.some(c => c.m === 'tunnel' || c.m === 'dig_down'), false,
    `must NEVER run tunnel/dig_down while submerged with head underwater, got: ${JSON.stringify(calls)}`)
})

test('W164-2: toSurface resumes climbing cleanly after leaveWater recovers air from submerged surface stop', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let surfAttempt = 0
  let leaveWaterCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 177, y: 45, z: -152 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { stone_pickaxe: 2, cobblestone: 64 }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, buried: false, pickLeft: 200 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    ensurePick = async () => true;
    leaveWater = async () => {
      testOnLeave();
      sit.inWater = false;
      state.pos.x -= 2;
      return true;
    };
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'surface') {
        const n = testNextSurf();
        if (n === 1) {
          sit.inWater = true;
          return {
            status: 'done',
            detail: {
              out: false,
              stopped: 'вода у 177,48,-152 — туда не копаю',
              note: 'Я всё ещё в воде на 177,45,-152, голова под водой'
            }
          };
        }
        sit.surface = true;
        return { status: 'done', detail: { out: true } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { toSurface };
  `, {
    globals: {
      testCalls: calls,
      testNextSurf: () => ++surfAttempt,
      testOnLeave: () => { leaveWaterCalls++ }
    }
  })

  const ok = await ctx.module.exports.toSurface(3)
  assert.equal(ok, true, `toSurface must resume and reach surface once leaveWater restores dry footing, calls=${JSON.stringify(calls)}`)
  assert.equal(leaveWaterCalls, 1, 'must call leaveWater once to recover air')
  assert.equal(calls.some(c => c.m === 'tunnel' || c.m === 'dig_down'), false,
    'must not dig underwater tunnels when leaveWater recovers dry footing')
})

test('W164-3: refuge({ shore: true }) underground with headSubmerged and 8s maxSeconds reserves time for digAirPocket', async () => {
  const file = path.resolve(__dirname, '../src/survival/refuge-body.ts')
  const local = createRequire(file)
  let now = 10000
  let digPocketCalls = 0
  let toShoreTimeout = 0
  let escapeWaterTimeout = 0

  const realClock = local('../game-clock')
  const fakeClock = {
    ...realClock,
    now: () => now,
    setTimeout: (_fn: any, _ms: number) => 1,
    clearTimeout: () => {}
  }
  const realHold = local('./hold-out')
  const realEnter = local('./enter-shelter')
  const realSys = local('../tactics/minecraft/system')

  const overrides = new Map<string, any>([
    [local.resolve('./hold-out'), {
      ...realHold,
      gameClock: fakeClock,
      inWater: () => true,
      findNearestLand: () => null,
      escapeWater: async (_bot: any, _ctl: any, opts: any) => {
        escapeWaterTimeout = opts?.timeoutMs ?? 0
        now += escapeWaterTimeout
        return { ok: false, error: 'no-route' }
      },
      toShore: async (_session: any, _ctl: any, opts: any) => {
        toShoreTimeout = opts?.timeoutMs ?? 0
        now += toShoreTimeout
        return { ok: false }
      },
      emergencySwimToLand: async () => ({ ok: false })
    }],
    [local.resolve('./enter-shelter'), {
      ...realEnter,
      gameClock: fakeClock,
      inWater: () => true
    }],
    [local.resolve('../tactics/minecraft/system'), {
      ...realSys,
      digAirPocket: async () => {
        digPocketCalls++
        now += 800
        return { ok: true, how: 'wall-alcove', dug: 2 }
      }
    }]
  ])

  const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node20' }).code
  const mod = { exports: {} as any }
  vm.runInThisContext((require('node:module') as typeof import('node:module')).wrap(code), { filename: file })(
    mod.exports,
    (id: string) => overrides.get(local.resolve(id)) ?? local(id),
    mod,
    file,
    path.dirname(file)
  )

  const bot: any = {
    version: '1.21.11',
    health: 20,
    food: 20,
    oxygenLevel: 19, // > 16 so pre-shore digAirPocket does not fire; tests deadline reservation!
    entity: { position: new Vec3(177.5, 45, -152.5), onGround: false, isInWater: true, height: 1.8, effects: {} },
    game: { dimension: 'overworld' },
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] },
    entities: {},
    _client: { on: () => {}, removeListener: () => {} },
    blockAt: (p: any) => {
      const q = p.floored()
      if (q.y === 46 || q.y === 47 || q.y === 48) return { name: 'water', position: q, boundingBox: 'empty' }
      return { name: 'stone', position: q, boundingBox: 'block' }
    }
  }
  const session: any = { bot, mcData: null, journal: { append: () => {} } }
  const ctl: any = { aborted: false, onAbort: [] }

  const res = await mod.exports.refuge(session, ctl, { shore: true, minHp: 16, maxSeconds: 8, why: 'из воды на берег' })
  assert.ok(toShoreTimeout <= 3000, `underground headSubmerged toShore cap must be <= 3000ms, got ${toShoreTimeout}`)
  assert.ok(escapeWaterTimeout <= 2500, `underground headSubmerged escapeWater cap must be <= 2500ms, got ${escapeWaterTimeout}`)
  assert.equal(digPocketCalls, 1, 'must still have reserved deadline budget to execute digAirPocket')
  assert.equal(res.code, 'OK', `expected refuge(shore) to succeed via digAirPocket, got: ${JSON.stringify(res)}`)
})

test('W164-4: loopNight dawn stayDown climbs for wood when deepCast pick swings are too low with 0 sticks/logs (W163 s3), but stays down with healthy picks', async () => {
  async function runDawn (pickLeft: number, extraInv: Record<string, number>) {
    let surfaced = 0
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld',
        playPolicy: { mode: 'speedrun' },
        health: 20,
        food: 17,
        pos: { x: 207, y: 1, z: -119 },
        armor: {},
        tactics: { threatLevel: 0 },
        inventory: {
          water_bucket: 1,
          flint_and_steel: 1,
          stone_pickaxe: 2,
          cobblestone: 54,
          crafting_table: 1,
          oak_planks: 1,
          ...testExtraInv
        }
      };
      sit = { surface: false, night: false, inWater: false, foes: 0, buried: false, tod: 23600, pickLeft: testPickLeft };
      died = false;
      known.portal = null;
      known.lava = null;
      setNightHeld(true);
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      tryNightSurface = async () => { testOnSurf(); return true; };
      act = async () => ({ status: 'done', detail: {} });
      module.exports = { runNight: () => loopNight({ lastProgressAt: 0 }) };
    `, {
      env: { ND_OW_DAWN_STAY_DOWN: '1', ND_OW_DEEP_LAVA: '1' },
      globals: {
        testPickLeft: pickLeft,
        testExtraInv: extraInv,
        testOnSurf: () => { surfaced++ }
      }
    })
    await ctx.module.exports.runNight()
    return surfaced
  }

  // Exact W163 s3 state: y=1, pickLeft=40, oak_planks=1, stick=0, logs=0 -> must climb while pick still works!
  assert.equal(await runDawn(40, {}), 1,
    'with <90 pick swings and 0 craftable picks at y=1, dawn must climb for wood instead of breaking picks at y=-40')

  // Healthy picks (200 swings) -> stays down for fast deepCast (preserves s1@25m / s4@42m!)
  assert.equal(await runDawn(200, {}), 0,
    'with healthy pick swings (>=123 at y=1), dawn must still stay down for deepCast')

  // Worn picks BUT wood/sticks in bag -> can craft replacement stone_pickaxe underground -> stays down!
  assert.equal(await runDawn(40, { stick: 4 }), 0,
    'when replacement stone_pickaxe can be crafted from carried sticks+cobble, dawn must still stay down')
})

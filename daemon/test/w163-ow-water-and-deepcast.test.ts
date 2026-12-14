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
// Wave 163 OW:
//   W163-1: leaveWater skips repeated unreachable dry-ledge goto & falls back
//           to hand:true preferPillar:true surface when bare-handed (W162 s1)
//   W163-2: surface-body wetLevel pillars 1 block up out of water via digUp
//           when escapeWater reports breathing=true + filler blocks in bag
//   W163-3: cast underground at y=-2 with deep known.lava y=-55 drops stale
//           marker and runs deepCast instead of 12x 120s goToward timeouts (s2)
//   W163-4: loopNight clears stale underground known.lava (y<0) when switching
//           sector after 2 dry deep-lava budgets (W162 s2)
//   W163-5: descend without shield skips jumping into radius-24 cave ore right
//           after seeing a hostile mob in the same cave, while shield still mines (s3)
// ============================================================================

test('W163-1: leaveWater caches failed dry-ledge goto and uses hand:true preferPillar surface instead of 96m spin (W162 s1)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 20,
      food: 20,
      pos: { x: 96, y: 53, z: 14 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { cobbled_deepslate: 307, flint_and_steel: 1 }
    };
    sit = { surface: false, night: false, inWater: true, foes: 0, buried: false, pickLeft: 0 };
    died = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p) => {
      testCalls.push({ m, p });
      if (m === 'refuge') {
        return { status: 'done', code: 'IN_WATER', detail: { code: 'IN_WATER' } };
      }
      if (m === 'surface') {
        if (p && p.hand === true) {
          // Hand/pillar surface climbs dry onto y=54 out of the water pocket
          state.pos.y = 54;
          sit.inWater = false;
          return { status: 'done', detail: { out: true, climbed: 1 } };
        }
        return {
          status: 'done',
          detail: {
            out: false,
            stopped: 'в воде на 96,53,14: голова в воздухе, но на сухой берег не вышел — ближайшее сухое место 91,63,18'
          }
        };
      }
      if (m === 'goto') {
        // Blocked behind wall with 0 pickaxes: zero movement!
        return { status: 'failed', error: 'не дошёл (5 попытки), из ямы вылез на 0' };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { leaveWater, resetUndergroundWaterState };
  `, {
    env: { ND_REFUGE_SHORE: '1' },
    globals: { testCalls: calls }
  })

  ctx.module.exports.resetUndergroundWaterState()

  // Attempt 1: tries goto(91,63,18) once, records zero-progress failure
  const ok1 = await ctx.module.exports.leaveWater()
  assert.equal(ok1, false)
  const gotosAfter1 = calls.filter(c => c.m === 'goto')
  assert.equal(gotosAfter1.length, 1, `expected 1 goto attempt on first call, got: ${JSON.stringify(calls)}`)

  // Attempt 2 at the same water pocket: skips blocked goto(91,63,18) and escapes via hand:true preferPillar surface!
  const ok2 = await ctx.module.exports.leaveWater()
  assert.equal(ok2, true, `second leaveWater must escape via hand:true pillar surface, calls=${JSON.stringify(calls)}`)
  const gotosAfter2 = calls.filter(c => c.m === 'goto')
  assert.equal(gotosAfter2.length, 1, 'must NOT repeat zero-progress goto to blocked dry ledge 91,63,18')
  assert.ok(calls.some(c => c.m === 'surface' && c.p?.hand === true && c.p?.preferPillar === true),
    `must invoke surface({ hand: true, preferPillar: true }), got: ${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'tunnel'), false, 'bare-handed underwater must still NEVER call tunnel')
})

test('W163-2: surface-body wetLevel pillars 1 block up out of water via digUp when escapeWater reports breathing=true + filler blocks', async () => {
  const file = path.resolve(__dirname, '../src/survival/surface-body.ts')
  const local = createRequire(file)
  let botInWater = true
  let digUpCalls = 0
  let outOfWaterCalls = 0

  const realEnter = local('./enter-shelter')
  const realOut = local('./out-of-water')
  const realRecover = local('./recover-loot')

  const overrides = new Map<string, any>([
    [local.resolve('./enter-shelter'), {
      ...realEnter,
      inWater: () => botInWater,
      pickFiller: () => ({ name: 'cobbled_deepslate', count: 307 }),
      digUp: async (bot: any, _ctl: any, opts: any) => {
        digUpCalls++
        assert.equal(opts.blocks, 1)
        assert.equal(opts.tower, true)
        bot.entity.position = bot.entity.position.offset(0, 1, 0)
        botInWater = false
        return { dug: 0 }
      }
    }],
    [local.resolve('./out-of-water'), {
      ...realOut,
      outOfWater: async () => {
        outOfWaterCalls++
        return {
          ok: false,
          breathing: true,
          wasInWater: true,
          plugged: [],
          tried: ['голова в воздухе, но на сухой берег не вышел']
        }
      },
      dangerousNow: () => null
    }],
    [local.resolve('./recover-loot'), {
      ...realRecover,
      openSky: () => !botInWater,
      pitCheck: () => ({ free: !botInWater, walls: 0 }),
      worldTop: () => 64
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
    entity: { position: new Vec3(96.5, 53, 14.5), onGround: true, isInWater: true, height: 1.8, effects: {} },
    game: { dimension: 'overworld' },
    inventory: { items: () => [{ name: 'cobbled_deepslate', count: 307 }] },
    entities: {},
    nearestEntity: () => null,
    clearControlStates: () => {},
    stopDigging: () => {},
    blockAt: (p: any) => {
      const q = p.floored()
      if (q.y <= 52) return { name: 'stone', position: q, boundingBox: 'block' }
      if (q.y === 53 && botInWater) return { name: 'water', position: q, boundingBox: 'empty' }
      return { name: 'air', position: q, boundingBox: 'empty' }
    }
  }
  const session: any = { bot, mcData: null, journal: { append: () => {} } }
  const ctl: any = { aborted: false, onAbort: [] }

  const res = await mod.exports.surfaceBody(session, ctl, { targetY: 54, timeoutSeconds: 15, preferPillar: true })
  assert.equal(outOfWaterCalls, 1, 'should attempt swim outOfWater first')
  assert.equal(digUpCalls, 1, 'must pillar 1 block up out of water when breathing=true and filler blocks exist')
  assert.equal(botInWater, false, 'bot must now stand dry above the water')
  assert.equal(res.water?.dry, true, `surfaceBody must report dry footing after water pillar, got: ${JSON.stringify(res)}`)
  assert.match(String(res.note || ''), /54/, `surfaceBody must reach targetY=54, got: ${JSON.stringify(res)}`)
})

test('W163-3: cast stage underground at y=-2 with deep known.lava y=-55 drops stale marker and runs deepCast without 2D goToward timeouts (W162 s2)', async () => {
  const calls: Array<{ m: string; p: any }> = []
  let deepCastRuns = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 19,
      food: 14,
      pos: { x: 132, y: -2, z: -244 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: {
        water_bucket: 1,
        flint_and_steel: 1,
        iron_pickaxe: 1,
        stone_pickaxe: 3,
        cobbled_deepslate: 225,
        crafting_table: 1,
        stick: 4
      }
    };
    sit = { surface: false, night: false, inWater: false, foes: 0, buried: false, pickLeft: 643 };
    died = false;
    known.portal = null;
    known.lava = { x: 155, y: -55, z: -242 };
    setLavaSourceKnown(true);
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    readMemory = async () => {};
    skyLavaLook = async () => {};
    dayLavaStep = async () => false;
    deepCast = async () => { testOnDeepCast(); };
    goToward = async (target, range) => { testCalls.push({ m: 'goToward', p: { target, range } }); return false; };
    act = async (m, p) => { testCalls.push({ m, p }); return { status: 'done', detail: {} }; };
    module.exports = { runCast: () => STAGES.find(s => s.name === 'cast').run(), getKnownLava: () => known.lava };
  `, {
    env: { ND_OW_DEEP_LAVA: '0', ND_OW_KIT_LAVA: '0' },
    globals: { testCalls: calls, testOnDeepCast: () => { deepCastRuns++ } }
  })

  await ctx.module.exports.runCast()
  assert.equal(deepCastRuns, 1, `must run deepCast instead of spinning at y=-2, calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.m === 'goToward' || c.m === 'goto'), false,
    `must NOT call goToward/goto toward y=-55 lava from y=-2, got: ${JSON.stringify(calls)}`)
  assert.equal(ctx.module.exports.getKnownLava(), null, 'must clear unreachable deep cave lava marker')
})

test('W163-4: loopNight clears stale underground known.lava (y<0) before surfacing to change sector after 2 dry deep-lava budgets (W162 s2)', async () => {
  let surfaced = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld',
      playPolicy: { mode: 'speedrun' },
      health: 19,
      food: 16,
      pos: { x: 92, y: -54, z: -249 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: {
        water_bucket: 1,
        flint_and_steel: 1,
        iron_pickaxe: 1,
        stone_pickaxe: 2,
        cobbled_deepslate: 128
      }
    };
    sit = { surface: false, night: true, inWater: false, foes: 0, buried: false, tod: 14000, pickLeft: 500 };
    died = false;
    known.portal = null;
    known.lava = { x: 155, y: -55, z: -242 };
    setLavaSourceKnown(true);
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    tryNightSurface = async () => { testOnSurf(); return true; };
    nightWorkStep = async () => ({ progress: false });
    act = async () => ({ status: 'done', detail: {} });
    loopNight._deepDry = 1;
    module.exports = {
      runNight: () => loopNight({ lastProgressAt: 0 }),
      getKnownLava: () => known.lava
    };
  `, {
    env: { ND_OW_NIGHT_KIT: '1', ND_OW_NIGHT_DEEP: '1', ND_NIGHT_HOLD: '1', ND_OW_NIGHT_LOOK: '0' },
    require: (id: string) => {
      if (id.includes('deep-lava')) {
        return { runDeepLava: async () => 'бюджет глубокого пути исчерпан' }
      }
      return undefined
    },
    globals: { testOnSurf: () => { surfaced++ } }
  })

  await ctx.module.exports.runNight()
  assert.equal(surfaced, 1, 'should climb to surface after 2 dry deep-lava budgets')
  assert.equal(ctx.module.exports.getKnownLava(), null,
    'must clear stale deep known.lava (y=-55) when leaving exhausted deep sector')
})

test('W163-5: descend without shield skips jumping into radius-24 cave ore after seeing a Creeper in the same cave, while shield still mines (W162 s3)', async () => {
  async function runCaveDescent (withShield: boolean) {
    const calls: Array<{ m: string; p: any }> = []
    let shaftCalls = 0
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld',
        playPolicy: { mode: 'speedrun' },
        health: 20,
        food: 20,
        pos: { x: 213, y: 32, z: -30 },
        armor: {},
        offHand: null,
        tactics: { threatLevel: 0 },
        inventory: {
          stone_pickaxe: 2,
          stone_sword: 1,
          cobblestone: 32,
          crafting_table: 1,
          oak_log: 4,
          ...(testWithShield ? { shield: 1 } : {})
        }
      };
      sit = { surface: false, night: false, inWater: false, foes: 0, buried: false, pickLeft: 260 };
      died = false;
      known.portal = null;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      reserve = async () => {};
      spares = async () => {};
      unclutter = async () => {};
      ensurePick = async () => true;
      recoverGuard = async () => {};
      act = async (m, p) => {
        testCalls.push({ m, p });
        if (m === 'tunnel' && p.direction === 'down') {
          const n = testNextShaft();
          if (n === 1) {
            return { status: 'done', detail: { stopped: 'под ногами пустота (пещера) глубже 3' } };
          }
          if (n === 2) {
            state.pos = { x: 206, y: 34, z: -29 };
            return { status: 'done', detail: { stopped: 'под ногами пустота (пещера) глубже 3' } };
          }
          // 3rd shaft finishes cleanly at target Y=16
          state.pos.y = 16;
          return { status: 'done', detail: {} };
        }
        if (m === 'tunnel' && p.direction !== 'down') {
          if (p.direction === 'up') state.pos.y += (p.length || 3);
          else if (p.direction === 'east') state.pos.x += (p.length || 4);
          else if (p.direction === 'west') state.pos.x -= (p.length || 4);
          else if (p.direction === 'south') state.pos.z += (p.length || 4);
          else if (p.direction === 'north') state.pos.z -= (p.length || 4);
          return { status: 'done', detail: { dug: 8, walked: 6 } };
        }
        if (m === 'observe') {
          // 1st breach sees Creeper in cave; 2nd breach 7 bl. away in the same cave misses mobs under overhang
          return {
            status: 'done',
            detail: {
              blocks: [],
              entities: testGetShaft() === 1 ? [{ name: 'creeper', dist: 14 }] : []
            }
          };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { descend };
    `, {
      env: { ND_OW_SHAFT_DESCENT: '1', ND_OW_SHAFT: '1', ND_DIG_PLUG_WATER: '0' },
      globals: {
        testCalls: calls,
        testWithShield: withShield,
        testNextShaft: () => ++shaftCalls,
        testGetShaft: () => shaftCalls
      }
    })

    await ctx.module.exports.descend(16)
    return calls
  }

  const noShieldCalls = await runCaveDescent(false)
  assert.equal(noShieldCalls.some(c => c.m === 'mine' && /iron_ore/.test(String(c.p?.block))), false,
    `without shield, must NOT jump into radius-24 cave iron_ore right after seeing Creeper 7 bl. away in same cave, got: ${JSON.stringify(noShieldCalls.filter(c => c.m === 'mine'))}`)

  const shieldCalls = await runCaveDescent(true)
  assert.ok(shieldCalls.some(c => c.m === 'mine' && /iron_ore/.test(String(c.p?.block))),
    'with a shield carried, cave iron mining must still run normally')
})

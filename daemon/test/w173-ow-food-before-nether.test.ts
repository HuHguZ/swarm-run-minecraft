'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { CAMPAIGN, campaignRequire, campaignVm, withSetters } from './campaign-source'
import { partSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W173-1a (w172-l3 s3@94..95.6m):
//   Inside a sealed night box (sit.work.sealed=true) with known.portal,
//   when `light` ("факел не встал") is the only remaining night job,
//   nightWorkStep must return stationaryOnly=true so loopNight NEVER fires
//   unstuck{} to eject the bot out of its safe night box into night Skeletons!
// ============================================================================

test('W173-1a: nightWorkStep returns stationaryOnly=true when sealed night box only fails light', async () => {
  const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
  const inventory: Record<string, number> = {
    stone_pickaxe: 4, iron_pickaxe: 1, crafting_table: 1, torch: 17,
    cobblestone: 109, water_bucket: 1, flint_and_steel: 2, oak_log: 2
  }
  const ctx: any = {
    process: { env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1' } },
    require: campaignRequire,
    state: {
      dimension: 'overworld', health: 12, food: 10, pos: { x: 118, y: 67, z: 107 },
      inventory, offHand: null, armor: {}, playPolicy: { mode: 'speedrun' }
    },
    sit: {
      surface: false, night: true, dusk: false, inWater: false, buried: false, foes: 0, pickLeft: 400,
      work: { block: 0, sky: 0, walls: 4, roof: true, floor: true, sealed: true, coverSeconds: 0.66 },
      fight: { order: [] }
    },
    known: { portal: { x: 118, y: 67, z: 83 } },
    knownWater: null, died: false, strategyInterrupted: false, stage: '-', OW_HEAR: true, heardLava: null, DEEP_Y: -54,
    LOGS: /_log$/, COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/, PICK_STONE: /^(stone|iron|diamond)_pickaxe$/, PICK_IRON: /^iron_pickaxe$/,
    CAVE_FOES: /^(zombie|skeleton|creeper)$/, MOB_BLOCKED: /дойдёт до меня/, FOOD: /cooked_/, RAW: /^(beef|porkchop)$/,
    lavaSourceKnown: false, stairEntrance: { y: 67 }, surfaceShaft: null,
    gameClock: { now: () => 500000 }, log: () => {},
    dim: () => ctx.state.dimension, y: () => ctx.state.pos.y,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
    lighter: () => inventory.flint_and_steel || 0, portalBuckets: () => 1,
    READY: { nether: () => false, cast: () => true },
    portalFar: () => 24, near3: () => false, lavaApproachSeconds: () => 999,
    shieldOn: () => true, netherFoodNeed: () => 3,
    readMemory: async () => {}, refresh: async () => {}, sense: async () => {},
    spares: async () => {}, ensurePick: async () => true, spendIron: async () => {},
    torches: async () => {}, smeltAll: async () => {}, cook: async () => {},
    kitWaterHere: async () => false, approachCastLava: async () => {}, castForKit: async () => ({ detail: {} }),
    enterNether: async () => {}, leaveWater: async () => {}, waterNear: async () => false,
    foodReturnOffer: () => ({ repeat: 0, forage: 90 }),
    stageRun: () => async () => {},
    intelligence: {
      environment: { observe: async () => ({ health: 12 }) },
      registry: { get: () => ({ estimateRisk: () => 0.04 }) }
    },
    structureValue: { SECONDS: { iron: 152 } },
    call: async () => ({ detail: { spots: [] } }),
    act: async (method: string, params: any = {}) => {
      if (method === 'observe') return { status: 'done', detail: { blocks: [], entities: [] } }
      if (method === 'shelter' && params.mode === 'light') return { status: 'done', detail: { stopped: 'факел не встал' } }
      return { status: 'done', detail: {} }
    }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(`${nightWork}\nthis.nightWorkStep = nightWorkStep`, { loader: 'ts', format: 'cjs' }).code, ctx)

  const first = await ctx.nightWorkStep()
  const second = await ctx.nightWorkStep()
  assert.equal(first.progress, false)
  assert.equal(second.progress, false)
  assert.equal(second.stationaryOnly, true,
    `sealed night box with failed light must return stationaryOnly=true so loopNight never calls unstuck{}; got ${JSON.stringify(second)}`)
})

// ============================================================================
// W173-1b (w172-l3 s3@95.6m):
//   After returning from the Nether (known.portal set) at night with hp=12,
//   foodRun() defers ('night-deferred') instead of breaking out of a night
//   shelter into Skeletons! Contrast: daytime at hp=12 still runs normally.
// ============================================================================

test('W173-1b: foodRun defers at night after Nether return at hp=12, but hunts normally during daytime', async () => {
  const runCase = async (night: boolean) => {
    const acts: string[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 12, food: 10, pos: { x: 118, y: 67, z: 107 },
        inventory: { stone_sword: 1, stone_pickaxe: 4, cobblestone: 100 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
      };
      sit = { surface: !nightIn, night: nightIn, dusk: false, inWater: false, foes: 0 };
      known.portal = { x: 118, y: 67, z: 83 };
      died = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      cook = async () => {};
      makeBed = async () => {};
      unclutter = async () => {};
      nightGuard = async () => {};
      recoverGuard = async () => {};
      toSurface = async () => { onAct('toSurface'); return true; };
      walkAway = async () => { onAct('walkAway'); return { status: 'done', detail: {} }; };
      act = async (method) => {
        onAct(method);
        if (method === 'observe') return { status: 'done', detail: { entities: [{ name: 'cow', dist: 10 }], blocks: [] } };
        if (method === 'fight') { state.inventory.beef = 2; return { status: 'done', detail: { kills: ['cow'] } }; }
        return { status: 'done', detail: {} };
      };
      module.exports = { foodRun };
    `, { globals: { nightIn: night, onAct: (a: string) => acts.push(a) } })
    const res = await ctx.module.exports.foodRun()
    return { res, acts }
  }

  const nightRes = await runCase(true)
  assert.equal(nightRes.res, 'night-deferred', 'must defer night food hunt at hp=12 after Nether return')
  assert.deepEqual(nightRes.acts, [], 'must NOT break out of night shelter (toSurface/observe/walkAway)')

  const dayRes = await runCase(false)
  assert.notEqual(dayRes.res, 'night-deferred')
  assert.ok(dayRes.acts.includes('observe'), 'daytime at hp=12 must still hunt normally')
})

// ============================================================================
// W173-2a (w172-l3 s2@39m at y=-27 -> -17):
//   Underground during calm daytime with hp=2, 0 food, 0 foes, and a pickaxe,
//   rest() climbs out via multi-leg tunnel(up, length:24, allowLowHp:true)
//   all the way toward y>=60 instead of stopping after 10 bl. when surface()
//   refuses hp<=4!
// ============================================================================

test('W173-2a: rest() underground at hp=2 with 0 food climbs out during calm daytime via tunnel(up, allowLowHp)', async () => {
  const tunnelLegs: any[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 2, food: 6, pos: { x: 149, y: -27, z: -15 },
      inventory: { stone_pickaxe: 2, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: false, inWater: false, buried: false, foes: 0 };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    quickHunt = async () => {};
    act = async (method, params = {}) => {
      if (method === 'tunnel' && params.direction === 'up') {
        onTunnel(params);
        state.pos.y = Math.min(64, state.pos.y + 32);
        if (state.pos.y >= 64) sit.surface = true;
        return { status: 'done', detail: { walked: 24, dug: 48 } };
      }
      if (method === 'surface') {
        return { status: 'done', detail: { stopped: 'здоровья 2 — критически мало, дальше не лезу' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest, state, sit };
  `, { globals: { onTunnel: (p: any) => tunnelLegs.push(p) } })

  await ctx.module.exports.rest(16)
  assert.ok(tunnelLegs.length >= 2, `must run multi-leg tunnel(up) to reach surface at hp=2; got ${JSON.stringify(tunnelLegs)}`)
  assert.ok(tunnelLegs.every(t => t.allowLowHp === true && t.length === 24), 'each climb leg must use length=24, allowLowHp=true')
  assert.equal(ctx.module.exports.sit.surface, true, 'must reach daytime surface instead of stopping at y=-17')
})

// ============================================================================
// W173-2b (w172-l3 s2@41..55.1m at (149,-17,-15)):
//   In afterRefuge(), when cornered underground at hp=2 with 0 filler blocks
//   and shelter(enter) stops with "потолок открыт и нечем закрыть", carve a
//   2-bl. side alcove via tunnel(length:2, allowLowHp:true) to break the
//   CORNERED spin and harvest blocks!
// ============================================================================

test('W173-2b: afterRefuge carves 2-bl. side alcove when cornered underground with 0 filler blocks ("нечем закрыть")', async () => {
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 2, food: 6, pos: { x: 149, y: -17, z: -15 },
      inventory: { stone_pickaxe: 2, stone_sword: 1 },
      offHand: null, armor: {}, playPolicy: { mode: 'speedrun' }
    };
    sit = {
      surface: false, night: false, inWater: false, foes: 5, armed: true, verdict: 'уходить',
      first: { name: 'zombie', dist: 4, ranged: false },
      fight: { first: { name: 'zombie', dist: 4, ranged: false }, order: [{ name: 'zombie', dist: 4, ranged: false }] }
    };
    died = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    boxAndDown = async () => false;
    act = async (method, params = {}) => {
      onAct(method, params);
      if (method === 'shelter') {
        return {
          status: 'done',
          detail: { sealed: false, stopped: 'хп 2 — потолок открыт и нечем закрыть, с открытым потолком не копаю' }
        };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { afterRefuge };
  `, { globals: { onAct: (m: string, p: any) => calls.push({ m, p }) } })

  await ctx.module.exports.afterRefuge(false, true)
  const alcove = calls.find(c => c.m === 'tunnel' && c.p.length === 2 && c.p.allowLowHp === true)
  assert.ok(alcove, `must carve a 2-bl. side alcove on "нечем закрыть" instead of spinning; calls=${JSON.stringify(calls)}`)
})

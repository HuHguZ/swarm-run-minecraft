'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'
import { REPO_ROOT } from '../src/paths'
import { declarationsOf } from './source-fixture'
import { campaignTs, campaignVm, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W167-1a (w166-l3-fullrun s2@55..150m + s4@69.2m): in an underground water
// pocket where jumpOutOfFluid fails ("нет низкой грани для выхода из воды")
// because cave walls fill y+1/y+2, surface-body wetLevel carves a dry 1x2 step
// alcove into a non-flooded side wall and steps out onto dry rock!
// ============================================================================

test('W167-1a: wetLevel carves dry 1x2 step alcove in non-flooded cave wall when digUp fails with нет низкой грани', async () => {
  const srcPath = path.join(REPO_ROOT, 'daemon', 'src', 'survival', 'surface-body.ts')
  const src = fs.readFileSync(srcPath, 'utf8')
  const start = src.indexOf('const DRY_STEP_UNBREAKABLE =')
  const end = src.indexOf('// Честная проверка: есть ли реально видимый', start)
  const slice = src.slice(start, end) + '\nthis.wetLevel = wetLevel;'

  const dugCells: string[] = []
  let steppedTo: Vec3 | null = null
  let wetFlag = true

  // Cave water pocket at (66, 46, 44):
  // - feet (66,46,44) = water, head (66,47,44) = air (breathing), ceiling (66,48,44) = stone
  // - north (66,46,43) has water behind its wall at (66,47,42) -> UNSAFE (must skip!)
  // - west/south have bedrock at y+1 -> UNBREAKABLE (must skip!)
  // - east (67,46,44) is solid stone floor, (67,47,44) & (67,48,44) are dry stone wall (safe!)
  const world = new Map<string, { name: string; boundingBox: string; digTime?: () => number }>([
    ['66,45,44', { name: 'stone', boundingBox: 'block' }],
    ['66,46,44', { name: 'water', boundingBox: 'empty' }],
    ['66,47,44', { name: 'air', boundingBox: 'empty' }],
    ['66,48,44', { name: 'stone', boundingBox: 'block' }],
    // North wall (66,47,43) borders hidden water at (66,47,42) -> must NOT dig north!
    ['66,46,43', { name: 'stone', boundingBox: 'block' }],
    ['66,47,43', { name: 'dirt', boundingBox: 'block', digTime: () => 500 }],
    ['66,48,43', { name: 'dirt', boundingBox: 'block', digTime: () => 500 }],
    ['66,47,42', { name: 'water', boundingBox: 'empty' }],
    // West & South walls: bedrock
    ['65,46,44', { name: 'stone', boundingBox: 'block' }],
    ['65,47,44', { name: 'bedrock', boundingBox: 'block' }],
    ['65,48,44', { name: 'bedrock', boundingBox: 'block' }],
    ['66,46,45', { name: 'stone', boundingBox: 'block' }],
    ['66,47,45', { name: 'bedrock', boundingBox: 'block' }],
    ['66,48,45', { name: 'bedrock', boundingBox: 'block' }],
    // East wall: dry solid stone floor + stone wall (even bare-handed digTime 7500ms <= 20000ms total!)
    ['67,46,44', { name: 'stone', boundingBox: 'block' }],
    ['67,47,44', { name: 'stone', boundingBox: 'block', digTime: () => 7500 }],
    ['67,48,44', { name: 'stone', boundingBox: 'block', digTime: () => 7500 }]
  ])

  const bot: any = {
    entity: { position: new Vec3(66.5, 46, 44.5), onGround: false, effects: {} },
    blockAt: (p: Vec3) => {
      const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
      if (world.has(k)) return { position: p.floored(), ...world.get(k) }
      return { position: p.floored(), name: 'stone', boundingBox: 'block', digTime: () => 7500 }
    },
    dig: async (b: any) => {
      const k = `${b.position.x},${b.position.y},${b.position.z}`
      dugCells.push(k)
      world.set(k, { name: 'air', boundingBox: 'empty' })
    },
    stopDigging: () => {}
  }

  const ctx: any = {
    SIDES: [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)],
    WET_LIMIT: 6,
    handClimb: false,
    gameClock: { now: () => 1000 },
    sleep: async () => {},
    withTimeout: async (p: Promise<any>) => p,
    inWater: () => wetFlag,
    pickFiller: () => ({ name: 'cobblestone' }),
    digToolForSurface: async () => {},
    placeBlockAt: async () => ({ ok: true }),
    outOfWater: async () => ({ ok: false, breathing: true, tried: ['голова в воздухе, но на сухой берег не вышел'], plugged: [], swam: 0 }),
    digUp: async () => ({ dug: 0, stopped: 'столб не встал: нет низкой грани для выхода из воды' }),
    waterStop: (_b: any, tried: string[]) => tried.join('; '),
    stepUpInto: async (_b: any, _ctl: any, to: Vec3) => {
      steppedTo = to
      bot.entity.position = to.offset(0.5, 0, 0.5)
      wetFlag = false
      return true
    },
    require: () => ({})
  }
  const c = cjsContext(ctx)
  vm.createContext(c)
  vm.runInContext(transformSync(slice, { loader: 'ts' }).code, c)

  const climb: any = { ctl: { aborted: false }, bot, mcData: {}, deadline: 60000, plugs: [], swum: 0, wetMoves: 0, wetRun: 0, dug: 0, pillar: 0, aside: 0, dir: null, stopped: null }
  const turn = await c.wetLevel(climb)
  assert.equal(turn, 'next', 'wetLevel must exit underground water pocket via dry side step alcove')
  assert.deepEqual(dugCells, ['67,47,44', '67,48,44'], 'must carve the dry east wall and NEVER dig the water-backed north wall')
  assert.ok(steppedTo && steppedTo.x === 67 && steppedTo.y === 47 && steppedTo.z === 44, 'must step onto dry rock at (67,47,44)')
  assert.equal(climb.wetRun, 0)
})

// ============================================================================
// W167-1b (w166 s2 + s4): leaveWater tries all 4 cardinal tunnels when up is
// blocked by water, AND calls hand surface even when dry===null (bare-handed).
// ============================================================================

test('W167-1b: leaveWater cycles cardinal tunnels when water blocks east (s4) and invokes hand surface when bare-handed with dry=null (s2)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'parseDryLedge', 'resetUndergroundWaterState', 'leaveWater')

  // Subcase A (S4 with pickaxe): east tunnel blocked by water -> immediately tries south -> exits water!
  {
    const tunnelDirs: string[] = []
    let now = 100000
    const ctx: any = {
      process: { env: { ND_REFUGE_SHORE: '1' } },
      died: false,
      fighting: false,
      setFighting: (v: boolean) => { ctx.fighting = v },
      state: { health: 16, pos: { x: 23, y: 52, z: -81 }, inventory: { stone_pickaxe: 2 } },
      sit: { surface: false, inWater: true },
      dim: () => 'overworld',
      y: () => ctx.state.pos.y,
      have: (q: any) => typeof q === 'string' ? (ctx.state.inventory[q] || 0) : 2,
      gameClock: { now: () => now },
      sense: async () => {},
      walkAway: async () => ({ status: 'done' }),
      log: () => {},
      act: async (method: string, params: any = {}) => {
        now += 1000
        if (method === 'refuge') return { status: 'done', detail: { code: 'IN_WATER' } }
        if (method === 'surface') return { status: 'done', detail: { out: false, stopped: 'нет низкой грани для выхода из воды' } }
        if (method === 'tunnel') {
          tunnelDirs.push(params.direction)
          if (params.direction === 'up') return { status: 'done', detail: { stopped: 'сверху water — не копаю' } }
          if (params.direction === 'east') return { status: 'done', detail: { stopped: 'вода на 24,52,-81 (в 1 впереди) — не копаю' } }
          ctx.state.pos.z += 3
          ctx.sit.inWater = false
          return { status: 'done', detail: { walked: 3 } }
        }
        return { status: 'done', detail: {} }
      }
    }
    const c = cjsContext(withSetters(ctx))
    vm.createContext(c)
    vm.runInContext(transformSync(code + '\nthis.leaveWater = leaveWater; this.resetUndergroundWaterState = resetUndergroundWaterState;', { loader: 'ts' }).code, c)
    c.resetUndergroundWaterState()

    const ok = await c.leaveWater()
    assert.equal(ok, true, 'must exit water by trying south after east tunnel hits water')
    assert.deepEqual(tunnelDirs, ['up', 'east', 'south'], 'must cycle to next cardinal direction when east is water-blocked')
  }

  // Subcase B (S2 bare-handed, dry===null): must invoke surface(hand:true, preferPillar:true) instead of spinning unstuck!
  {
    const surfaceParams: any[] = []
    let now = 200000
    const ctx: any = {
      process: { env: { ND_REFUGE_SHORE: '1' } },
      died: false,
      fighting: false,
      setFighting: (v: boolean) => { ctx.fighting = v },
      state: { health: 20, pos: { x: 66, y: 46, z: 44 }, inventory: { cobbled_deepslate: 195 } },
      sit: { surface: false, inWater: true },
      dim: () => 'overworld',
      y: () => ctx.state.pos.y,
      have: () => 0,
      gameClock: { now: () => now },
      sense: async () => {},
      walkAway: async () => ({ status: 'done' }),
      log: () => {},
      act: async (method: string, params: any = {}) => {
        now += 1000
        if (method === 'refuge') return { status: 'done', detail: { code: 'IN_WATER' } }
        if (method === 'surface') {
          surfaceParams.push(params)
          if (params.hand) {
            ctx.sit.inWater = false
            return { status: 'done', detail: { out: true } }
          }
          return { status: 'done', detail: { out: false, stopped: 'доступного берега не найдено' } }
        }
        return { status: 'done', detail: {} }
      }
    }
    const c = cjsContext(withSetters(ctx))
    vm.createContext(c)
    vm.runInContext(transformSync(code + '\nthis.leaveWater = leaveWater; this.resetUndergroundWaterState = resetUndergroundWaterState;', { loader: 'ts' }).code, c)
    c.resetUndergroundWaterState()

    const ok = await c.leaveWater()
    assert.equal(ok, true, 'bare-handed bot with dry===null must escape water via hand surface')
    assert.equal(surfaceParams.length, 2)
    assert.equal(surfaceParams[1].hand, true, 'second surface call must pass hand:true even when dry ledge is null')
  }
})

// ============================================================================
// W167-2 (w166 s1@18..26m):
//   A) On first surface "места на берегу нет" near known.lava, cast steps closer
//      to the rim (range 3) and retries with windows:true/maxDig:64 instead of
//      walking 12 bl. away from the pool.
//   B) deepCast grabs 4 logs on daytime surface before diving to y=-54 with 0 wood.
// ============================================================================

test('W167-2: cast approaches lava rim with windows:true on shore miss, and deepCast grabs logs before y=-54 descent', async () => {
  // Subcase A: cast rim approach + windows:true retry
  {
    const castCalls: any[] = []
    const gotoCalls: any[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 14,
        pos: { x: 26, y: 63, z: 5 }, inventory: { water_bucket: 1, flint_and_steel: 1, cobblestone: 93, iron_pickaxe: 1 } };
      sit = { surface: true, night: false, foes: 0, inWater: false };
      known.lava = { x: 21, y: 63, z: 10 };
      setLavaSourceKnown(true);
      died = false;
      sense = async () => {};
      refresh = async () => {};
      readMemory = async () => {};
      recoverGuard = async () => {};
      unclutter = async () => {};
      skyLavaLook = async () => false;
      lavaLookout = async () => {};
      lootSeenStructures = async () => {};
      ensureFlint = async () => true;
      ensurePreNetherKit = async () => {};
      goToward = async () => true;
      walkAway = async () => { throw new Error('must approach rim first, not walkAway 12 bl.!') };
      log = () => {};
      castForKit = async (params) => {
        onCast(params);
        if (castCount() === 1) return { status: 'done', detail: { built: false, stopped: 'места на берегу нет: лавы в досягаемости: с земли 6, со столба 4, всего 6 (12)' } };
        known.portal = { x: 23, y: 64, z: 13 };
        return { status: 'done', detail: { built: true, lit: true } };
      };
      act = async (method, params) => {
        if (method === 'goto') {
          onGoto(params);
          state.pos = { x: 23, y: 64, z: 12 };
          return { status: 'done', detail: {} };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { runCast: () => STAGES.find(s => s.name === 'cast').run(), known };
    `, {
      globals: {
        onCast: (p: any) => castCalls.push(p),
        castCount: () => castCalls.length,
        onGoto: (p: any) => gotoCalls.push(p)
      }
    })
    await ctx.module.exports.runCast()
    assert.ok(ctx.module.exports.known.portal, 'must cast portal on the 2nd attempt after stepping to lava rim')
    assert.equal(gotoCalls.length, 1, 'must step closer to known.lava rim on first shore miss')
    assert.equal(gotoCalls[0].range, 3)
    assert.equal(castCalls[1].windows, true, '2nd cast attempt after shore miss must enable windows:true')
    assert.equal(castCalls[1].maxDig, 64)
  }

  // Subcase B: deepCast mines 4 logs on daytime surface when carrying 0 logs/planks & <=2 sticks
  {
    const mineCalls: any[] = []
    let descended = false
    const ctx = campaignVm(`
      state = { dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 20, food: 18,
        pos: { x: 80, y: 64, z: 0 }, inventory: { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, stone_pickaxe: 2, cobblestone: 64, stick: 2 } };
      sit = { surface: true, night: false, foes: 0, inWater: false, pickLeft: 400 };
      died = false;
      strategyInterrupted = false;
      spares = async () => {};
      refresh = async () => {};
      log = () => {};
      descend = async () => { onDescend(); state.pos.y = -54; strategyInterrupted = true; };
      act = async (method, params) => {
        if (method === 'mine') {
          onMine(params);
          state.inventory.oak_log = (state.inventory.oak_log || 0) + (params.count || 4);
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { deepCast };
    `, {
      globals: {
        onMine: (p: any) => mineCalls.push(p),
        onDescend: () => { descended = true }
      }
    })
    await ctx.module.exports.deepCast()
    assert.ok(mineCalls.some(m => m.block === 'any_log' && m.count >= 4), 'deepCast must harvest >=4 logs on daytime surface before descending with 0 wood')
    assert.equal(descended, true)
  }
})

// ============================================================================
// W167-3 (w166-l3-fullrun s3@38.2m): in the Nether, answerThreat must NOT
// open-field fight unarmored Hoglins or chain "после боя рядом ещё hoglin — и его"
// or fight next to Zombified Piglins; it must burrow/seal instead!
// ============================================================================

test('W167-3: answerThreat in Nether burrows instead of fighting unarmored hoglin or chaining a 2nd hoglin / near zombified_piglin', async () => {
  // Subcase A: unarmored (armor=0) Nether Hoglin -> ne_burrow immediately (0 fight calls!)
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'the_nether', health: 20, food: 20, armor: {},
        pos: { x: 36, y: 54, z: -18 }, inventory: { stone_sword: 1, iron_pickaxe: 1, cobblestone: 128 } };
      sit = { surface: false, foes: 1, armed: true, verdict: 'бить', inWater: false,
        fight: { first: { name: 'hoglin', dist: 5, ranged: false }, order: [{ name: 'hoglin', dist: 5, ranged: false }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      act = async (method, params) => {
        onCall(method);
        if (method === 'ne_burrow') return { status: 'done', detail: { sealed: true } };
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.deepEqual(calls, ['ne_burrow'], 'unarmored bot facing Nether Hoglin must burrow instead of open melee fight')
  }

  // Subcase B: armored (armor=15) after killing 1st foe, 2nd Hoglin remains -> must NOT chain fight ("— и его"), must ne_burrow!
  {
    const calls: string[] = []
    let senseCount = 0
    const ctx = campaignVm(`
      state = { dimension: 'the_nether', health: 18, food: 20,
        armor: { head: 'iron_helmet', torso: 'iron_chestplate', legs: 'iron_leggings', feet: 'golden_boots' },
        pos: { x: 40, y: 56, z: -9 }, inventory: { stone_sword: 1, iron_pickaxe: 1, cobblestone: 128 } };
      sit = { surface: false, foes: 1, armed: true, verdict: 'бить', inWater: false,
        fight: { first: { name: 'magma_cube', dist: 4, ranged: false }, order: [{ name: 'magma_cube', dist: 4, ranged: false }] } };
      died = false;
      nearWalkers = async () => 0;
      log = () => {};
      sense = async () => {
        if (++sc >= 1) {
          sit.foes = 1;
          sit.fight = { first: { name: 'hoglin', dist: 6, ranged: false }, order: [{ name: 'hoglin', dist: 6, ranged: false }] };
        }
      };
      act = async (method) => {
        onCall(method);
        if (method === 'fight') return { status: 'done', detail: { kills: ['magma_cube'], swings: 3 } };
        if (method === 'ne_burrow') return { status: 'done', detail: { sealed: true } };
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m), sc: senseCount } })

    await ctx.module.exports.answerThreat()
    assert.deepEqual(calls, ['fight', 'ne_burrow'], 'must NOT chain a 2nd open fight against remaining Hoglin in Nether')
  }

  // Subcase C: Zombified Piglin within <= 10 bl. while facing a Hoglin/Piglin -> burrow, never swing!
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'the_nether', health: 20, food: 20,
        armor: { head: 'iron_helmet', torso: 'iron_chestplate', legs: 'iron_leggings', feet: 'golden_boots' },
        pos: { x: 41, y: 53, z: -9 }, inventory: { stone_sword: 1, cobblestone: 128 } };
      sit = { surface: false, foes: 2, armed: true, verdict: 'бить', inWater: false,
        fight: {
          first: { name: 'hoglin', dist: 5, ranged: false },
          order: [{ name: 'hoglin', dist: 5, ranged: false }, { name: 'zombified_piglin', dist: 6, ranged: false }]
        } };
      died = false;
      sense = async () => {};
      log = () => {};
      act = async (method) => {
        onCall(method);
        if (method === 'ne_burrow') return { status: 'done', detail: { sealed: true } };
        return { status: 'done', detail: {} };
      };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.deepEqual(calls, ['ne_burrow'], 'must NOT swing melee in Nether when zombified_piglin is within 10 bl.')
  }
})

'use strict'
// Wave 203 Overworld / loopNight / loopSelect / nightWorkStep behavioral tests (0 source-regex):
// - W203-1: loopNight yields immediately when sit.inLava or burning without FR (w202-l3/s2@30.3m portal(cast) -> water in lava)
// - W203-2: loopSelect does not intercept EnterNether for a 64-bl. food walk when already >48 bl. from portal,
//           late afternoon (tod>=11000), or after 2 walks (w202-l3/s1 40-min delay cast 22m -> Nether 62m)
// - W203-3: nightWorkStep skips night `enter` from deep underground (y=12) below a distant surface portal (w202-l3/s1@95m)
//           and returns stationaryOnly=true when `enter` is blocked by NIGHT_RISK inside a sealed box (w202-l3/s1@49..53m)
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { CAMPAIGN, campaignRequire } from './campaign-source'
import { declSource, partSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W203-1 (w202-l3/s2@30.3m: portal(cast) at y=-52 interrupted by lava DAMAGE
//   at night -> loopNight ran stageRun('water') while in lava instead of
//   yielding to loopSelect escape_fire!):
// ============================================================================

test('W203-1: loopNight yields immediately to loopSelect when inLava or burning at night instead of running water/nightWork', async () => {
  const src = declSource(require.resolve('../campaign/loop/night'), 'loopNight')
  let waterCalled = false
  let nightWorkCalled = false
  const runCase = async (inLava: boolean, onFire: boolean) => {
    waterCalled = false
    nightWorkCalled = false
    const ctx: any = vm.createContext(cjsContext({
      died: false,
      state: {
        dimension: 'overworld', health: 16, food: 19,
        pos: { x: 96, y: -52, z: -55 },
        fireResistance: false,
        tactics: { state: { fireResistance: false } },
        playPolicy: { mode: 'speedrun' }
      },
      sit: {
        night: true, surface: false, inLava, onFire, inWater: false, foes: 0
      },
      known: { portal: null },
      dim: () => 'overworld',
      have: () => 1,
      stageRun: () => async () => { waterCalled = true },
      nightWorkStep: async () => { nightWorkCalled = true; return { progress: false } },
      act: async () => ({ status: 'done', detail: {} })
    }))
    vm.runInContext(`${src}; this.loopNight = loopNight;`, ctx)
    return ctx.loopNight({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false })
  }

  const flowLava = await runCase(true, false)
  assert.equal(flowLava, undefined, 'inLava at night must yield (return undefined) straight to loopSelect quenchLava/escape_fire')
  assert.equal(waterCalled, false, 'must NOT call stageRun(water) while standing in lava!')
  assert.equal(nightWorkCalled, false, 'must NOT call nightWorkStep while standing in lava!')

  const flowFire = await runCase(false, true)
  assert.equal(flowFire, undefined, 'onFire without FR at night must yield straight to loopSelect escape_fire')
  assert.equal(waterCalled, false)
  assert.equal(nightWorkCalled, false)
})

// ============================================================================
// W203-2 (w202-l3/s1@29m: marched 190->250 bl. away from portal into nightfall
//   -> 40-min delay cast 22m -> Nether 62m):
//   loopSelect must NOT intercept EnterNether when already >48 bl. from portal
//   or when tod>=11000 (right before nightfall)!
// ============================================================================

test('W203-2: loopSelect lets EnterNether proceed when already >48 bl. from portal or late afternoon (tod>=11000)', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const makeCase = async (pos: { x: number; y: number; z: number }, tod: number | undefined) => {
    const walks: number[] = []
    const netherStage = { name: 'nether', pauseKey: 'EnterNether', needed: () => true, ready: () => true, defer: () => false }
    const fails = new Map<string, any>([['FindFood', { owPause: true }]])
    const ctx: any = vm.createContext(cjsContext({
      process: { env: {} },
      only: null,
      EYES_NEED: 12,
      OW_DEEP: true,
      died: false,
      fightGearWanted: false,
      homeForGearState: null,
      skyLavaSeen: null,
      state: { pos, health: 14, food: 12, inventory: {}, tactics: { threatLevel: 0 } },
      sit: { surface: true, night: false, dusk: false, inLava: false, onFire: false, foes: 0, tod },
      known: { portal: { x: 23, y: 64, z: 13 } },
      STAGES: [netherStage],
      OTHER_WORLD: new Set(),
      gameClock: { now: () => 200_000 },
      dim: () => 'overworld',
      have: () => 0,
      foodUnits: () => 0,
      goldOn: () => false,
      fireResReady: () => false,
      inSealedBurrow: () => false,
      lighter: () => true,
      pearlsNow: () => 0,
      weakAndHungry: () => false,
      READY: { nether: () => true },
      setStage: () => {},
      log: () => {},
      continueFortressChoice: async () => false,
      intelligence: { select: async () => ({ stage: netherStage, strategy: { id: 'EnterNether' } }) },
      walkAway: async (d: number) => { walks.push(d); return { status: 'done' } }
    }))
    vm.runInContext(`${src}; this.loopSelect = loopSelect;`, ctx)
    const flow = await ctx.loopSelect({
      fails,
      failureKey: (n: string) => n,
      cooling: (s: any) => fails.has(s.name),
      netherThreatWaits: 0
    })
    return { flow, walks }
  }

  // Case A: already 190 bl. away from portal (exact w202-l3/s1@29m position) -> must NOT walk another 64 bl. away!
  const farRes = await makeCase({ x: 132, y: 79, z: -143 }, 6000)
  assert.deepEqual(farRes.walks, [], `must NOT walk further away when already 190 bl. from portal; walks=${JSON.stringify(farRes.walks)}`)
  assert.equal((farRes.flow as any)?.s?.name, 'nether', 'must let EnterNether proceed when already far from portal')

  // Case B: right next to portal, but tod=11500 (right before dusk/nightfall) -> must NOT march away into night!
  const lateRes = await makeCase({ x: 25, y: 64, z: 13 }, 11500)
  assert.deepEqual(lateRes.walks, [], `must NOT walk away from portal at tod=11500 right before night; walks=${JSON.stringify(lateRes.walks)}`)
  assert.equal((lateRes.flow as any)?.s?.name, 'nether', 'must let EnterNether proceed before nightfall')
})

// ============================================================================
// W203-3 (w202-l3/s1@49..53m unstuck loop + @94..96m y=12->surface night death):
//   A) At night deep underground (y=12) below a distant surface portal (y=64, 60 bl.),
//      nightWorkStep does NOT call enterNether/surface!
//   B) Inside a sealed night shelter (y=63) with a far surface portal (60 bl.),
//      NIGHT_RISK-blocked `enter` reports stationaryOnly=true so loopNight never calls unstuck!
// ============================================================================

test('W203-3: nightWorkStep skips night enter from deep y=12 below distant surface portal and reports stationaryOnly on NIGHT_RISK enter', async () => {
  const nightWorkSrc = partSource(CAMPAIGN, 'night-work-step', { ts: true })
  const runNW = async (opts: { pos: { x: number; y: number; z: number }; enterRes?: any; steps?: number }) => {
    let enterCalled = 0
    const inventory: Record<string, number> = {
      iron_pickaxe: 1, stone_pickaxe: 4, stone_sword: 1, crafting_table: 1,
      cobblestone: 128, oak_log: 8, cooked_mutton: 4, water_bucket: 1
    }
    const ctx: any = {
      process: { env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1' } },
      require: campaignRequire,
      state: {
        dimension: 'overworld', health: 20, food: 20, pos: { ...opts.pos },
        inventory, offHand: null, armor: {}, playPolicy: { mode: 'speedrun' }
      },
      sit: {
        surface: false, night: true, dusk: false, inWater: false, inLava: false, onFire: false, buried: false,
        foes: 0, pickLeft: 500,
        work: { block: 8, sky: 0, walls: 4, roof: true, floor: true, sealed: true, coverSeconds: 0 },
        fight: { order: [] }
      },
      known: { portal: { x: 23, y: 64, z: 13 } },
      knownWater: null, died: false, strategyInterrupted: false, stage: '-',
      OW_HEAR: false, heardLava: null, DEEP_Y: -54,
      LOGS: /_log$/, COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
      PICK_STONE: /^(stone|iron|diamond)_pickaxe$/, PICK_IRON: /^iron_pickaxe$/,
      CAVE_FOES: /^(zombie|skeleton|creeper)$/, MOB_BLOCKED: /дойдёт до меня/,
      FOOD: /cooked_/, RAW: /^(beef|porkchop|chicken)$/,
      lavaSourceKnown: false, stairEntrance: { y: opts.pos.y }, surfaceShaft: null,
      gameClock: { now: () => 500_000 }, log: () => {},
      dim: () => ctx.state.dimension, y: () => ctx.state.pos.y,
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
      lighter: () => 1, portalBuckets: () => 1,
      READY: { nether: () => true, cast: () => false },
      portalFar: () => Math.hypot(ctx.state.pos.x - 23, ctx.state.pos.z - 13),
      near3: (q: any, d: number) => !!q && Math.hypot(q.x - ctx.state.pos.x, q.y - ctx.state.pos.y, q.z - ctx.state.pos.z) <= d,
      lavaApproachSeconds: () => 999, shieldOn: () => true, netherFoodNeed: () => 3,
      setStage: () => {}, setHeardLava: () => {}, setKnownWater: () => {},
      sense: async () => {}, refresh: async () => {}, readMemory: async () => {},
      leaveWater: async () => false, waitDugOut: async () => {},
      smeltAll: async () => {}, spendIron: async () => {}, torches: async () => {},
      spares: async () => {}, cook: async () => {}, ensurePreNetherKit: async () => {},
      castForKit: async () => ({ status: 'done', detail: {} }),
      kitWaterHere: async () => false, approachCastLava: async () => {},
      enterNether: async () => { enterCalled++; return opts.enterRes || { status: 'done', detail: {} } },
      structureValue: () => null,
      call: async () => ({ detail: { spots: [] } }),
      act: async (m: string) => {
        if (m === 'observe') return { status: 'done', detail: { blocks: [], entities: [] } }
        return { status: 'done', detail: {} }
      },
      intelligence: {
        environment: { observe: async () => ({}) },
        registry: { get: () => ({ estimateRisk: () => 0 }) }
      }
    }
    vm.runInNewContext(transformSync(`${nightWorkSrc}\nthis.nightWorkStep = nightWorkStep;`, { loader: 'ts' }).code, cjsContext(ctx))
    let lastRes: any = null
    for (let s = 0; s < (opts.steps || 1); s++) lastRes = await ctx.nightWorkStep()
    return { enterCalled, res: lastRes }
  }

  // Part A: y=12 deep underground at night, portal on surface (23,64,13) ~62 bl. away -> NO enterNether call!
  const deepA = await runNW({ pos: { x: -38, y: 12, z: 0 } })
  assert.equal(deepA.enterCalled, 0, 'nightWorkStep must NOT call enterNether/surface at night from deep y=12 below a distant surface portal!')

  // Part B: sealed box at y=63 (40,63,-45), far surface portal (23,64,13) 60 bl. away, enter refuses NIGHT_RISK -> stationaryOnly=true!
  const sealedB = await runNW({ pos: { x: 40, y: 63, z: -45 }, enterRes: { status: 'done', detail: { nightFarPortal: true } }, steps: 2 })
  assert.equal(sealedB.res?.stationaryOnly, true, `sealed night box with NIGHT_RISK-blocked enter must return stationaryOnly=true so loopNight never calls unstuck{}; got ${JSON.stringify(sealedB.res)}`)
})

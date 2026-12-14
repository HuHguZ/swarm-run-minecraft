'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { CAMPAIGN, campaignRequire, campaignVm, withSetters } from './campaign-source'
import { partSource } from './source-fixture'
import { cjsContext } from './cjs-context'

// ============================================================================
// W174-1 (w173-l3 s1@10m entered Nether with 0 food -> instant 12m ReturnHome):
//   ensurePreNetherKit() on calm daytime OW surface with known.portal and
//   0 food does one bounded (<=20s) local check for visible passive prey or
//   melons within 24 bl.; <50ms observe-only when nothing is visible nearby!
// ============================================================================

test('W174-1: ensurePreNetherKit grabs visible nearby prey/melon in <=20s when 0 food at surface portal, 0 walks if none visible', async () => {
  const runKit = async (entities: any[]) => {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 17, pos: { x: 24, y: 63, z: 17 },
        inventory: {
          iron_pickaxe: 1, stone_pickaxe: 3, crafting_table: 1, stick: 8,
          oak_log: 5, cobblestone: 40, water_bucket: 1, flint_and_steel: 1
        },
        offHand: { item: 'shield', count: 1 }, armor: {}, playPolicy: { mode: 'speedrun' }
      };
      sit = { surface: true, night: false, inWater: false, foes: 0 };
      known.portal = { x: 24, y: 63, z: 17 };
      died = false;
      strategyInterrupted = false;
      log = () => {};
      sense = async () => {};
      refresh = async () => {};
      act = async (method, params = {}) => {
        onAct(method, params);
        if (method === 'observe') return { status: 'done', detail: { entities: entsIn, blocks: [] } };
        if (method === 'fight') { state.inventory.beef = 2; return { status: 'done', detail: { kills: ['cow'] } }; }
        return { status: 'done', detail: {} };
      };
      module.exports = { ensurePreNetherKit, state };
    `, {
      globals: {
        entsIn: entities,
        onAct: (m: string, p: any) => acts.push({ m, p })
      }
    })
    await ctx.module.exports.ensurePreNetherKit()
    return { acts, inv: ctx.module.exports.state.inventory }
  }

  // Subcase A: cow 14 bl. away -> hunts it with <=20s timeout and gathers beef!
  const withCow = await runKit([{ name: 'cow', dist: 14 }])
  const hunt = withCow.acts.find(a => a.m === 'fight' && a.p.target === 'cow')
  assert.ok(hunt, `must grab visible cow 14 bl. away; acts=${JSON.stringify(withCow.acts)}`)
  assert.ok(hunt.p.timeoutSeconds <= 20)
  assert.equal(withCow.inv.beef, 2)

  // Subcase B: nothing visible -> only 1 observe(32), 0 walks/fights (keeps 10m tempo!)
  const empty = await runKit([])
  assert.equal(empty.acts.filter(a => a.m === 'fight' || a.m === 'goto' || a.m === 'explore').length, 0)
  assert.equal(empty.acts.filter(a => a.m === 'observe').length, 1)
})

// ============================================================================
// W174-2 (w173-l3 s2@5.3m: hp=1, 0 food, FindFood+MineIron paused ->
//   loopIdle launched walkAway(64) straight into Skeleton -> DIED):
//   At critical hp<=4 with active foes (or food>=18), loopIdle waits instead
//   of walking; when calm at hp<=4, caps view-change walkAway to <=16 bl.!
// ============================================================================

test('W174-2: loopIdle does NOT launch 64-bl. view-change walkAway at critical hp<=4', async () => {
  const runIdle = async ({ hp, foes, food }: { hp: number; foes: number; food: number }) => {
    const walks: number[] = []
    const waits: number[] = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: hpIn, food: foodIn, pos: { x: 20, y: 80, z: 3 },
        inventory: { stone_pickaxe: 1, stone_sword: 1, crafting_table: 1 },
        tactics: { threatLevel: 0 }, playPolicy: { mode: 'speedrun' }
      };
      sit = { surface: true, night: false, dusk: false, inWater: false, foes: foesIn };
      died = false;
      log = () => {};
      refresh = async () => {};
      sense = async () => {};
      readMemory = async () => {};
      walkAway = async (dist) => { onWalk(dist); return { status: 'done', detail: {} }; };
      act = async (method, params = {}) => {
        if (method === 'wait') onWait(params.seconds || 0);
        return { status: 'done', detail: {} };
      };
      module.exports = { loopIdle };
    `, {
      env: { ND_OW_PAUSE_CAUSE: '1' },
      globals: {
        hpIn: hp, foesIn: foes, foodIn: food,
        onWalk: (d: number) => walks.push(d),
        onWait: (s: number) => waits.push(s)
      }
    })
    const fails = new Map<string, any>([['food', { owPause: true, until: Date.now() + 60000, views: 0 }]])
    await ctx.module.exports.loopIdle(
      { fails, failureKey: (n: string) => n, cooling: () => true, resetPauses: () => {}, lastProgressAt: Date.now() },
      [{ name: 'food', ready: () => true, defer: () => false }],
      Date.now()
    )
    return { walks, waits }
  }

  // hp=1 with live foe -> MUST wait, 0 walkAway!
  const withFoe = await runIdle({ hp: 1, foes: 1, food: 9 })
  assert.deepEqual(withFoe.walks, [], 'must NOT launch walkAway at hp=1 with live foes')
  assert.ok(withFoe.waits.length >= 1)

  // hp=1 calm with food=9 -> capped to <=16 bl., NOT 64 bl.!
  const calmCrit = await runIdle({ hp: 1, foes: 0, food: 9 })
  assert.deepEqual(calmCrit.walks, [16], `must cap calm hp=1 view-change walkAway to 16 bl.; got ${JSON.stringify(calmCrit.walks)}`)

  // Contrast: healthy hp=20 still walks normal 64 bl.
  const healthy = await runIdle({ hp: 20, foes: 0, food: 18 })
  assert.deepEqual(healthy.walks, [64])
})

// ============================================================================
// W174-3 (w173-l3 s3@19.4m: hp=3, 0 pickaxes in cave with Zombie nearby ->
//   restEscapeClimb launched bare-hand tunnel -> DIED on tick 0):
//   rest() skips underground bare-hand tunnel when hp<=4 and threatLevel>=1!
// ============================================================================

test('W174-3: rest() skips bare-hand underground tunnel at hp<=4 when tactical threatLevel>=1', async () => {
  const acts: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 3, food: 9, pos: { x: 189, y: 40, z: -76 },
      inventory: { stone_sword: 1, cobblestone: 32, dirt: 42 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 1 }
    };
    sit = { surface: false, night: false, inWater: false, buried: false, foes: 0 };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    setRestIdleUntil = () => {};
    act = async (method) => { onAct(method); return { status: 'done', detail: {} }; };
    module.exports = { rest };
  `, { globals: { onAct: (m: string) => acts.push(m) } })

  await ctx.module.exports.rest(16)
  assert.equal(acts.includes('tunnel'), false, `must NOT run bare-hand cave tunnel at hp=3 with threatLevel=1; acts=${JSON.stringify(acts)}`)
})

// ============================================================================
// W174-4 (w173-l3 s4@15.3m: y=72, hp=7, 0 food, Skeleton 4.8 bl. outside ->
//   nightWork hammered tunnel:east 3x in 1s -> DIED):
//   A) At night on shallow ground (y>=45) with hp<=8 and 0 food, nightWorkStep
//      must NOT start tunnel:* breaking out of a night shelter!
//   B) Even at hp=18, y=16, a 0-move TACTICAL interruption on tunnel:* records
//      a failure so the next call rotates instead of hammering the same direction!
// ============================================================================

test('W174-4: nightWorkStep skips shallow wounded night tunnels and records 0-move TACTICAL tunnel interruptions', async () => {
  const runNight = async ({ yPos, hp, interruptFirst = false }: { yPos: number; hp: number; interruptFirst?: boolean }) => {
    const nightWork = partSource(CAMPAIGN, 'night-work-step', { ts: true })
    const tunnels: string[] = []
    const inventory: Record<string, number> = { stone_pickaxe: 2, cobblestone: 64, torch: 10, crafting_table: 1 }
    const ctx: any = {
      process: { env: { ND_NIGHT_WORK: '1', ND_NIGHT_WORK_SAFE: '1' } },
      require: campaignRequire,
      state: {
        dimension: 'overworld', health: hp, food: 16, pos: { x: 11, y: yPos, z: -94 },
        inventory, offHand: null, armor: {}, playPolicy: { mode: 'speedrun' }
      },
      sit: {
        surface: false, night: true, dusk: false, inWater: false, buried: false, foes: 0, pickLeft: 200,
        work: { block: 0, sky: 0, walls: 4, roof: true, floor: true, sealed: true, coverSeconds: 0.66 },
        fight: { order: [] }
      },
      known: {}, knownWater: null, died: false, strategyInterrupted: false, stage: '-', OW_HEAR: false, heardLava: null, DEEP_Y: -54,
      LOGS: /_log$/, COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/, PICK_STONE: /^(stone|iron|diamond)_pickaxe$/, PICK_IRON: /^iron_pickaxe$/,
      CAVE_FOES: /^(zombie|skeleton|creeper)$/, MOB_BLOCKED: /дойдёт до меня/, FOOD: /cooked_/, RAW: /^(beef|porkchop)$/,
      lavaSourceKnown: false, stairEntrance: { y: 72 }, surfaceShaft: null,
      gameClock: { now: () => 500000 }, log: () => {},
      dim: () => ctx.state.dimension, y: () => ctx.state.pos.y,
      have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? Number(v) : 0), 0),
      lighter: () => 0, portalBuckets: () => 1,
      READY: { nether: () => false, cast: () => false },
      portalFar: () => 999, near3: () => false, lavaApproachSeconds: () => 999,
      shieldOn: () => false, netherFoodNeed: () => 3,
      readMemory: async () => {}, refresh: async () => {}, sense: async () => {},
      spares: async () => {}, ensurePick: async () => true, spendIron: async () => {},
      torches: async () => {}, smeltAll: async () => {}, cook: async () => {},
      kitWaterHere: async () => false, approachCastLava: async () => {}, castForKit: async () => ({ detail: {} }),
      enterNether: async () => {}, leaveWater: async () => {}, waterNear: async () => false,
      foodReturnOffer: () => ({ repeat: 0, forage: 90 }),
      stageRun: () => async () => {},
      intelligence: {
        environment: { observe: async () => ({ health: hp }) },
        registry: { get: () => ({ estimateRisk: () => 0.04 }) }
      },
      structureValue: { SECONDS: { iron: 152 } },
      call: async () => ({ detail: { spots: [] } }),
      act: async (method: string, params: any = {}) => {
        if (method === 'observe') return { status: 'done', detail: { blocks: [], entities: [] } }
        if (method === 'shelter' && params.mode === 'light') return { status: 'done', detail: { stopped: 'факел не встал' } }
        if (method === 'tunnel') {
          tunnels.push(params.direction)
          if (interruptFirst && tunnels.length === 1) {
            return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'skeleton в 4.8 блоках впереди' } }
          }
          ctx.state.pos.x += 4
          return { status: 'done', detail: { dug: 8, walked: 4 } }
        }
        if (method === 'dig_down') return { status: 'done', detail: { stopped: 'лавы/воды нет' } }
        return { status: 'done', detail: {} }
      }
    }
    vm.createContext(cjsContext(withSetters(ctx)))
    vm.runInContext(transformSync(`${nightWork}\nthis.nightWorkStep = nightWorkStep`, { loader: 'ts', format: 'cjs' }).code, ctx)
    await ctx.nightWorkStep()
    await ctx.nightWorkStep()
    return tunnels
  }

  // Subcase A (S4@15.3m): y=72, hp=7, 0 food at night -> 0 tunnels!
  const shallowWounded = await runNight({ yPos: 72, hp: 7 })
  assert.deepEqual(shallowWounded, [], `must NOT tunnel out of shallow night box at y=72, hp=7, 0 food; got ${JSON.stringify(shallowWounded)}`)

  // Subcase B: y=16, hp=18 -> 1st tunnel direction gets TACTICAL at 0 move -> 2nd call MUST rotate to a DIFFERENT direction!
  const deepTac = await runNight({ yPos: 16, hp: 18, interruptFirst: true })
  assert.equal(deepTac.length, 2, `expected 2 tunnel calls across 2 steps; got ${JSON.stringify(deepTac)}`)
  assert.notEqual(deepTac[0], deepTac[1], `must rotate away from TACTICAL-blocked direction ${deepTac[0]}, got ${JSON.stringify(deepTac)}`)
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { Vec3 } from 'vec3'
import { eat } from '../src/actions/food'
import * as pathing from '../src/session/pathing'
import { campaignVm, campaignTs, withSetters } from './campaign-source'
import { statementOf } from './source-fixture'
import { cjsContext } from './cjs-context'

const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)

// ============================================================================
// W170-1a (w169-l3-fullrun s4@24.6m):
//   When offHand holds shield and main hand is swapped to stone_pickaxe
//   (either right after equip or mid-bite), actions/food.ts eat() must fail
//   fast (< 1.2s) instead of freezing for EAT_WATCH_MS = 4000ms under fire!
// ============================================================================

test('W170-1a: eat() fails fast when hand is stolen by stone_pickaxe with shield in offHand', async () => {
  const pick = { name: 'stone_pickaxe', type: 1, count: 1 }
  const shield = { name: 'shield', type: 2, count: 1 }
  const chicken = { name: 'chicken', type: 3, count: 1 }
  const slots: any[] = Array(46).fill(null)
  slots[45] = shield
  const mcData = { foodsByName: { chicken: { foodPoints: 2, saturation: 1.2 } } }

  // Subcase A: equip gets immediately overridden by stone_pickaxe (shield blocks off-hand consumption).
  {
    let foodEquipCalls = 0
    const bot: any = {
      health: 6, food: 6, heldItem: pick,
      entity: { onGround: true, isInWater: false },
      inventory: { slots, items: () => [pick, shield, chicken], emptySlotCount: () => 20 },
      equip: async (item: any, _dest: string) => { if (item?.name === 'chicken') foodEquipCalls++; bot.heldItem = pick },
      consume: async () => { await new Promise(() => {}) },
      activateItem: () => {},
      deactivateItem: () => {}
    }
    const t0 = Date.now()
    const res = await eat({ bot, mcData, current: { ctl: { aborted: false } } })
    const elapsed = Date.now() - t0
    assert.equal(res.ate, null)
    assert.equal(foodEquipCalls, 2, 'must retry equipping food once before failing fast')
    assert.ok(elapsed < 1000, `must fail fast when hand stays stone_pickaxe (took ${elapsed}ms)`)
    assert.match(String(res.error || ''), /stone_pickaxe.*chicken/)
  }

  // Subcase B: hand starts as chicken, then swaps to stone_pickaxe mid-bite -> aborts in <1.2s, NOT 4s!
  {
    let deactivated = false
    const bot: any = {
      health: 6, food: 6, heldItem: pick,
      entity: { onGround: true, isInWater: false },
      inventory: { slots, items: () => [pick, shield, chicken], emptySlotCount: () => 20 },
      equip: async (item: any, dest: string) => { if (dest === 'hand') bot.heldItem = item },
      consume: async () => {
        setTimeout(() => { bot.heldItem = pick }, 50)
        await new Promise(resolve => setTimeout(resolve, 4500))
      },
      activateItem: () => {},
      deactivateItem: () => { deactivated = true }
    }
    const t0 = Date.now()
    const res = await eat({ bot, mcData, current: { ctl: { aborted: false } } })
    const elapsed = Date.now() - t0
    assert.equal(res.ate, null)
    assert.equal(deactivated, true, 'must cancel in-flight consume when hand is stolen')
    assert.ok(elapsed < 1500, `must abort mid-bite hand-steal well under 4s (took ${elapsed}ms)`)
    assert.match(String(res.error || ''), /stone_pickaxe/)
  }
})

// ============================================================================
// W170-1b (w169-l3-fullrun s4@24.6m):
//   In guards.ts rest(), right after refugeRun returns NO_FOOD at hp=6, food=6
//   when carrying ONLY risky raw meat (chicken), do NOT call open act('eat')!
//   Contrast: with cooked_mutton, normal act('eat') still runs.
// ============================================================================

test('W170-1b: rest() skips open eat on raw chicken right after refuge NO_FOOD, but eats cooked food normally', async () => {
  const runRest = async (bag: Record<string, number>, refugeCode: string) => {
    const acts: Array<{ method: string; params: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 6, food: 6, pos: { x: 32, y: 70, z: -101 },
        inventory: Object.assign({}, bagIn), offHand: { item: 'shield', count: 1 },
        playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 1 }
      };
      sit = {
        surface: false, night: false, inWater: false, foes: 1, buried: false,
        first: { name: 'skeleton', dist: 8, ranged: true },
        fight: { first: { name: 'skeleton', dist: 8, ranged: true }, order: [{ name: 'skeleton', dist: 8, ranged: true }] }
      };
      died = false;
      resting = false;
      routeHealing = false;
      let refugeRan = false;
      log = () => {};
      sense = async () => { if (refugeRan) sit.foes = 0; };
      readMemory = async () => {};
      cook = async () => {};
      quickHunt = async () => {};
      refugeRun = async () => { refugeRan = true; return { status: 'done', detail: { code: refugeCodeIn, hp: 6 } }; };
      act = async (method, params = {}) => {
        onAct(method, params);
        if (method === 'eat') { state.food = 14; state.health = 16; }
        return { status: 'done', detail: {} };
      };
      module.exports = { rest };
    `, { globals: { bagIn: bag, refugeCodeIn: refugeCode, onAct: (method: string, params: any) => acts.push({ method, params }) } })
    await ctx.module.exports.rest(16)
    return acts
  }

  const rawChickenActs = await runRest({ chicken: 1, cobblestone: 150 }, 'NO_FOOD')
  assert.equal(rawChickenActs.some(a => a.method === 'eat'), false,
    `must NOT call open eat on raw chicken right after refuge NO_FOOD; got: ${JSON.stringify(rawChickenActs)}`)

  const cookedActs = await runRest({ cooked_mutton: 2, cobblestone: 150 }, 'OK')
  assert.equal(cookedActs.some(a => a.method === 'eat'), true,
    'must still call eat when carrying real cooked food')
})

// ============================================================================
// W170-2 (w169-l3-fullrun s3@52.2m at y=-54):
//   Underground (!sit.surface) without armor (armor=0) and already wounded
//   (hp=12) against >=2 foes (foes=3 cave zombies), answerThreat must shelter
//   via refugeRun (minHp: 18) instead of walking into open melee fight!
//   Contrast: at hp=20 or against a single zombie (foes=1), retains melee fight.
// ============================================================================

test('W170-2: underground unarmored wounded vs >=2 foes takes refugeRun instead of open melee fight', async () => {
  const runThreat = async ({ hp, armor, foes, surface = false }: { hp: number; armor: number; foes: number; surface?: boolean }) => {
    const calls: Array<{ fn: string; arg?: any }> = []
    const order = Array.from({ length: foes }, (_, i) => ({ name: 'zombie', dist: 5.4 + i * 2, ranged: false }))
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: hpIn, food: 18, pos: { x: 49, y: -54, z: 6 },
        inventory: { stone_sword: 1, cobblestone: 64 }, offHand: null, armor: {},
        playPolicy: { mode: 'speedrun' }
      };
      sit = {
        surface: surfaceIn, night: false, inWater: false, foes: foesIn, armed: true, verdict: 'бить',
        first: orderIn[0],
        fight: { first: orderIn[0], order: orderIn, expectedDamage: 6 }
      };
      died = false;
      fighting = false;
      log = () => {};
      armorPointsNow = () => armorIn;
      nearWalkers = async () => Math.min(foesIn, 2);
      inSealedBurrow = () => false;
      sense = async () => {};
      eatTo = async () => {};
      boxAndDown = async () => false;
      refugeRun = async (why, opts = {}) => { onCall('refugeRun', { why, opts }); return { status: 'done', detail: {} }; };
      fightOrLeave = async (opts = {}) => { onCall('fightOrLeave', opts); return { status: 'done', detail: {} }; };
      act = async (method, params = {}) => { onCall('act:' + method, params); return { status: 'done', detail: {} }; };
      module.exports = { answerThreat };
    `, {
      globals: {
        hpIn: hp, armorIn: armor, foesIn: foes, surfaceIn: surface, orderIn: order,
        onCall: (fn: string, arg: any) => calls.push({ fn, arg })
      }
    })
    await ctx.module.exports.answerThreat()
    return calls
  }

  // Exact S3@52.2m snapshot: y=-54, hp=12, armor=0, foes=3 -> MUST refugeRun, NOT fightOrLeave!
  const s3 = await runThreat({ hp: 12, armor: 0, foes: 3 })
  assert.equal(s3.some(c => c.fn === 'refugeRun'), true, `expected refugeRun for hp=12, armor=0, foes=3; got ${JSON.stringify(s3)}`)
  assert.equal(s3.some(c => c.fn === 'fightOrLeave'), false, 'must NOT open-fight 3 cave zombies at hp=12 unarmored')

  // Contrast 1: full HP (hp=20) vs 2 cave zombies -> retains normal melee fight.
  const fullHp = await runThreat({ hp: 20, armor: 0, foes: 2 })
  assert.equal(fullHp.some(c => c.fn === 'fightOrLeave'), true, 'full HP vs 2 zombies should still take normal melee fight')

  // Contrast 2: 1-on-1 (foes=1) at hp=12 -> retains normal melee fight.
  const oneOnOne = await runThreat({ hp: 12, armor: 0, foes: 1 })
  assert.equal(oneOnOne.some(c => c.fn === 'fightOrLeave'), true, '1-on-1 at hp=12 should still take normal melee fight')
})

// ============================================================================
// W170-3 (w169-l3-fullrun s2@26.6m at y=111 without water_bucket):
//   A) pathing.ts updateMovements adds a cliff-rim step cost (>=40) on high
//      Overworld mountains (y>=95) without MLG water when an adjacent cell has
//      a sheer >=10-block drop with no floor/water; flat inland / water below /
//      ready MLG bucket stay 0.
//   B) stages/overworld.ts water stage at (40,111,-32) with knownWater at
//      (41,95,-13) (19 bl. away) walks safely to knownWater via goto(surface:strict)
//      instead of skipping (>20 bl. gap) straight into blind 80-bl. explore!
// ============================================================================

test('W170-3a: pathing penalizes sheer cliff rims on y>=95 Overworld mountains during surfaceWalk without water_bucket', () => {
  const makePathing = ({ bucket = false, cliffWater = false, sheer = true, surfaceWalk = true } = {}) => {
    const items = bucket ? [{ name: 'water_bucket', type: registry.itemsByName.water_bucket.id, count: 1, slot: 40 }] : []
    const slots = Array(46).fill(null)
    if (bucket) slots[40] = items[0]
    const bot: any = {
      version: '1.21.11', registry, health: 19, food: 16, entities: {},
      game: { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 },
      entity: { id: 1, position: new Vec3(40.5, 111, -32.5), velocity: new Vec3(0, 0, 0), onGround: true, effects: {} },
      inventory: { items: () => items, slots }, _ndFallGuard: { barAt: 0 },
      blockAt (pos: any) {
        const p = pos.floored()
        let name = 'air'
        // Solid mountain ledge at x <= 40 (y = 110); sheer drop at x = 41 down to y = 90 (or water at y = 105).
        if (p.x <= 40 && p.y <= 110) name = 'stone'
        else if (!sheer && p.y <= 107) name = 'stone'
        else if (cliffWater && p.x === 41 && p.y === 105) name = 'water'
        else if (p.y <= 90) name = 'stone'
        const blk = Block.fromStateId(registry.blocksByName[name].defaultState, 0)
        blk.position = p
        return blk
      },
      pathfinder: { movements: null, bestHarvestTool: () => null, isMoving: () => false, setMovements (m: any) { this.movements = m } }
    }
    const s: any = Object.assign({
      bot, surfaceWalk, surfaceStrict: false, pathGoalY: null,
      bridgeWanted: false, sprintWanted: true, stuckCells: new Map()
    }, pathing)
    s.updateMovements(true)
    const stepCost = (x: number, y: number, z: number) => {
      const blk = bot.blockAt(new Vec3(x, y, z))
      return bot.pathfinder.movements.exclusionAreasStep.reduce((sum: number, fn: any) => sum + (fn(blk) || 0), 0)
    }
    return { stepCost }
  }

  // Rim cell (40,111,-32) next to sheer 20-bl. cliff at x=41, during surfaceWalk without water_bucket -> penalized (>=40).
  const rimNoWater = makePathing({ bucket: false, sheer: true, surfaceWalk: true })
  assert.ok(rimNoWater.stepCost(40, 111, -32) >= 40, 'sheer cliff rim at y=111 during surfaceWalk without water_bucket must carry cliff penalty')
  assert.equal(rimNoWater.stepCost(38, 111, -32), 0, 'inland cell 2 bl. away from cliff must have 0 cliff penalty')

  // Non-surfaceWalk (sky-platform / arena / ordinary goto) -> 0 cliff penalty so sky-cubes remain natively routable!
  const skyPlatform = makePathing({ bucket: false, sheer: true, surfaceWalk: false })
  assert.equal(skyPlatform.stepCost(40, 111, -32), 0, 'non-surfaceWalk sky platform must stay free of mountain cliff penalty')

  // Shallow 3-bl. terrace -> 0 penalty (keeps normal mountain descents smooth).
  const terrace = makePathing({ bucket: false, sheer: false, surfaceWalk: true })
  assert.equal(terrace.stepCost(40, 111, -32), 0, 'shallow 3-bl. drop must have 0 cliff penalty')

  // Water below cliff -> 0 penalty (safe landing).
  const overWater = makePathing({ bucket: false, sheer: true, cliffWater: true, surfaceWalk: true })
  assert.equal(overWater.stepCost(40, 111, -32), 0, 'cliff above water must have 0 cliff penalty')

  // Ready MLG water_bucket -> 0 penalty.
  const withMlg = makePathing({ bucket: true, sheer: true, surfaceWalk: true })
  assert.equal(withMlg.stepCost(40, 111, -32), 0, 'ready MLG water_bucket should not suffer no-water cliff penalty')
})

test('W170-3b: water stage approaches remembered knownWater 19 bl. away via surface:strict goto before blind explore', async () => {
  const source = campaignTs()
  const waterStage = statementOf(source, "defStage('water',")
  const acts: Array<{ method: string; params: any }> = []
  const bag: Record<string, number> = { bucket: 1 }
  const ctx: any = {
    process: { env: { ND_OW_WATER_MEMORY: '1', ND_OW_KIT_WATER: '1' } },
    OW_DEEP: false,
    known: { portal: null },
    knownWater: { x: 41, y: 95, z: -13 },
    shaftWaterSeen: null,
    waterSearchView: 'v0',
    waterMemoryTried: new Set(),
    state: { dimension: 'overworld', health: 19, food: 16, pos: { x: 40, y: 111, z: -32 }, inventory: bag, playPolicy: { mode: 'speedrun' } },
    sit: { surface: true, night: false, dusk: false, inWater: false, foes: 0 },
    died: false,
    strategyInterrupted: false,
    have: (k: any) => Object.entries(bag).reduce((n, [name, cnt]) => n + ((typeof k === 'string' ? name === k : k.test(name)) ? cnt : 0), 0),
    y: () => ctx.state.pos.y,
    sense: async () => {},
    kitWaterHere: async () => false,
    surfaceShaftNear: () => false,
    deepWater: async () => false,
    waterViaShaft: async () => false,
    gameClock: { now: () => 5000 },
    log: () => {},
    recoverGuard: async () => {},
    toSurface: async () => true,
    nightGuard: async () => {},
    nightWaterLeg: async () => false,
    walkAway: async () => {},
    waterSearchDirection: async () => 'north',
    setWaterSearchFailedView: () => {},
    setWaterDeepFailAt: () => {},
    act: async (method: string, params: any = {}) => {
      acts.push({ method, params })
      if (method === 'goto') {
        ctx.state.pos = { x: params.x, y: 95, z: params.z }
        bag.water_bucket = 1
        bag.bucket = 0
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _ok: any, fn: any) => { ctx.water = fn }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(waterStage, ctx)
  await ctx.water()

  const gotoCall = acts.find(a => a.method === 'goto')
  const exploreCall = acts.find(a => a.method === 'explore')
  assert.ok(gotoCall, `must walk to remembered knownWater 19 bl. away; acts=${JSON.stringify(acts)}`)
  assert.equal(gotoCall.params.x, 41)
  assert.equal(gotoCall.params.z, -13)
  assert.equal(gotoCall.params.surface, 'strict')
  assert.equal(exploreCall, undefined, 'must NOT launch blind 80-bl. explore off y=111 cliff when knownWater is 19 bl. away')
  assert.equal(bag.water_bucket, 1)
})

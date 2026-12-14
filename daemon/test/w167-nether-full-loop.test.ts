'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'
import { canApproachSpawner, isBotBurning } from '../src/blaze/approach'

test('W167-1a: canApproachSpawner blocks open approach without FR when burning or low HP, allows with FR', () => {
  const baseBot = (extra: any = {}) => ({
    entity: { position: new Vec3(115, 62, 20), isOnFire: false, metadata: [0], effects: extra.effects ?? {}, ...extra.entity },
    health: extra.health ?? 20,
    entities: {},
    registry: { effectsByName: { fire_resistance: { id: 12 } } },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' })
  })

  // Healthy, calm, no blazes -> can approach
  assert.equal(canApproachSpawner(baseBot(), new Set()), true)
  // Burning (entity.isOnFire) without FR -> must NOT approach openly
  assert.equal(isBotBurning(baseBot({ entity: { isOnFire: true } })), true)
  assert.equal(canApproachSpawner(baseBot({ entity: { isOnFire: true } }), new Set()), false)
  // Burning via metadata bit 0 without FR -> must NOT approach openly
  assert.equal(canApproachSpawner(baseBot({ entity: { metadata: [1] } }), new Set()), false)
  // Low HP (<=14) without FR -> must NOT approach openly
  assert.equal(canApproachSpawner(baseBot({ health: 14 }), new Set()), false)
  // With Fire Resistance active -> allowed even while burning / hp 14
  assert.equal(canApproachSpawner(baseBot({ entity: { isOnFire: true }, health: 14, effects: { 12: { id: 12, amplifier: 0 } } }), new Set()), true)
})

test('W167-1b: walkToward honors stopIf guard (pre-walk and mid-walk) and rodsApproach passes stopIf for >32 bl.', async () => {
  const walkSrc = declSource(require.resolve('../src/nether/walk'), 'walkToward')
  const gameClock = require('../src/game-clock')
  let travelCalls = 0
  let goalCleared = 0
  let boreCalls = 0
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(115, 62, 20) },
    health: 20,
    pathfinder: { setGoal: (g: any) => { if (g === null) goalCleared++ } }
  })

  let danger = true
  const ctx: any = cjsContext({
    gameClock,
    Vec3,
    MAX_WALK_DEPTH: 2,
    goals: { GoalNear: class {}, GoalNearXZ: class {} },
    xyz: (p: any) => p,
    stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
    gotoPath: () => Object.assign(new Promise(() => {}), { cancel () {} }),
    guarded: async (_s: any, c: any, fn: any) => fn(c),
    bore: async () => { boreCalls++; return { moved: 0, dug: 0 } },
    require: (p: string) => {
      if (p === '../movement') return {
        travelXZ: async (_b: any, sub: any) => {
          travelCalls++
          // Simulate blaze spotting bot mid-leg
          danger = true
          bot.emit('physicsTick')
          return { ok: false, aborted: sub.aborted }
        }
      }
      return require(p)
    }
  })
  vm.runInNewContext(`${walkSrc}\nthis.walkToward = walkToward`, ctx)

  // Pre-walk stopIf=true -> returns immediately without walking or boring
  const rPre = await ctx.walkToward({ bot }, { aborted: false, onAbort: [] }, new Vec3(85, 77, 12), gameClock.now() + 60000, { range: 7, stopIf: () => danger })
  assert.equal(rPre.ok, false)
  assert.equal(rPre.stopped, 'stopIf')
  assert.equal(travelCalls, 0)
  assert.equal(boreCalls, 0)

  // Mid-walk stopIf triggers on physicsTick -> aborts leg, clears goal, skips stair-climb bore
  danger = false
  const rMid = await ctx.walkToward({ bot }, { aborted: false, onAbort: [] }, new Vec3(85, 77, 12), gameClock.now() + 60000, { range: 7, stopIf: () => danger })
  assert.equal(rMid.ok, false)
  assert.equal(rMid.stopped, 'stopIf')
  assert.equal(travelCalls, 1)
  assert.ok(goalCleared >= 1, 'stopIf must clear pathfinder goal')
  assert.equal(boreCalls, 0, 'stopIf abort must skip stair-climb bore')

  // Verify rodsApproach passes stopIf to walkToward when distance > 32
  const stagesSrc = declSource(require.resolve('../src/blaze/farm-rods/stages'), 'rodsApproach')
  let capturedOpts: any = null
  const stagesCtx: any = cjsContext({
    gameClock,
    SPAWNER_RANGE: 16,
    liveBlazes: () => [],
    seesMe: () => false,
    canApproachSpawner: () => true,
    hasEffect: () => false,
    drinkFireResistance: async () => 'нет',
    sleep: async () => {},
    xyz: (p: any) => p,
    log () {},
    walkNear: async () => ({ ok: true }),
    require: (p: string) => {
      if (p === '../../nether-route') return { enabled: () => false, gridOf: () => null }
      if (p === '../../nether') return {
        walkToward: async (_s: any, _c: any, _t: any, _dl: any, opts: any) => { capturedOpts = opts; return { ok: false, stopped: 'stopIf' } }
      }
      return require(p)
    }
  })
  vm.runInNewContext(`${stagesSrc}\nthis.rodsApproach = rodsApproach`, stagesCtx)
  const fr: any = {
    bot: { entity: { position: new Vec3(115, 62, 20) }, health: 20 },
    ctl: { aborted: false, onAbort: [] },
    session: {},
    spawner: new Vec3(85, 77, 12),
    dead: new Set(),
    deadline: gameClock.now() + 180000,
    here: 'the_nether'
  }
  await stagesCtx.rodsApproach(fr)
  assert.equal(typeof capturedOpts?.stopIf, 'function', 'rodsApproach must pass stopIf to walkToward when spawner is >32 bl. away')
})

test('W167-2: bastion approachSite closes 32..40 bl. dead zone for unrecognized blind bastion (!memo)', async () => {
  const approachSrc = declSource(require.resolve('../src/bastion/run-approach'), 'approachSite')
  let approachFarCalls = 0
  const makeCtx = (): any => cjsContext({
    Vec3,
    log () {},
    approachGold: () => [],
    miningCycle: { needsKnownGoldApproach: () => true },
    approachFar: async () => { approachFarCalls++; return undefined },
    require: (p: string) => {
      if (p === '.././nether-route') return { bruteSpots: () => [] }
      if (p === '.././nether-cover') return { blind: () => true }
      return require(p)
    }
  })

  // Unrecognized bastion (!memo) at 37 bl. (s2 in w166-l25-ne-run!) -> MUST trigger approachFar!
  const ctxBlind = makeCtx()
  vm.runInNewContext(`${approachSrc}\nthis.approachSite = approachSite`, ctxBlind)
  await ctxBlind.approachSite({
    session: {}, p: {}, mode: 'both', memo: null,
    rec: { x: 14, y: 79, z: 91 },
    st: { pred: new Map(), sealedState: null },
    bot: { entity: { position: new Vec3(16, 61, 59) } } // 37 bl. 3D from (14,79,91)
  })
  assert.equal(approachFarCalls, 1, 'unrecognized blind bastion at 37 bl. must run approachFar instead of hitting sealedSurvey >32 dead zone')

  // Already recognized bastion (memo present, pred non-empty) at 37 bl. -> nearMemo=true, skips approachFar
  approachFarCalls = 0
  await ctxBlind.approachSite({
    session: {}, p: {}, mode: 'both', memo: { starts: [{}] },
    rec: { x: 14, y: 79, z: 91 },
    st: { pred: new Map([['1,2,3', {}]]), sealedState: null },
    bot: { entity: { position: new Vec3(16, 61, 59) } }
  })
  assert.equal(approachFarCalls, 0, 'recognized bastion with pred targets at 37 bl. should not re-run far approach')
})

test('W167-3: brute-shelter assessExit exits quiet 0-pickaxe hold after >=16s while staying safe if live brute is visible', () => {
  const src = declSource(require.resolve('../src/brute-shelter'), 'assessExit')
  let fakeNow = 100000
  let liveBrutes = 0
  const ctx: any = cjsContext({
    clock: { now: () => fakeNow },
    memory: {
      enabled: () => true,
      observe () {},
      riskNear: () => ({ count: 1 }),
      spots: () => [{ id: 1, x: 70, y: 48, z: 10, seenAt: 90000, firstSeenAt: 80000 }],
      penalty: () => 8 // openCost = 1 + 8*4 = 33
    },
    liveThreatNear: () => ({ piglins: 0, brute: liveBrutes, hoglin: 0, nearest: liveBrutes ? 8 : null }),
    goldArmorPieces: () => 1,
    require: (p: string) => {
      if (p === './items') return { usesLeft: () => 0 }
      return require(p)
    }
  })
  vm.runInNewContext(`${src}\nthis.assessExit = assessExit`, ctx)

  const bot: any = {
    entity: { position: new Vec3(75, 48, 10), isInLava: false },
    health: 20,
    food: 18,
    inventory: { items: () => [{ name: 'netherrack', count: 64 }] } // 0 pickaxes!
  }

  // t=0s: initial quiet hold -> mode === 'hold'
  const c0 = ctx.assessExit(bot, { x: 75, y: 51, z: 10 })
  assert.equal(c0.mode, 'hold', 'must hold initially when brute is remembered and 0 pickaxes')

  // t=+20s with NO live brute and full HP -> holdCost escalates past openCost -> mode === 'risk'
  fakeNow += 20000
  const c1 = ctx.assessExit(bot, { x: 75, y: 51, z: 10 })
  assert.equal(c1.mode, 'risk', 'quiet 0-pickaxe stall >=16s with no live brute and hp>=16 must allow cautious exit instead of infinite BRUTE_MEMORY_REPLAN')

  // If a LIVE brute IS visible outside -> threatCost=60 keeps openCost huge -> must NOT risk!
  liveBrutes = 1
  const c2 = ctx.assessExit(bot, { x: 75, y: 51, z: 10 })
  assert.notEqual(c2.mode, 'risk', 'must NEVER switch to risk when a live brute is visible')
})

test('W167-3b: travel goToward exits cleanly after 2 consecutive BRUTE_MEMORY_REPLAN stalls at same spot with 0 pickaxes', async () => {
  let gotoCalls = 0
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 75, y: 48, z: 10 },
    health: 20,
    food: 18,
    inventory: { netherrack: 64, cobblestone: 34, stick: 2 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  const c = campaign(st, { foes: 0, pickLeft: 0 }, (method) => {
    if (method === 'goto') {
      gotoCalls++
      return { rpcResult: { status: 'failed', code: 'BRUTE_MEMORY_REPLAN', error: 'brute memory: covered exit requires replan', state: st, events: [] } }
    }
    return {}
  })
  const report: any = { home: true }
  const ok = await c.goToward({ x: 7, y: 85, z: -8 }, 4, 1, null, report)
  assert.equal(ok, false)
  assert.equal(gotoCalls, 2, 'must exit goToward on 2nd consecutive BRUTE_MEMORY_REPLAN stall with 0 pickaxes instead of burning 3+ legs')
  assert.ok(report.bruteAt, 'report.bruteAt should record stalled spot')
})

test('W167-4: tunnel.ts noBreach:true forbids open-air breach plans and ne-gold-first passes noBreach when unarmored', async () => {
  const planSegSrc = declSource(require.resolve('../src/tunnel'), 'planSegment')
  const gameClock = require('../src/game-clock')
  let breachPlanCalls = 0
  let gotoCalls = 0
  const ctx: any = cjsContext({
    gameClock,
    NEXT: Symbol('next'),
    log () {},
    require: (p: string) => {
      if (p === 'mineflayer-pathfinder') return { goals: { GoalNearXZ: class {} } }
      return require(p)
    }
  })
  vm.runInNewContext(`${planSegSrc}\nthis.planSegment = planSegment`, ctx)

  const tc: any = {
    ctl: { aborted: false },
    opts: { noBreach: true },
    bot: {
      entity: { position: new Vec3(43, 66, -27) },
      pathfinder: { goto: async () => { gotoCalls++ }, setGoal () {} }
    },
    SL: {
      worldView: () => ({ cls: () => 'solid', dig: () => 1 }),
      fillerCount: () => 32,
      plan: async (args: any) => {
        if (args.breachOk) breachPlanCalls++
        return { ok: false, nodes: 50, why: 'blocked' }
      },
      localAir: () => null,
      key: (x: number, y: number, z: number) => `${x},${y},${z}`,
      keyV: (v: any) => `${v.x},${v.y},${v.z}`
    },
    feetNow: () => new Vec3(43, 66, -27),
    log () {},
    deadline: gameClock.now() + 60000,
    S: { own: new Set(), plans: 0, planMs: 0 },
    body: () => [new Vec3(43, 66, -27)],
    st: { segs: 0, stepped: false },
    fails: 1,
    farFromNb: () => true,
    refreshFoes () {},
    nearFoe: () => false,
    breachFn: () => false
  }
  const fr: any = { me: new Vec3(43, 66, -27), leg: null, ux: 1, uz: 0, last: false, ex: 36, ey: 54, ez: -18, tol: 2, ytol: 4, box: {} }
  await ctx.planSegment(tc, fr)
  assert.equal(breachPlanCalls, 0, 'noBreach:true must NEVER call SL.plan with breachOk')
  assert.equal(gotoCalls, 0, 'noBreach:true must NEVER step out into open air via pathfinder.goto')

  // Verify ne-gold-first passes noBreach:true, avoidPiglins:true to tunnelTo when !goldWorn and skips deep (>8) memory ores in crimson_forest
  const ngfSrc = declSource(require.resolve('../src/ne-gold-first'), 'goldFirst')
  const tunnelCalls: any[] = []
  const shallowOre = new Vec3(40, 65, -27)
  const deepCrimsonOre = new Vec3(36, 54, -18)
  const ngfBot: any = {
    entity: { position: new Vec3(43, 66, -27), eyeHeight: 1.62 },
    health: 20,
    registry: { blocksByName: { nether_gold_ore: { id: 99 } } },
    inventory: { items: () => [], slots: [] },
    blockAt: (p: any) => {
      if (p.x === shallowOre.x && p.y === shallowOre.y && p.z === shallowOre.z) return { name: 'nether_gold_ore' }
      if (p.x === deepCrimsonOre.x && p.y === deepCrimsonOre.y && p.z === deepCrimsonOre.z) return { name: 'nether_gold_ore' }
      return { name: 'netherrack', biome: { name: 'crimson_forest' } }
    }
  }
  const T = { goldWorn: () => false, countOf: () => 0, armGold: async () => false }
  const E = {
    nearest: () => [
      { x: deepCrimsonOre.x, y: deepCrimsonOre.y, z: deepCrimsonOre.z },
      { x: shallowOre.x, y: shallowOre.y, z: shallowOre.z }
    ],
    entities: () => []
  }
  const sight = { visibleOf: () => [] }
  const tunnel = {
    tunnelTo: async (_s: any, _c: any, ore: any, opts: any) => { tunnelCalls.push({ ore, opts }); return { ok: false, why: 'sealed' } }
  }
  const ngfCtx: any = cjsContext({
    Vec3,
    gameClock,
    T,
    E,
    sight,
    tunnel,
    countOf: () => 0,
    log () {},
    decide () {},
    inNether: () => true,
    inPortalCell: () => false,
    portalCellsNear: () => [],
    nudgeOutOfPortal: async () => {},
    stepAwayFromPortal: async () => {},
    portalWatch: async (_b: any, c: any, fn: any) => ({ result: await fn(c), alarm: '' }),
    watched: async (_b: any, c: any, fn: any) => ({ result: await fn(c), alarm: '' }),
    openSafe: () => false,
    openOre: async () => ({ ok: false }),
    digOre: async () => ({ ok: false }),
    bruteNear: () => false,
    HOSTILE: /hoglin|piglin/,
    BASTION_BLK: /blackstone_brick/,
    require: (p: string) => {
      if (p === './bastion/take-gold-block') return T
      if (p === './tunnel') return tunnel
      if (p === './perception/eyes') return E
      if (p === './sight') return sight
      if (p === './brute-memory') return { observe () {}, spots: () => [] }
      if (p === './bastion/hyp-focus') return { brutePosts: () => [] }
      if (p === './perception/senses') return { heard: () => [] }
      return require(p)
    }
  })
  vm.runInNewContext(`${ngfSrc}\nthis.goldFirst = goldFirst`, ngfCtx)
  await ngfCtx.goldFirst({ bot: ngfBot }, { aborted: false, onAbort: [] }, { timeoutSeconds: 30, probe: false })
  assert.equal(tunnelCalls.length, 1, 'should only attempt shallow ore and skip deep (>8 bl.) crimson_forest memory ore')
  assert.deepEqual({ x: tunnelCalls[0].ore.x, y: tunnelCalls[0].ore.y, z: tunnelCalls[0].ore.z }, { x: 40, y: 65, z: -27 })
  assert.equal(tunnelCalls[0].opts.noBreach, true, 'unarmored ne-gold-first must pass noBreach:true')
  assert.equal(tunnelCalls[0].opts.avoidPiglins, true, 'unarmored ne-gold-first must pass avoidPiglins:true')
})

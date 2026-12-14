'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { runInNewContext } from 'node:vm'
import { DEFAULT_TIMING, KNOWN_SITE_GOLD, barterPlan, type BarterState } from '../src/core/barter-model'
import * as BF from '../src/barter-flow'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { fact } from '../src/core/world-state'
import { worldFromObservation } from '../src/environments/mineflayer'
import { bastionEntryFace, BASTION_BODY_LO_Y, BASTION_BODY_R } from '../src/fortress/grid'
import * as netherPlan from '../campaign/nether-plan'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

// ---------------------------------------------------------------------------
// 1. barter-model.ts: trade carried gold >= 8 promptly; < 8 at unsurveyed site mines
// ---------------------------------------------------------------------------
test('W158-1: barterPlan trades carried gold >= 8 at a rich bastion instead of forcing mine 99, while gold=1 at unsurveyed site mines', () => {
  const base: BarterState = {
    pearls: 0,
    required: 12,
    gold: 0,
    here: { gold: 153, travelSeconds: 0 },
    delivery: 0.9,
    timing: DEFAULT_TIMING
  }
  for (const carried of [8, 24, 44]) {
    const dec = barterPlan({ ...base, gold: carried })
    assert.equal(dec.action, 'trade', `carried ${carried} ingots must trade immediately, got ${dec.action}`)
    assert.equal(dec.batch, carried)
  }
  // Scrap < 8 ingots at a found-but-unsurveyed bastion still picks mine (KNOWN_SITE_GOLD=153) over endermen/1-ingot stall
  const unsurveyed = BF.plan({
    pearls: 2,
    required: 12,
    gold: 1,
    siteIngots: null,
    bastionKnown: true,
    siteTravelSeconds: 40,
    endermenSecondsPerPearl: 900
  })
  assert.equal(unsurveyed.action, 'mine')
  assert.ok(unsurveyed.batch >= 9 && unsurveyed.batch <= KNOWN_SITE_GOLD)
})

// ---------------------------------------------------------------------------
// 2. speedrun.ts: PiglinBarter >= 8 contract & ReturnHomeForSupply not trapped
// ---------------------------------------------------------------------------
test('W158-2: speedrun PiglinBarter requires gold >= 8 and ReturnHomeForSupply is not trapped by stacked surcharges', () => {
  const reg = speedrunRegistry({ eyes: 12 })
  const barter = reg.get('PiglinBarter')!
  assert.ok(barter, 'PiglinBarter must exist')

  const mkNether = (gold: number, extraInv: Record<string, number> = {}, health = 20, food = 20, swings = 200) =>
    worldFromObservation({
      state: {
        dimension: 'the_nether',
        health,
        food,
        inventory: { gold_ingot: gold, ...extraInv },
        pos: { x: 20, y: 60, z: 20 }
      },
      known: { netherPortal: { x: 0, y: 60, z: 0 }, bastion: { x: 60, y: 64, z: 20 } },
      facts: {
        portal: fact(true, 'observed', 0),
        nether_portal: fact(true, 'observed', 0),
        bastion: fact(true, 'observed', 0),
        nether_tools_ready: fact(swings > 0, 'observed', 0),
        nether_pick_swings: fact(swings, 'observed', 0)
      }
    }, 0)

  assert.equal(barter.preconditions(mkNether(1)), false, '1 ingot must not enable PiglinBarter')
  assert.equal(barter.preconditions(mkNether(7)), false, '7 ingots must not enable PiglinBarter')
  assert.equal(barter.preconditions(mkNether(8)), true, '8 ingots must enable PiglinBarter')

  // Toolless + foodless at a known bastion when AcquireNetherTools is exhausted must choose ReturnHomeForSupply
  const trapped = mkNether(0, { netherrack: 16 }, 14, 10, 0)
  const pHome = plan(reg, trapped, dragonGoal, {
    excluded: new Set(['AcquireNetherTools']),
    retryStates: new Map([['AcquireNetherTools', trapped]])
  })
  assert.equal(pHome.steps[0]?.id, 'ReturnHomeForSupply', `toolless/hungry bot must return home, got ${pHome.steps.slice(0, 3).map(s => s.id).join(' -> ')}`)

  // craftPickHere still prevents needless ReturnHomeForSupply when blackstone + sticks + table are carried
  const retHome = reg.get('ReturnHomeForSupply')!
  const craftable = mkNether(0, { blackstone: 12, stick: 4, crafting_table: 1, cooked_beef: 6 }, 20, 20, 0)
  assert.equal(retHome.preconditions(craftable), false, 'bot with craftable pick and food must not trigger lowSupplyHome')
})

// ---------------------------------------------------------------------------
// 3. nether-plan.ts: bastionExtractionPending (no-surrender lock) removed
// ---------------------------------------------------------------------------
test('W158-3: nether-plan removes bastionExtractionPending lock', () => {
  assert.equal('bastionExtractionPending' in netherPlan, false)
})

// ---------------------------------------------------------------------------
// 4. fortress/grid.ts: bastionEntryFace clamps y to [32, node.y] and picks facing face
// ---------------------------------------------------------------------------
test('W158-4: bastionEntryFace targets accessible bastion body face at clamped bot level (never roof y=73)', () => {
  const node = { x: 133, y: 73, z: 39 }
  const lowBot = { x: 40, y: 46, z: 39 }
  const face = bastionEntryFace(node, lowBot)
  assert.equal(face.y, 46, 'must stay at bot body level y=46 instead of climbing to roof y=73')
  assert.equal(face.x, node.x - BASTION_BODY_R)
  assert.equal(face.z, 39)
  assert.equal(face.side, 'W')
  assert.ok(face.dist > 50)

  const deepBot = { x: 133, y: 24, z: 120 }
  const deepFace = bastionEntryFace(node, deepBot)
  assert.equal(deepFace.y, BASTION_BODY_LO_Y, 'must clamp below template bottom to BASTION_BODY_LO_Y (32)')
  assert.equal(deepFace.side, 'S')

  const roofBot = { x: 133, y: 95, z: 39 }
  const roofFace = bastionEntryFace(node, roofBot)
  assert.equal(roofFace.y, node.y, 'must clamp above node roof to node.y')
  assert.equal(roofFace.dist, 0)
})

// ---------------------------------------------------------------------------
// 5. bastion/run-loop.ts: sealedSurvey stays within <= 32 bl. and enforces goldWorn on open walks
// ---------------------------------------------------------------------------
test('W158-5: sealedSurvey stops immediately beyond 32 bl. and never walks open without gold armor', async () => {
  const src = declSource(require.resolve('../src/bastion/run-loop'), 'sealedSurvey')

  // Case A: > 32 bl. away without seen bricks/gold/pred -> stop without calling closedBore
  let boreCallsFar = 0
  const stFar = { supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(), chestSeen: new Map(), looted: new Set(), notRecognized: false, sealedDone: false }
  const bxFar = {
    st: stFar,
    bot: { entity: { position: { x: 0, y: 50, z: 0 } }, inventory: { items: () => [] } },
    center: { x: 55, y: 70, z: 0 },
    ctl: { aborted: false },
    session: {},
    deadline: 150_000,
    vantage: 0,
    points: []
  }
  const coverFar = { blind: () => true, closedBore: async () => { boreCallsFar++; return { moved: 0, down: 0 } } }
  const ctxFar = cjsContext({
    bx: bxFar,
    gameClock: { now: () => 1000 },
    goldWorn: () => false,
    bruteDefense: async () => false,
    survey() {},
    log() {},
    mobs: () => [],
    seesMob: () => false,
    walkUnlessBrute: async () => { throw new Error('must not walk') },
    bastionChestPieAim: () => null,
    probeTarget: () => ({ x: 20, z: 0 }),
    require: (p: string) => p.endsWith('nether-cover') ? coverFar : { lowPicks: () => 1, lowUses: () => 100, highPickUses: () => 100, pickBudget: () => ({ craftable: 0 }) }
  })
  const turnFar = await runInNewContext(src + '\nsealedSurvey(bx)', ctxFar)
  assert.equal(turnFar, 'stop')
  assert.equal(stFar.notRecognized, true)
  assert.equal(boreCallsFar, 0, 'sealedSurvey must not bore when > 32 bl. from bastion')

  // Case B: inside 24 bl., closedBore stalls on open terrain, NO gold armor -> walkUnlessBrute must NOT be called
  let openWalkCalls = 0
  const stUnarmored = { supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(), chestSeen: new Map(), looted: new Set(), probes: 0 }
  const bxUnarmored = {
    st: stUnarmored,
    bot: { entity: { position: { x: 0, y: 50, z: 0, clone: () => ({ distanceTo: () => 0 }) } }, inventory: { items: () => [{ name: 'stone_pickaxe' }] } },
    center: { x: 22, y: 55, z: 0 },
    ctl: { aborted: false },
    session: {},
    deadline: 150_000,
    vantage: 0,
    points: []
  }
  const coverStall = {
    blind: () => true,
    closedBore: async () => ({ moved: 0, down: 0, dug: 0, danger: false, why: 'на открытом: ни вниз (сторона закрыта), ни в стену' })
  }
  const ctxUnarmored = cjsContext({
    bx: bxUnarmored,
    gameClock: { now: () => 1000 },
    goldWorn: () => false,
    bruteDefense: async () => false,
    survey() {},
    log() {},
    mobs: () => [],
    seesMob: () => false,
    walkUnlessBrute: async () => { openWalkCalls++; return { ok: true } },
    bastionChestPieAim: () => null,
    probeTarget: () => ({ x: 22, z: 0 }),
    require: (p: string) => p.endsWith('nether-cover') ? coverStall : { lowPicks: () => 1, lowUses: () => 100, highPickUses: () => 100, pickBudget: () => ({ craftable: 0 }) }
  })
  const turnUnarmored = await runInNewContext(src + '\nsealedSurvey(bx)', ctxUnarmored)
  assert.equal(turnUnarmored, 'stop')
  assert.equal(openWalkCalls, 0, 'unarmored bot must never run openApproach/ledgeShift')
})

// ---------------------------------------------------------------------------
// 6. bastion/run.ts: tryBarter enforces >= 8 fresh / >= 24 between-mining and skips aggressive piglins
// ---------------------------------------------------------------------------
test('W158-6: tryBarter enforces >= 8 ingots for fresh trade, >= 24 between mining, and skips aggressive piglins', async () => {
  const src = declSource(require.resolve('../src/bastion/run'), 'tryBarter')
  const runCase = async (ingots: number, force: boolean, aggro: boolean, alreadyTraded = 0) => {
    let rounds = 0
    let melted = 0
    const bx: any = {
      session: {},
      ctl: { aborted: false },
      bot: {},
      st: { traded: alreadyTraded, lastBarter: '' },
      mode: 'auto',
      keep: 0,
      deadline: 100_000,
      barterNext: 0
    }
    const ctx = cjsContext({
      bx,
      force,
      gameClock: { now: () => 10_000 },
      done: () => false,
      goldReady: async () => true,
      meltNuggets: async () => { melted++ },
      piglinsAround: () => [{ id: 1 }],
      aggressive: () => aggro,
      spare: () => ingots,
      countOf: (_b: any, name: string) => name === 'gold_ingot' ? ingots : 0,
      unpackGold: async () => {},
      barterRound: async () => { rounds++; return { spent: Math.min(ingots, 24), handed: ingots, thrown: 0, gained: {}, seconds: 5 } },
      log() {}
    })
    const ok = await runInNewContext(src + '\ntryBarter(bx, force)', ctx)
    return { ok, rounds, melted }
  }

  assert.equal((await runCase(12, false, false)).ok, false, 'between mining (!force) requires >= 24 ingots')
  assert.equal((await runCase(24, false, false)).ok, true, 'between mining (!force) trades at 24 ingots')
  assert.equal((await runCase(5, true, false, 0)).ok, false, 'fresh forced trade requires >= 8 ingots')
  assert.equal((await runCase(8, true, false, 0)).ok, true, 'fresh forced trade succeeds at 8 ingots')
  assert.equal((await runCase(5, true, false, 16)).ok, true, 'continuing an active trade finishes remaining < 8 ingots')
  assert.equal((await runCase(24, true, true, 0)).ok, false, 'must skip aggressive piglins')
})

// ---------------------------------------------------------------------------
// 7. ne-gold-first.ts: no unarmored open explore walk when guards are nearby
// ---------------------------------------------------------------------------
test('W158-7: ne-gold-first cancels open explore when guards are visible/heard instead of walking 24 bl. unarmored', async () => {
  const goldFirstPath = require.resolve('../src/ne-gold-first')
  const eyesPath = require.resolve('../src/perception/eyes')
  const sensesPath = require.resolve('../src/perception/senses')
  const actionsPath = require.resolve('../src/actions')
  const tgbPath = require.resolve('../src/bastion/take-gold-block')
  const bmPath = require.resolve('../src/brute-memory')
  const sightPath = require.resolve('../src/sight')

  const saved = new Map<string, any>()
  for (const p of [goldFirstPath, eyesPath, sensesPath, actionsPath, tgbPath, bmPath, sightPath]) {
    saved.set(p, require.cache[p])
  }

  let exploreCalls = 0
  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    require.cache[eyesPath] = fakeModule(eyesPath, {
      entities: () => [{ name: 'piglin', seen: true, dist: 12, pos: { x: 12, y: 64, z: 0 } }],
      nearest: () => []
    })
    require.cache[sensesPath] = fakeModule(sensesPath, { heard: () => [] })
    require.cache[actionsPath] = fakeModule(actionsPath, {
      explore: async () => { exploreCalls++; return { found: false } }
    })
    require.cache[tgbPath] = fakeModule(tgbPath, {
      goldWorn: () => false,
      armGold: async () => false,
      makeIronPick: async () => false
    })
    require.cache[bmPath] = fakeModule(bmPath, {
      observe() {},
      spots: () => []
    })
    require.cache[sightPath] = fakeModule(sightPath, {
      visibleOf: () => []
    })
    delete require.cache[goldFirstPath]

    const { Vec3 } = require('vec3')
    const bot: any = {
      world: 'the_nether',
      game: { dimension: 'the_nether' },
      health: 20,
      entity: { position: new Vec3(0, 64, 0), eyeHeight: 1.62 },
      registry: { blocksByName: { nether_gold_ore: { id: 100 } } },
      inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
    }
    const { goldFirst } = require(goldFirstPath)
    const res = await goldFirst({ bot, journal: { append() {} } }, { aborted: false }, { timeoutSeconds: 60 })
    assert.equal(exploreCalls, 0, 'must NOT launch open explore when piglin is visible at 12 bl. without gold armor')
    assert.match(String(res.stopped || ''), /стража рядом/)
  } finally {
    for (const [p, entry] of saved) {
      if (entry) require.cache[p] = entry
      else delete require.cache[p]
    }
  }
})

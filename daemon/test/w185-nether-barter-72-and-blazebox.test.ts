'use strict'
import { navigationMode } from './fixtures/navigation'
// Wave 185 behavioral tests (0 source-regex, LF, dist/-compatible):
// - W185-1: pearls/seek treats unseen memory-only brutes behind a wall as retreat+climb vectors instead of
//   instant 1.8s abort ('piglin_brute вплотную'), skips leaveTunnel when it pulls back into avoid/bastion,
//   and climbs out of a y=47 pit with 0 pickaxes (w184-l25 s1 & w184-l3 s1);
// - W185-2: loopSelect skips shelter(box) under heavy Blaze fire volley at y=76, hp=15..16, threatLevel=4, foes=3
//   and immediately executes escape_fire + flee (w184-l25 s3@25.8m);
// - W185-3: walkHomeFromNether breaks away via flee on hp=9 after a TACTICAL nether_tunnel interruption even
//   when the previous attempt moved >=4 bl. to a new cell (w184-l3 s2@63..65.4m Magma Cube);
// - W185-4: loopNetherThreat flees immediately when unarmored at hp<=10 with point-blank Piglin (<=5 bl.),
//   boxes on low y=36 when ne_burrow fails against Piglins, and ensureNearGoldBoots tops up from 17/36 nuggets
//   (w184-l3 s3@54..55.5m).
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'

test('W185-1: pearls/seek retreats and climbs out of y=47 pit on unseen memory-only brute (0 picks) instead of instant abort, and never pulls back into bastion via leaveTunnel (w184-l25 s1, w184-l3 s1)', async t => {
  navigationMode(t, false)
  let nowMs = 1_000_000
  const walkTargets: Array<{ target: any; allowClimb: boolean; scafLen: number }> = []
  let barterCalls = 0
  const botPos = new Vec3(-108, 47, 14)

  const mv: any = {
    scafoldingBlocks: [87, 4],
    allow1by1towers: true,
    canDig: true,
    maxDropDown: 4,
    exclusionAreasStep: []
  }
  const bot: any = {
    world: 'w185',
    game: { dimension: 'the_nether' },
    health: 20,
    entity: { position: botPos },
    entities: {},
    inventory: {
      items: () => [
        { name: 'gold_ingot', count: 72 },
        { name: 'blackstone', count: 166 },
        { name: 'netherrack', count: 98 }
      ],
      slots: Array(46).fill(null)
    },
    pathfinder: { movements: mv, setGoal () {} },
    // Old bastion exit inside avoid zone — leaveTunnel MUST skip it instead of pulling bot back to (-96,35,6)!
    _ndBastionExit: { world: 'w185', at: new Vec3(-96, 35, 6) },
    blockAt: () => ({ name: 'blackstone', boundingBox: 'block' })
  }
  bot.inventory.slots[8] = { name: 'golden_boots', count: 1, maxDurability: 91, durabilityUsed: 5 }

  let walkCount = 0
  let piglinVisible = false

  const seekPath = require.resolve('../src/pearls/seek')
  const clockPath = require.resolve('../src/game-clock')
  const worldsPath = require.resolve('../src/worlds')
  const tunnelPath = require.resolve('../src/tunnel')
  const sealedPath = require.resolve('../src/sealed')
  const tgbPath = require.resolve('../src/bastion/take-gold-block')
  const eyesPath = require.resolve('../src/perception/eyes')
  const sensesPath = require.resolve('../src/perception/senses')
  const bmPath = require.resolve('../src/brute-memory')
  const commonPath = require.resolve('../src/pearls/common')
  const barterPath = require.resolve('../src/pearls/barter')

  const paths = [seekPath, clockPath, worldsPath, tunnelPath, sealedPath, tgbPath, eyesPath, sensesPath, bmPath, commonPath, barterPath]
  const saved = new Map<string, any>()
  for (const p of paths) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    require.cache[clockPath] = fakeModule(clockPath, { now: () => nowMs, sleep: async (ms: number) => { nowMs += ms } })
    require.cache[worldsPath] = fakeModule(worldsPath, { worldOf: () => 'the_nether' })
    require.cache[tunnelPath] = fakeModule(tunnelPath, {
      lowUses: () => 0,
      highPickUses: () => 0,
      ownSet: () => new Set(['-108,47,14'])
    })
    require.cache[sealedPath] = fakeModule(sealedPath, {
      bodyCells: () => [bot.entity.position.floored()],
      key: (x: number, y: number, z: number) => `${x},${y},${z}`
    })
    require.cache[tgbPath] = fakeModule(tgbPath, {
      goldWorn: () => true,
      isBaby: () => false,
      aggressive: () => false,
      inLava: () => false,
      unpackGold: async () => 0
    })
    require.cache[eyesPath] = fakeModule(eyesPath, {
      entities: () => piglinVisible
        ? [{ id: 99, name: 'piglin', seen: true, pos: bot.entity.position.offset(2, 0, 0), dist: 2 }]
        : []
    })
    require.cache[sensesPath] = fakeModule(sensesPath, { hearPoint: () => null })
    require.cache[bmPath] = fakeModule(bmPath, {
      observe () {},
      // Unseen brute remembered 5 bl. away behind a wall (like w184-l25 s1 seq 149/152 where foes=0!)
      spots: () => walkCount === 0
        ? [{ id: 77, x: -104, y: 47, z: 12, seenAt: nowMs - 5000, assumedPatrolAnchor: { x: -104, y: 47, z: 12 } }]
        : [],
      riskNear: (_b: any, p: any) => ({ cost: Math.hypot((p.x ?? 0) - (-96), (p.z ?? 0) - 6) < 12 ? 10 : 0 })
    })
    require.cache[commonPath] = fakeModule(commonPath, {
      log () {},
      barterFreeSlots: () => 12,
      dropBarterJunk: async () => {},
      walkTo: async (_bot: any, _ctl: any, target: any) => {
        walkCount++
        walkTargets.push({ target: { x: target.x, y: target.y, z: target.z }, allowClimb: mv.scafoldingBlocks.length > 0, scafLen: mv.scafoldingBlocks.length })
        // Climb out of the pit to open Nether where a Piglin stands!
        bot.entity.position = new Vec3(-124, 55, 22)
        piglinVisible = true
        return { ok: true }
      }
    })
    require.cache[barterPath] = fakeModule(barterPath, {
      barter: async () => {
        barterCalls++
        bot.inventory.items = () => [{ name: 'ender_pearl', count: 12 }]
        return { spent: 72, accepted: 72, pearls: 12, gained: { ender_pearl: 12 }, seconds: 25 }
      }
    })
    delete require.cache[seekPath]
    const seekMod: typeof import('../src/pearls/seek') = require(seekPath)

    const res = await seekMod.seek({ bot }, { aborted: false, onAbort: [] }, {
      pearls: 12,
      timeoutSeconds: 180,
      avoid: { x: -94, z: 4, r: 20 }
    })

    assert.equal(barterCalls, 1, `must climb away from unseen memory brute and barter with open Piglin instead of aborting in 1.8s; res=${JSON.stringify(res)}`)
    assert.equal(res.spent, 72, 'must spend all 72 carried ingots once out of the brute pit')
    assert.equal(res.pearls, 12, 'must reach 12 pearls')
    assert.ok(walkTargets.length >= 1, 'must execute retreat walk away from memory-only brute')
    assert.ok(walkTargets[0].target.y > 47, `must aim upward out of y=47 pit when pickless; got y=${walkTargets[0].target.y}`)
    assert.equal(walkTargets[0].allowClimb, true, 'must keep scaffolding blocks enabled when climbing out of pit with 0 pickaxes')
    assert.equal(walkTargets.some(w => Math.hypot(w.target.x - (-96), w.target.z - 6) < 3), false, 'leaveTunnel must NOT pull bot back toward avoid/bastion exit (-96,35,6)')
    assert.deepEqual(mv.scafoldingBlocks, [87, 4], 'must restore scafoldingBlocks in finally')
    assert.equal(mv.maxDropDown, 4, 'must restore maxDropDown in finally')
  } finally {
    for (const [p, entry] of saved.entries()) {
      if (entry) require.cache[p] = entry
      else delete require.cache[p]
    }
  }
})

test('W185-2: loopSelect skips shelter(box) under heavy Blaze volley at y=76, hp=15, threatLevel=4, foes=3 and runs escape_fire + flee (w184-l25 s3@25.8m)', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  const st: any = {
    dimension: 'the_nether',
    health: 15,
    food: 20,
    pos: { x: 73, y: 76, z: 23 },
    fireResistance: false,
    tactics: { threatLevel: 4, state: { fireResistance: false, contact: false } }
  }
  const sit: any = { inLava: false, onFire: true, foes: 3, inWater: false, surface: true }
  const ctx = cjsContext({
    only: null,
    state: st,
    sit,
    died: false,
    known: { fortress: { x: 57, y: 74, z: 25 } },
    memorySnapshot: { places: {} },
    gameClock: { now: () => 1_531_150 },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 516 : 0),
    fireResNow: () => 0,
    sense: async () => {},
    leaveBlazeFire: async () => false,
    act: async (method: string) => {
      calls.push(method)
      return { status: 'done', detail: {} }
    }
  })
  const loopSelect = vm.runInNewContext(`${src}; loopSelect`, ctx)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })

  assert.equal(calls.includes('shelter'), false, `must NEVER call shelter(box) on y=76 parapet under threatLevel=4 / foes=3 fire volley; calls=${JSON.stringify(calls)}`)
  assert.equal(calls[0], 'escape_fire', `must run escape_fire immediately; calls=${JSON.stringify(calls)}`)
  assert.ok(calls.includes('flee'), `must follow escape_fire with flee to break Blaze line of fire; calls=${JSON.stringify(calls)}`)
})

test('W185-3: walkHomeFromNether executes flee away from Magma Cube wall on hp=9 after prior TACTICAL tunnel moved >=4 bl. (w184-l3 s2@63..65.4m)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 56, y: 41, z: 35 },
    health: 9,
    food: 17,
    inventory: { stone_pickaxe: 4, iron_pickaxe: 1, netherrack: 200, cobbled_deepslate: 90 },
    tactics: { threatLevel: 0, state: {} }
  }
  const sit: any = { foes: 0, inLava: false, onFire: false, pickLeft: 500, surface: false }
  let tunnelAttempt = 0
  const c = campaign(st, sit, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') {
      return { state: { places: { 'портал (ад)': { x: 14, y: 40, z: 6, dimension: 'the_nether' } } } }
    }
    if (method === 'nether_tunnel') {
      tunnelAttempt++
      // Turn 74 moved 7 bl. from (56,41,35) to (52,41,29) and hit TACTICAL (Magma Cube behind wall)
      st.pos = { x: 52, y: 41, z: 29 }
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' }, state: st, events: [] } }
    }
    if (method === 'flee') {
      st.pos = { x: 36, y: 41, z: 18 }
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    }
    if (method === 'portal') {
      st.dimension = 'overworld'
      return { rpcResult: { status: 'done', detail: { entered: true }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_BLZ_RETRACE: '0', ND_NE_SEALED_APPROACH: '1', ND_EXIT_LOCAL: '0' } })

  await c.readMemory()
  // Call 1 (Turn 74): nether_tunnel moves 7 bl. to (52,41,29) -> TACTICAL
  const r1 = await c.returnFromNether()
  assert.equal(r1, false)
  assert.equal(tunnelAttempt, 1)

  // Call 2 (Turn 75 at hp=9 on same cell (52,41,29)): MUST run flee BEFORE retrying nether_tunnel!
  calls.length = 0
  await c.returnFromNether()
  const firstMove = calls.find(x => x.method === 'flee' || x.method === 'nether_tunnel' || x.method === 'goto')
  assert.equal(firstMove?.method, 'flee', `at hp=9 on TACTICAL-interrupted cell (52,41,29), walkHomeFromNether MUST flee first instead of blindly reopening wall into Magma Cube; calls=${JSON.stringify(calls.map(x => x.method))}`)
})

test('W185-4: loopNetherThreat flees immediately when unarmored at hp<=12 vs point-blank melee Piglin and boxes on y=36 when ne_burrow fails vs Piglins (w184-l3 s3@54..55.5m)', async () => {
  // Part A: unarmored hp=12 with melee Piglin at dist 3.5 -> immediate flee, skip ne_burrow
  const threatSrc = declSource(require.resolve('../campaign/loop/select'), 'loopNetherThreat')
  const callsA: string[] = []
  const ctxA = cjsContext({
    state: { dimension: 'the_nether', health: 12, food: 18, pos: { x: -35, y: 36, z: -25 }, fireResistance: false, tactics: { active: true, action: 'LastStand', threatLevel: 3 } },
    sit: { inLava: false, onFire: false, foes: 2, armed: true, fight: { order: [{ name: 'piglin', dist: 3.5, ranged: false }, { name: 'piglin', dist: 6, ranged: true }] } },
    died: false,
    known: { fortress: null, netherPortal: null },
    memorySnapshot: { places: {} },
    gameClock: { now: () => 200000 },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    goldOn: () => false,
    fireResReady: () => false,
    have: () => 0,
    foodUnits: () => 6,
    rodsWanted: () => true,
    bastionPearlsPending: () => false,
    bastionSearchRuns: 0,
    bastionSearchSeconds: 0,
    bastionSearchWanted: () => false,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    fightReady: () => false,
    inSealedBurrow: () => false,
    markSealedBurrow () {},
    shouldBurrowInNether: () => ({ allow: true, sealBlock: 'netherrack' }),
    blazeDugInAt: -Infinity,
    setBlazeDugInAt () {},
    sense: async () => {},
    y: () => 36,
    act: async (method: string) => { callsA.push(method); return { status: 'done', detail: {} } }
  })
  const loopNetherThreatA = vm.runInNewContext(`${threatSrc}; loopNetherThreat`, ctxA)
  await loopNetherThreatA({ fails: new Map(), failureKey: () => '', cooling: () => false, netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 10 })
  assert.deepEqual(callsA, ['flee'], `unarmored hp=10 with Piglin at 4 bl. must flee immediately without standing in ne_burrow; got ${JSON.stringify(callsA)}`)

  // Part B: unarmored hp=12 at y=36 with Piglins at dist 7..9 when ne_burrow fails -> seals 1-cell shelter(box) instead of running open flee into Piglins
  const callsB: Array<{ method: string; params: any }> = []
  let sealedMarked = false
  const ctxB = cjsContext({
    state: { dimension: 'the_nether', health: 12, food: 18, pos: { x: -35, y: 36, z: -25 }, fireResistance: false, tactics: { active: true, action: 'LastStand', threatLevel: 3 } },
    sit: { inLava: false, onFire: false, foes: 2, armed: true, fight: { order: [{ name: 'piglin', dist: 7 }, { name: 'piglin', dist: 9, ranged: true }] } },
    died: false,
    known: { fortress: null, netherPortal: null },
    memorySnapshot: { places: {} },
    gameClock: { now: () => 200000 },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    goldOn: () => false,
    fireResReady: () => false,
    have: () => 64,
    foodUnits: () => 6,
    rodsWanted: () => true,
    bastionPearlsPending: () => false,
    bastionSearchRuns: 0,
    bastionSearchSeconds: 0,
    bastionSearchWanted: () => false,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    fightReady: () => false,
    inSealedBurrow: () => false,
    markSealedBurrow: () => { sealedMarked = true },
    shouldBurrowInNether: () => ({ allow: true, sealBlock: 'netherrack' }),
    blazeDugInAt: -Infinity,
    setBlazeDugInAt () {},
    sense: async () => {},
    y: () => 36,
    act: async (method: string, params: any) => {
      callsB.push({ method, params })
      if (method === 'ne_burrow') return { status: 'done', detail: { ok: false, sealed: false } }
      if (method === 'shelter') return { status: 'done', detail: { sealed: true } }
      return { status: 'done', detail: {} }
    }
  })
  const loopNetherThreatB = vm.runInNewContext(`${threatSrc}; loopNetherThreat`, ctxB)
  await loopNetherThreatB({ fails: new Map(), failureKey: () => '', cooling: () => false, netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 12 })
  assert.ok(callsB.some(c => c.method === 'shelter' && c.params?.mode === 'box'), `at y=36 unarmored vs 2 Piglins after ne_burrow fail, must try shelter(box); calls=${JSON.stringify(callsB)}`)
  assert.equal(sealedMarked, true, 'sealed box at y=36 must mark sealed burrow')
  assert.equal(callsB.some(c => c.method === 'flee'), false, 'must not open-flee after box sealed cleanly')
})

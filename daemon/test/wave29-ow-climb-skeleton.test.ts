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
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, 'daemon', rel), 'utf8')

// ============================================================================
// W29-1 (P0 — w28-l3-fullrun slot-4@8.8m): unsealed pocket must NOT latch
//        inSealedBurrow, wait:TACTICAL must reset it, and 2nd-order Skeleton
//        triggers shelter enter depth:2 when unshielded at hp<=8.
// ============================================================================

test('W29-1a: refugeRun(stayIn) on unsealed pocket does not latch inSealedBurrow and wait:TACTICAL resets it', async () => {
  const source = campaignTs()
  const code = declarationsOf(
    source,
    'markSealedBurrow',
    'resetSealedBurrow',
    'inSealedBurrow',
    'refugeRun',
    'tunnelAway',
    'tunnelAwayBody',
    'defenseOwnsBody', 'respondToThreat', 'answerThreat'
  )
  const calls: Array<{ method: string; params: any }> = []
  let now = 1000
  let refugeDetail: any = { code: 'NO_FOOD', stayed: true, how: 'pocket', hp: 2, hp0: 2 }
  let shelterReply: any = { status: 'interrupted', code: 'TACTICAL', detail: { sealed: false } }
  let waitReply: any = { status: 'interrupted', code: 'TACTICAL', detail: {} }
  const ctx: any = {
    process: { env: {} },
    died: false,
    fighting: false,
    tunnelingAway: false,
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    state: {
      pos: { x: 10, y: 12, z: -20 },
      health: 2,
      food: 6,
      offHand: []
    },
    sit: {
      surface: false,
      inWater: false,
      inLava: false,
      foes: 1,
      armed: true,
      first: { name: 'skeleton', dist: 8, ranged: true, swelling: false },
      fight: { order: [{ name: 'skeleton', dist: 8, ranged: true }] },
      work: { sealed: false, walls: 2, roof: true }
    },
    FOOD: /^cooked_/,
    RAW: /^porkchop$/,
    ENV_DAMAGE: new Set(['fall', 'drown', 'lava', 'inFire', 'onFire', 'inWall', 'starve', 'cramming', 'suffocate']),
    have: () => 0,
    dim: () => 'overworld',
    y: () => 12,
    log: () => {},
    sense: async () => {},
    setFighting: (v: boolean) => { ctx.fighting = v },
    afterRefuge: async () => { calls.push({ method: 'afterRefuge', params: {} }) },
    nearWalkers: async () => 1,
    boxAndDown: async () => false,
    fightOrLeave: async () => {},
    awayFromWater: async () => {},
    closedShelter: (r: any) => !!(r && r.detail && r.detail.sealed),
    gameClock: { now: () => now },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'refuge') return { status: 'done', detail: refugeDetail }
      if (method === 'shelter') return shelterReply
      if (method === 'wait') return waitReply
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(
    transformSync(
      code + '\nthis.refugeRun = refugeRun; this.inSealedBurrow = inSealedBurrow; this.markSealedBurrow = markSealedBurrow; this.answerThreat = answerThreat',
      { loader: 'ts' }
    ).code,
    c
  )

  // Case 1: unsealed pocket with NO_FOOD must NOT latch inSealedBurrow or wait(8) on TACTICAL shelter
  await c.refugeRun('мало хп', { minHp: 16, maxSeconds: 60, stayIn: true })
  assert.equal(c.inSealedBurrow(), false, 'unsealed pocket must NEVER latch inSealedBurrow')
  assert.equal(calls.some(x => x.method === 'wait'), false, 'must NOT wait(8) in an open pocket after TACTICAL shelter')

  // Case 2: even if sealed burrow was latched earlier, a TACTICAL-interrupted wait(6) immediately clears it!
  calls.length = 0
  c.markSealedBurrow()
  assert.equal(c.inSealedBurrow(), true)
  await c.answerThreat('mob_attack', 'skeleton')
  assert.equal(calls.filter(x => x.method === 'wait').length, 1, 'first call waited while latched')
  assert.equal(c.inSealedBurrow(), false, 'TACTICAL interrupt during wait(6) must immediately reset sealed burrow latch')

  // Case 3: subsequent answerThreat must NOT loop wait(6) again — must actively refuge/flee instead!
  calls.length = 0
  refugeDetail = { code: 'NO_FOOD', stayed: true, how: 'box', hp: 2, box: { sealed: true } }
  shelterReply = { status: 'done', detail: { sealed: true } }
  await c.answerThreat('mob_attack', 'skeleton')
  assert.equal(calls.filter(x => x.method === 'wait').length, 0, 'must NOT re-enter wait(6) loop after latch cleared')
  assert.equal(calls.filter(x => x.method === 'refuge').length, 1, 'must take active refuge when latch was cleared')
  assert.equal(c.inSealedBurrow(), true, 'a genuinely sealed box refuge still latches inSealedBurrow')
})

test('W29-1b: answerThreat digs shelter enter depth:2 when Skeleton is 2nd in fight.order (unshielded, hp<=8)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'markSealedBurrow', 'resetSealedBurrow', 'inSealedBurrow', 'defenseOwnsBody', 'respondToThreat', 'answerThreat')
  const calls: Array<{ method: string; params: any }> = []
  const ctx: any = {
    process: { env: {} },
    died: false,
    fighting: false,
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    state: { pos: { x: 0, y: 12, z: 0 }, health: 6, food: 12, offHand: [] },
    sit: {
      surface: false,
      inWater: false,
      inLava: false,
      foes: 2,
      armed: true,
      first: { name: 'zombie', dist: 4, ranged: false, swelling: false },
      fight: {
        order: [
          { name: 'zombie', dist: 4, ranged: false },
          { name: 'skeleton', dist: 9, ranged: true }
        ]
      },
      work: { sealed: false }
    },
    FOOD: /^cooked_/,
    RAW: /^porkchop$/,
    ENV_DAMAGE: new Set(['fall', 'drown', 'lava', 'inFire', 'onFire', 'inWall', 'starve', 'cramming', 'suffocate']),
    have: (re: any) => (typeof re === 'string' ? 0 : re.test('stone_pickaxe') ? 1 : 0),
    dim: () => 'overworld',
    y: () => 12,
    log: () => {},
    sense: async () => {},
    setFighting: (v: boolean) => { ctx.fighting = v },
    refugeRun: async () => { calls.push({ method: 'refugeRun', params: {} }); return { status: 'done' } },
    nearWalkers: async () => 1,
    boxAndDown: async () => false,
    fightOrLeave: async () => {},
    awayFromWater: async () => {},
    closedShelter: (r: any) => !!(r && r.detail && r.detail.sealed),
    gameClock: { now: () => 1000 },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'shelter') return { status: 'done', detail: { sealed: true } }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.answerThreat = answerThreat', { loader: 'ts' }).code, c)

  await c.answerThreat('mob_attack', 'skeleton')
  assert.ok(
    calls.some(x => x.method === 'shelter' && x.params?.mode === 'enter' && x.params?.depth === 2),
    `must dig 2-deep shelter against 2nd-order Skeleton when unshielded at hp<=8: ${JSON.stringify(calls)}`
  )
})

// ============================================================================
// W29-2 (P0 — w28-l3-fullrun slot-2): fast hand-climb preferPillar persistence,
//        skip broken stairEntrance after 2x ROUTE_BLOCKED, and watchdog ascent
//        progress in loopStage & loopIdle.
// ============================================================================

test('W29-2a: toSurface persists preferPillar:true across interrupted calls and skips stairEntrance after 2x ROUTE_BLOCKED', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'resetSurfaceStallState', 'isSurfaceZeroProgress', 'parseDryLedge', 'toSurface')
  const surfaceCalls: any[] = []
  const gotoCalls: any[] = []
  let now = 1000
  let surfStep = 0
  const ctx: any = {
    process: { env: { ND_OW_BURIAL_STEP: '1', ND_OW_STAIR_HOME: '1' } },
    died: false,
    strategyInterrupted: false,
    stairEntrance: { x: 10, y: 66, z: -92, dim: 'overworld' },
    owStairNoProgress: '',
    handPillarCarry: false,
    owStairBlocked: null,
    surfaceZeroSpot: null,
    COBBLE: /^cobblestone$/,
    gameClock: { now: () => now },
    state: { pos: { x: 19, y: -32, z: -149 } },
    sit: { surface: false, inWater: false },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: () => 0,
    fillerCount: () => 280,
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => false,
    leaveWater: async () => true,
    shaftHome: async () => false,
    sticks: async () => {},
    craft: async () => false,
    walkAway: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'goto') {
        gotoCalls.push(params)
        return { status: 'done', detail: { code: 'ROUTE_BLOCKED', stopped: 'No path to the goal!' } }
      }
      if (method === 'surface') {
        surfaceCalls.push(params)
        surfStep++
        if (surfStep === 1) {
          ctx.state.pos.y += 6
          return { status: 'interrupted', code: 'TACTICAL', detail: { out: false, climbed: 6 } }
        }
        if (surfStep === 2) {
          ctx.state.pos.y += 40
          return { status: 'interrupted', code: 'TACTICAL', detail: { out: false, climbed: 40 } }
        }
        ctx.state.pos.y = 65
        ctx.sit.surface = true
        return { status: 'done', detail: { out: true, climbed: 51 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(
    transformSync(code + '\nthis.toSurface = toSurface; this.resetSurfaceStallState = resetSurfaceStallState', { loader: 'ts' }).code,
    c
  )

  c.resetSurfaceStallState()
  // Call 1: tries stairEntrance (ROUTE_BLOCKED #1), then surface(preferPillar:false) -> interrupted
  await c.toSurface(4, now + 600000)
  // Call 2: tries stairEntrance (ROUTE_BLOCKED #2), then immediately surface(preferPillar:true) -> interrupted
  now += 10000
  await c.toSurface(4, now + 600000)
  // Call 3: skips broken stairEntrance completely, goes straight to surface(preferPillar:true) -> reaches surface!
  now += 10000
  const ok = await c.toSurface(4, now + 600000)

  assert.equal(ok, true, 'third call must reach open sky')
  assert.equal(gotoCalls.length, 2, 'must stop retrying broken stairEntrance after 2x ROUTE_BLOCKED')
  assert.deepEqual(
    surfaceCalls.map(s => s.preferPillar),
    [false, true, true],
    'call 1 uses preferPillar:false (preserving W25-1), subsequent calls after interrupt carry preferPillar:true'
  )

  // Call 4 (after reaching surface and descending again): preferPillar carry must have reset to false
  ctx.sit.surface = false
  ctx.state.pos.y = -20
  surfStep = 0
  surfaceCalls.length = 0
  await c.toSurface(1, now + 600000)
  assert.equal(surfaceCalls[0].preferPillar, false, 'reaching surface must reset handPillarCarry back to false')

  // W129/s4: стратегия RecoverNetherWood завершается раньше surface и act бросает исключение.
  c.resetSurfaceStallState()
  c.handPillarCarry = false
  c.stairEntrance = null
  ctx.state.pos.y = -54
  c.act = async (method, params) => {
    if (method === 'surface') {
      assert.equal(params.preferPillar, false)
      ctx.state.pos.y += 7
      throw Object.assign(new Error('STRATEGY_INTERRUPTED'), { strategyInterrupted: true })
    }
    return { status: 'done' }
  }
  await assert.rejects(c.toSurface(1, now + 600000), /STRATEGY_INTERRUPTED/)
  c.act = async (_method, params) => {
    assert.equal(params.preferPillar, true, 'the second hand ascent should retain the pillar option after cancellation')
    return { status: 'done', detail: { out: true } }
  }
  await c.toSurface(1, now + 600000)
  assert.equal(c.handPillarCarry, false)
})

test('W29-2b: loopIdle and loopStage refresh watchdog lastProgressAt on major ascent (>=12 bl.) or surfacing', async () => {
  // 1) loopIdle trySurfaceOrWalk surfacing from y=-13 to y=65 must refresh loop.lastProgressAt
  let now = 3_800_000 // > 60 min after lastProgressAt = 0
  const idleState: any = { pos: { x: 36, y: -13, z: -144 }, health: 20, food: 20, dimension: 'overworld', tactics: { threatLevel: 0 } }
  const idleSit: any = { surface: false, night: false, dusk: false, inWater: false, inLava: false, buried: false, foes: 0 }
  const idleFails = new Map<string, any>([['FindFood', { owPause: true, until: now + 60000, views: 0 }]])
  const idleLoop: any = {
    fails: idleFails,
    failureKey: (k: string) => k,
    cooling: (x: any) => idleFails.has(x.name),
    resetPauses: () => {},
    lastProgressAt: 0
  }
  const idleCtx: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    only: null,
    NIGHT_DOWN2: () => false,
    state: idleState,
    sit: idleSit,
    died: false,
    known: {},
    setStage: () => {},
    log: () => {},
    dim: () => 'overworld',
    have: () => 0,
    FOOD: /^cooked_/,
    RAW: /^porkchop$/,
    ENV_DAMAGE: new Set(['fall', 'drown', 'lava', 'inFire', 'onFire', 'inWall', 'starve', 'cramming', 'suffocate']),
    refresh: async () => {},
    sense: async () => {},
    readMemory: async () => {},
    STAGES: [],
    OTHER_WORLD: new Set(),
    rodsWanted: () => false,
    netherRetryState: () => '',
    act: async () => ({ status: 'done', detail: {} }),
    leaveWater: async () => {},
    answerThreat: async () => {},
    waitDugOut: async () => {},
    nightGuard: async () => {},
    walkAway: async () => {},
    returnFromNether: async () => {},
    continueFortressChoice: async () => false,
    changeNetherCause: async () => true,
    shouldBurrowInNether: () => ({ allow: false, sealBlock: null }),
    gameClock: { now: () => now },
    toSurface: async () => {
      idleState.pos.y = 65
      idleSit.surface = true
      return true
    }
  }
  vm.runInNewContext(transformSync(declarationsOf(read('campaign/loop/idle.ts'), 'loopIdle') + ';this.run=loopIdle', { loader: 'ts' }).code, cjsContext(idleCtx))
  await idleCtx.run(idleLoop, [], now)
  assert.equal(idleLoop.lastProgressAt, now, 'loopIdle surfacing from y=-13 to y=65 must refresh watchdog lastProgressAt')

  // 2) loopStage wood climb +14 blocks underground must NOT pause wood and must refresh lastProgressAt
  const stageState: any = { pos: { x: 19, y: -32, z: -149 }, health: 20, food: 20, dimension: 'overworld', inventory: {} }
  const stageSit: any = { surface: false, foes: 0, inWater: false, inLava: false, onFire: false }
  const stageFails = new Map<string, any>()
  let failedCalled = false
  const stageLoop: any = {
    fails: stageFails,
    failureKey: (k: string) => k,
    failStage: () => { failedCalled = true },
    resetPauses: () => {},
    lastProgressAt: 0,
    lastStage: '-'
  }
  const stageCtx: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    only: null,
    sleep: async () => {},
    T0: 0,
    manualControl: false,
    strategyExecuting: false,
    strategyTail: Promise.resolve(),
    state: stageState,
    sit: stageSit,
    died: false,
    barterRetryPending: false,
    setBarterRetryPending: () => {},
    setStage: () => {},
    telemetry: { on: () => false },
    log: () => {},
    bag: () => '',
    dim: () => 'overworld',
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stageProgress: () => ({ wood: 0 }),
    barterFlow: { enabled: () => false },
    act: async () => ({ status: 'done' }),
    recoverGuard: async () => {},
    gameClock: { now: () => now }
  }
  vm.runInNewContext(transformSync(declarationsOf(read('campaign/loop/stage.ts'), 'loopStage') + ';this.run=loopStage', { loader: 'ts' }).code, cjsContext(stageCtx))
  await stageCtx.run(
    stageLoop,
    {
      name: 'wood',
      pauseKey: 'AcquireWood',
      run: async () => { stageState.pos.y = -18 },
      needed: () => true,
      done: () => false,
      defer: () => false
    },
    1
  )
  assert.equal(failedCalled, false, 'climbing +14 blocks upward for wood must NOT fail/pause AcquireWood')
  assert.equal(stageLoop.lastProgressAt, now, 'climbing +14 blocks upward toward surface must refresh watchdog lastProgressAt')
})

// ============================================================================
// W29-3 (P0 — w28-l3-fullrun slot-1@37.4m): shelter light floor-torch fallback
//        & stopped flag + loopNight covers/answers foes before nightWorkStep.
// ============================================================================

test('W29-3a: shelter lightNiche falls back to floor torch when walls===0 and reports stopped when placement fails', async () => {
  const source = read('src/survival/enter-shelter.ts')
  const placed: Array<{ ref: Vec3; face: Vec3 }> = []
  let allowFloor = true
  const blocks = new Map<string, any>()
  const key = (p: Vec3) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  blocks.set('21,7,37', { name: 'deepslate', boundingBox: 'block', position: new Vec3(21, 7, 37) })
  blocks.set('21,8,37', { name: 'air', boundingBox: 'empty', position: new Vec3(21, 8, 37) })
  blocks.set('21,9,37', { name: 'air', boundingBox: 'empty', position: new Vec3(21, 9, 37) })

  const bot: any = {
    entity: { position: new Vec3(21.5, 8, 37.5) },
    equip: async () => {},
    lookAt: async () => {},
    blockAt: (p: Vec3) => blocks.get(key(p)) || { name: 'air', boundingBox: 'empty', position: p.floored() },
    placeBlock: async (ref: any, face: Vec3) => {
      placed.push({ ref: ref.position.clone(), face: face.clone() })
      if (allowFloor && face.y === 1) {
        blocks.set('21,8,37', { name: 'torch', boundingBox: 'empty', position: new Vec3(21, 8, 37) })
      }
    }
  }
  const startLight = source.indexOf('async function lightNiche (')
  const endLight = source.indexOf('\nasync function sinkOne (', startLight)
  const startShelter = source.indexOf('async function shelter (')
  const endShelter = source.indexOf('\nasync function enterShelter (', startShelter)
  const ctx: any = {
    Vec3,
    SIDES: [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)],
    itemNamed: () => ({ name: 'torch' }),
    withTimeout: async (p: Promise<any>) => p,
    boxShelter: async () => ({ sealed: true }),
    enterShelter: async () => ({ sealed: true }),
    exitShelter: async () => ({})
  }
  vm.runInNewContext(
    transformSync(source.slice(startLight, endLight) + '\n' + source.slice(startShelter, endShelter) + '\nthis.shelter = shelter', { loader: 'ts' }).code,
    cjsContext(ctx)
  )

  const resOk = await ctx.shelter({ bot }, { aborted: false }, { mode: 'light' })
  assert.equal(resOk.torch, true, 'must succeed via floor torch fallback when walls===0')
  assert.equal(placed.length, 1)
  assert.deepEqual([placed[0].face.x, placed[0].face.y, placed[0].face.z], [0, 1, 0])

  // When torch cannot be placed anywhere, shelter{mode:'light'} must return explicit stopped reason
  allowFloor = false
  blocks.set('21,8,37', { name: 'air', boundingBox: 'empty', position: new Vec3(21, 8, 37) })
  const resFail = await ctx.shelter({ bot }, { aborted: false }, { mode: 'light' })
  assert.equal(resFail.torch, false)
  assert.match(String(resFail.stopped || ''), /факел/, 'failed lightNiche must return explicit stopped reason')
})

test('W29-3b: loopNight seals or answers threat BEFORE nightWorkStep when underground, unsealed, and foes > 0', async () => {
  const calls: string[] = []
  const ctx: any = {
    process: { env: {} },
    died: false,
    nightHeld: true,
    lavaSourceKnown: false,
    skyLavaSeen: null,
    knownWater: null,
    known: { portal: null, lava: null },
    state: { pos: { x: 21, y: 8, z: 37 }, health: 16, food: 16, dimension: 'overworld', playPolicy: { mode: 'speedrun' } },
    sit: {
      surface: false,
      night: true,
      dusk: false,
      inWater: false,
      buried: false,
      foes: 2,
      work: { walls: 0, roof: false, sealed: false, block: 0, sky: 0 }
    },
    FOOD: /^cooked_/,
    RAW: /^porkchop$/,
    ENV_DAMAGE: new Set(['fall', 'drown', 'lava', 'inFire', 'onFire', 'inWall', 'starve', 'cramming', 'suffocate']),
    PICK_STONE: /stone_pickaxe/,
    dim: () => 'overworld',
    have: () => 1,
    portalFar: () => Infinity,
    portalBuckets: () => 1,
    todNow: () => 21694,
    lighter: () => true,
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    setNightHeld: () => {},
    setStage: () => {},
    setLavaSourceKnown: () => {},
    setSkyLookAt: () => {},
    setSkyLavaSeen: () => {},
    setNightTrip: () => {},
    castNear: () => false,
    nightHold: () => true,
    nightDigWood: () => false,
    READY: { nether: () => false },
    stageProgress: () => ({}),
    stageRun: () => async () => {},
    near3: () => false,
    leaveWater: async () => {},
    waitDugOut: async () => {},
    toSurface: async () => false,
    structureValue: { NIGHT_SECONDS: 2 },
    lavaLookout: async () => {},
    enterNether: async () => {},
    nearEmptySkySurvey: () => false,
    nightWorkEnabled: true,
    nightWorkHere: () => false,
    nightWorkStep: async () => { calls.push('nightWorkStep'); return { progress: true } },
    answerThreat: async (cause: string) => { calls.push(`answerThreat:${cause}`) },
    act: async (method: string, params: any = {}) => {
      calls.push(`${method}:${params.mode || ''}`)
      return { status: 'done', detail: { sealed: false, stopped: 'не удалось закрыться на месте' } }
    },
    gameClock: { now: () => 1000 }
  }
  vm.runInNewContext(
    transformSync(declarationsOf(read('campaign/loop/night.ts'), 'loopNight') + ';this.run=loopNight', { loader: 'ts' }).code,
    cjsContext(ctx)
  )

  const flow = await ctx.run({ lastProgressAt: 0 })
  assert.equal(flow, 'continue')
  assert.deepEqual(
    calls,
    ['shelter:box', 'answerThreat:mob_attack'],
    'must attempt cover and answer active foes instead of letting nightWorkStep pick shelter{mode:"light"} in an open cave'
  )
})

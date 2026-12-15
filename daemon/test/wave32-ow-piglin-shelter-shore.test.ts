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
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, 'daemon', rel), 'utf8')

// ============================================================================
// W32-1 (P0 — w31-l25-ne-run slot-2@0.6m): unarmored Piglin in Nether must
//        NEVER trigger open fight; blocked arrival tunnel rotates 90° and
//        skips exposed ne_gold_first if Piglins still block escape.
// ============================================================================

test('W32-1a: answerThreat and afterRefuge never open-fight Piglins in Nether without gold armor', async () => {
  const source = campaignTs()
  const code = declarationsOf(
    source,
    'markSealedBurrow',
    'resetSealedBurrow',
    'inSealedBurrow',
    'refugeRun',
    'afterRefuge',
    'defenseOwnsBody', 'respondToThreat', 'answerThreat'
  )
  const calls: Array<{ method: string; params: any }> = []
  let hasGold = false
  const ctx: any = {
    process: { env: {} },
    died: false,
    fighting: false,
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    ENV_DAMAGE: new Set(['starve', 'drown', 'hot_floor', 'fall']),
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    state: { pos: { x: 2, y: 88, z: 13 }, health: 15, food: 20, offHand: [], inventory: { stone_sword: 1, cobblestone: 64 } },
    sit: {
      surface: false,
      night: false,
      inWater: false,
      inLava: false,
      buried: false,
      onFire: false,
      foes: 1,
      armed: true,
      verdict: 'бить',
      first: { name: 'piglin', dist: 6, ranged: false, swelling: false },
      fight: { first: { name: 'piglin', dist: 6, ranged: false }, order: [{ name: 'piglin', dist: 6 }] },
      work: { sealed: false }
    },
    gameClock: { now: () => 10000 },
    dim: () => 'the_nether',
    y: () => 88,
    goldOn: () => hasGold,
    have: (q: any) => typeof q === 'string'
      ? (ctx.state.inventory[q] || 0)
      : Object.entries(ctx.state.inventory).reduce((s, [k, v]: any) => s + (q.test(k) ? v : 0), 0),
    log: () => {},
    sense: async () => {},
    setFighting: (v: boolean) => { ctx.fighting = v },
    closedShelter: () => false,
    markDanger: () => {},
    tunnelAway: async () => false,
    boxAndDown: async () => false,
    nearWalkers: async () => 1,
    fightOrLeave: async (p: any) => { calls.push({ method: 'fightOrLeave', params: p }); return { status: 'done', detail: {} } },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(
    `${transformSync(code, { loader: 'ts' }).code}\nthis.answerThreat = answerThreat; this.afterRefuge = afterRefuge;`,
    ctx
  )

  await ctx.answerThreat('mob', 'piglin')
  assert.ok(calls.some(c => c.method === 'ne_burrow'), 'must call ne_burrow against unarmored Nether Piglin')
  assert.equal(calls.some(c => c.method === 'fightOrLeave' || c.method === 'fight'), false, 'must NEVER open-fight Piglins without gold armor')

  calls.length = 0
  await ctx.afterRefuge(false, false)
  assert.equal(calls.some(c => c.method === 'fightOrLeave' || c.method === 'fight'), false, 'afterRefuge must NOT fight unarmored Nether Piglin')

  ctx.state.inventory.gold_nugget = 38
  let sealed = false
  ctx.act = async method => { calls.push({ method, params: {} }); return { status: 'done', detail: { sealed } } }
  ctx.goldUp = async () => { calls.push({ method: 'goldUp', params: {} }); return true }
  calls.length = 0
  await ctx.answerThreat('mob', 'piglin')
  assert.ok(calls.some(c => c.method === 'refuge'), 'an open burrow needs a second shelter')
  assert.ok(!calls.some(c => c.method === 'goldUp'))
  sealed = true
  calls.length = 0
  await ctx.answerThreat('mob', 'piglin')
  assert.ok(calls.some(c => c.method === 'goldUp'), 'craft the carried nuggets behind confirmed walls')

  // With gold armor equipped, normal combat evaluation still works
  calls.length = 0
  hasGold = true
  await ctx.answerThreat('mob', 'piglin')
  assert.ok(calls.some(c => c.method === 'fightOrLeave'), 'with gold armor equipped, normal fight decision remains intact')
})

test('W32-1b: netherArrival rotates escape tunnel 90 deg and skips exposed ne_gold_first when Piglins block all tunnels', async () => {
  const source = campaignTs()
  const code = declarationsOf(
    source,
    'HAND_SOFT_SEAL_BLOCKS',
    'FIREPROOF_SOFT_SEAL_BLOCKS',
    'FLAMMABLE_SEAL_BLOCKS',
    'SOFT_SEAL_BLOCKS',
    'PICK_SEAL_BLOCKS',
    'HARD_SEAL_BLOCKS_RE',
    'hasActiveNetherThreat',
    'arrivalThreat',
    'chooseBurrowSealBlock',
    'shouldBurrowInNether',
    'netherArrival',
    'goldFirstStep'
  )
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = { cobblestone: 64, stone_pickaxe: 3 }
  const ctx: any = {
    process: { env: { ND_NE_GOLD_FIRST: '1', ND_NE_COVER: '1' } },
    died: false,
    state: { pos: { x: 4, y: 87, z: 13 }, health: 20, food: 20, inventory: inv },
    sit: { inLava: false, onFire: false, foes: 1, fight: { order: [{ name: 'piglin', dist: 12 }] } },
    dim: () => 'the_nether',
    goldOn: () => false,
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    netherSupplyState: () => ({ pickSwings: 390 }),
    log: () => {},
    refresh: async () => {},
    sense: async () => {},
    wearGold: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'observe') {
        return { status: 'done', detail: { entities: [{ name: 'piglin', dist: 16, pos: { x: 4, y: 87, z: 29 } }] } }
      }
      if (method === 'nether_tunnel') {
        return { status: 'done', detail: { note: 'закрытый штрек встал: piglin: stopped at a newly visible opening' } }
      }
      return { status: 'done', detail: { how: 'закрылся' } }
    }
  }
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.netherArrival = netherArrival;`, ctx)

  await ctx.netherArrival()
  const tunnels = calls.filter(c => c.method === 'nether_tunnel')
  assert.equal(tunnels.length, 3, 'must try primary + two 90-degree rotated escape tunnels when blocked')
  assert.notEqual(
    `${tunnels[0].params.x},${tunnels[0].params.z}`,
    `${tunnels[1].params.x},${tunnels[1].params.z}`,
    'second escape tunnel must rotate 90 degrees'
  )
  assert.equal(
    calls.some(c => c.method === 'ne_gold_first' && !c.params.look),
    false,
    'must skip exposed ne_gold_first when all arrival escape tunnels are blocked by Piglins'
  )
})

// ============================================================================
// W32-2 (P0 — w31-l3-fullrun slot-3@35.3m): Skeleton without shield + broken
//        pickaxe on tuff must box on the spot instead of digging tuff bare-handed.
// ============================================================================

test('W32-2a: answerThreat boxes immediately vs unshielded Skeleton at hp<=8 when pickLeft < 4', async () => {
  const source = campaignTs()
  const code = declarationsOf(
    source,
    'markSealedBurrow',
    'resetSealedBurrow',
    'inSealedBurrow',
    'refugeRun',
    'defenseOwnsBody', 'respondToThreat', 'answerThreat'
  )
  const calls: Array<{ method: string; params: any }> = []
  const ctx: any = {
    process: { env: {} },
    died: false,
    fighting: false,
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    ENV_DAMAGE: new Set(['starve', 'drown', 'hot_floor', 'fall']),
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    state: { pos: { x: 115, y: -54, z: -81 }, health: 4, food: 10, offHand: [], inventory: { cobbled_deepslate: 20, stone_pickaxe: 1 } },
    sit: {
      surface: false,
      night: true,
      inWater: false,
      inLava: false,
      buried: false,
      onFire: false,
      pickLeft: 1,
      foes: 1,
      armed: true,
      first: { name: 'skeleton', dist: 7, ranged: true, swelling: false },
      fight: { first: { name: 'skeleton', dist: 7, ranged: true }, order: [{ name: 'skeleton', dist: 7, ranged: true }] },
      work: { sealed: false }
    },
    gameClock: { now: () => 20000 },
    dim: () => 'overworld',
    y: () => -54,
    goldOn: () => false,
    have: (q: any) => typeof q === 'string'
      ? (ctx.state.inventory[q] || 0)
      : Object.entries(ctx.state.inventory).reduce((s, [k, v]: any) => s + (q.test(k) ? v : 0), 0),
    log: () => {},
    sense: async () => {},
    setFighting: (v: boolean) => { ctx.fighting = v },
    closedShelter: (r: any) => !!(r && r.detail && r.detail.sealed),
    markDanger: () => {},
    tunnelAway: async () => false,
    afterRefuge: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'shelter' && params.mode === 'box') return { status: 'done', detail: { sealed: true, box: true } }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.answerThreat = answerThreat; this.inSealedBurrow = inSealedBurrow;`, ctx)

  await ctx.answerThreat('arrow', 'skeleton')
  assert.equal(
    calls.some(c => c.method === 'shelter' && c.params.mode === 'enter'),
    false,
    'must NOT attempt shelter enter depth:2 when pickLeft < 4'
  )
  assert.ok(
    calls.some(c => c.method === 'shelter' && c.params.mode === 'box'),
    'must immediately seal a box on the spot against unshielded Skeleton at hp<=8'
  )
  assert.equal(ctx.inSealedBurrow(), true, 'sealed box must latch inSealedBurrow')
})

test('W32-2b: enterShelter falls back to boxShelter on unmineable tuff under active Skeleton threat, still throws peacefully', async () => {
  const src = read('src/survival/enter-shelter.ts')
  let hostilePresent = true
  let boxCalls = 0
  const mod: any = { exports: {} }
  const ctx: any = cjsContext({
    module: mod,
    exports: mod.exports,
    process: { env: {} },
    require: (id: string) => {
      if (id === '.././game-clock') return { now: () => 1000 }
      if (id === 'vec3') return Vec3
      if (id === 'mineflayer-pathfinder') return { goals: {} }
      if (id === '.././movement') return { sleep: async () => {}, xyz: (p: any) => p, travelXZ: () => {}, inWater: () => false, findNearestLand: () => null, findSwimRoute: () => null, escapeWater: async () => {} }
      if (id === '.././items') return {
        itemNamed: () => null, countItems: () => ({}), diffItems: () => ({}),
        equipBestTool: async () => {}, missingHarvestTool: () => 'tuff голыми руками не ломается, а кирки в рюкзаке нет вовсе',
        toolBudget: () => 0, toolShortfall: () => null, SWINGS_PER_LEVEL: 1
      }
      if (id === '.././build') return { placeBlockAt: async () => ({ ok: true }), digUp: async () => ({}), pickFiller: () => null, withTimeout: (p: any) => p, occupiedByEntity: () => false }
      if (id === '.././actions') return { digStairs: async () => ({}) }
      if (id === '.././combat') return { nearestHostile: () => (hostilePresent ? { e: { name: 'skeleton' }, d: 6 } : null), HOSTILES: new Set(), corridorShape: () => ({}), openSides: () => [], liveAttacker: () => null, RANGED: new Set() }
      if (id === '.././perception') return { canSeePoint: () => true }
      if (id === '.././reach') return { reachOf: () => 4.5 }
      if (id === '.././worlds') return { worldOf: () => 'overworld' }
      if (id === '.././fortify') return {
        boxIn: async () => { boxCalls++; return { cell: new Vec3(0, -54, 0), sealed: true } },
        patch: async () => 0,
        enclosure: () => ({ sealed: true }),
        breakOut: async () => {}
      }
      throw new Error(`unexpected require: ${id}`)
    }
  })
  vm.runInNewContext(transformSync(src, { loader: 'ts', format: 'cjs' }).code, ctx)
  const enterShelter = ctx.module.exports.enterShelter
  const session = {
    bot: {
      entity: { position: new Vec3(0.5, -54, 0.5) },
      inventory: { items: () => [] },
      blockAt: (p: any) => (p.y === -55 ? { name: 'tuff', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
    },
    mcData: {},
    journal: { append: () => {}, patch: () => {} }
  }

  // Active Skeleton within 18 bl. -> falls back to sealed boxShelter instead of throwing!
  const boxed = await enterShelter(session, { aborted: false, onAbort: [] }, { depth: 2, torch: false, box: true })
  assert.equal(boxed.sealed, true)
  assert.equal(boxed.box, true)
  assert.equal(boxCalls, 1)

  // Peaceful (no hostile nearby) -> still throws noTool as before
  hostilePresent = false
  await assert.rejects(
    enterShelter(session, { aborted: false, onAbort: [] }, { depth: 2, torch: false, box: true }),
    /tuff голыми руками не ломается/
  )
})

// ============================================================================
// W32-3 (P0 — w31-l3-fullrun slot-2@19.6m): toShore underground must NOT sprint
//        off a cave waterfall ledge into a chasm; refuge(shore) checks onGround.
// ============================================================================

test('W32-3: toShore skips blind sprint-away-from-water on underground cave ledges (y<55 / roofed)', async () => {
  const holdSrc = read('src/survival/hold-out.ts')
  const start = holdSrc.indexOf('async function toShore (')
  const end = holdSrc.indexOf('\nmodule.exports =', start)
  assert.ok(start > 0 && end > start, 'must locate toShore')
  const fnCode = holdSrc.slice(start, end)
  const controls: Array<{ k: string; v: boolean }> = []
  let lookCalls = 0
  const ctx: any = {
    process: { env: {} },
    Vec3,
    gameClock: { now: () => 1000 },
    inWater: () => false,
    openSkyOver: () => false,
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    sleep: async () => {},
    require: (id: string) => {
      if (id === '.././flee') return { hostilesAround: () => [] }
      if (id === '.././moves') return { stepSafe: () => true, keyDir: () => new Vec3(-1, 0, 0) }
      if (id === '.././fortify') return { landed: async () => {} }
      throw new Error(`unexpected require: ${id}`)
    }
  }
  vm.runInNewContext(`${transformSync(fnCode, { loader: 'ts' }).code}\nthis.toShore = toShore;`, ctx)

  const bot = {
    health: 20,
    food: 19,
    entity: { position: new Vec3(92.5, 25, 38.5), onGround: true },
    pathfinder: { setGoal: () => {} },
    setControlState: (k: string, v: boolean) => { controls.push({ k, v }) },
    look: async () => { lookCalls++ },
    blockAt: (p: any) => (Math.floor(p.x) === 92 && Math.floor(p.z) === 37 ? { name: 'water', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' })
  }
  const r = await ctx.toShore({ bot }, { aborted: false }, { timeoutMs: 5000 })
  assert.equal(r.ok, true)
  assert.equal(lookCalls, 0, 'must NOT turn and sprint away from water on an underground cave ledge')
  assert.equal(controls.some(c => c.k === 'sprint' && c.v === true), false, 'must NEVER press sprint on an underground shore ledge')
})

// ============================================================================
// W32-4 (P1 — w31-l3-fullrun slot-4@147.3m): wood stage deep underground (y<40)
//        on stone/deepslate skips sideways tunnel/unstuck and goes to toSurface.
// ============================================================================

test('W32-4: wood stage skips sideways tunnel/unstuck deep underground (y<40) on stone ceiling', async () => {
  const src = read('campaign/stages/overworld.ts')
  const start = src.indexOf("defStage('wood'")
  const end = src.indexOf("\ndefStage('stone'")
  assert.ok(start > 0 && end > start)
  const stageCode = src.slice(start, end)
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = { blackstone: 64 }
  let stageFn: any = null
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    known: { portal: { x: 209, y: -18, z: -46 }, lava: null },
    state: { playPolicy: { mode: 'speedrun' }, pos: { x: 209, y: 11, z: -46 }, inventory: inv },
    sit: { surface: false, night: false, inWater: false, foes: 0, work: { sealed: false, walls: 4 } },
    LOGS: /_log$/,
    woodRoofed: 0,
    woodEmptySearches: 0,
    woodBlockedTargets: new Map(),
    dim: () => 'overworld',
    y: () => 11,
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    woodNow: () => inv.oak_log || 0,
    rodsNow: () => 0,
    owFastTrack: () => false,
    shieldOn: () => false,
    canWorkAtNight: () => false,
    planksFor: () => null,
    log: () => {},
    defStage: (_name: string, _need: any, fn: any) => { stageFn = fn },
    sense: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    toSurface: async () => { calls.push({ method: 'toSurface', params: {} }); return false },
    walkAway: async () => {},
    sprintInlandForWood: async () => {},
    sticks: async () => {},
    craft: async () => true,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'shelter' && params.mode === 'exit') {
        return { status: 'done', detail: { out: false, stopped: 'stone голыми руками не ломается, а кирки в рюкзаке нет вовсе' } }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(stageCode, { loader: 'ts' }).code, ctx)
  await assert.rejects(stageFn(), /брёвен нет/)
  assert.equal(calls.some(c => c.method === 'tunnel' || c.method === 'unstuck'), false, 'must NOT call sideways tunnel/unstuck deep underground on stone at y=11')
  assert.ok(calls.some(c => c.method === 'toSurface'), 'must proceed directly to toSurface() hand-climb')
})

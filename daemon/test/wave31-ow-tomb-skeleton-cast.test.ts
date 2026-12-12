'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, 'daemon', rel), 'utf8')

// ============================================================================
// W31-1 (P0 — w30-l3-fullrun slot-2@148.3m): prevent self-entombment under
//        cobbled_deepslate with 0 pickaxes + escape sideways out of sealed pits.
// ============================================================================

test('W31-1a: refugeRun skips calm Overworld burrow with 0 pickaxes and 0 food, but still runs under threat', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'markSealedBurrow', 'resetSealedBurrow', 'inSealedBurrow', 'refugeRun')
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = { cobbled_deepslate: 84, dirt: 16 }
  const ctx: any = {
    process: { env: {} },
    died: false,
    fighting: false,
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    state: { pos: { x: 27, y: 64, z: -82 }, health: 11, food: 8, inventory: inv },
    sit: { surface: true, night: false, inWater: false, inLava: false, foes: 0, work: { sealed: false, walls: 0 } },
    FOOD: /^(cooked_|bread|apple|baked_potato|golden_carrot|golden_apple)/,
    RAW: /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/,
    gameClock: { now: () => 10000 },
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    log: () => {},
    setFighting: (v: boolean) => { ctx.fighting = v },
    markDanger: () => {},
    tunnelAway: async () => false,
    afterRefuge: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      return { status: 'done', detail: { code: 'NO_FOOD', stayed: false, how: 'hole', hp: 11 } }
    }
  }
  vm.runInNewContext(
    `${transformSync(code, { loader: 'ts' }).code}\nthis.refugeRun = refugeRun;`,
    ctx
  )

  // Calm heal attempt with 0 pickaxes, 0 food, hunger 8 -> MUST skip digging a futile tomb!
  const calm = await ctx.refugeRun('отлёжка: хп 11')
  assert.equal(calm, null, 'must skip calm refuge burrow when 0 pickaxes + 0 food + hunger < 18')
  assert.equal(calls.length, 0, 'must not call refuge RPC when calm skip triggers')

  // Under active threat (foes > 0) -> MUST still run refuge!
  ctx.sit.foes = 2
  const threatened = await ctx.refugeRun('враг рядом')
  assert.ok(threatened, 'must still run refuge when foes > 0')
  assert.equal(calls.filter(c => c.method === 'refuge').length, 1)

  // Calm heal with a pickaxe in bag -> allowed
  ctx.sit.foes = 0
  inv.stone_pickaxe = 1
  const withPick = await ctx.refugeRun('отлёжка: хп 11')
  assert.ok(withPick, 'must allow calm refuge when carrying a pickaxe')
  assert.equal(calls.filter(c => c.method === 'refuge').length, 2)
})

test('W31-1b: wood stage sidesteps 2 blocks sideways when shelter exit fails on cobbled_deepslate with 0 pickaxes', async () => {
  const src = read('campaign/stages/overworld.ts')
  const start = src.indexOf("defStage('wood'")
  const end = src.indexOf("\ndefStage('stone'")
  assert.ok(start > 0 && end > start, 'must locate wood stage')
  const stageCode = src.slice(start, end)
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = { cobbled_deepslate: 84, dirt: 16 }
  let underStoneCap = true
  let surfaced = false
  let stageFn: any = null
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    known: { portal: null, lava: null },
    state: { playPolicy: { mode: 'speedrun' }, pos: { x: 27, y: 61, z: -82 }, inventory: inv },
    sit: { surface: false, night: false, inWater: false, foes: 0, work: { sealed: true, walls: 4 } },
    LOGS: /_log$/,
    woodRoofed: 0,
    woodEmptySearches: 0,
    woodBlockedTargets: new Map(),
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    woodNow: () => inv.oak_log || 0,
    rodsNow: () => 0,
    owFastTrack: () => false,
    shieldOn: () => false,
    canWorkAtNight: () => false,
    planksFor: () => (inv.oak_log ? 'oak_planks' : null),
    log: () => {},
    defStage: (_name: string, _need: any, fn: any) => { stageFn = fn },
    sense: async () => { ctx.sit.surface = surfaced },
    nightGuard: async () => {},
    recoverGuard: async () => {},
    toSurface: async () => surfaced,
    walkAway: async () => {},
    sprintInlandForWood: async () => {},
    sticks: async (n: number) => { inv.stick = (inv.stick || 0) + n },
    craft: async (item: string, count = 1) => { inv[item] = (inv[item] || 0) + count; return true },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'shelter' && params.mode === 'exit') {
        if (underStoneCap) {
          return {
            status: 'done',
            detail: { out: false, climbed: 0, stopped: 'cobbled_deepslate голыми руками не ломается, а кирки в рюкзаке нет вовсе' }
          }
        }
        surfaced = true
        ctx.sit.surface = true
        return { status: 'done', detail: { out: true, climbed: 3 } }
      }
      if (method === 'tunnel') {
        if (params.direction === 'north') return { status: 'failed', error: 'stone голыми руками не ломается', detail: { walked: 0, dug: 0 } }
        if (params.direction === 'east') {
          underStoneCap = false
          return { status: 'done', detail: { walked: 1, dug: 2 } }
        }
      }
      if (method === 'mine' && params.block === 'any_log') {
        inv.oak_log = (inv.oak_log || 0) + 6
        return { status: 'done', detail: { dug: 6 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(stageCode, { loader: 'ts' }).code, ctx)
  assert.ok(typeof stageFn === 'function')
  await stageFn()

  assert.ok(
    calls.some(c => c.method === 'tunnel' && c.params.direction === 'east' && c.params.length === 2 &&
      c.params.hand === true && c.params.timeoutSeconds > 70),
    'must dig 2 blocks sideways through the soft wall to escape under the cobbled_deepslate cap'
  )
  assert.equal(
    calls.filter(c => c.method === 'shelter' && c.params.mode === 'exit').length,
    2,
    'must re-run shelter exit after sidestepping out from under the stone cap'
  )
  assert.equal(surfaced, true, 'must reach open surface')
  assert.ok((inv.wooden_pickaxe || 0) >= 1, 'must finish wood stage and craft wooden_pickaxe')
})

test('W31-1c: loopIdle trySurfaceOrWalk breaks out sideways when enclosed underground with 0 pickaxes', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'loopIdle')
  const calls: Array<{ method: string; params: any }> = []
  let now = 50000
  let underCap = true
  const loopState: any = { lastProgressAt: 1000, surfaceStallAt: null }
  const inv: Record<string, number> = { cobbled_deepslate: 84 }
  const ctx: any = cjsContext({
    process: { env: {} },
    gameClock: { now: () => now },
    state: { pos: { x: 27, y: 61, z: -82 }, health: 11, food: 8, inventory: inv },
    sit: { surface: false, night: false, inWater: false, foes: 0, work: { sealed: true, walls: 4 } },
    died: false,
    known: { portal: null },
    loop: loopState,
    fails: new Map(),
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    log: () => {},
    setStage: () => {},
    setIdleSince: () => {},
    idleSince: 0,
    only: null,
    NIGHT_DOWN2: () => false,
    STAGES: [],
    OTHER_WORLD: new Set(),
    rodsWanted: () => 0,
    netherRetryState: () => '',
    continueFortressChoice: () => false,
    changeNetherCause: async () => false,
    shouldBurrowInNether: () => ({ allow: false, sealBlock: null }),
    nightGuard: async () => {},
    leaveWater: async () => {},
    answerThreat: async () => {},
    waitDugOut: async () => {},
    returnFromNether: async () => {},
    readMemory: async () => {},
    refresh: async () => {},
    sense: async () => {},
    toSurface: async () => false,
    walkAway: async (d: number) => { calls.push({ method: 'walkAway', params: { d } }) },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'tunnel' && params.direction === 'north' && params.length === 2 && params.hand === true && params.timeoutSeconds > 30) {
        underCap = false
        ctx.state.pos = { x: 27, y: 61, z: -83 }
        return { status: 'done', detail: { walked: 1, dug: 2 } }
      }
      if (method === 'shelter' && params.mode === 'exit' && !underCap) {
        ctx.state.pos = { x: 27, y: 64, z: -83 }
        ctx.sit.surface = true
        ctx.sit.work = { sealed: false, walls: 0 }
        return { status: 'done', detail: { out: true, climbed: 3 } }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopIdle = loopIdle;`, ctx)

  loopState.fails = new Map([['wood', { until: now + 60000 }]])
  loopState.failureKey = (s: string) => s
  loopState.cooling = () => true
  loopState.resetPauses = () => {}
  const res = await ctx.loopIdle(loopState, [{ name: 'wood', defer: () => false, ready: () => true }], now)
  assert.equal(res, 'continue')
  assert.ok(calls.some(c => c.method === 'tunnel' && c.params.length === 2), 'must tunnel 2 blocks sideways out of sealed pit')
  assert.ok(calls.some(c => c.method === 'shelter' && c.params.mode === 'exit'), 'must climb out after sidestepping')
  assert.equal(calls.some(c => c.method === 'walkAway'), false, 'must not fall into walkAway NO_PATH loop after breakout')
  assert.equal(ctx.sit.surface, true)
  assert.equal(loopState.lastProgressAt, now, 'must refresh watchdog progress timestamp after breakout')
})

// ============================================================================
// W31-2 (P0 — w30-l3-fullrun slot-3@20.7m): daytime Skeleton box-exit death.
// ============================================================================

test('W31-2a: inSealedBurrow clears when sit.surface is true (open sky after breaking box roof)', () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'markSealedBurrow', 'resetSealedBurrow', 'inSealedBurrow')
  const ctx: any = {
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    state: { pos: { x: 185, y: 71, z: -53 } },
    sit: { surface: false, work: { sealed: false, walls: 4 } },
    gameClock: { now: () => 5000 }
  }
  vm.runInNewContext(
    `${transformSync(code, { loader: 'ts' }).code}\nthis.markSealedBurrow = markSealedBurrow; this.inSealedBurrow = inSealedBurrow;`,
    ctx
  )

  ctx.markSealedBurrow()
  assert.equal(ctx.inSealedBurrow(), true, 'sealed burrow latch active under roof')

  // Bot broke the box roof (food/surface) -> open sky above, still within 2.2 blocks of box pos
  ctx.sit.surface = true
  ctx.state.pos = { x: 183, y: 72, z: -53 }
  assert.equal(ctx.inSealedBurrow(), false, 'must NOT report inSealedBurrow under open sky (sit.surface=true)')
})

test('W31-2b: daytime refugeRun(stayIn) at hp<=8 marks dangerZone and waits 12s sealed for Skeleton burn-out', async () => {
  const source = campaignTs()
  const code = declarationsOf(
    source,
    'markSealedBurrow',
    'resetSealedBurrow',
    'inSealedBurrow',
    'markDanger',
    'refugeRun'
  )
  const calls: Array<{ method: string; params: any }> = []
  let dangerZone: any = null
  let waitReply: any = { status: 'done', detail: {} }
  const ctx: any = {
    process: { env: {} },
    died: false,
    fighting: false,
    lastSealedBurrowAt: -Infinity,
    lastSealedBurrowPos: null,
    state: { pos: { x: 185, y: 71, z: -53 }, health: 5, food: 12, inventory: { cobblestone: 16 } },
    sit: { surface: false, night: false, inWater: false, inLava: false, foes: 1, work: { sealed: false } },
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    gameClock: { now: () => 120000 },
    dim: () => 'overworld',
    have: () => 0,
    log: () => {},
    setFighting: (v: boolean) => { ctx.fighting = v },
    setDangerZone: (z: any) => { dangerZone = z },
    tunnelAway: async () => false,
    afterRefuge: async () => { calls.push({ method: 'afterRefuge', params: {} }) },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'refuge') {
        return { status: 'done', detail: { code: 'NO_FOOD', stayed: true, how: 'box', hp: 5, box: { sealed: true, walls: 4, roof: true } } }
      }
      if (method === 'wait') return waitReply
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(
    `${transformSync(code, { loader: 'ts' }).code}\nthis.refugeRun = refugeRun; this.inSealedBurrow = inSealedBurrow;`,
    ctx
  )

  await ctx.refugeRun('мало хп (5), врагов 1', { minHp: 16, maxSeconds: 60, stayIn: true })
  assert.ok(dangerZone && dangerZone.x === 185 && dangerZone.z === -53, 'must record dangerZone at daytime Skeleton box')
  assert.ok(calls.some(c => c.method === 'wait' && c.params.seconds === 12), 'must wait 12s sealed during daytime so Skeleton burns in sun')
  assert.equal(calls.some(c => c.method === 'afterRefuge'), false, 'must NOT call afterRefuge while staying sealed at hp<=8')
  assert.equal(ctx.inSealedBurrow(), true, 'sealed latch remains active when wait finishes cleanly')

  // If wait is TACTICAL-interrupted, latch must be cleared so bot does not think it is still sealed
  waitReply = { status: 'interrupted', code: 'TACTICAL', detail: {} }
  await ctx.refugeRun('мало хп (5), врагов 1', { minHp: 16, maxSeconds: 60, stayIn: true })
  assert.equal(ctx.inSealedBurrow(), false, 'TACTICAL during daytime box wait must reset sealed burrow latch')
})

// ============================================================================
// W31-3 (P0 — w30-l3-fullrun slot-1): Silk Touch golden_pickaxe without backup
//        pickaxe + deepCast stone_pickaxe upgrade & unmineable block rotation.
// ============================================================================

test('W31-3a: stone stage drops solo Silk Touch golden_pickaxe and crafts wooden_pickaxe from bag wood', async () => {
  const src = read('campaign/stages/overworld.ts')
  const start = src.indexOf("defStage('stone'")
  const end = src.indexOf("\ndefStage('", start + 10)
  assert.ok(start > 0 && end > start, 'must locate stone stage')
  const stageCode = src.slice(start, end)
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = { golden_pickaxe: 1, crafting_table: 1, stick: 6, oak_log: 2 }
  let stageFn: any = null
  const ctx: any = {
    process: { env: { ND_ROUTE: '1' } },
    died: false,
    OW_DEEP: false,
    known: { portal: null },
    state: { pos: { x: 0, y: 64, z: 0 }, inventory: inv },
    sit: { surface: true, inWater: false, foes: 0 },
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    LOGS: /_log$/,
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    planksFor: () => (inv.oak_log ? 'oak_planks' : null),
    log: () => {},
    defStage: (_name: string, _need: any, fn: any) => { stageFn = fn },
    nightGuard: async () => {},
    recoverGuard: async () => {},
    sense: async () => {},
    refresh: async () => {},
    leaveWater: async () => {},
    awayFromWater: async () => {},
    sticks: async (n: number) => { inv.stick = (inv.stick || 0) + n },
    craft: async (item: string, count = 1) => {
      calls.push({ method: 'craft', params: { item, count } })
      inv[item] = (inv[item] || 0) + count
      return true
    },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'mine' && params.block === 'stone') {
        if ((inv.golden_pickaxe || 0) > 0) {
          inv.stone = (inv.stone || 0) + 3
          return { status: 'done', detail: { dug: 3 } }
        }
        inv.cobblestone = (inv.cobblestone || 0) + (params.count || 3)
        return { status: 'done', detail: { dug: params.count || 3 } }
      }
      if (method === 'drop' && params.item === 'golden_pickaxe') {
        inv.golden_pickaxe = 0
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(stageCode, { loader: 'ts' }).code, ctx)
  assert.ok(typeof stageFn === 'function')
  await stageFn()

  assert.ok(calls.some(c => c.method === 'drop' && c.params.item === 'golden_pickaxe'), 'must drop solo Silk Touch golden_pickaxe')
  assert.ok(calls.some(c => c.method === 'craft' && c.params.item === 'wooden_pickaxe'), 'must craft wooden_pickaxe after dropping solo Silk Touch golden_pickaxe')
  assert.ok((inv.stone_pickaxe || 0) >= 1, 'must proceed to mine cobblestone and craft stone_pickaxe')
})

test('W31-3b: deepCast upgrades wooden_pickaxe to stone_pickaxe at y=-54 and silences lava hearing on unmineable ore/obsidian', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'deepBad', 'deepCast')
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = {
    wooden_pickaxe: 4,
    cobblestone: 12,
    stick: 4,
    water_bucket: 1,
    flint_and_steel: 1
  }
  let pos = { x: 0, y: -54, z: 0 }
  let tunnelCall = 0
  const ctx: any = cjsContext({
    process: { env: {} },
    OW_HEAR: true,
    DEEP_Y: -54,
    strategyInterrupted: false,
    died: false,
    state: { get pos () { return pos }, inventory: inv },
    sit: { surface: false, pickLeft: 230 },
    known: { portal: null, lava: null },
    descendLava: null,
    deepLava: null,
    heardLava: null,
    surfaceShaft: null,
    shaftWaterSeen: null,
    knownWater: null,
    LOGS: /_log$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    gameClock: { now: () => 50000 },
    log: () => {},
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    y: () => pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => false,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setHeardLava: (v: any) => { ctx.heardLava = v },
    setKnownWater: () => {},
    setSurfaceShaft: () => {},
    setWaterDeepFailAt: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    lavaBad: () => false,
    mobInTheWay: async () => false,
    cavesFoes: () => null,
    recoverGuard: async () => {},
    sticks: async (n: number) => { inv.stick = (inv.stick || 0) + n },
    spares: async () => {},
    unclutter: async () => {},
    ensurePreNetherKit: async () => {},
    descend: async () => {},
    toSurface: async () => true,
    castForKit: async () => ({ status: 'done', detail: {} }),
    toShaftColumn: async () => {},
    craft: async (item: string) => {
      calls.push({ method: 'craft', params: { item } })
      if (item === 'stone_pickaxe') {
        inv.stone_pickaxe = (inv.stone_pickaxe || 0) + 1
        inv.cobblestone -= 3
        inv.stick -= 2
        return true
      }
      return false
    },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'portal' && params.listen) {
        return { status: 'done', detail: { heard: [{ dir: 'north', dist: 10, flat: 10, height: 0 }] } }
      }
      if (method === 'tunnel') {
        tunnelCall++
        pos = { x: pos.x + 15, y: -54, z: pos.z }
        if (tunnelCall === 1) {
          return { status: 'done', detail: { walked: 2, dug: 4, stopped: 'для deepslate_redstone_ore нужна кирка получше' } }
        }
        if (tunnelCall >= 3) ctx.known.portal = { x: 1, y: -54, z: 1 }
        return { status: 'done', detail: { walked: 12, dug: 24 } }
      }
      return { status: 'done', detail: { blocks: [] } }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.deepCast = deepCast;`, ctx)

  await ctx.deepCast()

  assert.ok(calls.some(c => c.method === 'craft' && c.params.item === 'stone_pickaxe'), 'must upgrade wooden_pickaxe to stone_pickaxe when cobble>=3')
  const tunnels = calls.filter(c => c.method === 'tunnel')
  assert.ok(tunnels.length >= 2, 'must run at least 2 tunnel legs')
  assert.equal(tunnels[0].params.direction, 'north', 'first tunnel follows heard lava north')
  assert.notEqual(tunnels[1].params.direction, 'north', 'second tunnel must rotate away instead of listening straight back into redstone ore')
  assert.equal(
    calls.filter(c => c.method === 'portal' && c.params.listen).length,
    1,
    'must silence listen:16 for 2 legs after hitting unmineable block'
  )
})

test('W31-3c: deepCast blacklists obsidian-blocked cast frame with castProgress=0 even when holding iron_pickaxe', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'deepBad', 'deepCast')
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = {
    iron_pickaxe: 1,
    cobblestone: 24,
    water_bucket: 1,
    flint_and_steel: 1
  }
  const pos = { x: 3, y: -54, z: 24 }
  let castCalls = 0
  const ctx: any = cjsContext({
    process: { env: {} },
    OW_HEAR: true,
    DEEP_Y: -54,
    strategyInterrupted: false,
    died: false,
    state: { pos, inventory: inv },
    sit: { surface: false, pickLeft: 200 },
    known: { portal: null, lava: null },
    descendLava: null,
    deepLava: { x: 3, y: -55, z: 24 },
    heardLava: null,
    surfaceShaft: null,
    shaftWaterSeen: null,
    knownWater: null,
    LOGS: /_log$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    gameClock: { now: () => 50000 },
    log: () => {},
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    y: () => pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => true,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setHeardLava: (v: any) => { ctx.heardLava = v },
    setKnownWater: () => {},
    setSurfaceShaft: () => {},
    setWaterDeepFailAt: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    lavaBad: () => false,
    mobInTheWay: async () => false,
    cavesFoes: () => null,
    recoverGuard: async () => {},
    sticks: async () => {},
    spares: async () => {},
    unclutter: async () => {},
    ensurePreNetherKit: async () => {},
    descend: async () => {},
    toSurface: async () => true,
    toShaftColumn: async () => {},
    craft: async () => true,
    castForKit: async () => {
      castCalls++
      return { status: 'done', detail: { cast: [], stopped: 'для obsidian нужна кирка получше' } }
    },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'tunnel') {
        ctx.known.portal = { x: 20, y: -54, z: 24 }
        return { status: 'done', detail: { walked: 12, dug: 24 } }
      }
      return { status: 'done', detail: { blocks: [] } }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.deepCast = deepCast;`, ctx)

  await ctx.deepCast()
  assert.equal(castCalls, 1, 'must blacklist obsidian-blocked frame on first castProgress=0 failure even with iron_pickaxe')
  assert.equal(ctx.deepLava, null, 'must clear blacklisted deepLava')
  assert.ok(calls.some(c => c.method === 'tunnel'), 'must tunnel onward instead of retrying blocked obsidian frame')
})

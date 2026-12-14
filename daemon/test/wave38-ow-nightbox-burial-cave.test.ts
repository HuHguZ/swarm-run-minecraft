'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W38-1 (P0 — w37-l3-fullrun slot-3@93..99m drowned):
//        enterNether refuses to break out of a night surface box (sit.night,
//        y>=50) to march >24 bl. horizontally across dark oceans to a far portal.
// ============================================================================

test('W38-1: enterNether refuses to march >24 bl. across night surface (y>=50) from night shelter box to distant portal', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'enterNether')
  const calls: string[] = []
  const inv: Record<string, number> = { stone_pickaxe: 2, flint_and_steel: 1, cooked_mutton: 6 }
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    ironChestTried: false,
    state: { pos: { x: 378, y: 63, z: -164 }, health: 20, food: 20, inventory: inv },
    // Inside a surface night box: sit.surface is false (box has a roof!), sit.night is true, y=63 >= 50
    sit: { surface: false, night: true, dusk: false, foes: 0 },
    known: { portal: { x: 399, y: -52, z: -94 }, bastions: [] },
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    LOGS: /_log$/,
    // W130/5: food before entering the Nether is priced against netherFoodNeed (base 6 without rods).
    netherFoodNeed: () => 6,
    gameClock: { now: () => 500000 },
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    netherSupplyState: () => ({ pickSwings: 262 }),
    lighter: () => true,
    goldOn: () => false,
    shieldOn: () => false,
    owFastTrack: () => true,
    planksFor: () => null,
    log: () => {},
    refresh: async () => {},
    cook: async () => {},
    wearGold: async () => {},
    sticks: async () => {},
    craft: async () => false,
    smeltAll: async () => {},
    goToward: async () => { calls.push('goToward'); return true },
    walkAway: async () => { calls.push('walkAway'); return { status: 'done' } },
    act: async (m: string) => { calls.push(m); return { status: 'done', detail: { went: true } } }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.enterNether = enterNether;`, ctx)

  const res = await ctx.enterNether()
  assert.equal(res.detail?.nightFarPortal, true, 'must block far night surface march to portal')
  assert.deepEqual(calls, [], 'must NOT call goToward or portal enter across dark night ocean')
  ctx.sit.surface = true
  ctx.known.portal = { x: 398, y: 64, z: -140 }
  ctx.state.playPolicy = { mode: 'speedrun' }
  inv.cooked_mutton = 1
  ctx.routeHunt = async (radius, seconds) => { assert.equal(radius, 12); assert.equal(seconds, 25); calls.push('hunt') }
  ctx.goToward = async p => { calls.push('goToward'); ctx.state.pos = { ...p, y: 64 }; return true }
  await ctx.enterNether()
  assert.ok(calls.includes('hunt') && calls.includes('goToward') && calls.includes('portal'), 'calm exposed ground permits local food and a short night return')
})

// ============================================================================
// W38-2 (P0 — w37-l3-fullrun slot-2@11.2m suffocated in a wall on water):
//        loopNight NEVER slams shelter box when already enclosed in 4 walls
//        with 0 foes (walls===4, foes===0), and re-senses to catch sit.buried
//        and escape via waitDugOut first.
// ============================================================================

test('W38-2: loopNight skips shelter box when walls===4 and foes===0 (suffocating shaft) and escapes sit.buried via waitDugOut', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'tryNightSurface', 'loopNight')

  async function runCase (opts: { walls: number; buriedAfterSense: boolean }) {
    const calls: string[] = []
    let dugOut = 0
    const ctx: any = cjsContext({
      process: { env: {} },
      died: false,
      nightHeld: true,
      nightDigAt: 0,
      nightCastAt: 0,
      nightEnterAt: 0,
      nightWaterAt: 0,
      nightDeepAt: 0,
      nightIronEmpty: 0,
      nightKitEmpty: 0,
      nightLooked: new Set(),
      nightSurfaceStall: null,
      lavaSourceKnown: false,
      nearEmptySkySurvey: false,
      skyLavaSeen: null,
      knownWater: null,
      nightWorkEnabled: false,
      state: { pos: { x: 47, y: 57, z: -13 }, health: 10, food: 15, inventory: { stone_pickaxe: 2 } },
      sit: { surface: false, night: true, inWater: false, buried: false, foes: 0, work: { sealed: false, walls: opts.walls } },
      known: { portal: null, lava: null },
      PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
      FOOD: /^cooked_/,
      RAW: /^beef$/,
      READY: { nether: () => false },
      gameClock: { now: () => 50000 },
      dim: () => 'overworld',
      have: () => 1,
      lighter: () => true,
      portalBuckets: () => 1,
      portalFar: () => 999,
      todNow: () => 15000,
      near3: () => false,
      nightHold: () => true,
      nightDigWood: () => false,
      castNear: () => false,
      nightWorkHere: () => false,
      nightWorkStep: async () => null,
      setNightHeld: () => {},
      setStage: () => {},
      setNightTrip: () => {},
      log: () => {},
      sense: async () => { if (opts.buriedAfterSense) ctx.sit.buried = true },
      refresh: async () => {},
      waitDugOut: async () => { dugOut++; calls.push('waitDugOut') },
      answerThreat: async () => {},
      act: async (m: string, p: any = {}) => { calls.push(`${m}:${p.mode || ''}`); return { status: 'done', detail: {} } }
    })
    vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopNight = loopNight;`, ctx)
    await ctx.loopNight({ lastProgressAt: 0 })
    return { calls, dugOut }
  }

  // Case A: buried detected on re-sense -> waitDugOut immediately, NEVER shelter:box!
  const buried = await runCase({ walls: 4, buriedAfterSense: true })
  assert.equal(buried.dugOut, 1, 'must call waitDugOut when buried detected on re-sense')
  assert.equal(buried.calls.includes('shelter:box'), false, 'must NEVER call shelter:box while buried')

  // Case B: already enclosed by 4 walls with 0 foes -> NEVER slam shelter:box on own head!
  const shaft = await runCase({ walls: 4, buriedAfterSense: false })
  assert.equal(shaft.calls.includes('shelter:box'), false, 'must NOT slam shelter:box when already in 4 walls with 0 foes')
})

// ============================================================================
// W38-3a (P1 — w37-l3-fullrun slot-4@65..66m Zombie on food):
//         loopIdle trySurfaceOrWalk refuses dark-cave walkAway(64) when
//         underground at critically low HP (<=5) after toSurface/tunnel fail.
// ============================================================================

test('W38-3a: loopIdle does NOT walkAway 64 bl. into dark cave underground at hp<=5 when toSurface and tunnel up fail', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'loopIdle')
  const calls: string[] = []
  const fails = new Map<string, any>([['FindFood', { owPause: true, views: 0 }]])
  const ctx: any = cjsContext({
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    died: false,
    only: null,
    NIGHT_DOWN2: () => false,
    STAGES: [],
    OTHER_WORLD: new Set(),
    known: { portal: null },
    state: { pos: { x: 409, y: -33, z: 165 }, health: 4, food: 6, inventory: { stone_pickaxe: 2 }, tactics: { threatLevel: 0 } },
    sit: { surface: false, inWater: false, inLava: false, buried: false, night: false, dusk: false, foes: 0, work: { walls: 1, roof: false } },
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    y: () => -33,
    have: (q: any) => (q instanceof RegExp && q.test('stone_pickaxe') ? 2 : 0),
    log: () => {},
    setStage: () => {},
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    continueFortressChoice: async () => false,
    toSurface: async () => { calls.push('toSurface'); return false },
    walkAway: async (dist: number) => { calls.push(`walkAway:${dist}`); return { status: 'done' } },
    act: async (m: string, p: any = {}) => {
      calls.push(`${m}:${p.direction || p.mode || ''}`)
      if (m === 'tunnel' && p.direction === 'up') return { status: 'done', detail: { stopped: 'хп 4 — подъём бросаю' } }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopIdle = loopIdle;`, ctx)

  const loop: any = {
    fails,
    failureKey: (s: string) => s,
    cooling: (s: any) => fails.has(s.name),
    resetPauses: () => {}
  }
  await ctx.loopIdle(loop, [], 50000)
  assert.ok(calls.includes('toSurface'))
  assert.equal(calls.some(c => c.startsWith('walkAway')), false, 'must NOT walkAway into dark cave at hp=4 after climb refused')
})

// ============================================================================
// W38-3b (P1 — w37-l3-fullrun slot-4@58..60m):
//         deepCast blacklists "не встал на берег" on castProgress===0 instead
//         of retrying the same unreachable shore 4x in front of cave skeletons.
// ============================================================================

test('W38-3b: deepCast blacklists unreachable shore ("не встал на берег") on castProgress===0', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'deepCast')
  const deepBad: any[] = []
  let deepLava: any = { x: 407, y: -54, z: 149 }
  let castCalls = 0
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    deepBad,
    get deepLava () { return deepLava },
    setDeepLava: (v: any) => { deepLava = v },
    heardLava: null,
    setHeardLava: () => {},
    OW_HEAR: false,
    DEEP_Y: -54,
    torches: async () => {},
    descend: async () => true,
    lightUp: async () => {},
    known: { portal: null, lava: null },
    state: { pos: { x: 410, y: -53, z: 151 }, health: 20, food: 12, inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 3 } },
    sit: { surface: false, foes: 0, inWater: false },
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    gameClock: { now: () => 100000 },
    dim: () => 'overworld',
    y: () => -53,
    have: () => 2,
    lighter: () => true,
    near3: () => true,
    lavaBad: () => false,
    cavesFoes: () => 0,
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    spares: async () => {},
    ensurePick: async () => {},
    recoverGuard: async () => {},
    unclutter: async () => {},
    sticks: async () => {},
    craft: async () => true,
    refugeRun: async () => {},
    leaveWater: async () => {},
    mobInTheWay: async () => false,
    toSurface: async () => true,
    castForKit: async () => {
      castCalls++
      return { status: 'done', detail: { placed: 0, obsidian: 0, stopped: 'не встал на берег 409,-54,149' } }
    },
    listenForLava: async () => {},
    act: async (m: string) => {
      if (m === 'tunnel') return { status: 'interrupted', code: 'TACTICAL', detail: {} }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.deepCast = deepCast;`, ctx)

  await ctx.deepCast()
  assert.equal(castCalls, 1, 'must NOT retry the same unreachable shore after 0-progress failure')
  assert.equal(deepBad.length, 1, 'must blacklist unreachable shore in deepBad')
  assert.equal(deepLava, null, 'must clear deepLava to move on')
})

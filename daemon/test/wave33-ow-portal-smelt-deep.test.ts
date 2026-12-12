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
// W33-1 (P0 — w32-l3-fullrun slot-2@79..150m): never abandon freshly lit deep
//        portal at dawn; enterNether stages approach to far/deep portal and
//        clears unreachable stale portal after 2 timeouts with casting kit.
// ============================================================================

test('W33-1a: loopNight at dawn enters freshly lit nearby portal instead of climbing 116 bl. to surface', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'tryNightSurface', 'loopNight')
  const calls: string[] = []
  const ctx: any = cjsContext({
    process: { env: { ND_OW_DAWN_STAY_DOWN: '1' } },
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
    state: { pos: { x: 199, y: -54, z: -216 }, health: 16, food: 16, inventory: { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2 } },
    sit: { surface: false, night: false, inWater: false, buried: false, foes: 0, work: { sealed: false } },
    known: { portal: { x: 199, y: -54, z: -214 }, lava: null },
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton)/,
    READY: { nether: () => true },
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    have: () => 1,
    lighter: () => true,
    portalBuckets: () => 1,
    portalFar: () => 2,
    todNow: () => 23500,
    near3: (p: any, r: number) => Math.hypot(p.x - 199, p.y - (-54), p.z - (-216)) <= r,
    nightHold: () => false,
    nightDigWood: () => false,
    nightWorkHere: () => false,
    nightWorkStep: async () => null,
    setNightHeld: (v: boolean) => { ctx.nightHeld = v },
    setStage: () => {},
    setNightTrip: () => {},
    setLavaSourceKnown: () => {},
    setSkyLookAt: () => {},
    setSkyLavaSeen: () => {},
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    toSurface: async () => { calls.push('toSurface'); return true },
    enterNether: async () => { calls.push('enterNether'); return { status: 'done' } },
    act: async (m: string) => { calls.push(m); return { status: 'done', detail: {} } }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopNight = loopNight;`, ctx)

  const res = await ctx.loopNight({ lastProgressAt: 0 })
  assert.equal(res, 'continue')
  assert.deepEqual(calls, ['enterNether'], 'at dawn next to lit portal, must enter Nether immediately and NOT climb to surface')
})

test('W33-1b: enterNether stages approach to far/deep portal and resets stale portal after 2 timeouts with casting kit', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'enterNether')
  const calls: Array<{ method: string; params: any }> = []
  let pos = { x: 393, y: 62, z: 39 }
  const inv: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2 }
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    ironChestTried: false,
    state: { get pos () { return pos }, inventory: inv },
    sit: { foes: 0 },
    known: { portal: { x: 199, y: -54, z: -216 }, bastions: [] },
    RAW: /^(beef|porkchop|mutton)/,
    LOGS: /_log$/,
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    lighter: () => true,
    goldOn: () => false,
    shieldOn: () => false,
    owFastTrack: () => true,
    planksFor: () => null,
    log: () => {},
    refresh: async () => {},
    cook: async () => {},
    wearGold: async () => {},
    craft: async () => true,
    sticks: async () => {},
    smeltAll: async () => {},
    goToward: async (target: any) => {
      calls.push({ method: 'goToward', params: target })
      // Simulate moving partway closer on call 1, then stalling on call 2
      if (calls.filter(c => c.method === 'goToward').length === 1) {
        pos = { x: 310, y: 62, z: -40 }
      }
      return false
    },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'portal' && params.mode === 'enter') {
        return { status: 'done', detail: { stopped: 'до портала из памяти («портал» на 199,-54,-216) не дошёл: время вышло.' } }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.enterNether = enterNether;`, ctx)

  // Call 1: stages goToward hops horizontally before portal enter; 1st timeout keeps known.portal
  await ctx.enterNether()
  assert.ok(calls.some(c => c.method === 'goToward'), 'must stage horizontal goToward hops toward far portal')
  assert.ok(ctx.known.portal, 'must keep known.portal after first timeout')

  // Call 2: 2nd consecutive timeout from far away with full casting kit clears stale portal so bot casts nearby
  await ctx.enterNether()
  assert.equal(ctx.known.portal, null, 'must clear unreachable far portal after 2 timeouts when carrying water_bucket + lighter')
})

// ============================================================================
// W33-2 (P0 — w32-l3-fullrun slot-2): smelt frees foreign input slot even when
//        bag is full and reports accurate error if meat was eaten in transit.
// ============================================================================

test('W130/s5: забираем оба слитка сразу, если при плавке рюкзак забило камнем', async () => {
  const src = read('src/containers/furnace.ts')
  const body = src.slice(src.indexOf('async function collectFurnace ('), src.indexOf('// The finally of a smelt'))
  const ctx: any = {
    sleep: async () => {}, live: (bot, win) => bot.currentWindow === win,
    stackOf: () => 64, canStow: win => win.slots.slice(3).some(it => !it)
  }
  vm.runInNewContext(transformSync(body, { loader: 'ts' }).code + '\nthis.collect = collectFurnace', ctx)
  const run = async (tail, close = false, foreign = false) => {
    const calls: any[] = []
    const slots = [{ name: 'raw_iron' }, null, { name: foreign ? 'glass' : 'iron_ingot', count: 2 },
      { name: 'ender_pearl', count: 14 }, { name: 'iron_pickaxe', count: 1 }, tail]
    const furnace = { slots, inventoryStart: 3, inventoryEnd: 6, inputItem: () => null, fuelItem: () => null,
      outputItem: () => slots[2], takeOutput: async () => { calls.push('take') } }
    const bot: any = { currentWindow: furnace, clickWindow: async (slot, button, mode) => {
      calls.push([slot, button, mode]); slots[slot] = null
      if (close) bot.currentWindow = null
    } }
    await ctx.collect({ ctl: {}, bot, mcData: {}, furnace, into: 'iron_ingot', made: 2 })
    return calls
  }
  const rubble = { name: 'granite', count: 2 }
  assert.deepEqual(await run(rubble), [[5, 1, 4], 'take'])
  assert.deepEqual(await run(null), ['take'])
  assert.deepEqual(await run(rubble, true), [[5, 1, 4]])
  assert.deepEqual(await run({ name: 'gold_ingot', count: 9 }), [])
  assert.deepEqual(await run(rubble, false, true), [])
})

test('W33-2: loadFurnace tosses stuck foreign input item when clearSlot cannot stow and reports missing bag input cleanly', async () => {
  const src = read('src/containers/furnace.ts')
  const start = src.indexOf('async function loadFurnace (')
  const end = src.indexOf('\n// Watch the slots move', start)
  assert.ok(start > 0 && end > start, 'must locate loadFurnace')
  const fnCode = src.slice(start, end)

  const clicks: Array<[number, number, number]> = []
  let inputItem: any = { name: 'raw_iron', count: 3 }
  let bagCount = 2
  const ctx: any = {
    sleep: async () => {},
    live: () => true,
    clearSlot: async () => 0, // simulates full bag (canStow === false) leaving foreign item stuck in slot 0
    slotCount: () => 0,
    roomFor: (slot: any, name: string, stack: number) => (!slot ? stack : slot.name === name ? stack - slot.count : 0),
    unloadCursor: async () => {}
  }
  vm.runInNewContext(`${transformSync(fnCode, { loader: 'ts' }).code}\nthis.loadFurnace = loadFurnace;`, ctx)

  const makeSm = () => ({
    ctl: { aborted: false },
    bot: {
      clickWindow: async (slot: number, btn: number, mode: number) => {
        clicks.push([slot, btn, mode])
        if (slot === 0) inputItem = null
      }
    },
    mcData: {},
    furnace: {
      outputItem: () => null,
      fuelItem: () => null,
      inputItem: () => inputItem,
      takeOutput: async () => {},
      takeFuel: async () => {},
      takeInput: async () => {},
      count: () => bagCount,
      putFuel: async () => {},
      putInput: async () => {},
      inventoryStart: 3,
      inventoryEnd: 39
    },
    from: 'porkchop',
    into: 'cooked_porkchop',
    inputData: { id: 100, stackSize: 64 },
    fuelData: { id: 200, stackSize: 64 },
    chosen: { name: 'coal' },
    batch: 2,
    units: 1,
    loadedFuel: 0,
    backFuel: 0,
    salvaged: 0
  })

  // Case 1: foreign raw_iron stuck in slot 0 with full bag -> tossed via clickWindow(0) + clickWindow(-999), porkchop loads!
  const res = await ctx.loadFurnace(makeSm())
  assert.equal(res.target, 2, 'must clear stuck foreign input slot and load porkchop')
  assert.deepEqual(clicks, [[0, 0, 0], [-999, 0, 0]], 'must toss stuck foreign item out of slot 0')

  // Case 2: raw porkchop was eaten in transit (bagCount=0) -> clear diagnostic instead of «во входной слот не влезает»
  bagCount = 0
  await assert.rejects(ctx.loadFurnace(makeSm()), /нет porkchop в инвентаре/)
})

// ============================================================================
// W33-3 & W33-4 (P0 slot-3 WATCHDOG:cast + P1 slot-1 Zombie@y=-54):
//        deepCast rotates start direction, fights/rotates past close melee mob
//        at walked=0, and surfaces to relocate after 2 dry deep passes.
// ============================================================================

test('W33-3 & W33-4: deepCast fights close y=-54 zombie on walked=0 and surfaces after 2 dry passes', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'deepBad', 'deepCast')
  const calls: Array<{ method: string; params: any }> = []
  const inv: Record<string, number> = {
    iron_pickaxe: 1,
    cobblestone: 32,
    water_bucket: 1,
    flint_and_steel: 1
  }
  let zombieOnce = true
  let surfaced = 0
  const ctx: any = cjsContext({
    process: { env: {} },
    OW_HEAR: false,
    DEEP_Y: -54,
    strategyInterrupted: false,
    died: false,
    state: { pos: { x: 50, y: -54, z: -54 }, health: 20, inventory: inv },
    sit: { surface: false, armed: true, pickLeft: 200 },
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
    y: () => -54,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => false,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setHeardLava: () => {},
    setKnownWater: () => {},
    setSurfaceShaft: () => {},
    setWaterDeepFailAt: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    lavaBad: () => false,
    mobInTheWay: async (t: any) => !!(t && t.detail && /zombie/.test(String(t.detail.stopped || ''))),
    cavesFoes: () => null,
    recoverGuard: async () => {},
    sticks: async () => {},
    spares: async () => {},
    unclutter: async () => {},
    ensurePreNetherKit: async () => {},
    descend: async () => {},
    toSurface: async () => { surfaced++; return true },
    castForKit: async () => ({ status: 'done', detail: {} }),
    toShaftColumn: async () => {},
    craft: async () => true,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'tunnel' && zombieOnce) {
        zombieOnce = false
        return { status: 'done', detail: { walked: 0, dug: 0, stopped: 'zombie в 4.2 блоках впереди' } }
      }
      return { status: 'done', detail: { walked: 12, dug: 24, blocks: [] } }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.deepCast = deepCast;`, ctx)

  // Pass 1: zombie at walked=0 triggers fight + rotation; finishes dry (1/2) without surfacing yet
  await ctx.deepCast()
  assert.ok(calls.some(c => c.method === 'fight'), 'must fight close zombie when tunnel stopped at walked=0')
  assert.equal(surfaced, 0, 'first dry pass stays down to try next sector')

  // Pass 2: starts from a rotated direction and surfaces at end of 2nd dry pass to break 47m WATCHDOG:cast!
  const beforePass2Tunnels = calls.filter(c => c.method === 'tunnel').length
  await ctx.deepCast()
  const pass2FirstTunnel = calls.filter(c => c.method === 'tunnel')[beforePass2Tunnels]
  assert.notEqual(pass2FirstTunnel.params.direction, 'north', 'second deepCast pass must rotate initial direction')
  assert.equal(surfaced, 1, 'after 2 dry deepCast passes at y=-54, must surface to relocate to fresh sector')
})

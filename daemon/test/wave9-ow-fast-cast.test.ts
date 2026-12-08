'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'

import { runDeepLava } from '../src/campaign/deep-lava'
import { statementOf, declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W9-3a: Underground cast & approachCastLava surface FIRST before approaching overhead surface lava (Slot 1: 69m saved!)
// ============================================================================

test('W9-3a: cast stage surfaces FIRST from Y=-1 before approaching overhead surface lava at Y=69 (Slot 1 +24m)', async () => {
  const source = campaignTs()
  const casting = statementOf(source, "defStage('cast',") + '\n'
  const order: string[] = []
  const inventory: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 3 }
  const ctx: any = {
    process: { env: { ND_OW_KIT_LAVA: '1' } },
    OW_DEEP: false,
    NATURAL: false,
    naturalTried: 0,
    castRuns: 0,
    died: false,
    strategyInterrupted: false,
    state: { pos: { x: -79, y: -1, z: 173 }, health: 16, food: 12, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: false },
    known: { portal: null, lava: { x: -102, y: 69, z: 223 } },
    lavaSourceKnown: true,
    skyLavaSeen: null,
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    weakAndHungry: () => false,
    dayLavaStep: async () => false,
    getEmptySurfaceLavaSurveys: () => 0,
    recordEmptySurfaceLavaSurvey: () => 0,
    skyLavaLook: async () => false,
    lavaLookout: async () => {},
    lavaAtSeenRuins: async () => false,
    lootSeenStructures: async () => {},
    ensureFlint: async () => true,
    ensurePreNetherKit: async () => {},
    recoverGuard: async () => {},
    nightGuard: async () => {},
    unclutter: async () => {},
    walkAway: async () => {},
    approachCastLava: async () => false,
    deepBad: [],
    deepCast: async () => {},
    toSurface: async () => {
      order.push('toSurface')
      ctx.state.pos = { x: -79, y: 69, z: 173 }
      ctx.sit.surface = true
      return true
    },
    goToward: async () => {
      order.push(`goToward@y=${ctx.state.pos.y}`)
      ctx.state.pos = { x: -102, y: 69, z: 220 }
      return true
    },
    castForKit: async () => {
      order.push(`cast@y=${ctx.state.pos.y}`)
      ctx.known.portal = { x: -102, y: 69, z: 223 }
      return { status: 'done', detail: { built: true } }
    },
    act: async (method: string) => { order.push(method); return { status: 'done', detail: {} } },
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(casting, { loader: 'ts' }).code, ctx)
  await ctx.cast()

  assert.equal(order[0], 'toSurface', `must climb to surface BEFORE goToward/cast; order=${JSON.stringify(order)}`)
  assert.ok(order.includes('goToward@y=69'), `must approach lake on surface at y=69, not underground; order=${JSON.stringify(order)}`)
  assert.ok(order.includes('cast@y=69'), `must cast portal on surface at y=69; order=${JSON.stringify(order)}`)
  assert.equal(ctx.lavaBadSites.length, 0, 'must NOT blacklist valid surface lava pool')
})

test('W9-3a: approachCastLava surfaces FIRST when underground 39 blocks below surface lava pool (Slot 1)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'approachCastLava')
  const calls: string[] = []
  const ctx: any = {
    process: { env: { ND_OW_KIT_LAVA: '1' } },
    died: false,
    strategyInterrupted: false,
    state: { pos: { x: -102, y: 30, z: 222 } },
    sit: { surface: false, night: false },
    known: { lava: { x: -102, y: 69, z: 223 } },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    toSurface: async () => {
      calls.push('toSurface')
      ctx.state.pos = { x: -102, y: 69, z: 222 }
      ctx.sit.surface = true
      return true
    },
    act: async (method: string, params: any = {}) => {
      calls.push(`${method}:surface=${params.surface}`)
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(code + '\nthis.approachCastLava = approachCastLava', { loader: 'ts' }).code, cjsContext(ctx))
  const ok = await ctx.approachCastLava()
  assert.equal(ok, true)
  assert.deepEqual(calls, ['toSurface'], `must climb to surface instead of underground goto; calls=${JSON.stringify(calls)}`)
})

// ============================================================================
// W9-3b: wood stage surfaces even when firstPick=true (ND_OW_STARTER=1) underground (Slot 1 +36m)
// ============================================================================

test('W9-3b: wood stage calls toSurface when underground even with ND_OW_STARTER=1 (firstPick=true)', async () => {
  const source = campaignTs()
  const woodStage = statementOf(source, "defStage('wood',") + '\n'
  const calls: string[] = []
  const inventory: Record<string, number> = { cobblestone: 280, crafting_table: 1 }
  const ctx: any = {
    process: { env: { ND_OW_STARTER: '1' } },
    died: false,
    strategyInterrupted: false,
    woodRoofed: 0,
    woodEmptySearches: 0,
    LOGS: /_(log|stem)$/,
    state: { pos: { x: -84, y: 61, z: 222 }, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: false },
    known: { portal: null, lava: null },
    dim: () => 'overworld',
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    woodNow: () => 0,
    rodsNow: () => 0,
    owFastTrack: () => false,
    shieldOn: () => false,
    canWorkAtNight: () => false,
    planksFor: () => (inventory.oak_log > 0 ? 'oak_planks' : null),
    sense: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    walkAway: async () => { calls.push('walkAway') },
    sprintInlandForWood: async () => { calls.push('sprintInland') },
    toSurface: async () => {
      calls.push('toSurface')
      ctx.sit.surface = true
      ctx.state.pos.y = 66
      return true
    },
    craft: async (item: string) => {
      calls.push(`craft:${item}`)
      if (item === 'oak_planks') { inventory.oak_log -= 1; inventory.oak_planks = (inventory.oak_planks || 0) + 4 }
      if (item === 'wooden_pickaxe') { inventory.wooden_pickaxe = 1 }
      return true
    },
    sticks: async () => { inventory.stick = 4 },
    act: async (method: string) => {
      calls.push(method)
      if (method === 'mine') {
        if (!ctx.sit.surface) return { status: 'failed', error: 'не вижу any_log в радиусе 48' }
        inventory.oak_log = 2
        return { status: 'done', detail: { dug: 2 } }
      }
      return { status: 'done', detail: {} }
    },
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.wood = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(woodStage, { loader: 'ts' }).code, ctx)
  await ctx.wood()

  assert.ok(calls.includes('toSurface'), `firstPick underground with no visible logs must surface instead of looping explore; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.includes('explore'), false, `must surface before surface-strict explore; calls=${JSON.stringify(calls)}`)
  assert.equal(inventory.wooden_pickaxe, 1)
})

// ============================================================================
// W9-3c: dayLavaStep underground with >=2 empty surface surveys continues descending (Slot 3 +25m, 16m saved!)
// ============================================================================

test('W9-3c: dayLavaStep underground at Y=30 with >=2 empty surface surveys digs down instead of returning false to surface ScoutLava (Slot 3)', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'dayLavaActive', 'dayLavaStep')
  const calls: Array<{ method: string; params: any }> = []
  const inventory: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 3 }
  const ctx: any = {
    process: { env: { ND_OW_DAY_LAVA: '1' } },
    died: false,
    strategyInterrupted: false,
    state: { pos: { x: 183, y: 30, z: -259 }, inventory },
    sit: { surface: false, night: false },
    known: { portal: null, lava: null },
    dim: () => 'overworld',
    y: () => ctx.state.pos.y,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    getEmptySurfaceLavaSurveys: () => 2,
    sense: async () => {},
    readMemory: async () => {},
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'dig_down') ctx.state.pos.y -= params.depth
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(transformSync(code + '\nthis.dayLavaStep = dayLavaStep', { loader: 'ts' }).code, cjsContext(ctx))
  const handled = await ctx.dayLavaStep()
  assert.equal(handled, true, 'must handle step underground and NOT fall through to surface ScoutLava climb')
  assert.equal(calls.filter(c => c.method === 'dig_down').length, 1, `must continue descending from Y=30; calls=${JSON.stringify(calls)}`)
  assert.equal(ctx.state.pos.y, 22)
})

// ============================================================================
// W9-3d: runDeepLava tries all 4 cardinal directions on surface riverbank water (Slot 3 +27m)
// ============================================================================

test('W9-3d: runDeepLava on surface riverbank (Y=61) tries south after north+east hit water instead of aborting (Slot 3 +27m)', async () => {
  let time = 0
  let at = { x: 186, y: 61, z: -258 }
  let portal = false
  const dirsUsed: string[] = []
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => portal,
    water: () => true,
    prepare: async () => {},
    hear: false,
    act: async (method: string, params: any = {}) => {
      time += 1000
      if (method === 'observe') {
        const blocks = at.y <= 53 ? [{ name: 'lava', nearest: { x: at.x, y: at.y, z: at.z + 2 }, remembered: false }] : []
        return { status: 'done', detail: { blocks } }
      }
      if (method === 'dig_down') {
        dirsUsed.push(params.direction)
        if (params.direction === 'north' || params.direction === 'east') {
          return { status: 'done', detail: { stopped: `вода у ${at.x},${at.y + 1},${at.z - 1} — дальше не копаю` } }
        }
        at = { ...at, y: at.y - 8, z: at.z + 8 }
        return { status: 'done', detail: { steps: 8 } }
      }
      return { status: 'done', detail: {} }
    },
    cast: async () => { portal = true; return { status: 'done', detail: {} } }
  }

  const res = await runDeepLava(port, 120)
  assert.equal(res, 'портал подтверждён', `must turn south inland away from riverbank water instead of aborting; got ${res}`)
  assert.deepEqual(dirsUsed, ['north', 'east', 'south'])
})

// ============================================================================
// W9-3e: Underground cast repositions on 0-cast "не встал на" instead of looping 12x (Slot 3 +44m)
// ============================================================================

test('W9-3e: underground cast repositions via explore(surface:false) on 0-cast "не встал на" instead of repeating 12x (Slot 3 +44m)', async () => {
  const source = campaignTs()
  const casting = statementOf(source, "defStage('cast',") + '\n'
  const calls: Array<{ method: string; params: any }> = []
  let castCalls = 0
  const inventory: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 2 }
  const ctx: any = {
    process: { env: { ND_OW_KIT_LAVA: '1' } },
    OW_DEEP: false,
    NATURAL: false,
    naturalTried: 0,
    castRuns: 0,
    died: false,
    strategyInterrupted: false,
    state: { pos: { x: 216, y: -54, z: -397 }, health: 20, food: 20, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: false },
    known: { portal: null, lava: { x: 217, y: -55, z: -397 } },
    lavaSourceKnown: true,
    skyLavaSeen: null,
    lavaBadSites: [],
    castSiteFails: new Map(),
    castSiteFailAt: new Map(),
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    sense: async () => {},
    refresh: async () => {},
    readMemory: async () => {},
    weakAndHungry: () => false,
    dayLavaStep: async () => false,
    getEmptySurfaceLavaSurveys: () => 0,
    recordEmptySurfaceLavaSurvey: () => 0,
    skyLavaLook: async () => false,
    lavaLookout: async () => {},
    lavaAtSeenRuins: async () => false,
    lootSeenStructures: async () => {},
    ensureFlint: async () => true,
    ensurePreNetherKit: async () => {},
    recoverGuard: async () => {},
    nightGuard: async () => {},
    unclutter: async () => {},
    toSurface: async () => true,
    goToward: async () => true,
    walkAway: async () => { calls.push({ method: 'walkAway', params: {} }) },
    approachCastLava: async () => false,
    deepBad: [],
    deepCast: async () => {},
    castForKit: async () => {
      castCalls++
      if (castCalls === 1) {
        return { status: 'done', detail: { built: false, cast: [], stopped: 'клетка 222,-53,-392: не встал на 222,-53,-391' } }
      }
      ctx.known.portal = { x: 222, y: -54, z: -392 }
      return { status: 'done', detail: { built: true } }
    },
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'tunnel' || method === 'explore') ctx.state.pos.x = 218
      return { status: 'done', detail: {} }
    },
    log: () => {},
    defStage: (_n: string, _needed: any, run: any) => { ctx.cast = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(casting, { loader: 'ts' }).code, ctx)
  await ctx.cast()

  assert.equal(castCalls, 2, `should reposition and succeed on 2nd cast call instead of looping; castCalls=${castCalls}`)
  assert.ok(calls.some(c => c.method === 'tunnel' && c.params.length === 6),
    `must shift underground y<=-40 shore viewpoint via safe lateral tunnel; calls=${JSON.stringify(calls)}`)
  assert.ok(ctx.known.portal !== null)
})

'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'

import { runDeepLava } from '../src/campaign/deep-lava'
import { botInLavaOrBurning, descend, lavaNearPillarDrop, quenchLava } from '../src/cast/walk'
import { declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W12-2a: Slot 1 hp=1, food=0 passive-mob hunt deadlock + ND_OW_PREP_NEAR starving relocation
// ============================================================================

test('W12-2a: foodRun passes retreatAtHealth=0 for harmless passive prey at hp=1, food=0 and eats raw meat when starving', async () => {
  const source = campaignTs()
  const body = source.slice(source.indexOf('async function foodRun ('), source.indexOf('async function quickHunt ('))
  const calls: Array<{ method: string; params?: any }> = []
  let now = 0
  const inv: Record<string, number> = {}
  const ctx: any = {
    process: { env: { ND_OW_PREP_NEAR: '1' } },
    OW_DEEP: false,
    FOOD_CAP_MS: 180000,
    foodSpentMs: 0,
    huntWool: false,
    wantBeds: 1,
    died: false,
    known: { portal: { x: 0, y: 64, z: 0 } },
    FOOD: /^cooked_/,
    RAW: /^(beef|mutton|porkchop|chicken|rabbit)$/,
    state: { health: 1, food: 0, pos: { x: 2, y: 65, z: 36 }, inventory: inv },
    sit: { surface: true, night: false, dusk: false, foes: 0 },
    gameClock: { now: () => now },
    dim: () => 'overworld',
    y: () => 65,
    have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    foodShort: () => Math.max(0, 8 - (inv.cooked_beef || 0) - (inv.beef || 0)),
    entrySupplies: () => false,
    weakAndHungry: () => true,
    netherFoodHave: () => 0,
    netherFoodNeed: () => 3,
    nightWork: () => false,
    sense: async () => {},
    refresh: async () => {},
    cook: async () => { calls.push({ method: 'cook' }) }, // no furnace/cobble -> leaves raw beef uncooked
    makeBed: async () => {},
    toSurface: async () => true,
    unclutter: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    walkAway: async () => ({ status: 'done' }),
    log: () => {},
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      now += 1000
      if (method === 'observe') return { status: 'done', detail: { entities: [{ name: 'cow', dist: 4, pos: { x: 6, y: 65, z: 36 } }] } }
      if (method === 'fight') {
        inv.beef = (inv.beef || 0) + 2
        return { status: 'done', detail: { kills: ['cow'], swings: 2 } }
      }
      if (method === 'eat') {
        inv.beef = Math.max(0, (inv.beef || 0) - 1)
        ctx.state.food = 18
        ctx.state.health = 14
        now += 120001
        return { status: 'done', detail: { spent: 1 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  vm.runInNewContext(body, cjsContext(ctx))
  await ctx.foodRun()

  const fightCall = calls.find(c => c.method === 'fight')
  assert.ok(fightCall, `expected fight against cow at hp=1; calls=${JSON.stringify(calls)}`)
  assert.equal(fightCall.params.target, 'cow')
  assert.equal(fightCall.params.retreatAtHealth, 0, 'passive prey with 0 hostiles must use retreatAtHealth=0 so hp=1 still swings!')
  assert.ok(calls.some(c => c.method === 'eat'), 'starving bot with raw beef and no furnace must eat immediately to recover')
})

test('W12-2a: foodRun relocates 64 bl. inland when starving even under ND_OW_PREP_NEAR=1 + known.portal (breaks 37m deadlock)', async () => {
  const source = campaignTs()
  const body = source.slice(source.indexOf('async function foodRun ('), source.indexOf('async function quickHunt ('))
  const runCase = async (hp: number, food: number, starving: boolean, blockFirstWalk = false) => {
    const walks: number[] = []
    let now = 0
    const ctx: any = {
      process: { env: { ND_OW_PREP_NEAR: '1' } },
      OW_DEEP: false,
      FOOD_CAP_MS: 180000,
      foodSpentMs: 0,
      huntWool: false,
      wantBeds: 0,
      died: false,
      known: { portal: { x: 0, y: 64, z: 0 } },
      FOOD: /^cooked_/,
      RAW: /^beef$/,
      state: { health: hp, food, pos: { x: 120, y: 63, z: 8 }, inventory: {} },
      sit: { surface: true, night: false, dusk: false, foes: 0 },
      gameClock: { now: () => now },
      dim: () => 'overworld',
      y: () => 63,
      have: () => 0,
      foodShort: () => 8,
      entrySupplies: () => false,
      weakAndHungry: () => starving,
      netherFoodHave: () => 0,
      netherFoodNeed: () => 3,
      nightWork: () => false,
      sense: async () => {},
      refresh: async () => {},
      cook: async () => {},
      makeBed: async () => {},
      toSurface: async () => true,
      unclutter: async () => {},
      nightGuard: async () => {},
      recoverGuard: async () => {},
      walkAway: async (dist: number) => {
        walks.push(dist)
        if (blockFirstWalk && walks.length === 1) return { status: 'failed' }
        now += 120001
        return { status: 'done' }
      },
      log: () => {},
      act: async (method: string) => {
        now += 1000
        if (method === 'observe') return { status: 'done', detail: { entities: [] } }
        return { status: 'done', detail: {} }
      }
    }
    vm.runInNewContext(body, cjsContext(ctx))
    await ctx.foodRun()
    return walks
  }

  // Healthy bot near lit portal stays put (preserves ND_OW_PREP_NEAR).
  assert.deepEqual(await runCase(20, 16, false), [], 'healthy bot near lit portal should not wander away')
  // Starving bot at hp=1, food=0 MUST relocate 64 bl. inland instead of spinning 7200 lines in place!
  assert.deepEqual(await runCase(1, 0, true), [64], 'starving bot must relocate 64 bl. inland when 0 prey visible')
  // If first 64 bl. walk is blocked, retry 48 bl. in opposite heading!
  assert.deepEqual(await runCase(1, 0, true, true), [64, 48], 'starving bot must retry 48 bl. when first walkAway fails')
})

// ============================================================================
// W12-2b: Slot 4 deep-lava.ts 16x16 closed square fix + night.ts no climb from Y=-54
// ============================================================================

test('W12-2b: runDeepLava continues STRAIGHT across 16-block deepslate timeouts until straightRun >= 64 (no 16x16 closed square!)', async () => {
  let time = 0
  let at = { x: 151, y: -54, z: -118 }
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
        const blocks = dirsUsed.length >= 5 ? [{ name: 'lava', nearest: { x: at.x + 2, y: -55, z: at.z }, remembered: false }] : []
        return { status: 'done', detail: { blocks } }
      }
      if (method === 'tunnel') {
        dirsUsed.push(params.direction)
        const v: Record<string, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }
        const [dx, dz] = v[params.direction] || [0, 0]
        at = { x: at.x + dx * 16, y: -54, z: at.z + dz * 16 }
        return {
          status: 'done',
          detail: { walked: 16, dug: 32, stopped: 'время вышло на 16-м блоке из 24 — позови ещё раз, продолжу отсюда' }
        }
      }
      return { status: 'done', detail: {} }
    },
    cast: async () => { portal = true; return { status: 'done', detail: {} } }
  }

  const res = await runDeepLava(port, 600)
  assert.equal(res, 'портал подтверждён')
  assert.deepEqual(dirsUsed.slice(0, 5), ['north', 'north', 'north', 'north', 'east'],
    `must continue straight north for 4x16=64 bl. before turning east (not N->E->S->W 16x16 square!); got ${JSON.stringify(dirsUsed)}`)
})

test('W12-2b: loopNight at Y=-54 with full portal kit & !skyLavaSeen does NOT climb up for ND_OW_NIGHT_LOOK; stays deep for DeepLavaPortal', async () => {
  const source = campaignTs()
  const loopNightCode = declarationsOf(source, 'tryNightSurface', 'loopNight')
  const calls: string[] = []
  let deepCalled = false
  const inv: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, stone_pickaxe: 2 }
  const ctx: any = {
    process: { env: { ND_OW_NIGHT_KIT: '1', ND_OW_NIGHT_LOOK: '1', ND_OW_DEEP_LAVA: '1', ND_OW_NIGHT_TRIP: '0' } },
    died: false,
    nightHeld: false,
    nightIronEmpty: 0,
    nightKitEmpty: 0,
    nightLooked: new Set(),
    nightSurfaceStall: null,
    nightWorkEnabled: false,
    lavaSourceKnown: false,
    skyLavaSeen: null,
    knownWater: null,
    state: { pos: { x: 153, y: -54, z: -118 }, health: 20, food: 20, inventory: inv, playPolicy: { mode: 'speedrun' } },
    sit: { surface: false, night: true, dusk: false, inWater: false, foes: 0 },
    known: { portal: null, lava: null },
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    lighter: () => 1,
    portalBuckets: () => 1,
    todNow: () => 14000,
    nightHold: () => true,
    near3: () => false,
    nearEmptySkySurvey: () => false,
    setNightHeld: (v: boolean) => { ctx.nightHeld = v },
    setStage: () => {},
    setNightTrip: () => {},
    setSkyLookAt: () => {},
    setSkyLavaSeen: () => {},
    setLavaSourceKnown: () => {},
    sense: async () => {},
    refresh: async () => {},
    toSurface: async () => { calls.push('toSurface'); return true },
    lavaLookout: async () => { calls.push('lavaLookout') },
    act: async (m: string) => { calls.push(m); return { status: 'done', detail: {} } },
    log: () => {},
    require: (id: string) => {
      if (id.includes('deep-lava')) return { runDeepLava: async () => { deepCalled = true; ctx.known.portal = { x: 153, y: -54, z: -118 }; return 'портал подтверждён' } }
      if (id.includes('kit')) return { spares: async () => {} }
      if (id.includes('portal-kit')) return { castForKit: async () => ({ status: 'done', detail: {} }) }
      if (id.includes('state')) return { strategyInterrupted: false }
      if (id.includes('observe')) return { readMemory: async () => {} }
      return {}
    }
  }
  vm.runInNewContext(transformSync(loopNightCode + '\nthis.loopNight = loopNight', { loader: 'ts' }).code, cjsContext(withSetters(ctx)))
  const flow = await ctx.loopNight({ lastProgressAt: 0 })

  assert.equal(flow, 'continue')
  assert.equal(calls.includes('toSurface'), false, `must NEVER climb 120 blocks up from Y=-54 at night; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.includes('lavaLookout'), false)
  assert.equal(deepCalled, true, 'must stay deep and execute runDeepLava at night')
})

// ============================================================================
// W12-2c: Slot 2 deep-cast 8/10 obsidian pillar lava safety & quenchLava
// ============================================================================

function makeCastBot (opts: {
  pos?: Vec3
  dim?: string
  inLava?: boolean
  onFire?: boolean
  blocks?: Record<string, { name: string; boundingBox?: string }>
  waterBuckets?: number
}) {
  const pos = opts.pos ?? new Vec3(87.5, -50, -70.5)
  const blocks = opts.blocks ?? {}
  let waterBuckets = opts.waterBuckets ?? 1
  const events: string[] = []
  const bot: any = {
    game: { dimension: opts.dim ?? 'overworld' },
    entity: {
      position: pos,
      height: 1.8,
      isInLava: !!opts.inLava,
      metadata: [opts.onFire ? 0x01 : 0]
    },
    heldItem: null,
    inventory: {
      items: () => (waterBuckets > 0 ? [{ name: 'water_bucket', count: waterBuckets }] : [])
    },
    blockAt: (p: Vec3) => {
      const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
      const entry = blocks[k]
      if (entry) return { position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), name: entry.name, boundingBox: entry.boundingBox ?? (entry.name === 'air' || /lava|water/.test(entry.name) ? 'empty' : 'block'), shapes: [[0, 0, 0, 1, 1, 1]] }
      return { position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), name: 'air', boundingBox: 'empty', shapes: [] }
    },
    world: { raycast: () => null },
    equip: async (item: any) => { bot.heldItem = item; events.push(`equip:${item.name}`) },
    lookAt: async (pt: Vec3) => { events.push(`look:${pt.x.toFixed(1)},${pt.y.toFixed(1)},${pt.z.toFixed(1)}`) },
    activateItem: () => {
      events.push('activateItem')
      if (bot.heldItem?.name === 'water_bucket' && waterBuckets > 0) waterBuckets--
    },
    dig: async (b: any) => { events.push(`dig:${b.position.x},${b.position.y},${b.position.z}`) },
    setControlState: () => {},
    clearControlStates: () => {}
  }
  return { bot, events, getWater: () => waterBuckets }
}

test('W12-2c: quenchLava places water_bucket on pillar floor when inLava in Overworld (even after DAMAGE abort) and skips Nether', async () => {
  const { bot, events, getWater } = makeCastBot({
    inLava: true,
    blocks: {
      '87,-51,-71': { name: 'cobblestone', boundingBox: 'block' },
      '87,-50,-71': { name: 'lava', boundingBox: 'empty' }
    }
  })
  assert.equal(botInLavaOrBurning(bot), true)
  const report: any = {}
  const ok = await quenchLava(bot, report)
  assert.equal(ok, true, `quenchLava must activate water_bucket when inLava; events=${JSON.stringify(events)}`)
  assert.equal(getWater(), 0)
  assert.equal(report.quenched, 1)
  assert.ok(events.includes('equip:water_bucket'))
  assert.ok(events.includes('activateItem'))

  const nether = makeCastBot({ dim: 'the_nether', inLava: true, blocks: { '87,-51,-71': { name: 'netherrack', boundingBox: 'block' } } })
  assert.equal(await quenchLava(nether.bot, {}), false, 'must NOT waste water_bucket in the_nether')
  assert.equal(nether.getWater(), 1)
})

test('W12-2c: descend refuses to dig pillar out from under bot into adjacent poured lava and quenches first (Slot 2 87,-50,-71)', async () => {
  const { bot, events } = makeCastBot({
    inLava: false,
    blocks: {
      '87,-51,-71': { name: 'cobblestone', boundingBox: 'block' },
      '86,-50,-71': { name: 'lava', boundingBox: 'empty' }, // adjacent poured lava right next to pillar!
      '87,-52,-71': { name: 'cobblestone', boundingBox: 'block' }
    }
  })
  assert.equal(lavaNearPillarDrop(bot, new Vec3(87, -50, -71)), true)
  const report: any = { dug: 0 }
  const ok = await descend(bot, { aborted: false }, -53, report)
  assert.equal(ok, false, 'descend must refuse to dig pillar while lava remains adjacent to feet/drop cell')
  assert.equal(report.dug, 0, 'must NOT dig the pillar block out from under the bot into lava')
  assert.ok(events.includes('activateItem'), `must attempt water_bucket quench before refusing; events=${JSON.stringify(events)}`)
})

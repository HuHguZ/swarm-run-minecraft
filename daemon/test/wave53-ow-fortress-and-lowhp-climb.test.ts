'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'
import { cjsContext } from './cjs-context'
import { bodySource, declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'

// ============================================================================
// W53-1: fortress/look.ts highLook caps default height to <=14 (survivable),
//        keeps sneak locked across glance + pillar dig-down, and defers
//        multi-tick recognizeFar (predictGoldAsync) until safely back on ground!
//        (w52-l3-fullrun slot-2@119m fell from a high place during predictGoldAsync)
// ============================================================================

test('W53-1: highLook caps default tower to 14, holds sneak through glance & descent, and defers recognizeFar until back on ground', async () => {
  const file = path.resolve(__dirname, '../src/fortress.ts')
  const native = createRequire(file)
  const events: string[] = []
  let sneakHeld = false
  let towerReqUp = 0
  let predictY = -1
  let predictCalled = 0

  const bot: any = {
    game: { dimension: 'the_nether' },
    health: 20,
    food: 20,
    entities: {},
    entity: { position: new Vec3(10.5, 47, 10.5), onGround: true },
    inventory: {
      slots: { 8: { name: 'golden_boots' } },
      items: () => [{ name: 'netherrack', count: 64 }]
    },
    clearControlStates: () => { events.push('clear') },
    setControlState: (k: string, v: boolean) => {
      if (k === 'sneak') { sneakHeld = v; events.push(`sneak:${v}`) }
    },
    blockAt: (p: any) => {
      const q = p.floored()
      // Solid pillar under feet when y > 47, solid floor at y=46, air above
      const solid = q.y <= 46 || (q.x === 10 && q.z === 10 && q.y < Math.floor(bot.entity.position.y))
      return { name: solid ? 'netherrack' : 'air', position: q, boundingBox: solid ? 'block' : 'empty' }
    },
    dig: async () => {
      assert.equal(sneakHeld, true, 'sneak must stay held while digging down pillar')
      bot.entity.position = bot.entity.position.offset(0, -1, 0)
    }
  }

  const req = (name: string) => {
    if (name === './movement' || name === '../movement') return { ...native(name), sleep: async () => {} }
    if (name === './perception/senses' || name === '../perception/senses') return { heard: () => [] }
    if (name === './perception/eyes' || name === '../perception/eyes') return { entities: () => [] }
    if (name === './build' || name === '../build') {
      return {
        towerUp: async (_b: any, _c: any, n: number) => {
          towerReqUp = n
          bot.entity.position = bot.entity.position.offset(0, n, 0)
          sneakHeld = false // simulates real towerUp finally releasing sneak!
          return { ok: true, placed: n }
        }
      }
    }
    if (name === './bastion/predict-gold' || name === '../bastion/predict-gold') {
      return {
        predictGoldAsync: async (b: any) => {
          predictCalled++
          predictY = Math.floor(b.entity.position.y)
          assert.equal(sneakHeld, true, 'recognizeFar must hold sneak during predictGoldAsync')
          return { start: { all: ['treasure|0|10,47,10'] }, basalt: 0, chests: 1 }
        }
      }
    }
    return native(name)
  }

  const context: any = {
    module: { exports: {} },
    require: req,
    console: { log () {} },
    process: { env: {} }
  }
  vm.runInNewContext(
    transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code + '\n' +
    'module.exports.testHighLook = highLook; module.exports.testRememberBastion = rememberBastion; module.exports.testRecognizeFar = recognizeFar;',
    cjsContext(context)
  )
  const jState: any = { places: {} }
  const session: any = {
    bot,
    mcData: {},
    journal: { state: jState, patch: (fn: any) => fn(jState), append: () => {} }
  }
  const ctl = { aborted: false }
  const glance = async () => {
    assert.equal(sneakHeld, true, 'sneak must be held during top-of-pillar glance')
    assert.equal(bot._ndOnHighTower, true, '_ndOnHighTower must be true during top-of-pillar glance')
    const b = { seen: 20, nearest: { x: 50, y: 60, z: 50 }, dist: 45, bearing: 'south-east' }
    await context.module.exports.testRememberBastion(session, b, ctl)
    assert.equal(predictCalled, 0, 'predictGoldAsync must NOT run while perched on top of 1x1 pillar!')
    assert.ok(jState.places['бастион (ад)'], 'bastion coords must be saved immediately on top of pillar')
    return { seen: 0, bastion: b }
  }

  const res = await context.module.exports.testHighLook(session, ctl, glance)
  assert.ok(towerReqUp <= 14, `default highLook height must be <=14 (survivable), got ${towerReqUp}`)
  assert.equal(res.up, 14)
  assert.equal(predictCalled, 1, 'deferred recognizeFar must run after descending safely to ground')
  assert.equal(predictY, 47, `recognizeFar must run at ground y=47, ran at y=${predictY}`)
  assert.deepEqual(jState.places['бастион (ад)'].starts, ['treasure|0|10,47,10'])
  assert.equal(sneakHeld, false, 'sneak must be cleanly released after highLook & recognizeFar')

  // Airborne guard: recognizeFar refuses when onGround === false
  bot.entity.onGround = false
  const airStarts = await context.module.exports.testRecognizeFar(session, ctl)
  assert.equal(airStarts, null)
  assert.equal(predictCalled, 1, 'recognizeFar must not run while airborne')
})

// ============================================================================
// W53-2: fortress/legs.ts narrowCliffRidge rejects walking off a 14-bl. narrow
//        ridge (>=2 sides drop >=14 blocks) while allowing a wide plateau.
// ============================================================================

test('W53-2: narrowCliffRidge detects >=14-bl. drops on >=2 sides and makes walkLeg fall back to bore', async () => {
  const file = path.resolve(__dirname, '../src/fortress.ts')
  const native = createRequire(file)
  const req = (name: string) => {
    if (name === './perception/eyes' || name === '../perception/eyes') return { seesNow: () => true }
    return native(name)
  }
  const context: any = { module: { exports: {} }, require: req, console: { log () {} }, process: { env: {} } }
  vm.runInNewContext(
    transformSync(bodySource(file), { loader: 'ts', format: 'cjs' }).code + '\n' +
    'module.exports.testNarrowCliffRidge = narrowCliffRidge; module.exports.testWalkLeg = walkLeg;',
    cjsContext(context)
  )

  // Narrow ridge at (0, 64, 0): east (x=1) and west (x=-1) drop 18 blocks of air
  const ridgeBot: any = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (p: any) => {
      const q = p.floored()
      const solid = (q.x === 0 && q.y <= 63) || q.y <= 44
      return { name: solid ? 'netherrack' : 'air', position: q, boundingBox: solid ? 'block' : 'empty' }
    }
  }
  assert.equal(context.module.exports.testNarrowCliffRidge(ridgeBot, 14), true)
  const w = await context.module.exports.testWalkLeg(ridgeBot, { aborted: false }, 16, 0, Infinity)
  assert.equal(w.ok, false)
  assert.match(String(w.error || ''), /узкий гребень над обрывом/)

  // Wide plateau with drop on only 1 side (east): allowed!
  const plateauBot: any = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (p: any) => {
      const q = p.floored()
      const solid = (q.x <= 0 && q.y <= 63) || q.y <= 44
      return { name: solid ? 'netherrack' : 'air', position: q, boundingBox: solid ? 'block' : 'empty' }
    }
  }
  assert.equal(context.module.exports.testNarrowCliffRidge(plateauBot, 14), false)
})

// ============================================================================
// W53-3: mining/shaft.ts shaftUp supports opt-in allowLowHp:true for starving
//        hp=1 rescue, while keeping default LOW_HEALTH stop & aborting on any
//        health drop or hostile in reach.
// ============================================================================

test('W127/s25: an emergency shaft leaves a narrow pit at daylight without building a tower', async t => {
  const { shaftUp } = require('../src/mining/shaft')
  const bot = {
    health: 1, entities: {}, game: { dimension: 'overworld' },
    entity: { position: new Vec3(182.5, 71, -1.5) },
    blockAt(p: Vec3) {
      // The sky is visible from the bottom. Only at Y74 can the bot walk out.
      return p.y >= 75 || (p.x === 182 && p.z === -2 && p.y >= 71)
        ? { name: 'air', boundingBox: 'empty' }
        : { name: 'stone', boundingBox: 'block' }
    }
  }
  t.mock.method(require('../src/build'), 'digUp', async () => {
    bot.entity.position = bot.entity.position.offset(0, 1, 0)
    return { dug: 1 }
  })
  const climb = (toY: number | null) => shaftUp({ bot, mcData: {} }, { aborted: false }, { length: 24, allowLowHp: true, toY })
  assert.equal((await climb(null)).to.y, 74)
  assert.equal((await climb(null)).climbed, 0)
  assert.equal((await climb(77)).to.y, 77)
})

test('W53-3: shaftUp blocks at hp=1 by default, climbs when allowLowHp:true, and stops immediately on damage', async () => {
  const { shaftUp } = require('../src/mining/shaft')
  const buildMod = require('../src/build')
  const origDigUp = buildMod.digUp
  let digCalls = 0
  let hurtOnStep = -1
  const bot: any = {
    health: 1,
    entities: {},
    entity: { position: new Vec3(400.5, -54, -171.5) },
    blockAt: () => ({ name: 'deepslate', boundingBox: 'block' })
  }
  buildMod.digUp = async () => {
    digCalls++
    bot.entity.position = bot.entity.position.offset(0, 1, 0)
    if (digCalls === hurtOnStep) bot.health = 0.5
    return { dug: 1 }
  }
  try {
    const session: any = { bot, mcData: {} }
    const ctl = { aborted: false }
    // Default (allowLowHp=false): refuses immediately at hp=1
    const r0 = await shaftUp(session, ctl, { length: 4, timeoutSeconds: 30 })
    assert.equal(r0.climbed, 0)
    assert.match(String(r0.stopped || ''), /подъём бросаю/)
    assert.equal(digCalls, 0)

    // Opt-in allowLowHp=true: climbs cleanly
    const r1 = await shaftUp(session, ctl, { length: 4, timeoutSeconds: 30, allowLowHp: true })
    assert.equal(r1.climbed, 4)
    assert.equal(r1.stopped, undefined)
    assert.equal(digCalls, 4)

    // Opt-in allowLowHp=true with damage on step 2: stops immediately!
    digCalls = 0
    hurtOnStep = 2
    bot.health = 2
    const r2 = await shaftUp(session, ctl, { length: 6, timeoutSeconds: 30, allowLowHp: true })
    assert.equal(r2.climbed, 2)
    assert.match(String(r2.stopped || ''), /после урона/)
  } finally {
    buildMod.digUp = origDigUp
  }
})

// ============================================================================
// W53-4: campaign/underground.ts toSurface rescues starving OW daytime hp=1
//        bot at y=-54 via sealed 1x1 tunnel up (allowLowHp:true), while still
//        refusing at night or without pickaxe/blocks (W35-2b contract).
// ============================================================================

test('W53-4: toSurface rescues starving OW daytime hp=1 bot from y=-54 with tunnel up allowLowHp:true', async () => {
  const source = campaignTs()
  const surfCode = declarationsOf(source, 'toSurface')
  const calls: Array<{ method: string; params: any }> = []
  const surfCtx: any = cjsContext({
    process: { env: {} },
    died: false,
    owStairNoProgress: '',
    handPillarCarry: false,
    owStairBlocked: null,
    surfaceZeroSpot: null,
    stairEntrance: null,
    state: { pos: { x: 400, y: -54, z: -171 }, health: 1, food: 0, inventory: { stone_pickaxe: 2, cobbled_deepslate: 64 } },
    sit: { surface: false, night: false, inWater: false },
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    y: () => surfCtx.state.pos.y,
    have: (q: any) => (typeof q === 'object' && q.test('stone_pickaxe') ? 2 : 0),
    fillerCount: () => 64,
    log: () => {},
    sense: async () => {},
    spares: async () => {},
    ensurePick: async () => true,
    shaftHome: async () => false,
    leaveWater: async () => {},
    parseDryLedge: () => null,
    isSurfaceZeroProgress: () => true,
    escapeSurfaceZeroProgress: async () => false,
    act: async (method: string, params: any = {}) => {
      calls.push({ method, params })
      if (method === 'surface') return { status: 'done', detail: { out: false, stopped: 'здоровья 1 — критически мало, дальше не лезу' } }
      if (method === 'tunnel' && params.direction === 'up' && params.allowLowHp === true) {
        surfCtx.state.pos.y += 24
        if (surfCtx.state.pos.y >= -6) surfCtx.sit.surface = true
        return { status: 'done', detail: { climbed: 24 } }
      }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(surfCode, { loader: 'ts' }).code}\nthis.toSurface = toSurface;`, surfCtx)

  const ok = await surfCtx.toSurface(3)
  assert.equal(ok, true, 'starving hp=1 daytime bot must climb out via sealed tunnel up allowLowHp:true')
  const upCalls = calls.filter(c => c.method === 'tunnel' && c.params.direction === 'up' && c.params.allowLowHp === true)
  assert.ok(upCalls.length >= 2, `expected repeated sealed tunnel up climbs, got ${upCalls.length}`)
  assert.equal(calls.some(c => c.method === 'goto'), false, 'must NOT walk sideways into dark cave at hp=1')

  // Night guard: at night must still refuse climbing into dark surface!
  calls.length = 0
  surfCtx.sit.surface = false
  surfCtx.sit.night = true
  surfCtx.state.pos.y = -54
  const okNight = await surfCtx.toSurface(2)
  assert.equal(okNight, false)
  assert.equal(calls.some(c => c.method === 'tunnel'), false, 'must NOT shaft-up at night on hp=1')
})

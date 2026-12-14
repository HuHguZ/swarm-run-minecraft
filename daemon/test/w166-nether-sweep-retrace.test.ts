'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { shouldBurrowInNether } from '../campaign/nether-trip'

test('W166-1: bastion sweep upgrades stale 16-ring plan on wide view, pushes outward R88->R160 pairs with openLegs/blindMax=3 in gold, and exits 3-stall portal loop to grid stripes', async () => {
  const sweepPath = require.resolve('../src/fortress/sweep')
  const src = declSource(sweepPath, 'sweep')

  let clockMs = 1000
  const walkOpts: any[] = []
  let ringHits = 0
  let stripeWalks = 0
  // Pre-seed a stale 16-ring plan created before chunks loaded (exact s1@18m bug)
  const staleWps = Array.from({ length: 16 }, (_, k) => ({ x: 56 * Math.cos(k), z: 56 * Math.sin(k) }))
  const saved: any = {
    bastionSearch: {
      world: 'the_nether',
      origin: { x: 1, z: 7 },
      region: [0, 0],
      done: [],
      wps: [{ x: 180, z: 48 }, { x: 320, z: 48 }],
      i: 0,
      rings: { wps: staleWps, i: 1 }
    }
  }
  const session: any = {
    bot: {
      entity: { position: new Vec3(10, 75, 16) },
      inventory: { slots: { 5: { name: 'golden_helmet' } }, items: () => [{ name: 'stone_pickaxe', count: 2 }] },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
    },
    journal: {
      state: saved,
      patch: (fn: (s: any) => void) => fn(saved)
    }
  }
  const ctx = cjsContext({
    session,
    ctl: { aborted: false },
    opts: {
      deadline: 500_000,
      glance: async () => ({ seen: 0, bastion: null }),
      legs: [],
      v: { seen: 0, bastion: null },
      want: 'bastion',
      high: true,
      rings: [56, 112],
      skipSites: []
    },
    gameClock: { now: () => clockMs },
    log () {},
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)],
    same: (a: any, b: any) => a && b && a[0] === b[0] && a[1] === b[1],
    stripesOf: () => [{ x: 180, z: 48 }, { x: 320, z: 48 }],
    bastionRegions: () => [],
    gridNextRegion: () => [0, 0],
    nextRegion: () => null,
    axisScoreOf: () => 1,
    openDirections: () => Array.from({ length: 8 }, (_, k) => ({ k, clear: 12 })),
    placeOf: () => null,
    PLACE: 'крепость (ад)',
    worlds: { worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
    climbWalk: async () => ({ ok: false }),
    highLook: async () => ({ up: 0, skipped: 'ok', seen: 0, bastion: false, v: { seen: 0, bastion: null } }),
    legTo: async () => ({ ok: false, covered: true }),
    notePassed: () => {},
    walkTo: async (_s: any, _c: any, to: any, o: any) => {
      clockMs += 5000
      if (saved.bastionSearch.rings.i < saved.bastionSearch.rings.wps.length) {
        ringHits++
        walkOpts.push({ to: { x: to.x, z: to.z }, openLegs: o.openLegs, blindMax: o.blindMax })
        // Bot stays stalled near portal (<48 bl. from origin)
        return { v: { seen: 0, bastion: null }, stopped: 'дороги нет' }
      }
      stripeWalks++
      ctx.ctl.aborted = true
      return { v: { seen: 0, bastion: null }, stopped: 'прервано' }
    },
    require: (p: string) => {
      if (p.endsWith('perception/chunks')) return { loadedRadius: () => 192 }
      if (p.endsWith('perception/senses')) return { pie: () => ({ byType: {} }) }
      if (p.endsWith('/grid') || p === './grid') return require('../src/fortress/grid')
      if (p.endsWith('take-gold-block')) return { goldWorn: () => true }
      if (p.endsWith('blaze/potions')) return { drinkable: () => false }
      return {}
    }
  })

  await vm.runInNewContext(`${src}\nsweep(session, ctl, opts)`, ctx)

  const upgraded = saved.bastionSearch.rings.wps
  assert.equal(upgraded.length, 8, 'stale 16-ring plan must upgrade to 8 wide-view waypoints once loadedRadius>=160')
  const r0 = Math.hypot(upgraded[0].x - 1, upgraded[0].z - 7)
  const r1 = Math.hypot(upgraded[1].x - 1, upgraded[1].z - 7)
  assert.ok(r0 >= 80 && r0 <= 95, `first waypoint must be inner R~88, got ${Math.round(r0)}`)
  assert.ok(r1 >= 150 && r1 <= 170, `second waypoint must immediately push outward to R~160 in same sector, got ${Math.round(r1)}`)
  assert.equal(walkOpts[0].openLegs, true, 'gold-armored bastion search must enable openLegs')
  assert.equal(walkOpts[0].blindMax, 3, 'gold-armored bastion search must allow blindMax=3')
  assert.equal(ringHits, 3, 'must stop orbiting portal after 3 consecutive near-origin stalled rings instead of burning all 8..16')
  assert.equal(stripeWalks, 1, 'after 3 near-origin stalled rings, sweep must transition straight into regional grid stripes')
})

test('W166-2: retraceHome rejects off-trail/cliff/crowd jumps and climbWalk(safeFall) clamps drop/parkour/sprint', async () => {
  const legsPath = require.resolve('../src/fortress/legs')
  const legsSrc = [
    declSource(legsPath, 'lavaCliffEdge'),
    declSource(legsPath, 'narrowCliffRidge'),
    declSource(legsPath, 'retraceHome'),
    declSource(legsPath, 'climbWalk')
  ].join('\n\n')

  const trail = Array.from({ length: 20 }, (_, i) => new Vec3(i, 73, 0))
  let climbCalls = 0
  let observedMv: any = null
  let observedLavaStrict: any = null
  let visibleEnts: any[] = []
  let cliffMode = false

  const mv: any = { maxDropDown: 4, allowParkour: true, allowSprinting: true }
  const bot: any = {
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(19.5, 73, 20.5), onGround: true },
    inventory: { items: () => [] },
    pathfinder: {
      thinkTimeout: 5000,
      movements: mv,
      setGoal () {}
    },
    blockAt: (p: any) => {
      if (!cliffMode) return { name: 'netherrack', boundingBox: 'block' }
      // Narrow ridge: solid only along z===0, empty air down 15 blocks on z=+-1
      if (p.z === 0 && p.y <= 72) return { name: 'netherrack', boundingBox: 'block' }
      return { name: 'air', boundingBox: 'empty' }
    }
  }
  const session: any = {
    bot,
    journal: { state: { places: { 'портал (ад)': { x: 0, y: 73, z: 0, dimension: 'the_nether' } } } }
  }
  const ctx = cjsContext({
    Vec3,
    gameClock: { now: () => 1000, setTimeout: (fn: any) => 1, clearTimeout () {} },
    worlds: { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
    log () {},
    gotoPath: async () => {
      climbCalls++
      observedMv = { maxDropDown: mv.maxDropDown, allowParkour: mv.allowParkour, allowSprinting: mv.allowSprinting }
      observedLavaStrict = bot._ndLavaStrict
      return { ok: true }
    },
    require: (id: string) => {
      if (id.includes('nether-no-giveup')) return { returnRoute: () => ({ steps: trail, cursor: trail.length - 1 }), clearReturnRoute () {} }
      if (id.includes('perception/eyes')) return { entities: () => visibleEnts, seesNow: () => true }
      if (id.includes('nether')) return { guarded: async (_s: any, _c: any, fn: any) => fn({ aborted: false, onAbort: [] }) }
      if (id.includes('movement')) return { stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }) }
      if (id.includes('mineflayer-pathfinder')) return { goals: { GoalBlock: class {}, GoalNear: class {} } }
      return require(id)
    }
  })
  const mod = vm.runInNewContext(`${legsSrc}; ({ retraceHome, climbWalk })`, ctx)
  const prevEnv = process.env.ND_BLZ_RETRACE
  process.env.ND_BLZ_RETRACE = '1'
  try {
    // Case A: off-trail (>12 bl. away from nearest trail footprint) -> refuses immediately, 0 climbWalk calls
    bot.entity.position = new Vec3(19.5, 73, 20.5)
    const rOff = await mod.retraceHome(session, { aborted: false }, { deadline: 60000, stopNear: 2 })
    assert.equal(rOff.ok, false)
    assert.match(String(rOff.why || ''), /слишком далеко/)
    assert.equal(climbCalls, 0)

    // Case B: on-trail, but standing on a narrow 15-bl. drop cliff ridge -> stops safely without climbWalk
    bot.entity.position = new Vec3(19.5, 73, 0.5)
    cliffMode = true
    const rCliff = await mod.retraceHome(session, { aborted: false }, { deadline: 60000, stopNear: 2 })
    assert.equal(rCliff.ok, false)
    assert.match(String(rCliff.why || ''), /обрыв/)
    assert.equal(climbCalls, 0)

    // Case C: on-trail flat ground, but 3 close hostiles visible -> stops safely without climbWalk
    cliffMode = false
    visibleEnts = [
      { seen: true, name: 'piglin', dist: 8 },
      { seen: true, name: 'piglin', dist: 10 },
      { seen: true, name: 'magma_cube', dist: 12 }
    ]
    const rCrowd = await mod.retraceHome(session, { aborted: false }, { deadline: 60000, stopNear: 2 })
    assert.equal(rCrowd.ok, false)
    assert.match(String(rCrowd.why || ''), /враги/)
    assert.equal(climbCalls, 0)

    // Case D: safe flat climbWalk({ safeFall: true }) clamps maxDropDown<=2, parkour=false, sprint=false, lavaStrict=true and restores after
    visibleEnts = []
    await mod.climbWalk(session, { aborted: false }, new Vec3(10, 72, 0), 60000, { safeFall: true })
    assert.equal(climbCalls, 1)
    assert.deepEqual(observedMv, { maxDropDown: 2, allowParkour: false, allowSprinting: false })
    assert.equal(observedLavaStrict, true)
    assert.deepEqual({ maxDropDown: mv.maxDropDown, allowParkour: mv.allowParkour, allowSprinting: mv.allowSprinting },
      { maxDropDown: 4, allowParkour: true, allowSprinting: true }, 'safeFall must restore original movement flags')
  } finally {
    if (prevEnv === undefined) delete process.env.ND_BLZ_RETRACE
    else process.env.ND_BLZ_RETRACE = prevEnv
  }
})

test('W166-3: ReturnHome uses covered tunnel at 38 bl. when hungry/0-food (s1), escapes fire first, skips retrace under 6 foes (s3), and blocks burrow on fire', async () => {
  // Part A: exact s1@56.6m — golden_helmet ON, 38 bl. from portal, hunger=6, 0 food, iron_pickaxe x1 -> covered nether_tunnel (NOT open goto!)
  const portal = { x: 1, y: 74, z: 7 }
  const st1: any = {
    health: 18,
    food: 6,
    dimension: 'the_nether',
    pos: { x: 37, y: 65, z: 15 },
    armor: { head: 'golden_helmet' },
    inventory: { iron_pickaxe: 1, netherrack: 200 }
  }
  const calls1: string[] = []
  const c1 = campaign(st1, { foes: 0, pickLeft: 79 }, (method) => {
    calls1.push(method)
    if (method === 'nether_tunnel') { st1.pos = { ...portal }; return { ok: true } }
    return {}
  })
  c1.known.netherPortal = portal
  assert.equal(await c1.goToward(portal, 4, 1, null, { home: true }), true)
  assert.equal(calls1[0], 'nether_tunnel', 'vulnerable hungry/0-food home return at 38 bl. must use covered nether_tunnel, not open goto')

  // Part B: exact s3@117.1m (0 picks, 6 foes) + s1@56.6m (onFire) in returnFromNether
  const st2: any = {
    health: 18,
    food: 16,
    onFire: true,
    dimension: 'the_nether',
    pos: { x: -9, y: 73, z: 19 },
    armor: { feet: 'golden_boots' },
    inventory: { netherrack: 100 }
  }
  const calls2: Array<{ method: string; params: any }> = []
  const c2 = campaign(st2, { foes: 6, onFire: true, pickLeft: 0 }, (method, params) => {
    calls2.push({ method, params })
    if (method === 'escape_fire') { st2.onFire = false; return { ok: true } }
    if (method === 'goto') { st2.pos = { ...portal }; return { ok: true } }
    if (method === 'portal') { st2.dimension = 'overworld'; return { ok: true } }
    return {}
  }, { env: { ND_BLZ_RETRACE: '1' } })
  c2.known.netherPortal = portal
  await c2.returnFromNether()
  const escIdx = calls2.findIndex(c => c.method === 'escape_fire')
  assert.ok(escIdx >= 0, 'burning walkHomeFromNether must call escape_fire before marching')
  assert.equal(calls2.some(c => c.method === 'fortress' && c.params?.mode === 'retrace'), false,
    'walkHomeFromNether must skip fortress retrace when foes >= 3')

  // Part C: shouldBurrowInNether rejects onFire
  const bur = shouldBurrowInNether({ onFire: true, threat: true, inventory: { netherrack: 64 }, pickSwings: 80 })
  assert.equal(bur.allow, false)
  assert.equal(bur.reason, 'in-fire')
})

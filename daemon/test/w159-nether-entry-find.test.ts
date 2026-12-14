'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import vm = require('node:vm')
import path = require('node:path')
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { declarationsOf, declSource } from './source-fixture'
import { campaignTs, withSetters, campaignRequire, campaignSocket, campaignVm, daemonReply, fakeDate } from './campaign-source'
import { withClockFixture } from './clock-fixture'

function campaign (state: Record<string, any>, situation: Record<string, any>, handle: (...args: any[]) => any = () => ({}), { logs = null as string[] | null, env = {} as Record<string, any>, clock = null as any } = {}) {
  const context = campaignVm(`
    module.exports = { act, refresh, readMemory, nextBastion, activeBastion, bState, known, executeStrategy,
      runStage: (name, ...args) => STAGES.find(s => s.name === name).run(...args),
      hooks: h => { if (h.spares) spares = h.spares; if (h.recoverGuard) recoverGuard = h.recoverGuard; },
      init: () => { state = testState; sit = testSituation; }
    }
  `, {
    socket: campaignSocket(daemonReply(state, situation, handle, null)),
    log: line => { if (logs) logs.push(String(line)) },
    require: name => path.basename(name) === 'barter-flow' ? { ...campaignRequire(name), enabled: () => env.ND_BARTER_FLOW === '1' } : undefined,
    argv: ['node', 'campaign.js'],
    env,
    date: clock ? fakeDate(clock) : Date,
    wrap: withClockFixture,
    globals: { testState: state, testSituation: situation },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  context.module.exports.init()
  return context.module.exports
}

// ---------------------------------------------------------------------------
// 1. W159-1 (w158 s3@109m): netherArrival observes BEFORE ne_burrow seals walls
// ---------------------------------------------------------------------------
test('W159-1: netherArrival runs observe BEFORE ne_burrow so exterior Piglins are detected even after sealing', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'netherArrival', 'arrivalThreat')
  const calls: string[] = []
  let burrowed = false
  const ctx: any = {
    process: { env: { ND_NE_GOLD_FIRST: '1', ND_NE_COVER: '1' } },
    died: false,
    state: { pos: { x: 41, y: 34, z: -19 }, health: 20, food: 18, dimension: 'the_nether', inventory: { cobblestone: 64 } },
    sit: { inLava: false, onFire: false, foes: 0 },
    dim: () => 'the_nether',
    goldOn: () => false,
    log: () => {},
    refresh: async () => {},
    shouldBurrowInNether: () => ({ allow: true, reason: 'ok', sealBlock: 'cobblestone' }),
    goldFirstStep: async () => { calls.push('goldFirstStep') },
    act: async (method: string, params: any = {}) => {
      calls.push(`${method}${params.look ? ':look' : ''}`)
      if (method === 'ne_burrow') { burrowed = true; return { status: 'done', detail: { how: 'проёмы вокруг закрыл' } } }
      if (method === 'observe') {
        // After ne_burrow seals the walls, honest LOS sees 0 mobs; only pre-burrow observe sees exterior Piglins!
        return { status: 'done', detail: { entities: burrowed ? [] : [{ name: 'piglin', dist: 14, pos: { x: 46, y: 36, z: -12 } }] } }
      }
      return { status: 'done', detail: { ok: true } }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.netherArrival = netherArrival', { loader: 'ts' }).code, c)

  await c.netherArrival()
  const obsIdx = calls.indexOf('observe')
  const burrowIdx = calls.indexOf('ne_burrow')
  const tunnelIdx = calls.indexOf('nether_tunnel')
  assert.ok(obsIdx >= 0 && burrowIdx >= 0 && obsIdx < burrowIdx, `observe must run before ne_burrow; calls=${JSON.stringify(calls)}`)
  assert.ok(tunnelIdx > burrowIdx, `must tunnel away from exterior Piglins detected pre-burrow; calls=${JSON.stringify(calls)}`)
})

// ---------------------------------------------------------------------------
// 2. W159-2 (w158 s3@110.5m): ne_gold_first never breaks out of ne_burrow open-air at 0 nuggets or near arrival foes
// ---------------------------------------------------------------------------
test('W159-2: ne_gold_first never runs open explore at 0 nuggets (even when eyes see 0 mobs inside ne_burrow) and remembers arrival foes from look:true', async () => {
  const goldFirstPath = require.resolve('../src/ne-gold-first')
  const eyesPath = require.resolve('../src/perception/eyes')
  const sensesPath = require.resolve('../src/perception/senses')
  const actionsPath = require.resolve('../src/actions')
  const tgbPath = require.resolve('../src/bastion/take-gold-block')
  const bmPath = require.resolve('../src/brute-memory')
  const sightPath = require.resolve('../src/sight')

  const saved = new Map<string, any>()
  for (const p of [goldFirstPath, eyesPath, sensesPath, actionsPath, tgbPath, bmPath, sightPath]) {
    saved.set(p, require.cache[p])
  }

  let exploreCalls = 0
  let seenDuringLook = true
  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    require.cache[eyesPath] = fakeModule(eyesPath, {
      entities: () => seenDuringLook ? [{ name: 'piglin', seen: true, dist: 12, pos: { x: 46, y: 35, z: -12 } }] : [],
      nearest: () => []
    })
    require.cache[sensesPath] = fakeModule(sensesPath, { heard: () => [] })
    require.cache[actionsPath] = fakeModule(actionsPath, {
      explore: async () => { exploreCalls++; return { found: false } }
    })
    require.cache[tgbPath] = fakeModule(tgbPath, {
      goldWorn: () => false,
      armGold: async () => false,
      makeIronPick: async () => false
    })
    require.cache[bmPath] = fakeModule(bmPath, { observe() {}, spots: () => [] })
    require.cache[sightPath] = fakeModule(sightPath, { visibleOf: () => [] })
    delete require.cache[goldFirstPath]

    const { Vec3 } = require('vec3')
    const { goldFirst } = require(goldFirstPath)

    // Case A: 0 nuggets, inside ne_burrow (eyes see 0 mobs) -> must NOT launch open explore!
    seenDuringLook = false
    const botA: any = {
      world: 'the_nether',
      game: { dimension: 'the_nether' },
      health: 20,
      entity: { position: new Vec3(41, 34, -19), eyeHeight: 1.62 },
      registry: { blocksByName: { nether_gold_ore: { id: 100 } } },
      inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] },
      blockAt: () => ({ name: 'cobblestone', boundingBox: 'block' })
    }
    const resA = await goldFirst({ bot: botA, journal: { append() {} } }, { aborted: false }, { timeoutSeconds: 60 })
    assert.equal(exploreCalls, 0, 'must NOT break out of ne_burrow to run open explore at 0 nuggets')
    assert.match(String(resA.stopped || ''), /золотой руды не видно/)

    // Case B: look:true saw a Piglin at 12 bl., then ne_burrow hid it (eyes see 0 mobs), bot has 20 nuggets (openAllowed=true)
    // -> arrivalFoesNear must STILL block open explore!
    seenDuringLook = true
    const botB: any = {
      world: 'the_nether',
      game: { dimension: 'the_nether' },
      health: 20,
      entity: { position: new Vec3(41, 34, -19), eyeHeight: 1.62 },
      registry: { blocksByName: { nether_gold_ore: { id: 100 } } },
      inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }, { name: 'gold_nugget', count: 20 }] },
      blockAt: () => ({ name: 'cobblestone', boundingBox: 'block' })
    }
    const lookRes = await goldFirst({ bot: botB, journal: { append() {} } }, { aborted: false }, { look: true, timeoutSeconds: 10 })
    assert.equal(lookRes.foes, 1, 'look:true must record arrival Piglin into mem.foes')
    seenDuringLook = false
    const resB = await goldFirst({ bot: botB, journal: { append() {} } }, { aborted: false }, { timeoutSeconds: 60 })
    assert.equal(exploreCalls, 0, 'remembered arrival Piglin must block open explore even at >=18 nuggets inside ne_burrow')
    assert.match(String(resB.stopped || ''), /стража рядом на прибытии/)
  } finally {
    for (const [p, entry] of saved) {
      if (entry) require.cache[p] = entry
      else delete require.cache[p]
    }
  }
})

// ---------------------------------------------------------------------------
// 3. W159-3 (w158 s4@137m): fortress sweep uses 8 wide-view grid-ordered ring points & caps rock breakouts at 1 per waypoint
// ---------------------------------------------------------------------------
test('W159-3: bastion sweep uses 8 wide-view ring points when loadedRadius>=160 and caps solid-rock breakouts at 1 per point', async () => {
  const src = declSource(require.resolve('../src/fortress/sweep'), 'sweep')
  const { Vec3 } = require('vec3')
  let clockMs = 1000
  let breakouts = 0
  let walkCalls = 0
  const saved: any = { places: {} }
  const session: any = {
    bot: {
      entity: { position: new Vec3(33, 52, 18) },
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
    log() {},
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)],
    same: (a: any, b: any) => a && b && a[0] === b[0] && a[1] === b[1],
    stripesOf: () => [{ x: 100, z: 100 }],
    bastionRegions: () => [],
    gridNextRegion: () => null,
    nextRegion: () => null,
    axisScoreOf: () => 1,
    openDirections: () => [{ k: 0, clear: 0 }, { k: 1, clear: 0 }, { k: 2, clear: 0 }, { k: 3, clear: 0 }],
    placeOf: () => null,
    PLACE: 'крепость (ад)',
    worlds: { worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
    climbWalk: async () => ({ ok: false }),
    highLook: async () => ({ up: 0, skipped: 'enclosed', seen: 0, bastion: false, v: { seen: 0, bastion: null } }),
    legTo: async () => {
      breakouts++
      // Simulate moving 8 blocks inside solid netherrack without reaching open air
      session.bot.entity.position = session.bot.entity.position.offset(8, 0, 0)
      return { ok: true, covered: true, view: { seen: 0, bastion: null } }
    },
    walkTo: async () => {
      walkCalls++
      clockMs += 10_000
      if (walkCalls >= 4) session.ctlStop = true
      return { v: { seen: 0, bastion: null }, stopped: '2 отрезка в толще' }
    },
    require: (p: string) => {
      if (p.endsWith('perception/chunks')) return { loadedRadius: () => 192 }
      if (p.endsWith('/grid') || p === './grid') return require('../src/fortress/grid')
      if (p.endsWith('nether')) return { bore: async () => ({ ok: false, moved: 0 }) }
      if (p.endsWith('blaze/potions')) return { drinkable: () => false }
      return {}
    }
  })

  // Stop after 2 ring waypoints so the test finishes in milliseconds
  ctx.highLook = async () => {
    if (saved.bastionSearch?.rings?.i >= 1) ctx.ctl.aborted = true
    return { up: 0, skipped: 'enclosed', seen: 0, bastion: false, v: { seen: 0, bastion: null } }
  }

  const res = await vm.runInNewContext(src + '\nsweep(session, ctl, opts)', ctx)
  assert.equal(res.plan.ringsOf, 8, `wide view (192 bl.) must build 8 ring waypoints (4×R88 + 4×R160), not 16; got ${res.plan.ringsOf}`)
  assert.equal(breakouts, 2, `solid-rock breakout must run at most 1× per ring point (2 points -> 2 breakouts), not loop endlessly; got ${breakouts}`)
  assert.equal(walkCalls, 2, `must advance to next ring point after 1 enclosed breakout instead of re-walking same blocked point; got ${walkCalls}`)
})

// ---------------------------------------------------------------------------
// 4. W159-4 (w158 s4@145m + w158-l25 s3@34m): FindFortress propagates strategyInterrupted & blindApproach defers on 3× brute TACTICAL
// ---------------------------------------------------------------------------
test('W159-4: FindFortress does not spin 6× on strategyInterrupted and bastion blindApproach defers after 3× stationary TACTICAL interrupts', async () => {
  // Part A: FindFortress propagates TACTICAL strategyInterrupted on the 1st call (no 6× 0ms spin)
  const stateFort: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    pos: { x: 35, y: 54, z: -20 },
    inventory: { stone_sword: 1, cooked_beef: 4, netherrack: 64 },
    armor: {},
    potions: {}
  }
  let fortCalls = 0
  let shelterCalls = 0
  const acFort = new AbortController()
  const cFort = campaign(stateFort, { pickLeft: 0, foes: 0 }, (method: string) => {
    if (method === 'recall') return { state: { places: { 'портал': { x: 0, y: 65, z: 0, dimension: 'overworld' } } } }
    if (method === 'fortress') {
      fortCalls++
      acFort.abort()
      return { status: 'interrupted', code: 'TACTICAL', by: { type: 'tactical' }, detail: { found: false } }
    }
    if (method === 'shelter') { shelterCalls++; return { status: 'failed', code: 'FAILED' } }
    return {}
  }, { env: { ND_EYES_NEED: '12', ND_SCOUT_HIGH: '1' } })
  cFort.hooks({ recoverGuard: async () => {}, spares: async () => {} })
  await cFort.readMemory()
  const fortRes = await cFort.executeStrategy({ skill: 'findFortress', strategy: 'FindFortress' }, acFort.signal)
  assert.equal(fortRes.outcome, 'INTERRUPTED', 'FindFortress must propagate strategyInterrupted cleanly to director')
  assert.equal(fortCalls, 1, `FindFortress must call fortress only once when interrupted, got ${fortCalls}`)
  assert.equal(shelterCalls, 0, 'FindFortress must not spin into pickless shelter calls after strategyInterrupted')

  // Part B: Bastion blindApproach interrupted 3× in place (Brute outside wall) defers bastion instead of calling bastion(breach:true)
  const stateBast: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    pos: { x: -78, y: 35, z: 2 },
    inventory: { stone_pickaxe: 3, iron_pickaxe: 1, stone_sword: 1, cooked_mutton: 10, netherrack: 64, crafting_table: 1, stick: 2 },
    armor: { feet: 'golden_boots' },
    potions: {}
  }
  const placesBast = {
    'портал': { x: 0, y: 65, z: 0, dimension: 'overworld' },
    'бастион (ад)': { x: -83, y: 79, z: 31, dimension: 'the_nether' }
  }
  let bastionRpcCalls = 0
  let tunnelRpcCalls = 0
  let curAc: AbortController | null = null
  const logsBast: string[] = []
  const cBast = campaign(stateBast, { pickLeft: 300, foes: 0 }, (method: string) => {
    if (method === 'recall') return { state: { places: placesBast } }
    if (method === 'nether_tunnel') {
      tunnelRpcCalls++
      curAc?.abort()
      return { status: 'interrupted', code: 'TACTICAL', by: { type: 'tactical' }, detail: { ok: false } }
    }
    if (method === 'bastion') {
      bastionRpcCalls++
      return { goldBlocksDug: 0, ingotsTraded: 0, stopped: 'ok' }
    }
    return {}
  }, { env: { ND_EYES_NEED: '12', ND_SEALED_BREACH: '1', ND_BARTER_FLOW: '1' }, logs: logsBast })
  cBast.hooks({ recoverGuard: async () => {}, spares: async () => {} })
  await cBast.readMemory()

  for (let attempt = 0; attempt < 3; attempt++) {
    curAc = new AbortController()
    await cBast.executeStrategy({ skill: 'bastion', strategy: 'BastionBarter' }, curAc.signal)
  }
  assert.equal(tunnelRpcCalls, 3, '3 blindApproach attempts must hit tactical nether_tunnel')
  assert.equal(bastionRpcCalls, 0, 'must NEVER breach into bastion right after 3× stationary tactical interrupts')
  assert.equal(cBast.activeBastion(), null, 'bastion must be deferred after 3× stationary tactical interrupts on approach')
})

'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W180-1: coverHere bails immediately on fire without FR at hp=10 (<=12) and on point-blank Piglin Brute at hp=8 (w179-l3 s4 & l25 s4)', async () => {
  const { Vec3 } = require('vec3')
  const coverPath = require.resolve('../src/nether-cover')
  const lavaPath = require.resolve('../src/tactics/lava-escape')
  const digPath = require.resolve('../src/endportal-descent')
  const saved = new Map<string, any>()
  for (const p of [coverPath, lavaPath, digPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    let places = 0
    let blockPlace = false
    require.cache[lavaPath] = fakeModule(lavaPath, { inLava: () => false })
    const origDig = require(digPath)
    require.cache[digPath] = fakeModule(digPath, {
      ...origDig,
      seen: () => ({ name: 'air', boundingBox: 'empty' }),
      placeAt: async () => { places++; return !blockPlace }
    })
    delete require.cache[coverPath]
    const NC = require(coverPath)

    // Case A: standing IN a live fire block without FR at hp=10 (<=12) -> MUST bail before placing!
    // (W195: dry air burn without fire block now seals walls so recentDryEscapeFire cannot leave bot unshielded.)
    const burningBot: any = {
      health: 10,
      entity: { position: new Vec3(50, 57, -181), onGround: true, isOnFire: true, effects: {}, metadata: [] },
      registry: { effectsByName: { fire_resistance: { id: 12 } } },
      entities: {},
      blockAt: (p: any) => (p.x === 50 && p.y === 57 && p.z === -181
        ? { name: 'fire', boundingBox: 'empty', position: p }
        : { name: 'air', boundingBox: 'empty', position: p })
    }
    const rFire = await NC.coverHere({ bot: burningBot }, { aborted: false }, {})
    assert.equal(rFire.ok, false)
    assert.equal(places, 0, 'must NOT place blocks in ne_burrow while standing in live fire block without FR at hp=10')
    assert.match(String(rFire.why || ''), /огне/)

    // Case B: Piglin Brute at 1.9 bl. with hp=8 blocks the 1st wall cell (w179-l25 s4@69m) -> MUST bail on 1st attempt with meleeTooClose!
    blockPlace = true
    const bruteBot: any = {
      health: 8,
      entity: { position: new Vec3(108, 81, 5), onGround: true, isOnFire: false, effects: {}, metadata: [] },
      registry: { effectsByName: { fire_resistance: { id: 12 } } },
      entities: {
        99: { id: 99, name: 'piglin_brute', isValid: true, position: new Vec3(109.9, 81, 5) }
      },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    }
    const rBrute = await NC.coverHere({ bot: bruteBot }, { aborted: false }, {})
    assert.equal(rBrute.ok, false)
    assert.equal(rBrute.meleeTooClose, true, 'must flag meleeTooClose when Brute blocks 1st wall cell at hp<=10')
    assert.ok(rBrute.danger, 'must flag danger on closeBlockBail')
    assert.equal(places, 1, 'must abort immediately after 1st blocked threat-wall attempt instead of looping all 9-18 cells')
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W180-2: coverHere places y+2 overhead lintel toward Wither Skeleton and aborts seal immediately on melee hit (w179-l25 s1@47.1m)', async () => {
  const { Vec3 } = require('vec3')
  const coverPath = require.resolve('../src/nether-cover')
  const lavaPath = require.resolve('../src/tactics/lava-escape')
  const digPath = require.resolve('../src/endportal-descent')
  const saved = new Map<string, any>()
  for (const p of [coverPath, lavaPath, digPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    const placedCoords: Array<{ x: number; y: number; z: number }> = []
    const witherBot: any = {
      health: 13,
      entity: { position: new Vec3(52.5, 57, 171.5), onGround: true, isOnFire: false, effects: {}, metadata: [] },
      registry: { effectsByName: { fire_resistance: { id: 12 } } },
      entities: {
        77: { id: 77, name: 'wither_skeleton', isValid: true, position: new Vec3(57.5, 57, 171.5) }
      },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    }
    require.cache[lavaPath] = fakeModule(lavaPath, { inLava: () => false })
    const origDig = require(digPath)
    require.cache[digPath] = fakeModule(digPath, {
      ...origDig,
      seen: (_b: any, q: any) => ({ name: 'air', boundingBox: 'empty', position: q }),
      placeAt: async (_b: any, q: any) => {
        placedCoords.push({ x: q.x, y: q.y, z: q.z })
        // After 2 blocks placed, Wither Skeleton lands a heavy hit (13 -> 9): seal MUST abort immediately!
        if (placedCoords.length === 2) witherBot.health = 9
        return true
      }
    })
    delete require.cache[coverPath]
    const NC = require(coverPath)

    const res = await NC.coverHere({ bot: witherBot }, { aborted: false }, {})
    assert.deepEqual(placedCoords[0], { x: 53, y: 59, z: 171 },
      `first block placed against Wither Skeleton (+X) MUST be y+2 lintel (53,59,171); got ${JSON.stringify(placedCoords[0])}`)
    assert.ok(placedCoords.length <= 3, `seal MUST abort immediately after melee hit drops HP 13->9 (not place all 18 cells!); placed=${placedCoords.length}`)
    assert.ok(res.danger, `must report danger when hit mid-seal; got ${JSON.stringify(res)}`)
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W180-3: fortress/spawner clears stale tour/deepest caches on throneless switch and ignores stale deepest >96 bl. away (w179-l25 s1@42..44m)', async () => {
  const { Vec3 } = require('vec3')
  const spawnerPath = require.resolve('../src/fortress/spawner')
  const lookPath = require.resolve('../src/fortress/look')
  const tourPath = require.resolve('../src/fortress/tour')
  const scoutPath = require.resolve('../src/fortress/scout')
  const legsPath = require.resolve('../src/fortress/legs')
  const eyesPath = require.resolve('../src/perception/eyes')
  const saved = new Map<string, any>()
  for (const p of [spawnerPath, lookPath, tourPath, scoutPath, legsPath, eyesPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    const origLook = require(lookPath)
    let fortPlace: any = { x: 0, y: 53, z: 150, world: 'the_nether', dimension: 'the_nether' }
    require.cache[lookPath] = fakeModule(lookPath, {
      ...origLook,
      placeOf: (_s: any, k: string) => (k === origLook.PLACE ? fortPlace : null),
      look: () => ({ seen: 5, seenList: [] })
    })
    require.cache[eyesPath] = fakeModule(eyesPath, { locate: () => [] })
    require.cache[tourPath] = fakeModule(tourPath, {
      tour: async () => ({ spawners: [], hops: new Array(12).fill({ ok: true }), deckSteps: 0, deckVisited: 0 })
    })
    require.cache[scoutPath] = fakeModule(scoutPath, {
      scout: async () => {
        fortPlace = { x: 180, y: 60, z: 170, world: 'the_nether', dimension: 'the_nether' }
        return { found: true, fortress: fortPlace }
      }
    })
    const legTargets: Array<{ x: number; z: number }> = []
    require.cache[legsPath] = fakeModule(legsPath, {
      legTo: async (_s: any, _ctl: any, tx: number, tz: number) => {
        legTargets.push({ x: tx, z: tz })
        return { ok: false, error: 'stop-test' }
      }
    })
    delete require.cache[spawnerPath]
    const SP = require(spawnerPath)

    const bot: any = {
      health: 20,
      world: 'the_nether',
      game: { dimension: 'the_nether' },
      entity: { position: new Vec3(0, 65, 162) },
      inventory: { items: () => [], slots: [] },
      findBlocks: () => [],
      blockAt: () => ({ name: 'nether_bricks', boundingBox: 'block' })
    }
    const session: any = {
      bot,
      mcData: { blocksByName: { spawner: { id: 52 }, nether_bricks: { id: 112 } } },
      journal: { read: () => ({ places: {} }), patch () {} },
      _ndThroneTours: { '0,0': { tours: 2, hops: 12, hints: 0, blazes: 0 } },
      _ndFortressDeepest: { world: 'the_nether', pos: new Vec3(0, 65, 162) },
      _ndTourVisited: { world: 'the_nether', points: [new Vec3(0, 65, 162)], views: [] },
      _ndFortressFrontier: { world: 'the_nether', bricks: new Set(['0,65,162']), blocked: new Map() }
    }

    // Call 1: hits 3rd throneless tour -> MUST abandon old fortress and clear ALL stale caches!
    const r1 = await SP.toSpawner(session, { aborted: false }, { deadline: Date.now() + 120000 })
    assert.ok(r1.throneless, 'must abandon throneless fortress')
    assert.equal(session._ndFortressDeepest, null, 'must clear _ndFortressDeepest on throneless switch')
    assert.equal(session._ndTourVisited, null, 'must clear _ndTourVisited on throneless switch')
    assert.equal(session._ndFortressFrontier, null, 'must clear _ndFortressFrontier on throneless switch')

    // Call 2: even if a stale deepest from old fortress existed (>96 bl. from new fortress at 180,60,170),
    // swLegs MUST walk toward the NEW fortress (x > 0), NOT stay at (0,65,162)!
    session._ndFortressDeepest = { world: 'the_nether', pos: new Vec3(0, 65, 162) }
    await SP.toSpawner(session, { aborted: false }, { deadline: Date.now() + 120000 })
    assert.ok(legTargets.length >= 1 && legTargets[0].x >= 20,
      `swLegs MUST march toward new fortress (180,170) and ignore stale deepest (0,162); got ${JSON.stringify(legTargets)}`)
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W180-4: loopNetherThreat skips no-FR blaze hijack when bastionSearchWanted=true, and flees after ne_burrow meleeTooClose (w179-l3 s1 & l25 s4)', async () => {
  const threatSrc = declSource(require.resolve('../campaign/loop/select'), 'loopNetherThreat')
  const calls: string[] = []
  let stageNetherCalled = 0
  let boxAndDownCalled = 0

  const ctx = cjsContext({
    state: { dimension: 'the_nether', health: 20, food: 18, pos: { x: -88, y: 74, z: 105 }, fireResistance: false, tactics: { active: true, action: 'BlockOff' } },
    sit: { inLava: false, onFire: false, foes: 2, armed: true, fight: { order: [{ name: 'blaze', dist: 12, ranged: true }] } },
    died: false,
    known: { fortress: { x: -85, y: 77, z: 91 }, netherPortal: { x: 0, y: 65, z: 0 } },
    memorySnapshot: { places: { 'спавнер блейзов': { x: -86, y: 75, z: 98 } } },
    blazeDugInAt: -Infinity,
    EYES_NEED: 12,
    FOOD: /bread|mutton/,
    gameClock: { now: () => 500000 },
    dim: () => 'the_nether',
    y: () => 74,
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('bread') ? 6 : 0),
    pearlsNow: () => 0,
    eyesWant: () => 12,
    rodsWanted: () => true,
    bastionPearlsPending: () => false,
    bastionSearchWanted: () => true,
    bastionSearchRuns: 1,
    bastionSearchSeconds: 149,
    fireResReady: () => false,
    fightReady: () => true,
    goldOn: () => true,
    inSealedBurrow: () => false,
    markSealedBurrow () {},
    shouldBurrowInNether: () => ({ allow: true, sealBlock: 'netherrack' }),
    sense: async () => {},
    stageRun: (name: string) => async () => { if (name === 'nether') stageNetherCalled++ },
    boxAndDown: async () => { boxAndDownCalled++; return false },
    act: async (method: string) => {
      calls.push(method)
      if (method === 'ne_burrow') return { status: 'done', detail: { ok: false, sealed: false, danger: true, meleeTooClose: true } }
      return { status: 'done', detail: {} }
    },
    require: (id: string) => id === '../stages/nether' ? { blazeFrPaused: () => false } : require(id)
  })
  vm.runInNewContext(`${threatSrc}; this.loopNetherThreat = loopNetherThreat`, ctx)

  // Case A (w179-l3 s1@105m): FR=0, pearls=0, bastionSearchWanted=true -> MUST NOT hijack into stageRun('nether')!
  await (ctx as any).loopNetherThreat({ netherThreatWaits: 1, threatHp0: 20, threatBurrowAt: 0 })
  assert.equal(stageNetherCalled, 0, 'with FR=0 and bastionSearchWanted=true, loopNetherThreat MUST NOT hijack into no-FR blaze fight!')

  // Case B (w179-l25 s4@69m): ne_burrow returned meleeTooClose -> MUST skip boxAndDown/fight and immediately flee!
  assert.equal(boxAndDownCalled, 0, 'after ne_burrow meleeTooClose, MUST NOT stall in boxAndDown')
  assert.ok(calls.includes('flee'), `after ne_burrow meleeTooClose, MUST flee immediately; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.includes('fight'), false, 'after ne_burrow meleeTooClose, MUST NOT fight')
})

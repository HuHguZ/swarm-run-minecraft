'use strict'
import { describe, it } from 'node:test'
import { navigationMode } from './fixtures/navigation'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import { Vec3 } from 'vec3'

// Wave 188 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W188-1: toSpawner() does NOT march 76 bl. backwards to stale entrance sb.fort when already on/at fortress deck (w187-l25 s1).
// 2. W188-2: spawner.ts + tour.ts do NOT falsely discard a live fortress as throneless on TACTICAL aborts or after seeing/hearing blazes; deckLong prefers upper decks.
// 3. W188-3: legs.ts + sweep.ts abort early at hp <= 12 when burning without Fire Resistance, but continue normally with Fire Resistance (w187-l25 s3).
// 4. W188-4: post-gold-ore Piglin anger window (_ndGoldAngerUntil) blocks open highLook tower & forces closedBore even with golden_boots worn (w187-l3 s2).

function withMockedModule<T> (relFromTest: string, mocks: Record<string, any>, run: (mod: any) => Promise<T> | T): Promise<T> {
  const targetId = require.resolve(relFromTest)
  const targetDir = path.dirname(targetId)
  const saved = new Map<string, any>()
  const touched: string[] = [targetId]
  saved.set(targetId, require.cache[targetId])
  for (const [spec, exportsObj] of Object.entries(mocks)) {
    const resolved = spec.startsWith('.') ? require.resolve(path.resolve(targetDir, spec)) : require.resolve(spec)
    if (!saved.has(resolved)) {
      saved.set(resolved, require.cache[resolved])
      touched.push(resolved)
    }
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj } as any
  }
  delete require.cache[targetId]
  const loaded = require(targetId)
  return Promise.resolve().then(() => run(loaded)).finally(() => {
    for (const id of touched) {
      const prev = saved.get(id)
      if (prev) require.cache[id] = prev
      else delete require.cache[id]
    }
  })
}

describe('Wave 188 Nether: fortress deck depth, throneless guard, burn-no-FR bail & post-gold-mine Piglin anger', () => {
  it('W188-1: toSpawner skips swLegs pullback when bot is already standing on fortress deck 76 bl. deep (w187-l25 s1)', async () => {
    let legToCalls = 0
    let tourStartPos: any = null
    const fortRec = { x: -19, y: 49, z: 64, dimension: 'the_nether' }

    await withMockedModule('../src/fortress/spawner', {
      '../game-clock': { now: () => 100000, setTimeout, clearTimeout },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      '../perception/eyes': { locate: () => [] },
      './look': {
        PLACE: 'крепость (ад)',
        SPAWNER_PLACE: 'спавнер блейзов',
        log: () => {},
        look: () => ({ seen: 18, seenList: [] }),
        rememberSpawner: () => {},
        placeOf: (_s: any, k: string) => (k === 'крепость (ад)' ? fortRec : null),
      },
      './legs': {
        legTo: async () => { legToCalls++; return { ok: true } },
        climbTo: async () => ({ ok: true }),
      },
      './tour': {
        tour: async (session: any) => {
          tourStartPos = session.bot.entity.position.clone()
          return { hops: [{ to: { x: 8, y: 58, z: 148 }, ok: true }], deckSteps: 12, explored: 3, peakBlazes: 0, heardBlazes: 0 }
        },
      },
      './sweep': { regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)] },
    }, async (spawnerMod) => {
      const deepPos = new Vec3(0.5, 57, 140.5)
      const bot: any = {
        entity: { position: deepPos },
        health: 20,
        blockAt: (p: any) => (p.y === 56 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        findBlocks: () => [],
        inventory: { items: () => [], slots: [] },
      }
      const session: any = {
        bot,
        mcData: { blocksByName: { nether_bricks: { id: 1 }, spawner: { id: 2 } } },
        journal: { state: { places: { 'крепость (ад)': fortRec } }, patch: () => {} },
      }
      const ctl: any = { aborted: false, onAbort: [] }

      await spawnerMod.toSpawner(session, ctl, { deadline: 300000, tunnel: true })

      assert.equal(legToCalls, 0, 'swLegs must NOT pull the bot backwards to (-19,49,64) when already on fortress deck at (0,57,140)')
      assert.ok(tourStartPos && Math.hypot(tourStartPos.x - 0.5, tourStartPos.z - 140.5) < 1, 'tour must start from the deep deck position')
      assert.ok(session._ndFortressDeepest && Math.hypot(session._ndFortressDeepest.pos.x - 0.5, session._ndFortressDeepest.pos.z - 140.5) < 1,
        'must preserve deep fortress position in _ndFortressDeepest')
    })
  })

  it('W188-2: spawner.ts prevents false throneless ban on TACTICAL aborts or seen/heard blazes, and deckLong favors upper deck', async () => {
    const fortRec = { x: 10, y: 55, z: 80, dimension: 'the_nether' }
    let patchedThroneless = 0

    const mkSession = () => ({
      bot: {
        entity: { position: new Vec3(10.5, 56, 80.5) },
        health: 20,
        blockAt: (p: any) => (p.y === 55 ? { name: 'nether_bricks', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
        findBlocks: () => [],
        inventory: { items: () => [], slots: [] },
      },
      mcData: { blocksByName: { nether_bricks: { id: 1 }, spawner: { id: 2 } } },
      journal: {
        state: { places: { 'крепость (ад)': fortRec } },
        patch: (fn: any) => { patchedThroneless++; fn({ places: { 'крепость (ад)': fortRec } }) },
      },
      _ndThroneTours: {} as any,
    })

    // Part A: 2 TACTICAL-aborted 28-hop tours must NOT jump acc.hops to >=40 and falsely ban the fortress
    let callIdx = 0
    await withMockedModule('../src/fortress/spawner', {
      '../game-clock': { now: () => 100000, setTimeout, clearTimeout },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      '../perception/eyes': { locate: () => [] },
      './look': {
        PLACE: 'крепость (ад)', SPAWNER_PLACE: 'спавнер блейзов', log: () => {},
        look: () => ({ seen: 10, seenList: [] }), rememberSpawner: () => {},
        placeOf: (_s: any, k: string) => (k === 'крепость (ад)' ? fortRec : null),
      },
      './legs': { legTo: async () => ({ ok: true }), climbTo: async () => ({ ok: true }) },
      './tour': {
        tour: async (_s: any, ctl: any) => {
          callIdx++
          ctl.aborted = true
          return { hops: Array.from({ length: 28 }, (_, i) => ({ to: { x: i, y: 55, z: 80 }, ok: true })), deckSteps: 4, peakBlazes: 0, heardBlazes: 0 }
        },
      },
      './sweep': { regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)] },
      './scout': { scout: async () => ({ found: false, stopped: 'stub' }) },
    }, async (spawnerMod) => {
      const sA = mkSession()
      await spawnerMod.toSpawner(sA, { aborted: false, onAbort: [] }, { deadline: 300000 })
      await spawnerMod.toSpawner(sA, { aborted: false, onAbort: [] }, { deadline: 300000 })
      assert.equal(callIdx, 2)
      assert.equal(patchedThroneless, 0, '2 TACTICAL-aborted tours must NOT hit 40-hop throneless ban')
      assert.ok((sA._ndThroneTours['0,0']?.hops || 0) <= 16, `aborted tours must cap hop credit, got ${sA._ndThroneTours['0,0']?.hops}`)
    })

    // Part B: 3 full non-aborted tours where a blaze was seen earlier (peakBlazes=1, even if blazes=undefined at final frame) must NOT ban fortress
    await withMockedModule('../src/fortress/spawner', {
      '../game-clock': { now: () => 100000, setTimeout, clearTimeout },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      '../perception/eyes': { locate: () => [] },
      './look': {
        PLACE: 'крепость (ад)', SPAWNER_PLACE: 'спавнер блейзов', log: () => {},
        look: () => ({ seen: 10, seenList: [] }), rememberSpawner: () => {},
        placeOf: (_s: any, k: string) => (k === 'крепость (ад)' ? fortRec : null),
      },
      './legs': { legTo: async () => ({ ok: true }), climbTo: async () => ({ ok: true }) },
      './tour': {
        tour: async () => ({ hops: Array.from({ length: 20 }, (_, i) => ({ to: { x: i, y: 60, z: 80 }, ok: true })), deckSteps: 10, peakBlazes: 1, heardBlazes: 0, blazes: undefined }),
      },
      './sweep': { regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)] },
      './scout': { scout: async () => ({ found: false, stopped: 'stub' }) },
    }, async (spawnerMod) => {
      const sB = mkSession()
      for (let k = 0; k < 3; k++) {
        await spawnerMod.toSpawner(sB, { aborted: false, onAbort: [] }, { deadline: 300000 })
      }
      assert.equal(patchedThroneless, 0, 'fortress with peakBlazes>0 during tour must NEVER be discarded as throneless')
    })

    // Part C: deckLong prefers climbing stairs to an upper deck over staying flat at the same distance
    await withMockedModule('../src/fortress/tour', {
      '../game-clock': { now: () => 100000, setTimeout, clearTimeout },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      '../sight': { seesBlock: () => true },
      '../pick': { blockSeen: () => true },
      './look': { PLACE: 'крепость (ад)', log: () => {}, look: () => ({ seen: 0 }), rememberSpawner: () => {}, placeOf: () => null },
      './legs': { legTo: async () => ({ ok: true }), keepBlocks: async () => null, climbTo: async () => ({ ok: true }), climbWalk: async () => ({ ok: true }), needsBurnBail: () => false },
    }, (tourMod) => {
      const floors = new Set<string>()
      for (let i = 0; i <= 6; i++) {
        const upY = 53 + Math.min(4, i)
        floors.add(`${i},${upY},0`)
        floors.add(`${-i},53,0`)
      }
      const deckBot: any = {
        entity: { position: new Vec3(0.5, 54, 0.5) },
        blockAt: (p: any) => {
          const k = `${p.x},${p.y},${p.z}`
          if (floors.has(k)) return { name: 'nether_bricks', boundingBox: 'block' }
          return { name: 'air', boundingBox: 'empty' }
        },
      }
      const picked = tourMod.deckLong(deckBot, {}, [new Vec3(0.5, 54, 0.5)], null)
      assert.ok(picked, 'deckLong must pick a valid deck cell')
      assert.ok(picked.floor.x > 0 && picked.floor.y > 53, `deckLong must prefer climbing toward upper deck (+X, y>53), got ${JSON.stringify(picked.floor)}`)
    })
  })

  it('W188-3: legs.ts + sweep.ts abort early when burning without FR at hp <= 12, and continue with FR (w187-l25 s3)', async () => {
    let hasFireRes = false
    const burningBot: any = {
      entity: { position: new Vec3(77, 57, 64), onFire: true, metadata: [0x01] },
      health: 12,
      inventory: { items: () => [], slots: [] },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    }

    let needsBurnBailFn: any = null
    await withMockedModule('../src/fortress/legs', {
      '../game-clock': { now: () => 100000, setTimeout, clearTimeout, setInterval, clearInterval },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { travelXZ: async () => ({ ok: true }), gotoPath: () => Promise.resolve() },
      '../blaze/potions': { hasEffect: () => hasFireRes },
      '../bastion/take-gold-block': { goldWorn: () => true },
      '../nether': { guarded: async (_s: any, ctl: any, fn: any) => fn(ctl), bore: async () => ({ ok: true, moved: 10 }) },
      '../perception/eyes': { entities: () => [] },
      '../perception/senses': { heard: () => [] },
      './look': { log: () => {}, bastionNear: () => false, openDirections: () => [{ k: 0, clear: 20 }, { k: 1, clear: 20 }, { k: 2, clear: 20 }] },
    }, async (legsMod) => {
      needsBurnBailFn = legsMod.needsBurnBail
      assert.equal(legsMod.isBurningNoFireRes(burningBot), true, 'burning without FR must be detected')
      assert.equal(legsMod.needsBurnBail(burningBot), true, 'burning without FR at hp=12 must trigger bail')

      const resNoFr = await legsMod.legTo({ bot: burningBot, mcData: {}, journal: { state: {} } }, { aborted: false, onAbort: [] }, 90, 64, 200000)
      assert.equal(resNoFr.ok, false)
      assert.equal(resNoFr.burnAbort, true, 'legTo must immediately return burnAbort=true at hp=12 burning without FR')

      hasFireRes = true
      assert.equal(legsMod.isBurningNoFireRes(burningBot), false, 'with FR active, burning is safe')
      assert.equal(legsMod.needsBurnBail(burningBot), false, 'with FR active at hp=12, must NOT bail')
    })

    hasFireRes = false
    let sweepLegCalls = 0
    await withMockedModule('../src/fortress/sweep', {
      '../game-clock': { now: () => 100000, setTimeout, clearTimeout },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      './look': {
        PLACE: 'крепость (ад)', DIRS: { east: [1, 0] }, WORDS: { east: 'восток' },
        log: () => {}, BASTION_KEYS_ALL: [], bastionSpentNear: () => false,
        highLook: async () => ({}), placeOf: () => null, openDirections: () => [], rayClear: () => 0,
      },
      './legs': {
        legTo: async () => { sweepLegCalls++; return { ok: true } },
        keepBlocks: async () => null,
        goldOnTheWay: async () => null,
        woodOnTheWay: async () => null,
        stoneOnTheWay: async () => null,
        climbWalk: async () => ({ ok: true }),
        needsBurnBail: () => true,
      },
    }, async (sweepMod) => {
      const wl = await sweepMod.walkLine(
        { bot: burningBot, journal: { state: {} } },
        { aborted: false, onAbort: [] },
        { start: new Vec3(77, 57, 64), dirName: 'east', maxWalk: 64, deadline: 200000, glance: async () => ({ seen: 0 }), legs: [] }
      )
      assert.equal(sweepLegCalls, 0, 'walkLine must exit before starting a new leg when burning without FR at hp=12')
      assert.match(String(wl.stopped || ''), /огонь без огнестойкости \/ низкое хп/)
    })
    assert.ok(typeof needsBurnBailFn === 'function')
  })

  for (const [nav, knowledge] of [['0', 'rsg'], ['1', 'ssg'], ['1', 'rsg']] as const) it(`W188-4: post-gold-ore Piglin anger window blocks highLook and open travel even with golden_boots (ND_USE_NAV=${nav}, ${knowledge})`, async t => {
    navigationMode(t, nav === '1', knowledge)
    let nowMs = 500000
    let coveredCalls = 0
    const walks: string[] = []
    let towerCalls = 0

    const angeredBot: any = {
      entity: { position: new Vec3(31, 55, -23) },
      health: 20,
      _ndGoldAngerUntil: nowMs + 32000,
      inventory: {
        items: () => [{ name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 0 }],
        slots: { 8: { name: 'golden_boots' } },
      },
      blockAt: (p: any) => (p.y <= 54 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    }
    const session: any = { bot: angeredBot, mcData: {}, journal: { state: {} } }
    const ctl: any = { aborted: false, onAbort: [] }

    await withMockedModule('../src/fortress/look', {
      '../game-clock': { now: () => nowMs, setTimeout, clearTimeout },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }), sleep: async () => {} },
      '../perception': { canSeePoint: () => true },
      '../sight': { seesBlock: () => true },
      '../perception/eyes': { entities: () => [{ name: 'piglin', seen: true, dist: 12 }] },
      '../perception/senses': { heard: (_b: any, o?: any) => (!o?.match || o.match.test('piglin')) ? [{ who: 'piglin', band: 'близко' }] : [] },
      '../build': { towerUp: async () => { towerCalls++; return { ok: true, placed: 8 } } },
    }, async (lookMod) => {
      const hl = await lookMod.highLook(session, ctl, async () => ({ seen: 0 }))
      assert.equal(towerCalls, 0, 'highLook must skip tower during post-gold-ore Piglin anger window')
      assert.ok(hl.skipped, `highLook must report skipped reason, got ${JSON.stringify(hl)}`)
    })

    await withMockedModule('../src/fortress/legs', {
      '../game-clock': { now: () => nowMs, setTimeout, clearTimeout, setInterval, clearInterval },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { travelXZ: async () => { walks.push('travelXZ'); return { ok: true } }, gotoPath: () => Promise.resolve() },
      '../nether/nav': { walkWithMiniBaritone: async () => { walks.push('nav'); return { ok: true, status: 'reached' } } },
      './nav-leg': { scoutLeg: async (_s, _c, _x, _z, _deadline, opts) => {
        assert.equal(opts.threatened(), false)
        walks.push('scout')
        return { ok: true }
      } },
      '../reflex-lock': { allowed: () => true },
      '../blaze/potions': { hasEffect: () => false },
      '../bastion/take-gold-block': { goldWorn: () => true, armGold: async () => false },
      '../nether-cover': { mouthThreat: () => null, closedBore: async () => { coveredCalls++; return { ok: true, moved: 12, dug: 24, placed: 4 } } },
      '../nether': { guarded: async (_s: any, c: any, fn: any) => fn(c), bore: async () => ({ ok: true, moved: 12 }) },
      '../tunnel': { lowUses: () => 200, pickBudget: () => ({ total: 200 }), makeToolFilter: () => () => true },
      '../perception/eyes': { entities: () => [{ name: 'piglin', seen: true, dist: 12 }] },
      '../perception/senses': { heard: (_b: any, o?: any) => (!o?.match || o.match.test('piglin')) ? [{ who: 'piglin', band: 'близко' }] : [] },
      './look': { log: () => {}, bastionNear: () => false, openDirections: () => [{ k: 0, clear: 20 }, { k: 1, clear: 20 }, { k: 2, clear: 20 }] },
    }, async (legsMod) => {
      const legRes = await legsMod.legTo(session, ctl, 47, -23, nowMs + 60000)
      assert.equal(legRes.ok, true)
      assert.equal(coveredCalls, 1, 'legTo must use closedBore during post-gold-ore Piglin anger window when Piglins are near')
      assert.deepEqual(walks, [], 'legTo must NOT open-walk into angered Piglins during 32s window')

      nowMs += 35000
      const legAfter = await legsMod.legTo(session, ctl, 47, -23, nowMs + 60000)
      assert.equal(legAfter.ok, true)
      assert.deepEqual(walks, [nav === '0' ? 'travelXZ' : knowledge === 'rsg' ? 'scout' : 'nav'], 'after 32s gold anger expires, golden_boots allows normal open walk')
      assert.equal(coveredCalls, 1)
    })
  })
})

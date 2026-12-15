'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { Vec3 } from 'vec3'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W164-1: pearls/seek rotates wander outward away from brute-guarded bastion instead of pulling back into p.avoid (w163-l3 s1)', async () => {
  const src = [
    declSource(require.resolve('../src/pearls/seek'), 'ensureSafeGoldArmor'),
    declSource(require.resolve('../src/pearls/seek'), 'traderView'),
    declSource(require.resolve('../src/pearls/seek'), 'seek')
  ].join('\n')
  const walkTargets: Array<{ x: number, z: number }> = []
  const pos = new Vec3(140, 40, 33)
  const bot: any = {
    world: 'w',
    health: 20,
    entity: { position: pos, onGround: true },
    entities: {},
    inventory: {
      slots: [null, null, null, null, null, { name: 'golden_helmet', maxDurability: 77, durabilityUsed: 5 }, null, null, null],
      items: () => [{ name: 'gold_ingot', count: 84 }, { name: 'diamond_pickaxe', count: 1, maxDurability: 1561, durabilityUsed: 100 }]
    },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' })
  }
  const BM = {
    observe () {},
    spots: () => [{ id: 9, seenAt: 95000, assumedPatrolAnchor: { x: 119, y: 40, z: 1 }, x: 119, y: 40, z: 1 }],
    riskNear: (_b: any, q: any) => ({ cost: Math.hypot(q.x - 119, q.z - 1) < 28 ? 10 : 0 })
  }
  const ctx = cjsContext({
    process: { env: { ND_SEEK_OWN_EXIT: '0', ND_BASTION_HYP_FOCUS: '0' } },
    DIRS: [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071], [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071]],
    FOES: /^(piglin_brute|hoglin|zoglin)$/,
    FOE_R: 20,
    skipUntil: new Map(),
    isSeekFoe: () => false,
    seekFoeRadius: () => 20,
    pickSwingsLeft: () => 500,
    gold: () => 84,
    countOf: (_b: any, n: string) => (n === 'gold_ingot' ? 84 : 0),
    countItems: () => ({ gold_ingot: 84 }),
    diffItems: () => ({}),
    worlds: { worldOf: () => 'the_nether' },
    gameClock: { now: () => 100000, sleep: async () => {} },
    log () {},
    rememberTradeSpot () {},
    leaveTunnel: async () => {},
    openTradingPocketWall: async () => false,
    pickTrader: () => null,
    tradeableTraders: () => null,
    inZone3d: (q: any, zs: any[]) => zs.some(z => Math.hypot(q.x - z.x, q.z - z.z) < z.r),
    recentMemoryFoes: () => [],
    barter: async () => ({ spent: 0 }),
    walk: async (_b: any, _c: any, target: any) => {
      walkTargets.push({ x: target.x, z: target.z })
      // Move bot toward target so visited advances
      pos.x = target.x
      pos.z = target.z
      return { ok: true }
    },
    require: (id: string) => {
      if (id.includes('take-gold-block')) return { goldWorn: () => true, wearGold: async () => true, armGold: async () => true, inLava: () => false, isBaby: () => false, aggressive: () => false, unpackGold: async () => 0 }
      if (id.includes('perception/eyes')) return { entities: () => [], seesNow: () => true }
      if (id.includes('perception/senses')) return { hearPoint: () => null }
      if (id.includes('brute-memory')) return BM
      return {}
    }
  })
  const seek = vm.runInNewContext(`${src}; seek`, ctx)
  const out = await seek({ bot }, { aborted: false }, { avoid: { x: 119, z: 1, r: 20 }, pearls: 12, timeoutSeconds: 300 })
  assert.ok(walkTargets.length >= 4, `expected outward exploration walks, got ${walkTargets.length}`)
  // First step must move AWAY from brute-guarded bastion (119,1), increasing distance from (119,1)
  const d0 = Math.hypot(140 - 119, 33 - 1)
  const d1 = Math.hypot(walkTargets[0].x - 119, walkTargets[0].z - 1)
  assert.ok(d1 > d0, `step 0 must move away from brute-guarded bastion (119,1): d0=${d0.toFixed(1)} -> d1=${d1.toFixed(1)}`)
  // Subsequent steps must rotate directions instead of pulling back into (119,1)
  const angles = new Set(walkTargets.slice(0, 4).map((t, i) => {
    const prev = i === 0 ? { x: 140, z: 33 } : walkTargets[i - 1]
    return Math.round(Math.atan2(t.z - prev.z, t.x - prev.x) * 4 / Math.PI)
  }))
  assert.ok(angles.size >= 3, `seek must rotate across >=3 distinct headings instead of pinning to p.avoid, got ${JSON.stringify([...angles])}`)
  assert.equal(out.stopped, 'пиглинов не нашёл')
})

test('W164-2: ensureSafeGoldArmor proactively crafts replacement golden_boots on <=10 durability and when broken (w163-l2 s1)', async () => {
  const src = declSource(require.resolve('../src/pearls/seek'), 'ensureSafeGoldArmor')
  let craftedBoots = 0
  let equippedBoots = 0
  let armGoldCalls = 0
  const lowBoots: any = { name: 'golden_boots', maxDurability: 91, durabilityUsed: 85 } // 6 left <= 10
  const freshBoots: any = { name: 'golden_boots', maxDurability: 91, durabilityUsed: 0 }
  const invItems: any[] = [{ name: 'gold_ingot', count: 17 }]
  const bot: any = {
    inventory: {
      slots: [null, null, null, null, null, null, null, null, lowBoots],
      items: () => invItems
    },
    equip: async (it: any, slot: string) => {
      if (it.name === 'golden_boots' && slot === 'feet') {
        equippedBoots++
        bot.inventory.slots[8] = it
      }
    }
  }
  const ctx = cjsContext({
    gold: () => invItems.reduce((n, i) => n + (i.name === 'gold_ingot' ? i.count : 0), 0),
    countOf: (_b: any, name: string) => invItems.reduce((n, i) => n + (i.name === name ? i.count : 0), 0),
    log () {},
    require: (id: string) => {
      if (id.includes('actions')) {
        return {
          craft: async (_s: any, _c: any, p: any) => {
            if (p.item === 'golden_boots') {
              craftedBoots++
              invItems[0].count -= 4
              invItems.push(freshBoots)
              return { ok: true }
            }
            return { error: 'no' }
          }
        }
      }
      return {}
    }
  })
  const ensureSafeGoldArmor = vm.runInNewContext(`${src}; ensureSafeGoldArmor`, ctx)
  const C: any = {
    goldWorn: (b: any) => !!b.inventory.slots[8] && /^golden_/.test(b.inventory.slots[8].name),
    wearGold: async () => false,
    armGold: async () => { armGoldCalls++; bot.inventory.slots[8] = freshBoots; return true }
  }

  // Case 1: worn golden_boots has only 6 durability left -> proactively craft & equip fresh boots
  const ok1 = await ensureSafeGoldArmor({ bot }, { aborted: false }, bot, C, 0)
  assert.equal(ok1, true)
  assert.equal(craftedBoots, 1, 'must proactively craft fresh golden_boots when <=10 durability left')
  assert.equal(equippedBoots, 1, 'must equip fresh golden_boots before entering barter')
  assert.equal(bot.inventory.slots[8].durabilityUsed, 0)

  // Case 2: golden_boots completely broke (slot 8 empty), gold_ingot=13 -> armGold crafts replacement
  bot.inventory.slots[8] = null
  const ok2 = await ensureSafeGoldArmor({ bot }, { aborted: false }, bot, C, 0)
  assert.equal(ok2, true)
  assert.equal(armGoldCalls, 1, 'must invoke armGold to replace broken golden_boots from carried ingots')
})

test('W164-3: digPit avoids live/remembered brutes, records fresh opening in badFloors, and enables live-guarded pitExtraBreach on retry', async () => {
  const src = declSource(require.resolve('../src/bastion/barter-site'), 'digPit')
  let bruteNear = false
  let seenBrutesPassed: any[] = []
  let capturedExtraBreach: any = null
  let execCalls = 0
  const pos = new Vec3(136, 38, 34)
  const bot: any = {
    health: 20,
    entity: { position: pos, onGround: true },
    entities: {},
    blockAt: () => ({ name: 'polished_blackstone_bricks', boundingBox: 'block' }),
    inventory: { slots: [], items: () => [] }
  }
  const S: any = { own: new Set(['136,38,34', '136,39,34']), fails: [], exposed: false }
  const st: any = { sealedState: S, lastBreak: 0 }
  const SL: any = {
    AIR: 0, SOLID: 2,
    key: (x: number, y: number, z: number) => `${x},${y},${z}`,
    keyV: (v: any) => `${v.x},${v.y},${v.z}`,
    fillerCount: () => 32,
    exposure: () => [],
    plan: async () => ({ ok: true, path: [{ kind: 'flat', to: { x: 138, y: 38, z: 34 }, clear: [{ x: 138, y: 38, z: 34 }] }], nodes: 15 }),
    digCell: async () => 'ok',
    FACES: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  }
  const cand = { P: { x: 138, y: 38, z: 34 }, M: { x: 138, y: 40, z: 34 }, pigs: 2, brutes: 0, catch: 2, dump: null }
  const ctx = cjsContext({
    process: { env: {} },
    Vec3,
    log () {},
    sleep: async () => {},
    xyz: (p: any) => p,
    mobs: (_b: any, name: string) => (name === 'piglin_brute' && bruteNear ? [{ position: new Vec3(145, 40, 38) }] : []),
    goals: { GoalBlock: class {} },
    gameClock: { now: () => 100000 },
    angerSet: () => [],
    inOwnTunnel: () => true,
    BF: { enabled: () => true },
    centerIn: async () => true,
    waitWatched: async () => null,
    walkUnlessBrute: async () => ({ ok: true }),
    pitCandidates: () => [cand],
    tradeBreach: (_S: any, extra: any = () => false) => extra,
    tradeExecute: async (_s: any, _c: any, _p: any, _S: any, _local: any, extraBreach: any) => {
      execCalls++
      capturedExtraBreach = extraBreach
      if (execCalls === 1) return { ok: false, done: 0, why: 'новый проём после вскрытия у 139,42,32; закладка да' }
      return { ok: true, done: 1 }
    },
    lastGoldBreak: () => 0,
    pitsAwayFromBrutes: (list: any[], bh: any[]) => { seenBrutesPassed = bh; return list },
    pitAngerWait: () => ({ wait: false }),
    sealBody: async () => ({ risky: [] }),
    planView: () => ({ cls: () => SL.SOLID, dig: () => 0.4, forget () {} }),
    require: (id: string) => {
      if (id.includes('sealed')) return SL
      if (id.includes('pen-trap')) return { penHere: () => null }
      if (id.includes('booth-trade')) return { currentPit: () => null }
      if (id.includes('nether-cover')) return { blind: () => true }
      if (id.includes('nether-route')) return { bruteSpots: () => [] }
      if (id.includes('brute-memory')) return { spots: () => [{ seenAt: 95000, assumedPatrolAnchor: { x: 119, y: 42, z: 1 } }] }
      if (id.includes('take-gold-block')) return { goldWorn: () => true }
      return {}
    }
  })
  const digPit = vm.runInNewContext(`${src}; digPit`, ctx)
  const built = await digPit({ bot }, { aborted: false }, st, 500000)
  assert.ok(built, 'digPit must succeed on try 2 using safe live-guarded breach instead of returning null')
  assert.ok(seenBrutesPassed.some(p => p[0] === 119 && p[2] === 1), 'digPit must pass remembered brute spots to pitsAwayFromBrutes')
  assert.equal(S.badFloors?.has('139,42,32'), true, 'digPit must record fresh opening cell in S.badFloors')
  assert.equal(typeof capturedExtraBreach, 'function', 'retry after fresh opening must pass live extraBreach to tradeExecute')
  assert.equal(capturedExtraBreach(), true, 'live pit breach allows when safe')
  bruteNear = true
  assert.equal(capturedExtraBreach(), false, 'live pit breach immediately closes when piglin_brute enters 16 bl.')
})

test('W164-4: fortress/spawner swLegs honors sb.tunnel=true by passing cover:true on the first leg (w163-l3 s3)', async () => {
  const src = declSource(require.resolve('../src/fortress/spawner'), 'swLegs')
  const legOpts: any[] = []
  const pos = new Vec3(95, 46, 43)
  const bot: any = { health: 20, entity: { position: pos } }
  const ctx = cjsContext({
    process: { env: {} },
    gameClock: { now: () => 100000 },
    worlds: { worldOfRecord: () => 'the_nether' },
    PLACE: 'крепость (ад)',
    placeOf: () => ({ x: 215, y: 58, z: 43, dimension: 'the_nether' }),
    xyz: (p: any) => p,
    legTo: async (_s: any, _c: any, _tx: number, _tz: number, _dl: number, opts: any) => {
      legOpts.push({ ...opts })
      pos.x += 24
      return { ok: true, covered: !!opts.cover }
    },
    require: (id: string) => {
      if (id.includes('perception/eyes')) return { locate: () => [] }
      return {}
    }
  })
  const swLegs = vm.runInNewContext(`${src}; swLegs`, ctx)
  const sb: any = { session: {}, ctl: { aborted: false }, bot, deadline: 500000, tunnel: true, sp: null, legs: [] }
  await swLegs(sb)
  assert.ok(legOpts.length >= 1, 'swLegs must run at least 1 leg')
  assert.equal(legOpts[0].cover, true, 'when sb.tunnel=true, first legTo MUST receive cover:true instead of open walk')
  assert.equal(legOpts[0].preserveIron, false)
})

test('W164-5: throneless fortress region (0,-1) is recorded in fortressSearch.done and sweep immediately jumps to a fresh region (w163-l3 s4)', async () => {
  const tourSrc = declSource(require.resolve('../src/fortress/spawner'), 'swTour')
  const jState: any = {
    places: { 'крепость (ад)': { x: 10, y: 60, z: -107, dimension: 'the_nether' } },
    fortressSearch: {
      world: 'the_nether',
      origin: { x: 1, z: 6 },
      region: [0, -1],
      done: [],
      wps: [{ x: -16, z: -384 }, { x: 384, z: -384 }],
      i: 1
    }
  }
  const session: any = {
    bot: { entity: { position: new Vec3(-3, 74, -101) } },
    mcData: {},
    journal: { state: jState, patch: (fn: any) => fn(jState) },
    _ndThroneTours: { '0,-1': { tours: 2, hops: 35, hints: 0, blazes: 0 } }
  }
  const tourCtx = cjsContext({
    process: { env: { ND_BLZ_NO_THRONE: '1', ND_TOUR_PIE: '1' } },
    Vec3,
    gameClock: { now: () => 100000 },
    worlds: { worldOfRecord: () => 'the_nether' },
    PLACE: 'крепость (ад)',
    log () {},
    xyz: (p: any) => p,
    tour: async () => ({ hops: [{ by: 'кирпич' }, { by: 'кирпич' }], spawners: [], blazes: { seen: 0 } }),
    require: (id: string) => {
      if (id.includes('./look')) return { look: () => ({ seen: 5 }) }
      if (id.includes('./sweep')) return { regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)] }
      if (id.includes('./scout')) return { scout: async () => ({ found: false, stopped: 'skip' }) }
      return {}
    }
  })
  const swTour = vm.runInNewContext(`${tourSrc}; swTour`, tourCtx)
  const sb: any = {
    session,
    bot: session.bot,
    ctl: { aborted: false },
    deadline: 500000,
    sp: null,
    fort: jState.places['крепость (ад)'],
    legs: [],
    spawnerNear: () => null
  }
  const out = await swTour(sb)
  assert.ok(out?.throneless, 'swTour must mark (0,-1) as throneless on 3rd empty tour')
  assert.equal(jState.places['крепость (ад)'], undefined, 'must remove throneless fortress from places')
  assert.ok(jState.thronelessRegions.some((r: any) => r[0] === 0 && r[1] === -1), 'must record (0,-1) in thronelessRegions')
  assert.ok(jState.fortressSearch.done.some((r: any) => r[0] === 0 && r[1] === -1), 'must record (0,-1) in fortressSearch.done')
  assert.equal(jState.fortressSearch.region, undefined, 'must clear stale fortressSearch.region [0,-1]')

  // Now verify sweep's gridNextRegion + plan resumption skip [0,-1] immediately!
  const sweepPath = require.resolve('../src/fortress/sweep')
  const gridNextSrc = declSource(sweepPath, 'gridNextRegion')
  const gridMod = require('../src/fortress/grid')
  const sweepCtx = cjsContext({
    process: { env: {} },
    REGION: 432,
    regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)],
    same: (a: any, b: any) => a[0] === b[0] && a[1] === b[1],
    bastionRegions: () => [],
    placeOf: () => null,
    worlds: { worldOfRecord: () => 'the_nether' },
    PLACE: 'крепость (ад)',
    log () {},
    require: (id: string) => (id === './grid' ? gridMod : {})
  })
  const gridNextRegion = vm.runInNewContext(`${gridNextSrc}; gridNextRegion`, sweepCtx)
  const nextReg = gridNextRegion({ origin: { x: 1, z: 6 }, done: [], maxRing: 3 }, 'fortress', session)
  assert.ok(Array.isArray(nextReg) && nextReg.length === 2, 'gridNextRegion must pick a valid next region')
  assert.notEqual(`${nextReg[0]},${nextReg[1]}`, '0,-1', 'gridNextRegion must exclude throneless region 0,-1 even if plan.done was empty')
})

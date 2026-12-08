'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import * as gameClock from '../src/game-clock'
import { pickTrader, inZone3d, recentMemoryFoes, tradingTunnelExit, openTradingPocketWall } from '../src/pearls/seek'

test('opening a trading pocket only reads visible cells and leaves the lower wall when a peek reveals lava', async () => {
  for (const behind of ['air', 'lava']) {
    const solids = new Set([0, 1])
    const dug: number[] = []
    const sees = (_bot, p) => p.x === 1 || !solids.has(1)
    const bot = {
      entity: { position: new Vec3(0, 0, 0), onGround: true },
      blockAt(p) {
        assert.ok(sees(bot, p))
        const name = p.x === 2 ? behind : p.y === -1 || solids.has(p.y) ? 'blackstone' : 'air'
        return { position: p, name, hardness: 1.5, boundingBox: name === 'blackstone' ? 'block' : 'empty' }
      },
      async dig(b) { dug.push(b.position.y); solids.delete(b.position.y) }
    }
    assert.equal(await openTradingPocketWall(bot, {}, 1, 0, true, sees), true)
    assert.deepEqual(dug, behind === 'lava' ? [1] : [1, 0])
  }
})

test('a miner returns to the observed tunnel entrance on its own level and prices a known brute at the doorway', () => {
  const world = {}
  const origin = { world, at: new Vec3(-83, 32, 24) }, exit = { world, at: new Vec3(-97, 68, 26) }
  const bot = { world, _ndBastionOrigin: origin, _ndBastionExit: exit }
  const at = new Vec3(-96, 68, 24)
  assert.equal(tradingTunnelExit(bot, at, () => 0), exit)
  origin.at = new Vec3(-90, 68, 24)
  assert.equal(tradingTunnelExit(bot, at, p => p === exit.at ? 16 : 0), origin)
  assert.equal(tradingTunnelExit({ ...bot, world: {} }, at, () => 0), undefined)
  const spot = { world, pos: at, at: gameClock.now() }
  assert.equal(tradingTunnelExit({ ...bot, _ndLastTradeSpot: spot }, at, () => 0).at, at)
  assert.equal(tradingTunnelExit({ ...bot, _ndLastTradeSpot: { ...spot, at: spot.at - 300001 } }, at, () => 0), exit)
})

function stubModule (id: string, overrides: Record<string, any>) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  const base = prev?.exports ?? require(resolved)
  const merged = Object.assign(Object.create(null), base, overrides)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: merged } as any
  return () => {
    if (prev) require.cache[resolved] = prev
    else delete require.cache[resolved]
  }
}

function reloadFresh (id: string) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  delete require.cache[resolved]
  const mod = require(resolved)
  return {
    mod,
    restore () {
      if (prev) require.cache[resolved] = prev
      else delete require.cache[resolved]
    }
  }
}

test('W18-1: inZone3d respects vertical floor separation (|Δy| > 6) for bastion brute anchors', () => {
  const zs = [{ x: -94, y: 63, z: 16, r: 12 }]
  assert.equal(inZone3d({ x: -95, y: 63, z: 18 }, zs), true, 'same floor inside r=12 is blocked')
  assert.equal(inZone3d({ x: -95, y: 41, z: 18 }, zs), false, 'lower floor (Δy=22) must NOT be blocked by upper brute anchor')
  assert.equal(inZone3d({ x: -95, y: 58, z: 18 }, zs), true, 'within 6 blocks vertically is still blocked')
  const flatZone = [{ x: -94, z: 16, r: 12 }]
  assert.equal(inZone3d({ x: -95, y: 41, z: 18 }, flatZone), true, '2D zone without y still applies at any height')
})

test('W18-1: recentMemoryFoes expires after 45s and filters out other bastion floors (|Δy| > 6)', () => {
  const me = { x: -96, y: 41, z: 16 }
  const now = 200_000
  const spots = [
    { id: 1, x: -95, y: 63, z: 17, seenAt: now - 5_000 },   // upper floor (Δy=22) -> ignore
    { id: 2, x: -95, y: 41, z: 17, seenAt: now - 50_000 },  // stale > 45s -> ignore
    { id: 3, x: -70, y: 41, z: 16, seenAt: now - 5_000 },   // > 16 blocks -> ignore
    { id: 4, x: -90, y: 42, z: 16, seenAt: now - 10_000 }   // fresh, same floor, dist 6 -> keep
  ]
  const foes = recentMemoryFoes(spots, me, now)
  assert.deepEqual(foes.map(f => f.id), [4])
  assert.equal(pickTrader([{ id: 9, name: 'piglin', baby: false, angry: false, dist: 5, pos: { x: -95, y: 41, z: 20 } }], [], new Set())?.id, 9)
})

test('W18-1: seek unpacks gold_block upfront, uses lureTrade fallback on 0-spent close piglin, and never hangs in 60s tunnelTo', async () => {
  let ingots = 0
  let blocks = 4
  let unpackCalls = 0
  let tunnelToCalls = 0
  let lureCalls = 0
  let barterCalls = 0
  let brute = false

  const piglinPos = new Vec3(4, 41, 0)
  const bot: any = {
    world: 'w',
    health: 20,
    entity: { position: new Vec3(0, 41, 0) },
    entities: {
      101: { id: 101, name: 'piglin', position: piglinPos, isValid: true, metadata: [], equipment: [] }
    },
    inventory: {
      slots: { 8: { name: 'golden_boots' } },
      items: () => [
        ...(blocks > 0 ? [{ name: 'gold_block', count: blocks }] : []),
        ...(ingots > 0 ? [{ name: 'gold_ingot', count: ingots }] : [])
      ]
    },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    game: { dimension: 'the_nether' }
  }
  const session: any = { bot }
  const ctl: any = { aborted: false, onAbort: [] }

  const restore = [
    stubModule('../src/worlds', { worldOf: () => 'the_nether' }),
    stubModule('../src/bastion/take-gold-block', {
      goldWorn: () => true,
      wearGold: async () => true,
      isBaby: () => false,
      aggressive: () => false,
      inLava: () => false,
      unpackGold: async (_s: any, _c: any, want: number) => {
        unpackCalls++
        const take = Math.min(blocks, Math.ceil(Math.max(1, want - ingots) / 9))
        blocks -= take
        ingots += take * 9
        return take * 9
      }
    }),
    stubModule('../src/perception/eyes', {
      entities: () => [{ id: 101, name: brute ? 'piglin_brute' : 'piglin', seen: true, pos: piglinPos, dist: 3.0 }]
    }),
    stubModule('../src/brute-memory', {
      observe: () => {},
      spots: () => [],
      riskNear: () => ({ count: 0, cost: 0 })
    }),
    stubModule('../src/tunnel', {
      ownSet: () => new Set(),
      tunnelTo: async () => { tunnelToCalls++; return { ok: false, why: 'must not be called' } }
    }),
    stubModule('../src/pearls/barter', {
      barter: async () => { barterCalls++; return { spent: 0, pearls: 0, gained: {}, stopped: 'пиглины рядом есть, но ни до одного не дойти' } }
    }),
    stubModule('../src/pearls/lure', {
      lureTrade: async () => {
        lureCalls++
        ingots = Math.max(0, ingots - 9)
        ctl.aborted = true
        return { tossed: 9, taken: 9, pearls: 4, stopped: 'ok', seconds: 5 }
      }
    })
  ]

  const fresh = reloadFresh('../src/pearls/seek')
  try {
    const { seek } = fresh.mod
    const res = await seek(session, ctl, { pearls: 12, timeoutSeconds: 60 })
    assert.equal(unpackCalls >= 1, true, 'must unpack gold_block upfront before wandering/bartering')
    assert.equal(barterCalls >= 1, true, 'must attempt barter with close visible piglin')
    assert.equal(lureCalls >= 1, true, 'must fall back to lureTrade when barter returns 0 spent on close piglin')
    assert.equal(res.spent, 9, 'must record ingots spent via lure fallback')
    assert.equal(tunnelToCalls, 0, 'must not enter 60s blind tunnelTo')
    brute = true; ctl.aborted = false; blocks = 10; ingots = 0
    const previousUnpacks = unpackCalls
    bot._ndBastionOrigin = { world: bot.world, at: new Vec3(0, 20, 0) }
    const threatened = await seek(session, ctl, { pearls: 12, timeoutSeconds: 60 })
    assert.equal(threatened.threat?.name, 'piglin_brute')
    assert.equal(unpackCalls, previousUnpacks, 'a visible brute leaves the inventory closed')
    assert.equal(tunnelToCalls, 0)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W18-1: barter tosses ingot to visible adult piglin within 7 blocks even when walkable says unreachable', async () => {
  for (const accepts of [false, true]) {
  let ingots = 3
  let tossedCount = 0
  const mePos = new Vec3(0, 41, 0)
  const pgPos = new Vec3(4.5, 41, 0) // across a 1-block gap -> not in walkable()
  const bot: any = {
    world: 'w',
    health: 20,
    entity: { position: mePos },
    registry: { entitiesByName: { piglin: { metadataKeys: ['baby', 'mob_flags'] } } },
    entities: {
      7: { id: 7, name: 'piglin', position: pgPos, isValid: true, metadata: [false, 0], equipment: [] }
    },
    inventory: {
      slots: { 8: { name: 'golden_boots' } },
      items: () => (ingots > 0 ? [{ name: 'gold_ingot', type: 10, count: ingots }] : [])
    },
    lookAt: async () => {},
    toss: async () => {
      tossedCount++; ingots--; ctl.aborted = true
      if (accepts) bot.entities[7].equipment[1] = { name: 'gold_ingot' }
    },
    game: { dimension: 'the_nether' }
  }
  const ctl: any = { aborted: false, onAbort: [] }
  const restore = [
    stubModule('../src/worlds', { worldOf: () => 'the_nether' }),
    stubModule('../src/movement', { sleep: async () => {} }),
    stubModule('../src/walkable', { walkable: () => [{ pos: new Vec3(0, 41, 0), d: 0 }] }),
    stubModule('../src/pearls/common', {
      seesMob: () => true,
      meta: () => 0,
      pickUp: async () => 0,
      walkTo: async () => ({ ok: false, error: 'gap' })
    }),
    stubModule('../src/ne-guard', { attach: () => {}, busy: () => false, hot: () => false })
  ]
  const fresh = reloadFresh('../src/pearls/barter')
  try {
    const { barter } = fresh.mod
    const r = await barter({ bot }, ctl, { count: 2, timeoutSeconds: 30 })
    assert.equal(tossedCount, 1, 'should toss ingot via tossFallback across 1-block bastion gap')
    assert.equal(r.thrown, 1)
    assert.equal(r.accepted, Number(accepts))
    assert.equal(r.unconfirmed, accepts ? 0 : 1)
    assert.equal(r.delivered, 0)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
  }
})

test('W18-2: run-loop yardFallback requires real visible gold/chest (never bricks alone) and run-trade checks brute via seesMob', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const runLoopSrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/run-loop.ts'), 'utf8')
  assert.match(runLoopSrc, /!st\.yardFallback && goldWorn\(bot\) && !brutesNear && targets\(\) > 0/, 'yardFallback must require targets() > 0, not st.bricks.size > 0')
  assert.match(runLoopSrc, /if \(st\.yardFallback\) \{ bx\.goldPhaseEnd = gameClock\.now\(\); return 'stop' \}/, 'stepVantage must not walk down into bastion during yardFallback')

  const runTradeSrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/run-trade.ts'), 'utf8')
  assert.match(runTradeSrc, /const brutesClose = mobs\(bot, 'piglin_brute', 14\)\.some\(e => seesMob\(bot, e\)\)/, 'run-trade must use honest seesMob instead of wall-xray length > 0')

  const entrySrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/entry-route.ts'), 'utf8')
  assert.match(entrySrc, /T\.mobs\(bot,'piglin_brute',14\)\.some\(e=>T\.seesMob\(bot,e\)\)/, 'entry-route closedBore onOpen must stop on visible brute')
})

'use strict'
import { navigationMode } from './fixtures/navigation'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import * as gameClock from '../src/game-clock'
import { pickTrader, inZone3d, recentMemoryFoes, tradingTunnelExit, openTradingPocketWall } from '../src/pearls/seek'

test('a trading pocket only opens after a confirmed, safe look through the upper wall', async () => {
  const clock = gameClock.activate(new gameClock.GameClock({ manual: true }))
  try {
    for (const behind of ['air', 'lava', 'brute', 'no confirmation']) {
      const solids = new Set([0, 1])
      const dug: number[] = []
      const sees = (_bot, p) => p.x === 1 || !solids.has(1)
      const danger = () => behind === 'brute' && !solids.has(1)
      const bot = {
        entity: { position: new Vec3(0, 0, 0), onGround: true },
        blockAt(p) {
          assert.ok(sees(bot, p))
          const name = p.x === 2 ? behind : p.y === -1 || solids.has(p.y) ? 'blackstone' : 'air'
          return { position: p, name, hardness: 1.5, boundingBox: name === 'blackstone' ? 'block' : 'empty' }
        },
        async dig(b) {
          dug.push(b.position.y)
          if (behind === 'no confirmation') {
            setImmediate(() => clock.advanceTicks(300))
            return new Promise<void>(() => {})
          }
          solids.delete(b.position.y)
        }
      }
      assert.equal(await openTradingPocketWall(bot, {}, 1, 0, true, sees, danger), behind !== 'no confirmation')
      assert.deepEqual(dug, behind === 'air' ? [1, 0] : [1])
    }
  } finally { clock.dispose() }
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

// Один и тот же наблюдатель пути получает ограничения обоих движков.
function stubWalk (move) {
  const legacy = stubModule('../src/pearls/common', {
    walkTo: async (bot, ctl, to, range, _ms, stopIf, xz) => {
      move(ctl, to, { range, xz, stopIf, allowDig: bot.pathfinder?.movements?.canDig })
      return { ok: false, error: 'опасность рядом' }
    }
  })
  const nav = stubModule('../src/nether/nav', {
    gotoNether: async (_session, ctl, to, _deadline, opts) => {
      move(ctl, to, opts)
      return { ok: false, status: 'partial', reason: 'observed' }
    }
  })
  return () => { nav(); legacy() }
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

test('W125: после проверки окна seek осматривает сторону звука до возврата в штрек, исключая опасные зоны', async () => {
  const env = process.env.ND_BARTER_TRADER_MEMORY
  process.env.ND_BARTER_TRADER_MEMORY = '1'
  const world = {}
  const exit = new Vec3(36, 60, 14), sound = new Vec3(59, 63, 30)
  const bot = { world, health: 20, game: { dimension: 'the_nether' }, entity: { position: new Vec3(47, 63, 30) },
    _ndBastionExit: { world, at: exit }, entities: {}, blockAt: () => ({ boundingBox: 'block' }),
    inventory: { items: () => [{ name: 'gold_ingot', count: 32 }] } }
  const destinations = []
  const restore = [
    stubModule('../src/bastion/take-gold-block', { goldWorn: () => true, inLava: () => false }),
    stubModule('../src/perception/eyes', { entities: () => [] }),
    stubModule('../src/brute-memory', { observe() {}, spots: () => [], riskNear: () => ({ cost: 0 }) }),
    stubModule('../src/bastion/trader-memory', { hints: () => [{ source: 'sound', origin: bot.entity.position, position: sound, dir: 'east', band: 'средне' }] }),
    stubModule('../src/tunnel', { lowUses: () => 494, highPickUses: () => 0, ownSet: () => new Set(),
      tunnelTo: async (_s, ctl, target) => { destinations.push(target); ctl.aborted = true; return { ok: true } } }),
    stubWalk((ctl, to) => {
      destinations.push(new Vec3(to.x, to.y, to.z))
      ctl.aborted = true
    })
  ]
  const fresh = reloadFresh('../src/pearls/seek')
  try {
    for (const strictAvoid of [false, true]) {
      const result = await fresh.mod.seek({ bot }, { aborted: false }, {
        fromBarterCover: true, timeoutSeconds: 240, strictAvoid, avoid: { x: 59, z: 30, r: 8 }
      })
      assert.equal(result.spent, 0)
      assert.equal(result.rounds, 0)
    }
    assert.deepEqual(destinations, [sound, exit])
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (env === undefined) delete process.env.ND_BARTER_TRADER_MEMORY
    else process.env.ND_BARTER_TRADER_MEMORY = env
  }
})

test('W130/s5: without a pick, approach to lure range and switch to a nearer visible trader on the way', async () => {
  const old = process.env.ND_SEEK_LURE
  process.env.ND_SEEK_LURE = '1'
  const ctl = { aborted: false }
  const ingots = { name: 'gold_ingot', count: 36 }
  const bot = { health: 20, game: { dimension: 'the_nether' }, entity: { position: new Vec3(105, 50, 34) }, entities: {},
    inventory: { items: () => [ingots] }, pathfinder: { movements: { canDig: true } } }
  const far = { name: 'piglin', id: 4831, seen: true, pos: new Vec3(142, 50, 34), dist: 37 }
  const close = { name: 'piglin', id: 4818, seen: false, pos: new Vec3(105, 50, 42), dist: 8 }
  const restore = [
    stubModule('../src/bastion/take-gold-block', { goldWorn: () => true, inLava: () => false }),
    stubModule('../src/perception/eyes', { entities: () => [far, close] }),
    stubModule('../src/brute-memory', { observe() {}, spots: () => [] }),
    stubModule('../src/tunnel', { lowUses: () => 0, highPickUses: () => 0 }),
    stubModule('../src/sealed', { bodyCells: () => [bot.entity.position] }),
    stubWalk((_ctl, to, { range, stopIf, allowDig }) => {
      assert.equal(to.x, far.pos.x)
      assert.equal(range, 9)
      assert.equal(allowDig, false)
      assert.equal(stopIf(), false, 'hidden piglin must not divert the path')
      close.seen = true
      assert.equal(stopIf(), true)
    }),
    stubModule('../src/pearls/lure', { lureTrade: async (_session, _ctl, _bot, drop) => {
      assert.ok(drop.z > bot.entity.position.z && drop.x === bot.entity.position.x)
      ingots.count--
      const tradeSpot = { x: 105, y: 50, z: 34, at: gameClock.now() }
      bot.entity.position = new Vec3(107, 50, 36) // collection moved us away from the handover
      ctl.aborted = true
      return { tossed: 1, taken: 1, payouts: 1, delivered: 1, tradeSpot }
    } })
  ]
  const fresh = reloadFresh('../src/pearls/seek')
  try {
    const result = await fresh.mod.seek({ bot }, ctl, { timeoutSeconds: 60 })
    assert.equal(result.spent, 1)
    assert.deepEqual([result.payouts, result.delivered], [1, 1])
    assert.deepEqual([result.tradeSpot.x, result.tradeSpot.y, result.tradeSpot.z], [105, 50, 34])
    assert.equal(bot.pathfinder.movements.canDig, true)
  } finally {
    fresh.restore()
    for (const reset of restore.reverse()) reset()
    if (old === undefined) delete process.env.ND_SEEK_LURE
    else process.env.ND_SEEK_LURE = old
  }
})

test('W132/s8: after a dry search, revisit another proven trading floor once, without assuming the trader is still there', async t => {
  navigationMode(t, false)
  const env = process.env.ND_BARTER_TRADER_MEMORY
  process.env.ND_BARTER_TRADER_MEMORY = '1'
  const world = {}, above = new Vec3(125, 51, 35), pocket = new Vec3(137, 37, 46)
  const gold = { name: 'gold_ingot', count: 8 }
  const bot: any = { world, health: 20, game: { dimension: 'the_nether' }, entity: { position: above }, entities: {},
    inventory: { items: () => [gold] }, blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }) }
  const walks = []
  let visible = true, attempts = 0, swings = 0
  const bores = []
  const restore = [
    stubModule('../src/bastion/take-gold-block', { goldWorn: () => true, inLava: () => false }),
    stubModule('../src/perception/eyes', { entities: () => visible
      ? [{ id: 17072, name: 'piglin', seen: true, pos: bot.entity.position.offset(6, 0, 0), dist: 6 }] : [] }),
    stubModule('../src/brute-memory', { observe() {}, spots: () => [], riskNear: () => ({ cost: 0 }) }),
    stubModule('../src/bastion/trader-memory', { traders: () => [] }),
    stubModule('../src/tunnel', { lowUses: () => swings, highPickUses: () => 0, ownSet: () => new Set() }),
    stubModule('../src/nether-cover', { closedBore: async (_s, _c, target, opts) => {
      bores.push({ target, radius: opts.arrivalRadius })
      swings = 0
      return { ok: false }
    } }),
    stubModule('../src/sealed', { bodyCells: () => [bot.entity.position] }),
    stubModule('../src/pearls/common', { barterFreeSlots: () => 10, walkTo: async (_bot, _ctl, to, _range, _ms, _stop, xz) => {
      walks.push({ to, xz })
      return { ok: false, error: 'no path' }
    } }),
    stubModule('../src/pearls/lure', { lureTrade: async () => {
      attempts++
      const taken = gold.count
      gold.count = 0
      return { tossed: taken, taken }
    } })
  ]
  const fresh = reloadFresh('../src/pearls/seek')
  const run = () => fresh.mod.seek({ bot }, { aborted: false }, { timeoutSeconds: 100 })
  try {
    assert.equal((await run()).spent, 8)
    bot.entity.position = new Vec3(137, 41, 45)
    gold.count = 5
    assert.equal((await run()).spent, 5)
    visible = false
    bot.entity.position = pocket
    bot._ndBastionExit = { world, at: new Vec3(135, 35, 47) }
    gold.count = 76
    assert.equal((await run()).spent, 0)
    walks.length = 0
    await fresh.mod.seek({ bot }, { aborted: false }, { timeoutSeconds: 100, strictAvoid: true, avoid: { x: 125, z: 35, r: 8 } })
    assert.ok(!walks.some(w => w.to.y === 51), 'the earlier site must respect the avoidance zone')
    walks.length = 0
    swings = 132
    assert.equal((await run()).spent, 0)
    assert.deepEqual(walks[0], { to: { x: 125, y: 51, z: 35 }, xz: false })
    assert.deepEqual(bores, [{ target: above, radius: 3 }])
    walks.length = 0
    assert.equal((await run()).spent, 0)
    assert.ok(!walks.some(w => w.to.y === 51))
    assert.equal(attempts, 2)
    assert.equal(gold.count, 76)
  } finally {
    fresh.restore()
    for (const reset of restore.reverse()) reset()
    if (env === undefined) delete process.env.ND_BARTER_TRADER_MEMORY
    else process.env.ND_BARTER_TRADER_MEMORY = env
  }
})

test('W124: seek checks a remembered trader floor once without spending the last pick or trading through a wall', async () => {
  const env = process.env.ND_BARTER_TRADER_MEMORY
  process.env.ND_BARTER_TRADER_MEMORY = '1'
  const ctl = { aborted: false }
  const movements = { canDig: true }
  const bot = { health: 20, game: { dimension: 'the_nether' }, entity: { position: new Vec3(24, 63, 19) }, entities: {},
    inventory: { items: () => [{ name: 'gold_ingot', count: 37 }] }, pathfinder: { movements } }
  const walks = []
  const restore = [
    stubModule('../src/bastion/take-gold-block', { goldWorn: () => true, inLava: () => false }),
    stubModule('../src/perception/eyes', { entities: () => [] }),
    stubModule('../src/brute-memory', { observe() {}, spots: () => [], riskNear: () => ({ cost: 0 }) }),
    stubModule('../src/bastion/trader-memory', { traders: () => [{ id: 8, position: new Vec3(32, 65, 24) }] }),
    stubModule('../src/tunnel', { lowUses: () => 15, highPickUses: () => 0 }),
    stubWalk((_ctl, to, { allowDig, xz }) => {
      walks.push({ to, canDig: allowDig, xz })
      ctl.aborted = true
    })
  ]
  const fresh = reloadFresh('../src/pearls/seek')
  try {
    const result = await fresh.mod.seek({ bot }, ctl, { timeoutSeconds: 60 })
    assert.deepEqual(walks, [{ to: { x: 32, y: 65, z: 24 }, canDig: false, xz: false }])
    assert.equal(result.spent, 0)
    assert.equal(movements.canDig, true)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (env === undefined) delete process.env.ND_BARTER_TRADER_MEMORY
    else process.env.ND_BARTER_TRADER_MEMORY = env
  }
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

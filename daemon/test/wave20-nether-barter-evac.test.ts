'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'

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

test('one visible piglin receives single lures at its admiration rate; a lost ingot does not release another offer', async () => {
  for (const accepts of [true, false]) {
    let ingots = 10
    let arrows = 0
    let simNow = 100000
    let heldUntil = 0
    const times = []
    const pigPos = new Vec3(3, 58, 0)
    let rewardId = 40
    const bot: any = Object.assign(new EventEmitter(), {
      _client: new EventEmitter(), registry: { entitiesByName: { item: { id: 8 } } },
      health: 20,
      entity: { position: new Vec3(0.5, 58, 0.5) },
      entities: {
        5: { id: 5, name: 'piglin', position: pigPos, isValid: true,
          get equipment () { return simNow < heldUntil ? [null, { name: 'gold_ingot' }] : [] } }
      },
      inventory: {
        items: () => [
          ...(ingots > 0 ? [{ name: 'gold_ingot', type: 10, count: ingots }] : []),
          ...(arrows > 0 ? [{ name: 'spectral_arrow', type: 20, count: arrows }] : [])
        ]
      },
      lookAt: async () => {},
      toss: async () => {
        ingots--
        times.push(simNow)
        if (accepts) heldUntil = simNow + 5950
      }
    })
    const ctl: any = { aborted: false }
    const restore = [
      stubModule('../src/game-clock', {
        now: () => simNow,
        setTimeout: (fn: any, ms: number) => {
          const before = simNow
          simNow += ms
          if (before < heldUntil && simNow >= heldUntil) {
            const entityId = rewardId++
            bot._client.emit('spawn_entity', { type: 8, x: pigPos.x, y: pigPos.y + 1.49, z: pigPos.z, entityId })
            // The first payout reached the player. The next stayed on the floor.
            if (entityId === 40) {
              arrows += 2
              bot.emit('playerCollect', bot.entity, { id: entityId, getDroppedItem: () => ({ name: 'spectral_arrow', count: 2 }) })
            }
            bot.emit('playerCollect', bot.entity, { id: 200, getDroppedItem: () => ({ name: 'ender_pearl', count: 4 }) })
          }
          fn()
          return 1
        },
        clearTimeout: () => {}
      }),
      stubModule('../src/perception/eyes', {
        entities: () => [{ id: 5, name: 'piglin', seen: true, dist: 3.0, pos: pigPos }]
      }),
      stubModule('../src/bastion/take-gold-block', {
        isBaby: () => false,
        aggressive: () => false,
        offhand: e => e?.equipment?.[1]?.name,
        unpackGold: async () => 0,
        walkGoal: async () => ({ ok: true })
      }),
      stubModule('../src/drops', {
        lying: () => [], // piglin grabbed ingot instantly before lyingGold() snapshot
        collect: async () => 0
      }),
      stubModule('../src/sealed', {
        bodyCells: () => [new Vec3(0, 58, 0)]
      })
    ]
    const fresh = reloadFresh('../src/pearls/lure')
    try {
      const out = await fresh.mod.lureTrade({ bot }, ctl, bot, new Vec3(2, 58, 0), new Vec3(0, 58, 0), simNow + 18000, 0, 12, 12000)
      if (accepts) {
        assert.equal(out.taken, 3)
        assert.ok(out.payouts >= 2 && out.payouts <= 3)
        assert.equal(out.delivered, 1)
        assert.deepEqual(out.loot, { spectral_arrow: 2 })
        assert.ok(times.slice(1).every((t, i) => t - times[i] >= 5950))
      } else {
        assert.equal(out.tossed, 1)
        assert.equal(out.taken, 0)
        assert.equal(out.unconfirmed, 1)
        assert.equal(out.missing, 1)
        assert.equal(out.payouts, 0)
      }
      assert.equal(bot._client.listenerCount('spawn_entity'), 0)
      assert.equal(bot.listenerCount('playerCollect'), 0)
    } finally {
      fresh.restore()
      for (const fn of restore) fn()
    }
  }
})

test('W20-1b: seek stops after 4 brute retreats (no 380s TIMEOUT loop) and reports bag-delta spent & gained', async () => {
  let simNow = 100000
  let walkCalls = 0
  let ingots = 36
  let arrows = 0
  const brutePos = new Vec3(14, 58, 0) // dist 14 -> in FOE_R=20, >= 10 -> retreat branch
  const bot: any = {
    world: 'w',
    health: 20,
    entity: { position: new Vec3(0.5, 58, 0.5) },
    entities: {
      99: { id: 99, name: 'piglin_brute', position: brutePos, isValid: true }
    },
    inventory: {
      slots: { 8: { name: 'golden_boots' } },
      items: () => [
        { name: 'gold_ingot', count: ingots },
        ...(arrows > 0 ? [{ name: 'spectral_arrow', count: arrows }] : [])
      ]
    },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    game: { dimension: 'the_nether' }
  }
  const restore = [
    stubModule('../src/game-clock', {
      now: () => simNow,
      sleep: async (ms: number) => { simNow += ms },
      setTimeout: (fn: any) => { fn(); return 1 },
      clearTimeout: () => {}
    }),
    stubModule('../src/worlds', { worldOf: () => 'the_nether' }),
    stubModule('../src/bastion/take-gold-block', {
      goldWorn: () => true,
      wearGold: async () => true,
      isBaby: () => false,
      aggressive: () => false,
      inLava: () => false,
      unpackGold: async () => 0
    }),
    stubModule('../src/perception/eyes', {
      entities: () => [{ id: 99, name: 'piglin_brute', seen: true, pos: brutePos, dist: 14 }]
    }),
    stubModule('../src/brute-memory', {
      observe: () => {},
      spots: () => [],
      riskNear: () => ({ count: 0, cost: 0 })
    }),
    stubModule('../src/tunnel', { ownSet: () => new Set() }),
    stubModule('../src/pearls/common', {
      walkTo: async () => {
        walkCalls++
        // Even if walk returns ok and shifts position >1.5 blocks, seek must still cap retreats at 4!
        bot.entity.position = bot.entity.position.offset(0, 0, walkCalls % 2 ? 2 : -2)
        if (walkCalls === 2) { ingots -= 5; arrows += 6 }
        simNow += 5000
        return { ok: true }
      },
      log: () => {}
    })
  ]
  const fresh = reloadFresh('../src/pearls/seek')
  try {
    const res = await fresh.mod.seek({ bot }, { aborted: false }, { pearls: 12, timeoutSeconds: 360 })
    assert.equal(walkCalls, 4, 'seek must stop after 4 brute retreats instead of looping 380s to TIMEOUT')
    assert.match(String(res.stopped), /мешает торговать здесь/)
    assert.equal(res.spent, 5, 'seek must report real bag-delta ingots spent even if interrupted by brute')
    assert.equal(res.gained?.spectral_arrow, 6, 'seek must report real bag-delta items gained')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W20-1c: run-setup & run-trade propagate sk.spent to st.traded, and stages/nether.ts evacuates 32 blocks from brute-blocked bastion', () => {
  const setupSrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/run-setup.ts'), 'utf8')
  const tradeSrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/run-trade.ts'), 'utf8')
  assert.match(setupSrc, /st\.traded = \(st\.traded \|\| 0\) \+ sk\.spent/, 'run-setup must add seek sk.spent into st.traded for report().ingotsTraded')
  assert.match(tradeSrc, /st\.traded = \(st\.traded \|\| 0\) \+ sk\.spent/, 'run-trade must add seek sk.spent into st.traded for report().ingotsTraded')

  const netherSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.match(netherSrc, /const bruteOrStuck = !!sd\.threat \|\| \/piglin_brute\|брут\|хоглин\|вплотную\|от врагов\|не сдвинуться\|пиглинов не нашёл\|время вышло\|TIMEOUT\/i\.test\(seekWhy\)/, 'must detect brute/timeout/stuck seek failures')
  assert.match(netherSrc, /эвакуируюсь на 32 бл\. от бастиона\/брута/, 'must evacuate 32 blocks toward portal / clean zone and retry seek')
})

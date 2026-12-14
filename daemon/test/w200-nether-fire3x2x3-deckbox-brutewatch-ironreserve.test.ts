import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as gameClock from '../src/game-clock'
import { escapeFire } from '../src/director/fire'

function patchExports (modPath: string, overrides: Record<string, any>): () => void {
  const resolved = require.resolve(modPath)
  const mod = require.cache[resolved] || (require(modPath), require.cache[resolved])!
  const orig = mod.exports
  const clone: Record<string, any> = {}
  for (const key of Object.keys(orig)) clone[key] = orig[key]
  Object.assign(clone, overrides)
  mod.exports = clone
  return () => { mod.exports = orig }
}

describe('Wave 200 Nether: 3x2x3 immediate fire punch, fortress deck boxIn-first ne_burrow & 10-bl. LOS Brute watch', () => {
  it('W200-1a: escapeFire in Nether immediately punches touching & adjacent 3x2x3 fire blocks in 0 ticks without failing некуда (w199-l25 s1@12.1m)', async () => {
    const timer = gameClock.activate(new gameClock.GameClock({ manual: true, epoch: 0 }))
    try {
      const lit = new Set(['32,73,-12', '33,73,-12'])
      let walkForwardCalls = 0
      let equipCalls = 0
      const dugCoords: string[] = []
      const bot: any = new EventEmitter()
      bot.entity = { id: 1, position: new Vec3(32.75, 73, -11.5), yaw: 0, pitch: 0, onGround: true }
      bot.game = { dimension: 'the_nether' }
      bot.heldItem = { name: 'cooked_mutton', count: 6 }
      bot.inventory = { items: () => [bot.heldItem] }
      bot.equip = async () => { equipCalls++ }
      bot.lookAt = async () => {}
      bot.setControlState = (k: string, on: boolean) => { if (k === 'forward' && on) walkForwardCalls++ }
      bot.clearControlStates = () => {}
      bot.blockAt = (p: any) => {
        const q = p.floored()
        const k = `${q.x},${q.y},${q.z}`
        if (q.y < 73) return { name: 'netherrack', boundingBox: 'block', position: q }
        if (lit.has(k)) return { name: 'fire', boundingBox: 'empty', position: q }
        return { name: 'air', boundingBox: 'empty', position: q }
      }
      bot.dig = async (b: any) => {
        if (b?.name === 'fire' && b.position) {
          const k = `${b.position.x},${b.position.y},${b.position.z}`
          lit.delete(k)
          dugCoords.push(k)
        }
      }

      const done = escapeFire({ bot }, { aborted: false, onAbort: [] })
      for (let n = 0; n < 20; n++) { timer.advanceTicks(1); await new Promise(r => setImmediate(r)) }
      const res = await done
      assert.equal(res.status, 'done', `escapeFire in Nether must succeed via immediate fire punch; got ${JSON.stringify(res)}`)
      assert.equal(res.detail.escaped, true)
      assert.equal(res.detail.plan, 'punch-fire')
      assert.ok(dugCoords.includes('33,73,-12'), `must extinguish hitbox-touching adjacent fire at 33,73,-12; dug=${JSON.stringify(dugCoords)}`)
      assert.equal(walkForwardCalls, 0, 'must punch touching fire in 0 ticks BEFORE wasting 1.2s in safe-step/retreat')
      assert.equal(equipCalls, 0, 'must never swap held food/shield when punching fire')
    } finally {
      timer.dispose()
      gameClock.activate(null)
    }
  })

  it('W200-1b: coverHere (ne_burrow) on open fortress brick deck at hp=8 under Blazes calls fortify.boxIn BEFORE seal() (w199-l3 s4@80.7m)', async () => {
    const order: string[] = []
    const restoreFortify = patchExports('../src/fortify', {
      boxIn: async () => {
        order.push('boxIn')
        return { sealed: true, placed: 9, cell: new Vec3(50, 55, -169), plan: [] }
      },
      enclosure: () => ({ sealed: true, walls: 8, roof: true }),
      patch: async () => 0
    })
    const restoreD = patchExports('../src/endportal-descent', {
      seen: (_bot: any, p: any) => {
        if (Math.floor(p.y) === 54) return { name: 'nether_bricks', boundingBox: 'block', position: p }
        return { name: 'air', boundingBox: 'empty', position: p }
      },
      placeAt: async () => { order.push('seal.placeAt'); return false }
    })
    const restoreLava = patchExports('../src/tactics/lava-escape', {
      inLava: () => false
    })
    const ncResolved = require.resolve('../src/nether-cover')
    const prevNc = require.cache[ncResolved]
    delete require.cache[ncResolved]
    const nc = require('../src/nether-cover') as typeof import('../src/nether-cover')

    try {
      const pos = new Vec3(50.5, 55, -168.5)
      const bot: any = {
        entity: { position: pos, yaw: 0, pitch: 0, onGround: true, isOnFire: false, metadata: [0], effects: {} },
        game: { dimension: 'the_nether' },
        registry: { effectsByName: { fire_resistance: { id: 12 }, wither: { id: 20 } } },
        health: 8,
        food: 20,
        entities: {
          1: { id: 1, name: 'blaze', position: new Vec3(55.5, 57, -168.5), isValid: true }
        },
        inventory: {
          items: () => [{ name: 'netherrack', count: 120 }, { name: 'iron_sword', count: 1 }]
        },
        blockAt: (p: any) => {
          if (Math.floor(p.y) === 54) return { name: 'nether_bricks', boundingBox: 'block', position: p }
          return { name: 'air', boundingBox: 'empty', position: p }
        }
      }
      const res: any = await nc.coverHere({ bot, mcData: {} }, { aborted: false, onAbort: [] })
      assert.equal(res.ok, true)
      assert.equal(res.sealed, true)
      assert.deepEqual(order, ['boxIn'], `must call fortify.boxIn FIRST before seal.placeAt on open fortress brick deck; order=${JSON.stringify(order)}`)
    } finally {
      if (prevNc) require.cache[ncResolved] = prevNc
      else delete require.cache[ncResolved]
      restoreFortify()
      restoreD()
      restoreLava()
    }
  })

  it('W200-2: bastion mineLoop 200ms watch immediately aborts on LOS Piglin Brute <=10 bl. even at hp=20, while ignoring walled-off Brutes (w199-l3 s1@44.7m)', async () => {
    let boreAborted = false
    let bruteVisible = false
    let triggerBruteDuringBore = false
    const restoreNC = patchExports('../src/nether-cover', {
      blind: () => true,
      closedBore: async (_s: any, sub: any) => {
        if (triggerBruteDuringBore) setTimeout(() => { bruteVisible = true }, 20)
        await new Promise<void>(resolve => {
          const t = setTimeout(resolve, 420)
          sub.onAbort.push(() => { clearTimeout(t); resolve() })
        })
        boreAborted = !!sub.aborted
        return { ok: false, moved: 0, down: 0, dug: 0, why: sub.aborted ? 'aborted' : 'done' }
      }
    })
    const restorePG = patchExports('../src/bastion/predict-gold', {
      predictGoldAsync: async () => ({ start: { all: [] }, gold: [], pieces: [] }),
      eatIfHungry: async () => {}
    })
    const restoreTN = patchExports('../src/tunnel', {
      lowPicks: () => 1,
      lowUses: () => 120,
      highPickUses: () => 200,
      restockPicks: async () => 0,
      pickBudget: () => ({ craftable: 0 })
    })
    const restoreTake = patchExports('../src/bastion/take-gold-block', {
      mobs: (_b: any, name: string) => name === 'piglin_brute' ? [{ id: 9, name: 'piglin_brute', position: new Vec3(6, 52, 0) }] : [],
      seesMob: () => bruteVisible,
      goldWorn: () => true
    })
    const rlResolved = require.resolve('../src/bastion/run-loop')
    const prevRl = require.cache[rlResolved]
    delete require.cache[rlResolved]
    const runLoop = require('../src/bastion/run-loop') as typeof import('../src/bastion/run-loop')

    const makeBx = () => {
      const pos = new Vec3(0, 52, 0)
      const bot: any = {
        entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        game: { dimension: 'the_nether', minY: 0, height: 128 },
        world: { getColumn: () => null },
        registry: {
          blocksByName: new Proxy({}, { get: () => ({ id: 1 }) }),
          blocks: new Proxy({}, { get: () => ({ id: 1, name: 'netherrack' }) })
        },
        health: 20,
        food: 20,
        entities: {},
        inventory: {
          items: () => [{ name: 'stone_pickaxe', count: 1 }],
          slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots', count: 1 }]
        },
        blockAt: () => ({ name: 'netherrack', boundingBox: 'block', position: pos }),
        findBlocks: () => [],
        clearControlStates: () => {},
        pathfinder: { setGoal: () => {} }
      }
      const st: any = {
        gold: new Map(), chestSeen: new Map(), looted: new Set(), pred: new Map(),
        bricks: new Set(), skip: new Map(), probes: 0, sealed: true, entryDone: true,
        sealedDone: false, notRecognized: false, surveyDug: 0,
        blocks: 0, bribed: 0, traded: 0, chests: [], gained: {},
        fights: [], tossed: [], hurts: [], plans: [], been: [], visited: new Set()
      }
      return {
        session: { bot, mcData: { blocksByName: {} } },
        bot,
        ctl: { aborted: false, onAbort: [] },
        st,
        p: { gold: 32 },
        wantPearls: 12,
        wantObs: 10,
        wantFire: 0,
        gold0: 0, pearls0: 0, obs0: 0, fire0: 0,
        center: new Vec3(20, 52, 0),
        deadline: gameClock.now() + 90000,
        barter: false,
        trade: { done: false, traded: 0 },
        ret: null as any
      }
    }

    try {
      // Part A: Brute appears in direct LOS at 6 bl. mid-probe while hp=20 -> immediate abort before 1st hit!
      boreAborted = false
      bruteVisible = false
      triggerBruteDuringBore = true
      const a = makeBx()
      await runLoop.mineLoop(a as any)
      assert.equal(boreAborted, true, '200ms watch must abort active closedBore immediately when Brute enters LOS <=10 bl.')
      assert.ok(a.ret && /брут рядом/.test(String(a.ret.stopped || '')), `mineLoop must report brute abort: ${JSON.stringify(a.ret)}`)

      // Part B: Brute behind solid wall (seesMob=false) must NOT trigger bruteCloseBail!
      boreAborted = false
      bruteVisible = false
      triggerBruteDuringBore = false
      const b = makeBx()
      setTimeout(() => { b.ctl.aborted = true; for (const fn of b.ctl.onAbort) fn() }, 260)
      await runLoop.mineLoop(b as any)
      assert.equal(b.ret, null, 'walled-off Brute (seesMob=false) must NOT trigger bruteCloseBail')
    } finally {
      if (prevRl) require.cache[rlResolved] = prevRl
      else delete require.cache[rlResolved]
      restoreNC()
      restorePG()
      restoreTN()
      restoreTake()
    }
  })
})

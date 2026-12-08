'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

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

test('W25-1a (w24-l3-fullrun slot-4@136.3m): chooseBurrowSealBlock prefers fireproof cobblestone over flammable oak_planks and shouldBurrowInNether rejects onFire', () => {
  const { chooseBurrowSealBlock, shouldBurrowInNether } = require('../campaign/nether-trip')

  // Slot-4 inventory: oak_planks + cobblestone + healthy pickaxe -> must choose fireproof cobblestone, NOT flammable oak_planks!
  assert.equal(chooseBurrowSealBlock({ oak_planks: 12, cobblestone: 32 }, 120), 'cobblestone')
  // Fireproof soft blocks still beat cobblestone
  assert.equal(chooseBurrowSealBlock({ oak_planks: 12, netherrack: 4, cobblestone: 32 }, 120), 'netherrack')
  assert.equal(chooseBurrowSealBlock({ oak_planks: 12, crimson_planks: 4, cobblestone: 32 }, 120), 'crimson_planks')
  // Last resort: only flammable planks and 0 pick swings -> falls back to oak_planks
  assert.equal(chooseBurrowSealBlock({ oak_planks: 8, cobbled_deepslate: 32 }, 0), 'oak_planks')

  // Burning at portal -> must NOT self-seal into a 1x2 box
  const onFireRes = shouldBurrowInNether({
    why: 'прибытие: сразу в укрытие',
    requireThreat: false,
    inventory: { cobblestone: 32 },
    pickSwings: 100,
    onFire: true
  })
  assert.equal(onFireRes.allow, false)
  assert.equal(onFireRes.reason, 'in-fire')
})

test('W25-1b (w24-l3-fullrun slot-4): netherArrival escapes fire and skips 480s ne_gold_first when burning or injured on arrival', async () => {
  const prevGoldFirst = process.env.ND_NE_GOLD_FIRST
  process.env.ND_NE_GOLD_FIRST = '1'
  const calls: Array<{ method: string; params: any }> = []
  const fakeState: any = {
    dimension: 'the_nether',
    health: 20,
    food: 20,
    pos: { x: 68, y: 49, z: -13 },
    inventory: { oak_planks: 8, cobblestone: 32, stone_pickaxe: 1 },
    tactics: { threatLevel: 0 }
  }
  const fakeSit: any = { inLava: false, onFire: false, foes: 0, fight: { order: [] } }

  const restore = [
    stubModule('../campaign/state', {
      state: fakeState,
      sit: fakeSit,
      died: false,
      known: { netherPortal: { x: 68, y: 49, z: -13 } }
    }),
    stubModule('../campaign/queries', {
      have: (k: any) => (typeof k === 'string' ? fakeState.inventory[k] || 0 : 1),
      dim: () => fakeState.dimension,
      goldOn: () => false,
      shieldOn: () => false,
      lighter: () => true,
      fireResReady: () => false,
      RAW: /raw_/,
      LOGS: /_log$/,
      planksFor: () => 'oak_planks'
    }),
    stubModule('../campaign/observe', {
      refresh: async () => {},
      sense: async () => {},
      readMemory: async () => {}
    }),
    stubModule('../campaign/act', {
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'ne_gold_first' && params.look) {
          // Simulate portal-side fire damage during initial look (exactly like slot-4: 20 -> 15 + onFire)
          fakeState.health = 15
          fakeSit.onFire = true
        }
        return { status: 'done', detail: {} }
      }
    }),
    stubModule('../campaign/log', { log: () => {} })
  ]
  const fresh = reloadFresh('../campaign/nether-trip')
  try {
    await fresh.mod.netherArrival()
    assert.ok(calls.some(c => c.method === 'escape_fire'), `expected escape_fire on portal fire damage (calls=${JSON.stringify(calls)})`)
    assert.equal(calls.some(c => c.method === 'ne_burrow'), false, 'must NOT burrow while sit.onFire=true')
    assert.equal(calls.some(c => c.method === 'ne_gold_first' && !c.params?.look), false, 'must NOT launch 480s ne_gold_first while burning / hp=15')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevGoldFirst === undefined) delete process.env.ND_NE_GOLD_FIRST; else process.env.ND_NE_GOLD_FIRST = prevGoldFirst
  }
})

test('W25-1c (w24-l3-fullrun slot-3 & w24-l2-bastion slot-3,4): noGiveupNether breaks 3-block oscillation via nether_tunnel and reports progress', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const progressNotes: string[] = []
  const fakeState: any = {
    dimension: 'the_nether',
    health: 20,
    food: 20,
    pos: { x: -74, y: 76, z: 21 },
    inventory: { iron_pickaxe: 1, cobblestone: 48 },
    tactics: { threatLevel: 0 }
  }
  const fakeSit: any = { inLava: false, onFire: false, foes: 0, fight: { order: [] } }

  const restore = [
    stubModule('../campaign/state', {
      state: fakeState,
      sit: fakeSit,
      died: false,
      known: { netherPortal: { x: 6, y: 64, z: 9 } }
    }),
    stubModule('../campaign/queries', {
      have: (k: any) => (k instanceof RegExp ? (k.test('iron_pickaxe') ? 1 : 0) : (fakeState.inventory[k] || 0)),
      dim: () => fakeState.dimension,
      goldOn: () => true,
      shieldOn: () => false,
      lighter: () => true,
      fireResReady: () => false,
      RAW: /raw_/,
      LOGS: /_log$/,
      planksFor: () => 'oak_planks'
    }),
    stubModule('../campaign/observe', {
      refresh: async () => {},
      sense: async () => {},
      readMemory: async () => {}
    }),
    stubModule('../campaign/nether-plan', {
      noteNetherRecovery: () => {},
      rodsWanted: () => false,
      netherRetryState: () => 'r',
      netherFailureState: () => 'f',
      netherSupply: { netherToolsReady: () => true, replenishNetherTools: async () => ({ ready: true }) },
      netherSupplyState: () => ({ pickSwings: 200, inventory: fakeState.inventory })
    }),
    stubModule('../campaign/act', {
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'ne_recover') {
          return { status: 'done', detail: { chosen: { kind: 'trail', key: 'trail:1' }, progressed: false, why: 'осцилляция в радиусе 3 бл. — не прогресс' } }
        }
        if (method === 'nether_tunnel') {
          // Tunnel moves bot 18 blocks out of stuck pocket
          fakeState.pos = { x: fakeState.pos.x + 18, y: fakeState.pos.y, z: fakeState.pos.z }
          return { status: 'done', detail: { ok: true } }
        }
        return { status: 'done', detail: {} }
      }
    }),
    stubModule('../campaign/log', { log: () => {} })
  ]
  const fresh = reloadFresh('../campaign/nether-trip')
  try {
    // 1st empty ne_recover: streak=1 (no tunnel yet)
    await fresh.mod.noGiveupNether((why: string) => progressNotes.push(why))
    assert.equal(calls.filter(c => c.method === 'nether_tunnel').length, 0)
    // 2nd empty ne_recover: streak=2 -> triggers nether_tunnel escape and calls onProgress!
    await fresh.mod.noGiveupNether((why: string) => progressNotes.push(why))
    assert.equal(calls.filter(c => c.method === 'nether_tunnel').length, 1, '2nd oscillating ne_recover must launch nether_tunnel escape')
    assert.equal(progressNotes.length, 1, 'successful tunnel move >=6 blocks must invoke onProgress to reset recovery counter')
    assert.match(progressNotes[0], /штрек вывел из осцилляции/)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W25-1d (w24-l3-fullrun slot-3@80m & w24-l2-bastion slot-4): stages/nether.ts clears stale known.fortress and allows sideEvery=4 / emptyGoldDone side-switch', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.match(src, /\/крепости в памяти нет\/\.test\(spErr\)/, 'must detect missing daemon fortress memory on mode=spawner')
  assert.match(src, /known\.fortress = null/, 'must clear stale known.fortress instead of looping 12x ne_recover')
  assert.match(src, /const emptyGoldDone = !got && \/золото кончилось\/\.test/, 'must recognize zero-dig empty gold stops in bastion')
  assert.match(src, /const deferNoGainAt = hasPredGold && !emptyGoldDone/, 'must not wipe bs.noGain at 3 before sideEvery=4 runs')
})

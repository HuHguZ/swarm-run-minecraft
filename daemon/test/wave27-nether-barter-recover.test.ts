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

test('W27-1a (w26-l2-bastion slot-1: 36 gold ingots, 0 picks, 0 barter): stages/nether.ts forces carriedTrade when noPickForMoreGold and converts gold_block->gold_ingot', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.match(src, /const noPickForMoreGold = !have\(\/\^\(iron\|diamond\|netherite\)_pickaxe\$\/\) \|\| \(netherSupplyState\(\)\.pickSwings \|\| 0\) < 15/)
  assert.match(src, /\(noPickForMoreGold \|\| process\.env\.ND_BASTION_HYP_FOCUS === '0'/)
  assert.match(src, /if \(carriedTrade && have\('gold_ingot'\) < 8 && have\('gold_block'\) > 0/)
})

test('W27-1b (w26-l2-bastion slot-4@22..24m: brute outside wall at 82,79,17): noGiveupNether tunnels AWAY from brute even with foes>0', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const progressNotes: string[] = []
  const fakeState: any = {
    dimension: 'the_nether',
    health: 20,
    food: 20,
    pos: { x: 83, y: 79, z: 17 },
    inventory: { iron_pickaxe: 1, cobblestone: 48 },
    tactics: { threatLevel: 2 } // brute right outside the wall!
  }
  const fakeSit: any = { inLava: false, onFire: false, foes: 1, fight: { order: [{ name: 'piglin_brute', dist: 4 }] } }

  const restore = [
    stubModule('../campaign/state', { state: fakeState, sit: fakeSit, died: false, known: { netherPortal: { x: 6, y: 85, z: -7 } } }),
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
    stubModule('../campaign/observe', { refresh: async () => {}, sense: async () => {}, readMemory: async () => {} }),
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
          return {
            status: 'done',
            detail: {
              chosen: { kind: 'dig', key: 'dig:82,79,17:netherrack', target: { x: 82, y: 79, z: 17 } },
              progressed: false,
              why: 'piglin_brute: проём немедленно закрыт'
            }
          }
        }
        if (method === 'nether_tunnel') {
          fakeState.pos = { x: fakeState.pos.x + 12, y: fakeState.pos.y, z: fakeState.pos.z }
          return { status: 'done', detail: { ok: true } }
        }
        return { status: 'done', detail: {} }
      }
    }),
    stubModule('../campaign/log', { log: () => {} })
  ]
  const fresh = reloadFresh('../campaign/nether-trip')
  try {
    await fresh.mod.noGiveupNether((w: string) => progressNotes.push(w))
    await fresh.mod.noGiveupNether((w: string) => progressNotes.push(w))
    const tunnels = calls.filter(c => c.method === 'nether_tunnel')
    assert.equal(tunnels.length, 1, 'must launch sealed nether_tunnel even when brute is outside wall (foes=1)')
    assert.ok(tunnels[0].params.x > 83, `must tunnel AWAY from brute at x=82 (+X direction, got target x=${tunnels[0].params.x})`)
    assert.equal(progressNotes.length, 1, 'successful escape tunnel must call onProgress')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W27-1c (w26-l2-bastion slot-2@17..18m: 0 picks sealed in pocket): noGiveupNether calls unstuck after failed explore and reports progress', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const progressNotes: string[] = []
  const fakeState: any = {
    dimension: 'the_nether',
    health: 20,
    food: 20,
    pos: { x: -17, y: 72, z: 88 },
    inventory: { cobblestone: 32 }, // 0 pickaxes!
    tactics: { threatLevel: 0 }
  }
  const fakeSit: any = { inLava: false, onFire: false, foes: 0, fight: { order: [] } }

  const restore = [
    stubModule('../campaign/state', { state: fakeState, sit: fakeSit, died: false, known: { netherPortal: { x: -16, y: 79, z: 8 } } }),
    stubModule('../campaign/queries', {
      have: (k: any) => (k instanceof RegExp ? 0 : (fakeState.inventory[k] || 0)),
      dim: () => fakeState.dimension,
      goldOn: () => true,
      shieldOn: () => false,
      lighter: () => true,
      fireResReady: () => false,
      RAW: /raw_/,
      LOGS: /_log$/,
      planksFor: () => 'oak_planks'
    }),
    stubModule('../campaign/observe', { refresh: async () => {}, sense: async () => {}, readMemory: async () => {} }),
    stubModule('../campaign/nether-plan', {
      noteNetherRecovery: () => {},
      rodsWanted: () => false,
      netherRetryState: () => 'r',
      netherFailureState: () => 'f',
      netherSupply: { netherToolsReady: () => false, replenishNetherTools: async () => ({ ready: false }) },
      netherSupplyState: () => ({ pickSwings: 0, inventory: fakeState.inventory })
    }),
    stubModule('../campaign/act', {
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'ne_recover') return { status: 'done', detail: { chosen: { kind: 'trail', key: 't1' }, progressed: false, why: 'осцилляция' } }
        if (method === 'explore') return { status: 'done', detail: { note: 'пути нет ни в одну из 8 сторон' } }
        if (method === 'unstuck') {
          fakeState.pos = { x: -17, y: 72, z: 84 } // broke out 4 blocks!
          return { status: 'done', detail: { ok: true } }
        }
        return { status: 'done', detail: {} }
      }
    }),
    stubModule('../campaign/log', { log: () => {} })
  ]
  const fresh = reloadFresh('../campaign/nether-trip')
  try {
    await fresh.mod.noGiveupNether((w: string) => progressNotes.push(w))
    await fresh.mod.noGiveupNether((w: string) => progressNotes.push(w))
    assert.ok(calls.some(c => c.method === 'unstuck'), 'must invoke unstuck when sealed in pocket with 0 pickaxes')
    assert.equal(progressNotes.length, 1, 'unstuck escape >=3 blocks must report progress')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

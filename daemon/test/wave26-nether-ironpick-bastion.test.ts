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

test('W26-1a (w25-l3-fullrun slot-1): enterNether smelts raw_iron and crafts iron_pickaxe in OW before entering Nether even without ND_OW_NETHER_STICKS', async () => {
  const prevSticks = process.env.ND_OW_NETHER_STICKS
  delete process.env.ND_OW_NETHER_STICKS
  const crafted: string[] = []
  let smelted = 0
  const fakeState: any = {
    dimension: 'overworld',
    health: 20,
    food: 20,
    pos: { x: 26, y: 64, z: 14 },
    inventory: { raw_iron: 3, stick: 4, crafting_table: 1, flint_and_steel: 1, oak_planks: 8 },
    tactics: { threatLevel: 0 }
  }
  const fakeSit: any = { inLava: false, onFire: false, foes: 0, fight: { order: [] } }

  const restore = [
    stubModule('../campaign/state', {
      state: fakeState,
      sit: fakeSit,
      died: false,
      strategyInterrupted: false,
      known: { portal: { x: 26, y: 64, z: 14 }, bastions: [{ x: 99, y: 43, z: 48 }] },
      ironChestTried: true
    }),
    stubModule('../campaign/queries', {
      have: (k: any) => {
        if (k instanceof RegExp) return Object.entries(fakeState.inventory).reduce((n, [name, cnt]) => n + (k.test(name) ? (cnt as number) : 0), 0)
        return fakeState.inventory[k] || 0
      },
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
    stubModule('../campaign/stages/table', { READY: { nether: () => true }, fightReady: () => true, owFastTrack: () => false }),
    stubModule('../campaign/kit', {
      eatTo: async () => true,
      sticks: async (n: number) => { fakeState.inventory.stick = (fakeState.inventory.stick || 0) + n },
      smeltAll: async (_raw: string, out: string, opts: any = {}) => {
        const cnt = Math.min(fakeState.inventory.raw_iron || 0, opts.max || 3)
        fakeState.inventory.raw_iron -= cnt
        fakeState.inventory[out] = (fakeState.inventory[out] || 0) + cnt
        smelted += cnt
      },
      craft: async (item: string) => {
        crafted.push(item)
        if (item === 'iron_pickaxe' && (fakeState.inventory.iron_ingot || 0) >= 3) {
          fakeState.inventory.iron_ingot -= 3
          fakeState.inventory.iron_pickaxe = 1
          return true
        }
        return false
      }
    }),
    stubModule('../campaign/act', { act: async () => ({ status: 'done', detail: { went: true } }) }),
    stubModule('../campaign/log', { log: () => {} })
  ]
  const fresh = reloadFresh('../campaign/nether-trip')
  try {
    await fresh.mod.enterNether()
    assert.equal(smelted, 3, 'must smelt 3 raw_iron before entering Nether')
    assert.ok(crafted.includes('iron_pickaxe'), `must craft iron_pickaxe in OW before entering Nether (crafted=${JSON.stringify(crafted)})`)
    assert.equal(fakeState.inventory.iron_pickaxe, 1)
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
    if (prevSticks === undefined) delete process.env.ND_OW_NETHER_STICKS; else process.env.ND_OW_NETHER_STICKS = prevSticks
  }
})

test('W26-1b (w25-l2-bastion slot-1 & slot-3): tryNetherPickRecovery upgrades iron_ingot->iron_pickaxe with wantIron and gathers stem for stone_pickaxe when 0 picks', async () => {
  const crafted: string[] = []
  const mined: string[] = []
  const fakeState: any = {
    dimension: 'the_nether',
    health: 20,
    food: 20,
    pos: { x: -76, y: 69, z: 34 },
    inventory: { stone_pickaxe: 1, iron_ingot: 6, crafting_table: 1, stick: 2 },
    tactics: { threatLevel: 0 }
  }
  const fakeSit: any = { inLava: false, onFire: false, foes: 0, fight: { order: [] } }

  const restore = [
    stubModule('../campaign/state', { state: fakeState, sit: fakeSit, died: false, known: {} }),
    stubModule('../campaign/queries', {
      have: (k: any) => {
        if (k instanceof RegExp) return Object.entries(fakeState.inventory).reduce((n, [name, cnt]) => n + (k.test(name) ? (cnt as number) : 0), 0)
        return fakeState.inventory[k] || 0
      },
      dim: () => fakeState.dimension,
      goldOn: () => true,
      shieldOn: () => false,
      lighter: () => true,
      fireResReady: () => false,
      RAW: /raw_/,
      LOGS: /_log$/,
      planksFor: () => 'crimson_planks'
    }),
    stubModule('../campaign/observe', { refresh: async () => {}, sense: async () => {}, readMemory: async () => {} }),
    stubModule('../campaign/kit', {
      eatTo: async () => true,
      sticks: async (n: number) => {
        fakeState.inventory.crimson_planks = Math.max(0, (fakeState.inventory.crimson_planks || 0) - 2)
        fakeState.inventory.stick = (fakeState.inventory.stick || 0) + n
      },
      smeltAll: async () => {},
      craft: async (item: string, count = 1) => {
        crafted.push(item)
        if (item === 'crimson_planks') { fakeState.inventory.crimson_stem = 0; fakeState.inventory.crimson_planks = (fakeState.inventory.crimson_planks || 0) + count; return true }
        if (item === 'iron_pickaxe') { fakeState.inventory.iron_pickaxe = 1; return true }
        if (item === 'stone_pickaxe') { fakeState.inventory.stone_pickaxe = 1; return true }
        return true
      }
    }),
    stubModule('../campaign/act', {
      act: async (method: string, params: any = {}) => {
        if (method === 'mine') {
          mined.push(String(params.block || ''))
          fakeState.inventory.crimson_stem = (fakeState.inventory.crimson_stem || 0) + 1
        }
        return { status: 'done', detail: {} }
      }
    }),
    stubModule('../campaign/log', { log: () => {} })
  ]
  const fresh = reloadFresh('../campaign/nether-trip')
  try {
    // Slot-1 case: has stone_pickaxe + iron_ingot×6 -> wantIron:true upgrades to iron_pickaxe!
    const up = await fresh.mod.tryNetherPickRecovery({ wantIron: true })
    assert.equal(up.recovered, true)
    assert.equal(up.crafted, 'iron_pickaxe')

    // Slot-3 case: 0 picks, cobblestone×48, crafting_table×1, 0 wood -> mines 1 crimson_stem and crafts stone_pickaxe!
    fakeState.inventory = { cobblestone: 48, crafting_table: 1 }
    const st = await fresh.mod.tryNetherPickRecovery()
    assert.equal(st.recovered, true)
    assert.equal(st.crafted, 'stone_pickaxe')
    assert.ok(mined.some(b => /crimson_stem/.test(b)), 'must gather stem for stone_pickaxe when carrying cobblestone')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W26-1c (w25-l2-bastion slot-3 & slot-4): noGiveupNether avoids instant-match netherrack explore and bastion side-switch uses sealed nether_tunnel only', () => {
  const tripSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/nether-trip.ts'), 'utf8')
  const netherSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.doesNotMatch(tripSrc, /explore',\s*\{\s*block:\s*'netherrack'/, 'noGiveupNether must not run explore(netherrack) that matches floor immediately')
  assert.match(tripSrc, /crimson_stem,warped_stem,warped_nylium,crimson_nylium/, 'noGiveupNether explore must seek stems/nylium to actually move & recover picks')
  assert.match(netherSrc, /async function ensureOwIronPickaxeForBastion/, 'stages/nether.ts must ensure OW iron_pickaxe before bastion entry')
  assert.match(netherSrc, /обхожу бастион закрытым штреком[\s\S]{0,120}act\('nether_tunnel'/, 'bastion side-switch must use sealed nether_tunnel directly without open-air goto into piglin_brute')
})

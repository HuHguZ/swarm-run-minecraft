'use strict'
import test = require('node:test')
import { navigationMode } from './fixtures/navigation'
import assert = require('node:assert/strict')
import path = require('node:path')
import fs = require('node:fs')
import * as vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'
import { toolKindFor } from '../src/items'
import * as tools from '../src/tools'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : local(id), mod, full, path.dirname(full))
  return mod.exports
}

test('W165-1: nether_wart_block/shroomlight/stems never trigger false BASTION_SEARCH_SUPPLY while pickaxe blocks still preserve iron pick', async () => {
  assert.equal(toolKindFor('nether_wart_block'), null)
  assert.equal(toolKindFor('warped_wart_block'), null)
  assert.equal(toolKindFor('shroomlight'), null)
  assert.equal(toolKindFor('crimson_roots'), null)
  assert.equal(toolKindFor('crimson_stem'), 'axe')
  assert.equal(toolKindFor('warped_hyphae'), 'axe')
  assert.equal(toolKindFor('deepslate'), 'pickaxe')
  assert.equal(toolKindFor('netherrack'), 'pickaxe')

  const stonePick = { name: 'stone_pickaxe', type: 10, slot: 1, maxDurability: 131, durabilityUsed: 5 }
  const ironPick = { name: 'iron_pickaxe', type: 11, slot: 2, maxDurability: 250, durabilityUsed: 0 }
  const cobble = { name: 'cobblestone', type: 12, slot: 3 }
  const items: any[] = [stonePick, ironPick, cobble]
  let dugCount = 0
  const bot: any = {
    game: { dimension: 'the_nether' },
    heldItem: stonePick,
    inventory: { items: () => items },
    async equip (it: any) { bot.heldItem = it },
    async unequip () { bot.heldItem = null },
    dig: async () => { dugCount++ }
  }
  bot._ndBastionSearchReserve = true
  bot._ndToolFilter = (it: any) => it.name !== 'iron_pickaxe'
  tools.install(bot)

  // Exact s1@54m scenario: stone_pickaxe x3 + iron_pickaxe x1 digging nether_wart_block (hoe material, pickaxe is NOT faster than hand -> bestFor.item === null)
  const wartBlock = {
    name: 'nether_wart_block',
    material: 'mineable/hoe',
    hardness: 1,
    diggable: true,
    digTime: () => 1500,
    canHarvest: () => true
  }
  await bot.dig(wartBlock, true)
  assert.equal(dugCount, 1, 'nether_wart_block must dig cleanly without throwing BASTION_SEARCH_SUPPLY')

  // True pickaxe block with only filtered-out iron_pickaxe still enforces BASTION_SEARCH_SUPPLY
  items.shift() // remove stone_pickaxe
  const deepslate = {
    name: 'deepslate',
    material: 'mineable/pickaxe',
    hardness: 3,
    diggable: true,
    digTime: () => 15000,
    canHarvest: () => false
  }
  await assert.rejects(bot.dig(deepslate, true), /BASTION_SEARCH_SUPPLY/)
})

test('W165-2: bastion run-approach stops walkToSite retry loop after Hoglin burrow and refuses open launch when Hoglin is already within 14 bl.', async () => {
  const approachSrc = [
    declSource(require.resolve('../src/bastion/run-approach'), 'approachFoeNear'),
    declSource(require.resolve('../src/bastion/run-approach'), 'walkLava'),
    declSource(require.resolve('../src/bastion/run-approach'), 'walkToSite')
  ].join('\n\n')

  function makeHarness (opts: { preHoglin?: boolean; midHoglin?: boolean }) {
    const pos = new Vec3(103, 65, -38)
    const rec = { x: 137, y: 72, z: 36 }
    let walkCalls = 0
    const burrows: string[] = []
    const entities: Record<string, any> = opts.preHoglin
      ? { h1: { name: 'hoglin', position: new Vec3(108, 65, -34), isValid: true } }
      : {}
    const timers: Array<() => void> = []
    const bot: any = {
      entity: { position: pos, isOnFire: false },
      health: 20,
      entities,
      inventory: {
        slots: { 8: { name: 'golden_boots' } },
        items: () => [{ name: 'stone_pickaxe', count: 3 }]
      },
      pathfinder: { setGoal () {} }
    }
    const ctx = cjsContext({
      Vec3,
      BASTION_REACH: 48,
      entities: () => Object.entries(entities).map(([id, e]) => ({ id, name: e.name, seen: true })),
      log () {},
      sleep: async () => {},
      gameClock: {
        now: () => 1000,
        setInterval: (fn: any) => { timers.push(fn); return timers.length },
        clearInterval: () => {}
      },
      inLava: () => false,
      lavaEscape: async () => true,
      lavaEscapeDeep: async () => true,
      fireRes: () => 0,
      drinkFireRes: async () => 'ok',
      effectOn: () => false,
      goldWorn: () => true,
      isAggressivePiglin: () => false,
      burrow: async (_s: any, _c: any, _st: any, why: string) => { burrows.push(why); return { ok: true } },
      require: (id: string) => {
        if (id.includes('nether-cover')) return { blind: () => true }
        return require(id)
      }
    })
    const fns = vm.runInNewContext(`${approachSrc}; ({ walkLava, walkToSite })`, ctx)
    const bx: any = {
      session: { bot },
      ctl: { aborted: false },
      p: { tripSeconds: 0 },
      bot,
      st: {},
      rec,
      deadline: 900000
    }
    const a: any = {
      nearG: null,
      goal: rec,
      V: null,
      strict0: false,
      routed: false,
      walkToward: async (_s: any, sub: any) => {
        walkCalls++
        if (opts.midHoglin) {
          entities.h2 = { name: 'hoglin', position: new Vec3(107, 65, -35), isValid: true }
          for (const fn of timers.slice()) fn()
        }
        return { ok: false, aborted: sub.aborted }
      }
    }
    return { fns, bx, a, getWalkCalls: () => walkCalls, burrows }
  }

  // Case A: Hoglin spotted mid-walkLava -> burrows once, sets foeAborted, walkToSite does NOT loop 3 more times
  const h1 = makeHarness({ midHoglin: true })
  await h1.fns.walkToSite(h1.bx, h1.a)
  assert.equal(h1.getWalkCalls(), 1, 'walkToSite must NOT re-enter walkLava after Hoglin burrow')
  assert.equal(h1.a.foeAborted, 'hoglin')
  assert.equal(h1.burrows.length, 1)

  // Case B: Hoglin already within 14 bl. before walkToSite -> burrows immediately, 0 open walkToward calls
  const h2 = makeHarness({ preHoglin: true })
  await h2.fns.walkToSite(h2.bx, h2.a)
  assert.equal(h2.getWalkCalls(), 0, 'walkToSite must NOT launch open walk when Hoglin is already within 14 bl.')
  assert.equal(h2.a.foeAborted, 'hoglin')
  assert.equal(h2.burrows.length, 1)
})

for (const [nav, knowledge] of [['0', 'rsg'], ['1', 'ssg'], ['1', 'rsg']] as const) test(`W165-3: fortress/legs legTo keeps cover and aborts open walk on piglin sighting (ND_USE_NAV=${nav}, ${knowledge})`, async t => {
  navigationMode(t, nav === '1', knowledge)
  const calls: string[] = []
  let seen: any[] = []
  let biome = 'crimson_forest'
  let midLegTrigger = false
  const intervals: Array<() => void> = []
  const openLeg = (name: string) => async (_bot: any, sub: any) => {
    calls.push(name)
    if (midLegTrigger) {
      seen = [{ seen: true, name: 'piglin', dist: 16 }]
      for (const fn of intervals.slice()) fn()
      assert.equal(sub.aborted, true, 'the active movement must observe cancellation')
    }
    return sub.aborted ? { ok: false, status: 'aborted', error: 'aborted' } : { ok: true, status: 'reached' }
  }

  const mod = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
    '../game-clock': {
      now: () => 0,
      setTimeout: (fn: any) => fn(),
      setInterval: (fn: any) => { intervals.push(fn); return intervals.length },
      clearInterval: () => {}
    },
    '../movement': { travelXZ: openLeg('travelXZ'), gotoPath: async () => ({ ok: true }) },
    '../nether/nav': { walkWithMiniBaritone: openLeg('nav') },
    './nav-leg': { scoutLeg: async (_s, _c, _x, _z, _deadline, opts) => {
      calls.push('scout')
      if (biome === 'crimson_forest') assert.equal(opts.cautious, true)
      assert.equal(opts.threatened(), false)
      if (midLegTrigger) seen = [{ seen: true, name: 'piglin', dist: 16 }]
      const danger = opts.threatened()
      assert.equal(danger, midLegTrigger)
      return { ok: !danger, danger }
    } },
    '../reflex-lock': { allowed: () => true },
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
    './look': {
      log () {},
      bastionNear: () => false,
      openDirections: () => Array.from({ length: 8 }, (_, k) => ({ k, clear: 24 }))
    },
    '../nether': {
      guarded: async (_s: any, _c: any, run: any) => {
        calls.push('walk')
        const sub = { aborted: false, onAbort: [] as Array<() => void> }
        return await run(sub)
      },
      bore: async () => { calls.push('bore'); return { ok: true, moved: 16, dug: 32 } }
    },
    '../nether-cover': {
      mouthThreat: () => null,
      closedBore: async () => { calls.push('cover'); return { ok: true, moved: 16, dug: 32 } }
    },
    '../bastion/take-gold-block': { goldWorn: () => false, armGold: async () => false },
    '../perception/eyes': { entities: () => seen },
    '../perception/senses': { heard: () => [] },
    '../perception': { biomeName: () => biome },
    '../tunnel': { lowUses: () => 400, pickBudget: () => ({ total: 400 }), makeToolFilter: () => () => true, restockPicks: async () => 0 }
  })

  const session: any = {
    bot: {
      entity: { position: new Vec3(20, 64, -15), onGround: true },
      inventory: { items: () => [] },
      blockAt: (p: { y: number }) => p.y < 64 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' },
      pathfinder: { setGoal () {} }
    },
    journal: { state: {} }
  }

  const oldOpen = process.env.ND_GRAPH2_OPEN_WALK
  const oldAny = process.env.ND_GRAPH2_OPEN_WALK_ANY
  delete process.env.ND_GRAPH2_OPEN_WALK
  delete process.env.ND_GRAPH2_OPEN_WALK_ANY
  try {
    // В RSG опасный биом повышает цену выхода. Видимый противник
    // по-прежнему требует закрытого прохода на обоих движках.
    const scout = nav === '1' && knowledge === 'rsg'
    calls.length = 0; seen = []; biome = 'crimson_forest'; midLegTrigger = false
    await mod.legTo(session, { aborted: false }, 36, -15, 60000)
    assert.deepEqual(calls, scout ? ['walk', 'scout'] : ['cover'])

    // 2) Unarmored in nether_wastes with recently remembered Piglin (ageMs <= 15s) -> closedBore (s3 post-burrow fix)
    calls.length = 0; biome = 'nether_wastes'; midLegTrigger = false
    seen = [scout ? { seen: false, ago: 4, name: 'piglin', lastPos: { x: 30, y: 64, z: -15 } }
      : { seen: false, ageMs: 4000, name: 'piglin', dist: 10 }]
    await mod.legTo(session, { aborted: false }, 36, -15, 60000)
    assert.deepEqual(calls, ['cover'], 'recently remembered piglin <= 15s must keep closedBore')

    // 3) Unarmored open walk in nether_wastes spots a Piglin mid-leg -> aborts walkLeg and switches to closedBore (s2 fix)
    calls.length = 0; intervals.length = 0; biome = 'nether_wastes'; seen = []; midLegTrigger = true
    await mod.legTo(session, { aborted: false }, 36, -15, 60000)
    assert.deepEqual(calls, ['walk', scout ? 'scout' : nav === '1' ? 'nav' : 'travelXZ', 'cover'], 'mid-leg piglin sighting must abort open walk and switch straight to closedBore')
  } finally {
    if (oldOpen === undefined) delete process.env.ND_GRAPH2_OPEN_WALK
    else process.env.ND_GRAPH2_OPEN_WALK = oldOpen
    if (oldAny === undefined) delete process.env.ND_GRAPH2_OPEN_WALK_ANY
    else process.env.ND_GRAPH2_OPEN_WALK_ANY = oldAny
  }
})

test('W165-4a: take-gold-block armGold crafts crafting_table from stem and crafts golden_boots BEFORE melting extra nuggets', async () => {
  const tgbPath = require.resolve('../src/bastion/take-gold-block')
  const tgbSrc = [
    declSource(tgbPath, 'goldWorn'),
    declSource(tgbPath, 'wearGold'),
    declSource(tgbPath, 'meltNuggets'),
    declSource(tgbPath, 'ensureGoldTable'),
    declSource(tgbPath, 'armGold')
  ].join('\n\n')
  const craftOrder: string[] = []
  const bag: Record<string, number> = { gold_ingot: 4, gold_nugget: 37, crimson_stem: 1 }
  const slots: Record<number, any> = {}
  const bot: any = {
    inventory: {
      slots,
      items: () => Object.entries(bag).filter(([, c]) => c > 0).map(([name, count]) => ({ name, count }))
    },
    async equip (it: any, dest: string) {
      if (dest === 'feet' && it.name === 'golden_boots') slots[8] = it
    }
  }
  const ctx = cjsContext({
    GOLD_ARMOR: ['golden_helmet', 'golden_chestplate', 'golden_leggings', 'golden_boots'],
    ARMOR_DEST: { golden_helmet: 'head', golden_chestplate: 'torso', golden_leggings: 'legs', golden_boots: 'feet' },
    log () {},
    countOf: (b: any, name: string) => b.inventory.items().reduce((n: number, i: any) => n + (i.name === name ? i.count : 0), 0),
    itemNamed: (b: any, name: string) => b.inventory.items().find((i: any) => i.name === name) || null,
    require: (id: string) => {
      if (id.includes('actions')) {
        return {
          craft: async (_s: any, _c: any, p: any) => {
            craftOrder.push(p.item)
            if (p.item === 'crimson_planks') { bag.crimson_stem -= 1; bag.crimson_planks = (bag.crimson_planks || 0) + 4 }
            else if (p.item === 'crafting_table') { bag.crimson_planks -= 4; bag.crafting_table = (bag.crafting_table || 0) + 1 }
            else if (p.item === 'golden_boots') {
              assert.ok((bag.crafting_table || 0) >= 1, 'crafting_table must exist before golden_boots')
              bag.gold_ingot -= 4; bag.golden_boots = (bag.golden_boots || 0) + 1
            } else if (p.item === 'gold_ingot') {
              const n = Math.min(p.count, Math.floor((bag.gold_nugget || 0) / 9))
              bag.gold_nugget -= n * 9; bag.gold_ingot = (bag.gold_ingot || 0) + n
            }
            return { ok: true }
          }
        }
      }
      return require(id)
    }
  })
  const mod = vm.runInNewContext(`${tgbSrc}; ({ armGold })`, ctx)

  const worn = await mod.armGold({ bot }, { aborted: false })
  assert.equal(worn, true, 'armGold must equip golden_boots')
  assert.ok(craftOrder.indexOf('crafting_table') < craftOrder.indexOf('golden_boots'), 'crafting_table must be crafted before golden_boots')
  assert.ok(craftOrder.indexOf('golden_boots') < craftOrder.indexOf('gold_ingot'), 'golden_boots must be crafted BEFORE melting leftover nuggets')
  assert.equal(bag.gold_ingot, 4, 'leftover 37 nuggets still melt into 4 gold_ingot for barter after boots are worn')
})

test('W165-4b: nether-trip goldUp mines 1 safe stem to craft crafting_table + golden_boots when table lost (s4), and skips under fire', async () => {
  const tripSrc = [
    declSource(require.resolve('../campaign/nether-trip'), 'hasActiveNetherThreat'),
    declSource(require.resolve('../campaign/nether-trip'), 'wearGold'),
    'let goldTableStemAt = -Infinity',
    declSource(require.resolve('../campaign/nether-trip'), 'goldUp')
  ].join('\n\n')

  function makeTrip (opts: { foes: number; hp: number; threatLevel: number }) {
    const acts: Array<{ method: string; params: any }> = []
    const crafts: string[] = []
    const state: any = {
      dimension: 'the_nether',
      health: opts.hp,
      armor: {},
      tactics: { threatLevel: opts.threatLevel },
      inventory: { gold_ingot: 4, gold_nugget: 37 }
    }
    const sit: any = { foes: opts.foes, inLava: false, onFire: false }
    let worn = false
    const have = (re: any) => {
      if (typeof re === 'string') return state.inventory[re] || 0
      return Object.entries(state.inventory).filter(([k]) => re.test(k)).reduce((s, [, v]: any) => s + (v || 0), 0)
    }
    const ctx = cjsContext({
      state,
      sit,
      died: false,
      dim: () => state.dimension,
      have,
      goldOn: () => worn,
      nearKnownBastion: () => false,
      refresh: async () => {},
      log () {},
      gameClock: { now: () => 500000 },
      act: async (method: string, params: any) => {
        acts.push({ method, params })
        if (method === 'mine' && /crimson_stem/.test(params?.block || '')) {
          state.inventory.crimson_stem = (state.inventory.crimson_stem || 0) + 1
          return { status: 'done' }
        }
        if (method === 'armor' && (state.inventory.golden_boots || 0) > 0) {
          worn = true
          return { status: 'done' }
        }
        return { status: 'done' }
      },
      craft: async (item: string) => {
        crafts.push(item)
        if (item === 'crimson_planks') { state.inventory.crimson_stem -= 1; state.inventory.crimson_planks = 4; return true }
        if (item === 'crafting_table') { state.inventory.crimson_planks -= 4; state.inventory.crafting_table = 1; return true }
        if (item === 'golden_boots' && (state.inventory.crafting_table || 0) >= 1 && (state.inventory.gold_ingot || 0) >= 4) {
          state.inventory.gold_ingot -= 4; state.inventory.golden_boots = 1; return true
        }
        return false
      }
    })
    const fns = vm.runInNewContext(`${tripSrc}; ({ goldUp })`, ctx)
    return { fns, acts, crafts, isWorn: () => worn }
  }

  // Case 1: safe (hp=20, foes=0) -> mines 1 stem, crafts planks -> crafting_table -> golden_boots -> equips!
  const safe = makeTrip({ foes: 0, hp: 20, threatLevel: 0 })
  assert.equal(await safe.fns.goldUp(), true, 'safe goldUp must recover table from 1 stem and equip golden_boots')
  assert.ok(safe.acts.some(a => a.method === 'mine' && /crimson_stem/.test(a.params?.block || '')))
  assert.deepEqual(safe.crafts, ['crimson_planks', 'crafting_table', 'golden_boots'])
  assert.equal(safe.isWorn(), true)

  // Case 2: under active fire (foes=2, hp=10) -> skips stem mining AND skips crafting_table/golden_boots!
  const unsafe = makeTrip({ foes: 2, hp: 10, threatLevel: 2 })
  assert.equal(await unsafe.fns.goldUp(), false, 'unsafe goldUp under fire must return false without spinning mine/craft')
  assert.equal(unsafe.acts.length, 0)
  assert.equal(unsafe.crafts.length, 0)
})

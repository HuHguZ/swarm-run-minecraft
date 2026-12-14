'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import '../src/speedrun-defaults'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W183-1: replenishNetherSupply allows stem mining in crimson_forest with gold armor, hp=20, foes=0, neutral piglin threatLevel=1 and crafts iron_pickaxe (w182-l25 s1@39m)', async () => {
  const state: any = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    biome: 'crimson_forest',
    pos: { x: -111, y: 42, z: 41 },
    armor: { feet: 'golden_boots' },
    inventory: {
      iron_ingot: 7,
      stick: 2,
      blackstone: 375,
      ender_pearl: 7,
      cooked_mutton: 8
    },
    tactics: { threatLevel: 1 }
  }
  const calls: Array<{ method: string; params: any }> = []
  const c = campaign(state, {
    foes: 0,
    inLava: false,
    onFire: false,
    pickLeft: 0,
    free: 20,
    fight: { order: [{ name: 'piglin', dist: 14, ranged: false }] }
  }, (method, params) => {
    calls.push({ method, params })
    if (method === 'mine' && /crimson_stem/.test(String(params.block || ''))) {
      state.inventory.crimson_stem = (state.inventory.crimson_stem || 0) + 2
      return { ok: true }
    }
    if (method === 'craft') {
      if (params.item === 'crimson_planks') { state.inventory.crimson_stem = 0; state.inventory.crimson_planks = 8 }
      if (params.item === 'crafting_table') { state.inventory.crimson_planks -= 4; state.inventory.crafting_table = 1 }
      if (params.item === 'iron_pickaxe') {
        state.inventory.iron_ingot -= 3
        state.inventory.stick -= 2
        state.inventory.iron_pickaxe = 1
        state.pickLeft = 250
      }
      if (params.item === 'stone_pickaxe') {
        state.inventory.blackstone -= 3
        state.inventory.stick -= 2
        state.inventory.stone_pickaxe = (state.inventory.stone_pickaxe || 0) + 1
      }
      if (params.item === 'stick') { state.inventory.crimson_planks -= 2; state.inventory.stick = (state.inventory.stick || 0) + 4 }
      return { ok: true }
    }
    return {}
  })

  const res = await c.replenishNetherSupply()
  assert.ok(calls.some(x => x.method === 'mine' && /crimson_stem/.test(String(x.params?.block || ''))),
    'must allow mining crimson_stem in crimson_forest with gold armor, hp=20, foes=0 despite neutral piglin / threatLevel=1')
  assert.ok(calls.some(x => x.method === 'craft' && x.params?.item === 'iron_pickaxe'),
    `must craft iron_pickaxe from iron_ingotx7 + stickx2; crafted=${JSON.stringify(calls.filter(x => x.method === 'craft').map(x => x.params?.item))}`)
  assert.equal(state.inventory.iron_pickaxe, 1)
  assert.ok(res)
})

test('W183-2: post-barter FindFortress (7 pearls + FR potion, 0 stone picks, iron_pickaxe) disables _ndBastionSearchReserve (w182-l25 s1@43m)', async () => {
  const { Vec3 } = require('vec3')
  const scoutPath = require.resolve('../src/fortress/scout')
  const sweepPath = require.resolve('../src/fortress/sweep')
  const lookPath = require.resolve('../src/fortress/look')
  const guardPath = require.resolve('../src/ne-guard')
  const worldsPath = require.resolve('../src/worlds')
  const saved = new Map<string, any>()
  for (const p of [scoutPath, sweepPath, lookPath, guardPath, worldsPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    let reserveSeenDuringSweep: any = 'not-called'
    let postBarterFlagDuringSweep: any = 'not-called'
    const origLook = require(lookPath)
    const origWorlds = require(worldsPath)
    require.cache[worldsPath] = fakeModule(worldsPath, { ...origWorlds, worldOf: () => 'the_nether' })
    require.cache[guardPath] = fakeModule(guardPath, { swatInstall () {} })
    require.cache[lookPath] = fakeModule(lookPath, {
      ...origLook,
      placeOf: () => null,
      look: () => ({ seen: 0, spawners: [] }),
      highLook: async () => ({ v: { seen: 0, spawners: [] } })
    })
    require.cache[sweepPath] = fakeModule(sweepPath, {
      walkLine: async () => ({}),
      regionOf: () => [0, 0],
      stripesOf: () => [],
      sweep: async (session: any) => {
        reserveSeenDuringSweep = session.bot._ndBastionSearchReserve
        postBarterFlagDuringSweep = session.bot._ndPostBarterFortress
        return { v: { seen: 0, spawners: [] }, stopped: 'done', plan: { region: [0, 0], ring: 1, wps: [], i: 0 } }
      }
    })
    delete require.cache[scoutPath]
    const { scout } = require(scoutPath)

    const bot: any = {
      entity: { position: new Vec3(-98, 43, 34) },
      game: { dimension: 'the_nether' },
      inventory: {
        items: () => [
          { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 20 },
          { name: 'ender_pearl', count: 7 },
          { name: 'potion', count: 3, components: [{ type: 'potion_contents', data: { potion: 'long_fire_resistance' } }] }
        ]
      }
    }
    const session: any = { bot, mcData: {}, journal: { state: { places: {} }, read: () => ({ places: {} }), patch () {} } }
    await scout(session, { aborted: false }, { high: false, timeoutSeconds: 60 })

    assert.equal(reserveSeenDuringSweep, undefined, 'post-barter FindFortress MUST NOT enable _ndBastionSearchReserve')
    assert.equal(postBarterFlagDuringSweep, true, 'post-barter FindFortress MUST set _ndPostBarterFortress=true during search')
    assert.equal(bot._ndPostBarterFortress, undefined, 'must restore _ndPostBarterFortress in finally')
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W183-3: buildLocalExitPortal waits and finishes 9/10 obsidian frame blocked by wandering piglin instead of abandoning it (w182-l25 s1@45m)', async () => {
  const state: any = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    pos: { x: -100, y: 46, z: 40 },
    inventory: { obsidian: 10, flint_and_steel: 1 }
  }
  let portalCalls = 0
  let waits = 0
  const c = campaign(state, { foes: 0, inLava: false, onFire: false, free: 20 }, (method, params) => {
    if (method === 'wait') { waits++; return { ok: true } }
    if (method === 'portal' && params.mode !== 'enter') {
      portalCalls++
      if (portalCalls === 1) {
        state.inventory.obsidian = 1 // 9 obsidian placed!
        return { lit: false, frame: { standing: 9 }, stopped: 'в клетке стоит piglin' }
      }
      state.inventory.obsidian = 0
      return { lit: true, frame: { standing: 10 } }
    }
    if (method === 'portal' && params.mode === 'enter') {
      state.dimension = 'overworld'
      return { went: true }
    }
    return {}
  })
  c.known.netherPortal = { x: -35, y: 65, z: -55 }

  const exited = await c.returnFromNether()
  assert.equal(exited, true, 'must finish placing 10th obsidian after piglin leaves and enter portal')
  assert.equal(state.dimension, 'overworld')
  assert.equal(portalCalls, 2, 'must retry portal build on 9/10 frame blocked by mob')
  assert.ok(waits >= 1, 'must pause briefly for mob to clear cell instead of abandoning 9/10 frame')
})

test('W183-4: fortify.patch aborts immediately when burning without FR at hp=13 (w182-l3 s1@94m) and loopSelect never self-entombs in stone with 0 picks (w182-l3 s4)', async () => {
  // Part A: fortify.patch immediately aborts when burning without FR at hp=13
  const { Vec3 } = require('vec3')
  const fortifyPath = require.resolve('../src/fortify')
  const buildPath = require.resolve('../src/build')
  const saved = new Map<string, any>()
  for (const p of [fortifyPath, buildPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    let patchPlaces = 0
    const origBuild = require(buildPath)
    require.cache[buildPath] = fakeModule(buildPath, {
      ...origBuild,
      placeBlockAt: async () => { patchPlaces++; return { ok: true } }
    })
    delete require.cache[fortifyPath]
    const F = require(fortifyPath)

    const burnBot: any = {
      health: 13,
      entity: { position: new Vec3(20.5, 49, 60.5), isOnFire: true, effects: {}, metadata: [] },
      registry: { effectsByName: { fire_resistance: { id: 12 } } },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    }
    const plan = [new Vec3(21, 49, 60), new Vec3(21, 50, 60), new Vec3(19, 49, 60)]
    const placed = await F.patch(burnBot, plan, { timeoutMs: 800 })
    assert.equal(placed, 0, 'fortify.patch MUST immediately break when burning without FR at hp<=13')
    assert.equal(patchPlaces, 0, 'must NOT waste 800ms per cell in fortify.patch while burning at hp=13')
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }

  // Part B: loopSelect with no-soft-seal-block (0 pickaxes + only blackstone/cobble) runs flee, NEVER shelter(box)!
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  const ctx = vm.createContext(cjsContext({
    only: null,
    OW_DEEP: false,
    state: { dimension: 'the_nether', health: 20, food: 12, pos: { x: 52, y: 58, z: -103 }, fireResistance: false, inventory: { blackstone: 168, cobblestone: 46 }, tactics: { threatLevel: 1, state: {} } },
    sit: { inLava: false, onFire: false, inWater: false, foes: 1, surface: false },
    died: false,
    known: { netherPortal: { x: 0, y: 65, z: 0 } },
    memorySnapshot: { places: {} },
    gameClock: { now: () => 500000 },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: () => 0,
    FOOD: /mutton|bread/,
    foodUnits: () => 0,
    goldOn: () => true,
    fireResNow: () => 0,
    fireResReady: () => false,
    inSealedBurrow: () => false,
    markSealedBurrow () {},
    shouldBurrowInNether: () => ({ allow: false, reason: 'no-soft-seal-block', sealBlock: null }),
    STAGES: [],
    OTHER_WORLD: new Set(),
    intelligence: { select: async () => ({ stage: { name: 'ReturnHomeForSupply', pauseKey: 'ReturnHomeForSupply' }, strategy: { id: 'ReturnHomeForSupply' } }) },
    continueFortressChoice: async () => false,
    bastionPearlsPending: () => false,
    READY: { nether: () => true },
    fightGearWanted: false,
    fightReady: () => true,
    homeForGearState: null,
    netherRetryState: () => '',
    weakAndHungry: () => false,
    act: async (method: string) => { calls.push(method); return { status: 'done', detail: {} } }
  }))
  const loopSelect = vm.runInContext(`${src}; loopSelect`, ctx)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(calls.includes('shelter'), false, `must NEVER call shelter(box) when shouldBurrowInNether returned no-soft-seal-block; calls=${JSON.stringify(calls)}`)
  assert.equal(calls.includes('flee'), true, `must flee instead of self-entombing in solid stone with 0 picks; calls=${JSON.stringify(calls)}`)
})

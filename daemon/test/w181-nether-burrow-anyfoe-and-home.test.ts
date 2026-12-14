'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import '../src/speedrun-defaults'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W181-1: coverHere treats Zombified Piglin at hp=7 as close threat, seals toward it first, and bails on 1st blocked cell (w180-l25 s3@2.6m)', async () => {
  const { Vec3 } = require('vec3')
  const coverPath = require.resolve('../src/nether-cover')
  const lavaPath = require.resolve('../src/tactics/lava-escape')
  const digPath = require.resolve('../src/endportal-descent')
  const saved = new Map<string, any>()
  for (const p of [coverPath, lavaPath, digPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    const triedCoords: Array<{ x: number; y: number; z: number }> = []
    require.cache[lavaPath] = fakeModule(lavaPath, { inLava: () => false })
    const origDig = require(digPath)
    require.cache[digPath] = fakeModule(digPath, {
      ...origDig,
      seen: (_b: any, q: any) => ({ name: 'air', boundingBox: 'empty', position: q }),
      placeAt: async (_b: any, q: any) => {
        triedCoords.push({ x: q.x, y: q.y, z: q.z })
        return false
      }
    })
    delete require.cache[coverPath]
    const NC = require(coverPath)

    const zpBot: any = {
      health: 7,
      entity: { position: new Vec3(6.5, 60, 15.5), onGround: true, isOnFire: false, effects: {}, metadata: [] },
      registry: { effectsByName: { fire_resistance: { id: 12 } } },
      entities: {
        41: { id: 41, name: 'zombified_piglin', isValid: true, position: new Vec3(8.4, 60, 15.5) }
      },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    }
    const res = await NC.coverHere({ bot: zpBot }, { aborted: false }, {})
    assert.equal(res.ok, false)
    assert.equal(res.meleeTooClose, true, 'must flag meleeTooClose when Zombified Piglin blocks 1st wall at hp=7')
    assert.ok(res.danger, 'must flag danger on closeBlockBail against Zombified Piglin')
    assert.equal(triedCoords.length, 1, `must bail immediately after 1st blocked cell instead of looping; tried=${triedCoords.length}`)
    assert.equal(triedCoords[0].x, 7, `1st wall cell must face Zombified Piglin (+X=7); got ${JSON.stringify(triedCoords[0])}`)
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W181-2: coverHere aborts seal immediately on Skeleton arrow hit (16->12) and loopNetherThreat ignores stale inSealedBurrow after taking damage (w180-l25 s4@51.5m)', async () => {
  const { Vec3 } = require('vec3')
  const coverPath = require.resolve('../src/nether-cover')
  const lavaPath = require.resolve('../src/tactics/lava-escape')
  const digPath = require.resolve('../src/endportal-descent')
  const saved = new Map<string, any>()
  for (const p of [coverPath, lavaPath, digPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    let placed = 0
    const skelBot: any = {
      health: 16,
      entity: { position: new Vec3(75.5, 62, 37.5), onGround: true, isOnFire: false, effects: {}, metadata: [] },
      registry: { effectsByName: { fire_resistance: { id: 12 } } },
      entities: {
        52: { id: 52, name: 'skeleton', isValid: true, position: new Vec3(89.5, 62, 37.5) }
      },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    }
    require.cache[lavaPath] = fakeModule(lavaPath, { inLava: () => false })
    const origDig = require(digPath)
    require.cache[digPath] = fakeModule(digPath, {
      ...origDig,
      seen: (_b: any, q: any) => ({ name: 'air', boundingBox: 'empty', position: q }),
      placeAt: async () => {
        placed++
        // Ranged Skeleton at 14 bl. (>10 bl. radius!) lands an arrow dropping HP 16 -> 12: unconditional hpAbort MUST stop seal!
        if (placed === 2) skelBot.health = 12
        return true
      }
    })
    delete require.cache[coverPath]
    const NC = require(coverPath)

    const res = await NC.coverHere({ bot: skelBot }, { aborted: false }, {})
    assert.equal(res.ok, false)
    assert.ok(res.danger, 'must abort seal with danger when Skeleton arrow drops HP 16->12')
    assert.equal(res.meleeTooClose, true, 'must flag meleeTooClose on mid-seal HP drop so loopNetherThreat flees')
    assert.ok(placed <= 2, `must abort immediately after HP drop (placed=${placed})`)
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }

  // Verify loopNetherThreat does NOT trust stale inSealedBurrow() when ne_burrow takes damage (hp 20->18)!
  const threatSrc = declSource(require.resolve('../campaign/loop/select'), 'loopNetherThreat')
  const calls: string[] = []
  const ctx = vm.createContext(cjsContext({
    state: { dimension: 'the_nether', health: 20, food: 20, pos: { x: 75, y: 62, z: 37 }, fireResistance: false, tactics: { active: false, action: '' } },
    sit: { inLava: false, onFire: false, foes: 2, armed: true, fight: { order: [{ name: 'zombified_piglin', dist: 2.5, ranged: false }, { name: 'skeleton', dist: 8, ranged: true }] } },
    died: false,
    known: { netherPortal: { x: 0, y: 65, z: 0 } },
    memorySnapshot: { places: {} },
    blazeDugInAt: -Infinity,
    EYES_NEED: 12,
    FOOD: /mutton/,
    gameClock: { now: () => 500000 },
    dim: () => 'the_nether',
    y: () => 62,
    setStage () {},
    log () {},
    have: () => 5,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    rodsWanted: () => true,
    bastionPearlsPending: () => false,
    bastionSearchWanted: () => false,
    bastionSearchRuns: 0,
    bastionSearchSeconds: 0,
    fireResReady: () => false,
    fightReady: () => true,
    goldOn: () => true,
    inSealedBurrow: () => true,
    markSealedBurrow () {},
    shouldBurrowInNether: () => ({ allow: true, sealBlock: 'netherrack' }),
    sense: async () => {},
    stageRun: () => async () => {},
    boxAndDown: async () => false,
    act: async (method: string) => {
      calls.push(method)
      if (method === 'ne_burrow') {
        ;(ctx as any).state.health = 18
        return { status: 'interrupted', code: 'TACTICAL', detail: { ok: false, sealed: false } }
      }
      return { status: 'done', detail: {} }
    },
    returnFromNether: async () => false,
    carriedExitEyes: () => 0,
    STAGES: [],
    require: (id: string) => (id === '../stages/nether' ? { blazeFrPaused: () => false } : require(id))
  }))
  vm.runInContext(threatSrc, ctx)
  await (ctx as any).loopNetherThreat({ netherThreatWaits: 0, threatHp0: 20, threatBurrowAt: 0 })
  assert.ok(calls.includes('flee'), `must flee when ne_burrow took damage (hp 20->18) despite stale inSealedBurrow(); calls=${JSON.stringify(calls)}`)
  assert.equal(calls.includes('fight'), false, 'must not charge into fight after taking damage in ne_burrow')
})

test('W181-3: returnFromNether recovers iron_pickaxe from stems + carried iron_ingotx7 when pickless goto stalls 92 bl. from portal, then tunnels home (w180-l25 s1)', async () => {
  const state: any = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    biome: 'nether_wastes',
    pos: { x: -107, y: 58, z: 2 },
    armor: { feet: 'golden_boots' },
    inventory: {
      iron_ingot: 7,
      blackstone: 558,
      cobbled_deepslate: 46,
      ender_pearl: 4,
      obsidian: 6,
      cooked_mutton: 7,
      flint_and_steel: 1
    },
    tactics: { threatLevel: 0 }
  }
  const calls: Array<{ method: string; params: any }> = []
  const c = campaign(state, { foes: 0, inLava: false, onFire: false, pickLeft: 0, free: 20 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'goto') {
      return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'из ямы вылез на 0 — blackstone голыми руками не ломается, а кирки в рюкзаке нет вовсе', state, events: [] } }
    }
    if (method === 'mine' && /crimson_stem/.test(String(params.block || ''))) {
      state.inventory.crimson_stem = (state.inventory.crimson_stem || 0) + 2
      return { ok: true }
    }
    if (method === 'craft') {
      if (params.item === 'crimson_planks') { state.inventory.crimson_stem = 0; state.inventory.crimson_planks = 8 }
      if (params.item === 'crafting_table') { state.inventory.crimson_planks -= 4; state.inventory.crafting_table = 1 }
      if (params.item === 'stick') { state.inventory.crimson_planks -= 2; state.inventory.stick = 4 }
      if (params.item === 'iron_pickaxe') { state.inventory.iron_ingot -= 3; state.inventory.stick -= 2; state.inventory.iron_pickaxe = 1 }
      return { ok: true }
    }
    if (method === 'nether_tunnel') {
      state.pos = { x: -35, y: 65, z: -55 }
      return { ok: true, segs: 2, moved: 90, dug: 180 }
    }
    if (method === 'portal' && params.mode === 'enter') {
      state.dimension = 'overworld'
      return { ok: true }
    }
    return {}
  })
  c.known.netherPortal = { x: -35, y: 65, z: -55 }
  c.hooks({ ensurePick: async () => false })

  const ok = await c.returnFromNether()
  assert.equal(ok, true, 'must recover iron_pickaxe from stems + iron_ingotx7, tunnel home, and enter portal')
  assert.equal(state.dimension, 'overworld')
  assert.ok(calls.some(x => x.method === 'goto' && x.params.descent === true && !x.params.walkOnly),
    'must try scaffolding/descent escape (non-walkOnly) after walkOnly dead-end fails')
  assert.ok(calls.some(x => x.method === 'craft' && x.params.item === 'iron_pickaxe'),
    'must craft iron_pickaxe via tryNetherPickRecovery when carrying iron_ingotx7')
  assert.ok(calls.some(x => x.method === 'nether_tunnel'),
    'must tunnel straight to home portal right after recovering iron_pickaxe')
})

test('W181-4: goToward without pickaxe escapes blackstone pit via scaffolding/descent goto when walkOnly fails', async () => {
  const state: any = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    pos: { x: -107, y: 58, z: 2 },
    armor: { feet: 'golden_boots' },
    inventory: { blackstone: 558, cooked_mutton: 7 }
  }
  const gotoParams: any[] = []
  const c = campaign(state, { foes: 0, inLava: false, onFire: false, free: 20 }, (method, params) => {
    if (method === 'goto') {
      gotoParams.push(params)
      // All walkOnly or initial descent:false legs fail inside blackstone pit until scaffolding/descent escape runs!
      if (params.descent === true && !params.walkOnly) {
        state.pos = { x: -90, y: 64, z: -12 }
        return { ok: true }
      }
      if (state.pos.y >= 64) {
        state.pos = { x: -35, y: 65, z: -55 }
        return { ok: true }
      }
      return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'blackstone голыми руками не ломается', state, events: [] } }
    }
    return {}
  })
  c.hooks({ ensurePick: async () => false })

  const reached = await c.goToward({ x: -35, y: 65, z: -55 }, 4, 1, null, { home: true })
  assert.equal(reached, true, 'must escape pit with descent:true scaffolding goto and reach portal')
  assert.ok(gotoParams.some(p => p.descent === true && !p.walkOnly),
    'must invoke non-walkOnly descent:true escape after walkOnly fails')
})

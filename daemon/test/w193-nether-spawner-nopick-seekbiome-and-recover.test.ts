'use strict'
import { navigationMode } from './fixtures/navigation'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import '../src/speedrun-defaults'
import { emptyWorld, fact, amount } from '../src/core/world-state'
import { speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { campaign } from './campaign-fixture'

// Wave 193 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W193-1: speedrun.ts picks GetBlazeRods FIRST when standing <=24 bl. from a known spawner (spawner_distance=9)
//    even with toolsUnavailable=true (0 pickaxes, w192-l25/s2@25m), while keeping AcquireNetherTools when far.
// 2. W193-2: pearls/seek.ts in dead non-Piglin biome (soul_sand_valley) >48 bl. from bastion (avoid=(52,23)) pulls
//    back toward bastion perimeter with 32-bl. stride even when an old Brute anchor exists at the bastion (w192-l25/s4).
// 3. W193-3: nether-no-giveup.ts (ne_recover) inside a y=102 cobblestone box with open y=103 doorway breaks the
//    y=102 doorway-completing cobblestone block instead of oscillating on y=104 ceiling netherrack (w192-l3/s4).
// 4. W193-4: stages/nether.ts after blaze() bails at hp=10 while burning without FR eats and calls shelter(box)
//    instead of unshielded ne_burrow (w192-l25/s3@23.3m).

function withMockedModule<T> (relFromTest: string, mocks: Record<string, any>, run: (mod: any) => Promise<T> | T): Promise<T> {
  const targetId = require.resolve(relFromTest)
  const targetDir = path.dirname(targetId)
  const saved = new Map<string, any>()
  const touched: string[] = [targetId]
  saved.set(targetId, require.cache[targetId])
  for (const [spec, exportsObj] of Object.entries(mocks)) {
    const resolved = spec.startsWith('.') ? require.resolve(path.resolve(targetDir, spec)) : require.resolve(spec)
    if (!saved.has(resolved)) {
      saved.set(resolved, require.cache[resolved])
      touched.push(resolved)
    }
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj } as any
  }
  delete require.cache[targetId]
  const loaded = require(targetId)
  return Promise.resolve().then(() => run(loaded)).finally(() => {
    for (const id of touched) {
      const prev = saved.get(id)
      if (prev) require.cache[id] = prev
      else delete require.cache[id]
    }
  })
}

describe('Wave 193 Nether: close-spawner no-pick rods, dead-biome seek return, cobblestone box ne_recover & post-blaze box', () => {
  it('W193-1: speedrun.ts chooses GetBlazeRods at spawner_distance=9 even with toolsUnavailable=true (w192-l25 s2@25m)', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const s = emptyWorld()
    s.dimension = 'the_nether'
    s.position = { x: -52, y: 63, z: -77 }
    s.health = 20
    s.hunger = 18
    s.resources = { gold: 0, pearls: 0, rods: 0, food: 7, iron_pick: 0, stone_tool: 0, shield: 1 }
    s.facts = {
      fortress: fact(true, 'observed', 0),
      fortress_position: fact({ x: -52, y: 63, z: -77 }, 'observed', 0),
      spawner: fact(true, 'observed', 0),
      spawner_position: fact({ x: -45, y: 64, z: -72 }, 'observed', 0),
      spawner_distance: fact(9, 'observed', 0),
      nether_tools_ready: fact(false, 'observed', 0),
      nether_pick_swings: fact(0, 'observed', 0),
      nether_wood_seen: fact(true, 'observed', 0),
      nether_portal: fact(true, 'observed', 0),
      nether_portal_position: fact({ x: 10, y: 64, z: 10 }, 'observed', 0),
      bastions_exhausted: fact(true, 'observed', 0)
    }

    const goal = (x: any) => amount(x, 'rods') * 2 >= 12
    const pNear = plan(reg, s, goal)
    assert.equal(pNear.steps[0]?.id, 'GetBlazeRods',
      `at 9 bl. from known spawner with hp=20 & food=7, GetBlazeRods MUST win even at 0 pickaxes; got ${pNear.steps.map(x => x.id).join(' -> ')}`)

    // Control: when spawner is far (distance=80 > 24) and tools unavailable -> AcquireNetherTools still comes first!
    const sFar = {
      ...s,
      facts: { ...s.facts, spawner_distance: fact(80, 'observed', 0) }
    }
    const pFar = plan(reg, sFar, goal)
    assert.notEqual(pFar.steps[0]?.id, 'GetBlazeRods',
      `when far from spawner (80 bl.) with 0 picks, must replenish tools first; got ${pFar.steps.map(x => x.id).join(' -> ')}`)
  })

  it('W193-2: pearls/seek.ts in soul_sand_valley >48 bl. from bastion pulls back toward bastion perimeter instead of wandering deeper (w192-l25 s4)', async t => {
    navigationMode(t, false)
    const walkTargets: Array<{ x: number; z: number }> = []
    let nowMs = 100000

    await withMockedModule('../src/pearls/seek', {
      '../game-clock': { now: () => nowMs, setTimeout, clearTimeout, sleep: async () => {} },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../perception/eyes': { entities: () => [], seesNow: () => false },
      '../perception/senses': { heard: () => [], installHearing: () => {} },
      '../brute-memory': {
        observe: () => {},
        // Old Brute anchor at bastion (52, 67, 23) — 111 bl. away!
        spots: () => [{ id: 1, assumedPatrolAnchor: { x: 52, y: 67, z: 23 }, seenAt: nowMs - 60000 }],
        riskNear: () => ({ cost: 0, count: 0 })
      },
      '../tactics/lava-escape': { inLava: () => false },
      '../bastion/take-gold-block': {
        goldWorn: () => true,
        inLava: () => false,
        isBaby: () => false,
        aggressive: () => false,
        unpackGold: async () => 0
      },
      '../tunnel': { lowUses: () => 100, highPickUses: () => 200 },
      './common': {
        walkTo: async (bot: any, _ctl: any, target: any) => {
          walkTargets.push({ x: target.x, z: target.z })
          // Advance bot to target so loop moves along chosen heading
          bot.entity.position = new Vec3(target.x, target.y, target.z)
          nowMs += 5000
          return { ok: true }
        },
        log: () => {}
      },
      './barter': { barter: async () => ({ spent: 0, pearls: 0 }) }
    }, async (seekMod) => {
      const bot: any = {
        on: () => {},
        once: () => {},
        off: () => {},
        _client: { on: () => {}, off: () => {} },
        world: { getBiome: () => 171 },
        registry: { biomes: { 171: { name: 'soul_sand_valley' } } },
        entity: { position: new Vec3(163, 75, 25) },
        entities: {},
        health: 20,
        inventory: {
          items: () => [{ name: 'gold_ingot', count: 27 }],
          slots: Object.assign(new Array(46).fill(null), { 8: { name: 'golden_boots', count: 1 } })
        },
        pathfinder: { movements: { scafoldingBlocks: [], allow1by1towers: true, canDig: true, maxDropDown: 4, exclusionAreasStep: [] } }
      }
      await seekMod.seek({ bot }, { aborted: false }, {
        pearls: 12,
        timeoutSeconds: 120,
        avoid: { x: 52, z: 23, r: 20 }
      })
      assert.ok(walkTargets.length >= 1, 'seek must walk out of dead biome')
      // First step from x=163 toward bastion x=52 MUST move West (x < 163), NOT deeper East into Soul Sand Valley!
      assert.ok(walkTargets[0].x < 150, `in soul_sand_valley 111 bl. from bastion (52,23), first step MUST pull back West toward bastion perimeter; got ${JSON.stringify(walkTargets[0])}`)
    })
  })

  it('W193-3: nether-no-giveup.ts breaks y=102 doorway-completing cobblestone wall instead of oscillating on y=104 ceiling netherrack (w192-l3 s4)', async () => {
    const dugTargets: Array<{ x: number; y: number; z: number; name: string }> = []
    await withMockedModule('../src/nether-no-giveup', {
      './game-clock': { now: () => 500000 },
      './sight': { seesBlock: () => true },
      './tools': {
        bestFor: (_bot: any, b: any) => b?.name === 'cobblestone'
          ? { item: null, ms: 10000, harvest: false }
          : { item: null, ms: 2000, harvest: false }
      },
      './pick': {
        blockSeen: () => true,
        blockAim: (_bot: any, p: any) => p.offset(0.5, 0.5, 0.5)
      },
      './brute-memory': { enabled: () => false, spots: () => [], riskNear: () => ({ cost: 0, count: 0 }) },
      './perception/senses': { heard: () => [] }
    }, async (ngMod) => {
      // Exact w192-l3/s4 trap at (-2, 102, -36):
      // y=102 surrounded by cobblestone walls on all 4 sides, y=103 ALREADY open on -Z (-2,103,-37 = air!),
      // y=104 ceiling is netherrack (-2,104,-36 = netherrack), 0 pickaxes!
      const mkBlock = (name: string, x: number, y: number, z: number, solid: boolean) => ({
        name,
        boundingBox: solid ? 'block' : 'empty',
        shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [],
        position: new Vec3(x, y, z),
        diggable: solid
      })
      const blockAt = (p: any) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
        if (y === 101) return mkBlock('netherrack', x, y, z, true)
        if (x === -2 && z === -36 && (y === 102 || y === 103)) return mkBlock('air', x, y, z, false)
        if (x === -2 && z === -36 && y === 104) return mkBlock('netherrack', x, y, z, true)
        if (x === -2 && z === -37 && y === 103) return mkBlock('air', x, y, z, false)
        if (y === 102 || y === 103) return mkBlock('cobblestone', x, y, z, true)
        return mkBlock('air', x, y, z, false)
      }
      const bot: any = {
        health: 1,
        food: 0,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(-1.5, 102, -35.5), onGround: true },
        entities: {},
        inventory: { items: () => [{ name: 'netherrack', count: 503 }, { name: 'cobblestone', count: 37 }] },
        registry: { itemsByName: {}, blocksByName: {} },
        blockAt,
        findBlocks: () => [],
        lookAt: async () => {},
        dig: async (b: any) => {
          dugTargets.push({ x: b.position.x, y: b.position.y, z: b.position.z, name: b.name })
        }
      }
      const res = await ngMod.recoverNether({ bot, mcData: { blocksByName: {} } }, { aborted: false }, { planOnly: true })
      assert.equal(res.chosen?.kind, 'dig', `expected dig candidate, got ${JSON.stringify(res.chosen)}`)
      assert.equal(res.chosen?.block, 'cobblestone',
        `MUST choose doorway-completing y=102 cobblestone (-2,102,-37) over ceiling netherrack (-2,104,-36); chosen=${JSON.stringify(res.chosen)}`)
      assert.deepEqual(res.chosen?.target, { x: -2, y: 102, z: -37 })
    })
  })

  it('W193-4: stages/nether.ts after blaze() bails at hp=10 while burning without FR eats and calls shelter(box) instead of ne_burrow (w192-l25 s3)', async () => {
    const calls: Array<{ method: string; params: any }> = []
    const st: any = {
      dimension: 'the_nether',
      pos: { x: 83, y: 77, z: 10 },
      health: 17,
      food: 18,
      fireResistance: false,
      armor: { feet: 'golden_boots' },
      inventory: {
        blaze_rod: 0,
        iron_sword: 1,
        iron_pickaxe: 1,
        cooked_mutton: 5,
        netherrack: 64
      },
      tactics: { threatLevel: 0, state: {} }
    }
    const sit: any = {
      foes: 2,
      inLava: false,
      onFire: false,
      pickLeft: 200,
      surface: false,
      fight: { order: [] }
    }
    const c = campaign(st, sit, (method, params) => {
      calls.push({ method, params })
      if (method === 'recall') {
        return { state: { places: { 'спавнер блейзов': { x: 87, y: 77, z: 12, dimension: 'the_nether' }, 'крепость (ад)': { x: 87, y: 77, z: 12, dimension: 'the_nether' } } } }
      }
      if (method === 'blaze') {
        st.health = 10
        st.food = 17
        sit.onFire = true
        return { rpcResult: { status: 'done', detail: { stopped: 'хп критически мало в огне без FR (10)' }, state: st, events: [] } }
      }
      if (method === 'eat') {
        st.food = 20
        return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
      }
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    })

    await c.readMemory()
    c.known.fortress = { x: 87, y: 77, z: 12 }
    c.hooks({ spares: async () => {}, recoverGuard: async () => {} })
    await c.runStage('nether')

    assert.ok(calls.some(x => x.method === 'eat'), `must eat after low-HP blaze bail; calls=${JSON.stringify(calls.map(x => x.method))}`)
    assert.ok(calls.some(x => x.method === 'shelter' && x.params?.mode === 'box'),
      `when burning at hp=10 after blaze bail without FR, must call shelter(box) instead of ne_burrow; calls=${JSON.stringify(calls)}`)
    assert.equal(calls.some(x => x.method === 'ne_burrow'), false, 'must NOT call unshielded ne_burrow while burning at hp=10 without FR')
  })
})

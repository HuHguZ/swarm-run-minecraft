'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { sgRoute } from '../src/bastion/sealed-gold/route'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, fact } from '../src/core/world-state'

test('W205-1: returnFromNether preserves sole iron_pickaxe via ironOk:false on supply trips (w204-l25/s4), while keeping ironOk:true with 2+ high picks or exit eyes', async () => {
  // Case A: sole iron_pickaxe (83 swings, 0 stone/wood picks, 0 planks, <12 exit eyes) -> ironOk MUST be false
  const stateA: any = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    biome: 'nether_wastes',
    pos: { x: 20, y: 72, z: 0 },
    armor: { feet: 'golden_boots' },
    inventory: { iron_pickaxe: 1, cobblestone: 161, cooked_mutton: 5, flint_and_steel: 1 },
    tactics: { threatLevel: 0 }
  }
  const tunnelCallsA: any[] = []
  const cA = campaign(stateA, { foes: 0, inLava: false, onFire: false, pickLeft: 83, free: 20 }, (method, params) => {
    if (method === 'goto') return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'blocked', state: stateA, events: [] } }
    if (method === 'nether_tunnel') {
      tunnelCallsA.push(params)
      stateA.pos = { x: 0, y: 70, z: 0 }
      return { ok: true, segs: 1, moved: 20, dug: 24 }
    }
    if (method === 'portal' && params.mode === 'enter') { stateA.dimension = 'overworld'; return { ok: true } }
    return {}
  })
  cA.known.netherPortal = { x: 0, y: 70, z: 0 }
  cA.known.bastions = [{ x: 47, y: 78, z: 10, key: '47,10' }]
  cA.hooks({ ensurePick: async () => false })
  const okA = await cA.returnFromNether()
  assert.equal(okA, true, 'must reach overworld using spare iron durability down to 24 reserve')
  assert.equal(tunnelCallsA.length, 1, 'must call nether_tunnel once')
  assert.equal(tunnelCallsA[0].ironOk, false, 'sole iron_pickaxe with known bastion on supply trip must pass ironOk:false so protectBastionTravelPick never breaks it')

  // Case B: carrying >= 2 iron_pickaxes -> ironOk stays true
  const stateB: any = {
    ...stateA,
    dimension: 'the_nether',
    pos: { x: 20, y: 72, z: 0 },
    inventory: { iron_pickaxe: 2, cobblestone: 161, cooked_mutton: 5, flint_and_steel: 1 }
  }
  const tunnelCallsB: any[] = []
  const cB = campaign(stateB, { foes: 0, inLava: false, onFire: false, pickLeft: 250, free: 20 }, (method, params) => {
    if (method === 'goto') return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'blocked', state: stateB, events: [] } }
    if (method === 'nether_tunnel') {
      tunnelCallsB.push(params)
      stateB.pos = { x: 0, y: 70, z: 0 }
      return { ok: true, segs: 1, moved: 20, dug: 24 }
    }
    if (method === 'portal' && params.mode === 'enter') { stateB.dimension = 'overworld'; return { ok: true } }
    return {}
  })
  cB.known.netherPortal = { x: 0, y: 70, z: 0 }
  cB.known.bastions = [{ x: 47, y: 78, z: 10, key: '47,10' }]
  cB.hooks({ ensurePick: async () => false })
  await cB.returnFromNether()
  assert.equal(tunnelCallsB[0].ironOk, true, '2+ iron pickaxes may pass ironOk:true')
})

test('W205-2: sgRoute bans vertical band y-1..y+1 in S.badFloors on 2nd "новый проём после вскрытия" hit in same 2x2 wall column (w204-l25/s4)', async () => {
  let execCount = 0
  const stopCells = ['78,70,24', '78,69,24']
  const bot: any = {
    version: '1.21.11',
    registry: require('minecraft-data')('1.21.11'),
    world: { getColumn: () => null },
    health: 20,
    entity: { position: new Vec3(77, 70, 24), onGround: true },
    game: { dimension: 'the_nether' },
    entities: {},
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] },
    blockAt: () => ({ name: 'polished_blackstone_bricks', boundingBox: 'block' })
  }
  const S: any = {
    own: new Set(['77,70,24', '77,71,24']),
    exposed: false,
    dug: 0,
    moves: 0,
    fills: 0,
    ores: 0,
    bonusBlocks: 0,
    goldPassed: 0,
    plans: 0,
    fails: [],
    planMs: 0,
    walks: 0,
    honest: true,
    view: { forget () {} }
  }
  const SL: any = {
    ...require('../src/sealed'),
    exposure: () => [],
    plan: () => ({ ok: true, start: { x: 77, y: 70, z: 24 }, path: [{ clear: [], to: { x: 78, y: 70, z: 24 } }], cost: 5, nodes: 10 }),
    execute: async () => {
      const cell = stopCells[Math.min(execCount++, stopCells.length - 1)]
      return { ok: false, why: `новый проём после вскрытия у ${cell}`, done: 0, dug: 1, moves: 0, fills: 0 }
    },
    worldView: () => ({})
  }
  const st: any = {
    breach: false,
    goldless: false,
    skip: new Map(),
    sealedState: S,
    pred: new Map(),
    goldSeen: new Map()
  }
  const sg: any = {
    session: { bot },
    ctl: { aborted: false },
    st,
    until: Date.now() + 600_000,
    bot,
    dimension: 'the_nether',
    SL,
    S,
    noPlan: 0
  }
  const tk: any = {
    tg: [{ k: '85,70,24', pos: new Vec3(85, 70, 24) }],
    minRank: 1,
    feet: () => new Vec3(77, 70, 24),
    tgGoals: [{ x: 85, y: 70, z: 24 }]
  }

  // 1st hit on column (78, *, 24): bans only 78,70,24
  await sgRoute(sg, tk)
  assert.equal(S.badFloors.has('78,70,24'), true, '1st hit must ban exact opening cell')
  assert.equal(S.badFloors.has('78,71,24'), false, '1st hit must not ban vertical neighbors yet')

  // 2nd hit on same 2x2 column (78, 69, 24): bans 78,68,24, 78,69,24, 78,70,24!
  await sgRoute(sg, tk)
  assert.equal(S.badFloors.has('78,69,24'), true, '2nd hit must ban exact opening cell')
  assert.equal(S.badFloors.has('78,68,24'), true, '2nd hit on same wall column must ban y-1 neighbor')
  assert.equal(S.badFloors.has('78,70,24'), true, '2nd hit on same wall column must ban y+1 neighbor')
})

test('W205-3: swLegs does not stop 20 bl. away when 11 bl. above fortress in netherrack, and tour stairs down toward lower fortress deck (w204-l25/s1)', async () => {
  // Part A: swLegs at (-17, 63, 40) with fortress at (-15, 52, 60) -> flat=20.1, dy=+11, standing on netherrack
  const spawnerPath = require.resolve('../src/fortress/spawner')
  const swLegsSrc = declSource(spawnerPath, 'swLegs')
  const legCalls: Array<{ tx: number; tz: number }> = []
  const pos = new Vec3(-17, 63, 40)
  const ctxLegs = cjsContext({
    sb: {
      sp: null,
      fort: { x: -15, y: 52, z: 60, dimension: 'the_nether' },
      bot: {
        entity: { position: pos },
        health: 20,
        blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
      },
      session: {},
      ctl: { aborted: false },
      deadline: 500_000,
      tunnel: false,
      legs: [],
      spawnerNear: () => null
    },
    gameClock: { now: () => 1000 },
    worlds: { worldOfRecord: () => 'the_nether' },
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    placeOf: () => ({ x: -15, y: 52, z: 60, dimension: 'the_nether' }),
    PLACE: 'крепость (ад)',
    pieLead: () => null,
    legTo: async (_s: any, _c: any, tx: number, tz: number) => {
      legCalls.push({ tx, tz })
      // Simulate closing from flat=20 to flat=10 so loop cleanly finishes
      pos.x = -15
      pos.z = 50
      return { ok: true }
    },
    require: () => ({ look: () => ({ seen: 0 }), locate: () => [] })
  })
  await vm.runInNewContext(`${swLegsSrc}\nswLegs(sb)`, ctxLegs)
  assert.ok(legCalls.length >= 1, 'swLegs must not break at flat=20 when standing on netherrack 11 bl. above fortress deck')

  // Part B: tour at (-17, 63, 40) with fortress at (-15, 52, 60) triggers stairStep descent even though y=63 <= 76
  const tourPath = require.resolve('../src/fortress/tour')
  const tourSrc = declSource(tourPath, 'tour')
  let stairSteps = 0
  const tPos = new Vec3(-17, 63, 40)
  const ctxTour = cjsContext({
    session: {
      bot: {
        entity: { position: tPos },
        health: 20,
        inventory: { items: () => [{ name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 0 }], slots: [] },
        blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
      },
      mcData: {},
      journal: {}
    },
    ctl: { aborted: false },
    opts: { deadline: 500_000, hops: 2, pie: true },
    Vec3,
    gameClock: { now: () => 1000 },
    worlds: { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    PLACE: 'крепость (ад)',
    placeOf: () => ({ x: -15, y: 52, z: 60, dimension: 'the_nether' }),
    log () {},
    look: () => ({ seen: 2, seenList: [new Vec3(-17, 52, 40)], spawners: null, blazes: null, blazeList: [] }),
    rememberSpawner () {},
    keepBlocks: async () => {},
    needsBurnBail: () => false,
    spawnerHint: () => null,
    deckLong: () => null,
    deckLeg: () => null,
    axisLeg: () => null,
    viewLeg: () => null,
    climbTo: async () => ({ ok: false }),
    climbWalk: async () => ({ ok: false }),
    legTo: async () => ({ ok: false }),
    require: (id: string) => {
      if (id.endsWith('endportal-descent')) {
        return {
          stairStep: async () => {
            stairSteps++
            tPos.y -= 1
            return { moved: true }
          }
        }
      }
      if (id.endsWith('perception/senses')) return { heard: () => [] }
      if (id.endsWith('tunnel')) return { lowUses: () => 131, highPickUses: () => 0 }
      if (id.endsWith('blaze/targets')) return { isolatedRangedBlaze: () => false }
      if (id.endsWith('blaze/potions')) return { hasEffect: () => false }
      if (id.endsWith('build')) return { towerUp: async () => ({ ok: false }), digUp: async () => ({ dug: 0 }) }
      if (id.endsWith('pick')) return { blockSeen: () => false }
      return {}
    }
  })
  await vm.runInNewContext(`${tourSrc}\ntour(session, ctl, opts)`, ctxTour)
  assert.ok(stairSteps >= 1, `tour standing on netherrack at y=63 above fortress y=52 must invoke stairStep descent (got ${stairSteps})`)
})

test('W205-4: gold-armored fortress axis sweep enables openLegs AND speedrun planner picks FindFortress after 80 traded ingots + 2x FR + 2 pearls (w204-l3/s4)', async () => {
  // Part A: core/speedrun.ts w204-l3/s4 contract
  const reg = speedrunRegistry({ eyes: 12 })
  const state = emptyWorld()
  state.dimension = 'the_nether'
  state.position = { x: 153, y: 69, z: 49 }
  state.health = 20
  state.hunger = 18
  state.inventory = { ender_pearl: 2, potion: 2, iron_pickaxe: 1, stone_pickaxe: 2, cooked_mutton: 6, flint_and_steel: 1 }
  state.resources = {
    wood: 8, stone_tool: 2, iron: 3, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 6, food_points: 36, bucket: 1, water: 1, lighter: 1, obsidian: 9,
    beds: 1, pearls: 2, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 128, shield: 1
  }
  state.facts = {
    entered_nether: fact(true, 'observed', 1),
    nether_ready: fact(true, 'observed', 1),
    nether_tools_ready: fact(true, 'observed', 1),
    nether_pick_swings: fact(240, 'observed', 1),
    portal: fact(true, 'observed', 1),
    nether_portal: fact(true, 'observed', 1),
    bastion: fact(true, 'observed', 1),
    bastion_position: fact({ x: 153, y: 69, z: 49 }, 'observed', 1),
    bastion_traded: fact(80, 'observed', 1),
    bastion_gold_dug: fact(9, 'observed', 1),
    fire_resistance_count: fact(2, 'observed', 1),
    blaze_allowed: fact(true, 'observed', 1),
    dragon_dead: fact(false, 'observed', 1)
  }
  const p = plan(reg, state, dragonGoal)
  assert.ok(p.steps.length > 0, 'planner must produce a valid speedrun plan')
  assert.equal(p.steps[0].id, 'FindFortress', `expected FindFortress after 80 traded + 2x FR + 2 pearls, got ${p.steps.slice(0, 3).map(s => s.id).join(' -> ')}`)

  // Part B: fortress/sweep.ts enables openLegs on plan.rings.axes when goldWornNow=true
  const sweepPath = require.resolve('../src/fortress/sweep')
  const sweepSrc = declSource(sweepPath, 'sweep')
  const walkOpts: any[] = []
  const saved: any = {
    fortressSearch: {
      world: 'the_nether',
      origin: { x: 150, z: 50 },
      region: [0, -1],
      done: [],
      wps: [{ x: 180, z: -200 }],
      i: 0,
      rings: { axes: true, wps: [{ x: 150, z: -90, ax: 0, az: -1, R: 140, clear: 12 }], i: 0 }
    }
  }
  const session: any = {
    bot: {
      entity: { position: new Vec3(153, 69, 49) },
      inventory: { slots: { 8: { name: 'golden_boots' } }, items: () => [{ name: 'stone_pickaxe', count: 2 }] },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
    },
    journal: { state: saved, patch: (fn: (s: any) => void) => fn(saved) }
  }
  const ctx = cjsContext({
    session,
    ctl: { aborted: false },
    opts: { deadline: 500_000, glance: async () => ({ seen: 0 }), legs: [], v: { seen: 0 }, want: 'fortress', high: true, skipSites: [] },
    gameClock: { now: () => 1000 },
    log () {},
    xyz: (p2: any) => ({ x: p2.x, y: p2.y, z: p2.z }),
    regionOf: (x: number, z: number) => [Math.floor(x / 432), Math.floor(z / 432)],
    same: (a: any, b: any) => a && b && a[0] === b[0] && a[1] === b[1],
    stripesOf: () => [{ x: 180, z: -200 }],
    bastionRegions: () => [],
    gridNextRegion: () => [0, -1],
    nextRegion: () => null,
    axisScoreOf: () => 1,
    openDirections: () => Array.from({ length: 8 }, (_, k) => ({ k, clear: 12 })),
    placeOf: () => null,
    PLACE: 'крепость (ад)',
    pieLead: () => null,
    worlds: { worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
    climbWalk: async () => ({ ok: false }),
    highLook: async () => ({ up: 0, skipped: 'ok', seen: 0, bastion: false, v: { seen: 0 } }),
    legTo: async () => ({ ok: false }),
    notePassed: () => {},
    walkTo: async (_s: any, _c: any, _to: any, o: any) => {
      walkOpts.push({ openLegs: o.openLegs, blindMax: o.blindMax })
      ctx.ctl.aborted = true
      return { v: { seen: 0 }, stopped: 'прервано' }
    },
    require: (id: string) => {
      if (id.endsWith('take-gold-block')) return { goldWorn: () => true }
      if (id.endsWith('blaze/potions')) return { drinkable: () => true }
      if (id.endsWith('perception/senses')) return { pie: () => ({ byType: {} }) }
      return {}
    }
  })
  await vm.runInNewContext(`${sweepSrc}\nsweep(session, ctl, opts)`, ctx)
  assert.equal(walkOpts.length, 1, 'fortress axis sweep must invoke walkTo')
  assert.equal(walkOpts[0].openLegs, true, 'gold-armored fortress axis search must enable openLegs')
})

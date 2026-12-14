'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { plan } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact } from '../src/core/world-state'
import { safeSwatAim, swatInstall } from '../src/ne-guard/swat'
import {
  replenishNetherTools,
  resetFailedMaterialExplores,
  type NetherSupplyPort,
  type NetherSupplyState
} from '../src/campaign/nether-supply'

const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

test('W170-1: speedrun planner picks GetBlazeRods before HuntEndermen when holding FR with known fortress (w169-l25 s1@18m)', () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -100, y: 44, z: 39 }
  s.health = 20
  s.hunger = 20
  s.tod = 5524
  s.facts.tod = fact(5524, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -227, y: 76, z: -381 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -33, y: 65, z: -56 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(1798, 'observed', 0)
  s.facts.fire_resistance_count = fact(3, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 64, z: 3 }, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: -19, y: 53, z: 59 }, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 6, stone_tool: 2, iron: 7, raw_iron: 0, iron_pick: 2, diamond_pick: 1,
    food: 5, food_points: 30, bucket: 2, water: 1, lighter: 8, obsidian: 11,
    beds: 1, pearls: 9, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 134, shield: 1
  }
  s.inventory = {
    ender_pearl: 9, potion: 3, splash_potion: 2, obsidian: 11, string: 18,
    iron_pickaxe: 1, diamond_pickaxe: 1, iron_sword: 2, cooked_mutton: 5, flint_and_steel: 2
  }

  const registry = speedrunRegistry({ eyes: 12 })
  const p = plan(registry, s, dragonGoal, { rootExcluded: new Set(['BastionBarter']) })
  assert.equal(p.reason, 'goal')
  const ids = p.steps.map(st => st.id)
  const rodsIdx = ids.indexOf('GetBlazeRods')
  const huntIdx = ids.indexOf('HuntEndermen')
  assert.ok(rodsIdx >= 0, `expected GetBlazeRods in plan: ${JSON.stringify(ids)}`)
  assert.equal(ids[0], 'GetBlazeRods', `expected GetBlazeRods FIRST with 3x FR + known fortress, got ${JSON.stringify(ids.slice(0, 4))}`)
  if (huntIdx >= 0) assert.ok(rodsIdx < huntIdx, `GetBlazeRods (${rodsIdx}) must precede HuntEndermen (${huntIdx})`)
})

test('W170-2: ne-guard swat blocks self-detonation into nearby walls/tunnels while still swatting in open air (w169-l25 s2)', () => {
  const pick = require('../src/pick')
  const eye = new Vec3(0.5, 67.62, 0.5)
  const origin = new Vec3(0.5, 67.6, 2.5)
  const fbBox = {
    min: { x: origin.x - 1.5, y: origin.y - 1.5, z: origin.z - 1.5 },
    max: { x: origin.x + 1.5, y: origin.y + 1.5, z: origin.z + 1.5 }
  }
  const solid = { name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
  const air = { name: 'air', boundingBox: 'empty', shapes: [] }

  // Case A: closed 1x2 tunnel (wall behind fireball at z=4, ceiling at y=68, side walls at x=-1,1) -> NO safe ray -> null!
  const tunnelBot: any = {
    entity: { position: new Vec3(0.5, 66, 0.5), height: 1.8 },
    blockAt: (p: any) => {
      if (p.z >= 4 || p.y >= 68 || p.x <= -1 || p.x >= 2 || p.y <= 65) return solid
      return air
    }
  }
  const tunnelAim = safeSwatAim(tunnelBot, origin, origin, eye, fbBox, pick)
  assert.equal(tunnelAim, null, 'must refuse to swat fireball inside closed tunnel where deflect would blow up in face')

  // Case B: wall directly behind fireball (z=4) ONLY, open sky above (y>=68 is air) -> redirects upward safely!
  const wallBot: any = {
    entity: { position: new Vec3(0.5, 66, 0.5), height: 1.8 },
    blockAt: (p: any) => (p.z === 4 && p.y <= 67 ? solid : air)
  }
  const skyAim = safeSwatAim(wallBot, origin, origin, eye, fbBox, pick)
  assert.ok(skyAim, 'must find safe upward deflection ray when sky above is open')
  assert.ok(skyAim.y > origin.y, `expected upward safe aim above wall, got y=${skyAim.y} vs origin.y=${origin.y}`)

  // Case C: full swatInstall inside closed tunnel with shield up -> must NOT drop shield and must NOT call bot.attack!
  const client: any = new EventEmitter()
  let deactivated = 0
  let attacked = 0
  const fbEntity: any = { id: 77, name: 'fireball', position: new Vec3(0.5, 67.1, 4.0) }
  const bot: any = Object.assign(new EventEmitter(), {
    _client: client,
    registry: { entitiesByName: { fireball: { id: 42 } } },
    entity: { position: new Vec3(0.5, 66, 0.5), height: 1.8, yaw: Math.PI, pitch: 0 },
    entities: { 77: fbEntity },
    usingHeldItem: true,
    blockAt: tunnelBot.blockAt,
    deactivateItem: () => { deactivated++ },
    look: async () => {},
    attack: () => { attacked++ }
  })
  const st = swatInstall(bot)
  st.fb.set(77, { id: 77, bx: 0.5, by: 67.1, bz: 3.5, x: 0.5, y: 67.1, z: 3.5, vx: 0, vy: 0, vz: -0.9, hitAt: 0 })
  bot.emit('physicsTick')
  bot.emit('physicTick')
  bot.emit('physicsTick')
  assert.equal(deactivated, 0, 'must NOT lower shield when no safe open deflect ray exists')
  assert.equal(attacked, 0, 'must NOT attack/deflect fireball into tunnel wall')
})

test('W170-3: sealedSurvey tries >=3 probe angles before stopping on exposed ledge (w169-l25 s4)', async () => {
  const src = declSource(require.resolve('../src/bastion/run-loop'), 'sealedSurvey')
  const pos = new Vec3(75, 63, 12)
  const bot: any = {
    health: 20,
    entity: { position: pos, onGround: true },
    entities: {},
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 2 }, { name: 'iron_pickaxe', count: 1 }] }
  }
  const boreCalls: Array<{ x: number, z: number }> = []
  const ctx = cjsContext({
    Vec3,
    gameClock: { now: () => 100000 },
    goldWorn: () => false,
    mobs: () => [],
    seesMob: () => false,
    survey () {},
    bruteDefense: async () => false,
    bastionChestPieAim: () => null,
    probeTarget: (_pos: any, _c: any, _b: any, n: number) => ({ x: 60 + n * 5, z: 4 + n * 5 }),
    predictGoldAsync: async () => ({ start: null }),
    rememberStarts () {},
    log () {},
    xyz: (p: any) => p,
    require: (id: string) => {
      if (id.includes('nether-cover')) return {
        blind: () => true,
        closedBore: async (_s: any, _c: any, aim: any) => {
          boreCalls.push(aim)
          return { ok: false, moved: 0, down: 0, dug: 0, why: 'на открытом: ни вниз, ни в стену' }
        }
      }
      if (id.includes('tunnel')) return {
        lowPicks: () => 2,
        lowUses: () => 180,
        highPickUses: () => 200,
        pickBudget: () => ({ craftable: 0 })
      }
      return {}
    }
  })
  const sealedSurvey = vm.runInNewContext(`${src}; sealedSurvey`, ctx)
  const st: any = {
    probes: 0, bricks: new Map([['60,77,4', {}]]), gold: new Map(), pred: new Map(),
    chestSeen: new Map(), looted: new Set(), been: [], visited: new Set()
  }
  const bx: any = {
    session: { bot, mcData }, ctl: { aborted: false }, bot, st,
    deadline: 500000, center: { x: 60, y: 77, z: 4 }, points: [], vantage: 0
  }

  // Probes 1 and 2 hit exposed ledge -> must return 'next' to try adjacent ±55° wall angles!
  const t1 = await sealedSurvey(bx)
  assert.equal(t1, 'next', 'probe 1 on exposed ledge must NOT give up in 2s before trying adjacent angles')
  assert.equal(st.notRecognized, undefined)

  const t2 = await sealedSurvey(bx)
  assert.equal(t2, 'next', 'probe 2 on exposed ledge must try probe 3 angle too')
  assert.equal(st.notRecognized, undefined)

  // Probe 3 still stuck on exposed ledge -> now stops cleanly
  const t3 = await sealedSurvey(bx)
  assert.equal(t3, 'stop', 'after 3 exposed-ledge probes with 0 progress, must stop cleanly')
  assert.equal(st.notRecognized, true)
  assert.ok(boreCalls.length >= 3, `expected >=3 closedBore probe angles tried, got ${boreCalls.length}`)
})

test('W170-4: loopSelect escapes fire immediately when 0 filler blocks or after box+refuge NO_BLOCKS (w169-l3 s1@77.3m)', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: Array<{ method: string, params: any }> = []
  let fakeNow = 200000
  let inv: Record<string, number> = {}
  let curHp = 1
  const makeLoop = () => {
    const ctx = cjsContext({
      only: null,
      state: { dimension: 'the_nether', health: curHp, food: 4, pos: { x: 24, y: 58, z: -6 }, fireResistance: false, tactics: { threatLevel: 1, state: {} } },
      sit: { inLava: false, onFire: true, foes: 1, inWater: false },
      died: false,
      gameClock: { now: () => fakeNow },
      dim: () => 'the_nether',
      setStage () {},
      log () {},
      have: (pat: any) => Object.entries(inv).reduce((n, [k, v]) => n + (typeof pat?.test === 'function' ? (pat.test(k) ? v : 0) : (k === pat ? v : 0)), 0),
      fireResNow: () => 0,
      sense: async () => {},
      leaveBlazeFire: async () => false,
      act: async (method: string, params: any) => {
        calls.push({ method, params })
        if (method === 'shelter') return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } }
        if (method === 'refuge') return { status: 'done', code: 'NO_BLOCKS', detail: { stopped: 'NO_BLOCKS: бегство: хп 1 -> 1, 0 с' } }
        return { status: 'done', detail: {} }
      }
    })
    return vm.runInNewContext(`${src}; loopSelect`, ctx)
  }

  // Case A: 0 blocks -> must NOT call shelter(box) or refuge(stayIn); goes straight to escape_fire!
  inv = {}
  calls.length = 0
  const loopSelectA = makeLoop()
  await loopSelectA({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(calls.some(c => c.method === 'shelter'), false, 'with 0 blocks must skip futile shelter(box)')
  assert.equal(calls.some(c => c.method === 'escape_fire'), true, 'with 0 blocks must run escape_fire immediately')

  // Case B: has blocks at hp=10, but shelter(box) fails to close AND refuge returns NO_BLOCKS -> 2nd tick runs escape_fire!
  inv = { netherrack: 12 }
  curHp = 10
  calls.length = 0
  const loopSelectB = makeLoop()
  await loopSelectB({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(calls.some(c => c.method === 'shelter'), true)
  assert.equal(calls.some(c => c.method === 'refuge'), true)
  fakeNow += 1000
  calls.length = 0
  await loopSelectB({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(calls.some(c => c.method === 'shelter'), false, '2nd tick after box+NO_BLOCKS must NOT spin in shelter(box)')
  assert.equal(calls.some(c => c.method === 'escape_fire'), true, '2nd tick after box+NO_BLOCKS must fall back to escape_fire')
})

test('W170-5: replenishNetherTools crafts emergency expendable wooden_pickaxe from oak_planks×5 + stick×5 when only iron_pickaxe remains (w169-l3 s1@48m)', async () => {
  resetFailedMaterialExplores()
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    inventory: { oak_planks: 5, stick: 5, crafting_table: 1, iron_pickaxe: 1 },
    pickSwings: 23,
    pos: { x: 37, y: 48, z: 102 }
  }
  let now = 300000
  let exploreCalls = 0
  const crafted: string[] = []
  const port: NetherSupplyPort = {
    observe: async () => state,
    now: () => now,
    interrupted: () => false,
    log () {},
    async act (method) {
      now += 1000
      if (method === 'explore') {
        exploreCalls++
        return { status: 'done', detail: { note: 'пути нет ни в одну из 8 сторон отсюда — смени место или цель' } }
      }
      return { status: 'failed' }
    },
    async craft (item) {
      crafted.push(item)
      if (item === 'wooden_pickaxe') {
        if ((state.inventory.oak_planks || 0) < 3 || (state.inventory.stick || 0) < 2) return false
        state.inventory.oak_planks -= 3
        state.inventory.stick -= 2
        state.inventory.wooden_pickaxe = (state.inventory.wooden_pickaxe || 0) + 1
        state.pickSwings += mcData.itemsByName.wooden_pickaxe.maxDurability
        return true
      }
      return false
    }
  }

  await replenishNetherTools(port)
  assert.equal(state.inventory.wooden_pickaxe, 1, 'must drop RESERVE=4 to craft 1st expendable wooden_pickaxe from oak_planks×5 + stick×5')
  assert.equal(state.inventory.oak_planks, 2)
  assert.ok(state.pickSwings >= 80)

  // Subsequent call in same boxed-in sector with fresh planks skips doomed explore(blackstone) immediately
  state.inventory.oak_planks = 20
  state.inventory.stick = 8
  exploreCalls = 0
  const r2 = await replenishNetherTools(port)
  assert.equal(exploreCalls, 0, 'boxed-in sector after «пути нет» must skip repeated doomed explore')
  assert.equal(r2.ready, true)
  resetFailedMaterialExplores()
})

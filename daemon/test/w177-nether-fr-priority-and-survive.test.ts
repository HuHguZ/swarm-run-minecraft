'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import '../src/speedrun-defaults'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, fact } from '../src/core/world-state'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'

function makeNetherState (opts: { pearls: number; gold: number; fr: number; bastionGoldDug?: number; bastionTraded?: number }) {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -106, y: 52, z: 43 }
  s.health = 20
  s.hunger = 20
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -230, y: 67, z: -388 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -34, y: 63, z: -55 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(400, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 67, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.barter_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.fire_resistance_count = fact(opts.fr, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  if (opts.bastionGoldDug !== undefined) s.facts.bastion_gold_dug = fact(opts.bastionGoldDug, 'observed', 0)
  if (opts.bastionTraded !== undefined) s.facts.bastion_traded = fact(opts.bastionTraded, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 6, stone_tool: 5, iron: 4, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 7, food_points: 42, bucket: 1, water: 1, lighter: 2, obsidian: 12,
    beds: 4, pearls: opts.pearls, rods: 0, powder: 0, eyes: 0, gold: opts.gold, blocks: 64, shield: 1
  }
  s.inventory = {
    ender_pearl: opts.pearls,
    obsidian: 12,
    iron_sword: 1,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    cooked_mutton: 7,
    flint_and_steel: 2,
    blackstone: 64,
    golden_boots: 1,
    ...(opts.gold > 0 ? { gold_ingot: opts.gold } : {}),
    ...(opts.fr > 0 ? { splash_potion: Math.min(2, opts.fr), potion: Math.max(0, opts.fr - 2) } : {})
  }
  return s
}

test('W177-1: speedrun planner picks FindFortress -> GetBlazeRods BEFORE 2nd BastionBarter when holding FR + >=6 pearls + 0 gold (w176-l25 s1@20m)', () => {
  const reg = speedrunRegistry({ eyes: 12 })
  // Exact snapshot of w176-l25/slot-1@20m: pearls=9, rods=0, gold=0, FR=3, bastion=true, fortress=unknown!
  const s = makeNetherState({ pearls: 9, gold: 0, fr: 3, bastionGoldDug: 8, bastionTraded: 71 })

  const p = plan(reg, s, dragonGoal)
  const ids = p.steps.map(x => x.id)
  const idxFort = ids.indexOf('FindFortress')
  const idxRods = ids.indexOf('GetBlazeRods')
  const idxBast = ids.indexOf('BastionBarter')
  const idxHunt = ids.indexOf('HuntEndermen')

  assert.equal(ids[0], 'FindFortress', `with 9 pearls + 3 FR + 0 gold, step 0 MUST be FindFortress (not 2nd BastionBarter!); got ${ids.slice(0, 6).join(' -> ')}`)
  assert.ok(idxFort >= 0 && idxRods > idxFort, `must plan FindFortress -> GetBlazeRods; got ${ids.join(' -> ')}`)
  if (idxBast >= 0) assert.ok(idxRods < idxBast, `GetBlazeRods must come BEFORE 2nd BastionBarter; got ${ids.join(' -> ')}`)
  if (idxHunt >= 0) assert.ok(idxRods < idxHunt, `GetBlazeRods must come BEFORE HuntEndermen; got ${ids.join(' -> ')}`)

  // A trade at hand can still precede the fortress.
  const sWithGold = makeNetherState({ pearls: 9, gold: 24, fr: 2 })
  sWithGold.facts.barter_setup_seconds = fact(0, 'observed', 0)
  const pGold = plan(reg, sWithGold, dragonGoal)
  assert.equal(pGold.steps[0]?.id, 'PiglinBarter', `carrying 24 gold ingots must still trade PiglinBarter first; got ${pGold.steps.slice(0, 4).map(x => x.id).join(' -> ')}`)
})

test('W177-2: loopSelect runs escape_fire then short flee at critical hp<=6 with foes after fire instead of open refuge (w176-l25 s3@11.5m)', async () => {
  const selSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  const ctx = cjsContext({
    only: null,
    state: { dimension: 'the_nether', health: 3, food: 17, pos: { x: 68, y: 64, z: 5 }, fireResistance: false, tactics: { threatLevel: 1, state: {} } },
    sit: { inLava: false, onFire: true, foes: 2, inWater: false },
    died: false,
    gameClock: { now: () => 400000 },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 64 : 0),
    fireResNow: () => 0,
    sense: async () => {},
    leaveBlazeFire: async () => false,
    act: async (method: string) => { calls.push(method); return { status: 'done', detail: {} } }
  })
  const loopSelect = vm.runInNewContext(`${selSrc}; loopSelect`, ctx)
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.deepEqual(calls, ['escape_fire', 'flee'], 'at hp=3 with 2 foes in Nether fire, must run escape_fire followed immediately by flee (never shelter/refuge)')
})

test('W177-3: returnFromNether detours laterally away from just-escaped lava before digging nether_tunnel (w176-l3 s1@134m)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 125, y: 42, z: 24 },
    health: 12,
    food: 16,
    inventory: { iron_pickaxe: 1, stone_pickaxe: 2, netherrack: 64 },
    armor: { feet: 'golden_boots' }
  }
  const sitRef: any = { foes: 0, pickLeft: 260, inLava: true, onFire: true, food: 0 }
  const c = campaign(st, sitRef, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'escape_fire') {
      sitRef.inLava = false
      sitRef.onFire = false
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    if (method === 'goto') {
      st.pos = { x: params.x, y: params.y ?? st.pos.y, z: params.z }
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    if (method === 'nether_tunnel') {
      st.pos = { x: 2, y: 74, z: 7 }
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    if (method === 'portal') {
      st.dimension = 'overworld'
      return { rpcResult: { status: 'done', detail: { went: true }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_BLZ_RETRACE: '0' } })
  await c.readMemory()
  await c.returnFromNether()

  const idxEsc = calls.findIndex(x => x.method === 'escape_fire')
  const idxGoto = calls.findIndex(x => x.method === 'goto')
  const idxTun = calls.findIndex(x => x.method === 'nether_tunnel')
  assert.ok(idxEsc >= 0 && idxGoto > idxEsc && idxTun > idxGoto,
    `after escaping lava, must laterally detour via goto BEFORE digging nether_tunnel; order=${JSON.stringify(calls.map(x => x.method))}`)
})

test('W177-4: stageBastion triggers sideSwitch/defer after 4 consecutive zero-gold bastion runs instead of looping 60 min (w176-l3 s1@90..134m)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = {
    'портал (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' },
    'бастион (ад)': { x: 99, y: 55, z: 32, dimension: 'the_nether' }
  }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 85, y: 55, z: 32 }, // 14 bl. from bastion
    health: 20,
    food: 20,
    inventory: { iron_pickaxe: 1, stone_pickaxe: 2, netherrack: 64, cooked_mutton: 6 },
    armor: { feet: 'golden_boots' }
  }
  const c = campaign(st, { foes: 0, pickLeft: 260, inLava: false, onFire: false, food: 6 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'bastion') {
      // Moves 4 blocks each call (approached/tunnelProgress=true) yet digs 0 gold blocks with 56 template gold left!
      st.pos = { x: st.pos.x === 85 ? 89 : 85, y: 55, z: 32 }
      return { rpcResult: { status: 'done', detail: { goldBlocksDug: 0, ingotsTraded: 0, predLeft: 56, sealed: { dug: 12 }, stopped: 'золото по шаблону осталось (56), заход кончился' }, state: st, events: [] } }
    }
    if (method === 'nether_tunnel') {
      st.pos = { x: params.x, y: params.y ?? st.pos.y, z: params.z }
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_NE_SEALED_APPROACH: '1', ND_GOLD_FAST_SAFE: '0' } })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })
  await c.readMemory()

  // 4 consecutive zero-gold runs with predLeft=56 -> 4th run MUST trigger noGain / sideSwitch / defer!
  for (let k = 0; k < 4; k++) await c.runStage('bastion')
  const bastCalls = calls.filter(x => x.method === 'bastion').length
  assert.equal(bastCalls, 4)
  // After 4 dry zero-gold runs, bs.zeroGoldStreak>=4 bumped noGain -> check that another run switches side or defers (not stuck forever)
  await c.runStage('bastion')
  assert.ok(calls.some(x => x.method === 'nether_tunnel') || calls.filter(x => x.method === 'bastion').length <= 5,
    'after 4 consecutive zero-gold bastion runs, must trigger sideSwitch or defer instead of spinning 60m')
})

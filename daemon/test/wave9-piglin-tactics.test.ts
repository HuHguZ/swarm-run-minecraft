'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { candidates, meleeCornerStand, type TacticalState } from '../src/tactics/state'
import { TacticalGraph } from '../src/tactics/graph'
import { TacticalArbiter } from '../src/tactics/arbiter'
import { observeTactics, holeFastEnough } from '../src/tactics/minecraft/observe'
import { duel } from '../src/ne-guard/fight'

const registry = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const BlockCtor = (require('prismarine-block') as any)(registry)
const piglinFlagsIdx: number = registry.entitiesByName.piglin.metadataKeys.indexOf('mob_flags')

function realBlock (name: string, pos: Vec3) {
  const def = registry.blocksByName[name]
  const b: any = BlockCtor.fromStateId(def.defaultState, 0)
  b.position = pos.clone()
  return b
}

function makeNetherBot (opts: {
  pos?: Vec3
  floorName?: string
  health?: number
  items?: Array<{ name: string; count: number; type?: number }>
  entities?: Record<number, any>
} = {}) {
  const pos = opts.pos ?? new Vec3(27.5, 33, 46.5)
  const floorName = opts.floorName ?? 'polished_blackstone_bricks'
  const invItems = (opts.items ?? []).map(it => ({
    ...it,
    type: it.type ?? registry.itemsByName[it.name]?.id ?? 1
  }))
  const bot: any = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = registry
  bot.health = opts.health ?? 20
  bot.food = 20
  bot.oxygenLevel = 20
  bot.game = { dimension: 'the_nether', gameMode: 'survival', minY: 0, height: 256 }
  bot.entity = {
    id: 1,
    position: pos.clone(),
    velocity: new Vec3(0, 0, 0),
    height: 1.8,
    width: 0.6,
    eyeHeight: 1.62,
    onGround: true,
    isInWater: false,
    yaw: 0,
    pitch: 0,
    metadata: [],
    effects: {}
  }
  bot.entities = { ...(opts.entities ?? {}) }
  bot.heldItem = invItems[0] ?? null
  bot.inventory = { slots: [], items: () => invItems }
  bot.equip = async (item: any) => { bot.heldItem = item }
  bot.look = async (yaw: number, pitch: number) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch }
  bot.lookAt = async () => {}
  bot.attack = () => {}
  bot.clearControlStates = () => {}
  bot.setControlState = () => {}
  bot.pathfinder = { setGoal: () => {} }
  bot.blockAt = (p: Vec3) => {
    const q = p.floored()
    return realBlock(q.y < 33 ? floorName : 'air', q)
  }
  return bot
}

function makePiglin (id: number, pos: Vec3, aggressive = true) {
  const metadata: any[] = []
  if (piglinFlagsIdx >= 0 && aggressive) metadata[piglinFlagsIdx] = 4
  return {
    id,
    name: 'piglin',
    type: 'hostile',
    position: pos,
    height: 1.95,
    width: 0.6,
    metadata,
    equipment: [{ name: 'golden_sword' }],
    isValid: true
  }
}

test('W9-1b Slot 1: holeFastEnough rejects slow polished_blackstone_bricks dig vs rushing Piglin, allows fast netherrack', () => {
  const items = [{ name: 'stone_pickaxe', count: 1 }, { name: 'stone_sword', count: 1 }]
  const blackstoneBot = makeNetherBot({ floorName: 'polished_blackstone_bricks', items })
  const netherrackBot = makeNetherBot({ floorName: 'netherrack', items })

  // Slot 1 exact scenario: Piglin at d=5.8 (ETA ~1.23s) on Bastion polished_blackstone_bricks (2-block dig > 1.2s).
  assert.equal(holeFastEnough(blackstoneBot, 5.8), false, 'slow blackstone hole must NOT start when Piglin arrives in ~1.2s')
  // Farther away (d=11), even blackstone hole finishes before arrival.
  assert.equal(holeFastEnough(blackstoneBot, 11.0), true, 'blackstone hole is fine when foe is 11 blocks away')
  // On soft netherrack (2-block dig ~0.3s), d=5.8 finishes with huge margin.
  assert.equal(holeFastEnough(netherrackBot, 5.8), true, 'fast netherrack hole must remain enabled at d=5.8')
})

test('W9-1b Slot 1: observeTactics does NOT activate netherHide on polished_blackstone_bricks with Piglin at d=5.8 and Hoglin at d=12.7', () => {
  const piglin = makePiglin(12359, new Vec3(27.5, 33, 40.7), true) // d = 5.8
  const hoglin = {
    id: 12368,
    name: 'hoglin',
    type: 'hostile',
    position: new Vec3(27.5, 33, 35.0), // d = 11.5 (within 12)
    height: 1.4,
    width: 1.3965,
    metadata: [],
    equipment: [],
    isValid: true
  }
  const items = [{ name: 'stone_pickaxe', count: 2 }, { name: 'stone_sword', count: 1 }, { name: 'cobblestone', count: 58 }]

  const botBs = makeNetherBot({ floorName: 'polished_blackstone_bricks', items, entities: { 12359: piglin, 12368: hoglin } })
  const sessBs: any = { bot: botBs, mcData: registry, current: null, reflex: null, bus: { emit: () => {} }, tempo: null }
  const stBs = observeTactics(sessBs)!
  assert.equal(stBs.netherHide, false, 'must NOT trigger PillarUp/netherHide hole on slow polished_blackstone_bricks with Piglin at 5.8 bl.')

  const botNr = makeNetherBot({ floorName: 'netherrack', items, entities: { 12359: piglin, 12368: hoglin } })
  const sessNr: any = { bot: botNr, mcData: registry, current: null, reflex: null, bus: { emit: () => {} }, tempo: null }
  const stNr = observeTactics(sessNr)!
  assert.equal(stNr.netherHide, true, 'soft netherrack floor keeps netherHide active against Hoglin + Piglin')
})

test('W9-1b Slot 4: meleeCornerStand keeps LastStand above BlockOff when cornered in 1x2 tunnel with Piglin at d=0.7..1.5', () => {
  const tunnelState = (over: Partial<TacticalState> = {}): TacticalState => ({
    dimension: 'the_nether',
    at: 1000,
    health: 13,
    food: 20,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [{ id: 5782, kind: 'piglin', distance: 1.0, player: false, threatening: true, hit: 8 }],
    incomingProjectiles: 0,
    burning: false,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    cover: false,
    portal: false,
    escapeRoute: false,
    escapeExhausted: false,
    blocks: 399,
    water: false,
    edible: true,
    canFight: false,
    contact: true,
    shelter: 'BlockOff',
    protectedEncounter: false,
    ...over
  })

  // Exact Slot 4 states (d=1.5 hp=20, d=1.0 hp=13, d=0.7 hp=6) where BlockOff previously preempted LastStand and died!
  for (const [d, hp] of [[1.5, 20], [1.0, 13], [0.7, 6]] as const) {
    const s = tunnelState({ health: hp, enemies: [{ id: 5782, kind: 'piglin', distance: d, player: false, threatening: true, hit: 8 }] })
    assert.equal(meleeCornerStand(s), true, `meleeCornerStand must be true at d=${d}, hp=${hp}`)
    assert.equal(candidates(s)[0]?.id, 'LastStand', `LastStand must beat BlockOff at d=${d}, hp=${hp}`)
    assert.equal(new TacticalGraph().canTransition('BlockOff', 'LastStand', s), true)
  }

  // Arbiter holds LastStand even when escapeExhausted flickers from true -> false.
  const arbiter = new TacticalArbiter()
  const first = arbiter.decide(tunnelState({ at: 1000, health: 20, escapeExhausted: true }))
  assert.equal(first.selected?.id, 'LastStand')
  const flickered = arbiter.decide(tunnelState({ at: 1450, health: 13, escapeExhausted: false }))
  assert.equal(flickered.selected?.id, 'LastStand')
  assert.equal(flickered.change, false, 'BlockOff must NOT preempt LastStand on escapeExhausted flicker')

  // Contrast checks: open escapeRoute, canFight=true, brute, or creeper do NOT trigger meleeCornerStand.
  assert.equal(meleeCornerStand(tunnelState({ escapeRoute: true })), false)
  assert.equal(meleeCornerStand(tunnelState({ canFight: true })), false)
  assert.equal(meleeCornerStand(tunnelState({ enemies: [{ id: 2, kind: 'piglin_brute', distance: 1.5, player: false, threatening: true, hit: 13 }] })), false)
  assert.equal(meleeCornerStand(tunnelState({ enemies: [{ id: 3, kind: 'creeper', distance: 1.5, player: false, threatening: true, hit: 22 }] })), false)
})

test('W9-1b: ne-guard duel re-equips stone_sword before attacking even if heldItem drifted to stone_pickaxe', async () => {
  const piglin = makePiglin(5782, new Vec3(27.5, 33, 44.7), true) // d = 1.8
  const bot = makeNetherBot({
    floorName: 'netherrack',
    items: [
      { name: 'stone_pickaxe', count: 1 },
      { name: 'stone_sword', count: 1 }
    ],
    entities: { 5782: piglin }
  })
  // Simulate heldItem drifting back to stone_pickaxe mid-duel right before swing.
  const pickaxe = bot.inventory.items()[0]
  const origLookAt = bot.lookAt
  let drifted = false
  bot.lookAt = async (...args: any[]) => {
    if (!drifted) { drifted = true; bot.heldItem = pickaxe }
    return origLookAt(...args)
  }
  let weaponOnAttack: string | null = null
  bot.attack = () => {
    weaponOnAttack = bot.heldItem?.name ?? null
    piglin.isValid = false
    delete bot.entities[5782]
  }
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  const res = await duel({ bot }, ctl, piglin, 3000, { lastStand: true })
  assert.equal(res.killed, true)
  assert.equal(res.swings, 1)
  assert.equal(weaponOnAttack, 'stone_sword', 'must re-equip best sword before swinging if heldItem drifted to pickaxe')
})

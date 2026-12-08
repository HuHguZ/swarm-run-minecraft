'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { candidates, threatLevel, type TacticalState } from '../src/tactics/state'
import { TacticalGraph } from '../src/tactics/graph'
import { observeTactics } from '../src/tactics/minecraft/observe'
import { digAirPocket, escapeCloud } from '../src/tactics/minecraft/system'
import { rangedGuard, meleeGuard } from '../src/ow-shield'
import * as clutchBlocks from '../src/clutch/blocks'
import * as armor from '../src/armor'
import * as flee from '../src/flee'
import { dropOptions } from '../src/flee-drop'
import { blockBehind } from '../src/combat/rear-barrier'

function baseState (over: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'overworld',
    at: 1000,
    health: 20,
    food: 20,
    armor: 0,
    weapon: true,
    shield: true,
    enemies: [],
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
    escapeRoute: true,
    blocks: 16,
    water: false,
    edible: true,
    canFight: true,
    contact: false,
    shelter: null,
    protectedEncounter: false,
    ...over
  }
}

function makeBlock (name: string, pos: Vec3, boundingBox = /^(air|cave_air|void_air|water|lava|fire|cobweb)$/.test(name) ? 'empty' : 'block') {
  return {
    name,
    type: name === 'air' ? 0 : 1,
    stateId: name === 'air' ? 0 : 1,
    position: pos.clone(),
    boundingBox,
    shapes: boundingBox === 'block' || name === 'cobweb' ? [[0, 0, 0, 1, 1, 1]] : [],
    diggable: name !== 'bedrock' && name !== 'obsidian',
    hardness: name === 'bedrock' ? -1 : name === 'dirt' ? 0.5 : 1.5,
    material: null,
    digTime: () => name === 'bedrock' ? Infinity : 200
  }
}

function mockSessionBot (opts: {
  dimension?: string
  pos?: Vec3
  oxygenLevel?: number
  inWater?: boolean
  blockAt?: (p: Vec3) => any
  entities?: Record<number, any>
  items?: any[]
  slots?: any[]
  airManaged?: boolean
} = {}) {
  const pos = opts.pos ?? new Vec3(0.5, 64, 0.5)
  const items = opts.items ?? []
  const slots = opts.slots ?? new Array(46).fill(null)
  const bot: any = Object.assign(new EventEmitter(), {
    game: { dimension: opts.dimension ?? 'overworld', gameMode: 'survival', minY: -64 },
    health: 20,
    food: 20,
    oxygenLevel: opts.oxygenLevel ?? 20,
    entity: {
      id: 1,
      position: pos.clone(),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      height: 1.8,
      width: 0.6,
      onGround: !opts.inWater,
      isInWater: !!opts.inWater,
      isInLava: false,
      metadata: [],
      effects: {}
    },
    entities: opts.entities ?? {},
    players: {},
    inventory: {
      items: () => items,
      slots
    },
    registry: {
      blocksByName: {},
      effectsByName: {},
      foodsByName: {},
      entitiesByName: {
        player: { metadataKeys: ['shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity', 'pose'] },
        skeleton: { metadataKeys: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'living_entity_flags'] },
        piglin: { metadataKeys: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'living_entity_flags', 'i', 'j', 'k', 'l', 'm', 'n', 'mob_flags', 'is_baby', 'is_charging_crossbow'] },
        area_effect_cloud: { metadataKeys: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'radius'] }
      }
    },
    blockAt: opts.blockAt ?? ((p: Vec3) => makeBlock(p.y < 64 ? 'stone' : 'air', p.floored())),
    world: { raycast: () => null },
    pathfinder: { setGoal: () => {} },
    setControlState: () => {},
    clearControlStates: () => {},
    look: async () => {},
    lookAt: async () => {}
  })
  const session: any = {
    bot,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    _airManaged: !!opts.airManaged
  }
  return { session, bot }
}

// ---------------------------------------------------------------- W2-3a: Drowning & Air-Pocket Reflex
test('W2-3a: drowning under ceiling triggers early at oxygen<=10 (L3) and escalates to L4 criticalAir at oxygen<=6', () => {
  const blockAt = (p: Vec3) => {
    const f = p.floored()
    if (f.y >= 66) return makeBlock('stone', f) // solid cave ceiling overhead
    if (f.y >= 64) return makeBlock('water', f)
    return makeBlock('stone', f)
  }
  const { session } = mockSessionBot({ pos: new Vec3(0.5, 64, 0.5), oxygenLevel: 10, inWater: true, blockAt })
  const s10 = observeTactics(session)!
  assert.equal(s10.waterCeilingBlocked, true)
  assert.equal(s10.drowning, true)
  assert.equal(s10.criticalAir, false)
  assert.equal(threatLevel(s10), 3)
  assert.equal(candidates(s10)[0].id, 'Surface')

  // Escalate to Level 4 criticalAir when oxygen <= 6 under ceiling
  session.bot.oxygenLevel = 6
  const s6 = observeTactics(session)!
  assert.equal(s6.criticalAir, true)
  assert.equal(threatLevel(s6), 4)
  // Bypasses failedEscapes cooldown and scores 190
  const cands = candidates({ ...s6, failedEscapes: ['Surface'] })
  assert.equal(cands[0].id, 'Surface')
  assert.equal(cands[0].score, 190)
  // Graph permits transition from EmergencyController to Surface on criticalAir
  const graph = new TacticalGraph()
  assert.equal(graph.canTransition('EmergencyController', 'Surface', s6), true)
})

test('W2-3a: open-water oxygen=6 remains L3 and _airManaged oxygen=8 stays non-drowning (existing test contracts)', () => {
  const openWater = (p: Vec3) => makeBlock(p.y < 64 ? 'stone' : p.y <= 68 ? 'water' : 'air', p.floored())
  const { session: sOpen } = mockSessionBot({ pos: new Vec3(0.5, 64, 0.5), oxygenLevel: 6, inWater: true, blockAt: openWater })
  const stOpen = observeTactics(sOpen)!
  assert.equal(stOpen.waterCeilingBlocked, false)
  assert.equal(stOpen.drowning, true)
  assert.equal(stOpen.criticalAir, false)
  assert.equal(threatLevel(stOpen), 3)

  // At oxygen=4 in open water, escalates to criticalAir (Level 4)
  sOpen.bot.oxygenLevel = 4
  const stCrit = observeTactics(sOpen)!
  assert.equal(stCrit.criticalAir, true)
  assert.equal(threatLevel(stCrit), 4)

  // _airManaged at oxygen=8 does NOT trigger drowning or criticalAir
  const { session: sManaged } = mockSessionBot({ pos: new Vec3(0.5, 64, 0.5), oxygenLevel: 8, inWater: true, blockAt: openWater, airManaged: true })
  const stManaged = observeTactics(sManaged)!
  assert.equal(stManaged.drowning, false)
  assert.equal(stManaged.criticalAir, false)
})

test('W2-3a: digAirPocket digs visible ceiling block into dry pocket and skips unbreakable bedrock', async () => {
  const dugCells = new Set<string>()
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`
  const { bot } = mockSessionBot({
    pos: new Vec3(0.5, 64, 0.5),
    oxygenLevel: 4,
    inWater: true,
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (dugCells.has(key(f))) return makeBlock('air', f)
      if (f.y === 66 && f.x === 0 && f.z === 0) return makeBlock('dirt', f)
      if (f.y >= 66) return makeBlock('stone', f)
      if (f.y >= 64) return makeBlock('water', f)
      return makeBlock('stone', f)
    }
  })
  bot.dig = async (block: any) => {
    dugCells.add(key(block.position.floored()))
    // Rising into dug ceiling pocket restores breathing
    bot.entity.position = new Vec3(0.5, 65, 0.5)
    bot.oxygenLevel = 20
  }
  const ctl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
  const res = await digAirPocket(bot, ctl)
  assert.equal(res.ok, true)
  assert.equal(res.how, 'ceiling_pocket')
  assert.equal(res.dug, 1)
  assert.equal(dugCells.has('0,66,0'), true)

  // Bedrock ceiling cannot be dug; should fall back to wall pocket instead of attempting bedrock
  const dugWall = new Set<string>()
  const { bot: bot2 } = mockSessionBot({
    pos: new Vec3(0.5, 64, 0.5),
    oxygenLevel: 4,
    inWater: true,
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (dugWall.has(key(f))) return makeBlock('air', f)
      if (f.x === 1 && f.z === 0 && (f.y === 65 || f.y === 66)) return makeBlock('dirt', f)
      if (f.y >= 66) return makeBlock('bedrock', f)
      if (f.y >= 64) return makeBlock('water', f)
      return makeBlock('stone', f)
    }
  })
  bot2.dig = async (block: any) => {
    assert.notEqual(block.name, 'bedrock')
    dugWall.add(key(block.position.floored()))
    bot2.entity.position = new Vec3(1.5, 64, 0.5)
    bot2.oxygenLevel = 20
  }
  const res2 = await digAirPocket(bot2, ctl)
  assert.equal(res2.ok, true)
  assert.equal(res2.how, 'wall_pocket')
  assert.equal(dugWall.has('1,65,0'), true)
})

// ---------------------------------------------------------------- W2-3a: Drowned Water-Entry Avoidance
test('W2-3a: flee.pickDirection avoids entering water when an unarmed bot faces a nearby drowned', () => {
  // Dry land to the north (z < 0), water lake to the south (z >= 2). Drowned is to the east (+x).
  const { bot } = mockSessionBot({
    pos: new Vec3(0.5, 64, 0.5),
    inWater: false,
    items: [], // unarmed, no armor
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (f.y === 63) return makeBlock(f.z >= 2 ? 'water' : 'grass_block', f)
      if (f.y < 63) return makeBlock('stone', f)
      return makeBlock('air', f)
    }
  })
  const drowned = { id: 9, name: 'drowned', position: new Vec3(6.5, 64, 0.5), height: 1.95, width: 0.6, isValid: true }
  const hs = [{ e: drowned, d: 6, doc: flee.DOCTRINE.drowned }]
  const pick = flee.pickDirection(bot, hs)
  assert.ok(pick)
  // Must flee onto dry land (z <= 1), not south into the water (z >= 2)
  assert.ok(pick.end.z < 2, `expected dry escape end.z < 2, got ${pick.end.z}`)
})

// ---------------------------------------------------------------- Arena P0-1: ClearWeb
test('P0-1: ClearWeb detected in observeTactics and prioritized in candidates & TacticalGraph', () => {
  const { session } = mockSessionBot({
    pos: new Vec3(0.5, 64, 0.5),
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (f.x === 0 && f.y === 64 && f.z === 0) return makeBlock('cobweb', f)
      return makeBlock(f.y < 64 ? 'stone' : 'air', f)
    }
  })
  const st = observeTactics(session)!
  assert.equal(st.inWeb, true)
  assert.equal(threatLevel(st), 2)
  const cands = candidates(st)
  assert.equal(cands[0].id, 'ClearWeb')
  assert.equal(cands[0].score, 135)

  const graph = new TacticalGraph()
  assert.equal(graph.canTransition('Strategic', 'ClearWeb', st), true)
  assert.equal(graph.canTransition('Fight', 'ClearWeb', st), true)

  // Under contact + low HP, escalates to Level 3 and scores 140
  const stContact = baseState({ inWeb: true, contact: true, health: 8 })
  assert.equal(threatLevel(stContact), 3)
  const cContact = candidates(stContact).find(c => c.id === 'ClearWeb')
  assert.equal(cContact?.score, 140)

  // Never selected over lava or dangerousFall
  assert.equal(candidates(baseState({ inWeb: true, lava: true })).some(c => c.id === 'ClearWeb'), false)
  assert.equal(candidates(baseState({ inWeb: true, dangerousFall: true })).some(c => c.id === 'ClearWeb'), false)
})

// ---------------------------------------------------------------- Arena P0-2: flee-drop with arena=null & fire exposure
test('P0-2: flee-drop.dropOptions supports arena=null in speedrun without throwing', () => {
  // Ledge at y=68 with a safe water pool below at y=62 (6-block drop).
  const { bot } = mockSessionBot({
    pos: new Vec3(0.5, 68, 0.5),
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (f.y === 67 && Math.abs(f.x) <= 1 && Math.abs(f.z) <= 1) return makeBlock('stone', f)
      if (f.y === 62 && Math.abs(f.x) <= 4 && Math.abs(f.z) <= 4) return makeBlock('water', f)
      if (f.y <= 61) return makeBlock('stone', f)
      return makeBlock('air', f)
    }
  })
  // Without physics.simulatePlayer it returns [] cleanly (never crashes on null arena);
  // with a minimal simulatePlayer it evaluates floor = max(minY+1, me.y-24) cleanly.
  assert.deepEqual(dropOptions(bot, null, () => 0), [])
  bot.physics = {
    playerHalfWidth: 0.3,
    playerHeight: 1.8,
    simulatePlayer: (st: any) => {
      st.pos = st.pos.offset(Math.sin(-st.yaw) * 0.25, -0.4, Math.cos(-st.yaw) * 0.25)
      if (st.pos.y <= 62.5) { st.pos.y = 62.5; st.isInWater = true; st.onGround = false }
      return st
    }
  }
  // Should not throw when arena is null
  const opts = dropOptions(bot, null, () => 1)
  assert.ok(Array.isArray(opts))
})

test('P0-2: flee.pickDirection prices per-step ranged exposure in speedrun (arena=null)', () => {
  // Bot at (0.5, 64, 0.5); skeleton at (8.5, 64, 0.5).
  // South (z > 0) has a tall wall shielding the run from the skeleton; North (z < 0) is open fire line.
  const { bot } = mockSessionBot({
    pos: new Vec3(0.5, 64, 0.5),
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (f.y < 64) return makeBlock('stone', f)
      // Shield wall at x=3, z=2..10, y=64..66 blocking skeleton LOS for south run
      if (f.x === 3 && f.z >= 2 && f.z <= 10 && f.y >= 64 && f.y <= 66) return makeBlock('stone', f)
      return makeBlock('air', f)
    }
  })
  const skel = { id: 7, name: 'skeleton', position: new Vec3(8.5, 64, 0.5), height: 1.99, width: 0.6, isValid: true }
  const hs = [{ e: skel, d: 8, doc: flee.DOCTRINE.skeleton }]
  const pick = flee.pickDirection(bot, hs, null, [], null)
  assert.ok(pick)
  // Running away from skeleton should be valid and prefer lower exposure (away from +x)
  assert.ok(pick.end.x < 1, `expected away from skeleton (+x), got x=${pick.end.x}`)
})

// ---------------------------------------------------------------- Arena P0-3: Nether Crossbow Piglin & meleeGuard
test('P0-3: rangedGuard detects charging crossbow piglin in the_nether with allDimensions=true and preserves 3-arg contract', () => {
  const pigPos = new Vec3(8.5, 64, 0.5)
  const chargingPiglin: any = {
    id: 11, name: 'piglin', isValid: true, position: pigPos, height: 1.95, width: 0.6,
    yaw: Math.PI / 2, pitch: 0,
    // index 17 is is_charging_crossbow in our mock registry
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, false, true],
    equipment: [{ name: 'crossbow' }]
  }
  const calmPiglin: any = {
    id: 12, name: 'piglin', isValid: true, position: pigPos, height: 1.95, width: 0.6,
    yaw: Math.PI / 2, pitch: 0,
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, false, false],
    equipment: [{ name: 'crossbow' }]
  }
  const { bot } = mockSessionBot({
    dimension: 'the_nether',
    pos: new Vec3(0.5, 64, 0.5),
    entities: { 11: chargingPiglin, 12: calmPiglin }
  })
  // Existing 3-arg contract: without allDimensions, Nether returns undefined
  assert.equal(rangedGuard(bot, [chargingPiglin], []), undefined)

  // With allDimensions: true, charging crossbow piglin returns GuardPoint
  const g = rangedGuard(bot, [chargingPiglin], [], { allDimensions: true })
  assert.ok(g && g.id === 11 && g.kind === 'crossbow')

  // Calm piglin in Nether returns undefined (NOT null!) so Blaze/Ghast shield logic still works
  const gCalm = rangedGuard(bot, [calmPiglin], [], { allDimensions: true, store: new WeakMap() })
  assert.equal(gCalm, undefined)
})

test('P0-3: meleeGuard covers wither_skeleton/piglin/spider in the_nether while excluding axes & piglin_brute', () => {
  const { bot } = mockSessionBot({ dimension: 'the_nether', pos: new Vec3(0.5, 64, 0.5) })
  const wither: any = { id: 20, name: 'wither_skeleton', position: new Vec3(1.5, 64, 0.5), velocity: new Vec3(0, 0, 0), height: 2.4, width: 0.7, equipment: [{ name: 'stone_sword' }] }
  const spider: any = { id: 21, name: 'cave_spider', position: new Vec3(1.4, 64, 0.5), velocity: new Vec3(0, 0, 0), height: 0.5, width: 0.7, equipment: [] }
  const brute: any = { id: 22, name: 'piglin_brute', position: new Vec3(1.5, 64, 0.5), velocity: new Vec3(0, 0, 0), height: 1.95, width: 0.6, equipment: [{ name: 'golden_axe' }] }
  const axePiglin: any = { id: 23, name: 'piglin', position: new Vec3(1.5, 64, 0.5), velocity: new Vec3(0, 0, 0), height: 1.95, width: 0.6, equipment: [{ name: 'golden_axe' }] }

  assert.equal(meleeGuard(bot, wither), true)
  assert.equal(meleeGuard(bot, spider), true)
  assert.equal(meleeGuard(bot, brute), null)
  assert.equal(meleeGuard(bot, axePiglin), null)
})

// ---------------------------------------------------------------- Arena P0-5: Blast Dodge Retry & area_effect_cloud
test('P0-5: active explosion Dodge bypasses failedEscapes cooldown', () => {
  const st = baseState({ explosion: true, blast: 'tnt', failedEscapes: ['Dodge'] })
  const cands = candidates(st)
  assert.equal(cands[0].id, 'Dodge')
})

test('P0-5: observeTactics detects visible area_effect_cloud (Dragon Breath) and escapeCloud steps out', async () => {
  const cloud: any = {
    id: 30, name: 'area_effect_cloud', isValid: true,
    position: new Vec3(0.5, 64, 0.5),
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 3.0]
  }
  const { session, bot } = mockSessionBot({
    dimension: 'the_end',
    pos: new Vec3(1.0, 64, 0.5),
    entities: { 30: cloud }
  })
  const st = observeTactics(session)!
  assert.equal(st.inCloud, true)
  assert.equal(threatLevel(st), 3)
  assert.equal(candidates(st)[0].id, 'Flee')

  // Simulate moving out of the cloud on first sprint step
  let moved = false
  bot.setControlState = (k: string, v: boolean) => {
    if (k === 'forward' && v && !moved) {
      moved = true
      bot.entity.position = new Vec3(6.5, 64, 0.5)
    }
  }
  const ctl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
  const res = await escapeCloud(bot, ctl)
  assert.equal(res.ok, true)
  assert.equal(res.how, 'stepped_out')
})

// ---------------------------------------------------------------- Arena P1-3: Steady Clutch Blocks
test('P1-3: steady structure blocks work in default FILLER without ND_SCAFFOLD_ANY and rank below cobble, above obsidian', () => {
  const prev = process.env.ND_SCAFFOLD_ANY
  delete process.env.ND_SCAFFOLD_ANY
  try {
    for (const b of ['sandstone', 'smooth_sandstone', 'cut_sandstone', 'stone_bricks', 'smooth_stone', 'polished_blackstone', 'nether_bricks', 'end_stone']) {
      assert.equal(clutchBlocks.isFiller(b), true, `${b} should be default filler`)
    }
    assert.equal(clutchBlocks.isFiller('sand'), false)
    assert.equal(clutchBlocks.isFiller('gravel'), false)

    // Ranking: cobble (0) < sandstone (1) < obsidian (2)
    const slots = [
      { slot: 36, name: 'obsidian', count: 10 },
      { slot: 37, name: 'sandstone', count: 10 },
      { slot: 38, name: 'cobblestone', count: 10 }
    ]
    assert.equal(clutchBlocks.selectBlock(slots)?.name, 'cobblestone')
    assert.equal(clutchBlocks.selectBlock(slots.slice(0, 2))?.name, 'sandstone')
    assert.equal(clutchBlocks.selectBlock(slots.slice(0, 1))?.name, 'obsidian')
  } finally {
    if (prev !== undefined) process.env.ND_SCAFFOLD_ANY = prev
  }
})

// ---------------------------------------------------------------- Arena P1-4: Dimension-Aware Armor Scoring
test('P1-4: armor.score boosts fire_protection in the_nether and feather_falling in the_nether/the_end', () => {
  const makeBoots = (name: string, ench: Record<string, number>) => ({ name, maxDurability: 195, durabilityUsed: 0, ench })
  const owBot = { game: { dimension: 'overworld' } }
  const netherBot = { game: { dimension: 'the_nether' } }
  const endBot = { game: { dimension: 'the_end' } }

  const fireBoots = makeBoots('golden_boots', { fire_protection: 4 })
  const plainIron = makeBoots('iron_boots', {})
  // In Overworld: gold(1) + 4*0.45 = 2.8 vs iron(2) -> small edge; in Nether: gold(1) + 4*1.1 = 5.4 (much higher!)
  const scFireOw = armor.score(fireBoots, owBot)!
  const scFireNether = armor.score(fireBoots, netherBot)!
  assert.ok(scFireNether.eff > scFireOw.eff + 2.5, `expected Nether fire_prot boost, got ow=${scFireOw.eff} nether=${scFireNether.eff}`)
  assert.ok(scFireNether.eff > armor.score(plainIron, netherBot)!.eff)

  const ffBoots = makeBoots('iron_boots', { feather_falling: 4 })
  const scFfOw = armor.score(ffBoots, owBot)!
  const scFfEnd = armor.score(ffBoots, endBot)!
  const scFfNether = armor.score(ffBoots, netherBot)!
  assert.ok(scFfEnd.eff > scFfOw.eff + 1.5, `expected End FF boost, got ow=${scFfOw.eff} end=${scFfEnd.eff}`)
  assert.ok(scFfNether.eff > scFfOw.eff + 1.5, `expected Nether FF boost`)
})

// ---------------------------------------------------------------- Arena P1-5: Rear-Barrier vs Mob
test('P1-5: rear-barrier.blockBehind recognizes visible melee mob (non-player) without failing player lookup', async () => {
  const mob: any = {
    id: 40, name: 'wither_skeleton', isValid: true,
    position: new Vec3(4.5, 64, 0.5), velocity: new Vec3(-0.2, 0, 0), height: 2.4, width: 0.7
  }
  const { bot } = mockSessionBot({
    dimension: 'the_nether',
    pos: new Vec3(0.5, 64, 0.5),
    entities: { 40: mob },
    items: [] // empty bag so it stops at 'нечем' AFTER passing seen()!
  })
  const res = await blockBehind(bot, mob, { retreatYaw: Math.PI / 2 })
  assert.equal(res.ok, false)
  assert.notEqual(res.why, 'не вижу его', 'non-player mob should pass visibility check in blockBehind')
})

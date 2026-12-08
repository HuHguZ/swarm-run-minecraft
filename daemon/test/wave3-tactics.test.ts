'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { threatLevel } from '../src/tactics/state'
import { observeTactics } from '../src/tactics/minecraft/observe'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { rangedGuard } from '../src/ow-shield'
import * as flee from '../src/flee'
import { desertHolePlan, chooseRefuge, refugeLook } from '../src/survival/hold-out'
import { Session } from '../src/session'

function makeBlock (name: string, pos: Vec3, boundingBox = /^(air|cave_air|void_air|water|lava|fire|seagrass|tall_seagrass|kelp|kelp_plant)$/.test(name) ? 'empty' : 'block') {
  const typeByName: Record<string, number> = { air: 0, stone: 1, water: 9, sand: 12, red_sand: 13, sandstone: 24, bedrock: 7 }
  const id = typeByName[name] ?? 1
  return {
    name,
    type: id,
    stateId: id,
    position: pos.clone(),
    boundingBox,
    shapes: boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : [],
    diggable: name !== 'bedrock',
    hardness: name === 'sand' || name === 'red_sand' ? 0.5 : name === 'stone' || name === 'sandstone' ? 1.5 : 1,
    material: null,
    harvestTools: name === 'stone' || name === 'sandstone' ? { 999: true } : undefined,
    digTime: () => name === 'sand' || name === 'red_sand' ? 750 : name === 'bedrock' ? Infinity : 2000
  }
}

function makeBot (opts: {
  dimension?: string
  pos?: Vec3
  oxygenLevel?: number
  inWater?: boolean
  blockAt?: (p: Vec3) => any
  entities?: Record<number, any>
  items?: any[]
  moving?: boolean
  goalY?: number | null
} = {}) {
  const pos = opts.pos ?? new Vec3(0.5, 64, 0.5)
  const items = opts.items ?? []
  const controls: Record<string, boolean> = {}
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
      slots: new Array(46).fill(null)
    },
    registry: {
      blocks: {
        0: { id: 0, name: 'air' },
        1: { id: 1, name: 'stone', harvestTools: { 999: true } },
        7: { id: 7, name: 'bedrock' },
        9: { id: 9, name: 'water' },
        12: { id: 12, name: 'sand' },
        13: { id: 13, name: 'red_sand' },
        24: { id: 24, name: 'sandstone', harvestTools: { 999: true } }
      },
      blocksByName: {
        stone: { id: 1, name: 'stone', harvestTools: { 999: true } },
        bedrock: { id: 7, name: 'bedrock' },
        sandstone: { id: 24, name: 'sandstone', harvestTools: { 999: true } },
        sand: { id: 12, name: 'sand' },
        red_sand: { id: 13, name: 'red_sand' },
        water: { id: 9, name: 'water' },
        air: { id: 0, name: 'air' }
      },
      itemsByName: { wooden_pickaxe: { id: 999, name: 'wooden_pickaxe' } },
      items: { 999: { id: 999, name: 'wooden_pickaxe' } },
      effectsByName: {},
      foodsByName: {},
      entitiesByName: {
        player: { metadataKeys: ['shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity', 'pose'] },
        parched: { metadataKeys: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'living_entity_flags'] },
        skeleton: { metadataKeys: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'living_entity_flags'] }
      }
    },
    blockAt: opts.blockAt ?? ((p: Vec3) => makeBlock(p.y < 64 ? 'stone' : 'air', p.floored())),
    world: { raycast: () => null },
    pathfinder: {
      setGoal: () => {},
      isMoving: () => !!opts.moving,
      isMining: () => false,
      isBuilding: () => false
    },
    setControlState: (k: string, v: boolean) => { controls[k] = v },
    getControlState: (k: string) => !!controls[k],
    clearControlStates: () => { for (const k of Object.keys(controls)) controls[k] = false },
    look: async () => {},
    lookAt: async () => {}
  })
  const session: any = {
    bot,
    mcData: bot.registry,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    pathGoalY: opts.goalY ?? null
  }
  return { session, bot, controls }
}

// ---------------------------------------------------------------- W3-2: Daytime Swimming & Open-Water Breath
test('W3-2: open river/bay water above head is never treated as solid ceiling and normal swimming (oxygen>8) stays threatLevel 0', () => {
  // Riverbed at y=56, water from y=57..62, air at y>=63, kelp in the column.
  const riverBlock = (p: Vec3) => {
    const f = p.floored()
    if (f.y <= 56) return makeBlock('stone', f)
    if (f.y === 59 && f.x === 0 && f.z === 0) return makeBlock('kelp_plant', f)
    if (f.y <= 62) return makeBlock('water', f)
    return makeBlock('air', f)
  }
  const { session } = makeBot({ pos: new Vec3(0.5, 57, 0.5), oxygenLevel: 12, inWater: true, blockAt: riverBlock })
  const st = observeTactics(session)!
  assert.equal(st.inWater, true)
  assert.equal(st.waterCeilingBlocked, false)
  assert.equal(st.drowning, false)
  assert.equal(st.criticalAir, false)
  assert.equal(threatLevel(st), 0)
})

test('W3-2: TacticalSystem passive buoyancy keeps moving bot afloat in open water and stops at surface or solid ceiling', () => {
  const openRiver = (p: Vec3) => {
    const f = p.floored()
    if (f.y <= 56) return makeBlock('stone', f)
    if (f.y <= 62) return makeBlock('water', f)
    return makeBlock('air', f)
  }
  const { session, bot, controls } = makeBot({ pos: new Vec3(0.5, 57, 0.5), oxygenLevel: 14, inWater: true, blockAt: openRiver, moving: true })
  const sys = new TacticalSystem(session)
  sys.attach(bot)
  try {
    bot.emit('physicsTick')
    assert.equal(controls.jump, true, 'must hold jump while submerged in open water during pathfinder move')
    assert.equal(controls.sprint, false, 'must release sprint at oxygen<=14 so bot floats up instead of diving')

    // Reached surface (head in air at y=62): buoyancy releases jump
    bot.entity.position = new Vec3(0.5, 62, 0.5)
    bot.oxygenLevel = 20
    bot.emit('physicsTick')
    assert.equal(controls.jump, false, 'must release jump once head reaches surface air')

    // Under solid cave roof: must NOT push head into ceiling
    const caveCeiling = (p: Vec3) => {
      const f = p.floored()
      if (f.y >= 60) return makeBlock('stone', f)
      if (f.y >= 57) return makeBlock('water', f)
      return makeBlock('stone', f)
    }
    bot.blockAt = caveCeiling
    bot.entity.position = new Vec3(0.5, 57, 0.5)
    bot.oxygenLevel = 16
    bot.emit('physicsTick')
    assert.equal(controls.jump, false, 'must not press buoyancy jump under a solid cave ceiling')
  } finally {
    sys.detach()
  }
})

test('W3-2: peaceful open-water breath during goto pauses without aborting goto, while ceiling criticalAir aborts goto', async () => {
  const openRiver = (p: Vec3) => {
    const f = p.floored()
    if (f.y <= 56) return makeBlock('stone', f)
    if (f.y <= 62) return makeBlock('water', f)
    return makeBlock('air', f)
  }
  const { session, bot } = makeBot({ pos: new Vec3(0.5, 57, 0.5), oxygenLevel: 8, inWater: true, blockAt: openRiver })
  const gotoCtl: any = { aborted: false, onAbort: [], abort () { this.aborted = true } }
  session.current = { name: 'goto', ctl: gotoCtl }

  let sawEmergencyTake = false
  bot.pathfinder.setGoal = (g: any) => {
    if (g === null && bot._ndReflexTake) sawEmergencyTake = true
  }
  // Bobbing up reaches air on the first jump press
  bot.setControlState = (k: string, v: boolean) => {
    if (k === 'jump' && v) {
      bot.entity.position = new Vec3(0.5, 62, 0.5)
      bot.oxygenLevel = 20
    }
  }
  const sys = new TacticalSystem(session)
  sys.attach(bot)
  try {
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(sawEmergencyTake, true, 'open-water breath must use Emergency lease so movement/goto resumes via _ndReflexTake')
    assert.equal(gotoCtl.aborted, false, 'peaceful open-water breath must NOT abort daytime swimming goto')
  } finally {
    sys.detach()
  }

  // Contrast: trapped under a solid ceiling at oxygen=6 (criticalAir=true) MUST abort goto!
  const trappedCave = (p: Vec3) => {
    const f = p.floored()
    if (f.y >= 59) return makeBlock('bedrock', f)
    if (f.y >= 57) return makeBlock('water', f)
    return makeBlock('stone', f)
  }
  const { session: s2, bot: b2 } = makeBot({ pos: new Vec3(0.5, 57, 0.5), oxygenLevel: 6, inWater: true, blockAt: trappedCave })
  const gotoCtl2: any = { aborted: false, onAbort: [], abort () { this.aborted = true } }
  s2.current = { name: 'goto', ctl: gotoCtl2 }
  const sys2 = new TacticalSystem(s2, { execute: async () => ({ ok: true }) })
  sys2.attach(b2)
  try {
    sys2.update(true)
    await sys2.waitForRelease()
    assert.equal(gotoCtl2.aborted, true, 'criticalAir under solid ceiling MUST interrupt skill')
  } finally {
    sys2.detach()
  }
})

test('W3-2: session/pathing submerged water step penalty heavily discourages riverbed routing vs water surface', () => {
  const river = (p: Vec3) => {
    const f = p.floored()
    if (f.y <= 56) return makeBlock('stone', f)
    if (f.y <= 62) return makeBlock('water', f)
    return makeBlock('air', f)
  }
  const { bot } = makeBot({ pos: new Vec3(0.5, 64, 0.5), blockAt: river })
  // Give pathfinder a lightweight Movements stub target
  let installedMovements: any = null
  bot.pathfinder.setMovements = (m: any) => { installedMovements = m }
  bot.version = '1.21.11'
  const s: any = Object.assign(Object.create(Session.prototype), {
    bot, mcData: bot.registry, stuckCells: new Map(), surfaceStrict: false, surfaceWalk: false, pathGoalY: null
  })
  // Build Movements directly using real registry blocks where possible or check exclusionAreasStep
  const registry = require('minecraft-data')('1.21.11')
  bot.registry = registry
  s.mcData = registry
  s.updateMovements(true)
  assert.ok(installedMovements && Array.isArray(installedMovements.exclusionAreasStep))
  const costAt = (y: number) => {
    const blk = river(new Vec3(5, y, 0))
    return installedMovements.exclusionAreasStep.reduce((sum: number, fn: any) => sum + (fn(blk) || 0), 0)
  }
  const surfaceCost = costAt(62)
  const midDepthCost = costAt(61)
  const riverbedCost = costAt(57)
  assert.ok(midDepthCost >= 14, `expected submerged 1-deep cost >= 14, got ${midDepthCost}`)
  assert.ok(riverbedCost >= 24, `expected riverbed deep cost >= 24, got ${riverbedCost}`)
  assert.ok(riverbedCost > surfaceCost + 10, `riverbed (${riverbedCost}) must be much costlier than surface (${surfaceCost})`)
})

// ---------------------------------------------------------------- W3-5: Parched & Desert Empty-Bag Refuge
test('W3-5: 1.21.11 parched is recognized as bow archer across ow-shield, flee DOCTRINE, and observeTactics', () => {
  assert.ok(flee.DOCTRINE.parched && flee.DOCTRINE.parched.range >= 15)
  const parched: any = {
    id: 50, name: 'parched', isValid: true, position: new Vec3(8.5, 64, 0.5),
    height: 1.99, width: 0.6, yaw: Math.PI / 2, pitch: 0,
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 1],
    equipment: [{ name: 'bow' }]
  }
  const { bot } = makeBot({ dimension: 'overworld', pos: new Vec3(0.5, 64, 0.5), entities: { 50: parched } })
  const guard = rangedGuard(bot, [parched], [])
  assert.ok(guard && guard.id === 50 && guard.kind === 'bow', 'rangedGuard must raise shield for drawing parched')
})

test('W3-5: empty-bag refuge on desert sand/red_sand chooses hole (not NO_BLOCKS) under parched archer, and detects sandstone alcove', () => {
  // Desert terrain: 2 layers of sand (y=63, 62) over sandstone (y=61, 60) with solid sandstone walls at y=60..61
  const desertSandOverSandstone = (p: Vec3) => {
    const f = p.floored()
    if (f.y >= 64) return makeBlock('air', f)
    if (f.y >= 62) return makeBlock('sand', f)
    return makeBlock('sandstone', f)
  }
  // Pure 4-block sand desert (y=60..63 sand, y<=59 sandstone)
  const pureSandDesert = (p: Vec3) => {
    const f = p.floored()
    if (f.y >= 64) return makeBlock('air', f)
    if (f.y >= 60) return makeBlock('sand', f)
    return makeBlock('sandstone', f)
  }
  const parched: any = {
    id: 51, name: 'parched', isValid: true, position: new Vec3(10.5, 64, 0.5),
    height: 1.99, width: 0.6, yaw: Math.PI / 2, pitch: 0, metadata: [], equipment: [{ name: 'bow' }]
  }

  // Case 1: Empty bag (0 blocks, no pickaxe) on pure 4-deep sand desert under a parched archer
  const { session: sSand, bot: bSand } = makeBot({
    pos: new Vec3(0.5, 64, 0.5),
    blockAt: pureSandDesert,
    entities: { 51: parched },
    items: []
  })
  const dPlan = desertHolePlan(bSand, bSand.registry, new Vec3(0, 64, 0))
  assert.ok(dPlan && dPlan.depth === 3 && dPlan.desert === true, 'desertHolePlan should plan a 3-deep sand hole by hand')
  const lookSand = refugeLook(sSand)
  assert.ok(lookSand.hole && lookSand.hole.desert === true)
  const choiceSand = chooseRefuge(lookSand)
  assert.equal(choiceSand.how, 'hole', `empty-bag desert refuge under parched must choose hole, got ${choiceSand.how} (${choiceSand.code}: ${choiceSand.why})`)

  // Case 2: 2-deep sand over sandstone (no pickaxe) -> depth=2 hole (still beats NO_BLOCKS!)
  const { bot: bTwo } = makeBot({ pos: new Vec3(0.5, 64, 0.5), blockAt: desertSandOverSandstone, items: [] })
  const dPlan2 = desertHolePlan(bTwo, bTwo.registry, new Vec3(0, 64, 0))
  assert.ok(dPlan2 && dPlan2.depth === 2 && dPlan2.desert === true, '2 layers of sand over sandstone without pickaxe should plan depth=2 hole')

  // Case 3: With a wooden pickaxe on sand over sandstone -> depth=3 detects solid non-falling sandstone ceiling alcove!
  const sandAlcoveWorld = (p: Vec3) => {
    const f = p.floored()
    if (f.y >= 64) return makeBlock('air', f)
    if (f.y === 63 && f.x === 0 && f.z === 0) return makeBlock('sand', f)
    if (f.y === 62 && f.x === 0 && f.z === 0) return makeBlock('sand', f)
    return makeBlock('sandstone', f)
  }
  const { bot: bPick } = makeBot({
    pos: new Vec3(0.5, 64, 0.5),
    blockAt: sandAlcoveWorld,
    items: [{ name: 'wooden_pickaxe', type: 999, count: 1 }]
  })
  const dPlanAlcove = desertHolePlan(bPick, bPick.registry, new Vec3(0, 64, 0))
  assert.ok(dPlanAlcove && dPlanAlcove.depth === 3 && dPlanAlcove.alcove !== null, 'must detect non-falling sandstone ceiling alcove')

  // Case 4: Solid stone floor without pickaxe STILL returns null from desertHolePlan (preserves refuge.test.ts NO_BLOCKS contract)
  const stoneOnly = (p: Vec3) => makeBlock(p.y < 64 ? 'stone' : 'air', p.floored())
  const { bot: bStone } = makeBot({ pos: new Vec3(0.5, 64, 0.5), blockAt: stoneOnly, items: [] })
  assert.equal(desertHolePlan(bStone, bStone.registry, new Vec3(0, 64, 0)), null)

  // Case 5: When bot HAS blocks to build a box, chooseRefuge prefers sealed box over uncapped desert sand hole!
  const withBox = chooseRefuge({
    dim: 'overworld', nether: false, water: false, lava: false,
    foes: 1, walkers: 1, shooters: 1, foeClose: true, blocks: 16,
    cell: { cell: new Vec3(0, 64, 0), blocks: 8, walls: 0, dist: 0 },
    canBreakOut: true,
    hole: { depth: 3, ms: 3600, desert: true }
  })
  assert.equal(withBox.how, 'box', 'bot with blocks should prefer sealed box over desert sand hole')
})

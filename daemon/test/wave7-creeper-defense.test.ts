'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as flee from '../src/flee'
import { placeCreeperBarrier, dodgeCreeper } from '../src/survival/refuge-body'
import { observeTactics } from '../src/tactics/minecraft/observe'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { type TacticalState } from '../src/tactics/state'

const registry = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
const swellIdx: number = registry.entitiesByName.creeper.metadataKeys.indexOf('swell_dir')

function makeBlock (name: string, pos: Vec3) {
  const empty = /^(air|cave_air|void_air|water|lava|fire)$/.test(name)
  return {
    name,
    type: empty ? 0 : (registry.blocksByName[name]?.id ?? 1),
    stateId: empty ? 0 : (registry.blocksByName[name]?.defaultState ?? 1),
    position: pos.clone(),
    boundingBox: empty ? 'empty' : 'block',
    shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]],
    diggable: name !== 'bedrock',
    hardness: 1.5,
    getProperties: () => ({})
  }
}

function makeBot (opts: {
  pos?: Vec3
  floorY?: number
  health?: number
  onGround?: boolean
  inWater?: boolean
  items?: Array<{ name: string; count: number; type?: number }>
  blocks?: Map<string, string>
  entities?: Record<number, any>
  blockFn?: (q: Vec3) => string
} = {}) {
  const pos = opts.pos ?? new Vec3(0.5, -31, 0.5)
  const floorY = opts.floorY ?? -31
  const blockMap = opts.blocks ?? new Map<string, string>()
  const invItems = (opts.items ?? []).map(it => ({
    ...it,
    type: it.type ?? registry.itemsByName[it.name]?.id ?? 1
  }))
  const placedOrder: Vec3[] = []
  const bot: any = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = registry
  bot.health = opts.health ?? 20
  bot.food = 20
  bot.oxygenLevel = 20
  bot.game = { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 }
  bot.entity = {
    id: 1,
    position: pos.clone(),
    velocity: new Vec3(0, 0, 0),
    height: 1.8,
    width: 0.6,
    eyeHeight: 1.62,
    onGround: opts.onGround ?? true,
    isInWater: opts.inWater ?? false,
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
  bot.clearControlStates = () => {}
  bot.setControlState = () => {}
  bot.stopDigging = () => {}
  bot.pathfinder = { setGoal: () => {} }
  bot.blockAt = (p: Vec3) => {
    const q = p.floored()
    const key = `${q.x},${q.y},${q.z}`
    const override = blockMap.get(key)
    if (override) return makeBlock(override, q)
    if (opts.blockFn) return makeBlock(opts.blockFn(q), q)
    return makeBlock(q.y < floorY ? 'deepslate' : 'air', q)
  }
  bot.placeBlock = async (ref: any, face: Vec3) => {
    const target = ref.position.plus(face).floored()
    placedOrder.push(target.clone())
    blockMap.set(`${target.x},${target.y},${target.z}`, bot.heldItem?.name || 'cobblestone')
  }
  return { bot, blockMap, placedOrder }
}

function makeCreeper (id: number, pos: Vec3, swelling: boolean) {
  const metadata: any[] = []
  metadata[swellIdx >= 0 ? swellIdx : 16] = swelling ? 1 : -1
  return {
    id,
    name: 'creeper',
    type: 'hostile',
    position: pos,
    height: 1.7,
    width: 0.6,
    metadata,
    equipment: [],
    isValid: true
  }
}

test('W7-3b: pickDirection and escapeRoute refuse to sprint into cave water when dodging a swelling Creeper', () => {
  const creeper = makeCreeper(10, new Vec3(0.5, -31, -3.5), true)
  // South (z >= 2) is shallow cave water; East (x >= 1, z <= 1) is dry deepslate; West (x <= -1) is wall.
  const { bot } = makeBot({
    pos: new Vec3(0.5, -31, 0.5),
    floorY: -31,
    entities: { 10: creeper },
    blockFn: (q) => {
      if (q.y < -31) return 'deepslate'
      if (q.x <= -1 && q.y <= -29) return 'deepslate'
      if (q.z >= 2 && q.y === -31) return 'water'
      return 'air'
    }
  })
  const hs = flee.hostilesAround(bot, 16)
  assert.equal(hs.length, 1)
  assert.equal(hs[0].swelling, true)

  const plan = flee.pickDirection(bot, hs)
  assert.ok(plan, 'must find a dry escape direction')
  assert.ok(plan.end.z < 2, `must stay out of cave water (z>=2), ended at z=${plan.end.z}`)
  assert.ok(plan.dir.x > 0.3, `must steer onto dry East floor, got dir=(${plan.dir.x.toFixed(2)},${plan.dir.z.toFixed(2)})`)

  const route = flee.escapeRoute(bot, hs, 800, 12)
  assert.ok(route, 'escapeRoute must find a dry exit')
  assert.ok(route.to.z < 2, `escapeRoute must avoid water cells (z>=2), picked z=${route.to.z}`)
})

test('W7-3b: placeCreeperBarrier places dy=0 FIRST (blast floor shield) then dy=1, including when bot overhangs cell border', async () => {
  const creeper = makeCreeper(12317, new Vec3(286.90, -31, 190.96), true)
  const caveFloor = (q: Vec3) => {
    if (q.y < -31) return 'deepslate'
    if (q.y === -31 && q.x >= 284 && q.x <= 285 && q.z >= 191 && q.z <= 192) return 'water'
    return 'air'
  }
  // Case A: Centered in cell -> immediate primary cell (285, -31, 192) then (285, -30, 192).
  const centered = makeBot({
    pos: new Vec3(284.5, -31, 192.5),
    floorY: -31,
    inWater: true,
    items: [{ name: 'cobblestone', count: 64 }],
    entities: { 12317: creeper },
    blockFn: caveFloor
  })
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  const resA = await placeCreeperBarrier(centered.bot, creeper, ctl)
  assert.equal(resA.put, 2, 'must place both floor blast-shield (dy=0) and LOS block (dy=1)')
  assert.equal(centered.placedOrder.length, 2)
  assert.deepEqual(
    { x: centered.placedOrder[0].x, y: centered.placedOrder[0].y, z: centered.placedOrder[0].z },
    { x: 285, y: -31, z: 192 },
    'first block MUST be dy=0 on floor between bot and creeper'
  )
  assert.deepEqual(
    { x: centered.placedOrder[1].x, y: centered.placedOrder[1].y, z: centered.placedOrder[1].z },
    { x: 285, y: -30, z: 192 },
    'second block MUST be dy=1 directly above it'
  )
  assert.equal(centered.blockMap.get('285,-31,192'), 'cobblestone')
  assert.equal(centered.blockMap.get('285,-30,192'), 'cobblestone')

  // Case B: Exact Slot 3 edge overhang (284.78, -31, 192.13) where (285, -31, 192) overlaps bot hitbox -> falls through to free barrier cell.
  const overhang = makeBot({
    pos: new Vec3(284.78, -31, 192.13),
    floorY: -31,
    inWater: true,
    items: [{ name: 'cobblestone', count: 64 }],
    entities: { 12317: creeper },
    blockFn: caveFloor
  })
  const resB = await placeCreeperBarrier(overhang.bot, creeper, { aborted: false, onAbort: [] })
  assert.equal(resB.put, 2, 'border overhang must fall through selfOccupied to a free 2-block barrier cell')
  assert.equal(overhang.placedOrder[0].y, -31, 'first placed block must be floor level dy=0')
  assert.equal(overhang.placedOrder[1].y, -30, 'second placed block must be dy=1 above floor block')
})

test('W7-3b: dodgeCreeper immediately places barrier when slowed in water inside blast range', async () => {
  const creeper = makeCreeper(12317, new Vec3(286.90, -31, 190.96), true)
  const { bot, placedOrder } = makeBot({
    pos: new Vec3(284.78, -31, 192.13),
    floorY: -31,
    inWater: true,
    items: [{ name: 'cobblestone', count: 32 }],
    entities: { 12317: creeper },
    blockFn: (q) => {
      if (q.y < -31) return 'deepslate'
      if (q.y === -31 && q.x >= 284 && q.x <= 285 && q.z >= 191 && q.z <= 192) return 'water'
      return 'air'
    }
  })
  const session: any = { bot, journal: { append: () => {} } }
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  const origPlace = bot.placeBlock
  bot.placeBlock = async (ref: any, face: Vec3) => {
    await origPlace(ref, face)
    if (placedOrder.length >= 2) ctl.aborted = true
  }
  const out = await dodgeCreeper(session, ctl, { maxMs: 600 })
  assert.ok((out.wall ?? 0) >= 1, `expected barrier placement while wet inside blast range, got ${JSON.stringify(out)}`)
  assert.ok(placedOrder.length >= 1 && placedOrder[0].y === -31, 'must place floor blast shield at dy=0')
})

test('W7-3b: TacticalSystem preempts active campaign flee for Level-4 Dodge on swelling Creeper', async () => {
  const { bot } = makeBot({ pos: new Vec3(285.5, -31, 190.5), floorY: -31 })
  const chosen: string[] = []
  const fleeCtl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true; for (const fn of this.onAbort) fn() } }
  const session: any = {
    bot,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    reflex: null,
    current: { name: 'flee', params: { timeoutSeconds: 15 }, ctl: fleeCtl }
  }
  const state: TacticalState = {
    dimension: 'overworld',
    at: 5000,
    health: 20,
    food: 20,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [{ id: 12317, kind: 'creeper', distance: 3.2, player: false, threatening: true, hit: 22 }],
    incomingProjectiles: 0,
    burning: false,
    lava: false,
    fireResistance: false,
    explosion: true,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 64,
    water: true,
    edible: true,
    canFight: false,
    contact: true,
    shelter: null,
    protectedEncounter: false
  }
  const sys = new TacticalSystem(session, {
    observe: () => state,
    record: () => {},
    execute: async (action) => { chosen.push(action.id); return { ok: true } }
  })
  sys.attach(bot)
  sys.update(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(chosen, ['Dodge'])
  assert.equal(fleeCtl.aborted, true, 'campaign flee must yield to Level-4 Dodge on swelling Creeper')
  sys.detach()
})

test('W7-Slot2: Trident Drowned gets range=22, escapeRoute stays out of river, and unarmed bot in water triggers proactive waterEscape', () => {
  const tridentDrowned = {
    id: 1441,
    name: 'drowned',
    type: 'hostile',
    position: new Vec3(0.5, 63, -4.5),
    height: 1.95,
    width: 0.6,
    metadata: [],
    equipment: [{ name: 'trident' }],
    isValid: true
  }
  const meleeDrowned = {
    id: 1442,
    name: 'drowned',
    type: 'hostile',
    position: new Vec3(8.5, 63, -4.5),
    height: 1.95,
    width: 0.6,
    metadata: [],
    equipment: [],
    isValid: true
  }
  const { bot } = makeBot({
    pos: new Vec3(0.5, 63, 0.5),
    floorY: 63,
    health: 8,
    items: [],
    entities: { 1441: tridentDrowned, 1442: meleeDrowned },
    blockFn: (q) => {
      if (q.y < 63) return q.z >= 2 ? 'water' : 'sand'
      if (q.x <= -1 && q.y <= 65) return 'stone'
      return 'air'
    }
  })

  const hs = flee.hostilesAround(bot, 32)
  const tr = hs.find(h => h.e.id === 1441)
  const ml = hs.find(h => h.e.id === 1442)
  assert.equal(tr?.doc.range, 22, 'trident Drowned must get full 22-block trident threat range')
  assert.equal(tr?.doc.weight, 9)
  assert.equal(ml?.doc.range, 14, 'bare-handed Drowned retains baseline doctrine')

  const route = flee.escapeRoute(bot, [tr!], 800, 12)
  assert.ok(route, 'escapeRoute must find a dry inland route')
  assert.ok(route.to.z < 2, `unarmed low-HP bot must not flee into river (z>=2), picked z=${route.to.z}`)

  // Unarmed bot swimming in water with visible Drowned within 12 blocks activates waterEscape BEFORE taking a hit.
  const prevOwWater = process.env.ND_OW_DEATH_WATER
  process.env.ND_OW_DEATH_WATER = '1'
  try {
    const swimBot = makeBot({
      pos: new Vec3(0.5, 61.2, 0.5),
      floorY: 58,
      health: 8,
      onGround: false,
      inWater: true,
      items: [],
      entities: { 1441: { ...tridentDrowned, position: new Vec3(0.5, 61.5, -7.5) } },
      blockFn: (q) => {
        if (q.y < 58) return 'sand'
        if (q.y <= 62) return 'water'
        return 'air'
      }
    }).bot
    const session: any = { bot: swimBot, mcData: registry, current: { name: 'goto' }, reflex: null, bus: { emit: () => {} }, tempo: null }
    const s = observeTactics(session)!
    assert.equal(s.waterEscape, true, 'unarmed bot swimming near visible Drowned must trigger proactive waterEscape before first hit')
  } finally {
    if (prevOwWater === undefined) delete process.env.ND_OW_DEATH_WATER
    else process.env.ND_OW_DEATH_WATER = prevOwWater
  }
})

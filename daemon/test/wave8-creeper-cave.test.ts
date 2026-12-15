'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as flee from '../src/flee'
import { dodgeCreeper } from '../src/survival/refuge-body'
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
  food?: number
  items?: Array<{ name: string; count: number; type?: number }>
  entities?: Record<number, any>
  blockFn?: (q: Vec3) => string
} = {}) {
  const pos = opts.pos ?? new Vec3(0.5, 41, 0.5)
  const floorY = opts.floorY ?? 41
  const invItems = (opts.items ?? []).map(it => ({
    ...it,
    type: it.type ?? registry.itemsByName[it.name]?.id ?? 1
  }))
  const bot: any = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = registry
  bot.health = opts.health ?? 10
  bot.food = opts.food ?? 16
  bot.oxygenLevel = 20
  bot.game = { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 }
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
  bot.stopDigging = () => {}
  bot.pathfinder = { setGoal: () => {} }
  bot.blockAt = (p: Vec3) => {
    const q = p.floored()
    if (opts.blockFn) return makeBlock(opts.blockFn(q), q)
    return makeBlock(q.y < floorY ? 'stone' : 'air', q)
  }
  bot.world = {
    raycast (from: Vec3, dir: Vec3, maxDist: number, matcher?: (b: any) => boolean) {
      for (let d = 0.25; d <= maxDist; d += 0.25) {
        const pt = from.plus(dir.scaled(d))
        const b = bot.blockAt(pt)
        if (matcher ? matcher(b) : (b && b.boundingBox !== 'empty')) return b
      }
      return null
    }
  }
  return bot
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

test('W8-3b: observeTactics allows armed fight to swing on non-swelling Creeper at d=3.1, but fires explosion immediately when swelling', () => {
  const creeper = makeCreeper(931, new Vec3(0.5, 41, -2.6), false) // d = 3.1
  const bot = makeBot({
    items: [{ name: 'stone_sword', count: 1 }],
    entities: { 931: creeper }
  })
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  const session: any = { bot, mcData: registry, current: { name: 'fight', target: 'creeper', ctl }, reflex: null, bus: { emit: () => {} }, tempo: null }

  // Non-swelling Creeper during active armed fight: do NOT abort fight at 0 swings.
  const calm = observeTactics(session)!
  assert.equal(calm.explosion, false, 'non-swelling Creeper at d=3.1 during armed fight must not trigger Level-4 explosion')

  // The instant Creeper swells: Level-4 explosion MUST fire immediately.
  creeper.metadata[swellIdx >= 0 ? swellIdx : 16] = 1
  const swelling = observeTactics(session)!
  assert.equal(swelling.explosion, true, 'swelling Creeper must immediately trigger Level-4 explosion even during fight')

  // Non-fight skill (goto) keeps closeDist <= 3.3 reflex even before swelling.
  creeper.metadata[swellIdx >= 0 ? swellIdx : 16] = -1
  session.current = { name: 'goto', ctl }
  assert.equal(observeTactics(session)!.explosion, true, 'non-fight skill retains close-creeper dodge reflex')
})

test('W8-3b: TacticalSystem holds active Dodge while Creeper remains within 7.5 blocks, then releases cleanly once safe', async () => {
  const creeper = makeCreeper(931, new Vec3(0.5, 41, -2.5), true)
  let wall = false
  const bot = makeBot({ entities: { 931: creeper }, blockFn: p => p.y < 41 || wall && p.z === -1 ? 'stone' : 'air' })
  const session: any = { bot, bus: new EventEmitter(), cfg: { lowHealth: 8 }, reflex: null, current: null }
  let activeCtl: any = null
  let resolveExec!: (v: any) => void
  let observedState: TacticalState = {
    dimension: 'overworld',
    at: 1000,
    health: 10,
    food: 16,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [{ id: 931, kind: 'creeper', distance: 3.0, player: false, threatening: true, hit: 22 }],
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
    blocks: 0,
    water: false,
    edible: false,
    canFight: false,
    contact: true,
    shelter: null,
    protectedEncounter: false
  }
  const sys = new TacticalSystem(session, {
    observe: () => observedState,
    record: () => {},
    execute: (_action, ctl) => {
      activeCtl = ctl
      return new Promise(resolve => { resolveExec = resolve })
    }
  })
  sys.attach(bot)
  sys.update(true)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.ok(activeCtl && !activeCtl.aborted, 'Dodge episode must start')

  // Creeper briefly steps to d=3.5 (unseen behind corner) -> calm observation (level 0), but still < 7.5 blocks!
  wall = true
  creeper.position = new Vec3(0.5, 41, -3.0)
  observedState = { ...observedState, at: 1300, explosion: false, contact: false, enemies: [] }
  sys.update(true)
  assert.equal(activeCtl.aborted, false, 'Dodge must NOT be cancelled prematurely while Creeper is still 3.5 blocks away')

  // The target has moved behind a wall. Only renewed sight can confirm the distance.
  creeper.position = new Vec3(0.5, 41, -8.0)
  observedState = { ...observedState, at: 1450 }
  sys.update(true)
  assert.equal(activeCtl.aborted, false, 'hidden motion cannot release an active Dodge')
  wall = false
  observedState = { ...observedState, at: 1600 }
  sys.update(true)
  assert.equal(activeCtl.aborted, true, 'Dodge must release cleanly once Creeper is >= 7.5 blocks away')
  resolveExec({ ok: true })
  sys.detach()
})

test('W8-3b: dodgeCreeper delivers sprint-knockback strike when cornered in cave with 0 blocks and 0 shield', async () => {
  const creeper = makeCreeper(931, new Vec3(0.5, 41, -2.3), true) // d = 2.8, swelling
  // Enclosed dead-end cave alcove (walls at x=-1, x=1, z=1) with 0 blocks & 0 shield, only a stone_sword.
  const bot = makeBot({
    pos: new Vec3(0.5, 41, 0.5),
    floorY: 41,
    health: 10,
    food: 16,
    items: [{ name: 'stone_sword', count: 1 }],
    entities: { 931: creeper },
    blockFn: (q) => {
      if (q.y < 41) return 'stone'
      if (q.x <= -1 || q.x >= 1 || q.z >= 1 || q.z <= -4) return 'stone'
      return 'air'
    }
  })
  let attacked = 0
  let sprintedOnHit = false
  let sprintState = false
  bot.setControlState = (k: string, v: boolean) => { if (k === 'sprint') sprintState = v }
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  bot.attack = () => {
    attacked++
    sprintedOnHit = sprintState
    // Knockback pushes creeper out of range so test exits promptly.
    creeper.position = new Vec3(0.5, 41, -10.5)
  }
  const out = await dodgeCreeper({ bot, journal: { append: () => {} } }, ctl, { maxMs: 900 })
  assert.ok(attacked >= 1 && (out.hits ?? 0) >= 1, `cornered bot with sword and 0 blocks must strike creeper to knock it back, got ${JSON.stringify(out)}`)
  assert.equal(sprintedOnHit, true, 'knockback hit should enable sprint when food > 6')
})

test('W8-Slot2: pickDirection prefers breaking Skeleton line-of-sight behind Badlands ridge when food <= 6', () => {
  const skeleton = {
    id: 1500,
    name: 'skeleton',
    type: 'hostile',
    position: new Vec3(0.5, 64, -10.5),
    height: 1.99,
    width: 0.6,
    metadata: [],
    equipment: [{ name: 'bow' }],
    isValid: true
  }
  // Open flat plateau to East (x > 0) stays in Skeleton LOS; West (x <= -3) is behind a 3-high red_sandstone ridge at z = -2.
  const bot = makeBot({
    pos: new Vec3(0.5, 64, 0.5),
    floorY: 64,
    health: 7,
    food: 6, // starving — cannot sprint (exact Slot 2 condition)
    items: [],
    entities: { 1500: skeleton },
    blockFn: (q) => {
      if (q.y < 64) return 'red_sand'
      // 3-block-high mesa wall shielding West side (x <= -2, z = -2..-3)
      if (q.x <= -2 && q.x >= -10 && (q.z === -2 || q.z === -3) && q.y <= 66) return 'red_sandstone'
      // Wall behind south so choice is West (behind ridge, !raySees) vs East (open plateau, raySees)
      if (q.z >= 3 && q.y <= 66) return 'red_sandstone'
      return 'air'
    }
  })
  const hs = flee.hostilesAround(bot, 24)
  assert.equal(hs.length, 1)
  const plan = flee.pickDirection(bot, hs)
  assert.ok(plan, 'must pick a direction away from Skeleton')
  assert.ok(plan.dir.x < -0.3, `starving bot must duck West behind the mesa ridge to break Skeleton LOS, got dir=(${plan.dir.x.toFixed(2)},${plan.dir.z.toFixed(2)})`)
})

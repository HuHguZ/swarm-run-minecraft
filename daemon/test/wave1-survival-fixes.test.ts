'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as clock from '../src/game-clock'
import * as locks from '../src/reflex-lock'
import { rangedGuard } from '../src/ow-shield'
import { install as installProjectileEvasion } from '../src/projectile-evasion'
import { swatInstall } from '../src/ne-guard/swat'
import * as potions from '../src/blaze/potions'
import { candidates, frWorth, canClimbLava, statusRecovery, threatLevel, type TacticalState } from '../src/tactics/state'
import { TacticalGraph } from '../src/tactics/graph'
import { lavaCapabilities, drinkFireResistance as tacticalDrinkFr, climbFromLava } from '../src/tactics/lava-escape'
import { observeTactics } from '../src/tactics/minecraft/observe'
import { groundNear, safeToBreak } from '../src/unstuck/tools'
import { RUNGS } from '../src/unstuck/rungs'
import { Autopilot } from '../src/autopilot/autopilot'
import { seesBlock } from '../src/sight'
import { eyePos } from '../src/perception'
import { aliveHp, holePlan } from '../src/survival/surface-body'
import { chooseRefuge } from '../src/survival/hold-out'
import { dodgeCreeper } from '../src/survival/refuge-body'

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

function makeBlock (name: string, pos: Vec3, boundingBox = name === 'air' || /lava|water|fire/.test(name) ? 'empty' : 'block') {
  return { name, position: pos.clone(), boundingBox, shapes: boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : [], diggable: name !== 'bedrock', material: null }
}

// ---------------------------------------------------------------- P0-S1
test('P0-S1: ow-shield draws WeakMap is isolated when rangedGuard uses a custom store', () => {
  const skelPos = new Vec3(10, 64, 0)
  const skel: any = {
    id: 2, name: 'skeleton', isValid: true, position: skelPos, height: 1.99, width: 0.6,
    yaw: Math.PI / 2, pitch: 0,
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 1],
    equipment: [{ name: 'bow' }]
  }
  const bot: any = {
    game: { dimension: 'overworld' },
    entity: { id: 1, position: new Vec3(0, 64, 0), height: 1.8, width: 0.6, yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0), metadata: [] },
    entities: { 2: skel },
    registry: { entitiesByName: { skeleton: { metadataKeys: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'living_entity_flags'] }, player: { metadataKeys: [] } } },
    blockAt: (p: Vec3) => makeBlock('air', p.floored()),
    world: { raycast: () => null }
  }
  // 1) ow-shield records the bow draw in its default draws WeakMap
  const g1 = rangedGuard(bot, [skel], [])
  assert.ok(g1 && g1.kind === 'bow')

  // 2) Skeleton releases bow; projectile-evasion calls rangedGuard with its own store (not touching default draws)
  skel.metadata[8] = 0
  const separateStore = new WeakMap<object, any>()
  const gOther = rangedGuard(bot, [skel], [], { store: separateStore })
  assert.equal(gOther, null, 'separate store has no draw history')

  // 3) ow-shield default store still remembers the release flight!
  const g2 = rangedGuard(bot, [skel], [])
  assert.ok(g2 && g2.kind === 'unmeasured bow flight', 'ow-shield default draws must not be wiped by separate store')
})

test('P0-S1: inactive projectile-evasion or approaching melee does not suppress speedrun Level-2 tactics', () => {
  const zombie: any = { id: 3, name: 'zombie', isValid: true, position: new Vec3(8, 64, 0), height: 1.95, width: 0.6, metadata: [] }
  const skeleton: any = { id: 2, name: 'skeleton', isValid: true, position: new Vec3(11, 64, 0), height: 1.99, width: 0.6, metadata: [] }
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    version: '1.21.11',
    health: 18,
    food: 20,
    game: { dimension: 'overworld', gameMode: 'survival' },
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), height: 1.8, width: 0.6, yaw: 0, pitch: 0, onGround: true, isInWater: false, isInLava: false, metadata: [0], effects: {} },
    entities: { 2: skeleton, 3: zombie },
    inventory: { items: () => [{ name: 'stone_sword', count: 1, maxDurability: 131, durabilityUsed: 0 }], slots: Array(46).fill(null) },
    registry: { entitiesByName: { zombie: { metadataKeys: [] }, skeleton: { metadataKeys: [] }, piglin: { metadataKeys: [] }, player: { metadataKeys: [] } }, effectsByName: {}, foodsByName: {}, blocksByName: {} },
    blockAt: (p: Vec3) => makeBlock(p.y < 64 ? 'stone' : 'air', p.floored()),
    world: { raycast: () => null }
  })
  const session: any = { bot, current: { name: 'goto', ctl: { aborted: false }, params: {} }, cfg: { lowHealth: 8 }, mcData: bot.registry }

  // Case A: projectile-evasion has pressure=true but active=false (e.g. cannot step/shield)
  bot._ndProjectileEvasion = { pressure: true, active: false, guard: undefined }
  bot.entities = { 2: skeleton }
  const stInactive = observeTactics(session)!
  assert.equal(stInactive.protectedEncounter, false, 'inactive projectile-evasion must not suppress tactics')

  // Case B: projectile-evasion is active=true, but a melee zombie is approaching at 8 blocks in speedrun mode
  bot._ndProjectileEvasion = { pressure: true, active: true, guard: undefined }
  bot.entities = { 2: skeleton, 3: zombie }
  const stMelee = observeTactics(session)!
  assert.equal(stMelee.protectedEncounter, false, 'approaching melee zombie in speedrun must not be suppressed by projectileWork')

  // Case C: in PvP arena mode, projectileWork still suppresses
  session.current.params = { arena: true }
  const stArena = observeTactics(session)!
  assert.equal(stArena.protectedEncounter, true, 'arena mode retains projectileWork suppression')
})

test('P0-S1: projectile-evasion exposes active=false when airborne with no shield', () => {
  const bot: any = new EventEmitter()
  const states: Record<string, boolean> = {}
  Object.assign(bot, {
    health: 20,
    game: { dimension: 'overworld' },
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), height: 1.8, width: 0.6, yaw: 0, pitch: 0, onGround: false, metadata: [0] },
    entities: {},
    inventory: { items: () => [], slots: Array(46).fill(null) },
    setControlState: (k: string, v: boolean) => { states[k] = v },
    getControlState: (k: string) => !!states[k],
    blockAt: (p: Vec3) => makeBlock('air', p.floored()),
    _client: new EventEmitter()
  })
  const session: any = { bot, current: { name: 'goto', ctl: { aborted: false } } }
  installProjectileEvasion(session, () => true)
  bot.emit('physicTick')
  assert.equal(bot._ndProjectileEvasion.active, false)
})

// ---------------------------------------------------------------- P0-S2
test('P0-S2: ghast fireball swat succeeds while reflex-lock is held by Tactical Shield', async () => {
  const events: string[] = []
  const server: any = { x: 16.5, y: 68.5, z: 0.5 }
  const bot: any = new EventEmitter()
  bot._client = new EventEmitter()
  bot._client.write = () => {}
  bot.registry = { entitiesByName: { fireball: { id: 7 }, player: { metadataKeys: [] } } }
  bot.entity = { id: 1, position: new Vec3(0.5, 64, 0.5), height: 1.8, metadata: [], yaw: 0, pitch: 0 }
  bot.entities = {
    2: { id: 2, name: 'ghast', position: new Vec3(20.5, 66, 0.5) },
    9: { id: 9, name: 'fireball', position: new Vec3(server.x, server.y, server.z), width: 1, height: 1 }
  }
  bot.inventory = { items: () => [], slots: Array(46).fill(null) }
  bot.usingHeldItem = true
  bot.clearControlStates = () => {}
  bot.setControlState = () => {}
  bot.getControlState = () => false
  bot.deactivateItem = () => { bot.usingHeldItem = false; events.push('down') }
  bot.look = async (yaw: number, pitch: number) => { events.push('look'); bot.entity.yaw = yaw; bot.entity.pitch = pitch }
  bot.attack = () => { events.push('attack') }

  const session: any = { bot, current: null }
  locks.install(session)
  swatInstall(bot)

  // Hold an active Tactical Shield lease in reflex-lock!
  let releaseLease!: () => void
  const leasePromise = locks.start(session, async () => {
    bot.usingHeldItem = true
    await new Promise<void>(r => { releaseLease = r })
    return { acted: true }
  }, { source: 'Shield', owner: 'Tactical', priority: 2, immediate: true })

  assert.ok(locks.owner(session), 'Tactical lease must be active')
  assert.equal(locks.allowed(session), false, 'outside callers are blocked by reflex-lock')

  const dir = new Vec3(0.5 - server.x, 64.9 - server.y, 0.5 - server.z).normalize()
  Object.assign(server, { vx: dir.x * 0.1, vy: dir.y * 0.1, vz: dir.z * 0.1 })
  bot._client.emit('spawn_entity', { entityId: 9, type: 7, x: server.x, y: server.y, z: server.z })
  bot._client.emit('sync_entity_position', { entityId: 9, x: server.x, y: server.y, z: server.z, dx: server.vx, dy: server.vy, dz: server.vz })

  for (let tick = 1; tick <= 60 && !events.includes('attack'); tick++) {
    const n = Math.hypot(server.vx, server.vy, server.vz)
    for (const a of ['x', 'y', 'z']) server['v' + a] = (server['v' + a] + server['v' + a] / n * 0.1) * 0.95
    server.x += server.vx; server.y += server.vy; server.z += server.vz
    bot.emit('physicsTick')
    if (events.includes('attack')) break
    bot.emit('physicTick')
  }

  releaseLease()
  await leasePromise

  assert.ok(events.includes('attack'), `swat must deflect fireball even during reflex-lock: ${events.join(',')}`)
  assert.equal(bot._ndSwat.n, 1)
})

// ---------------------------------------------------------------- P0-S3
test('P0-S3: drinkFireResistance refuses outside foreign reflex-lock lease (no drinkHold deadlock) & frWorth includes lavaAhead', async () => {
  const prevHold = process.env.ND_BLZ_DRINK_HOLD
  process.env.ND_BLZ_DRINK_HOLD = '1'
  try {
    const bot: any = new EventEmitter()
    bot._client = new EventEmitter()
    bot._client.write = () => {}
    bot.entity = { id: 1, position: new Vec3(0, 64, 0), effects: {}, metadata: [] }
    bot.registry = { effectsByName: { FireResistance: { id: 12 } } }
    bot.inventory = { items: () => [{ name: 'potion', count: 1, components: [{ type: 'potion_contents', data: { potionId: 13 } }] }], slots: Array(46).fill(null) }
    bot.clearControlStates = () => {}
    bot.setControlState = () => {}
    bot.getControlState = () => false
    const origActivate = () => {}
    bot.activateItem = origActivate
    bot.deactivateItem = () => {}
    bot.equip = async () => {}

    const session: any = { bot, current: null }
    locks.install(session)

    let release!: () => void
    const lease = locks.start(session, async () => { await new Promise<void>(r => { release = r }); return { acted: true } },
      { source: 'Shield', owner: 'Tactical', priority: 2, immediate: true })

    const res = await potions.drinkFireResistance(bot)
    assert.equal(res, 'руки заняты рефлексом', 'must refuse instead of deadlocking with drinkHold')
    assert.equal(bot._ndDrinkHold, undefined, 'drinkHold must not be installed outside lease')

    release()
    await lease
  } finally {
    if (prevHold === undefined) delete process.env.ND_BLZ_DRINK_HOLD
    else process.env.ND_BLZ_DRINK_HOLD = prevHold
  }

  // frWorth includes lavaAhead and PearlEscape still outscores UseFireResistance
  const st = baseState({ lavaAhead: true, fireResistancePotion: true, pearlEscape: true })
  assert.equal(frWorth(st), true)
  const list = candidates(st)
  assert.equal(list[0].id, 'PearlEscape')
  assert.ok(list.some(c => c.id === 'UseFireResistance'))
})

// ---------------------------------------------------------------- P0-S4
test('P0-S4: splash FR confirms by inventory count drop (empty entity.effects) and sets _ndFrUntil', async () => {
  const items = [{ name: 'splash_potion', count: 1, componentMap: new Map([['potion_contents', { data: { potion: 'fire_resistance' } }]]) }]
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8, yaw: 0, pitch: 0, effects: {}, metadata: [] },
    registry: { effectsByName: { FireResistance: { id: 12 } } },
    inventory: { items: () => items, slots: Array(46).fill(null) },
    blockAt: (p: Vec3) => makeBlock(p.y <= 63 ? 'netherrack' : 'air', p.floored()),
    world: { raycast: () => null },
    equip: async () => {},
    lookAt: async () => {},
    activateItem: () => { items.length = 0 } // server consumes splash potion, entity.effects stays empty!
  }
  const events: any[] = []
  const session: any = { bot, bus: { emit: (t: string, d: any) => events.push({ t, d }) } }
  const res = await tacticalDrinkFr(session, { aborted: false, onAbort: [] })
  assert.equal(res.ok, true, 'splash FR must confirm by inventory drop when entity.effects is empty')
  assert.ok(bot._ndFrUntil > clock.now(), '_ndFrUntil must be set on confirmed splash FR')
})

test('P0-S4: unresisted lava pit with blocks offers ClimbOut and does not reject for missing FR', () => {
  const bot: any = {
    health: 16,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: false, isInLava: true, effects: {}, metadata: [] },
    registry: { effectsByName: { FireResistance: { id: 12 } } },
    inventory: { items: () => [{ name: 'cobblestone', count: 16 }], slots: Array(46).fill(null) },
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (f.x === 1 && f.z === 0 && f.y <= 64) return makeBlock('netherrack', f)
      if (f.x === 1 && f.z === 0 && f.y >= 65) return makeBlock('air', f)
      if (f.x === 0 && f.z === 0 && f.y === 64) return makeBlock('lava', f)
      return makeBlock(f.y < 64 ? 'netherrack' : 'air', f)
    }
  }
  const session: any = { bot }
  const cap = lavaCapabilities(session)
  assert.equal(cap.potion, false)
  assert.equal(cap.climb, true, 'unresisted lava pit with wall exit & blocks must offer ClimbOut')

  const st = baseState({ lava: true, fireResistance: false, lavaClimb: true, escapeRoute: false })
  assert.equal(canClimbLava(st), true)
  const graph = new TacticalGraph()
  const cands = graph.candidates(st, 'Strategic')
  assert.ok(cands.some(c => c.id === 'ClimbOut'), 'ClimbOut must be a valid candidate without FR when in lava pit')
})

// ---------------------------------------------------------------- P0-S5
test('P0-S5: groundNear rejects feet-level hazards, safeToBreak rejects overhead gravel/sand, backJump refuses null dir', async () => {
  for (const hazard of ['lava', 'fire', 'magma_block', 'cactus']) {
    const bot: any = {
      blockAt: (p: Vec3) => {
        const f = p.floored()
        if (f.x === 1 && f.y === 64 && f.z === 0) return makeBlock(hazard, f)
        if (f.y < 64) return makeBlock('stone', f)
        return makeBlock('air', f)
      }
    }
    assert.equal(groundNear(bot, new Vec3(1, 64, 0)), false, `groundNear must reject feet-level ${hazard}`)
  }

  for (const falling of ['gravel', 'sand']) {
    const bot: any = {
      entity: { position: new Vec3(0.5, 64, 0.5) },
      inventory: { items: () => [] },
      blockAt: (p: Vec3) => {
        const f = p.floored()
        if (f.x === 1 && f.y === 64 && f.z === 0) return makeBlock('stone', f)
        if (f.x === 1 && f.y === 65 && f.z === 0) return makeBlock(falling, f)
        return makeBlock('air', f)
      }
    }
    const res = safeToBreak(bot, new Vec3(1, 64, 0))
    assert.equal(res.ok, false, `safeToBreak must reject block under overhead ${falling}`)
  }

  const keysHeld: string[] = []
  const botNullDir: any = {
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
    look: async () => {},
    setControlState: (k: string, v: boolean) => { if (v) keysHeld.push(k) },
    blockAt: (p: Vec3) => makeBlock(p.y < 64 ? 'stone' : 'air', p.floored())
  }
  const bj = await RUNGS.backJump({ bot: botNullDir, toward: null, ctl: { aborted: false }, sleep: async () => {} })
  assert.equal(bj.applied, false, 'backJump must refuse blind jump when toward/dir is null')
  assert.deepEqual(keysHeld, [])
})

// ---------------------------------------------------------------- P0-S6
test('P0-S6: mid-intent hunger & Wither/Poison trigger Eat cleanly; autopilot yields extinguish & wearArmor', async () => {
  // Hungry mid-intent: Level 1 Eat (does not interrupt Strategic goto)
  const stHungry = baseState({ food: 12, health: 20, hungry: true, edible: true })
  assert.equal(threatLevel(stHungry), 1)
  const graph = new TacticalGraph()
  assert.ok(graph.candidates(stHungry, 'Strategic').some(c => c.id === 'Eat'))

  // Wither/Poison: Level 2 (or 3 at hp<=8), statusRecovery=true, Eat scores 105
  const stWither = baseState({ food: 18, health: 14, wither: true, edible: true })
  assert.equal(statusRecovery(stWither), true)
  assert.equal(threatLevel(stWither), 2)
  assert.equal(candidates(stWither).find(c => c.id === 'Eat')?.score, 105)
  assert.equal(threatLevel(baseState({ food: 18, health: 7, poison: true, edible: true })), 3)

  // Autopilot.extinguish skips when tactics.enabled() or _ndFrUntil active
  let equipped = 0
  const bot: any = {
    health: 18,
    game: { dimension: 'overworld' },
    entity: { position: new Vec3(0, 64, 0), metadata: [1], isInWater: false, effects: {} },
    registry: { effectsByName: { FireResistance: { id: 12 } }, blocksByName: { water: { id: 9 } } },
    inventory: { items: () => [{ name: 'water_bucket', count: 1 }, { name: 'iron_chestplate', count: 1 }], slots: Array(46).fill(null) },
    blockAt: (p: Vec3) => makeBlock('air', p.floored()),
    equip: async () => { equipped++ }
  }
  const session: any = { bot, current: null, bus: { emit: () => {} }, tactics: { enabled: () => true } }
  const auto = new Autopilot(session, { lowHealth: 8 })
  await auto.extinguish(bot)
  assert.equal(equipped, 0, 'extinguish must yield when tactics.enabled()')

  session.tactics = null
  bot._ndFrUntil = clock.now() + 60000
  await auto.extinguish(bot)
  assert.equal(equipped, 0, 'extinguish must yield when _ndFrUntil is active')

  // wearArmor skips quick armor swap when session.reflex is active
  session.reflex = Promise.resolve()
  await auto.wearArmor(bot)
  assert.equal(equipped, 0, 'wearArmor must yield when session.reflex is active')
})

// ---------------------------------------------------------------- P0-S8
test('P0-S8: sight.seesBlock falls back to visible face corners; perception.eyePos uses pick.eyeOf; observeTactics hears close mobs', () => {
  // sight.seesBlock: center ray hits occluder, corner ray hits target block
  const targetPos = new Vec3(5, 64, 0)
  const targetBlock = makeBlock('gold_block', targetPos)
  const occluder = makeBlock('netherrack', new Vec3(3, 64, 0))
  let calls = 0
  const botSight: any = {
    entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, metadata: [0] },
    world: {
      raycast: (_eye: Vec3, dir: Vec3) => {
        calls++
        // Block the center ray (calls === 1), allow a corner ray (slightly off-center)
        if (calls === 1) return occluder
        if (dir.y < -0.05) return targetBlock
        return occluder
      }
    }
  }
  assert.equal(seesBlock(botSight, targetBlock), true, 'seesBlock must see partially occluded block via face corner ray')
  assert.ok(calls >= 2)

  // perception.eyePos respects sneaking height (1.27) via pick.eyeOf
  const botSneak: any = {
    entity: { position: new Vec3(0, 64, 0), height: 1.8, metadata: [0] },
    getControlState: (k: string) => k === 'sneak'
  }
  assert.ok(Math.abs(eyePos(botSneak).y - (64 + 1.27)) < 0.01, `expected sneak eye ~65.27, got ${eyePos(botSneak).y}`)

  // observeTactics surfaces close heard hostile from _ndEars and blocks projectileWork suppression
  const creeper: any = { id: 5, name: 'creeper', isValid: true, position: new Vec3(-2.5, 64, 0.5), height: 1.7, width: 0.6, metadata: [] }
  const botHear: any = {
    version: '1.21.11',
    health: 20,
    food: 20,
    game: { dimension: 'overworld', gameMode: 'survival' },
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), height: 1.8, width: 0.6, yaw: 0, pitch: 0, onGround: true, isInWater: false, isInLava: false, metadata: [0], effects: {} },
    entities: { 5: creeper },
    inventory: { items: () => [], slots: Array(46).fill(null) },
    registry: { entitiesByName: { creeper: { metadataKeys: [] }, piglin: { metadataKeys: [] }, player: { metadataKeys: [] } }, effectsByName: {}, foodsByName: {}, blocksByName: {} },
    // Wall blocks line of sight between bot and creeper
    blockAt: (p: Vec3) => makeBlock(p.y < 64 || p.x === -1 ? 'stone' : 'air', p.floored()),
    world: { raycast: () => makeBlock('stone', new Vec3(-1, 64, 0)) },
    _ndProjectileEvasion: { pressure: true, active: true, guard: undefined },
    _ndEars: {
      log: [{ name: 'entity.creeper.primed', sub: { kind: 'mob', who: 'creeper', what: 'primed' }, x: -2.5, y: 64, z: 0.5, lx: 0.5, ly: 64, lz: 0.5, volume: 1, t: clock.now(), id: 5 }]
    }
  }
  const sessHear: any = { bot: botHear, current: { name: 'goto', ctl: { aborted: false }, params: {} }, cfg: { lowHealth: 8 }, mcData: botHear.registry }
  const obs = observeTactics(sessHear)!
  assert.ok(obs.enemies.some(e => e.id === 5 && e.unseen === true), 'heard close creeper must appear as unseen threat')
  assert.equal(obs.protectedEncounter, false, 'heard close creeper must prevent projectileWork suppression')
  // Шипение даёт пеленг на время запала. Скрытое движение цели
  // не уточняет дальность и не продлевает предупреждение.
  botHear.inventory.slots[45] = { name: 'shield' }
  creeper.position = new Vec3(-6, 64, .5)
  const hidden = observeTactics(sessHear)!
  assert.equal(hidden.enemies.find(e => e.id === 5)?.distance, obs.enemies.find(e => e.id === 5)?.distance)
  assert.equal(hidden.heardCloseHostile, true)
  assert.equal(threatLevel(hidden), 4)
  assert.equal(hidden.explosion, obs.explosion)
  botHear._ndEars.log[0].t = clock.now() - 1600
  creeper.position = new Vec3(-2, 64, .5)
  const faded = observeTactics(sessHear)!
  assert.equal(threatLevel(faded), 1)
  assert.deepEqual(candidates(faded), [])
})

// ---------------------------------------------------------------- P0-S9
test('P0-S9: fractional alive HP (0.4) never rounds to 0 or DIED; empty-bag night spawn chooses hole over NO_BLOCKS', async () => {
  assert.equal(aliveHp(0.4), 1)
  assert.equal(aliveHp(0.01), 1)
  assert.equal(aliveHp(0), 0)
  assert.equal(aliveHp(-1), 0)

  // dodgeCreeper with bot.health = 0.4 and no creeper left must report hp=1 and code='OK', NEVER DIED
  const botFrac: any = {
    health: 0.4,
    food: 20,
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onGround: true, isInWater: false },
    entities: {},
    inventory: { items: () => [], slots: Array(46).fill(null) },
    setControlState: () => {},
    stopDigging: () => {},
    pathfinder: { setGoal: () => {} },
    blockAt: (p: Vec3) => makeBlock(p.y < 64 ? 'stone' : 'air', p.floored())
  }
  const sessFrac: any = { bot: botFrac, journal: { append: () => {} } }
  const d = await dodgeCreeper(sessFrac, { aborted: false, onAbort: [] }, { maxMs: 200 })
  assert.equal(d.hp0, 1)
  assert.equal(d.hp, 1)
  assert.equal(d.code, 'OK', 'fractional alive HP 0.4 must never produce code DIED')

  // Empty-bag night spawn with a Skeleton (shooters=1, blocks=0, valid dirt hole): must pick 'hole', NOT NO_BLOCKS!
  const nightEmpty = chooseRefuge({
    nether: false, lava: false, water: false, creeper: null, pocket: 0,
    cell: null, canBreakOut: false, pillar: null, niche: null,
    blocks: 0, shooters: 1, foeClose: true,
    hole: { depth: 3, ms: 3200 }
  })
  assert.equal(nightEmpty.how, 'hole', 'empty-bag night spawn under skeleton must dig hole instead of failing NO_BLOCKS')

  // With blocks available for a box under a skeleton, still prefers box!
  const withBlocks = chooseRefuge({
    nether: false, lava: false, water: false, creeper: null, pocket: 0,
    cell: { cell: new Vec3(0, 64, 0), blocks: 6, walls: 2, dist: 0, roofSolid: false, leans: true },
    canBreakOut: true, pillar: null, niche: null,
    blocks: 16, shooters: 1, foeClose: true,
    hole: { depth: 3, ms: 3200 }
  })
  assert.equal(withBlocks.how, 'box')

  // Nether without ND_NE_REFUGE_HOLE=1 still returns NO_BLOCKS
  const prevNeHole = process.env.ND_NE_REFUGE_HOLE
  try {
    delete process.env.ND_NE_REFUGE_HOLE
    const netherEmpty = chooseRefuge({
      nether: true, lava: false, water: false, creeper: null, pocket: 0,
      cell: null, canBreakOut: false, pillar: null, niche: null,
      blocks: 0, shooters: 1, foeClose: true,
      hole: null
    })
    assert.equal(netherEmpty.code, 'NO_BLOCKS')
  } finally {
    if (prevNeHole === undefined) delete process.env.ND_NE_REFUGE_HOLE
    else process.env.ND_NE_REFUGE_HOLE = prevNeHole
  }

  // holePlan supports depth-2 fallback when a solid side wall exists at feet level (e.g. 2 dirt over stone without pickaxe)
  const mcData = require('minecraft-data')('1.21.11')
  const typedBlock = (name: string, f: Vec3) => {
    const def = mcData.blocksByName[name]
    return { ...makeBlock(name, f, def?.boundingBox || 'empty'), type: def?.id ?? 0, hardness: def?.hardness ?? 0, diggable: def?.diggable ?? true, harvestTools: def?.harvestTools, digTime: () => name === 'dirt' ? 750 : 7500 }
  }
  const bot2Dirt: any = {
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, isInWater: false },
    inventory: { items: () => [], slots: Array(46).fill(null) },
    registry: mcData,
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (f.y === 64 && f.x === 1 && f.z === 0) return typedBlock('dirt', f) // side wall at feet level for roof support
      if (f.y === 63 || f.y === 62) return typedBlock('dirt', f)
      if (f.y <= 61) return typedBlock('stone', f)
      return typedBlock('air', f)
    }
  }
  const plan = holePlan(bot2Dirt, mcData, new Vec3(0, 64, 0))
  assert.ok(plan && plan.depth === 2, `expected depth-2 fallback holePlan, got ${JSON.stringify(plan)}`)
})

// ---------------------------------------------------------------- P0-S7
test('P0-S7: ND_BRUTE_GUARD close-range boxIn failure falls through to duel instead of returning paralyzed', async () => {
  const prevBrute = process.env.ND_BRUTE_GUARD
  process.env.ND_BRUTE_GUARD = '1'
  try {
    const reactMod = require('../src/ne-guard/react') as typeof import('../src/ne-guard/react')
    const brute: any = { id: 99, name: 'piglin_brute', isValid: true, position: new Vec3(2.5, 64, 0.5), height: 1.95, width: 0.6, metadata: [] }
    let attacked = 0
    const bot: any = new EventEmitter()
    bot._client = new EventEmitter()
    bot.health = 18
    bot.food = 20
    bot.game = { dimension: 'the_nether' }
    bot.entity = { id: 1, position: new Vec3(0.5, 64, 0.5), height: 1.8, width: 0.6, yaw: 0, pitch: 0, onGround: true, isInWater: false, metadata: [0] }
    bot.entities = { 99: brute }
    bot.inventory = { items: () => [{ name: 'iron_sword', count: 1, type: 1 }], slots: Array(46).fill(null) }
    bot.pathfinder = { setGoal: () => {} }
    bot.clearControlStates = () => {}
    bot.setControlState = () => {}
    bot.lookAt = async () => {}
    bot.equip = async () => {}
    bot.attack = () => { attacked++; brute.isValid = false; delete bot.entities[99] }
    // Bedrock floor (holeFits=false) and no building blocks (boxIn fails)
    bot.blockAt = (p: Vec3) => makeBlock(p.y < 64 ? 'bedrock' : 'air', p.floored())
    bot.world = { raycast: () => null }
    bot.registry = { entitiesByName: { piglin_brute: { metadataKeys: [] }, player: { metadataKeys: [] } }, blocksByName: {}, itemsByName: {} }

    const session: any = { bot, mcData: bot.registry }
    const res = await reactMod.react(session, { aborted: false, onAbort: [] }, { force: { e: brute, why: 'test' }, _owned: true, hide: true, duelMs: 2000 })
    assert.notEqual(res.failed, true, 'must NOT return paralyzed { failed: true } when boxIn fails at <=4.5 bl.')
    assert.equal(res.how, 'бой от брута')
    assert.ok(attacked >= 1 && res.killed === true, 'must fight brute in lastStand fallback')
  } finally {
    if (prevBrute === undefined) delete process.env.ND_BRUTE_GUARD
    else process.env.ND_BRUTE_GUARD = prevBrute
  }
})

test('P0-S7: ne-guard/fight sit() eats when health < 16 and food === 19', async () => {
  const { sit } = require('../src/ne-guard/fight') as typeof import('../src/ne-guard/fight')
  const mcData = require('minecraft-data')('1.21.11')
  const beef = { name: 'cooked_beef', type: mcData.itemsByName.cooked_beef.id, count: 4, slot: 36 }
  let consumed = 0
  const bot: any = new EventEmitter()
  bot.health = 12
  bot.food = 19
  bot.entity = { id: 1, position: new Vec3(0.5, 64, 0.5), height: 1.8, metadata: [0] }
  bot.entities = {}
  bot.inventory = { items: () => [beef], slots: Array(46).fill(null) }
  bot.registry = mcData
  bot.equip = async () => { bot.heldItem = beef }
  bot.consume = async () => { consumed++; bot.food = 20 }
  const ctl = { aborted: false, onAbort: [] }
  setTimeout(() => { ctl.aborted = true }, 120)
  await sit({ bot, mcData }, ctl, 500, { swing: false })
  assert.ok(consumed >= 1, 'sit() must eat when health < 16 and food < 20 (e.g. food 19)')
})

// ---------------------------------------------------------------- P0-S8 Nether pathing
test('P0-S8: session/pathing enables Nether lava & cliff-over-lava costs by default without _ndLavaStrict', () => {
  const { updateMovements } = require('../src/session/pathing') as typeof import('../src/session/pathing')
  const mcData = require('minecraft-data')('1.21.11')
  const blocks = new Map<string, string>()
  const setB = (x: number, y: number, z: number, name: string) => blocks.set(`${x},${y},${z}`, name)
  // Solid floor at y=63 except cliff drop at x=10, z=0 down to lava at y=50
  for (let x = -4; x <= 14; x++) for (let z = -4; z <= 4; z++) setB(x, 63, z, 'netherrack')
  // Adjacent lava at (2, 64, 0)
  setB(2, 64, 0, 'lava')
  // Cliff at (10, 63..51, 0) = air, lava at (10, 50, 0)
  for (let y = 51; y <= 63; y++) setB(10, y, 0, 'air')
  setB(10, 50, 0, 'lava')

  let installedMovements: any = null
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    version: '1.21.11',
    health: 20,
    food: 20,
    game: { dimension: 'the_nether' },
    registry: mcData,
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, isInWater: false, metadata: [0] },
    entities: {},
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'cobblestone', count: 16 }], slots: Array(46).fill(null) },
    pathfinder: { setMovements: (m: any) => { installedMovements = m } },
    blockAt: (p: Vec3) => {
      const f = p.floored()
      const name = blocks.get(`${f.x},${f.y},${f.z}`) || 'air'
      const def = mcData.blocksByName[name]
      return { name, type: def?.id ?? 0, stateId: def?.defaultState ?? 0, position: f, boundingBox: def?.boundingBox || 'empty', shapes: [] }
    }
  })
  const session: any = { bot, mcData, stuckCells: new Map(), stuckPenalty: () => 0 }
  updateMovements.call(session, true)
  assert.ok(installedMovements, 'movements must be set')
  const costAt = (x: number, y: number, z: number) =>
    installedMovements.exclusionAreasStep.reduce((sum: number, fn: any) => sum + (fn({ position: new Vec3(x, y, z), name: 'air' }) || 0), 0)

  // Cell (1, 64, 0) is adjacent to lava at (2, 64, 0): strict Nether cost = 200 (not 8!)
  assert.ok(costAt(1, 64, 0) >= 200, `expected Nether adjacent-lava cost >= 200 without _ndLavaStrict, got ${costAt(1, 64, 0)}`)
  // Cell (9, 64, 0) is a cliff edge over lava at (10, 50, 0): strict + lavaEdge cost = 300!
  assert.ok(costAt(9, 64, 0) >= 300, `expected Nether cliff-over-lava cost >= 300 without _ndLavaStrict, got ${costAt(9, 64, 0)}`)
})

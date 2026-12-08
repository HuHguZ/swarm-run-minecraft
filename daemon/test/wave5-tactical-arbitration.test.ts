'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { type TacticalState } from '../src/tactics/state'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { refuge } from '../src/survival/refuge-body'

function caveCombatState (over: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'overworld',
    at: 1000,
    health: 5,
    food: 16,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [
      { id: 10, kind: 'skeleton', distance: 4.5, player: false, threatening: true, hit: 3.5 },
      { id: 11, kind: 'zombie', distance: 2.2, player: false, threatening: true, hit: 3 }
    ],
    incomingProjectiles: 0,
    burning: false,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    oxygenLevel: 20,
    waterCeilingBlocked: false,
    drowning: false,
    criticalAir: false,
    waterEmergency: false,
    waterEscape: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 32,
    water: false,
    edible: true,
    canFight: false,
    contact: true,
    shelter: 'BlockOff',
    protectedEncounter: false,
    ...over
  }
}

function makeBlock (name: string, pos: Vec3, boundingBox = /^(air|cave_air|void_air|water|lava|fire)$/.test(name) ? 'empty' : 'block') {
  return {
    name,
    type: name === 'air' ? 0 : 1,
    stateId: name === 'air' ? 0 : 1,
    position: pos.clone(),
    boundingBox,
    shapes: boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : [],
    diggable: name !== 'bedrock',
    hardness: name === 'dirt' ? 0.5 : 1.5,
    material: null,
    digTime: () => name === 'bedrock' ? Infinity : 200
  }
}

function mkSystemBot () {
  return Object.assign(new EventEmitter(), {
    game: { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 },
    health: 5,
    food: 16,
    oxygenLevel: 20,
    entity: { id: 1, position: new Vec3(0.5, 15, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, onGround: true, isInWater: false, isInLava: false, metadata: [] },
    entities: {},
    inventory: { slots: [], items: () => [] },
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, isMoving: () => false },
    setControlState () {},
    clearControlStates () {},
    look: async () => {},
    lookAt: async () => {}
  })
}

// ---------------------------------------------------------------- W5-2: Active Campaign Threat Response Arbitration
test('W5-2: TacticalSystem does not preempt active fight, flee, or active refuge at Level 2-3 (including on all-clear)', async () => {
  for (const mode of ['fight', 'flee', 'refuge_active', 'refuge_build'] as const) {
    const bot = mkSystemBot()
    const ctl: any = { aborted: false, onAbort: [], abort () { this.aborted = true } }
    const name = mode === 'fight' ? 'fight' : mode === 'flee' ? 'flee' : 'refuge'
    const session: any = {
      bot,
      current: { name, ctl, params: {} },
      bus: new EventEmitter(),
      cfg: { lowHealth: 8 },
      ...(mode === 'refuge_active' ? { _refugeActive: ctl } : {}),
      ...(mode === 'refuge_build' ? { _refugeBuild: ctl } : {})
    }
    let state = caveCombatState({ health: mode === 'flee' ? 1 : mode === 'refuge_build' ? 7 : 5 })
    let executed = 0
    const sys = new TacticalSystem(session, {
      observe: () => state,
      record () {},
      execute: async () => { executed++; return { ok: true } }
    })
    sys.attach(bot)
    try {
      sys.update(true)
      await sys.waitForRelease()
      assert.equal(ctl.aborted, false, `${mode} must NOT be aborted by Level-3 tactical preemption`)
      assert.equal(executed, 0, `${mode} must NOT be preempted by competing tactical Flee/BlockOff/Fight`)

      // All-clear (threat drops to 0) must ALSO not abort the active response!
      state = caveCombatState({ health: 20, enemies: [], contact: false, shelter: null })
      sys.update(true)
      await sys.waitForRelease()
      assert.equal(ctl.aborted, false, `${mode} must NOT be aborted when threat clears`)
    } finally {
      sys.detach()
    }
  }
})

test('W5-2: Level-4 lethal emergencies (explosion, lava, criticalAir, embedded) still preempt fight, flee, and active refuge', async () => {
  for (const [label, patch] of [
    ['explosion', { explosion: true, blast: 'charged_creeper' as const }],
    ['lava', { lava: true, fireResistance: false }],
    ['criticalAir', { inWater: true, drowning: true, criticalAir: true, oxygenLevel: 3 }],
    ['embedded', { embedded: true }]
  ] as const) {
    const bot = mkSystemBot()
    const ctl: any = { aborted: false, onAbort: [], abort () { this.aborted = true } }
    const session: any = { bot, current: { name: 'refuge', ctl, params: {} }, _refugeActive: ctl, bus: new EventEmitter(), cfg: { lowHealth: 8 } }
    let executed = 0
    const sys = new TacticalSystem(session, {
      observe: () => caveCombatState(patch),
      record () {},
      execute: async () => { executed++; return { ok: true } }
    })
    sys.attach(bot)
    try {
      sys.update(true)
      await sys.waitForRelease()
      assert.equal(ctl.aborted, true, `Level-4 ${label} MUST preempt active refuge`)
      assert.equal(executed, 1, `Level-4 ${label} MUST execute rescue`)
    } finally {
      sys.detach()
    }
  }
})

test('W5-2: after active refuge phase clears (_refugeActive/_refugeBuild deleted), ordinary tactical defense resumes', async () => {
  const bot = mkSystemBot()
  const ctl: any = { aborted: false, onAbort: [], abort () { this.aborted = true } }
  const session: any = { bot, current: { name: 'refuge', ctl, params: {} }, bus: new EventEmitter(), cfg: { lowHealth: 8 } }
  let executed = 0
  const sys = new TacticalSystem(session, {
    observe: () => caveCombatState({ health: 14, canFight: true }),
    record () {},
    execute: async () => { executed++; return { ok: true } }
  })
  sys.attach(bot)
  try {
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(executed, 1, 'unscoped refuge (e.g. holdOut after build) keeps normal tactical preemption')
  } finally {
    sys.detach()
  }
})

// ---------------------------------------------------------------- W5-1b: Flooded Underground Cave Air-Pocket Rescue
test('W5-1b: TacticalSystem Surface under waterCeilingBlocked digs air pocket immediately at Level 3 (oxygen=10) instead of burning 15s', async () => {
  const dug = new Set<string>()
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`
  const bot: any = Object.assign(mkSystemBot(), {
    health: 20,
    oxygenLevel: 10,
    entity: { id: 1, position: new Vec3(0.5, 43, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, onGround: false, isInWater: true, isInLava: false, metadata: [] },
    registry: { entitiesByName: { player: { metadataKeys: [] } } },
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (dug.has(key(f))) return makeBlock('air', f)
      if (f.y >= 45) return makeBlock('dirt', f) // solid cave ceiling
      if (f.y >= 42) return makeBlock('water', f) // flooded cave
      return makeBlock('stone', f)
    }
  })
  bot.dig = async (block: any) => {
    dug.add(key(block.position.floored()))
    bot.entity.position = new Vec3(0.5, 44, 0.5)
    bot.oxygenLevel = 20
  }
  const session: any = { bot, bus: new EventEmitter(), cfg: { lowHealth: 8 } }
  let observedCalls = 0
  const sys = new TacticalSystem(session, {
    observe: () => {
      observedCalls++
      const safe = dug.has('0,45,0')
      return caveCombatState({
        health: 20, enemies: [], contact: false, shelter: null,
        inWater: !safe, waterCeilingBlocked: !safe, drowning: !safe, criticalAir: false, oxygenLevel: safe ? 20 : 10
      })
    },
    record () {}
  })
  sys.attach(bot)
  try {
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(dug.has('0,45,0'), true, 'Surface under solid ceiling at oxygen=10 must immediately dig ceiling air pocket')
    assert.ok(observedCalls >= 1)
  } finally {
    sys.detach()
  }
})

test('W5-1b: refuge {shore:true} in a flooded underground cave digs a dry air pocket and returns OK instead of timing out IN_WATER', async () => {
  const dug = new Set<string>()
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`
  const bot: any = Object.assign(mkSystemBot(), {
    health: 20,
    food: 20,
    oxygenLevel: 12,
    entity: { id: 1, position: new Vec3(0.5, 43, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, onGround: false, isInWater: true, isInLava: false, metadata: [] },
    registry: { entitiesByName: { player: { metadataKeys: [] } } },
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (dug.has(key(f))) return makeBlock('air', f)
      // Enclosed flooded aquifer at y=43: solid dirt ceiling at y>=45, solid walls at |x|>=2 or |z|>=2, water inside y=42..44
      if (f.y >= 45 || f.y <= 41 || Math.abs(f.x) >= 2 || Math.abs(f.z) >= 2) return makeBlock('dirt', f)
      return makeBlock('water', f)
    }
  })
  bot.dig = async (block: any) => {
    dug.add(key(block.position.floored()))
    bot.entity.position = new Vec3(0.5, 44, 0.5)
    bot.entity.isInWater = false
    bot.oxygenLevel = 20
  }
  const ctl: any = { aborted: false, onAbort: [], abort () { this.aborted = true } }
  const session: any = { bot, bus: new EventEmitter(), cfg: { lowHealth: 8 }, journal: { append () {} } }
  const res = await refuge(session, ctl, { shore: true, maxSeconds: 10, why: 'из воды на берег' })
  assert.equal(res.code, 'OK', `flooded cave refuge {shore:true} must carve air pocket and return OK, got ${res.code}: ${res.note}`)
  assert.equal(dug.has('0,45,0'), true, 'must dig ceiling air pocket in flooded cave when no dry land exists')
})

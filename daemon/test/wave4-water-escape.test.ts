'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { type TacticalState } from '../src/tactics/state'
import { commandedEscape } from '../src/tactics/minecraft/observe'
import { TacticalSystem, digAirPocket } from '../src/tactics/minecraft/system'
import { emergencySwimToLand } from '../src/survival/refuge-body'
import { toShore } from '../src/survival/hold-out'
import { rememberDryGround, rememberedSurfaceLand } from '../src/movement/water'
import { occupiedByEntity } from '../src/build'

function waterState (over: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'overworld',
    at: 1000,
    health: 5,
    food: 14,
    armor: 0,
    weapon: false,
    shield: false,
    enemies: [{ id: 10, kind: 'drowned', distance: 2.2, player: false, threatening: true, hit: 3 }],
    incomingProjectiles: 0,
    burning: false,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: true,
    oxygenLevel: 20,
    waterCeilingBlocked: false,
    drowning: false,
    criticalAir: false,
    waterEmergency: false,
    waterEscape: true,
    cover: false,
    portal: false,
    escapeRoute: false,
    blocks: 0,
    water: false,
    edible: false,
    canFight: false,
    contact: true,
    shelter: null,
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
    hardness: 1,
    material: null,
    digTime: () => 500
  }
}

test('a thrown trident in the last refuge wall cell allows placement, while the Drowned itself blocks it', () => {
  const cell = new Vec3(843, 63, -450), pos = cell.offset(.5, .25, .5)
  const entities = { 2: { name: 'trident', position: pos, width: .5, height: .5 } }
  const bot = { entities }
  assert.equal(occupiedByEntity(bot, cell), null)
  assert.equal(occupiedByEntity(bot, cell, { entities: [...Object.values(entities), { name: 'drowned', position: pos }] }), 'drowned')
})

test('in open ocean the swimmer returns towards its last visited dry bank beyond 64 blocks', async () => {
  const ctl = { aborted: false }
  const bank = new Vec3(-235, 71, -384)
  let skyLight = 15, yaw = 0
  const bot: any = { game: { dimension: 'overworld' }, entity: { position: bank.offset(.5, 0, .5), onGround: true }, health: 20,
    food: 20, oxygenLevel: 20, entities: {}, blockAt: (p: Vec3) => {
      const f = p.floored()
      const name = f.x === bank.x && f.z === bank.z ? (f.y < bank.y ? 'sand' : 'air') : f.y <= 61 ? 'water' : 'air'
      return { ...makeBlock(name, f), skyLight }
    }, look: async (direction: number) => { yaw = direction },
    setControlState: (key: string, active: boolean) => {
      if (key !== 'forward' || !active) return
      bot.entity.position = bot.entity.position.offset(-Math.sin(yaw) * 3, 0, -Math.cos(yaw) * 3)
      ctl.aborted = true
    } }
  rememberDryGround(bot)
  bot.entity.position = bank.offset(.5, -9.5, 125.5)
  bot.entity.onGround = false
  rememberDryGround(bot)
  assert.deepEqual(rememberedSurfaceLand(bot), bank)
  skyLight = 0
  assert.equal(rememberedSurfaceLand(bot), null, 'a distant bank is irrelevant under a cave roof')
  skyLight = 15
  const result = await toShore({ bot }, ctl, { timeoutMs: 2000 })
  assert.equal(result.ok, false, 'still swimming at the end of one leg')
  assert.equal(result.shoreProgress, true)
  assert.deepEqual(result.target, { x: bank.x, y: bank.y, z: bank.z })
  assert.ok(Math.cos(yaw) > .99, 'swim north towards the island')
})

test('W4-3: commandedEscape protects refuge {shore:true} and flee in water, yielding only to lethal emergencies', () => {
  const ctl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
  const sShore: any = { current: { name: 'refuge', params: { shore: true }, ctl } }
  const sFlag: any = { current: { name: 'refuge', params: {}, ctl }, _ndShoreEscape: ctl }
  const sFlee: any = { current: { name: 'flee', params: { timeoutSeconds: 20 }, ctl } }

  const drownedWater = waterState()
  assert.equal(commandedEscape(sShore, drownedWater), true)
  assert.equal(commandedEscape(sFlag, drownedWater), true)
  assert.equal(commandedEscape(sFlee, drownedWater), true)

  // Genuine lethal emergencies MUST still override water escape
  assert.equal(commandedEscape(sShore, waterState({ criticalAir: true })), false)
  assert.equal(commandedEscape(sShore, waterState({ waterEmergency: true })), false)
  assert.equal(commandedEscape(sShore, waterState({ lava: true })), false)
  assert.equal(commandedEscape(sShore, waterState({ explosion: true })), false)
  assert.equal(commandedEscape(sShore, waterState({ embedded: true })), false)
  assert.equal(commandedEscape(sFlee, waterState({ criticalAir: true })), false)

  // Dry ground is not protected as water escape
  assert.equal(commandedEscape(sShore, waterState({ inWater: false })), false)
  assert.equal(commandedEscape(sFlee, waterState({ inWater: false })), false)
})

test('W4-3: TacticalSystem does not preempt active refuge {shore:true} or flee in coastal water under Drowned attacks', async () => {
  for (const currentSpec of [
    { name: 'refuge', params: { shore: true } },
    { name: 'flee', params: { timeoutSeconds: 20 } }
  ]) {
    const bot: any = Object.assign(new EventEmitter(), {
      health: 5,
      food: 14,
      oxygenLevel: 20,
      entity: { id: 1, position: new Vec3(62.5, 61.2, -3.5), velocity: new Vec3(0, 0, 0), onGround: false, isInWater: true, metadata: [] },
      entities: {},
      inventory: { slots: [], items: () => [] },
      _client: new EventEmitter(),
      pathfinder: { setGoal () {}, isMoving: () => false },
      setControlState () {},
      clearControlStates () {}
    })
    const ctl: any = { aborted: false, onAbort: [], abort () { this.aborted = true } }
    const session: any = { bot, current: { ...currentSpec, ctl }, bus: new EventEmitter(), cfg: { lowHealth: 8 } }
    let executed = 0
    let currentState = waterState()
    const sys = new TacticalSystem(session, {
      observe: () => currentState,
      record () {},
      execute: async () => { executed++; return { ok: true } }
    })
    sys.attach(bot)
    try {
      sys.update(true)
      await sys.waitForRelease()
      assert.equal(ctl.aborted, false, `${currentSpec.name} in water must NOT be aborted by TacticalSystem during Drowned waterEscape`)
      assert.equal(executed, 0, `${currentSpec.name} in water must NOT be preempted by tactical Surface/Flee`)

      // Escalating to criticalAir (Level 4) MUST still preempt and rescue!
      currentState = waterState({ criticalAir: true, oxygenLevel: 3 })
      sys.update(true)
      await sys.waitForRelease()
      assert.equal(ctl.aborted, true, `criticalAir MUST override ${currentSpec.name}`)
      assert.equal(executed, 1)
    } finally {
      sys.detach()
    }
  }
})

test('W4-3: digAirPocket returns ok:false (never ok:true in 0ms) when floating at open surface with no blocks to dig', async () => {
  const bot: any = {
    oxygenLevel: 20,
    entity: { position: new Vec3(62.5, 61.2, -3.5), height: 1.8, width: 0.6, yaw: 0, pitch: 0, metadata: [] },
    inventory: { items: () => [], slots: [] },
    registry: { entitiesByName: { player: { metadataKeys: [] } } },
    blockAt: (p: Vec3) => {
      const f = p.floored()
      if (f.y <= 57) return makeBlock('stone', f)
      if (f.y <= 61) return makeBlock('water', f)
      return makeBlock('air', f)
    },
    pathfinder: { setGoal () {} },
    setControlState () {},
    clearControlStates () {},
    look: async () => {},
    lookAt: async () => {}
  }
  const ctl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
  const res = await digAirPocket(bot, ctl)
  assert.equal(res.ok, false, 'digAirPocket must NOT return ok:true when dug === 0 at open surface')
  assert.equal(res.how, 'no_diggable_pocket')
  assert.equal(res.dug, 0)
})

test('W4-3: emergencySwimToLand actively swims to nearest dry shore with forward+jump buoyancy and reaches dry footing', async () => {
  const controls: Record<string, boolean> = {}
  const worldBlock = (p: Vec3) => {
    const f = p.floored()
    // Coastal water at x <= 2 (y=61 water), dry beach at x >= 3 (y=61 sand, y>=62 air)
    if (f.x >= 3) return makeBlock(f.y <= 61 ? 'sand' : 'air', f)
    if (f.y <= 59) return makeBlock('sand', f)
    if (f.y <= 61) return makeBlock('water', f)
    return makeBlock('air', f)
  }
  const drowned: any = { id: 9, name: 'drowned', isValid: true, position: new Vec3(-2.5, 61.2, 0.5), height: 1.95, width: 0.6 }
  let ticks = 0
  const bot: any = {
    health: 14,
    food: 16,
    entity: { id: 1, position: new Vec3(0.5, 61.2, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: false, isInWater: true, metadata: [] },
    entities: { 9: drowned },
    blockAt: worldBlock,
    look: async () => {},
    setControlState: (k: string, v: boolean) => {
      controls[k] = v
      if (k === 'forward' && v) {
        ticks++
        if (ticks >= 2) {
          bot.entity.position = new Vec3(3.5, 62, 0.5)
          bot.entity.onGround = true
          bot.entity.isInWater = false
        }
      }
    }
  }
  const ctl = { aborted: false, onAbort: [] as Array<() => void>, abort () { this.aborted = true } }
  const steps: string[] = []
  const res = await emergencySwimToLand(bot, ctl, 4000, s => steps.push(s))
  assert.equal(res.ok, true, 'must reach dry land instead of failing IN_WATER in 0.1s')
  assert.ok(res.target && res.target.x >= 3, `expected target on dry beach x>=3, got ${JSON.stringify(res.target)}`)
  assert.ok(steps.length >= 1)
  assert.equal(controls.forward, false, 'must clean up forward control in finally')
  assert.equal(controls.jump, false, 'must clean up jump control in finally')
})

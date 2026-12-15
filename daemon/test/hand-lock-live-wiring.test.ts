'use strict'
// NeuroDown 2.0 Stage 2.1b — Behavioral live wiring tests for HandLock on session, eat(), and TacticalSystem.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { HAND_PRIORITY, HandLock } from '../src/tactics/hand-lock'
import type { TacticalState } from '../src/tactics/state'
import { eat } from '../src/actions/food'
import * as locks from '../src/reflex-lock'
import * as clock from '../src/game-clock'

function makeTacticalState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 12,
    food: 14,
    armor: 1,
    weapon: true,
    shield: true,
    enemies: [{ id: 17, kind: 'skeleton', distance: 8, player: false, threatening: true }],
    incomingProjectiles: 1,
    burning: false,
    hotFloor: false,
    wither: false,
    poison: false,
    hungry: true,
    lava: false,
    lavaAhead: false,
    fireResistance: false,
    explosion: false,
    blast: null,
    dangerousFall: false,
    emergencyController: false,
    waterEmergency: false,
    inWater: false,
    oxygenLevel: 20,
    waterCeilingBlocked: false,
    drowning: false,
    criticalAir: false,
    waterEscape: false,
    inWeb: false,
    inCloud: false,
    endermanExposed: false,
    piglinWitnesses: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 64,
    water: false,
    edible: true,
    canFight: true,
    contact: true,
    niche: false,
    netherHide: true,
    ghastEdge: false,
    buildCostHp: 0,
    shelter: 'BlockOff',
    digDownCostHp: 0,
    protectedEncounter: false,
    embedded: false,
    airborne: false,
    aerialCombat: false,
    flightEscape: false,
    pearlEscape: false,
    fireResistancePotion: false,
    lavaClimb: false,
    lavaEscapePending: false,
    webBoatEscape: false,
    boatLavaHop: false,
    ...overrides
  }
}

test('HAND-LIVE-1: real TacticalSystem respects session.handLock CONSUME (blocks BlockOff/Shield/Fight) while allowing L4_EMERGENCY lava preemption', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 60000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 12,
    food: 14,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const handLock = new HandLock()
  let obs: TacticalState = makeTacticalState()
  const executed: string[] = []
  const session: any = {
    bot,
    handLock,
    current: null,
    reflex: null,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }
  const sys = new TacticalSystem(session, {
    observe: () => ({ ...obs, at: clock.now() }),
    record: () => {},
    execute: async (action) => { executed.push(action.id); return { ok: true } }
  })
  sys.attach(bot)

  try {
    // 1a) Active CONSUME lease on session.handLock blocks non-L4 hand-stealing actions (Shield/BlockOff/Fight)!
    assert.equal(handLock.acquire('eat', 'consume', HAND_PRIORITY.CONSUME, 2000, clock.now()), true)
    sys.update(true)
    await new Promise(r => setImmediate(r))
    const stolenHand = executed.filter(id => ['BlockOff', 'PillarUp', 'DigDown', 'Hide', 'Fight', 'LastStand', 'Shield'].includes(id))
    assert.equal(stolenHand.length, 0, `TacticalSystem must NOT steal active CONSUME hand, got ${JSON.stringify(stolenHand)}`)

    // 1b) L4 emergency (lava immersion + water/climb) DOES preempt active CONSUME!
    obs = makeTacticalState({ lava: true, burning: true, water: true, dimension: 'minecraft:overworld' })
    timer.advanceTicks(2)
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.ok(executed.length > 0, 'L4 emergency must preempt active CONSUME hand lock')
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('HAND-LIVE-2: eat() acquires CONSUME HandLock during consumption and always releases it in finally (including on equip failure)', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 70000 })
  clock.activate(timer)
  const handLock = new HandLock()
  const seenDuringConsume: Array<string | null> = []

  const steak = { name: 'cooked_beef', count: 3, type: 1 }
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    food: 12,
    health: 16,
    heldItem: { name: 'iron_sword', count: 1, type: 2 },
    inventory: {
      slots: new Array(46).fill(null),
      items: () => [steak, { name: 'iron_sword', count: 1, type: 2 }],
      emptySlotCount: () => 20
    },
    async equip (item: any) {
      bot.heldItem = item
      seenDuringConsume.push(handLock.current(clock.now())?.owner ?? null)
    },
    async consume () {
      seenDuringConsume.push(handLock.current(clock.now())?.owner ?? null)
      steak.count--
      bot.food = 20
      bot.emit('health')
    },
    deactivateItem () {}
  })
  const session: any = {
    bot,
    handLock,
    mcData: { foodsByName: { cooked_beef: { foodPoints: 8, saturation: 12.8 } } },
    current: null
  }

  try {
    // Отказ в аренде не должен привести даже к первому equip.
    handLock.acquire('bucket', 'emergency', HAND_PRIORITY.L4_EMERGENCY, 2000)
    assert.equal((await eat(session, {})).ate, null)
    assert.deepEqual(seenDuringConsume, [])
    assert.equal(handLock.current()?.owner, 'bucket')
    handLock.release('bucket')

    const res = await eat(session, {})
    assert.equal(res.ate, 'cooked_beef')
    assert.ok(seenDuringConsume.includes('eat'), 'eat() must hold CONSUME HandLock while equipping and consuming')
    assert.equal(handLock.current(clock.now()), null, 'eat() must release HandLock after finishing')

    // Error path: equip throws -> HandLock must STILL be released in finally!
    bot.food = 10
    // Отложенный equip теряет аренду. Он не должен начать consume,
    // вернуть старый предмет или снять новую аренду с тем же именем.
    const calls: string[] = []
    bot.equip = async (item: any) => {
      calls.push(item.name)
      bot.heldItem = item
      handLock.clear()
      handLock.claim('eat', 'consume', HAND_PRIORITY.CONSUME, 2000)
    }
    assert.equal((await eat(session, {})).ate, null)
    assert.deepEqual(calls, ['cooked_beef'])
    assert.equal(handLock.current()?.owner, 'eat')
    handLock.clear()
    bot.equip = async () => {
      seenDuringConsume.push(handLock.current(clock.now())?.owner ?? null)
      throw new Error('equip_boom')
    }
    const errRes = await eat(session, {})
    assert.equal(errRes.ate, null)
    assert.equal(handLock.current(clock.now()), null, 'eat() must release HandLock even when equip throws')
  } finally {
    timer.dispose()
    clock.activate(null)
  }
})

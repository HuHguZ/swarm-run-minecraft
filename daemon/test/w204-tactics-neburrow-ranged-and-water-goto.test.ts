'use strict'
// Wave 204 offline behavioral TacticalSystem simulator for:
// 1) w203-l25/slot-4 (hp 17->0 in ne_burrow with 3 gold blocks) & w203-l3/slot-3 (hp 13->0 in ne_burrow):
//    when !state.cover and real incoming enemy damage (recentHit, incl. piglin crossbows >3.5 bl.) lands at hp<=12,
//    commandedEscape() and real TacticalSystem yield ne_burrow / shelter(box) immediately;
//    controls: covered shelter (cover:true), hp>12, or no recentHit stay protected;
// 2) w203-l3/slot-1@12.7m (Drowned at y=19): short underwater emergency goto (timeoutSeconds<=15) during
//    inWater && (criticalAir || waterEmergency || oxygenLevel<18) is protected from tactical preemption,
//    while yielding to L4 lava/explosion/embedded and NOT protecting long goto or full-oxygen swimming.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { commandedEscape } from '../src/tactics/minecraft/observe'
import type { TacticalState } from '../src/tactics/state'
import * as locks from '../src/reflex-lock'
import * as clock from '../src/game-clock'

function makeState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 11,
    food: 18,
    armor: 1,
    weapon: true,
    shield: true,
    enemies: [{ id: 31, kind: 'piglin', distance: 9, player: false, threatening: true }],
    incomingProjectiles: 1,
    burning: false,
    hotFloor: false,
    wither: false,
    poison: false,
    hungry: false,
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
    blocks: 160,
    water: false,
    edible: true,
    canFight: false,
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

function makeCtl () {
  const ctl: any = {
    aborted: false,
    onAbort: [] as Array<() => void>,
    interruptedBy: null,
    abort () {
      if (ctl.aborted) return
      ctl.aborted = true
      for (const fn of ctl.onAbort) fn()
    }
  }
  return ctl
}

test('W204-1: unsealed ne_burrow and shelter(box) yield to TacticalSystem on recentHit (incl. piglin crossbow >3.5 bl) at hp<=12, keeping covered/hp>12/no-hit controls', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 10000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 11,
    food: 18,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(40.5, 65, 12.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  let obs: TacticalState = makeState()
  const tacticalActions: string[] = []
  const session: any = {
    bot,
    current: null,
    reflex: null,
    autopilot: { lastHurt: { at: clock.now() - 400, dimension: 'minecraft:the_nether', byMob: true, sourceId: 31, type: 'arrow' } },
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }
  const sys = new TacticalSystem(session, {
    observe: () => ({ ...obs, at: clock.now() }),
    record: () => {},
    execute: async (action) => { tacticalActions.push(action.id); return { ok: true } }
  })
  sys.attach(bot)

  try {
    // 1a) Exact w203-l25/s4 & l3/s3: unsealed ne_burrow under piglin crossbow hit (>3.5 bl) at hp=11 -> MUST yield & engage tactical!
    const burrowCtl = makeCtl()
    session.current = { name: 'ne_burrow', ctl: burrowCtl, params: {} }
    assert.equal(commandedEscape(session, obs), false, 'unsealed ne_burrow at hp<=12 with recent enemy arrow hit must yield')
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.ok(tacticalActions.length > 0, 'TacticalSystem must take control when unsealed ne_burrow takes arrow hits at hp=11')
    assert.equal(burrowCtl.aborted, true, 'TacticalSystem must interrupt unsealed ne_burrow after taking control at hp=11')

    // At hp=6 (L3), TacticalSystem immediately aborts the failing unsealed ne_burrow too
    const burrowLowCtl = makeCtl()
    session.current = { name: 'ne_burrow', ctl: burrowLowCtl, params: {} }
    obs = makeState({ health: 6 })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(burrowLowCtl.aborted, true, 'TacticalSystem must abort unsealed ne_burrow taking arrow hits at hp=6 (L3)')

    // 1b) Unsealed shelter(box) taking recent arrow hit at hp=11 -> MUST yield too!
    const boxCtl = makeCtl()
    session.current = { name: 'shelter', ctl: boxCtl, params: { mode: 'box' } }
    assert.equal(commandedEscape(session, obs), false, 'unsealed shelter(box) at hp<=12 with recent enemy arrow hit must yield')

    // 1c) Controls: covered (cover:true), healthy (hp=16 > 12), or stale/no hit -> MUST stay protected!
    assert.equal(commandedEscape(session, makeState({ cover: true, health: 11 })), true, 'covered shelter must stay protected')
    assert.equal(commandedEscape(session, makeState({ cover: false, health: 16 })), true, 'hp>12 must let ne_burrow/box finish sealing')
    session.autopilot.lastHurt = { at: clock.now() - 5000, dimension: 'minecraft:the_nether', byMob: true, sourceId: 31, type: 'arrow' }
    assert.equal(commandedEscape(session, makeState({ cover: false, health: 10 })), true, 'stale hit (>2.5s) must keep shelter protected')
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W204-2: w203-l3/slot-1@12.7m TacticalSystem protects short underwater emergency goto (timeoutSeconds<=15) at low air/waterEmergency while yielding to L4 hazards and long/full-air goto', () => {
  const timer = new clock.GameClock({ manual: true, epoch: 20000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 18,
    food: 18,
    oxygenLevel: 10,
    game: { dimension: 'minecraft:overworld' },
    entity: { id: 1, position: new Vec3(64.5, 19, -64.5), velocity: new Vec3(0, 0, 0), onGround: false, isInLava: false, isInWater: true },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  let obs: TacticalState = makeState({
    dimension: 'minecraft:overworld',
    health: 18,
    inWater: true,
    oxygenLevel: 10,
    waterEmergency: true,
    criticalAir: true,
    drowning: true,
    enemies: [{ id: 42, kind: 'drowned', distance: 5, player: false, threatening: true }],
    incomingProjectiles: 0,
    netherHide: false
  })
  const session: any = {
    bot,
    current: null,
    reflex: null,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }
  const sys = new TacticalSystem(session, {
    observe: () => ({ ...obs, at: clock.now() }),
    record: () => {},
    execute: async () => ({ ok: true })
  })
  sys.attach(bot)

  try {
    // 2a) Exact w203-l3/s1: short underwater goto(timeoutSeconds:12) to dry ledge -> MUST NOT be preempted!
    const shortWaterCtl = makeCtl()
    session.current = { name: 'goto', ctl: shortWaterCtl, params: { x: 67, y: 20, z: -62, range: 1, timeoutSeconds: 12 } }
    assert.equal(commandedEscape(session, obs), true, 'short underwater emergency goto (<=15s) at low air must be protected')
    sys.update(true)
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(shortWaterCtl.aborted, false, 'TacticalSystem must NOT preempt short underwater goto to dry ledge')

    // 2b) Control A: long goto (timeoutSeconds:45) MUST still be preempted
    const longWaterCtl = makeCtl()
    session.current = { name: 'goto', ctl: longWaterCtl, params: { x: 90, y: 20, z: -62, range: 2, timeoutSeconds: 45 } }
    assert.equal(commandedEscape(session, obs), false, 'long goto (>15s) underwater must still be preempted')
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(longWaterCtl.aborted, true)

    // 2c) Control B: full-oxygen swimming without criticalAir/waterEmergency -> NOT protected
    session.current = { name: 'goto', ctl: makeCtl(), params: { x: 67, y: 20, z: -62, timeoutSeconds: 12 } }
    assert.equal(commandedEscape(session, makeState({
      dimension: 'minecraft:overworld', inWater: true, oxygenLevel: 20, criticalAir: false, waterEmergency: false, drowning: false
    })), false)

    // 2d) Control C: L4 lava/explosion/embedded MUST still override short underwater goto
    assert.equal(commandedEscape(session, { ...obs, lava: true }), false)
    assert.equal(commandedEscape(session, { ...obs, explosion: true }), false)
    assert.equal(commandedEscape(session, { ...obs, embedded: true }), false)
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

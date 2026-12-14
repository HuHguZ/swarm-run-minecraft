'use strict'
// Wave 206 offline behavioral TacticalSystem simulator for:
// w205-l3/slot-3@12.6m (y=17, Skeleton, hp=2, shelter(enter) aborted by TACTICAL) and
// w205-l3/slot-4@16.6m (y=22, Skeleton, hp=9->5, refuge aborted by TACTICAL in 0.1s):
// 1) In Overworld caves (y<55) against ranged skeletons (>3.5 bl), commandedEscape() and real TacticalSystem
//    protect refuge, shelter(enter), and shelter(box) (ignoring a pre-start arrow on tick 0), and release any stale
//    competing tactical lock held in the gap before the shelter starts;
// 2) Controls: L4 hazards (lava/explosion/embedded/criticalAir/waterEmergency/dangerousFall), burning, endermanExposed,
//    close melee (<=3.5 bl while unsealed), post-start arrow during unsealed shelter(box), surface (y>=55), and Nether
//    still yield immediately.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { commandedEscape } from '../src/tactics/minecraft/observe'
import type { TacticalState } from '../src/tactics/state'
import * as locks from '../src/reflex-lock'
import * as clock from '../src/game-clock'

function makeCaveSkeletonState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:overworld',
    at: clock.now(),
    health: 5,
    food: 14,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [{ id: 51, kind: 'skeleton', distance: 8, player: false, threatening: true }],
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
    blocks: 64,
    water: false,
    edible: false,
    canFight: false,
    contact: true,
    niche: false,
    netherHide: false,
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

test('W206-1: Overworld cave (y=17..22) refuge, shelter(enter), and shelter(box) stay protected against ranged Skeleton and release stale competing lock', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 40000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 5,
    food: 14,
    game: { dimension: 'minecraft:overworld' },
    entity: { id: 1, position: new Vec3(241.5, 22, -65.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  let obs: TacticalState = makeCaveSkeletonState({ health: 5 })
  const session: any = {
    bot,
    current: null,
    reflex: null,
    autopilot: { lastHurt: { at: clock.now() - 300, dimension: 'minecraft:overworld', byMob: true, sourceId: 51, type: 'arrow' } },
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }
  let releaseStale: (() => void) | null = null
  const sys = new TacticalSystem(session, {
    observe: () => ({ ...obs, at: clock.now() }),
    record: () => {},
    execute: async (_action, ctl) => new Promise(resolve => {
      ctl.onAbort.push(() => resolve({ cancelled: true }))
      releaseStale = () => resolve({ ok: true })
    })
  })
  sys.attach(bot)

  try {
    // Precondition: stale competing tactical lock grabbed in the gap before refuge starts
    sys.update(true)
    assert.ok(locks.owner(session), 'precondition: stale tactical episode holds lock in gap')

    // 1a) Exact w205-l3/slot-4@16.6m: cave refuge at hp=5 (even before _refugeActive is set) -> protected & clears stale lock!
    const refugeCtl = makeCtl()
    session.current = { name: 'refuge', ctl: refugeCtl, params: { minHp: 16, maxSeconds: 120 } }
    assert.equal(commandedEscape(session, obs), true, 'cave refuge against ranged skeleton at hp=5 must be protected')
    timer.advanceTicks(4)
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.equal(locks.owner(session), null, 'TacticalSystem must release stale lock when cave refuge starts')
    assert.equal(refugeCtl.aborted, false, 'TacticalSystem must NOT abort cave refuge under skeleton arrows at hp=5')

    // 1b) Exact w205-l3/slot-3@12.6m: cave shelter(enter) at y=17, hp=2 -> protected!
    bot.entity.position = new Vec3(144.5, 17, -73.5)
    obs = makeCaveSkeletonState({ health: 2 })
    const enterCtl = makeCtl()
    session.current = { name: 'shelter', ctl: enterCtl, params: { mode: 'enter', depth: 2 } }
    assert.equal(commandedEscape(session, obs), true, 'cave shelter(enter) against ranged skeleton at hp=2 must be protected')
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(enterCtl.aborted, false, 'TacticalSystem must NOT abort cave shelter(enter) under skeleton arrows at hp=2')

    // 1c) Cave shelter(box) started right after a pre-start skeleton arrow -> protected on tick 0,
    //     but a NEW arrow landing AFTER shelter(box) started still yields!
    const boxCtl = makeCtl()
    session.current = { name: 'shelter', ctl: boxCtl, params: { mode: 'box' } }
    obs = makeCaveSkeletonState({ health: 5 })
    assert.equal(commandedEscape(session, obs), true, 'pre-start skeleton arrow must NOT abort cave shelter(box) on tick 0')
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(boxCtl.aborted, false, 'TacticalSystem must let cave shelter(box) finish sealing after pre-start arrow')

    // Now a fresh arrow hits AFTER box started -> yields!
    session.autopilot.lastHurt = { at: clock.now(), dimension: 'minecraft:overworld', byMob: true, sourceId: 51, type: 'arrow' }
    obs = makeCaveSkeletonState({ health: 3 })
    assert.equal(commandedEscape(session, obs), false, 'post-start arrow hitting unsealed cave shelter(box) at hp<=12 must still yield')
  } finally {
    if (releaseStale) releaseStale()
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W206-2: controls — L4 hazards, burning, close melee <=3.5 bl, surface (y>=55), and Nether still preempt refuge and shelter(enter)', () => {
  const timer = new clock.GameClock({ manual: true, epoch: 50000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 5,
    food: 14,
    game: { dimension: 'minecraft:overworld' },
    entity: { id: 1, position: new Vec3(241.5, 22, -65.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const session: any = {
    bot,
    current: { name: 'refuge', ctl: makeCtl(), params: { minHp: 16 } },
    reflex: null,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    replanRevision: 0
  }

  try {
    // Cave hazards MUST yield refuge
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ lava: true })), false)
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ explosion: true })), false)
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ embedded: true })), false)
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ criticalAir: true })), false)
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ waterEmergency: true })), false)
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ burning: true })), false)
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ endermanExposed: true })), false)
    assert.equal(commandedEscape(session, makeCaveSkeletonState({
      enemies: [{ id: 52, kind: 'zombie', distance: 2.5, player: false, threatening: true }]
    })), false, 'close melee <=3.5 bl while unsealed must yield cave refuge')

    // Surface Overworld (y>=55) and Nether must NOT protect shelter(enter)
    session.current = { name: 'shelter', ctl: makeCtl(), params: { mode: 'enter', depth: 2 } }
    bot.entity.position = new Vec3(241.5, 70, -65.5)
    assert.equal(commandedEscape(session, makeCaveSkeletonState()), false, 'surface y=70 shelter(enter) must NOT be protected')
    bot.entity.position = new Vec3(241.5, 22, -65.5)
    bot.game.dimension = 'minecraft:the_nether'
    assert.equal(commandedEscape(session, makeCaveSkeletonState({ dimension: 'minecraft:the_nether' })), false, 'Nether shelter(enter) must NOT be protected')
  } finally {
    timer.dispose()
    clock.activate(null)
  }
})

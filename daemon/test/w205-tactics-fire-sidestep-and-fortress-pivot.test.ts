'use strict'
// Wave 205 offline behavioral simulator for:
// 1) w204-l3/slot-1@106.4m (hp=1 burning right after climbing out of lava at (35,56,-156) with lavaAhead=true):
//    commandedEscape() and real TacticalSystem protect short fire/hotFloor sidestep goto (<=8 bl, maxFallHp:0,
//    descent:false, timeoutSeconds<=10) even when lavaAhead=true, cancel any stale competing tactical episode holding
//    the reflex lock before goto started, and still yield to actual lava immersion, explosion, embedded, or close melee;
// 2) w204-l3/slot-4@148m (2x FR + 2 pearls near bastion after 354s fortress search):
//    strategy-bridge FindFortress caps post-search bastion-exit nether_tunnel to remaining routeDeadline (or skips it
//    and returns INTERRUPTED when <25s remain) so FindFortress never times out with CANCELLED into HuntEndermen.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { commandedEscape } from '../src/tactics/minecraft/observe'
import type { TacticalState } from '../src/tactics/state'
import * as locks from '../src/reflex-lock'
import * as clock from '../src/game-clock'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function makeLavaEdgeFireState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 1,
    food: 11,
    armor: 1,
    weapon: true,
    shield: false,
    enemies: [],
    incomingProjectiles: 0,
    burning: true,
    hotFloor: false,
    wither: false,
    poison: false,
    hungry: false,
    lava: false,
    lavaAhead: true,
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
    blocks: 202,
    water: false,
    edible: false,
    canFight: false,
    contact: false,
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

function loadBridge (state: any, handle: (method: string, params: any) => any, initScript = '') {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${initScript}
    module.exports = {
      calls: testCalls,
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W205-1: w204-l3/slot-1@106.4m TacticalSystem protects short fire/hotFloor sidestep goto with lavaAhead=true and cancels stale competing tactical lock', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 30000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 1,
    food: 11,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(35.5, 56, -156.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  let obs: TacticalState = makeLavaEdgeFireState()
  const session: any = {
    bot,
    current: null,
    reflex: null,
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
    // First, in the gap before goto starts (session.current=null), TacticalSystem takes a competing lock on burning+lavaAhead at hp=1
    sys.update(true)
    assert.ok(locks.owner(session), 'precondition: stale competing tactical episode holds reflex lock in the gap')

    // Now w204-l3/slot-1 exact 3-bl emergency step starts: must stay protected AND clear stale competing lock!
    const step3Ctl = makeCtl()
    session.current = {
      name: 'goto',
      ctl: step3Ctl,
      params: { x: 38, y: 56, z: -156, range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 8 }
    }
    assert.equal(commandedEscape(session, obs), true, '3-bl burning sidestep goto must be protected even when lavaAhead=true')
    assert.equal(commandedEscape(session, makeLavaEdgeFireState({ burning: false, hotFloor: true })), true, '3-bl hotFloor sidestep goto must also be protected')

    timer.advanceTicks(4)
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.equal(locks.owner(session), null, 'TacticalSystem must release stale competing lock when protected short fire goto starts')
    assert.equal(step3Ctl.aborted, false, 'TacticalSystem must NOT abort 3-bl fire sidestep goto at hp=1 with lavaAhead=true')

    // Controls: actual lava immersion, explosion, embedded, close melee <=3.5 bl, and descent:true STILL yield!
    assert.equal(commandedEscape(session, makeLavaEdgeFireState({ lava: true })), false)
    assert.equal(commandedEscape(session, makeLavaEdgeFireState({ explosion: true })), false)
    assert.equal(commandedEscape(session, makeLavaEdgeFireState({ embedded: true })), false)
    assert.equal(commandedEscape(session, makeLavaEdgeFireState({
      enemies: [{ id: 19, kind: 'piglin_brute', distance: 2.5, player: false, threatening: true }]
    })), false)
    session.current = {
      name: 'goto',
      ctl: makeCtl(),
      params: { x: 38, y: 56, z: -156, range: 1, descent: true, maxFallHp: 0, timeoutSeconds: 8 }
    }
    assert.equal(commandedEscape(session, obs), false, 'descent:true goto must NOT be protected')
  } finally {
    if (releaseStale) releaseStale()
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W205-2: w204-l3/slot-4@148m FindFortress caps post-search bastion-exit nether_tunnel to routeDeadline or skips when <25s remain', async () => {
  // 2a) Tight deadline (5s remaining after 354s fortress search) -> skip 90s nether_tunnel and return INTERRUPTED cleanly!
  const stTight: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, ender_pearl: 2, potion: 1, netherrack: 200 })
  delete stTight.inventory.ender_eye
  delete stTight.inventory.blaze_rod
  stTight.dimension = 'the_nether'
  stTight.pos = { x: 153, y: 69, z: 49 }
  stTight.potions = { fire_resistance: 2 }

  const bridgeTight = loadBridge(stTight, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:39:00Z', places: {}, deaths: [] } }
    return { ok: true }
  }, `
    known.bastion = { x: 136, y: 69, z: 16, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    known.fortress = null;
    const nStage = STAGES.find(entry => entry.name === 'nether');
    nStage.run = async () => {
      // Simulate fortress(354s) consuming almost all FindFortress budget (only 5s left)
      setRouteDeadline(gameClock.now() + 5000);
    };
  `)

  const resTight = await bridgeTight.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(resTight.outcome, 'INTERRUPTED', 'FindFortress near bastion with 2x FR and 5s left must return INTERRUPTED, not time out')
  const tightTunnels = bridgeTight.calls.filter(c => c.method === 'nether_tunnel')
  assert.equal(tightTunnels.length, 0, 'must NOT start 90s nether_tunnel when <25s remain on routeDeadline')

  // 2b) Positive control: 50s remaining on routeDeadline -> starts nether_tunnel capped to <=42s (leftMs - 8s)!
  const stRoom: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, ender_pearl: 2, potion: 1, netherrack: 200 })
  delete stRoom.inventory.ender_eye
  delete stRoom.inventory.blaze_rod
  stRoom.dimension = 'the_nether'
  stRoom.pos = { x: 153, y: 69, z: 49 }
  stRoom.potions = { fire_resistance: 2 }

  const bridgeRoom = loadBridge(stRoom, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:39:00Z', places: {}, deaths: [] } }
    return { ok: true }
  }, `
    known.bastion = { x: 136, y: 69, z: 16, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    known.fortress = null;
    const nStage = STAGES.find(entry => entry.name === 'nether');
    nStage.run = async () => {
      setRouteDeadline(gameClock.now() + 50000);
    };
  `)

  const resRoom = await bridgeRoom.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(resRoom.outcome, 'INTERRUPTED')
  const roomTunnels = bridgeRoom.calls.filter(c => c.method === 'nether_tunnel')
  assert.equal(roomTunnels.length, 1, 'with 50s remaining on routeDeadline, must still run bastion-exit nether_tunnel')
  assert.ok(roomTunnels[0].params.timeoutSeconds >= 15 && roomTunnels[0].params.timeoutSeconds <= 42,
    `nether_tunnel timeoutSeconds must be capped to remaining budget (<=42s), got ${roomTunnels[0].params.timeoutSeconds}`)
})

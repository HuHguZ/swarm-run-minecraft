'use strict'
// Wave 203 offline behavioral E2E simulator for:
// 1) Exact w202-l25/slot-3@7..61m & w202-l3/slot-3@51m replay (real strategy-bridge.ts via campaignVm):
//    when stageRun('bastion')(true) throws on bastionSearchPausedUntil (or hits TACTICAL after pause) while
//    known.fortress is already known and blaze rods are still needed, strategy-bridge catches it and ALWAYS sets
//    bastionSearchWithFortressDeferUntil (6 min) + bastions_exhausted=true, bastion=false so GetBlazeRods runs
//    immediately instead of a 50-min FindBastions <-> HuntEndermen ping-pong;
// 2) Exact w202-l25/slot-1@9.4m replay (real TacticalSystem + commandedEscape()):
//    short emergency fire-sidestep goto(maxFallHp:0, descent:false, timeoutSeconds<=10, dist<=8 bl) under dry fire
//    is NOT aborted at 0 blocks moved, while long goto, lava, explosion, embedded, close melee (<=3.5 bl), and
//    unsafe descent:true ARE all still preempted.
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

function loadBridge (state: any, handle: (method: string, params: any) => any, opts: { initScript?: string } = {}) {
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
    ${opts.initScript || ''}
    module.exports = {
      calls: testCalls,
      known,
      observe: () => intelligence.environment.observe(),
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

function makeDryFireState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 3,
    food: 20,
    armor: 1,
    weapon: true,
    shield: true,
    enemies: [],
    incomingProjectiles: 0,
    burning: true,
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
    blocks: 200,
    water: false,
    edible: true,
    canFight: false,
    contact: false,
    niche: false,
    netherHide: false,
    ghastEdge: false,
    buildCostHp: 0,
    shelter: undefined,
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

test('W203-1: w202-l25/slot-3 FindBastions throwing on bastionSearchPausedUntil (or TACTICAL after pause) with known fortress ALWAYS defers bastion search so GetBlazeRods runs', async () => {
  // 1a) stageRun('bastion')(true) throws pause error (exact w202-l25/slot-3 L21 bug!)
  const stA: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, cooked_mutton: 8 })
  delete stA.inventory.ender_eye
  delete stA.inventory.ender_pearl
  delete stA.inventory.blaze_rod
  stA.armor = { feet: 'golden_boots' }
  stA.dimension = 'the_nether'
  stA.pos = { x: -20, y: 63, z: 9 }

  const bridgeA = loadBridge(stA, (method) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T10:19:00Z',
          places: { 'крепость Ада': { x: 57, y: 74, z: 25, dimension: 'the_nether' } },
          deaths: []
        }
      }
    }
    return { ok: true }
  }, {
    initScript: `
      known.fortress = { x: 57, y: 74, z: 25, dimension: 'the_nether' };
      const bStage = STAGES.find(entry => entry.name === 'bastion');
      bStage.run = async () => { throw new Error('поиск бастиона: 1× сухой проход (350 с) при известной крепости — пауза 6 мин'); };
    `
  })

  await bridgeA.observe()
  const rA = await bridgeA.runStrategy('FindBastions', 'findBastions', {})
  assert.equal(rA.outcome, 'FAILURE')
  const obsA = await bridgeA.observe()
  assert.equal(obsA.facts.bastions_exhausted?.value, true, 'thrown bastionSearchPausedUntil MUST set bastions_exhausted=true')
  assert.equal(obsA.facts.bastion?.value, false, 'thrown bastionSearchPausedUntil MUST set bastion=false')

  // 1b) stageRun('bastion')(true) throws STRATEGY_INTERRUPTED with pause message (w202-l25/s3 L141 / l3/s3 L461)
  const stB: any = ready({ stone_pickaxe: 2, iron_pickaxe: 1, iron_sword: 1, cooked_mutton: 8 })
  delete stB.inventory.ender_eye
  delete stB.inventory.ender_pearl
  delete stB.inventory.blaze_rod
  stB.armor = { feet: 'golden_boots' }
  stB.dimension = 'the_nether'
  stB.pos = { x: 113, y: 53, z: 16 }

  const bridgeB = loadBridge(stB, (method) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T10:19:42Z',
          places: { 'крепость Ада': { x: 57, y: 74, z: 25, dimension: 'the_nether' } },
          deaths: []
        }
      }
    }
    return { ok: true }
  }, {
    initScript: `
      known.fortress = { x: 57, y: 74, z: 25, dimension: 'the_nether' };
      const bStage = STAGES.find(entry => entry.name === 'bastion');
      bStage.run = async () => {
        setStrategyInterrupted(true);
        const e = new Error('поиск бастиона: при известной крепости пауза 6 мин');
        e.strategyInterrupted = true;
        throw e;
      };
    `
  })

  await bridgeB.observe()
  const rB = await bridgeB.runStrategy('FindBastions', 'findBastions', {})
  assert.equal(rB.outcome, 'FAILURE')
  const obsB = await bridgeB.observe()
  assert.equal(obsB.facts.bastions_exhausted?.value, true, 'TACTICAL+pause with known fortress MUST defer bastion search')
  assert.equal(obsB.facts.bastion?.value, false)

  // 1c) Control: without known.fortress, error propagates as FAILURE without marking bastions_exhausted=true
  const stC: any = ready({ stone_pickaxe: 2, iron_sword: 1 })
  delete stC.inventory.ender_eye
  delete stC.inventory.ender_pearl
  delete stC.inventory.blaze_rod
  stC.dimension = 'the_nether'
  stC.pos = { x: 0, y: 63, z: 0 }

  const bridgeC = loadBridge(stC, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T10:19:00Z', places: {}, deaths: [] } }
    return { ok: true }
  }, {
    initScript: `
      known.fortress = null;
      const bStage = STAGES.find(entry => entry.name === 'bastion');
      bStage.run = async () => { throw new Error('временный сбой'); };
    `
  })

  await bridgeC.observe()
  const rC = await bridgeC.runStrategy('FindBastions', 'findBastions', {})
  assert.equal(rC.outcome, 'FAILURE')
  const obsC = await bridgeC.observe()
  assert.equal(obsC.facts.bastions_exhausted?.value, false, 'without known.fortress must NOT mark bastions_exhausted')
})

test('W203-2: w202-l25/slot-1@9.4m TacticalSystem protects short dry-fire sidestep goto (<=8 bl, maxFallHp:0, descent:false, <=10s) while preempting long/lava/melee/unsafe goto', () => {
  const timer = new clock.GameClock({ manual: true, epoch: 7000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 3,
    food: 20,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(-33.5, 59, -68.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  let obs: TacticalState = makeDryFireState()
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
    // 2a) Exact w202-l25/slot-1 L225 & L229: 5-bl and 3-bl emergency sidesteps off burning cell -> MUST NOT be preempted!
    const step5Ctl = makeCtl()
    session.current = { name: 'goto', ctl: step5Ctl, params: { x: -38, y: 59, z: -68, range: 2, descent: false, maxFallHp: 0, timeoutSeconds: 10 } }
    assert.equal(commandedEscape(session, obs), true, '5-bl dry-fire sidestep goto must be protected')
    sys.update(true)
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(step5Ctl.aborted, false, 'TacticalSystem must NOT abort 5-bl dry-fire sidestep goto at 0 bl moved')

    const step3Ctl = makeCtl()
    session.current = { name: 'goto', ctl: step3Ctl, params: { x: -33, y: 60, z: -71, range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 8 } }
    assert.equal(commandedEscape(session, obs), true, '3-bl dry-fire sidestep goto must be protected')
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(step3Ctl.aborted, false, 'TacticalSystem must NOT abort 3-bl dry-fire sidestep goto')

    // 2b) Control A: long-range goto (30 bl / 45s) MUST still be preempted
    const longCtl = makeCtl()
    session.current = { name: 'goto', ctl: longCtl, params: { x: -63, y: 59, z: -68, range: 4, descent: false, maxFallHp: 0, timeoutSeconds: 45 } }
    assert.equal(commandedEscape(session, obs), false, 'long-range goto must NOT be protected')
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(longCtl.aborted, true)

    // 2c) Control B: unsafe descent:true goto MUST still be preempted
    const descCtl = makeCtl()
    session.current = { name: 'goto', ctl: descCtl, params: { x: -36, y: 59, z: -68, range: 1, descent: true, maxFallHp: 0, timeoutSeconds: 8 } }
    assert.equal(commandedEscape(session, obs), false, 'descent:true goto must NOT be protected')

    // 2d) Control C: short goto in lava, explosion, embedded, or close melee <=3.5 bl MUST yield!
    session.current = { name: 'goto', ctl: makeCtl(), params: { x: -36, y: 59, z: -68, range: 1, descent: false, maxFallHp: 0, timeoutSeconds: 8 } }
    assert.equal(commandedEscape(session, makeDryFireState({ lava: true })), false)
    assert.equal(commandedEscape(session, makeDryFireState({ explosion: true })), false)
    assert.equal(commandedEscape(session, makeDryFireState({ embedded: true })), false)
    assert.equal(commandedEscape(session, makeDryFireState({
      enemies: [{ id: 9, kind: 'piglin_brute', distance: 2.5, player: false, threatening: true }]
    })), false)
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

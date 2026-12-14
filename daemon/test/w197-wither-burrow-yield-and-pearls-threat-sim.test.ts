'use strict'
// Wave 197 offline behavioral E2E simulator for:
// 1) w196-l3/slot-1@36m (Wither Skeleton hitting inside unsealed ne_burrow hp 15->7->0):
//    commandedEscape() and real TacticalSystem yield ne_burrow when !cover and a close melee attacker (<=3.5 bl)
//    hits at hp<=10 or under Wither effect, while preserving W192 dry ne_burrow protection when covered or foe >3.5 bl;
// 2) w196-l3/slot-1@35m (stagePearls launching open 96-bl explore(warped_nylium) directly from a fortress into Wither Skeleton):
//    stagePearls checks perceive(entities, 24) before open explore: retreats away from visible wither_skeleton/blaze/piglin_brute
//    via closed nether_tunnel (with pickaxe), refuses open explore if threat remains or pickless, and proceeds once clear.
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

function makeBurrowState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 8,
    food: 13,
    armor: 1,
    weapon: true,
    shield: true,
    enemies: [{ id: 21, kind: 'wither_skeleton', distance: 2.5, player: false, threatening: true }],
    incomingProjectiles: 0,
    burning: false,
    hotFloor: false,
    wither: true,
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
    canFight: true,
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

function loadStageBridge (state: any, handle: (method: string, params: any) => any, opts: { pickLeft?: number; initScript?: string } = {}) {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    if (method === 'situation') {
      return {
        status: 'done',
        state,
        detail: { foes: 0, surface: false, timeOfDay: 14000, pickLeft: opts.pickLeft ?? 250, work: { sealed: false } },
        events: []
      }
    }
    const detail = handle(method, params) || {}
    return detail.rpcResult || { status: 'done', state, detail, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: ${opts.pickLeft ?? 250}, work: { sealed: false } };
    ${opts.initScript || ''}
    module.exports = {
      known,
      observe: () => intelligenceObservation(),
      runPearlsStage: () => stageRun('pearls')()
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0' },
    globals: { testState: state },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return { ...ctx.module.exports, calls }
}

test('W197-1: w196-l3/slot-1@36m ne_burrow yields to TacticalSystem when unsealed under direct close melee (<=3.5 bl) at hp<=10 or Wither, keeping W192 controls', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 400000 })
  clock.activate(timer)
  const bot: any = Object.assign(new EventEmitter(), {
    health: 8,
    maxHealth: 20,
    food: 13,
    oxygenLevel: 20,
    game: { dimension: 'minecraft:the_nether', gameMode: 'survival' },
    entity: { id: 1, position: new Vec3(-71, 75, 149), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false, isInWater: false },
    inventory: { slots: [], items: () => [{ name: 'stone_sword', count: 1 }] },
    entities: { 21: { id: 21, name: 'wither_skeleton', isValid: true, position: new Vec3(-69, 75, 149) } },
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  let obs = makeBurrowState()
  const actions: string[] = []
  const session: any = { bot, current: null, reflex: null, bus: new EventEmitter(), cfg: { lowHealth: 8 }, replanRevision: 0 }
  const sys = new TacticalSystem(session, {
    observe: () => ({ ...obs, at: clock.now() }),
    record: () => {},
    execute: async (action) => { actions.push(action.id); return { ok: true } }
  })
  sys.attach(bot)
  try {
    // 1a) commandedEscape matrix
    const burrowSess = { current: { name: 'ne_burrow', ctl: { aborted: false }, params: {} }, bot }
    assert.equal(commandedEscape(burrowSess, makeBurrowState({ cover: false, wither: true, health: 14 })), false,
      'unsealed ne_burrow under Wither + close wither_skeleton@2.5 must yield')
    assert.equal(commandedEscape(burrowSess, makeBurrowState({ cover: false, wither: false, health: 8 })), false,
      'unsealed ne_burrow at hp<=10 under close melee@2.5 must yield')
    assert.equal(commandedEscape(burrowSess, makeBurrowState({ cover: true, wither: true, health: 8 })), true,
      'sealed cover=true ne_burrow must stay protected')
    assert.equal(commandedEscape(burrowSess, makeBurrowState({ cover: false, wither: false, health: 4,
      enemies: [{ id: 22, kind: 'piglin', distance: 5, player: false, threatening: true }] })), true,
      'distant foe (>3.5 bl) keeps W192 ne_burrow protection')

    // 1b) Real TacticalSystem aborts unsealed ne_burrow when wither_skeleton@2.5 hits at hp=8 + wither=true
    const burrowCtl = makeCtl()
    session.current = { name: 'ne_burrow', ctl: burrowCtl, params: { why: 'угроза в Аду' } }
    obs = makeBurrowState({ cover: false, wither: true, health: 8 })
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(burrowCtl.aborted, true, 'real TacticalSystem must abort unsealed ne_burrow under direct close wither_skeleton@2.5')
    assert.ok(actions.length >= 1, `tactics must act once unsealed ne_burrow yields; actions=${actions.join(',')}`)
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W197-2: w196-l3/slot-1@35m stagePearls retreats by closed nether_tunnel from visible wither_skeleton before open explore(warped_nylium)', async () => {
  // Case A: visible wither_skeleton persists even after tunnel -> closed nether_tunnel away, 0 open explore!
  const stA: any = ready({ iron_pickaxe: 1, stone_sword: 1, cooked_mutton: 4, netherrack: 96 })
  delete stA.inventory.ender_eye
  delete stA.inventory.ender_pearl
  stA.armor = { feet: 'golden_boots' }
  stA.dimension = 'the_nether'
  stA.pos = { x: -69, y: 74, z: 148 }

  const bridgeA = loadStageBridge(stA, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T07:13:00Z', places: {}, deaths: [] } }
    if (method === 'perceive') {
      return { entities: [{ name: 'wither_skeleton', seen: true, pos: { x: -65, y: 74, z: 148 } }] }
    }
    if (method === 'nether_tunnel') {
      stA.pos = { x: params.x, y: params.y ?? 74, z: params.z }
      return { ok: true, reached: true }
    }
    return { ok: true }
  }, { initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeA.observe()
  await assert.rejects(() => bridgeA.runPearlsStage(), /искажённого леса не нашёл/)
  const tunnelCall = bridgeA.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(tunnelCall, `must retreat from visible wither_skeleton via closed nether_tunnel; calls=${JSON.stringify(bridgeA.calls)}`)
  assert.ok(tunnelCall.params.x < -100, `tunnel must retreat AWAY from wither_skeleton at x=-65, got tx=${tunnelCall.params.x}`)
  assert.equal(
    bridgeA.calls.some((c: any) => c.method === 'explore'),
    false,
    'must NOT launch open explore(warped_nylium) while wither_skeleton remains visible after tunnel'
  )

  // Case B: after closed nether_tunnel clears the wither_skeleton, open explore proceeds cleanly!
  const stB: any = ready({ iron_pickaxe: 1, stone_sword: 1, cooked_mutton: 4, netherrack: 96 })
  delete stB.inventory.ender_eye
  delete stB.inventory.ender_pearl
  stB.armor = { feet: 'golden_boots' }
  stB.dimension = 'the_nether'
  stB.pos = { x: -69, y: 74, z: 148 }
  let tunneled = false

  const bridgeB = loadStageBridge(stB, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T07:13:00Z', places: {}, deaths: [] } }
    if (method === 'perceive') {
      return { entities: tunneled ? [] : [{ name: 'wither_skeleton', seen: true, pos: { x: -65, y: 74, z: 148 } }] }
    }
    if (method === 'nether_tunnel') {
      tunneled = true
      stB.pos = { x: params.x, y: params.y ?? 74, z: params.z }
      return { ok: true, reached: true }
    }
    if (method === 'explore') return { found: false }
    return { ok: true }
  }, { initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeB.observe()
  await assert.rejects(() => bridgeB.runPearlsStage(), /искажённого леса не нашёл/)
  const tIdx = bridgeB.calls.findIndex((c: any) => c.method === 'nether_tunnel')
  const eIdx = bridgeB.calls.findIndex((c: any) => c.method === 'explore')
  assert.ok(tIdx >= 0 && eIdx > tIdx, `after clearing wither_skeleton via tunnel, explore must proceed; tIdx=${tIdx} eIdx=${eIdx}`)

  // Case C: 0 pickaxes + visible wither_skeleton -> 0 tunnel, 0 open explore!
  const stC: any = ready({ stone_sword: 1, cooked_mutton: 4 })
  delete stC.inventory.ender_eye
  delete stC.inventory.ender_pearl
  delete stC.inventory.iron_pickaxe
  delete stC.inventory.stone_pickaxe
  stC.armor = { feet: 'golden_boots' }
  stC.dimension = 'the_nether'
  stC.pos = { x: -69, y: 74, z: 148 }

  const bridgeC = loadStageBridge(stC, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T07:13:00Z', places: {}, deaths: [] } }
    if (method === 'perceive') return { entities: [{ name: 'wither_skeleton', seen: true, pos: { x: -65, y: 74, z: 148 } }] }
    return { ok: true }
  }, { pickLeft: 0, initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeC.observe()
  await assert.rejects(() => bridgeC.runPearlsStage(), /искажённого леса не нашёл/)
  assert.equal(bridgeC.calls.some((c: any) => c.method === 'nether_tunnel'), false, '0-pick must not call nether_tunnel')
  assert.equal(bridgeC.calls.some((c: any) => c.method === 'explore'), false, '0-pick near wither_skeleton must not call open explore')
})

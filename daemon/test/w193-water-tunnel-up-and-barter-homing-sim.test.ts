'use strict'
// Wave 193 offline behavioral simulator for underwater tunnel(direction:'up') TACTICAL protection,
// bastion-perimeter homing on 'пиглинов не нашёл' far from bastion, and spawner_distance observation
// (purely behavioral, zero source-regex assertions):
// 1) Exact w192-l3/slot-3@50.3m replay (real TacticalSystem): underwater tunnel({ direction: 'up', length: 3 })
//    under criticalAir/waterEmergency/drowning/oxygen=0 MUST NOT be aborted by TACTICAL;
//    controls: underwater tunnel(down/north), dry-land tunnel(up) under explosion, and underwater tunnel(up) in lava
//    ARE all still preempted;
// 2) Real commandedEscape() matrix for tunnel(up) vs tunnel(down/north) vs dry/non-water-lethal;
// 3) Exact w192-l25/slot-4@32m replay (real strategy-bridge.ts via campaignVm): gold_ingot=27 at (210,52,22)
//    (158 bl from bastion (52,23), barterRelocateAttempt=6) -> 'пиглинов не нашёл' triggers homing relocate
//    TOWARD bastion perimeter (closer to (52,23), NOT deeper into soul_sand_valley) -> trades 27 ingots cleanly;
//    control: piglin_brute still relocates AWAY from bastion;
// 4) Exact w192-l25/slot-2@25m observation (real strategy-bridge.ts via campaignVm): emits honest spawner_distance=9
//    when standing 9 bl from known.spawner, and clears cleanly outside Nether.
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

function makeWaterState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:overworld',
    at: clock.now(),
    health: 20,
    food: 19,
    armor: 5,
    weapon: true,
    shield: false,
    enemies: [],
    incomingProjectiles: 0,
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
    waterEmergency: true,
    inWater: true,
    oxygenLevel: 0,
    waterCeilingBlocked: true,
    drowning: true,
    criticalAir: true,
    waterEscape: true,
    inWeb: false,
    inCloud: false,
    endermanExposed: false,
    piglinWitnesses: false,
    cover: false,
    portal: false,
    escapeRoute: false,
    blocks: 150,
    water: true,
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

test('W193-1: real TacticalSystem never aborts underwater tunnel(up) on criticalAir/waterEmergency (w192-l3/slot-3), while still preempting tunnel(down) and non-water lethals', () => {
  const timer = new clock.GameClock({ manual: true, epoch: 3000 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 20,
    food: 19,
    oxygenLevel: 0,
    game: { dimension: 'minecraft:overworld' },
    entity: { id: 1, position: new Vec3(192.5, 55, -284.5), velocity: new Vec3(0, 0, 0), onGround: false, isInLava: false, isInWater: true },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const tacticalActions: string[] = []
  let obs: TacticalState = makeWaterState()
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
    execute: async (action) => { tacticalActions.push(action.id); return { ok: true } }
  })
  sys.attach(bot)

  try {
    // 1a) Exact w192-l3/slot-3@50.3m: underwater tunnel(direction:'up', length:3) at oxygen=0, criticalAir=true
    const upCtl = makeCtl()
    session.current = { name: 'tunnel', ctl: upCtl, params: { direction: 'up', length: 3, timeoutSeconds: 12 } }
    sys.update(true)
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(upCtl.aborted, false, 'TacticalSystem must NEVER abort underwater tunnel(up) during criticalAir/waterEmergency')
    assert.equal(tacticalActions.length, 0)

    // 1b) Control A: underwater tunnel(direction:'down') MUST still be preempted by Surface
    const downCtl = makeCtl()
    session.current = { name: 'tunnel', ctl: downCtl, params: { direction: 'down', length: 12 } }
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(downCtl.aborted, true, 'underwater tunnel(down) MUST be preempted on criticalAir')

    // 1c) Control B: underwater tunnel(up) with L4 lava MUST still be preempted
    const lavaUpCtl = makeCtl()
    session.current = { name: 'tunnel', ctl: lavaUpCtl, params: { direction: 'up', length: 3 } }
    obs = makeWaterState({ lava: true })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(lavaUpCtl.aborted, true, 'underwater tunnel(up) MUST yield to L4 lava')

    // 1d) Control C: dry-land tunnel(up) under creeper explosion MUST be preempted
    const dryUpCtl = makeCtl()
    session.current = { name: 'tunnel', ctl: dryUpCtl, params: { direction: 'up', length: 3 } }
    obs = makeWaterState({
      inWater: false, oxygenLevel: 20, drowning: false, criticalAir: false, waterEmergency: false, waterEscape: false,
      explosion: true, blast: 'charged_creeper',
      enemies: [{ id: 2, kind: 'creeper', distance: 2.5, player: false, threatening: true }]
    })
    timer.advanceTicks(4)
    sys.update(true)
    assert.equal(dryUpCtl.aborted, true, 'dry-land tunnel(up) MUST yield to L4 explosion')
  } finally {
    locks.cancel(session)
    sys.detach()
    timer.dispose()
    clock.activate(null)
  }
})

test('W193-2: commandedEscape() protects underwater/low-air tunnel(up) and rejects tunnel(down/north), dry-land, and non-water lethals', () => {
  const mk = (dir: string) => ({ current: { name: 'tunnel', ctl: { aborted: false }, params: { direction: dir } }, bot: { entity: {} } })
  const wet = makeWaterState()
  const lowAir = makeWaterState({ inWater: false, drowning: false, criticalAir: false, waterEmergency: false, oxygenLevel: 12 })
  const dry = makeWaterState({ inWater: false, drowning: false, criticalAir: false, waterEmergency: false, waterEscape: false, oxygenLevel: 20 })

  assert.equal(commandedEscape(mk('up'), wet), true)
  assert.equal(commandedEscape(mk('up'), lowAir), true)
  assert.equal(commandedEscape(mk('down'), wet), false)
  assert.equal(commandedEscape(mk('north'), wet), false)
  assert.equal(commandedEscape(mk('up'), dry), false)
  assert.equal(commandedEscape(mk('up'), makeWaterState({ lava: true })), false)
  assert.equal(commandedEscape(mk('up'), makeWaterState({ explosion: true })), false)
  assert.equal(commandedEscape(mk('up'), makeWaterState({ embedded: true })), false)
})

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any,
  initScript = ''
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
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
      known,
      calls: testCalls,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_BARTER_SEEK: '1', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W193-3: w192-l25/slot-4@32m (gold=27 at 158 bl from bastion, barterRelocateAttempt=6) homes TOWARD bastion perimeter on пиглинов не нашёл and drains 27 ingots; piglin_brute still relocates AWAY', async () => {
  // 3a) Far in soul_sand_valley (210,52,22), bastion at (52,64,23) -> 158 bl away, outward attempts already exhausted (6)
  const stFar: any = ready({
    gold_ingot: 27,
    stone_pickaxe: 2,
    iron_pickaxe: 1,
    iron_sword: 1,
    golden_boots: 1,
    cooked_mutton: 4
  })
  delete stFar.inventory.ender_eye
  delete stFar.inventory.ender_pearl
  stFar.dimension = 'the_nether'
  stFar.pos = { x: 210, y: 52, z: 22 }
  stFar.health = 20
  stFar.food = 18

  const bridgeFar = loadBridge(stFar, (method, params) => {
    if (method === 'recall') {
      return { state: { updatedAt: '2026-12-14T04:52:46Z', places: { 'бастион (ад)': { x: 52, y: 64, z: 23, dimension: 'the_nether' } }, deaths: [] } }
    }
    if (method === 'nether_tunnel') {
      stFar.pos = { x: params.x, y: params.y ?? stFar.pos.y, z: params.z }
      return { ok: true }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      const dToB = Math.hypot(stFar.pos.x - 52, stFar.pos.z - 23)
      if (dToB < 130) {
        stFar.inventory.gold_ingot = 0
        stFar.inventory.ender_pearl = 12
        return { spent: 27, pearls: 12, stopped: 'золото кончилось' }
      }
      return { spent: 0, pearls: 0, stopped: 'пиглинов не нашёл' }
    }
    return { ok: true }
  }, `
    barterRelocateAttempt = 6;
    known.bastions = [{ key: 'бастион (ад)', x: 52, y: 64, z: 23, gold: [[52, 64, 23]] }];
  `)

  await bridgeFar.observe()
  const res = await bridgeFar.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(res.outcome, 'SUCCESS', 'homing toward bastion perimeter must find piglins and barter all 27 ingots')
  const tunnelCall = bridgeFar.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(tunnelCall, 'must run homing nether_tunnel even after 6 prior outward relocate attempts')
  const distBefore = Math.hypot(210 - 52, 22 - 23)
  const distTarget = Math.hypot(tunnelCall.params.x - 52, tunnelCall.params.z - 23)
  assert.ok(distTarget < distBefore - 20, `homing target (${tunnelCall.params.x},${tunnelCall.params.z}) must move TOWARD bastion (52,23); dist ${distBefore} -> ${distTarget}`)
  assert.equal(stFar.inventory.gold_ingot, 0)
  assert.equal(stFar.inventory.ender_pearl, 12)

  // 3b) Control: piglin_brute near bastion STILL relocates AWAY from bastion
  const stBrute: any = ready({
    gold_ingot: 27,
    stone_pickaxe: 2,
    golden_boots: 1
  })
  delete stBrute.inventory.ender_eye
  delete stBrute.inventory.ender_pearl
  stBrute.dimension = 'the_nether'
  stBrute.pos = { x: 120, y: 60, z: 23 }
  const bridgeBrute = loadBridge(stBrute, (method, params) => {
    if (method === 'recall') {
      return { state: { updatedAt: '2026-12-14T04:52:46Z', places: { 'бастион (ад)': { x: 52, y: 64, z: 23, dimension: 'the_nether' } }, deaths: [] } }
    }
    if (method === 'nether_tunnel') {
      stBrute.pos = { x: params.x, y: params.y ?? stBrute.pos.y, z: params.z }
      return { ok: true }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      if (stBrute.pos.x > 140) {
        stBrute.inventory.gold_ingot = 0
        stBrute.inventory.ender_pearl = 12
        return { spent: 27, pearls: 12, stopped: 'золото кончилось' }
      }
      return { spent: 0, pearls: 0, stopped: 'рядом piglin_brute' }
    }
    return { ok: true }
  }, `
    known.bastions = [{ key: 'бастион (ад)', x: 52, y: 64, z: 23, gold: [[52, 64, 23]] }];
  `)
  await bridgeBrute.observe()
  await bridgeBrute.runStrategy('PiglinBarter', 'piglinBarter', {})
  const awayTunnel = bridgeBrute.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(awayTunnel && awayTunnel.params.x > 120, `piglin_brute must still relocate AWAY from bastion (52,23); got x=${awayTunnel?.params.x}`)
})

test('W193-4: w192-l25/slot-2@25m intelligenceObservation emits honest spawner_distance=9 and clears outside Nether', async () => {
  const st: any = ready({ iron_sword: 1, cooked_mutton: 7 })
  st.dimension = 'the_nether'
  st.pos = { x: -52, y: 63, z: -77 }

  const bridge = loadBridge(st, () => ({ ok: true }), `
    known.fortress = { x: -22, y: 58, z: -50 };
    known.spawner = { x: -43, y: 64, z: -77 };
  `)

  const obs = await bridge.observe()
  assert.equal(obs.facts.spawner?.value, true)
  assert.equal(obs.facts.spawner_distance?.value, 9, 'must observe exact 9-block distance to known.spawner')

  st.dimension = 'overworld'
  st.pos = { x: 0, y: 64, z: 0 }
  bridge.known.spawner = null
  const obsOw = await bridge.observe()
  assert.equal(obsOw.facts.spawner?.value, false)
  assert.equal(obsOw.facts.spawner_distance?.status, 'unknown', 'spawner_distance must clear when spawner unknown / outside Nether')
})

'use strict'
// Wave 182 offline behavioral simulator for PiglinBarter failed-relocation Brute guard + cliff burn escape_fire
// (purely behavioral, zero source-regex assertions):
// 1) Exact w181-l25 s1@28..30m replay (real strategy-bridge.ts via campaignVm): pearls(seek) returns spent=0
//    'пиглинов не нашёл' inside bastion, relocateForBarter nether_tunnel times out after moving only 7 bl (<16) ->
//    PiglinBarter MUST return FAILURE and MUST NOT fall through into suicidal bastion(mode='barter') at the Brute;
// 2) Same replay when relocateForBarter moves >=16 bl outward -> retries pearls(seek) cleanly, trades 22 ingots ->
//    ender_pearl >= 12 with 0 bastion(mode='barter') calls;
// 3) Partial productive seek (spent=4, pearls=+4, stopped='hoglin вплотную') returns SUCCESS without falling
//    through into bastion(mode='barter');
// 4) Real TacticalSystem + runIntent at w181-l25 s3@20m (burning at hp=13 on narrow cliff (66,96,50)):
//    active escape_fire is never preempted by TacticalSystem and finishes with status='done'.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import * as clock from '../src/game-clock'
import * as locks from '../src/reflex-lock'
import { TacticalSystem } from '../src/tactics/minecraft'
import { runIntent } from '../src/session/intent-runner'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBarterBridge (
  state: any,
  handle: (method: string, params: any) => any
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 1400, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 1400, armed: true, verdict: 'ок' };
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
    env: { ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W182-1: w181-l25 s1@28..30m failed relocateForBarter (moved=7 < 16) returns FAILURE and never falls through into bastion(mode=barter)', async () => {
  const st: any = ready({
    gold_ingot: 22,
    ender_pearl: 4,
    diamond_pickaxe: 1,
    iron_pickaxe: 1,
    golden_boots: 1,
    cooked_mutton: 6,
    flint_and_steel: 2
  })
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -96, y: 67, z: 6 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: -230, y: 67, z: -388, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 67, z: 4, dimension: 'the_nether' }
  }

  const bridge = loadBarterBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T23:06:00Z', places: { ...places }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      return { spent: 0, pearls: 0, stopped: 'пиглинов не нашёл' }
    }
    if (method === 'nether_tunnel') {
      // Exact w181-l25 s1: moved only 7 blocks (-96,67,6) -> (-102,65,10) before timeout
      st.pos = { x: -102, y: 65, z: 10 }
      return { rpcResult: { status: 'timeout', code: 'TIMEOUT', state: st, detail: { stopped: 'время вышло за 110с' }, events: [] } }
    }
    return { ok: true }
  })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})

  assert.equal(res.outcome, 'FAILURE', `failed relocation must return FAILURE, got ${JSON.stringify(res)}`)
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'nether_tunnel'),
    true,
    'must attempt closed relocateForBarter tunnel'
  )
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'bastion' && c.params?.mode === 'barter'),
    false,
    `must NEVER fall through into bastion(mode=barter) when relocate moved < 16 bl; calls=${JSON.stringify(bridge.calls)}`
  )
})

test('W182-2: successful relocateForBarter (moved >= 16) retries pearls(seek) cleanly and trades to 12+ pearls with 0 bastion(barter) calls', async () => {
  const st: any = ready({
    gold_ingot: 22,
    ender_pearl: 4,
    diamond_pickaxe: 1,
    golden_boots: 1,
    cooked_mutton: 6
  })
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -96, y: 67, z: 6 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: -230, y: 67, z: -388, dimension: 'overworld' },
    'портал (ад)': { x: -33, y: 65, z: -57, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 67, z: 4, dimension: 'the_nether' }
  }
  let seekCount = 0
  const bridge = loadBarterBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T23:06:00Z', places: { ...places }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCount++
      if (seekCount === 1) return { spent: 0, pearls: 0, stopped: 'пиглинов не нашёл' }
      st.inventory.gold_ingot = 0
      st.inventory.ender_pearl = 12
      return { spent: 22, pearls: 8, stopped: 'золото кончилось' }
    }
    if (method === 'nether_tunnel') {
      st.pos = { x: -124, y: 67, z: 34 }
      return { reached: true }
    }
    return { ok: true }
  })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const obs = await bridge.observe()

  assert.equal(res.outcome, 'SUCCESS')
  assert.equal(seekCount, 2, 'must retry pearls(seek) after moving >= 16 bl')
  assert.ok(obs.resources.pearls >= 12)
  assert.equal(bridge.calls.some((c: any) => c.method === 'bastion' && c.params?.mode === 'barter'), false)
})

test('W182-3: partial productive seek (spent=4, pearls=+4, stopped=hoglin вплотную) returns SUCCESS without bastion(barter)', async () => {
  const st: any = ready({
    gold_ingot: 27,
    ender_pearl: 0,
    diamond_pickaxe: 1,
    golden_boots: 1,
    cooked_mutton: 7
  })
  delete st.inventory.ender_eye
  st.dimension = 'the_nether'
  st.pos = { x: -88, y: 69, z: -17 }

  const bridge = loadBarterBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-13T23:05:00Z', places: {}, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      st.inventory.gold_ingot = 23
      st.inventory.ender_pearl = 4
      return { spent: 4, pearls: 4, stopped: 'hoglin вплотную — не отворачиваюсь' }
    }
    return { ok: true }
  })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(res.outcome, 'SUCCESS')
  assert.equal(bridge.calls.some((c: any) => c.method === 'bastion' && c.params?.mode === 'barter'), false)
})

test('W182-4: real TacticalSystem preserves active escape_fire while burning at hp=13 on narrow cliff (w181-l25 s3@20m)', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 0 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 13,
    food: 17,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(66.5, 96, 50.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: false },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const executed: string[] = []
  let burning = true
  let health = 13
  const session: any = {
    bot,
    current: null,
    reflex: null,
    replanRevision: 0,
    bus: {
      emit () {},
      drain: () => [],
      nextInterrupt: () => Object.assign(new Promise(() => {}), { cancel () {} })
    },
    state: () => ({ health, pos: bot.entity.position }),
    cancel () { if (this.current) { this.current.ctl.abort(); this.current = null } }
  }
  const observe = (): any => ({
    at: timer.now(),
    health,
    food: 17,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [{ id: 20, kind: 'ghast', threatening: true, distance: 18, hit: 6 }],
    incomingProjectiles: 1,
    burning,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    drowning: false,
    criticalAir: false,
    waterEmergency: false,
    embedded: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 64,
    water: false,
    edible: false,
    canFight: false,
    contact: true,
    shelter: null,
    protectedEncounter: false
  })
  const system: any = session.tactics = new TacticalSystem(session, {
    observe,
    record () {},
    execute: async (action: any) => { executed.push(action.id); return { ok: false } }
  })
  system.attach(bot)

  let finishEscape!: () => void
  let work: Promise<any> | undefined
  try {
    work = runIntent.call(session, 'escape_fire', async (ctl: any) => {
      await new Promise<void>(resolve => { finishEscape = resolve })
      return { escaped: !ctl.aborted }
    }, { exclusive: true, interruptible: false, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const escCtl = session.current?.ctl
    assert.ok(escCtl && session.current?.name === 'escape_fire')

    for (const hp of [12, 11]) {
      health = hp
      bot.health = hp
      timer.advanceTicks(4)
      system.update(true)
      assert.equal(escCtl.aborted, false, `escape_fire must NOT be preempted on cliff burn at hp=${hp}`)
      assert.equal(executed.length, 0)
    }

    burning = false
    timer.advanceTicks(4)
    system.update(true)
    finishEscape()
    const res = await work
    assert.equal(res.status, 'done')
  } finally {
    finishEscape?.()
    if (work) await work
    locks.cancel(session)
    system.detach()
    timer.dispose()
    clock.activate(null)
  }
})

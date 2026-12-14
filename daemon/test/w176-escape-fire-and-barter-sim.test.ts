'use strict'
// Wave 176 offline behavioral simulator for escape_fire lava non-preemption + 11-gold-block barter-to-dragon
// (purely behavioral, zero source-regex assertions):
// 1) w175-l25 s2@51m: real TacticalSystem + runIntent never preempts active escape_fire while climbing out of
//    lava (y=24->25->26 across ticks & damage events), yet still yields to unhandled hazards (embedded,
//    criticalAir, non-lava explosion);
// 2) No safety regression: real TacticalSystem still immediately preempts normal skills (bastion/goto) on lava;
// 3) w175-l2-bastion s1@12m: real strategy-bridge.ts (campaignVm) PiglinBarter unpacks 11 gold_block (= 99 ingots)
//    with diamond_pickaxe and barters cleanly to 14 pearls + 2 fire_resistance;
// 4) Full StrategicDirector Nether-to-Dragon flow starting from w175-l2-bastion s1@12m exit (hp=5, 11 gold_block,
//    diamond_pickaxe) -> Heal -> PiglinBarter -> GetBlazeRods -> CraftEyes -> LeaveNether -> FindStronghold ->
//    EnterEnd -> KillDragon with 0 ReturnHomeForSupply.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import * as clock from '../src/game-clock'
import * as locks from '../src/reflex-lock'
import { COMMANDED_ESCAPE } from '../src/tactics/commanded-escape'
import { TacticalSystem } from '../src/tactics/minecraft'
import { commandedEscape } from '../src/tactics/minecraft/observe'
import { runIntent } from '../src/session/intent-runner'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function controller () {
  return {
    aborted: false,
    interruptedBy: null as any,
    onAbort: [] as Array<() => void>,
    abort () {
      if (this.aborted) return
      this.aborted = true
      for (const fn of [...this.onAbort]) fn()
    }
  }
}

function makeLavaTacticalFixture (initialState: Record<string, any> = {}) {
  const timer = new clock.GameClock({ manual: true, epoch: 0 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 16,
    food: 20,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(20.5, 24, 68.5), velocity: new Vec3(0, 0, 0), onGround: false, isInLava: true },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const events: any[] = []
  const executed: string[] = []
  let stateOverrides: Record<string, any> = {
    health: 16,
    food: 20,
    armor: 1,
    weapon: true,
    shield: false,
    enemies: [],
    incomingProjectiles: 0,
    burning: true,
    lava: true,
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
    blocks: 63,
    water: false,
    edible: true,
    canFight: false,
    contact: false,
    shelter: null,
    protectedEncounter: false,
    ...initialState
  }
  const session: any = {
    bot,
    current: null,
    reflex: null,
    replanRevision: 0,
    bus: {
      emit: (type: string, detail: any) => events.push({ type, ...detail }),
      drain: () => [],
      nextInterrupt: () => Object.assign(new Promise(() => {}), { cancel () {} })
    },
    state: () => ({ health: bot.health, pos: bot.entity.position }),
    cancel () {
      if (this.current) {
        this.current.ctl.abort()
        this.current = null
      }
    }
  }
  const observe = (): any => ({ at: timer.now(), ...stateOverrides })
  const system: any = session.tactics = new TacticalSystem(session, {
    observe,
    record () {},
    execute: async (action: any) => {
      executed.push(action.id)
      return { ok: false }
    }
  })
  system.attach(bot)
  return {
    timer,
    bot,
    session,
    system,
    events,
    executed,
    patchState (patch: Record<string, any>) {
      stateOverrides = { ...stateOverrides, ...patch }
      if (typeof patch.health === 'number') bot.health = patch.health
      if (typeof patch.lava === 'boolean') bot.entity.isInLava = patch.lava
    },
    close () {
      locks.cancel(session)
      system.detach()
      timer.dispose()
      clock.activate(null)
    }
  }
}

function loadBarterBridge (
  state: any,
  handle: (method: string, params: any) => any,
  env: Record<string, string> = {}
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 2000, pickLeft: 1400, armed: true, verdict: 'ок' }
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
    env: { ND_NE_RECOVER: '1', ...env },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

function makeBastionExitState (): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -97, y: 41, z: 42 }
  s.health = 5
  s.hunger = 18
  s.tod = 3000
  s.facts.tod = fact(3000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 10, y: 66, z: -4 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 2, y: 74, z: -2 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(1561, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -96, y: 41, z: 40 }, 'observed', 0)
  s.facts.bastion_gold_dug = fact(11, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: 64, y: 68, z: -24 }, 'observed', 0)
  s.facts.blaze_allowed = fact(false, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 20, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 1,
    food: 8, food_points: 48, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 99, blocks: 120, shield: 1
  }
  s.inventory = {
    cobblestone: 120, oak_planks: 20, crafting_table: 1,
    stone_pickaxe: 3, iron_pickaxe: 1, diamond_pickaxe: 1, cooked_mutton: 8,
    flint_and_steel: 1, water_bucket: 1, shield: 1, white_bed: 4,
    gold_block: 11, golden_boots: 1
  }
  return s
}

test('W176-1: TacticalSystem never preempts active escape_fire in lava (w175-l25 s2@51m), but yields to unhandled hazards', async () => {
  assert.equal(COMMANDED_ESCAPE.test('escape_fire'), true, 'escape_fire must be recognized in COMMANDED_ESCAPE')

  // Part A: w175-l25 s2@51m replay — bastion interrupted by lava -> escape_fire climbs y=24->25->26 undisturbed -> done
  const f = makeLavaTacticalFixture()
  let finishEscape!: () => void
  let escapeWork: Promise<any> | undefined
  try {
    const bastionCtl = controller()
    f.session.current = { name: 'bastion', ctl: bastionCtl }
    f.system.update(true)
    assert.equal(bastionCtl.aborted, true, 'normal bastion skill must be interrupted on lava')
    assert.equal(bastionCtl.interruptedBy?.threatLevel, 4)
    await f.system.waitForRelease()
    const beforeEscapeCount = f.executed.length
    assert.ok(beforeEscapeCount >= 1, 'initial tactical lava response must run for bastion')

    // Now campaign invokes escape_fire while still in lava (hp=16 -> 6 -> 4, climbing y=24 -> 25 -> 26)
    escapeWork = runIntent.call(f.session, 'escape_fire', async (ctl: any) => {
      await new Promise<void>(resolve => { finishEscape = resolve })
      return { escaped: !ctl.aborted, how: 'climbed_out' }
    }, { exclusive: true, interruptible: false, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const escCtl = f.session.current?.ctl
    assert.ok(escCtl && f.session.current?.name === 'escape_fire', 'escape_fire must become active intent')

    // Simulate repeated 150ms ticks + lava damage while climbing out (y=24 -> 25 -> 26, hp=16 -> 6 -> 4)
    for (const step of [
      { y: 25, hp: 10 },
      { y: 25.5, hp: 6 },
      { y: 26, hp: 4 }
    ]) {
      f.bot.entity.position = new Vec3(20.5, step.y, 68.5)
      f.patchState({ health: step.hp, lava: true, burning: true })
      f.timer.advanceTicks(4)
      f.system.update(true)
      f.bot.emit('health')
      f.bot._client.emit('damage_event', { entityId: 1, sourceTypeId: 11 })
      assert.equal(escCtl.aborted, false, `escape_fire must NOT be aborted mid-climb at y=${step.y}, hp=${step.hp}`)
      assert.equal(f.executed.length, beforeEscapeCount, `TacticalSystem must NOT launch competing action during escape_fire at y=${step.y}`)
    }

    // Climbs out onto dry ground -> safe release must NOT abort escape_fire either
    f.bot.entity.position = new Vec3(21.5, 27, 68.5)
    f.bot.entity.onGround = true
    f.patchState({ health: 4, lava: false, burning: false })
    f.timer.advanceTicks(4)
    f.system.update(true)
    assert.equal(escCtl.aborted, false, 'safe release on dry ground must preserve finishing escape_fire')

    finishEscape()
    const res = await escapeWork
    assert.equal(res.status, 'done', `escape_fire must finish with done, got ${JSON.stringify(res)}`)
    assert.equal(res.detail?.escaped, true)
  } finally {
    finishEscape?.()
    if (escapeWork) await escapeWork
    f.close()
  }

  // Part B: escape_fire MUST still yield to hazards it cannot self-handle (embedded, criticalAir, non-lava explosion)
  for (const hazard of ['embedded', 'criticalAir', 'nonLavaExplosion'] as const) {
    const f2 = makeLavaTacticalFixture(
      hazard === 'embedded' ? { lava: true, embedded: true }
        : hazard === 'criticalAir' ? { lava: false, burning: false, inWater: true, criticalAir: true, drowning: true }
          : { lava: false, burning: true, explosion: true }
    )
    try {
      const escCtl = controller()
      f2.session.current = { name: 'escape_fire', ctl: escCtl }
      assert.equal(commandedEscape(f2.session, f2.system.ports.observe()), false, `commandedEscape must yield for ${hazard}`)
      f2.system.update(true)
      assert.equal(escCtl.aborted, true, `TacticalSystem must preempt escape_fire on unhandled hazard: ${hazard}`)
      await f2.system.waitForRelease()
      assert.ok(f2.executed.length >= 1, `TacticalSystem must execute rescue for ${hazard}`)
    } finally {
      f2.close()
    }
  }
})

test('W176-2: TacticalSystem still immediately preempts normal skills (bastion, goto) on lava', async () => {
  for (const skillName of ['bastion', 'goto'] as const) {
    const f = makeLavaTacticalFixture({ health: 19, lava: true, burning: true })
    try {
      const ctl = controller()
      f.session.current = { name: skillName, ctl }
      assert.equal(commandedEscape(f.session, f.system.ports.observe()), false)
      f.system.update(true)
      assert.equal(ctl.aborted, true, `${skillName} must be preempted immediately in lava`)
      assert.equal(ctl.interruptedBy?.type, 'tactical')
      assert.equal(ctl.interruptedBy?.threatLevel, 4)
      await f.system.waitForRelease()
      assert.ok(f.executed.length >= 1, `TacticalSystem must execute lava rescue for ${skillName}`)
    } finally {
      f.close()
    }
  }
})

test('W176-3: real strategy-bridge PiglinBarter unpacks 11 gold_block (=99 ingots) and barters to 14 pearls + 2 FR', async () => {
  const st: any = ready({
    gold_block: 11,
    diamond_pickaxe: 1,
    stone_pickaxe: 2,
    golden_boots: 1,
    oak_planks: 16,
    crafting_table: 1,
    cooked_mutton: 8,
    flint_and_steel: 1,
    cobblestone: 96
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.blaze_rod
  st.dimension = 'the_nether'
  st.pos = { x: -97, y: 41, z: 42 }
  st.health = 20
  st.food = 20
  st.equipment = { feet: 'golden_boots' }
  const bag = st.inventory
  const bridge = loadBarterBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: Date.now(), places: {}, deaths: [] } }
    if (method === 'remember') return { ok: true }
    if (method === 'armor') return { equipped: ['golden_boots'] }
    if (method === 'craft' && params?.item === 'gold_ingot') {
      const blocks = Math.min(bag.gold_block || 0, Math.ceil((params.count || 9) / 9))
      bag.gold_block = (bag.gold_block || 0) - blocks
      if (bag.gold_block <= 0) delete bag.gold_block
      bag.gold_ingot = (bag.gold_ingot || 0) + blocks * 9
      return { crafted: blocks * 9 }
    }
    if (method === 'pearls' && (params?.mode === 'seek' || params?.mode === 'barter')) {
      const spent = Math.min(bag.gold_ingot || 0, 90)
      bag.gold_ingot = (bag.gold_ingot || 0) - spent
      if (bag.gold_ingot <= 0) delete bag.gold_ingot
      bag.ender_pearl = (bag.ender_pearl || 0) + 14
      bag.potion = (bag.potion || 0) + 2
      return {
        spent,
        pearls: bag.ender_pearl,
        fireRes: 2,
        gained: { ender_pearl: 14, potion: 2 }
      }
    }
    return { ok: true }
  })

  await bridge.observe()
  await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const obs = await bridge.observe()

  assert.ok(
    bridge.calls.some((c: any) => c.method === 'craft' && c.params?.item === 'gold_ingot'),
    `PiglinBarter must unpack gold_block into gold_ingot, got calls: ${JSON.stringify(bridge.calls)}`
  )
  assert.ok(
    bridge.calls.some((c: any) => c.method === 'pearls' && (c.params?.mode === 'seek' || c.params?.mode === 'barter')),
    'PiglinBarter must execute pearls(mode=seek/barter)'
  )
  assert.ok(obs.resources.pearls >= 14, `expected >= 14 pearls after 11-block barter, got ${obs.resources.pearls}`)
  assert.equal(bag.gold_block || 0, 0, 'all 11 gold blocks should be unpacked for barter')
})

test('W176-4: StrategicDirector turns w175-l2-bastion s1@12m exit (hp=5, 11 gold_block, diamond_pick) into KillDragon with 0 ReturnHomeForSupply', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const world = cloneWorld(makeBastionExitState())
  const executed: string[] = []
  const setFact = (k: string, v: any) => { world.facts[k] = fact(v, 'observed', world.elapsedMs) }
  const env: Environment = {
    async observe () { return cloneWorld(world) },
    now () { return world.elapsedMs },
    async sleep (ms: number) { world.elapsedMs += ms },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      world.elapsedMs += 20_000
      switch (id) {
        case 'Heal':
        case 'EatFood':
          world.health = 20
          world.hunger = 20
          world.resources.food = Math.max(0, world.resources.food - 1)
          world.resources.food_points = world.resources.food * 6
          break
        case 'PiglinBarter':
        case 'BastionBarter':
          world.resources.gold = 0
          world.inventory.gold_block = 0
          world.resources.pearls = 14
          world.inventory.ender_pearl = 14
          setFact('fire_resistance_count', 2)
          setFact('blaze_allowed', true)
          setFact('bastions_exhausted', true)
          break
        case 'GetBlazeRods':
          world.resources.rods = 7
          world.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          world.resources.eyes = 14
          world.resources.pearls = 0
          world.resources.rods = 0
          world.inventory.ender_eye = 14
          world.inventory.ender_pearl = 0
          world.inventory.blaze_rod = 0
          break
        case 'LeaveNether':
          world.dimension = 'overworld'
          world.position = { x: 10, y: 66, z: -4 }
          break
        case 'FindStronghold':
          setFact('stronghold', true)
          setFact('stronghold_position', { x: 960, y: 34, z: 1040 })
          setFact('end_portal', true)
          setFact('end_portal_position', { x: 966, y: 32, z: 1046 })
          break
        case 'EnterEnd':
          world.dimension = 'the_end'
          world.position = { x: 100, y: 49, z: 0 }
          break
        case 'KillDragon':
          setFact('dragon_dead', true)
          break
        default:
          return { outcome: 'FAILURE', reason: `unhandled ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }

  const director = new StrategicDirector(registry, env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 30; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }

  assert.equal(stopped, 'goal', `must reach KillDragon, stopped=${stopped}, executed=${executed.join(' -> ')}`)
  assert.equal(world.facts.dragon_dead?.value, true)
  assert.ok(!executed.includes('ReturnHomeForSupply'), `must not detour to ReturnHomeForSupply, got: ${executed.join(' -> ')}`)
  assert.ok(executed.includes('Heal') || executed.includes('EatFood'), `must heal from hp=5 first, got: ${executed.join(' -> ')}`)
  assert.ok(executed.includes('PiglinBarter') || executed.includes('BastionBarter'), `must barter 11 gold blocks, got: ${executed.join(' -> ')}`)
  assert.ok(executed.includes('GetBlazeRods'), `must farm blaze rods after barter, got: ${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

'use strict'
// Wave 187 offline behavioral E2E simulator for Bastion gold-vault unlock (7+ gold blocks) -> PiglinBarter -> Fortress -> KillDragon
// (purely behavioral, zero source-regex assertions):
// 1) Real strategy-bridge.ts (campaignVm) PiglinBarter with unlocked 7 gold_block + 2 gold_ingot haul (=65 ingots,
//    matching w182-l25/slot-1 vault haul): unpacks all gold_block -> barters via pearls(seek) to >=12 pearls + 2 FR
//    with 0 suicidal bastion(mode=barter) calls;
// 2) Full StrategicDirector E2E from 65 carried ingots at bastion (hp=20, fortress=unknown) -> PiglinBarter ->
//    FindFortress -> GetBlazeRods(7) -> CraftEyes -> LeaveNether (netherPass===true) -> KillDragon (0 ReturnHome);
// 3) Full StrategicDirector E2E from fresh bastion (gold=0, pearls=0, FR=0, iron_pick=1): BastionBarter yields
//    partial haul (7 pearls + 2 FR) -> FR-first FindFortress -> GetBlazeRods(7) -> 5-pearl top-up -> netherPass===true -> KillDragon;
// 4) Real TacticalSystem + runIntent at w186-l25/slot-3@36m (ReturnHomeForSupply goto under Blaze fireballs without FR):
//    preempts goto on L4 lava/fire danger and preserves active escape_fire without double-preemption until extinguished.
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
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (
  state: any,
  handle: (method: string, params: any) => any
) {
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const calls: Array<{ method: string, params: any }> = []
  const socket = campaignSocket((method, params) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 500, armed: true, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState; sit = { foes: 0, surface: false, pickLeft: 500, armed: true, verdict: 'ок' };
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

test('W187-1: real strategy-bridge PiglinBarter unpacks 7 gold_block + 2 ingots (=65) and trades cleanly to 12+ pearls + 2 FR', async () => {
  const st: any = ready({
    gold_block: 7,
    gold_ingot: 2,
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    iron_sword: 1,
    golden_boots: 1,
    cooked_mutton: 8,
    flint_and_steel: 2
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.dimension = 'the_nether'
  st.pos = { x: -97, y: 40, z: 41 }
  st.health = 20
  st.food = 20

  const places: Record<string, any> = {
    'портал': { x: -241, y: 66, z: -385, dimension: 'overworld' },
    'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' },
    'бастион (ад)': { x: -94, y: 66, z: 4, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T02:15:00Z', places: { ...places }, deaths: [] } }
    if (method === 'craft' && params?.item === 'gold_ingot') {
      const blocks = st.inventory.gold_block || 0
      st.inventory.gold_block = 0
      delete st.inventory.gold_block
      st.inventory.gold_ingot = (st.inventory.gold_ingot || 0) + blocks * 9
      return { crafted: blocks * 9 }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      const spent = st.inventory.gold_ingot || 0
      assert.equal(spent, 65, `must unpack all 7 gold_block + 2 ingots before seek; got ${spent}`)
      st.inventory.gold_ingot = 0
      st.inventory.ender_pearl = 14
      st.inventory.potion = 1
      st.inventory.splash_potion = 1
      st.inventory.obsidian = 10
      return { spent, pearls: 14, stopped: 'золото кончилось' }
    }
    return { ok: true }
  })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  const obs = await bridge.observe()

  assert.equal(res.outcome, 'SUCCESS')
  assert.ok(obs.resources.pearls >= 12)
  assert.equal(st.inventory.gold_ingot, 0)
  assert.equal(bridge.calls.some((c: any) => c.method === 'bastion' && c.params?.mode === 'barter'), false)
})

function makeBastionVaultState (opts: { gold: number }): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: -97, y: 40, z: 41 }
  s.health = 20
  s.hunger = 20
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -241, y: 66, z: -385 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -35, y: 65, z: -55 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(500, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.fire_resistance_active = fact(false, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: -94, y: 66, z: 4 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(240, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 12, stone_tool: 3, iron: 1, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 8, food_points: 48, bucket: 2, water: 1, lighter: 2, obsidian: 4,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: opts.gold, blocks: 160, shield: 1
  }
  s.inventory = {
    flint_and_steel: 2, stone_pickaxe: 3, iron_pickaxe: 1, iron_sword: 1,
    cooked_mutton: 8, golden_boots: 1, water_bucket: 1, bucket: 1, white_bed: 4, shield: 1,
    ...(opts.gold > 0 ? { gold_ingot: opts.gold } : {})
  }
  return s
}

function runVaultE2E (initial: WorldState, opts: { partialFirstBarter?: boolean } = {}) {
  const registry = speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true })
  const state = cloneWorld(initial)
  const executed: string[] = []
  let netherPassAtExit = false
  let barterCalls = 0
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { state.elapsedMs += ms },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      state.elapsedMs += 20_000
      switch (id) {
        case 'PiglinBarter':
        case 'BastionBarter':
          barterCalls++
          state.resources.gold = 0
          state.inventory.gold_ingot = 0
          if (opts.partialFirstBarter && barterCalls === 1) {
            state.resources.pearls = 7
            state.inventory.ender_pearl = 7
            setFact('fire_resistance_count', 2)
            setFact('bastion_gold_dug', 7)
            setFact('bastion_traded', 45)
          } else {
            state.resources.pearls = Math.max(state.resources.pearls + 7, 14)
            state.inventory.ender_pearl = state.resources.pearls
            setFact('fire_resistance_count', Math.max(Number(state.facts.fire_resistance_count?.value || 0), 2))
            setFact('bastions_exhausted', true)
          }
          setFact('blaze_allowed', true)
          break
        case 'HuntEndermen':
          state.resources.pearls = Math.max(state.resources.pearls + 5, 12)
          state.inventory.ender_pearl = state.resources.pearls
          break
        case 'FindFortress':
          setFact('fortress', true)
          setFact('fortress_position', { x: -15, y: 52, z: 60 })
          break
        case 'GetBlazeRods':
          state.resources.rods = 7
          state.inventory.blaze_rod = 7
          break
        case 'CraftEyes':
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, state.resources.pearls - 12)
          state.resources.rods = Math.max(0, state.resources.rods - 6)
          state.inventory.ender_eye = 12
          state.inventory.ender_pearl = state.resources.pearls
          state.inventory.blaze_rod = state.resources.rods
          break
        case 'LeaveNether':
          state.dimension = 'overworld'
          state.position = { x: -241, y: 66, z: -385 }
          netherPassAtExit = netherPass({
            dimension: state.dimension, health: state.health, deaths: 0,
            inventory: state.inventory, eyesNeed: 12
          })
          break
        case 'FindStronghold':
          setFact('stronghold', true)
          setFact('end_portal', true)
          break
        case 'EnterEnd':
          state.dimension = 'the_end'
          state.position = { x: 100, y: 49, z: 0 }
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

  return (async () => {
    const director = new StrategicDirector(registry, env, { goal: dragonGoal })
    let stopped: string | undefined
    for (let i = 0; i < 35; i++) {
      const step = await director.tick()
      stopped = step.stopped
      if (stopped) break
    }
    return { stopped, executed, netherPassAtExit }
  })()
}

test('W187-2: StrategicDirector turns unlocked 65-ingot vault haul into PiglinBarter -> FindFortress -> GetBlazeRods -> netherPass -> KillDragon (0 ReturnHome)', async () => {
  const start = makeBastionVaultState({ gold: 65 })
  start.facts.barter_setup_seconds = fact(0, 'observed', 0)
  const { stopped, executed, netherPassAtExit } = await runVaultE2E(start)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(executed[0], 'PiglinBarter')
  assert.equal(executed.includes('ReturnHomeForSupply'), false)
  assert.equal(netherPassAtExit, true)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W187-3: fresh bastion partial haul (7 pearls + 2 FR) goes FR-first FindFortress -> GetBlazeRods(7) BEFORE 5-pearl top-up -> netherPass -> KillDragon', async () => {
  const { stopped, executed, netherPassAtExit } = await runVaultE2E(
    makeBastionVaultState({ gold: 0 }),
    { partialFirstBarter: true }
  )

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${executed.join(' -> ')}`)
  assert.equal(netherPassAtExit, true)
  const iFirstBastion = executed.indexOf('BastionBarter')
  const iFortress = executed.indexOf('FindFortress')
  const iRods = executed.indexOf('GetBlazeRods')
  const iTopUp = executed.findIndex((s, idx) => idx > iFirstBastion && (s === 'BastionBarter' || s === 'HuntEndermen'))
  assert.ok(iFirstBastion === 0 && iFortress > iFirstBastion && iRods > iFortress,
    `expected BastionBarter -> FindFortress -> GetBlazeRods; executed=${executed.join(' -> ')}`)
  assert.ok(iTopUp > iRods, `with 2 FR held, GetBlazeRods must precede 5-pearl top-up; executed=${executed.join(' -> ')}`)
  assert.equal(executed[executed.length - 1], 'KillDragon')
})

test('W187-4: real TacticalSystem preempts ReturnHome goto on L4 lava/fire hazard (w186-l25 s3@36m) and protects active escape_fire until dry exit', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 0 })
  clock.activate(timer)
  const bot: any = new EventEmitter()
  Object.assign(bot, {
    health: 11,
    food: 17,
    game: { dimension: 'minecraft:the_nether' },
    entity: { id: 1, position: new Vec3(80.5, 81, -6.5), velocity: new Vec3(0, 0, 0), onGround: true, isInLava: true },
    inventory: { slots: [], items: () => [] },
    entities: {},
    _client: new EventEmitter(),
    pathfinder: { setGoal () {}, setMovements () {}, stop () {}, isMoving: () => false },
    clearControlStates () {},
    setControlState () {}
  })
  const executed: string[] = []
  let inLava = true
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
    state: () => ({ health: bot.health, pos: bot.entity.position }),
    cancel () { if (this.current) { this.current.ctl.abort(); this.current = null } }
  }
  const observe = (): any => ({
    at: timer.now(),
    health: bot.health,
    food: 17,
    armor: 1,
    weapon: true,
    shield: false,
    enemies: [{ id: 41, kind: 'blaze', threatening: true, distance: 10, hit: 6 }],
    incomingProjectiles: 1,
    burning: inLava,
    lava: inLava,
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
    blocks: 120,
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

  let finishGoto!: () => void
  let finishEscape!: () => void
  let gotoWork: Promise<any> | undefined
  let escWork: Promise<any> | undefined
  try {
    gotoWork = runIntent.call(session, 'goto', async (ctl: any) => {
      await new Promise<void>(resolve => {
        finishGoto = resolve
        ctl.onAbort.push(() => resolve())
      })
      return { aborted: ctl.aborted }
    }, { exclusive: true, interruptible: true, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const gotoCtl = session.current?.ctl
    assert.ok(gotoCtl && session.current?.name === 'goto')

    timer.advanceTicks(4)
    system.update(true)
    assert.equal(gotoCtl.aborted, true, 'ReturnHome goto must be immediately preempted on L4 fire/lava hazard')
    await gotoWork

    executed.length = 0
    escWork = runIntent.call(session, 'escape_fire', async (ctl: any) => {
      await new Promise<void>(resolve => { finishEscape = resolve })
      return { escaped: !ctl.aborted }
    }, { exclusive: true, interruptible: false, timeoutMs: 0 })
    await new Promise<void>(resolve => setImmediate(resolve))
    const escCtl = session.current?.ctl
    assert.ok(escCtl && session.current?.name === 'escape_fire')

    for (const hp of [9, 7, 5]) {
      bot.health = hp
      timer.advanceTicks(4)
      system.update(true)
      assert.equal(escCtl.aborted, false, `escape_fire must NOT be preempted at hp=${hp}`)
      assert.equal(executed.length, 0)
    }

    inLava = false
    bot.entity.isInLava = false
    timer.advanceTicks(4)
    system.update(true)
    finishEscape()
    const res = await escWork
    assert.equal(res.status, 'done')
  } finally {
    finishGoto?.()
    finishEscape?.()
    if (gotoWork) await gotoWork
    if (escWork) await escWork
    locks.cancel(session)
    system.detach()
    timer.dispose()
    clock.activate(null)
  }
})

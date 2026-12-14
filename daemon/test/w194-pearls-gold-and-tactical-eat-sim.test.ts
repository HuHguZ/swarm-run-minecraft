'use strict'
// Wave 194 offline behavioral E2E simulator for:
// 1) w193-l3/slot-3@40.3m Piglin death: stagePearls (stages/end.ts) MUST NEVER launch open 96-bl
//    explore(warped_nylium) in Nether without gold armor (!goldOn()); tries goldUp() first when carrying
//    gold armor/ingots, uses at most closed nether_tunnel with a pickaxe, and makes 0 movement calls with 0 picks;
// 2) w193-l3/slot-1@103.2m went up in flames (daemon/skills.jsonl seq 87..94): TacticalSystem MUST NOT launch
//    a competing tactical Eat (burnRecovery score 105) while session.eating === true; control: once
//    session.eating === false, TacticalSystem selects Eat cleanly;
// 3) w193-l3/slot-1@103.2m 1200ms escapeFire timeout loop: when tactical Eat (or dry-fire Flee/CreateDistance)
//    fails after 1200ms (>=1000ms), TacticalSystem puts it on failedAt cooldown instead of looping Eat 7x until HP=0;
//    control: in lava (swim=true), Flee/CreateDistance cooldown is still bypassed so lava escape never stalls;
// 4) Positive control: wearing golden_boots in Nether, stagePearls explores for warped_nylium and hunts normally.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import type { TacticalState } from '../src/tactics/state'
import * as locks from '../src/reflex-lock'
import * as clock from '../src/game-clock'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadStageBridge (state: any, handle: (method: string, params: any) => any, opts: { pickLeft?: number; foes?: number; initScript?: string } = {}) {
  const calls: Array<{ method: string; params: any }> = []
  const logs: string[] = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    if (method === 'situation') {
      return {
        status: 'done',
        state,
        detail: {
          foes: opts.foes ?? 0,
          surface: false,
          timeOfDay: 1000,
          pickLeft: opts.pickLeft ?? 250,
          work: { sealed: false }
        },
        events: []
      }
    }
    const detail = handle(method, params) || {}
    return detail.rpcResult || { status: 'done', state, detail, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: ${opts.foes ?? 0}, surface: false, pickLeft: ${opts.pickLeft ?? 250}, work: { sealed: false } };
    ${opts.initScript || ''}
    module.exports = {
      known,
      pearlTrips,
      observe: () => intelligenceObservation(),
      runPearlsStage: () => stageRun('pearls')()
    };
  `, {
    socket,
    log: (s: string) => logs.push(s),
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0' },
    globals: { testState: state },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return { ...ctx.module.exports, calls, logs }
}

function makeBurningNetherState (overrides: Partial<TacticalState> = {}): TacticalState {
  return {
    dimension: 'minecraft:the_nether',
    at: clock.now(),
    health: 17,
    food: 14,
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
    blocks: 125,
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

function makeFakeSession (opts: { eating?: boolean } = {}) {
  const bot: any = Object.assign(new EventEmitter(), {
    health: 17,
    maxHealth: 20,
    food: 14,
    oxygenLevel: 20,
    game: { dimension: 'minecraft:the_nether', gameMode: 'survival' },
    entity: {
      id: 1,
      position: new Vec3(13, 82, 23),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      onGround: true,
      isInWater: false,
      isInLava: false,
      metadata: [1]
    },
    entities: {},
    heldItem: { name: 'bread' },
    inventory: {
      items: () => [{ name: 'bread', count: 2 }, { name: 'stone_pickaxe', count: 2 }],
      slots: { 45: { name: 'shield', count: 1 } }
    },
    blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
    setControlState: () => {},
    clearControlStates: () => {},
    pathfinder: { isMoving: () => false, setGoal: () => {} },
    _client: new EventEmitter()
  })
  const session: any = {
    bot,
    bus: new EventEmitter(),
    cfg: { lowHealth: 8 },
    eating: !!opts.eating,
    current: null,
    replanRevision: 0
  }
  locks.install(session)
  return { session, bot }
}

test('W194-1: w193-l3/slot-3@40.3m stagePearls without gold armor never calls open explore(warped_nylium, 96); tries goldUp first', async () => {
  // Case A: no gold armor, only gold_ingot x1, has stone_pickaxe -> NO open explore(96), NO open goto, at most closed nether_tunnel
  const stA: any = ready({ stone_pickaxe: 1, stone_sword: 1, gold_ingot: 1, cooked_mutton: 4, netherrack: 64 })
  delete stA.inventory.ender_eye
  delete stA.inventory.ender_pearl
  delete stA.inventory.iron_pickaxe
  stA.armor = { head: null, torso: null, legs: null, feet: null }
  stA.dimension = 'the_nether'
  stA.pos = { x: 0, y: 46, z: -17 }

  const bridgeA = loadStageBridge(stA, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T05:31:00Z', places: {}, deaths: [] } }
    if (method === 'perceive') return { entities: [] }
    if (method === 'nether_tunnel') return { ok: true, moved: 12 }
    return { ok: true }
  }, { initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeA.observe()
  await assert.rejects(() => bridgeA.runPearlsStage(), /золотой брони/)
  assert.equal(
    bridgeA.calls.some((c: any) => c.method === 'explore'),
    false,
    `must NEVER launch open explore(warped_nylium) without gold armor; calls=${JSON.stringify(bridgeA.calls)}`
  )
  assert.equal(
    bridgeA.calls.some((c: any) => c.method === 'goto'),
    false,
    `must NEVER launch open goto without gold armor; calls=${JSON.stringify(bridgeA.calls)}`
  )
  assert.equal(
    bridgeA.calls.filter((c: any) => c.method === 'nether_tunnel').length,
    1,
    'with a pickaxe and !goldOn(), may probe once via closed nether_tunnel'
  )

  // Case B: no gold armor AND 0 pickaxes -> 0 explore, 0 goto, 0 nether_tunnel
  const stB: any = ready({ stone_sword: 1, gold_ingot: 1, cooked_mutton: 4 })
  delete stB.inventory.ender_eye
  delete stB.inventory.ender_pearl
  delete stB.inventory.iron_pickaxe
  delete stB.inventory.stone_pickaxe
  stB.armor = { head: null, torso: null, legs: null, feet: null }
  stB.dimension = 'the_nether'
  stB.pos = { x: 0, y: 46, z: -17 }

  const bridgeB = loadStageBridge(stB, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T05:31:00Z', places: {}, deaths: [] } }
    if (method === 'perceive') return { entities: [] }
    return { ok: true }
  }, { pickLeft: 0, initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeB.observe()
  await assert.rejects(() => bridgeB.runPearlsStage(), /золотой брони/)
  assert.equal(bridgeB.calls.some((c: any) => c.method === 'explore'), false, '0-pick !goldOn() must not call explore')
  assert.equal(bridgeB.calls.some((c: any) => c.method === 'goto'), false, '0-pick !goldOn() must not call goto')
  assert.equal(bridgeB.calls.some((c: any) => c.method === 'nether_tunnel'), false, '0-pick !goldOn() must not call nether_tunnel')

  // Case C: carrying golden_boots in bag (not yet worn) -> calls goldUp() (armor RPC equips boots) -> then explores cleanly!
  const stC: any = ready({ stone_pickaxe: 1, golden_boots: 1, cooked_mutton: 4 })
  delete stC.inventory.ender_eye
  delete stC.inventory.ender_pearl
  stC.armor = { head: null, torso: null, legs: null, feet: null }
  stC.dimension = 'the_nether'
  stC.pos = { x: 0, y: 46, z: -17 }

  const bridgeC = loadStageBridge(stC, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T05:31:00Z', places: {}, deaths: [] } }
    if (method === 'armor') {
      stC.armor.feet = 'golden_boots'
      delete stC.inventory.golden_boots
      return { equipped: ['golden_boots'] }
    }
    if (method === 'explore') return { found: false }
    if (method === 'perceive') return { entities: [] }
    return { ok: true }
  }, { initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridgeC.observe()
  await assert.rejects(() => bridgeC.runPearlsStage(), /искажённого леса не нашёл/)
  const armorIdx = bridgeC.calls.findIndex((c: any) => c.method === 'armor')
  const exploreIdx = bridgeC.calls.findIndex((c: any) => c.method === 'explore')
  assert.ok(armorIdx >= 0, `must equip golden_boots via goldUp() first; calls=${JSON.stringify(bridgeC.calls)}`)
  assert.ok(exploreIdx > armorIdx, `must call explore(warped_nylium) only AFTER golden_boots is equipped; armorIdx=${armorIdx} exploreIdx=${exploreIdx}`)
})

test('W194-2: w193-l3/slot-1@103.2m TacticalSystem never spawns duplicate Eat (burnRecovery) while session.eating === true', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 100000 })
  clock.activate(timer)
  try {
    const { session, bot } = makeFakeSession({ eating: true })
    const selected: string[] = []
    session.bus.on('tactical_selected', (ev: any) => selected.push(ev.action))

    const sys = new TacticalSystem(session, {
      observe: () => makeBurningNetherState({ at: clock.now(), health: 17, food: 14, burning: true }),
      record: () => {},
      execute: async () => ({ status: 'done', detail: { how: 'не в огне' } })
    })
    sys.attach(bot)

    // While session.eating === true, TacticalSystem MUST NEVER select Eat (even though burnRecovery scores 105)
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.equal(selected.includes('Eat'), false, `must NEVER select tactical Eat while session.eating=true; selected=${selected.join(',')}`)

    // Negative control: once session.eating becomes false, TacticalSystem selects Eat (burnRecovery) cleanly
    timer.advanceTicks(45) // > 2000ms past any initial retreat cooldown
    session.eating = false
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.equal(selected.includes('Eat'), true, `when session.eating=false, burning food=14 must select Eat; selected=${selected.join(',')}`)

    sys.detach()
  } finally {
    clock.activate(null)
  }
})

test('W194-3: w193-l3/slot-1@103.2m TacticalSystem cools down Eat and dry-fire retreats after 1200ms escapeFire failure (no 7x loop)', async () => {
  const timer = new clock.GameClock({ manual: true, epoch: 200000 })
  clock.activate(timer)
  try {
    const { session, bot } = makeFakeSession({ eating: false })
    const selected: string[] = []
    session.bus.on('tactical_selected', (ev: any) => selected.push(ev.action))

    let inLavaNow = false
    const sys = new TacticalSystem(session, {
      observe: () => makeBurningNetherState({
        at: clock.now(),
        health: 15,
        food: 14,
        burning: true,
        lava: inLavaNow,
        escapeRoute: true
      }),
      record: () => {},
      execute: async (action) => {
        // Simulate exact director/fire.ts 1200ms (24 ticks) safe-step failure
        timer.advanceTicks(24)
        if (action.id === 'Eat') {
          return { failed: true, reason: 'fire contact remains before recovery bite', detail: { how: 'некуда', escaped: false, plan: 'safe-step', nether: true } }
        }
        return { failed: true, reason: 'contact escape not confirmed' }
      }
    })
    sys.attach(bot)

    // Sample 1: selects Eat (score 105), fails after 1200ms (24 ticks)
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(selected[0], 'Eat', `first selection should be Eat, got ${selected.join(',')}`)

    // Sample 2 (200ms later): Eat MUST be on failedAt cooldown (no Eat x2..x7 loop!) -> falls through to CreateDistance/Flee
    timer.advanceTicks(4)
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(selected.length, 2)
    assert.notEqual(selected[1], 'Eat', `Eat must NOT loop after 1200ms escapeFire failure; selected=${selected.join(',')}`)
    assert.match(selected[1], /^(CreateDistance|Flee)$/, `must fall through to retreat after Eat fails, got ${selected[1]}`)

    // Sample 3 (200ms later): dry-fire CreateDistance/Flee ALSO entered cooldown -> neither Eat nor stuck dry-fire retreat loops!
    timer.advanceTicks(4)
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(selected.length, 2, `must NOT keep looping failed dry-fire Eat/Flee/CreateDistance inside 2s cooldown; selected=${selected.join(',')}`)

    // Control: in real lava (swim=true), Flee/CreateDistance cooldown IS still bypassed so lava escape never stalls
    inLavaNow = true
    timer.advanceTicks(4)
    sys.update(true)
    await sys.waitForRelease()
    assert.equal(selected.length, 3, `lava emergency (swim=true) must still bypass Flee/CreateDistance cooldown; selected=${selected.join(',')}`)
    assert.match(selected[2], /^(Flee|CreateDistance)$/)

    sys.detach()
  } finally {
    clock.activate(null)
  }
})

test('W194-4: positive control — wearing golden_boots in Nether allows stagePearls to explore warped_nylium and hunt endermen', async () => {
  const st: any = ready({ iron_pickaxe: 1, iron_sword: 1, cooked_mutton: 8, netherrack: 64 })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.armor = { head: null, torso: null, legs: null, feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: 0, y: 60, z: 0 }

  const bridge = loadStageBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T05:31:00Z', places: {}, deaths: [] } }
    if (method === 'explore') return { found: true, at: { x: 24, y: 60, z: 12 } }
    if (method === 'goto') {
      st.pos = { x: 24, y: 61, z: 12 }
      return { reached: true }
    }
    if (method === 'nether_tunnel') {
      st.pos = { x: 20, y: 61, z: 10 }
      return { reached: true }
    }
    if (method === 'pearls') {
      st.inventory.ender_pearl = 16
      return { pearls: 16, kills: 12 }
    }
    if (method === 'perceive') return { entities: [] }
    return { ok: true }
  }, { initScript: 'known.portal = { x: 0, y: 64, z: 0, dimension: "overworld" };' })

  await bridge.observe()
  await bridge.runPearlsStage()
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'explore' && c.params?.block === 'warped_nylium'),
    true,
    'wearing golden_boots must allow open explore(warped_nylium)'
  )
  assert.equal(
    bridge.calls.some((c: any) => c.method === 'pearls'),
    true,
    'finding warped_nylium with golden_boots must proceed to pearls hunting'
  )
})

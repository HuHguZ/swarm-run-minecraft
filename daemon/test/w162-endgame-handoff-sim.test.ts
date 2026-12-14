'use strict'
// Wave 162 offline behavioral Endgame handoff simulator (zero source-regex assertions):
// Verifies the full Nether -> Overworld -> Stronghold -> End -> KillDragon seam so once the bot
// leaves the Nether with 12+ pearls and 7 blaze rods it never stalls in endgame handoffs:
// 1) StrategicDirector: Nether (14 pearls + 7 rods, 0 beds) -> CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon
//    under both ND_GRAPH_END_ORDER='1' and default '0';
// 2) StrategicDirector: Nether (14 pearls + 7 rods, 4 beds, end_ready=true) -> CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon;
// 3) Real stages/end.ts (eyes + endkit + DONE.endkit + dragon): 14 pearls + 7 rods crafts 12 eyes preserving 2 pearls,
//    0-bed endkit with no local resources marks DONE.endkit()=true even before known.endPortal (no pre-stronghold deadlock),
//    and dragon enters End + wins with 0 beds via flexible combat;
// 4) Real stages/end.ts (pearls): attempt-1 goto after empty warped_nylium explore anchors explicit y in [36..84]
//    (fixes w161-l25-ne-run slot-2 climbing to y=116..121 above bastion);
// 5) Real stages/end.ts (dragon with 4 beds -> mid-fight bed depletion fallback) + endgame.ts shRouteChoice pricing.
import test = require('node:test')
import assert = require('node:assert/strict')
import { StrategicDirector, type DecisionRecord } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld, type WorldState } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { load, ready } from './campaign-seams-fixture'
import { shRouteChoice } from '../campaign/endgame'

function netherExitReadyWorld (opts: { beds: number, endReady: boolean }): WorldState {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 40, y: 64, z: -20 }
  s.health = 20
  s.hunger = 20
  s.tod = 2000
  s.facts.tod = fact(2000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 320, y: 64, z: -160 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 40, y: 64, z: -20 }, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(260, 'observed', 0)
  s.facts.bastions_exhausted = fact(true, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.end_ready = fact(opts.endReady, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 16, stone_tool: 3, iron: 0, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 10, food_points: 60, bucket: 1, water: 1, lighter: 1, obsidian: 10,
    beds: opts.beds, pearls: 14, rods: 7, powder: 0, eyes: 0, gold: 4, blocks: 128, shield: 1
  }
  s.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 2, stone_sword: 1, crafting_table: 1, stick: 8, oak_planks: 16,
    ender_pearl: 14, blaze_rod: 7, water_bucket: 1, flint_and_steel: 1, obsidian: 10,
    cooked_beef: 10, cobblestone: 128, shield: 1, ...(opts.beds > 0 ? { white_bed: opts.beds } : {})
  }
  return s
}

function createEndgameHandoffEnv (initial: WorldState, opts: { prepareEndSucceeds?: boolean } = {}) {
  const state = cloneWorld(initial)
  const executed: string[] = []
  const setFact = (k: string, v: any) => { state.facts[k] = fact(v, 'observed', state.elapsedMs) }
  const bump = (ms: number) => { state.elapsedMs += ms }

  const env: Environment = {
    async observe () { return cloneWorld(state) },
    now () { return state.elapsedMs },
    async sleep (ms: number) { bump(ms) },
    async cancel () {},
    async execute (command: SkillCommand): Promise<ExecutionResult> {
      const id = command.strategy || command.skill
      executed.push(id)
      switch (id) {
        case 'CraftEyes':
          bump(5_000)
          state.resources.eyes = 12
          state.resources.pearls = Math.max(0, (state.resources.pearls ?? 0) - 12)
          state.resources.rods = Math.max(0, (state.resources.rods ?? 0) - 6)
          state.inventory.ender_eye = 12
          state.inventory.ender_pearl = state.resources.pearls
          state.inventory.blaze_rod = state.resources.rods
          break
        case 'LeaveNether':
          bump(25_000)
          state.dimension = 'overworld'
          state.position = { x: 320, y: 64, z: -160 }
          break
        case 'PrepareEnd':
          bump(20_000)
          if (opts.prepareEndSucceeds === false) {
            return { outcome: 'FAILURE', reason: 'no sheep/villages nearby', events: [] }
          }
          setFact('end_ready', true)
          break
        case 'FindStronghold':
          bump(90_000)
          setFact('stronghold', true)
          setFact('end_portal', true)
          state.position = { x: 1420, y: 24, z: -880 }
          break
        case 'EnterEnd':
          bump(10_000)
          state.dimension = 'the_end'
          state.position = { x: 100, y: 49, z: 0 }
          state.resources.eyes = Math.max(0, (state.resources.eyes ?? 0) - 12)
          break
        case 'KillDragon':
          bump(60_000)
          setFact('dragon_dead', true)
          break
        default:
          return { outcome: 'FAILURE', reason: `unexpected strategy ${id}`, events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }
  return { env, state, executed }
}

async function runHandoff (
  sim: ReturnType<typeof createEndgameHandoffEnv>,
  registry: ReturnType<typeof speedrunRegistry>,
  maxTicks = 25
) {
  const decisions: DecisionRecord[] = []
  const director = new StrategicDirector(registry, sim.env, {
    goal: dragonGoal,
    record: d => decisions.push(d)
  })
  let stopped: string | undefined
  for (let i = 0; i < maxTicks; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  return { stopped, decisions }
}

test('W162-END-1: Nether (14 pearls + 7 rods, 0 beds) cleanly runs CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon', async () => {
  const prevOrder = process.env.ND_GRAPH_END_ORDER
  const prevGear = process.env.ND_END_GEAR_PRICE
  try {
    // 1a) ND_GRAPH_END_ORDER=1 with 0 beds and exhausted PrepareEnd -> flexible EnterEnd -> KillDragon
    process.env.ND_GRAPH_END_ORDER = '1'
    process.env.ND_END_GEAR_PRICE = '1'
    const regOrdered = speedrunRegistry({ eyes: 12, beds: 4 })
    const simOrdered = createEndgameHandoffEnv(netherExitReadyWorld({ beds: 0, endReady: false }), { prepareEndSucceeds: false })
    const rOrdered = await runHandoff(simOrdered, regOrdered)
    assert.equal(rOrdered.stopped, 'goal', `ND_GRAPH_END_ORDER=1 expected goal, got ${rOrdered.stopped}; executed=${simOrdered.executed.join(' -> ')}`)
    assert.equal(simOrdered.executed[0], 'CraftEyes', 'must craft eyes before leaving Nether')
    assert.equal(simOrdered.executed[1], 'LeaveNether', 'must leave Nether right after crafting 12 eyes')
    assert.ok(simOrdered.executed.includes('FindStronghold'), 'must locate stronghold')
    assert.ok(simOrdered.executed.includes('EnterEnd'), 'must enter End even with 0 beds when weapon present')
    assert.equal(simOrdered.state.facts.dragon_dead?.value, true)
    assert.equal(simOrdered.state.resources.pearls, 2, 'must preserve 2 spare pearls for End clutch/approach')

    // 1b) Default ND_GRAPH_END_ORDER=0 with 0 beds -> PrepareEnd marks end_ready=true -> FindStronghold -> EnterEnd -> KillDragon
    process.env.ND_GRAPH_END_ORDER = '0'
    const regDefault = speedrunRegistry({ eyes: 12, beds: 4 })
    const simDefault = createEndgameHandoffEnv(netherExitReadyWorld({ beds: 0, endReady: false }), { prepareEndSucceeds: true })
    const rDefault = await runHandoff(simDefault, regDefault)
    assert.equal(rDefault.stopped, 'goal', `default order expected goal, got ${rDefault.stopped}; executed=${simDefault.executed.join(' -> ')}`)
    assert.ok(simDefault.executed.indexOf('CraftEyes') < simDefault.executed.indexOf('LeaveNether'))
    assert.ok(simDefault.executed.indexOf('LeaveNether') < simDefault.executed.indexOf('FindStronghold'))
    assert.ok(simDefault.executed.indexOf('FindStronghold') < simDefault.executed.indexOf('EnterEnd'))
    assert.equal(simDefault.state.facts.dragon_dead?.value, true)
  } finally {
    if (prevOrder === undefined) delete process.env.ND_GRAPH_END_ORDER
    else process.env.ND_GRAPH_END_ORDER = prevOrder
    if (prevGear === undefined) delete process.env.ND_END_GEAR_PRICE
    else process.env.ND_END_GEAR_PRICE = prevGear
  }
})

test('W162-END-2: Nether (14 pearls + 7 rods, 4 beds, end_ready=true) runs direct CraftEyes -> LeaveNether -> FindStronghold -> EnterEnd -> KillDragon', async () => {
  const registry = speedrunRegistry({ eyes: 12, beds: 4 })
  const sim = createEndgameHandoffEnv(netherExitReadyWorld({ beds: 4, endReady: true }))
  const { stopped } = await runHandoff(sim, registry)

  assert.equal(stopped, 'goal', `expected goal, got ${stopped}; executed=${sim.executed.join(' -> ')}`)
  assert.deepEqual(
    sim.executed,
    ['CraftEyes', 'LeaveNether', 'FindStronghold', 'EnterEnd', 'KillDragon'],
    `expected direct 5-step endgame sequence, got ${sim.executed.join(' -> ')}`
  )
  assert.equal(sim.state.facts.dragon_dead?.value, true)
})

test('W162-END-3: real stages/end.ts crafts 12 eyes preserving 2 pearls, marks DONE.endkit=true on 0-bed stall before endPortal, and wins dragon fight with 0 beds', async () => {
  const state = ready({
    ender_pearl: 14,
    blaze_rod: 7,
    red_bed: 0,
    obsidian: 0,
    oak_boat: 0,
    bow: 0,
    spectral_arrow: 0,
    water_bucket: 1,
    cobblestone: 128
  })
  delete state.inventory.red_bed
  delete state.inventory.obsidian
  delete state.inventory.oak_boat
  delete state.inventory.bow
  delete state.inventory.spectral_arrow
  state.dimension = 'the_nether'

  const c = load(state, (method, p) => {
    if (method === 'craft') {
      if (p.item === 'blaze_powder') {
        const rodsUsed = Math.ceil((p.count || 2) / 2)
        state.inventory.blaze_rod = Math.max(0, (state.inventory.blaze_rod || 0) - rodsUsed)
        state.inventory.blaze_powder = (state.inventory.blaze_powder || 0) + rodsUsed * 2
      } else if (p.item === 'ender_eye') {
        const n = Math.min(p.count || 1, state.inventory.ender_pearl || 0, state.inventory.blaze_powder || 0)
        state.inventory.ender_pearl -= n
        state.inventory.blaze_powder -= n
        state.inventory.ender_eye = (state.inventory.ender_eye || 0) + n
      }
      return {}
    }
    if (method === 'structure' && p.mode === 'list') return { known: [] }
    if (method === 'stronghold' && p.mode === 'fill') {
      state.dimension = 'the_end'
      return { entered: true }
    }
    if (method === 'dragon') {
      return { dragon: { won: true, hpNow: 0 }, crystals: { left: 0 } }
    }
    return {}
  }, { ND_EYES_NEED: '12', ND_END_PEARL_RESERVE: '2' })

  // 1) CraftEyes in Nether: crafts 12 eyes, keeps 2 pearls in reserve
  await c.run('eyes')
  assert.equal(state.inventory.ender_eye, 12, 'must craft 12 eyes from 14 pearls + 7 rods')
  assert.equal(state.inventory.ender_pearl, 2, 'must preserve 2 pearls for End clutch/approach')

  // 2) In Overworld BEFORE stronghold/endPortal is discovered: 0 beds + no villages/sheep -> endkit marks DONE.endkit()=true
  state.dimension = 'overworld'
  c.known.portal = { x: 0, y: 64, z: 0 }
  c.known.endPortal = null
  c.hooks({ nightGuard: async () => {}, rest: async () => {} })
  await c.run('endkit')
  assert.equal(c.done('endkit'), true, 'DONE.endkit() must be true after exhausted 0-bed endkit even before known.endPortal')

  // 3) Once End portal room is found, dragon enters End with 0 beds (iron_sword present) and wins
  c.known.endPortal = { x: 1400, y: 24, z: -800 }
  state.pos = { x: 1400, y: 24, z: -800 }
  await c.run('dragon')
  assert.equal(c.known.dragonWon, true, 'must kill dragon with 0 beds via flexible mode')
  const dragonCall = c.calls.find((x: any) => x.method === 'dragon')
  assert.ok(dragonCall && dragonCall.params.flexible === true, 'dragon call must keep flexible=true')
  assert.equal(dragonCall.params.mode, 'dragon', '0 beds + 0 bow/arrows + unknown crystals must select mode=dragon')
})

test('W162-END-4: real stages/end.ts pearls anchors attempt-1 goto y in [36..84] (fixes w161 s2 climb to y=116..121)', async () => {
  // 4a) Mid-Nether y=63 -> goto uses y=63 (not undefined GoalNearXZ)
  const stateMid = ready()
  stateMid.dimension = 'the_nether'
  stateMid.pos = { x: 9, y: 63, z: 47 }
  stateMid.armor = { feet: 'golden_boots' }
  const cMid = load(stateMid, (method) => {
    if (method === 'explore') return { found: false }
    if (method === 'perceive') return { entities: [] }
    return {}
  }, { ND_EM_FAIL: '0' })
  cMid.known.portal = { x: 0, y: 64, z: 0 }
  await cMid.run('pearls')
  const gotoMid = cMid.calls.find((x: any) => x.method === 'goto')
  assert.ok(gotoMid, 'pearls attempt-1 must call goto after empty explore')
  assert.equal(gotoMid.params.y, 63, `expected goto y=63 at mid-Nether, got ${gotoMid.params.y}`)

  // 4b) High Nether y=110 -> goto clamps y to <=84 so bot descends instead of hitting ceiling y=121
  const stateHigh = ready()
  stateHigh.dimension = 'the_nether'
  stateHigh.pos = { x: 20, y: 110, z: 40 }
  stateHigh.armor = { feet: 'golden_boots' }
  const cHigh = load(stateHigh, (method) => {
    if (method === 'explore') return { found: false }
    if (method === 'perceive') return { entities: [] }
    return {}
  }, { ND_EM_FAIL: '0' })
  cHigh.known.portal = { x: 0, y: 64, z: 0 }
  await cHigh.run('pearls')
  const gotoHigh = cHigh.calls.find((x: any) => x.method === 'goto')
  assert.ok(gotoHigh, 'pearls attempt-1 must call goto at high y')
  assert.equal(gotoHigh.params.y, 84, `expected goto y clamped to 84 from y=110, got ${gotoHigh.params.y}`)
})

test('W162-END-5: real stages/end.ts dragon with 4 beds falls back seamlessly when beds deplete + shRouteChoice 8:1 link pricing', async () => {
  // 5a) shRouteChoice: distant stronghold with 10 obsidian + lighter chooses nether; without obsidian chooses walk; close chooses walk
  const farNether = shRouteChoice({
    pos: { x: 0, z: 0 }, stronghold: { x: 1600, z: 0 }, portal: { x: 10, z: 0 },
    dimension: 'overworld', obsidian: 10, hasIgniter: true, hasBoat: true, pickSwings: 400, shNether: true
  })
  assert.equal(farNether.route, 'nether', '1600 bl stronghold with 10 obsidian + igniter must use 8:1 Nether link')

  const farNoObs = shRouteChoice({
    pos: { x: 0, z: 0 }, stronghold: { x: 1600, z: 0 }, portal: { x: 10, z: 0 },
    dimension: 'overworld', obsidian: 0, hasDiamondPick: false, hasIgniter: true, hasBoat: true, shNether: true
  })
  assert.equal(farNoObs.route, 'walk', '1600 bl stronghold without 10 obsidian / diamond pick must walk')

  const closeSh = shRouteChoice({
    pos: { x: 0, z: 0 }, stronghold: { x: 300, z: 0 }, portal: { x: 10, z: 0 },
    dimension: 'overworld', obsidian: 10, hasIgniter: true, hasBoat: true, shNether: true
  })
  assert.equal(closeSh.route, 'walk', '300 bl stronghold (<= SH_NETHER_MIN) must walk directly')

  // 5b) Dragon stage with 4 beds: round 1 uses beds (no forced mode), beds deplete to 0 with hpNow=30 -> round 2 finishes in mode=dragon
  const state = ready({ red_bed: 4, ender_eye: 12 })
  state.dimension = 'the_end'
  state.pos = { x: 0, y: 64, z: 0 }
  let round = 0
  const c = load(state, (method) => {
    if (method === 'dragon') {
      round++
      if (round === 1) {
        state.inventory.red_bed = 0
        return { dragon: { won: false, hpNow: 30 }, crystals: { left: 2 } }
      }
      return { dragon: { won: true, hpNow: 0 }, crystals: { left: 2 } }
    }
    return {}
  })
  c.known.endPortal = { x: 1400, y: 24, z: -800 }
  await c.run('dragon')

  const dragonCalls = c.calls.filter((x: any) => x.method === 'dragon')
  assert.equal(dragonCalls.length, 2, 'must run bed round then finish round')
  assert.equal(dragonCalls[0].params.mode, undefined, 'round 1 with 4 beds must use default bed strategy')
  assert.equal(dragonCalls[1].params.mode, 'dragon', 'round 2 with 0 beds and dragon hp<=40 must finish in mode=dragon')
  assert.equal(c.known.dragonWon, true)
})

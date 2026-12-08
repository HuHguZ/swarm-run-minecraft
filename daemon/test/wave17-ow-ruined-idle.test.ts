'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import vm = require('node:vm')
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { bodySource, partSource, statementOf } from './source-fixture'
import { CAMPAIGN } from './campaign-source'
import { candidates, threatLevel, type TacticalState } from '../src/tactics/state'
import { routeStepsGather } from '../src/campaign/overworld-route/steps-gather'

test('a completed empty ruin does not send the bot through the portal lake for the same chest', async () => {
  for (const [done, expected] of [[true, ['structure']], [false, ['structure', 'goto', 'structure']]] as const) {
    const calls: string[] = []
    const ctx = {
      routeGo: async () => true, refresh: async () => {}, lighter: () => true,
      act: async (method: string) => { calls.push(method); return { status: 'done', detail: { done, took: {} } } }
    }
    const route = routeStepsGather(ctx, { caveMouth: null, golemEncounter: null }, {} as any)
    await route.stepRuin({ at: { x: -264, y: 68, z: -387 } })
    assert.deepEqual(calls, expected)
  }
})

// ============================================================================
// W17-1a & W17-1b: RSG ruinedPortal reads graphFacts + structureIron exhausts after 2 empty visits
// ============================================================================

test('W17-1a: ruinedPortal in honest RSG (campaignMap=null) reads graphFacts.ruined_portal_position and marks exhausted', async () => {
  const src = partSource(CAMPAIGN, 'strategy-bridge', { ts: true })
  const fnCode = statementOf(src, 'async function executeStrategy (')
  const routeSteps: any[] = []
  const facts: Record<string, any> = {
    ruined_portal_position: { status: 'known', value: { x: 42, y: 64, z: -18 }, source: 'observed', at: 1000, confidence: 1 }
  }
  const stageCalls: string[] = []
  const ctx: any = {
    process: { env: { ND_MAP: '0' } },
    setStrategyExecuting () {},
    setStrategyInterrupted () {},
    strategyInterrupted: false,
    died: false,
    known: { portal: null },
    stage: 'iron',
    routeStructureSeconds: 0,
    setRouteStructureSeconds () {},
    setRouteDeadline () {},
    setStage () {},
    structureEmptyFails: new Map(),
    campaignMap: () => null,
    graphFacts: facts,
    graphFact: (k: string, v: any) => { facts[k] = { status: 'known', value: v } },
    routeStep: async (s: any) => { routeSteps.push(s); return true },
    have: () => 0,
    lighter: () => 0,
    stageRun: (name: string) => async () => { stageCalls.push(name) },
    log () {}
  }
  vm.runInNewContext(transformSync(fnCode + '\nthis.exec = executeStrategy', { loader: 'ts' }).code, cjsContext(ctx))
  const ac = new AbortController()
  const res = await ctx.exec({ strategy: 'RuinedPortal', skill: 'ruinedPortal', params: {} }, ac.signal)
  assert.equal(res.outcome, 'SUCCESS')
  assert.equal(routeSteps.length, 1, 'must visit observed ruined_portal_position in RSG')
  assert.deepEqual(JSON.parse(JSON.stringify(routeSteps[0])), { kind: 'ruin', at: { x: 42, y: 64, z: -18 } })
  assert.deepEqual(stageCalls, [], 'must NOT call cast without water_bucket + lighter')
  assert.equal(facts.ruined_portal_exhausted?.value, true, 'must mark ruined_portal_exhausted so graph moves on')
})

test('W17-1b: structureIron marks shipwreck_exhausted after 2 empty visits to the same spot', async () => {
  const src = partSource(CAMPAIGN, 'strategy-bridge', { ts: true })
  const fnCode = statementOf(src, 'async function executeStrategy (')
  const facts: Record<string, any> = {
    shipwreck_position: { status: 'known', value: { x: -1, y: 64, z: -38 }, source: 'observed', at: 1000, confidence: 1 }
  }
  const ctx: any = {
    process: { env: { ND_MAP: '0' } },
    setStrategyExecuting () {},
    setStrategyInterrupted () {},
    strategyInterrupted: false,
    died: false,
    known: { portal: null },
    stage: 'iron',
    routeStructureSeconds: 0,
    setRouteStructureSeconds (v: number) { ctx.routeStructureSeconds = v },
    setRouteDeadline () {},
    setStage () {},
    structureEmptyFails: new Map(),
    gameClock: { now: () => 1000 },
    campaignMap: () => null,
    graphFacts: facts,
    graphFact: (k: string, v: any) => { facts[k] = { status: 'known', value: v } },
    routeStep: async () => false,
    log () {}
  }
  vm.runInNewContext(transformSync(fnCode + '\nthis.exec = executeStrategy', { loader: 'ts' }).code, cjsContext(ctx))
  const ac = new AbortController()
  const r1 = await ctx.exec({ strategy: 'ShipwreckIron', skill: 'structureIron', params: { kind: 'shipwreck' } }, ac.signal)
  assert.equal(r1.outcome, 'FAILURE')
  assert.equal(facts.shipwreck_exhausted, undefined, '1st empty visit keeps structure retryable')
  const r2 = await ctx.exec({ strategy: 'ShipwreckIron', skill: 'structureIron', params: { kind: 'shipwreck' } }, ac.signal)
  assert.equal(r2.outcome, 'FAILURE')
  assert.equal(facts.shipwreck_exhausted?.value, true, '2nd empty visit marks shipwreck_exhausted so graph falls through to MineIron')
})

// ============================================================================
// W17-1c: loopIdle trySurfaceOrWalk forces walkAway when surface returns out:true with 0 movement
// ============================================================================

test('W17-1c: loopIdle forces walkAway when toSurface returns true with 0 movement while sit.surface stays false', async () => {
  const idleFile = path.join(__dirname, '../campaign/loop/idle.ts')
  const idleReq = createRequire(idleFile)
  let walkCalls = 0
  let surfaceCalls = 0
  const st: any = { pos: { x: -7, y: 62, z: -36 }, health: 20, food: 20, dimension: 'overworld', tactics: { threatLevel: 0 } }
  const sitObj: any = { inWater: false, inLava: false, surface: false, night: false, dusk: false, foes: 0 }
  const idleCtx: any = {
    module: { exports: {} },
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    require (name: string) {
      if (name === '../state') return { state: st, sit: sitObj, died: false, known: {}, setStage () {} }
      if (name === '../log') return { log () {} }
      if (name === '../queries') return { dim: () => 'overworld', have: () => 0 }
      if (name === '../observe') return { refresh: async () => {}, sense: async () => {}, readMemory: async () => {} }
      if (name === '../act') return { act: async () => ({ status: 'done', detail: {} }) }
      if (name === '../danger') return { leaveWater: async () => true, answerThreat: async () => {} }
      if (name === '../flags') return { only: null, NIGHT_DOWN2: () => false }
      if (name === '../stages/table') return { STAGES: [], OTHER_WORLD: new Set() }
      if (name === '../nether-plan') return { rodsWanted: () => false, netherRetryState: () => '' }
      if (name === '../guards') return { nightGuard: async () => {} }
      if (name === '../travel') return {
        walkAway: async () => { walkCalls++; st.pos = { x: 40, y: 64, z: -36 }; sitObj.surface = true },
        returnFromNether: async () => {}
      }
      if (name === '../underground') return { toSurface: async () => { surfaceCalls++; return true } }
      if (name === '../nether-trip') return { continueFortressChoice: async () => false, changeNetherCause: async () => false, shouldBurrowInNether: () => ({ allow: false }) }
      return idleReq(name)
    }
  }
  vm.runInNewContext(bodySource(idleFile), cjsContext(idleCtx))
  const fails = new Map<string, any>([['RuinedPortal', { owPause: true, views: 0 }]])
  const loop: any = { fails, failureKey: (k: string) => k, cooling: () => true, resetPauses () {} }
  const flow = await idleCtx.module.exports.loopIdle(loop, [], 0)
  assert.equal(flow, 'continue')
  assert.equal(surfaceCalls, 1)
  assert.equal(walkCalls, 1, 'must call walkAway when toSurface reports out:true with 0 movement and !sit.surface')
})

// ============================================================================
// W17-1d: tactics/state Shield never outbids Eat at level 1 when foes.length === 0
// ============================================================================

test('W17-1d: hungry bot with shield and 0 foes picks Eat (never Shield) at threat level 1', () => {
  const st: TacticalState = {
    at: 0, health: 14, food: 11, armor: 0, weapon: true, shield: true,
    enemies: [], incomingProjectiles: 0,
    explosion: false, blast: null, lava: false, lavaAhead: false, lavaEscapePending: false,
    hotFloor: false, burning: false, drowning: false, criticalAir: false, waterEmergency: false,
    waterCeilingBlocked: false, waterEscape: false, inWater: false, embedded: false,
    dangerousFall: false, emergencyController: false, aerialCombat: false,
    fireResistance: false, fireResistancePotion: false, water: false,
    contact: false, canFight: true, escapeRoute: true, escapeExhausted: false, protectedEncounter: false,
    cover: false, shelter: null, blocks: 32, edible: true, hungry: true,
    portal: false, dimension: 'overworld', inWeb: false, inCloud: false,
    endermanExposed: false, netherHide: false, ghastEdge: false, wither: false, poison: false
  }
  const lvl = threatLevel(st)
  assert.equal(lvl, 1)
  const cands = candidates(st, lvl)
  assert.equal(cands.some(c => c.id === 'Shield'), false, 'Shield must NOT be offered with 0 threatening foes')
  assert.equal(cands[0]?.id, 'Eat', 'Eat must win when hungry with 0 foes')

  // With a threatening skeleton at 10 blocks, Shield IS still offered at level 1.
  const withFoe: TacticalState = {
    ...st,
    enemies: [{ id: 5, kind: 'skeleton', threatening: true, player: false, distance: 10, hit: 4 }]
  }
  const foeCands = candidates(withFoe, threatLevel(withFoe))
  assert.equal(foeCands.some(c => c.id === 'Shield'), true, 'Shield remains available when a threatening foe is present')

  // W17-1e (speedrun-piglin-pack-no-gold): 2 close melee piglins + 1 crossbow piglin (owGuard) -> Flee (100) must beat Shield!
  const piglinPack: TacticalState = {
    ...st,
    dimension: 'the_nether',
    health: 10,
    contact: true,
    canFight: false,
    owGuard: { id: 12, point: { x: 9, y: 64, z: 0 }, kind: 'piglin' },
    enemies: [
      { id: 10, kind: 'piglin', threatening: true, player: false, distance: 2.5, hit: 6 },
      { id: 11, kind: 'piglin', threatening: true, player: false, distance: 3.0, hit: 6 },
      { id: 12, kind: 'piglin', threatening: true, player: false, distance: 9.0, hit: 5 }
    ]
  }
  const packCands = candidates(piglinPack, 3)
  assert.equal(packCands[0]?.id, 'Flee', `Flee must outscore owGuard Shield under melee piglin pack, got ${packCands[0]?.id}`)

  // W17-1f: at 5 HP with 2 fast piglins at 6.6 blocks, CreateDistance/Flee must beat BlockOff!
  const lowHpPack: TacticalState = {
    ...st,
    dimension: 'the_nether',
    health: 5,
    contact: true,
    canFight: false,
    shelter: 'BlockOff',
    enemies: [
      { id: 10, kind: 'piglin', threatening: true, player: false, distance: 6.6, hit: 6 },
      { id: 11, kind: 'piglin', threatening: true, player: false, distance: 6.7, hit: 6 }
    ]
  }
  const lowHpCands = candidates(lowHpPack, 2)
  assert.notEqual(lowHpCands[0]?.id, 'BlockOff', `at 5 HP with 2 fast piglins at 6.6 bl., BlockOff must not outscore retreat, got ${lowHpCands[0]?.id}`)
})

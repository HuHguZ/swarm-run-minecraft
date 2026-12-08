'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import vm = require('node:vm')
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { bodySource, statementOf, declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { candidates, type TacticalState } from '../src/tactics/state'

// ============================================================================
// W24-1: iron stage smelts 5th ingot when spare raw_iron + wood are in hand
//        so spendIron() crafts a shield (w23-l2-ow slot-4@8.3m)
// ============================================================================

test('W24-1: iron stage smelts 5th spare raw_iron for shield when >=5 raw_iron and >=6 planks-equiv wood are in hand', async () => {
  const source = campaignTs()
  const ironStage = statementOf(source, "defStage('iron',")
  const inventory: Record<string, number> = {
    stone_pickaxe: 2, stick: 5, torch: 14, jungle_log: 3, oak_log: 1, raw_iron: 0
  }
  const pos = { x: 94, y: 15, z: -32 }
  let smeltMaxSeen = 0
  let spendCalls = 0
  const noop = async () => {}
  const ctx: any = {
    process: {
      env: {
        ND_OW_KIT_PICK: '1',
        ND_OW_KIT_SHIELD: '1',
        ND_OW_IRON_SNAKE: '1',
        ND_IRON_VISIBLE_LEGS: '1',
        ND_OW_IRON_MEMORY: '0',
        ND_OW_FAST_KIT: '1'
      }
    },
    OW_DEEP: true,
    OW_HEAR: false,
    castSurfaceFailed: false,
    fightGearWanted: false,
    known: {},
    skyLavaSeen: null,
    state: { inventory, pos, health: 20, food: 20, dimension: 'overworld' },
    sit: { surface: false, night: false, pickLeft: 240, free: 20 },
    died: false,
    strategyInterrupted: false,
    ironRuns: 0,
    ironLeg: 0,
    ironBlocked: new Set(),
    stage: 'iron',
    LOGS: /_(log|stem)$/,
    COBBLE: /^(cobblestone|cobbled_deepslate|blackstone)$/,
    FOOD: /^(cooked_)/,
    PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    ARMOR_SLOT: {},
    ARMOR_COST: {},
    FOOD_STOCK: 6,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => pos.y,
    dim: () => 'overworld',
    portalBuckets: () => 1,
    lighter: () => false,
    rodsNow: () => 0,
    fightReady: () => false,
    worn: () => true,
    gearWorth: () => ({ missing: false, take: false, line: '' }),
    weakAndHungry: () => false,
    owFastTrack: () => true,
    foodUnits: () => 10,
    woodNow: () => 4,
    goldOn: () => false,
    shieldOn: () => false,
    sense: noop,
    refresh: noop,
    readMemory: noop,
    cook: noop,
    quickHunt: noop,
    surfaceLavaSurvey: noop,
    setShaftWaterSeen: noop,
    fastIronAnchor: async () => true,
    earlyFlint: async () => true,
    descend: noop,
    listenForLava: noop,
    lightUp: noop,
    recoverGuard: noop,
    mineSeenAll: noop,
    unclutter: noop,
    spares: noop,
    nightHold: () => false,
    toSurface: async () => false,
    nightGuard: noop,
    lumber: noop,
    mobInTheWay: async () => false,
    bucketOnTheWay: noop,
    torches: noop,
    ironToSmelt: () => 4,
    smeltAll: async (_from: string, _into: string, opts: any = {}) => {
      if (_from === 'raw_iron') smeltMaxSeen = Math.max(smeltMaxSeen, opts.max ?? 0)
    },
    spendIron: async () => { spendCalls++ },
    wearGold: noop,
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'tunnel') {
        inventory.raw_iron = 6
        return { status: 'done', detail: { walked: params.length || 16, dug: 20, ores: [] } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.iron = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(ironStage, { loader: 'ts' }).code, ctx)

  await ctx.iron()
  assert.equal(smeltMaxSeen, 5, 'must smelt 5 ingots (4 portalCore + 1 spare shield ingot) when raw_iron=6 and logs=4')
  assert.equal(spendCalls, 1)
})

// ============================================================================
// W24-2: danger.ts never waits(8s) after TACTICAL-interrupted shelter or
//        damaged refuge, and uses cover/rush vs unshielded cave skeletons
// ============================================================================

test('W24-2: danger.ts skips wait(8s) on damaged refuge / TACTICAL shelter and takes cover vs unshielded cave skeleton', async () => {
  const dangerFile = path.join(__dirname, '../campaign/danger.ts')
  const dangerReq = createRequire(dangerFile)
  const calls: Array<{ skill: string; params: any }> = []
  const st: any = { pos: { x: 94, y: 40, z: 7 }, health: 10, food: 16, dimension: 'overworld', inventory: {}, offHand: null }
  const sitObj: any = {
    inWater: false, inLava: false, onFire: false, surface: false, foes: 1, buried: false,
    armed: true, verdict: 'уходить',
    fight: { first: { name: 'skeleton', ranged: true, dist: 9 }, order: [{ name: 'skeleton', ranged: true, dist: 9 }] }
  }
  const dangerCtx: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === './state') return {
        state: st, sit: sitObj, refugeSeenAt: 0, lastRefuge: null, died: false, fighting: false, dangerZone: null,
        setDangerZone () {}, setFighting () {}, setLastRefuge () {}, setRefugeSeenAt () {}, strategyInterrupted: false
      }
      if (name === './log') return { log () {} }
      if (name === './queries') return { have: () => 0, y: () => st.pos.y, dim: () => 'overworld', RAW: /raw/, FOOD: /cooked/ }
      if (name === './observe') return { acceptResult () {}, sense: async () => {}, nearWalkers: async () => 1 }
      if (name === './act') return {
        act: async (skill: string, params: any = {}) => {
          calls.push({ skill, params })
          if (skill === 'shelter') return { status: 'interrupted', code: 'TACTICAL', detail: { sealed: false } }
          if (skill === 'tunnel') return { status: 'done', detail: { walked: 0 } }
          return { status: 'done', detail: { how: 'box', stayed: true } }
        }
      }
      if (name === './travel') return { walkAway: async () => ({ status: 'done' }), awayFrom: async () => {} }
      if (name === './guards') return { closedShelter: () => false }
      if (name === './kit') return { eatTo: async () => {}, ensurePick: async () => {} }
      if (name === './underground') return { toSurface: async () => false }
      if (name === './rpc') return { call: async () => ({}), sleep: async () => {} }
      return dangerReq(name)
    }
  }
  vm.runInNewContext(bodySource(dangerFile), cjsContext(dangerCtx))
  const danger = dangerCtx.module.exports

  // Part A: refuge took damage (15 -> 10) — tunnelAway must NOT call wait(8)!
  calls.length = 0
  await danger.tunnelAway('NO_FOOD', { stayed: true, how: 'box', hp0: 15, hp: 10 })
  assert.ok(!calls.some(c => c.skill === 'wait'), 'must NOT stand in wait(8) when refuge took damage (box unsealed)')

  // Part B: refuge stayed intact (10 -> 10), but shelter(enter) gets TACTICAL-interrupted — must NOT call wait(8)!
  calls.length = 0
  const ok = await danger.tunnelAway('NO_FOOD', { stayed: true, how: 'box', hp0: 10, hp: 10 })
  assert.equal(ok, false, 'must return false on TACTICAL-interrupted shelter')
  assert.ok(!calls.some(c => c.skill === 'wait'), 'must NOT stand in wait(8) after TACTICAL-interrupted shelter')

  // Part C: distant cave skeleton (dist=9) without shield at hp=18 — answerThreat must open with refugeRun, NOT flee!
  calls.length = 0
  st.health = 18
  await danger.answerThreat('arrow', 'skeleton')
  assert.equal(calls[0]?.skill, 'refuge', 'must take cover via refuge first against distant unshielded cave skeleton')
})

// ============================================================================
// W24-3: tactics/state prefers BlockOff cover over open-cave Fight against a
//        distant unshielded skeleton at <=14 HP or under arrow fire
// ============================================================================

test('W24-3: tactics candidates picks BlockOff over Fight vs distant unshielded skeleton at hp<=14, keeps Fight up close', () => {
  const base: TacticalState = {
    dimension: 'overworld',
    at: 1000,
    health: 12,
    food: 16,
    armor: 0,
    weapon: true,
    shield: false,
    enemies: [{ id: 1, kind: 'skeleton', distance: 9, player: false, threatening: true, hit: 4 }],
    incomingProjectiles: 1,
    burning: false,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 32,
    water: true,
    edible: true,
    canFight: true,
    contact: true,
    shelter: 'BlockOff',
    buildCostHp: 2,
    protectedEncounter: false
  }
  const distant = candidates(base, 2)
  assert.equal(distant[0]?.id, 'BlockOff', `expected BlockOff over Fight against distant unshielded skeleton at hp=12, got ${distant[0]?.id}`)

  const close = candidates({
    ...base,
    health: 16,
    incomingProjectiles: 0,
    enemies: [{ id: 1, kind: 'skeleton', distance: 3, player: false, threatening: true, hit: 4 }]
  }, 2)
  assert.equal(close[0]?.id, 'Fight', `expected Fight when already in close range (d=3, hp=16), got ${close[0]?.id}`)
})

// ============================================================================
// W24-4: loop/select stops 1737x deepCast infinite loop on 0 pickaxes and
//        after empty stall at same cell (w23-l3-fullrun slot-3 WATCHDOG:food)
// ============================================================================

test('W24-4: loopSelect does not redirect ScoutLava to deepCast without pickaxe/wood or after stalled redirect', async () => {
  const selectFile = path.join(__dirname, '../campaign/loop/select.ts')
  const selectReq = createRequire(selectFile)
  let deepCastCalls = 0
  const inv: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, oak_planks: 1 }
  const st: any = { pos: { x: 275, y: -21, z: -205 }, health: 20, food: 11, dimension: 'overworld', inventory: inv, tactics: { threatLevel: 0 } }
  const sitObj: any = { surface: false, inLava: false, foes: 0 }
  const woodStage = { name: 'wood', needed: () => true, ready: () => true, defer: () => false }
  const scoutStage = { name: 'cast', pauseKey: 'ScoutLava', needed: () => true, ready: () => true, defer: () => false }
  const selectCtx: any = {
    module: { exports: {} },
    process: { env: { ND_OW_DEEP_LAVA: '1' } },
    require (name: string) {
      if (name === '../flags') return { only: null, EYES_NEED: 12, OW_DEEP: true }
      if (name === '../state') return {
        state: st, sit: sitObj, memorySnapshot: null, died: false, known: { portal: null }, fightGearWanted: false,
        homeForGearState: null, blazeDugInAt: -Infinity, skyLavaSeen: null,
        setBlazeDugInAt () {}, setHomeForGearState () {}, setStage () {}
      }
      if (name === '../log') return { log () {} }
      if (name === '../observe') return { refresh: async () => {}, sense: async () => {} }
      if (name === '../queries') return {
        have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
        y: () => st.pos.y, dim: () => 'overworld', pearlsNow: () => 0, foodUnits: () => 0, goldOn: () => false,
        lighter: () => true
      }
      if (name === '../stages/table') return {
        STAGES: [woodStage, scoutStage], OTHER_WORLD: new Set(), weakAndHungry: () => false,
        READY: { nether: () => false }, netherLack: () => '', fightReady: () => false, fightLack: () => '',
        stageRun: () => async () => {}
      }
      if (name === '../nether-plan') return { eyesWant: () => 12, bastionPearlsPending: () => false, rodsWanted: () => false, netherRetryState: () => '' }
      if (name === '../act') return { act: async () => ({ status: 'done' }) }
      if (name === '../danger') return { leaveWater: async () => {}, boxAndDown: async () => false, markSealedBurrow () {}, inSealedBurrow: () => false }
      if (name === '../travel') return { returnFromNether: async () => {} }
      if (name === '../kit') return { craft: async () => false, ensurePick: async () => {} }
      if (name === '../deep-cast') return { deepCast: async () => { deepCastCalls++ } }
      if (name === '../nether-trip') return {
        continueFortressChoice: async () => false, replenishNetherSupply: async () => ({ ready: false }),
        goldUp: async () => {}, ensureNearGoldBoots: async () => {}, shouldBurrowInNether: () => ({ allow: false }),
        tryNetherPickRecovery: async () => ({ recovered: false })
      }
      if (name === '../strategy-bridge') return {
        intelligence: { select: async () => ({ stage: scoutStage, strategy: { id: 'ScoutLava' } }), wrap: (x: any) => x }
      }
      if (name === '../../src/game-clock') return { now: () => 1000 }
      return selectReq(name)
    }
  }
  vm.runInNewContext(bodySource(selectFile), cjsContext(selectCtx))
  const { loopSelect } = selectCtx.module.exports
  const loop: any = { fails: new Map(), failureKey: (k: string) => k, cooling: () => false, netherThreatWaits: 0 }

  // Case A: 0 pickaxes + 1 plank -> MUST NOT call deepCast; must route to wood stage!
  const r1 = await loopSelect(loop)
  assert.equal(deepCastCalls, 0, 'must NEVER redirect to deepCast with 0 pickaxes and 1 plank')
  assert.equal(r1.s?.name, 'wood', 'must select wood stage when underground without pickaxe/wood')

  // Case B: has pickaxe, deepCast stalls (<4 bl. moved) -> calls deepCast ONCE, then stops redirecting at same spot!
  inv.stone_pickaxe = 1
  const r2 = await loopSelect(loop)
  assert.equal(r2, 'continue')
  assert.equal(deepCastCalls, 1)
  const r3 = await loopSelect(loop)
  assert.equal(deepCastCalls, 1, 'must NOT repeat stalled deepCast redirect from the exact same underground spot')
  assert.equal(r3.s?.pauseKey, 'ScoutLava')
})

// ============================================================================
// W24-5: deepCast exits immediately and calls toSurface when 0 pickaxes remain
// ============================================================================

test('W24-5: deepCast calls toSurface and exits cleanly with 0 descend/tunnel calls when 0 pickaxes remain after spares', async () => {
  const source = campaignTs()
  const deepCastCode = declarationsOf(source, 'deepBad', 'deepCast')
  let descendCalls = 0
  let tunnelCalls = 0
  let surfaceCalls = 0
  const inventory: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, oak_planks: 1 }
  const ctx: any = {
    process: { env: {} },
    OW_HEAR: false,
    DEEP_Y: -54,
    died: false,
    strategyInterrupted: false,
    deepLava: null,
    heardLava: null,
    descendLava: null,
    known: { portal: null, lava: null },
    state: { pos: { x: 275, y: -21, z: -205 }, health: 20, food: 11, inventory },
    sit: { surface: false, pickLeft: 0 },
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    y: () => ctx.state.pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => false,
    lavaBad: () => false,
    setDeepLava: () => {},
    setHeardLava: () => {},
    setWaterDeepFailAt: () => {},
    log: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    mobInTheWay: async () => false,
    cavesFoes: () => null,
    recoverGuard: async () => {},
    unclutter: async () => {},
    spares: async () => {},
    craft: async () => false,
    sticks: async () => {},
    toSurface: async () => { surfaceCalls++; return true },
    descend: async () => { descendCalls++ },
    castForKit: async () => ({ status: 'done', detail: {} }),
    ensurePreNetherKit: async () => {},
    deepWater: async () => {},
    gameClock: { now: () => 0 },
    act: async (method: string) => {
      if (method === 'tunnel') tunnelCalls++
      return { status: 'failed', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(deepCastCode + '\nthis.deepCast = deepCast', { loader: 'ts' }).code, c)

  await c.deepCast()
  assert.equal(descendCalls, 0, 'must NOT call descend bare-handed with 0 pickaxes')
  assert.equal(tunnelCalls, 0, 'must NOT call tunnel bare-handed on deepslate with 0 pickaxes')
  assert.equal(surfaceCalls, 1, 'must climb to surface to replenish wood/pickaxe')
})

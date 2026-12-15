'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import vm = require('node:vm')
import { transformSync } from 'esbuild'
import { cjsContext } from './cjs-context'
import { declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { threatLevel, candidates, type TacticalState } from '../src/tactics/state'

// ============================================================================
// W27-1 (P0 — w26-l3-fullrun slot-4@124m): obsidian stage steps up 1 block to
//        y=-53 and probes 4 blocks forward when tunnel hits y=-55 lava below,
//        and suppresses listen:16 after a stopped tunnel so sound doesn't loop
// ============================================================================

test('W27-1: obsidian stage steps up to y=-53 on floor lava hit and sets hearOff after stopped tunnel', async () => {
  const source = campaignTs()
  const obsBlock = source.slice(source.indexOf("defStage('obsidian'"), source.indexOf("defStage('portal'"))
  const tunnels: Array<{ direction: string; length: number }> = []
  let listenCalls = 0
  let obsCalls = 0
  const pos = { x: 385, y: -54, z: -406 }
  const ctx: any = {
    process: { env: {} },
    OW_HEAR: true,
    died: false,
    strategyInterrupted: false,
    known: { portal: false, lava: null },
    state: { pos, health: 20, food: 20 },
    sit: { surface: false, foes: 0, work: {} },
    have: (re: any) => {
      const inv: Record<string, number> = { diamond_pickaxe: 1, water_bucket: 1, flint_and_steel: 1, obsidian: 0 }
      if (typeof re === 'string') return inv[re] || 0
      return Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0)
    },
    y: () => pos.y,
    dim: () => 'overworld',
    lighter: () => true,
    log: () => {},
    sense: async () => {},
    recoverGuard: async () => {},
    unclutter: async () => {},
    smeltAll: async () => {},
    spendIron: async () => {},
    readMemory: async () => {},
    descend: async () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'obsidian') {
        obsCalls++
        if (obsCalls >= 2) {
          // After step-up + 4-block probe exposed the lava cavern, obsidian succeeds!
          ctx.have = (re: any) => (re === 'obsidian' ? 10 : 1)
          return { status: 'done', detail: { got: 10 } }
        }
        return { status: 'done', detail: { stopped: 'не вижу ни лавы-источника, ни обсидиана, который можно ломать, в 24 блоках' } }
      }
      if (method === 'portal' && params.listen) {
        listenCalls++
        return { status: 'done', detail: { heard: [{ dir: 'east', dist: 2 }] } }
      }
      if (method === 'tunnel') {
        tunnels.push({ direction: params.direction, length: params.length })
        if (params.direction === 'east' && params.length === 24) {
          return { status: 'done', detail: { walked: 0, dug: 0, stopped: 'лава на 386,-55,-406 (в 1 впереди снизу) — не копаю' } }
        }
        if (params.direction === 'up') { pos.y = -53; return { status: 'done', detail: { walked: 1, dug: 1 } } }
        if (params.direction === 'east' && params.length === 4) { pos.x += 4; return { status: 'done', detail: { walked: 4, dug: 8 } } }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_name: string, _ready: any, fn: any) => { ctx._fn = fn }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(obsBlock, { loader: 'ts' }).code, c)

  await c._fn()
  assert.equal(listenCalls, 1)
  assert.deepEqual(tunnels, [
    { direction: 'east', length: 24 },
    { direction: 'up', length: 1 },
    { direction: 'east', length: 4 }
  ], 'must step up 1 block to y=-53 and probe 4 blocks east to expose y=-55 aquifer lava')
  assert.equal(obsCalls, 2, 'second obsidian call must run right after exposing lava cavern')
})

// ============================================================================
// W27-2 (P0 — w26-l3-fullrun slot-4@146m & slot-3@59m): obsidian stage refuses
//        to smelt in open dark y=-54 cave AND returns instead of spinning dry
//        tunnels at y=-2 when descent to -54 is blocked
// ============================================================================

test('W27-2: obsidian skips open-cave smelt at y=-54 and exits cleanly if descent stays above y=-42', async () => {
  const source = campaignTs()
  const obsBlock = source.slice(source.indexOf("defStage('obsidian'"), source.indexOf("defStage('portal'"))

  // Part A: open cave at y=-54 with raw_gold×5 + bucket×1 must NOT smelt in the open!
  let smeltCalls = 0
  let obsCallsA = 0
  const ctxA: any = {
    process: { env: {} },
    OW_HEAR: false,
    died: false,
    strategyInterrupted: false,
    known: { portal: false, lava: null },
    state: { pos: { x: 344, y: -54, z: -250 }, health: 20, food: 20 },
    sit: { surface: false, foes: 0, work: { sealed: false } },
    have: (re: any) => {
      const inv: Record<string, number> = { raw_gold: 5, bucket: 1, water_bucket: 1, diamond_pickaxe: 1, obsidian: obsCallsA > 0 ? 10 : 0 }
      if (typeof re === 'string') return inv[re] || 0
      return Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0)
    },
    y: () => -54,
    dim: () => 'overworld',
    lighter: () => true,
    log: () => {},
    sense: async () => {},
    recoverGuard: async () => {},
    unclutter: async () => {},
    smeltAll: async () => { smeltCalls++ },
    spendIron: async () => {},
    readMemory: async () => {},
    descend: async () => {},
    act: async (method: string) => {
      if (method === 'obsidian') { obsCallsA++; return { status: 'done', detail: { got: 10 } } }
      return { status: 'done', detail: {} }
    },
    defStage: (_name: string, _ready: any, fn: any) => { ctxA._fn = fn }
  }
  const cA = cjsContext(withSetters(ctxA))
  vm.createContext(cA)
  vm.runInContext(transformSync(obsBlock, { loader: 'ts' }).code, cA)
  await cA._fn()
  assert.equal(smeltCalls, 0, 'must NEVER smelt raw_gold in open unsealed dark cave at y=-54')

  // Part B: descent stalls at y=-2 with no nearby lava -> must NOT run 10x obsidian at y=-2!
  let descendCalls = 0
  let obsCallsB = 0
  const ctxB: any = {
    ...ctxA,
    state: { pos: { x: 411, y: -2, z: -432 }, health: 20, food: 20 },
    have: (re: any) => {
      const inv: Record<string, number> = { water_bucket: 1, diamond_pickaxe: 1, obsidian: 0 }
      if (typeof re === 'string') return inv[re] || 0
      return Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0)
    },
    y: () => -2,
    descend: async () => { descendCalls++ },
    act: async (method: string) => {
      if (method === 'obsidian') obsCallsB++
      return { status: 'done', detail: {} }
    },
    defStage: (_name: string, _ready: any, fn: any) => { ctxB._fn = fn }
  }
  const cB = cjsContext(withSetters(ctxB))
  vm.createContext(cB)
  vm.runInContext(transformSync(obsBlock, { loader: 'ts' }).code, cB)
  await cB._fn()
  assert.equal(descendCalls, 3, 'must retry descent up to 3x with lateral bypass')
  assert.equal(obsCallsB, 0, 'must NEVER run dry obsidian calls at y=-2 when descent stalled above y=-42')
})

// ============================================================================
// W27-3 (P0 — w26-l3-fullrun slot-4@44m): deepCast sets hearOff after
//        blacklisting deepLava so listen:16 doesn't steer straight back into it
// ============================================================================

test('W27-3: deepCast suppresses listen:16 after blacklisting bad deepLava so tunnel rotates away', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'deepBad', 'deepCast')
  let listenCalls = 0
  const tunnelDirs: string[] = []
  const ctx: any = {
    process: { env: { ND_OW_KIT_FRAME: '1' } },
    OW_HEAR: true,
    DEEP_Y: -54,
    died: false,
    strategyInterrupted: false,
    descendLava: null,
    deepLava: { x: 6, y: -55, z: -150 },
    heardLava: null,
    known: { portal: false, lava: null },
    state: { pos: { x: 7, y: -54, z: -150 }, health: 20, food: 20 },
    sit: { surface: false, pickLeft: 200 },
    LOGS: /_log$/,
    COBBLE: /^cobblestone$/,
    have: (re: any) => {
      const inv: Record<string, number> = { water_bucket: 1, flint_and_steel: 1, iron_pickaxe: 1, cobblestone: 64 }
      if (typeof re === 'string') return inv[re] || 0
      return Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0)
    },
    y: () => -54,
    dim: () => 'overworld',
    lighter: () => true,
    near3: () => true,
    lavaBad: () => false,
    log: () => {},
    refresh: async () => {},
    readMemory: async () => {},
    stopLava: async () => null,
    recoverGuard: async () => {},
    unclutter: async () => {},
    spares: async () => {},
    craft: async () => false,
    sticks: async () => {},
    ensurePreNetherKit: async () => {},
    descend: async () => {},
    toSurface: async () => true,
    mobInTheWay: async () => false,
    cavesFoes: () => false,
    deepWater: async () => false,
    toHeardLava: async () => null,
    setDeepLava: (v: any) => { ctx.deepLava = v },
    setWaterDeepFailAt: () => {},
    gameClock: { now: () => 1000 },
    castForKit: async () => ({
      status: 'done',
      detail: { cast: [], stopped: 'места на берегу нет: берег не твёрдый (10)' }
    }),
    act: async (method: string, params: any = {}) => {
      if (method === 'portal' && params.listen) {
        listenCalls++
        return { status: 'done', detail: { heard: [{ dir: 'west', dist: 2, below: true }] } }
      }
      if (method === 'tunnel') {
        tunnelDirs.push(params.direction)
        ctx.known.portal = true
        return { status: 'done', detail: { walked: 16, dug: 32 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.deepCast = deepCast', { loader: 'ts' }).code, c)

  await c.deepCast()
  assert.equal(listenCalls, 0, 'hearOff must suppress immediate listen:16 right after blacklisting deepLava')
  assert.deepEqual(tunnelDirs, ['east'], 'must tunnel in rotated direction instead of slamming west into blacklisted lava')
})

// ============================================================================
// W27-4 (P0 — w26-l3-fullrun slot-1@107..110m): recoverGuard never dives back
//        down to a y=-54 portal for a non-existent base chest while climbing
//        bare-handed for wood
// ============================================================================

test('W27-4: recoverGuard does not dive down to y=-54 portal when baseStocked is false or |dy| > 16', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'baseStocked', 'recoverGuard')
  const acts: Array<{ method: string; params: any }> = []
  const runCase = async (stocked: boolean, botY: number) => {
    acts.length = 0
    const ctx: any = {
      process: { env: {} },
      died: false,
      resting: false,
      lostBag: null,
      lostAt: null,
      known: { portal: { x: -38, y: -54, z: -6 } },
      state: { pos: { x: -13, y: botY, z: 0 }, health: 20, food: 20 },
      sit: { night: false, surface: false, foes: 0 },
      have: () => 0,
      dim: () => 'overworld',
      y: () => botY,
      portalFar: () => 26,
      log: () => {},
      refresh: async () => {},
      sense: async () => {},
      rest: async () => {},
      homeLeash: async () => {},
      nightGuard: async () => {},
      afterRefuge: async () => {},
      setDied: () => {},
      act: async (method: string, params: any = {}) => {
        acts.push({ method, params })
        return { status: 'done', detail: {} }
      }
    }
    const c = cjsContext(withSetters(ctx))
    vm.createContext(c)
    vm.runInContext(transformSync(code + `\nbaseStocked = ${stocked};\nthis.recoverGuard = recoverGuard`, { loader: 'ts' }).code, c)
    await c.recoverGuard()
    return [...acts]
  }

  // Case 1: unstocked portal at y=-54 while bot climbed to y=0 -> NO goto, NO chest_take!
  const a1 = await runCase(false, 0)
  assert.equal(a1.filter(x => x.method === 'goto' || x.method === 'chest_take').length, 0, 'unstocked portal must never trigger goto/chest_take')

  // Case 2: even if stocked, portal 54 blocks below (|dy| = 54 > 16) -> NO dive back down!
  const a2 = await runCase(true, 0)
  assert.equal(a2.filter(x => x.method === 'goto' || x.method === 'chest_take').length, 0, 'portal >16 bl. below must never pull climbing bot back down')

  // Case 3: stocked portal on same level (y=-50, |dy| = 4 <= 16) -> ALLOWED!
  const a3 = await runCase(true, -50)
  assert.equal(a3.filter(x => x.method === 'chest_take').length, 1, 'stocked nearby portal on same elevation still fetches chest')
})

// ============================================================================
// W27-5 (P0 — w26-l3-fullrun slot-1@110m Witch & slot-2@43m Skeleton):
//        afterRefuge skips boxAndDown on NO_BLOCKS/witch; answerThreat flees
//        witch (never shield/box), and digs 2-deep shelter vs unshielded
//        skeleton at hp<=8
// ============================================================================

test('W27-5: danger.ts breaks NO_BLOCKS/witch loop and digs shelter vs unshielded skeleton at hp<=8', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'ENV_DAMAGE', 'afterRefuge', 'refugeRun', 'markSealedBurrow', 'resetSealedBurrow', 'inSealedBurrow', 'defenseOwnsBody', 'respondToThreat', 'answerThreat')

  const makeCtx = (opts: { foe: string; ranged: boolean; hp: number; food: number; hasFood: boolean; hasPick: boolean; hasShield: boolean; refugeCode?: string }) => {
    const calls: Array<{ method: string; params: any }> = []
    const ctx: any = {
      process: { env: {} },
      died: false,
      fighting: false,
      lastSealedBurrowAt: -Infinity,
      lastSealedBurrowPos: null,
      state: { pos: { x: 70, y: 73, z: -50 }, health: opts.hp, food: opts.food, offHand: opts.hasShield ? [{ name: 'shield' }] : [] },
      sit: {
        surface: true,
        inWater: false,
        inLava: false,
        foes: 1,
        armed: true,
        verdict: 'уходить',
        first: { name: opts.foe, dist: 7, ranged: opts.ranged, swelling: false },
        fight: { order: [{ name: opts.foe, dist: 7, ranged: opts.ranged }] },
        work: {}
      },
      FOOD: /^bread$/,
      RAW: /^porkchop$/,
      have: (re: any) => {
        const inv: Record<string, number> = {
          ...(opts.hasFood ? { bread: 7 } : {}),
          ...(opts.hasPick ? { stone_pickaxe: 1 } : {}),
          ...(opts.hasShield ? { shield: 1 } : {})
        }
        if (typeof re === 'string') return inv[re] || 0
        return Object.entries(inv).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0)
      },
      dim: () => 'overworld',
      y: () => 73,
      log: () => {},
      refresh: async () => {},
      sense: async () => {},
      setFighting: (v: boolean) => { ctx.fighting = v },
      tunnelAway: async () => false,
      nearWalkers: async () => 1,
      boxAndDown: async () => { calls.push({ method: 'boxAndDown', params: {} }); return true },
      closedShelter: (r: any) => !!(r && r.detail && r.detail.sealed),
      fightOrLeave: async (p: any) => { calls.push({ method: 'fightOrLeave', params: p }) },
      awayFromWater: async () => {},
      gameClock: { now: () => 1000 },
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'refuge') return { status: 'done', detail: { code: opts.refugeCode || 'OK', how: 'flee', hp: opts.hp } }
        if (method === 'shelter') return { status: 'done', detail: { sealed: true } }
        return { status: 'done', detail: {} }
      }
    }
    const c = cjsContext(withSetters(ctx))
    vm.createContext(c)
    vm.runInContext(transformSync(code + '\nthis.answerThreat = answerThreat; this.refugeRun = refugeRun', { loader: 'ts' }).code, c)
    return { c, calls }
  }

  // 5a: slot-1@110m — refugeRun returns NO_BLOCKS vs witch (0 pickaxes, bread×7) -> skips boxAndDown, flees & eats!
  const t1 = makeCtx({ foe: 'witch', ranged: true, hp: 7, food: 17, hasFood: true, hasPick: false, hasShield: false, refugeCode: 'NO_BLOCKS' })
  t1.c.sit.surface = false
  await t1.c.refugeRun('мало хп (7), врагов 1')
  assert.equal(t1.calls.filter(x => x.method === 'boxAndDown').length, 0, 'must NOT call boxAndDown after NO_BLOCKS / vs witch')
  assert.ok(t1.calls.some(x => x.method === 'flee'), 'must flee out of witch throw range')
  assert.ok(t1.calls.some(x => x.method === 'eat'), 'must eat bread after fleeing witch at hp 7')

  // 5b: answerThreat at hp=7 vs witch -> flees immediately (no shield/box loop)
  const t2 = makeCtx({ foe: 'witch', ranged: true, hp: 7, food: 16, hasFood: true, hasPick: false, hasShield: true })
  await t2.c.answerThreat('magic', 'witch')
  assert.ok(t2.calls.some(x => x.method === 'flee'), 'must flee witch at hp 7')
  assert.equal(t2.calls.filter(x => x.method === 'refuge').length, 0, 'must not call refuge box vs witch at hp 7')

  // 5c: answerThreat at hp=16 vs witch WITH shield -> must NOT raise shield:always (potions bypass shield!)
  const t3 = makeCtx({ foe: 'witch', ranged: true, hp: 16, food: 20, hasFood: true, hasPick: true, hasShield: true })
  await t3.c.answerThreat('magic', 'witch')
  const shieldFight = t3.calls.find(x => x.method === 'fightOrLeave' && x.params?.shield === 'always')
  assert.equal(shieldFight, undefined, 'must NOT use shield:always branch against a witch')

  // 5d: slot-2@43m — unshielded vs skeleton at hp=8 with stone_pickaxe -> digs 2-deep shelter before open flee!
  const t4 = makeCtx({ foe: 'skeleton', ranged: true, hp: 8, food: 8, hasFood: false, hasPick: true, hasShield: false })
  await t4.c.answerThreat('arrow', 'skeleton')
  const sh = t4.calls.find(x => x.method === 'shelter' && x.params?.mode === 'enter' && x.params?.depth === 2)
  assert.ok(sh, 'unshielded vs skeleton at hp<=8 must dig 2-deep shelter under feet instead of fleeing on steep slope')
  assert.equal(t4.calls.filter(x => x.method === 'refuge').length, 0, 'sealed 2-deep shelter returns without exposing bot to refuge flee')
})

// ============================================================================
// W27-6 (P0 — w26-l3-fullrun slot-1): tactics/state.ts escalates witch threat
//        to level 3 at hp<=10 and never proposes Shield when only foe is witch
// ============================================================================

test('W27-6: tactics/state escalates witch within 12 bl. to level 3 at hp<=10 and omits useless Shield vs witch', () => {
  const base: TacticalState = {
    dimension: 'overworld',
    at: 1000,
    health: 10,
    food: 20,
    armor: 6,
    weapon: true,
    shield: true,
    enemies: [{ id: 7, kind: 'witch', distance: 9, player: false, threatening: true, hit: 6 }],
    incomingProjectiles: 1,
    burning: false,
    poison: false,
    lava: false,
    fireResistance: false,
    explosion: false,
    dangerousFall: false,
    emergencyController: false,
    inWater: false,
    cover: false,
    portal: false,
    escapeRoute: true,
    blocks: 64,
    water: true,
    edible: true,
    canFight: false,
    contact: true,
    shelter: 'BlockOff',
    protectedEncounter: false
  }

  assert.equal(threatLevel(base), 3, 'witch within 12 bl. at hp<=10 must escalate to level 3 even before poison hits')
  const cands = candidates(base, 3)
  assert.equal(cands.some(c => c.id === 'Shield'), false, 'must NOT propose Shield when only threatening enemy is a witch')
})

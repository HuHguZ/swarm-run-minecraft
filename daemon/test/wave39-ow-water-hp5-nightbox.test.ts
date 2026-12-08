'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

// ============================================================================
// W39-1 (P0 — w38-l3-fullrun slot-4@47.8m WATCHDOG:food, 10 489 lines):
//        toSurface breaks the surface(water) <-> tunnel(hp=5) spin: tries
//        preferPillar:true once and a 6-bl. goto away from water, then returns
//        false immediately if still stuck instead of continue-looping 4x/call!
// ============================================================================

test('W39-1: toSurface breaks surface(water) <-> tunnel(hp=5) spin via preferPillar:true fallback and returns false cleanly if still stuck', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'toSurface')

  async function runWetCase (pillarSucceeds: boolean) {
    const calls: Array<{ method: string; params: any }> = []
    const ctx: any = cjsContext({
      process: { env: {} },
      died: false,
      strategyInterrupted: false,
      owStairNoProgress: '',
      handPillarCarry: false,
      owStairBlocked: null,
      surfaceZeroSpot: null,
      stairEntrance: null,
      state: { pos: { x: 208, y: 16, z: 20 }, health: 5, food: 15, inventory: { stone_pickaxe: 2, cobblestone: 67 } },
      sit: { surface: false, inWater: false },
      gameClock: { now: () => 50000 },
      dim: () => 'overworld',
      y: () => 16,
      have: () => 2,
      fillerCount: () => 67,
      log: () => {},
      sense: async () => {},
      spares: async () => {},
      ensurePick: async () => true,
      shaftHome: async () => false,
      leaveWater: async () => {},
      parseDryLedge: () => null,
      isSurfaceZeroProgress: () => false,
      escapeSurfaceZeroProgress: async () => false,
      act: async (method: string, params: any = {}) => {
        calls.push({ method, params })
        if (method === 'surface' && params.preferPillar === true) {
          if (pillarSucceeds) {
            ctx.sit.surface = true
            ctx.state.pos.y = 65
            return { status: 'done', detail: { out: true } }
          }
          return { status: 'done', detail: { out: false, stopped: 'вода у 208,18,20' } }
        }
        if (method === 'surface') {
          return { status: 'done', detail: { out: false, stopped: 'вода у 209,18,20 — туда не копаю, и в сторону не отойти' } }
        }
        if (method === 'tunnel') {
          return { status: 'done', detail: { stopped: 'здоровья 5 из 20 — вылезаю, штрек брошен на 0-м блоке из 10' } }
        }
        return { status: 'done', detail: {} }
      }
    })
    vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.toSurface = toSurface;`, ctx)
    const ok = await ctx.toSurface(4)
    return { ok, calls }
  }

  // Case A: preferPillar:true avoids side water at 209,18,20 and climbs straight out!
  const escaped = await runWetCase(true)
  assert.equal(escaped.ok, true, 'preferPillar:true must escape side water at hp=5')
  assert.ok(escaped.calls.some(c => c.method === 'surface' && c.params.preferPillar === true))

  // Case B: even if pillar + 6-bl. goto both fail, return false after 1 tunnel (NOT 4x spin!)
  const stuck = await runWetCase(false)
  assert.equal(stuck.ok, false)
  assert.equal(stuck.calls.filter(c => c.method === 'tunnel').length, 1, 'must NOT spin tunnel 4x on low-HP abort')
  assert.ok(stuck.calls.some(c => c.method === 'goto' && c.params.surface === false), 'must try 6-bl. goto away from water')
})

// ============================================================================
// W39-2a (P1 — w38-l3-fullrun slot-1@95.7m Zombie after ReturnHomeForSupply):
//         loopNight criticalNightNoFood at hp<=4 on surface with 0 pickaxes
//         uses instant 0.4s shelter box instead of 10s bare-hand depth:3 hole.
// ============================================================================

test('W39-2a: loopNight criticalNightNoFood uses instant shelter box when hp<=4 on night surface with 0 pickaxes', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'tryNightSurface', 'loopNight')
  const calls: string[] = []
  const ctx: any = cjsContext({
    process: { env: {} },
    died: false,
    nightHeld: false,
    nightDigAt: 0,
    nightCastAt: 0,
    nightEnterAt: 0,
    nightWaterAt: 0,
    nightDeepAt: 0,
    nightIronEmpty: 0,
    nightKitEmpty: 0,
    nightLooked: new Set(),
    nightSurfaceStall: null,
    lavaSourceKnown: false,
    nearEmptySkySurvey: false,
    skyLavaSeen: null,
    knownWater: null,
    nightWorkEnabled: false,
    state: { pos: { x: 131, y: 65, z: 8 }, health: 4, food: 7, inventory: { cobblestone: 51, netherrack: 226 } },
    sit: { surface: true, night: true, inWater: false, buried: false, foes: 1, work: { sealed: false, walls: 0 } },
    known: { portal: { x: 106, y: 64, z: 100 }, lava: null },
    PICK_STONE: /^(stone|iron|diamond|netherite)_pickaxe$/,
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    READY: { nether: () => false },
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    have: () => 0,
    lighter: () => true,
    portalBuckets: () => 1,
    portalFar: () => 95,
    todNow: () => 15000,
    near3: () => false,
    nightHold: () => true,
    nightDigWood: () => false,
    castNear: () => false,
    nightWorkHere: () => false,
    nightWorkStep: async () => null,
    setNightHeld: () => {},
    setStage: () => {},
    setNightTrip: () => {},
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    leaveWater: async () => {},
    act: async (m: string, p: any = {}) => {
      calls.push(`${m}:${p.mode || ''}`)
      if (m === 'shelter' && p.mode === 'box') ctx.sit.surface = false
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopNight = loopNight;`, ctx)

  const flow = await ctx.loopNight({ lastProgressAt: 0 })
  assert.equal(flow, 'continue')
  assert.equal(calls[0], 'shelter:box', 'must immediately seal with 0.4s shelter box when 0 pickaxes at hp<=4')
  assert.equal(calls.includes('shelter:enter'), false, 'must NOT try bare-hand shelter enter depth:3 with 0 pickaxes')
})

// ============================================================================
// W39-2b (P1 — w38-l3-fullrun slot-1@95m):
//         loopChores crafts a stone_pickaxe immediately on calm Overworld
//         return from Nether when carrying stone + wood + crafting_table and 0 picks.
// ============================================================================

test('W39-2b: loopChores crafts stone_pickaxe immediately after calm Nether return with 0 picks and carried stone+wood', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'loopChores')
  const inv: Record<string, number> = { crimson_planks: 12, stick: 1, cobblestone: 51, crafting_table: 1 }
  const calls: string[] = []
  const ctx: any = cjsContext({
    process: { env: { ND_STRUCT_LOOT: '0', ND_QUICK_HUNT: '0' } },
    died: false,
    state: { pos: { x: 106, y: 64, z: 100 }, health: 16, food: 9, inventory: inv, tactics: { threatLevel: 0 } },
    sit: { surface: true, night: false, foes: 0 },
    known: { portal: { x: 106, y: 64, z: 100 } },
    lavaSourceKnown: true,
    nearEmptySkySurvey: () => true,
    quickHuntAt: 999999999,
    structLootNext: 999999999,
    skyLookNext: 999999999,
    netherShieldAt: 999999999,
    foodSearchAt: 999999999,
    setQuickHuntAt: () => {},
    setStage: () => {},
    LOGS: /_(log|stem)$/,
    gameClock: { now: () => 50000 },
    dim: () => 'overworld',
    have: (q: any) => typeof q === 'string'
      ? (inv[q] || 0)
      : Object.entries(inv).reduce((s, [k, v]) => s + (q.test(k) ? v : 0), 0),
    foodUnits: () => 0,
    planksFor: () => null,
    shieldOn: () => true,
    owFastTrack: () => true,
    log: () => {},
    sense: async () => {},
    refresh: async () => {},
    sticks: async (n: number) => { calls.push(`sticks:${n}`); inv.stick += 4; inv.crimson_planks -= 2 },
    craft: async (item: string) => {
      calls.push(`craft:${item}`)
      if (item === 'stone_pickaxe') { inv.cobblestone -= 3; inv.stick -= 2; inv.stone_pickaxe = 1; return true }
      return false
    },
    act: async (m: string) => { calls.push(m); return { status: 'done', detail: {} } }
  })
  vm.runInNewContext(`${transformSync(code, { loader: 'ts' }).code}\nthis.loopChores = loopChores;`, ctx)

  await ctx.loopChores({ cooling: () => false, lastProgressAt: 0 })
  assert.deepEqual(calls, ['sticks:4', 'craft:stone_pickaxe'])
  assert.equal(inv.stone_pickaxe, 1)
})

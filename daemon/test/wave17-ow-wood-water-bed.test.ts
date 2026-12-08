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

// ============================================================================
// W17-3a: wood stage rotates inland after TACTICAL interrupt on repeated coastal goto target
// ============================================================================

test('W17-3a: wood blacklists TACTICAL-interrupted coastal tree target and sprints inland on 2nd attempt', async () => {
  const source = campaignTs()
  const woodStage = statementOf(source, "defStage('wood',")
  const gotoTargets: Array<{ x: number; z: number }> = []
  let inlandSprints = 0
  const inventory: Record<string, number> = {}
  const ctx: any = {
    process: { env: {} },
    died: false,
    strategyInterrupted: false,
    woodRoofed: 0,
    woodEmptySearches: 0,
    woodBlockedTargets: new Map(),
    state: { pos: { x: -7, y: 74, z: -1 }, health: 20, food: 20, inventory, playPolicy: { mode: 'speedrun' } },
    sit: { surface: true, night: false, inWater: false },
    known: { portal: null, lava: null },
    LOGS: /_log$/,
    have: (re: any) => Object.entries(inventory).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    dim: () => 'overworld',
    rodsNow: () => 0,
    woodNow: () => ctx.have(ctx.LOGS),
    shieldOn: () => false,
    planksFor: () => null,
    canWorkAtNight: () => true,
    owFastTrack: () => false,
    sense: async () => {},
    nightGuard: async () => {},
    recoverGuard: async () => {},
    toSurface: async () => true,
    walkAway: async () => {},
    craft: async () => {},
    sticks: async () => {},
    sprintInlandForWood: async () => {
      inlandSprints++
      inventory.oak_log = 6
      inventory.wooden_pickaxe = 1
    },
    log: () => {},
    act: async (method: string, params: any = {}) => {
      if (method === 'mine') return { status: 'failed', error: 'не вижу any_log в радиусе 48', detail: {} }
      if (method === 'explore') return { status: 'done', detail: { found: true, at: { x: -77, y: 65, z: 40 } } }
      if (method === 'goto') {
        gotoTargets.push({ x: params.x, z: params.z })
        return { status: 'interrupted', code: 'TACTICAL', detail: {} }
      }
      return { status: 'done', detail: {} }
    },
    defStage: (_n: string, _needed: any, run: any) => { ctx.wood = run }
  }
  vm.createContext(cjsContext(withSetters(ctx)))
  vm.runInContext(transformSync(woodStage, { loader: 'ts' }).code, ctx)

  // 1st attempt: walks toward (-77, 40), gets TACTICAL-interrupted and records target as blocked.
  await ctx.wood(5).catch(() => {})
  assert.equal(gotoTargets.length, 1)
  assert.equal(inlandSprints, 0)

  // 2nd attempt: explore returns the exact same (-77, 40) — must NOT walk into it again; must sprint inland!
  await ctx.wood(5).catch(() => {})
  assert.equal(gotoTargets.length, 1, 'must NOT retry goto to the exact same TACTICAL-blocked coastal tree')
  assert.equal(inlandSprints, 1, 'must call sprintInlandForWood on 2nd attempt')
})

// ============================================================================
// W17-3b: leaveWater remembers undergroundShoreFail on TACTICAL interrupt too
// ============================================================================

test('W17-3b: leaveWater records undergroundShoreFail on TACTICAL refuge(shore) so 2nd call skips shore and uses surface/parseDryLedge', async () => {
  const dangerFile = path.join(__dirname, '../campaign/danger.ts')
  const dangerReq = createRequire(dangerFile)
  const calls: Array<{ skill: string; params: any }> = []
  let shoreCalls = 0
  let gotoCalls = 0
  const st: any = { pos: { x: 16, y: 56, z: -37 }, health: 10, food: 12, dimension: 'overworld', inventory: [] }
  const sitObj: any = { inWater: true, inLava: false, surface: false, foes: 0, buried: false }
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
      if (name === './observe') return { acceptResult () {}, sense: async () => {}, nearWalkers: async () => 0 }
      if (name === './act') return {
        act: async (skill: string, params: any = {}) => {
          calls.push({ skill, params })
          if (skill === 'refuge' && params.shore) {
            shoreCalls++
            return { status: 'interrupted', code: 'TACTICAL', detail: { code: 'IN_WATER' } }
          }
          if (skill === 'surface') {
            return {
              status: 'interrupted',
              code: 'TACTICAL',
              detail: { note: 'ближайшее сухое место 18,58,-35 — уведи меня туда mc_goto x=18 y=58 z=-35' }
            }
          }
          if (skill === 'goto') {
            gotoCalls++
            if (gotoCalls >= 2) sitObj.inWater = false
            return { status: 'done', detail: {} }
          }
          return { status: 'done', detail: {} }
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

  // 1st call: refuge(shore) interrupted with TACTICAL -> must record undergroundShoreFail and try surface + goto dry ledge.
  await danger.leaveWater()
  assert.equal(shoreCalls, 1)
  assert.equal(gotoCalls, 1)

  // 2nd call from same submerged spot: must SKIP refuge(shore) completely and go straight to surface -> goto dry ledge!
  const left = await danger.leaveWater()
  assert.equal(left, true)
  assert.equal(shoreCalls, 1, 'must NOT call refuge(shore) a 2nd time after TACTICAL interrupt at same spot')
  assert.equal(gotoCalls, 2, 'must navigate to parsed dry ledge with goto surface:false')
})

// ============================================================================
// W17-3c: food.ts makeBed crafts white_wool from barter string (>= 4) before crafting bed
// ============================================================================

test('W17-3c: makeBed crafts white_wool from barter string (>=4) and builds white_bed', async () => {
  const source = campaignTs()
  const code = declarationsOf(source, 'makeBed')
  const inv: Record<string, number> = { string: 12, oak_planks: 4, crafting_table: 1 }
  const crafted: Array<{ item: string; count: number }> = []
  const ctx: any = {
    wantBeds: 5,
    state: { inventory: inv },
    have: (re: any) => Object.entries(inv).reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0),
    unclutter: async () => {},
    refresh: async () => {},
    planksFor: () => 'oak_planks',
    craft: async (item: string, count = 1) => {
      crafted.push({ item, count })
      if (item === 'white_wool' && inv.string >= 4 * count) {
        inv.string -= 4 * count
        inv.white_wool = (inv.white_wool || 0) + count
      }
      if (item === 'white_bed' && (inv.white_wool || 0) >= 3 && (inv.oak_planks || 0) >= 3) {
        inv.white_wool -= 3
        inv.oak_planks -= 3
        inv.white_bed = (inv.white_bed || 0) + 1
      }
    }
  }
  vm.runInNewContext(transformSync(code + '\nthis.makeBed = makeBed', { loader: 'ts' }).code, cjsContext(ctx))
  await ctx.makeBed()

  assert.equal(inv.white_bed, 1, 'must craft white_bed from 12 barter string + planks')
  assert.equal(inv.string, 0)
  assert.ok(crafted.some(c => c.item === 'white_wool' && c.count === 3))
})

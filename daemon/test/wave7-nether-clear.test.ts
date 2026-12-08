'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'
import { campaignVm } from './campaign-source'
import { netherToolsReady, pickCraftable, replenishNetherTools, type NetherSupplyPort, type NetherSupplyState } from '../src/campaign/nether-supply'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : local(id), mod, full, path.dirname(full))
  return mod.exports
}

test('W7-2: replenishNetherTools crafts diamond_pickaxe immediately from Slot 1 bag (diamond×3, stick×7, table×1) without hunting crimson_stem', async () => {
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    pickSwings: 17,
    inventory: {
      diamond: 3,
      stick: 7,
      crafting_table: 1,
      spruce_planks: 1,
      iron_ingot: 1,
      wooden_pickaxe: 1,
      netherrack: 380
    }
  }
  assert.equal(pickCraftable(state), true, 'diamond×3 + stick×7 + crafting_table×1 must be recognized as craftable')
  const actions: string[] = []
  const crafts: string[] = []
  const port: NetherSupplyPort = {
    observe: async () => state,
    now: () => 0,
    interrupted: () => false,
    log() {},
    async act (method) { actions.push(method) },
    async craft (item) {
      crafts.push(item)
      if (item === 'diamond_pickaxe' && (state.inventory.diamond || 0) >= 3 && (state.inventory.stick || 0) >= 2) {
        state.inventory.diamond -= 3
        state.inventory.stick -= 2
        state.inventory.diamond_pickaxe = (state.inventory.diamond_pickaxe || 0) + 1
        state.pickSwings += 1561
        return true
      }
      return false
    }
  }
  const res = await replenishNetherTools(port)
  assert.equal(res.ready, true)
  assert.equal(netherToolsReady(state), true)
  assert.deepEqual(crafts, ['diamond_pickaxe'])
  assert.deepEqual(actions, [], `must NEVER hunt crimson_stem when diamond_pickaxe is craftable in pocket: ${JSON.stringify(actions)}`)
})

test('W7-2: replenishNetherTools crafts sticks from 2 planks + diamond_pickaxe with zero stem hunt, and tryNetherPickRecovery prioritizes diamond_pickaxe', async () => {
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    pickSwings: 0,
    inventory: { diamond: 3, stick: 0, spruce_planks: 2, crafting_table: 1 }
  }
  assert.equal(pickCraftable(state), true)
  const actions: string[] = []
  const crafts: string[] = []
  const port: NetherSupplyPort = {
    observe: async () => state,
    now: () => 0,
    interrupted: () => false,
    log() {},
    async act (method) { actions.push(method) },
    async craft (item) {
      crafts.push(item)
      if (item === 'stick' && (state.inventory.spruce_planks || 0) >= 2) {
        state.inventory.spruce_planks -= 2
        state.inventory.stick = (state.inventory.stick || 0) + 4
        return true
      }
      if (item === 'diamond_pickaxe' && (state.inventory.diamond || 0) >= 3 && (state.inventory.stick || 0) >= 2) {
        state.inventory.diamond -= 3
        state.inventory.stick -= 2
        state.inventory.diamond_pickaxe = 1
        state.pickSwings += 1561
        return true
      }
      return false
    }
  }
  const res = await replenishNetherTools(port)
  assert.equal(res.ready, true)
  assert.deepEqual(crafts, ['stick', 'diamond_pickaxe'])
  assert.deepEqual(actions, [])

  const vmCrafts: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 20, pos: { x: 30, y: 72, z: 10 },
      inventory: { diamond: 3, stick: 3, crafting_table: 1, iron_ingot: 3, cobblestone: 12 } };
    sit = { foes: 0, inLava: false };
    refresh = async () => {};
    log = () => {};
    craft = async (item) => {
      testCrafts.push(item);
      if (item === 'diamond_pickaxe') { state.inventory.diamond -= 3; state.inventory.stick -= 2; state.inventory.diamond_pickaxe = 1; return true }
      return false;
    };
    module.exports = { tryNetherPickRecovery };
  `, { globals: { testCrafts: vmCrafts } })
  const rec = await ctx.module.exports.tryNetherPickRecovery()
  assert.equal(rec.recovered, true)
  assert.equal(rec.crafted, 'diamond_pickaxe')
  assert.deepEqual(vmCrafts, ['diamond_pickaxe'])
})

test('W7-1b: bastion approachSite shifts & retries coveredTo instead of failing in 0s at 85 blocks away in RSG mode', async () => {
  const pos = new Vec3(103, 71, -27)
  const calls: string[] = []
  let coveredCalls = 0
  const bot: any = {
    entity: { position: pos },
    health: 20,
    entities: {},
    pathfinder: { setGoal() {} }
  }
  const mod = loadModuleWithMocks('daemon/src/bastion/run-approach.ts', {
    './take-gold-block': {
      log() {}, sleep: async () => {}, gameClock: { now: () => 0, setInterval: () => 1, clearInterval() {} },
      inLava: () => false, lavaEscape: async () => true, lavaEscapeDeep: async () => true, Vec3,
      fireRes: () => 0, drinkFireRes: async () => null, effectOn: () => false, goldWorn: () => false
    },
    './booth-trade': { lavaWatched: async (_b: any, ctl: any, fn: any) => fn(ctl) },
    './predict-gold': { eatIfHungry: async () => {} },
    './mining-cycle': { needsKnownGoldApproach: () => true },
    './brute-risk': { approachGold: (xs: any[]) => xs },
    './defense': { burrow: async () => { calls.push('burrow'); return { ok: false, why: 'no-col' } } },
    './run': { report: (_bx: any, why: string) => ({ stopped: why }) },
    '.././nether': {
      walkToward: async (_s: any, _c: any, to: any) => {
        calls.push(`walk:${to.x},${to.z}`)
        pos.x = to.x; pos.z = to.z
        return { ok: true }
      }
    },
    '.././nether-route': { enabled: () => false, gridOf: () => null, bruteSpots: () => [] },
    '.././nether-cover': {
      blind: () => true,
      coveredTo: async (_s: any, _c: any, g: any) => {
        coveredCalls++
        calls.push(`coveredTo#${coveredCalls}`)
        if (coveredCalls === 1) return { ok: false, segs: 1, moved: 0, dug: 0, why: 'штрек не пошёл' }
        pos.x = g.x; pos.y = g.y; pos.z = g.z
        return { ok: true, segs: 1, moved: 30, dug: 40 }
      }
    }
  })

  const bx: any = {
    session: { bot }, ctl: { aborted: false }, p: { sealed: true }, bot, st: { goldless: true },
    mode: 'normal', rec: { x: 39, y: 47, z: 35 }, memo: null, deadline: 600000
  }
  const out = await mod.approachSite(bx)
  assert.equal(out, undefined, `approachSite must reach Bastion instead of failing 0s at 66 bl., got: ${JSON.stringify(out)}`)
  assert.ok(calls.includes('burrow'), `must try burrow when coveredTo returns moved=0 (even with segs=1): ${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.startsWith('walk:')), `must execute cautious shift out of dead-end: ${JSON.stringify(calls)}`)
  assert.ok(coveredCalls >= 2, `must retry coveredTo after shifting: ${JSON.stringify(calls)}`)
})

test('W7-1c: fortress sweep breaks out of enclosed netherrack after 2 stationary blind-leg stops instead of looping 16× in place', async () => {
  const pos = new Vec3(83, 71, -7)
  let breakoutDone = false
  let legCalls = 0
  const bot: any = {
    entity: { position: pos },
    health: 20,
    _ndAvoidDeltas: false
  }
  const savedFlag = process.env.ND_BLZ_BLIND_LEGS
  process.env.ND_BLZ_BLIND_LEGS = '1'
  try {
    const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
      '../game-clock': { now: () => 0 },
      '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
      '../worlds': { worldOf: () => 'the_nether', portalKey: () => 'портал (ад)' },
      '../perception/senses': { pie: () => ({ byType: {} }) },
      '../perception': { biomeName: () => 'nether_wastes' },
      './look': {
        PLACE: 'крепость (ад)',
        DIRS: { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] },
        WORDS: { east: 'восток', west: 'запад', south: 'юг', north: 'север' },
        log() {}, BASTION_KEYS_ALL: [], bastionSpentNear: () => false,
        highLook: async () => ({ up: 0, seen: 0, v: { seen: 0 } }),
        placeOf: () => null,
        openDirections: () => breakoutDone
          ? Array.from({ length: 8 }, (_, k) => ({ k, clear: 24 }))
          : Array.from({ length: 8 }, (_, k) => ({ k, clear: k === 0 ? 5 : 1 })),
        rayClear: () => 2
      },
      './legs': {
        legTo: async (_s: any, _c: any, tx: number, tz: number) => {
          legCalls++
          // Breakout leg targets ~24 blocks from (83,-7) along k=0 (+x -> x=107, z=-7).
          if (Math.abs(tx - 107) <= 2 && Math.abs(tz - (-7)) <= 2) {
            pos.x = 107; pos.z = -7
            breakoutDone = true
            return { ok: true, view: { seen: 12, nearest: { x: 120, y: 65, z: -7 } } }
          }
          return { ok: true, covered: true }
        },
        keepBlocks: async () => {}, goldOnTheWay: async () => {}, woodOnTheWay: async () => {}, stoneOnTheWay: async () => {},
        climbWalk: async () => ({ ok: false })
      }
    })

    const legs: any[] = []
    const session: any = { bot, journal: { state: { places: {} }, patch() {} } }
    const res = await mod.sweep(session, { aborted: false }, {
      deadline: 300000, high: false, forBastion: false, legs,
      glance: async () => ({ seen: breakoutDone ? 12 : 0 }),
      hit: (v: any) => !!(v && v.seen > 0)
    })
    assert.equal(res.stopped, null, `sweep must break out and find fortress instead of stopping enclosed: ${res.stopped}`)
    assert.equal(breakoutDone, true, 'must trigger breakoutFromEnclosed after 2 stationary blind-leg stops')
    assert.ok(legs.some(l => l.breakout === true), `expected breakout leg recorded in legs: ${JSON.stringify(legs)}`)
    assert.ok(legCalls <= 10, `must break out promptly instead of looping 16x in place (legCalls=${legCalls})`)
  } finally {
    if (savedFlag === undefined) delete process.env.ND_BLZ_BLIND_LEGS
    else process.env.ND_BLZ_BLIND_LEGS = savedFlag
  }
})

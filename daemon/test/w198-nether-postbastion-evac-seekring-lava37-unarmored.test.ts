'use strict'
import { navigationMode } from './fixtures/navigation'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as gameClock from '../src/game-clock'

function patchExports (modPath: string, overrides: Record<string, any>): () => void {
  const resolved = require.resolve(modPath)
  const orig = require(modPath)
  const entry = require.cache[resolved]
  const origExports = entry?.exports
  const clone: Record<string, any> = {}
  for (const k of Object.keys(orig)) clone[k] = orig[k]
  Object.assign(clone, overrides)
  if (entry) entry.exports = clone
  return () => {
    if (entry) entry.exports = origExports
  }
}

function extractFunctionSource (filePath: string, fnName: string): string {
  const src = fs.readFileSync(filePath, 'utf8')
  const re = new RegExp(`(?:async\\s+)?function\\s+${fnName}\\s*\\(`)
  const m = re.exec(src)
  assert.ok(m, `function ${fnName} not found in ${filePath}`)
  let i = src.indexOf('{', m.index)
  let depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(m.index, i + 1)
    }
  }
  throw new Error(`unclosed function ${fnName}`)
}

describe('Wave 198 Nether: post-bastion 64-bl. evac, FindFortress FR priority, seek ring, y<=42 lava guard & unarmored bastion bail', () => {
  it('W198-1a: callFortress proactively evacuates 64 bl. away from known bastion when carrying FR/pearls before calling fortress', async () => {
    const file = path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts')
    const fnSrc = transformSync(extractFunctionSource(file, 'callFortress'), { loader: 'ts' }).code
    const calls: Array<{ method: string; params: any }> = []
    const pos = { x: -108, y: 58, z: 19 }
    const ctx = vm.createContext({
      known: { bastions: [{ x: -94, y: 66, z: 4 }] },
      state: { pos, health: 20, food: 20 },
      sit: { inLava: false, onFire: false, foes: 0 },
      died: false,
      fortressTacCount: 0,
      fortressTacPos: null,
      fortressBreakDir: 0,
      nearBastBreakStalls: 0,
      FORTRESS_BREAK_DIRS: ['north', 'east', 'south', 'west'],
      dim: () => 'the_nether',
      have: (p: any) => (p && typeof p.test === 'function' && p.test('stone_pickaxe') ? 2 : 0),
      goldOn: () => true,
      fireResReady: () => true,
      pearlsNow: () => 7,
      log: () => {},
      refresh: async () => {},
      noteFortressTactical: () => {},
      act: async (method: string, params: any) => {
        calls.push({ method, params })
        if (method === 'nether_tunnel') {
          pos.x = params.x
          pos.y = params.y
          pos.z = params.z
          return { status: 'done', detail: {} }
        }
        return { status: 'done', detail: {} }
      }
    })
    vm.runInContext(fnSrc, ctx)
    await (ctx as any).callFortress({ timeoutSeconds: 354, high: true })

    assert.ok(calls.length >= 2, `expected proactive nether_tunnel before fortress, got ${JSON.stringify(calls)}`)
    assert.equal(calls[0].method, 'nether_tunnel', 'must evacuate by closed nether_tunnel BEFORE fortress')
    assert.equal(calls[0].params.ironOk, false, 'evacuation tunnel must preserve iron pickaxe')
    assert.equal(calls[0].params.timeoutSeconds, 120, 'post-bastion evacuation tunnel must get 120s budget')
    const evacDist = Math.hypot(calls[0].params.x - (-108), calls[0].params.z - 19)
    assert.ok(evacDist >= 60, `post-bastion evacuation must target >=60 bl. away, got ${evacDist.toFixed(1)}`)
    assert.ok(calls[0].params.y >= 64, `low y=58 evacuation must lift over bastion walls, got y=${calls[0].params.y}`)
    assert.equal(calls[1].method, 'fortress')
  })

  it('W198-1b: speedrun planner prioritizes FindFortress over re-entering worked BastionBarter when carrying FR>=1 and pearls>=6', () => {
    const { speedrunRegistry, dragonGoal } = require('../src/core/speedrun') as typeof import('../src/core/speedrun')
    const { plan } = require('../src/core/strategy') as typeof import('../src/core/strategy')
    const { emptyWorld, fact } = require('../src/core/world-state') as typeof import('../src/core/world-state')
    const registry = speedrunRegistry({ eyes: 12 })
    const state = emptyWorld()
    state.dimension = 'the_nether'
    state.position = { x: -108, y: 58, z: 19 }
    state.health = 20
    state.hunger = 20
    state.inventory = { ender_pearl: 7, potion: 2, iron_pickaxe: 1, stone_pickaxe: 2, cooked_mutton: 8, flint_and_steel: 1 }
    state.resources = {
      wood: 8, stone_tool: 2, iron: 7, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
      food: 8, food_points: 48, bucket: 1, water: 1, lighter: 1, obsidian: 8,
      beds: 1, pearls: 7, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 120, shield: 1
    }
    state.facts = {
      entered_nether: fact(true, 'observed', 1),
      nether_ready: fact(true, 'observed', 1),
      nether_tools_ready: fact(true, 'observed', 1),
      nether_pick_swings: fact(450, 'observed', 1),
      portal: fact(true, 'observed', 1),
      nether_portal: fact(true, 'observed', 1),
      bastion: fact(true, 'observed', 1),
      bastion_position: fact({ x: -94, y: 66, z: 4 }, 'observed', 1),
      bastion_traded: fact(35, 'observed', 1),
      bastion_gold_dug: fact(4, 'observed', 1),
      fire_resistance_count: fact(2, 'observed', 1),
      blaze_allowed: fact(true, 'observed', 1),
      dragon_dead: fact(false, 'observed', 1)
    }

    const p = plan(registry, state, dragonGoal)
    assert.ok(p.steps.length > 0, 'planner must find a valid route')
    assert.equal(p.steps[0].id, 'FindFortress', `with 2x FR + 7 pearls + 35 traded, first step must be FindFortress (got ${p.steps.slice(0, 3).map(s => s.id).join(' -> ')})`)
  })

  it('W198-2: pearls/seek with >=18 gold ingots pulls back into 24..64 bl. bastion ring instead of wandering 230 bl. away', async t => {
    navigationMode(t, false)
    const walkTargets: Array<{ x: number; z: number }> = []
    const restoreCommon = patchExports('../src/pearls/common', {
      walkTo: async (b: any, _ctl: any, t: any) => {
        walkTargets.push({ x: t.x, z: t.z })
        b.entity.position = new Vec3(t.x, b.entity.position.y, t.z)
        return { ok: true }
      },
      log: () => {},
      barterFreeSlots: () => 20,
      dropBarterJunk: async () => {}
    })
    const restoreEyes = patchExports('../src/perception/eyes', { entities: () => [] })
    const restoreBM = patchExports('../src/brute-memory', {
      spots: () => [],
      riskNear: () => ({ count: 0, cost: 0 })
    })
    const restoreTake = patchExports('../src/bastion/take-gold-block', {
      goldWorn: () => true,
      wearGold: async () => true,
      armGold: async () => true,
      unpackGold: async () => 0
    })
    const seekResolved = require.resolve('../src/pearls/seek')
    const prevSeek = require.cache[seekResolved]
    delete require.cache[seekResolved]
    const seekMod = require('../src/pearls/seek') as typeof import('../src/pearls/seek')

    try {
      // Bot drifted 85 bl. west of bastion (139, 37) in nether_wastes with 27 gold ingots
      const bastion = { x: 139, z: 37, r: 20 }
      const startPos = new Vec3(54, 60, 37)
      const bot: any = {
        game: { dimension: 'the_nether' },
        world: { getBiome: () => 1 },
        registry: { biomes: { 1: { name: 'nether_wastes' } } },
        entity: { position: startPos.clone(), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        health: 20,
        food: 20,
        entities: {},
        inventory: {
          items: () => [{ name: 'gold_ingot', count: 27 }, { name: 'stone_pickaxe', count: 1 }],
          slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots', maxDurability: 91, durabilityUsed: 5 }]
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        clearControlStates: () => {},
        pathfinder: { setGoal: () => {}, movements: { scafoldingBlocks: [], allow1by1towers: true, canDig: true, maxDropDown: 3, exclusionAreasStep: [] } }
      }

      await seekMod.seek(
        { bot, mcData: {}, journal: { state: {} } },
        { aborted: false, onAbort: [] },
        { pearls: 12, timeoutSeconds: 60, avoid: bastion }
      )
      assert.ok(walkTargets.length >= 1, 'seek must step toward bastion trading ring')
      const firstDist = Math.hypot(walkTargets[0].x - bastion.x, walkTargets[0].z - bastion.z)
      assert.ok(firstDist < 85, `first step must pull BACK toward bastion perimeter (<85 bl.), got ${firstDist.toFixed(1)} bl.`)
      const maxDist = Math.max(...walkTargets.map(t => Math.hypot(t.x - bastion.x, t.z - bastion.z)))
      assert.ok(maxDist <= 85, `seek with 27 ingots must stay leashed near bastion ring instead of drifting >85 bl., got max ${maxDist.toFixed(1)}`)
    } finally {
      if (prevSeek) require.cache[seekResolved] = prevSeek
      else delete require.cache[seekResolved]
      restoreCommon()
      restoreEyes()
      restoreBM()
      restoreTake()
    }
  })

  it('W198-3: fortress lavaCliffEdge detects lava drop 3-4 bl. ahead at y<=42 and walkLeg clamps maxDropDown<=1 at y<=42', async () => {
    const legs = require('../src/fortress/legs') as typeof import('../src/fortress/legs')
    const restoreEyes = patchExports('../src/perception/eyes', { seesNow: () => true })

    try {
      // Part A: y=37 with solid floor at +-2 bl. around feet, but air dropping to visible lava at +3 bl. ahead (+X)
      const shoreBot: any = {
        entity: { position: new Vec3(27.5, 37, 27.5), onGround: true },
        blockAt: (p: any) => {
          const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
          if (x >= 30 && z === 27) {
            if (y === 31) return { name: 'lava', boundingBox: 'empty', position: p }
            return { name: 'air', boundingBox: 'empty', position: p }
          }
          if (y <= 36) return { name: 'netherrack', boundingBox: 'block', position: p }
          return { name: 'air', boundingBox: 'empty', position: p }
        }
      }
      assert.equal(legs.lavaCliffEdge(shoreBot, { x: 43, z: 27 }), true, 'at y=37, lava drop 3 bl. ahead along toward must trigger lavaCliffEdge')
    } finally {
      restoreEyes()
    }

    // Part B: walkLeg at y=40 clamps maxDropDown <= 1 and restores on exit
    const mv = { maxDropDown: 4, allowParkour: true, allowSprinting: true }
    let observedDrop: number | null = null
    const ctl = { aborted: false, onAbort: [] as (() => void)[] }
    const lowShoreBot: any = {
      entity: { position: new Vec3(50, 40, 20), onGround: true, velocity: new Vec3(0, 0, 0) },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
      clearControlStates: () => {},
      pathfinder: {
        movements: mv,
        setGoal: (g: any) => {
          if (g && observedDrop === null) {
            observedDrop = mv.maxDropDown
            ctl.aborted = true
            for (const fn of ctl.onAbort) { try { fn() } catch {} }
          }
        }
      },
      on: () => {},
      removeListener: () => {}
    }
    await legs.walkLeg(lowShoreBot, ctl, 66, 20, gameClock.now() + 300).catch(() => {})
    assert.equal(observedDrop, 1, 'walkLeg at y<=42 must clamp maxDropDown <= 1')
    assert.equal(mv.maxDropDown, 4, 'walkLeg must restore maxDropDown in finally')
  })

  it('W198-4: unarmored bastion (!goldWorn) bails immediately at hp<=12 (both in stepSafe and mid-probe via 200ms watch)', async () => {
    let boreAborted = false
    let dropHealthInBore = false
    const restoreNC = patchExports('../src/nether-cover', {
      blind: () => true,
      closedBore: async (s: any, sub: any) => {
        if (dropHealthInBore) {
          setTimeout(() => { s.bot.health = 11 }, 20)
        }
        await new Promise<void>(resolve => {
          const t = setTimeout(resolve, 450)
          sub.onAbort.push(() => { clearTimeout(t); resolve() })
        })
        boreAborted = !!sub.aborted
        return { ok: false, moved: 0, down: 0, dug: 0, why: sub.aborted ? 'aborted' : 'done' }
      }
    })
    const restorePG = patchExports('../src/bastion/predict-gold', {
      predictGoldAsync: async () => ({ start: { all: [] }, gold: [], pieces: [] }),
      eatIfHungry: async () => {}
    })
    const restoreTN = patchExports('../src/tunnel', {
      lowPicks: () => 1,
      lowUses: () => 120,
      highPickUses: () => 200,
      restockPicks: async () => 0,
      pickBudget: () => ({ craftable: 0 })
    })
    const rlResolved = require.resolve('../src/bastion/run-loop')
    const prevRl = require.cache[rlResolved]
    delete require.cache[rlResolved]
    const runLoop = require('../src/bastion/run-loop') as typeof import('../src/bastion/run-loop')

    const makeBx = (hp: number, wornGold: boolean) => {
      const pos = new Vec3(0, 52, 0)
      const bot: any = {
        entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        game: { dimension: 'the_nether', minY: 0, height: 128 },
        world: { getColumn: () => null },
        registry: {
          blocksByName: new Proxy({}, { get: () => ({ id: 1 }) }),
          blocks: new Proxy({}, { get: () => ({ id: 1, name: 'netherrack' }) })
        },
        health: hp,
        food: 20,
        entities: {},
        inventory: {
          items: () => [{ name: 'stone_pickaxe', count: 1 }],
          slots: wornGold ? [null, null, null, null, null, null, null, null, { name: 'golden_boots', count: 1 }] : []
        },
        blockAt: () => ({ name: 'netherrack', boundingBox: 'block', position: pos }),
        findBlocks: () => [],
        clearControlStates: () => {},
        pathfinder: { setGoal: () => {} }
      }
      const st: any = {
        gold: new Map(), chestSeen: new Map(), looted: new Set(), pred: new Map(),
        bricks: new Set(), skip: new Map(), probes: 0, sealed: true, entryDone: true,
        sealedDone: false, notRecognized: false, surveyDug: 0,
        blocks: 0, bribed: 0, traded: 0, chests: [], gained: {},
        fights: [], tossed: [], hurts: [], plans: [], been: [], visited: new Set()
      }
      const bx: any = {
        session: { bot, mcData: { blocksByName: {} } },
        bot,
        ctl: { aborted: false, onAbort: [] },
        st,
        p: { gold: 32 },
        wantPearls: 12,
        wantObs: 10,
        wantFire: 0,
        gold0: 0, pearls0: 0, obs0: 0, fire0: 0,
        center: new Vec3(20, 52, 0),
        deadline: gameClock.now() + 90000,
        barter: false,
        trade: { done: false, traded: 0 },
        ret: null
      }
      return { bx, bot }
    }

    try {
      // Part A: unarmored at hp=12 stops immediately in stepSafe without running probes
      dropHealthInBore = false
      const a = makeBx(12, false)
      await runLoop.mineLoop(a.bx)
      assert.ok(a.bx.ret && /без золотой брони/.test(String(a.bx.ret.stopped || '')), `unarmored hp=12 must bail in stepSafe: ${JSON.stringify(a.bx.ret)}`)
      assert.equal(a.bx.st.probes, 0)

      // Part B: unarmored starting at hp=20 drops to hp=11 mid-closedBore -> 200ms watch aborts immediately!
      boreAborted = false
      dropHealthInBore = true
      const b = makeBx(20, false)
      await runLoop.mineLoop(b.bx)
      assert.equal(boreAborted, true, '200ms unarmored watch must abort active closedBore when hp drops to 11')
      assert.ok(b.bx.ret && /без золотой брони/.test(String(b.bx.ret.stopped || '')), `mineLoop must report unarmored bail: ${JSON.stringify(b.bx.ret)}`)
    } finally {
      if (prevRl) require.cache[rlResolved] = prevRl
      else delete require.cache[rlResolved]
      restoreNC()
      restorePG()
      restoreTN()
    }
  })
})

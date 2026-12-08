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

function loadModuleWithMocks (relPath: string, overrides: Record<string, any> = {}) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distRel = relPath.replace(/\.ts$/, '.js')
  const distFull = path.join(REPO_ROOT, 'dist', distRel)
  const distLocal = fs.existsSync(distFull) ? createRequire(distFull) : null
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch (e) {
      if (distLocal) return distLocal(id)
      throw e
    }
  }, mod, full, path.dirname(full))
  return mod.exports
}

// ---------------------------------------------------------------------------
// 1. W17-2a: nether/enter.ts 4s portal defense (shield + doorway plug) & threat-away exit
// ---------------------------------------------------------------------------
test('W17-2a: portalThreatList detects visible Piglin, enHold raises shield / plugs doorway, enExit picks doorway away from Piglin', async () => {
  let shieldRaised = 0
  let lookedAt: any = null
  const placedCells: any[] = []
  const wall = new Set<string>()
  let declined = false
  let nowMs = 1000

  const enterMod = loadModuleWithMocks('daemon/src/nether/enter.ts', {
    '../game-clock': { now: () => nowMs },
    '../movement': { sleep: async (ms: number) => { nowMs += ms }, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    '../worlds': { worldOf: () => 'the_nether', same: (a: string, b: string) => a === b, inWorld: () => 'в Аду' },
    '../pick': {
      canSeePoint: (_bot: any, pt: any) => pt.x < 50,
      blockSeen: () => true
    },
    '../combat': {
      makeShield: () => ({
        raise: async (on: boolean) => { if (on) shieldRaised++ }
      })
    },
    '../build': {
      placeBlockAt: async (_bot: any, pos: any) => {
        placedCells.push(pos.clone())
        return { ok: true }
      },
      pickFiller: () => ({ name: 'cobblestone', count: 16 })
    },
    './dig': {
      sleep: async (ms: number) => {
        nowMs += ms
        tick++
        if (tick >= 4) { worldState.dim = 'overworld'; seq.seq++ }
      },
      walkNear: async (s: any, _ctl: any, pos: any) => { s.bot.entity.position = pos.offset(0.5, 0, 0.5); return { ok: true } },
      inReach: () => true,
      clearCells: async () => ({ ok: true, dug: 0 })
    },
    './walk': { walkToward: async () => ({ ok: true }) },
    '../items': {
      itemNamed: (b: any, name: string) => (b.inventory.items() || []).find((i: any) => i.name === name) || null,
      countOf: (b: any, name: string) => (b.inventory.items() || []).filter((i: any) => i.name === name).reduce((n: number, i: any) => n + i.count, 0)
    },
    './frame': {
      doorways: () => [new Vec3(0, 64, 1), new Vec3(0, 64, -1)]
    }
  })

  const piglin: any = { id: 7, name: 'piglin', position: new Vec3(0.5, 64, 4.5), height: 1.95, isValid: true }
  const hiddenGhast: any = { id: 8, name: 'ghast', position: new Vec3(60, 70, 0), height: 4, isValid: true }
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 64, 0.5) },
    entities: { 7: piglin, 8: hiddenGhast },
    inventory: {
      slots: [],
      items: () => [{ name: 'shield', count: 1 }, { name: 'cobblestone', count: 16 }]
    },
    blockAt: (p: any) => {
      const f = p.floored ? p.floored() : p
      if (wall.has(f.toString())) return { name: 'cobblestone', boundingBox: 'block', position: f }
      if ((f.x === 0 || f.x === 1) && f.z === 0 && f.y >= 64 && f.y <= 66) return { name: 'nether_portal', boundingBox: 'empty', position: f }
      if (f.y < 64) return { name: 'netherrack', boundingBox: 'block', position: f }
      return { name: 'air', boundingBox: 'empty', position: f }
    },
    lookAt: async (pt: any) => { lookedAt = pt },
    setControlState () {},
    clearControlStates () {},
    pathfinder: { setGoal () {} }
  }

  const threats = enterMod.portalThreatList(bot, 14)
  assert.equal(threats.length, 1, 'should detect only visible piglin within 14 bl.')
  assert.equal(threats[0].name, 'piglin')

  // Simulate enter() in hold phase when teleport happens after a few ticks
  let tick = 0
  const worldState = { dim: 'the_nether' }
  const seq = { seq: 0 }
  const enterMod2 = loadModuleWithMocks('daemon/src/nether/enter.ts', {
    '../game-clock': { now: () => nowMs },
    '../movement': {
      sleep: async (ms: number) => {
        nowMs += ms
        tick++
        if (tick >= 4) { worldState.dim = 'overworld'; seq.seq++ }
      },
      xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
    },
    '../worlds': { worldOf: () => worldState.dim, same: (a: string, b: string) => a === b, inWorld: () => worldState.dim, ofWorld: () => worldState.dim, worldName: (d: string) => d, portalKey: (d: string) => d === 'the_nether' ? 'портал в Аду' : 'портал в Ад' },
    '../perception': { canSeePoint: () => true },
    '../pick': { canSeePoint: () => true, blockSeen: () => true },
    '../build': {
      placeBlockAt: async (_bot: any, pos: any, options: any) => {
        assert.equal(options.exactAim, true)
        assert.equal(worldState.dim, 'the_nether')
        if (!declined) { declined = true; return { ok: false } }
        placedCells.push(pos.clone())
        wall.add(pos.toString())
        delete bot.entities[7]
        return { ok: true }
      },
      pickFiller: () => ({ name: 'cobblestone', count: 16 })
    },
    './dig': {
      sleep: async (ms: number) => {
        nowMs += ms
        tick++
        if (tick >= 4) { worldState.dim = 'overworld'; seq.seq++ }
      },
      walkNear: async (s: any, _ctl: any, pos: any) => { s.bot.entity.position = pos.offset(0.5, 0, 0.5); return { ok: true } },
      inReach: () => true,
      clearCells: async () => ({ ok: true, dug: 0 })
    },
    './walk': { walkToward: async () => ({ ok: true }) },
    '../items': {
      itemNamed: (b: any, name: string) => (b.inventory.items() || []).find((i: any) => i.name === name) || null,
      countOf: (b: any, name: string) => (b.inventory.items() || []).filter((i: any) => i.name === name).reduce((n: number, i: any) => n + i.count, 0)
    }
  })

  // Test without shield -> should plug doorway on piglin side (+z) while holding!
  bot.inventory.items = () => [{ name: 'cobblestone', count: 16 }]
  bot.findBlocks = () => [new Vec3(0, 64, 0)]
  bot.activateItem = () => { shieldRaised++ }
  bot.deactivateItem = () => {}
  bot.look = async () => {}
  bot.setControlState = (ctrl: string, on: boolean) => {
    if (ctrl === 'forward' && on) {
      if (worldState.dim === 'the_nether') bot.entity.position = new Vec3(0.5, 64, 0.5)
      else bot.entity.position = new Vec3(0.5, 64, -1.5)
    }
  }
  bot.on = () => {}
  bot.off = () => {}
  bot.removeListener = () => {}
  bot.pathfinder.goto = async () => {}
  const session: any = {
    bot,
    mcData: { blocksByName: { nether_portal: { id: 90 } } },
    worldChange: seq,
    journal: { patch () {}, append () {}, state: { places: {} } }
  }
  const ctl: any = { aborted: false, onAbort: [] }
  const r = await enterMod2.enter(session, ctl, { timeoutSeconds: 15 })
  assert.equal(ctl.portalDeparture, 'the_nether')
  assert.equal(r.went, true, `enter must succeed (stopped=${r.stopped})`)
  assert.deepEqual([...wall].sort(), [new Vec3(0,64,1), new Vec3(1,64,1), new Vec3(0,65,1), new Vec3(1,65,1)].map(p=>p.toString()).sort(),
    'seal both lanes on the observed face even after a refused placement and lost sight; preserve the portal and its opposite exit')

  // Test WITH offhand shield -> must face Piglin and raise offhand shield during 4s hold!
  worldState.dim = 'the_nether'
  tick = 0
  shieldRaised = 0
  lookedAt = null
  bot.entity.position = new Vec3(0.5, 64, 0.5)
  bot.entities[7] = piglin
  bot.inventory.slots = []
  bot.inventory.slots[45] = { name: 'shield', count: 1 }
  bot.inventory.items = () => [{ name: 'shield', count: 1 }]
  const r2 = await enterMod2.enter(session, { aborted: false, onAbort: [] }, { timeoutSeconds: 15 })
  assert.equal(r2.went, true)
  assert.equal(shieldRaised >= 1, true, 'must raise offhand shield during 4s hold when facing visible Piglin')
  assert.ok(lookedAt, 'must look toward portal threat while shielding')
})

// ---------------------------------------------------------------------------
// 2. W17-2b: campaign/travel.ts pickless stall abort + local portal shift & frame.ts radius-8 fallback
// ---------------------------------------------------------------------------
test('W17-2b: travel.ts skips nether_tunnel with 0 picks, breaks after 3 zero-progress legs, and builds local return portal with shift retry', async () => {
  const calls: Array<{ name: string, params: any }> = []
  let portalAttempt = 0
  let partial = false
  let curDim = 'the_nether'
  const travelMod = loadModuleWithMocks('daemon/campaign/travel.ts', {
    './flags': { only: null },
    './state': {
      state: { pos: { x: 100, y: 64, z: 100 }, health: 20, inventory: { obsidian: 12, fire_charge: 2 }, dimension: 'the_nether' },
      died: false,
      known: { portal: { x: 0, y: 64, z: 0 }, netherPortal: { x: 0, y: 64, z: 0 } },
      exitFrameTarget: null,
      setExitFrameTarget () {},
      noteTravelOutcome () {}
    },
    './log': { log: () => {} },
    './queries': {
      have: (k: any) => {
        if (k === 'obsidian') return 12
        if (k instanceof RegExp && k.test('stone_pickaxe')) return 0 // 0 pickaxes!
        return 0
      },
      dim: () => curDim,
      lighter: () => true,
      fireResNow: () => 0
    },
    './observe': { refresh: async () => {} },
    './nether-plan': { EXIT_KIT: true, exitKitNow: () => ({ ready: true }), rodsWanted: () => false, nextBastion: () => null },
    './act': {
      act: async (name: string, params: any) => {
        calls.push({ name, params })
        if (name === 'portal' && params.mode === 'enter') {
          curDim = 'overworld'
          return { detail: { went: true } }
        }
        if (name === 'portal') {
          portalAttempt++
          if (portalAttempt === 1) return { detail: partial
            ? { built: false, frame: { standing: 7 }, stopped: 'рама неполная' }
            : { built: false, stopped: 'Места под раму нет' } }
          return { detail: { built: true, lit: true, frame: { x: 108, y: 64, z: 100 } } }
        }
        return { detail: { arrived: false } }
      }
    },
    './guards': { recoverGuard: async () => {} },
    './kit': { ensurePick: async () => false },
    './nether-trip': {
      leaveNether: async () => { curDim = 'overworld'; return { detail: { went: true } } }
    },
    '../src/nether': { exitChoice: () => ({ mode: 'home', why: 'test' }) }
  })

  // 1) goToward in Nether with 0 picks must skip nether_tunnel and abort after 3 zero-progress legs
  const ok = await travelMod.goToward({ x: 0, y: 64, z: 0 }, 8)
  assert.equal(ok, false)
  assert.equal(calls.some(c => c.name === 'nether_tunnel'), false, 'must NOT call nether_tunnel with 0 pickaxes')
  const gotoCalls = calls.filter(c => c.name === 'goto')
  assert.equal(gotoCalls.length, 3, 'must abort after exactly 3 consecutive zero-progress legs')

  // 2) buildLocalExitPortal shifts laterally on first build failure and succeeds on second
  calls.length = 0
  const built = await travelMod.buildLocalExitPortal()
  assert.equal(built, true)
  const buildCalls = calls.filter(c => c.name === 'portal' && c.params.mode !== 'enter')
  assert.equal(buildCalls.length, 2, 'must retry with lateral shift after first build failure')
  assert.equal(buildCalls[1].params.radius, 8, 'second attempt should pass expanded radius: 8')
  assert.ok(calls.some(c => c.name === 'goto'))
  curDim = 'the_nether'; partial = true; portalAttempt = 0; calls.length = 0
  assert.equal(await travelMod.buildLocalExitPortal(), true)
  assert.equal(calls.some(c => c.name === 'goto'), false, 'seven standing blocks are worth finishing in place')
})

test('W17-2b: nether/frame.ts falls back to radius=8 when radius=4 finds no pad', async () => {
  const planRadii: number[] = []
  const frameMod = loadModuleWithMocks('daemon/src/nether/frame.ts', {
    '../game-clock': { now: () => 1000 },
    '../movement': { sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    '../worlds': { worldOf: () => 'the_nether', same: (a: string, b: string) => a === b, inWorld: () => 'в Аду' },
    '../build': { placeBlockAt: async () => ({ ok: true }) },
    '../items': {
      countOf: (_b: any, n: string) => n === 'obsidian' ? 12 : n === 'fire_charge' ? 2 : 0,
      itemNamed: (_b: any, n: string) => n === 'fire_charge' ? { name: 'fire_charge', count: 2 } : null
    },
    './dig': {
      sleep: async () => {},
      walkNear: async (s: any, _ctl: any, pos: any) => { s.bot.entity.position = pos.offset(0.5, 0, 0.5); return { ok: true, walked: true } },
      inReach: () => true,
      clearCells: async () => ({ ok: true, dug: 0 })
    },
    './plan': {
      FRAME_MIN: 10,
      INNER_W: 2,
      INNER_H: 3,
      PLACE_RADIUS: 4,
      REACH: 4.5,
      PORTAL: 'портал в Ад',
      centre: (p: any) => p.offset(0.5, 0.5, 0.5),
      eyes: (b: any) => b.entity.position.offset(0, 1.62, 0),
      key: (p: any) => `${p.x},${p.y},${p.z}`,
      countLit: () => 6,
      lighterItem: () => ({ name: 'fire_charge' }),
      igniterShortfall: () => null,
      obsidianShortfall: () => null,
      propShortfall: () => null,
      findLitPortal: () => null,
      findFrames: () => [],
      rememberPortal: (_s: any, rec: any) => rec,
      placeOf: () => null,
      planPortal: (_b: any, _me: any, opts: any) => {
        planRadii.push(opts.radius)
        if (opts.radius <= 4) return { ok: false, reasons: ['рядом нет площадки'] }
        const frame10 = [
          new Vec3(7, 63, 0), new Vec3(8, 63, 0),
          new Vec3(6, 64, 0), new Vec3(6, 65, 0), new Vec3(6, 66, 0),
          new Vec3(9, 64, 0), new Vec3(9, 65, 0), new Vec3(9, 66, 0),
          new Vec3(7, 67, 0), new Vec3(8, 67, 0)
        ]
        return {
          ok: true,
          plan: {
            axis: 'x',
            origin: new Vec3(7, 64, 0),
            stand: new Vec3(7, 64, 1),
            frame: frame10,
            inner: [new Vec3(7, 64, 0)],
            dig: [],
            props: [],
            corners: [],
            needObsidian: 10
          }
        }
      }
    },
    './enter': {
      enter: async () => ({}),
      describePortal: () => null
    }
  })

  let litNow = false
  const frameSet = new Set(['7,63,0', '8,63,0', '6,64,0', '6,65,0', '6,66,0', '9,64,0', '9,65,0', '9,66,0', '7,67,0', '8,67,0'])
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 64, 0.5) },
    game: { dimension: 'the_nether' },
    inventory: { items: () => [{ name: 'obsidian', count: 12 }, { name: 'fire_charge', count: 2 }] },
    blockAt: (p: any) => {
      const f = p.floored ? p.floored() : p
      if (litNow && f.x === 7 && f.y === 64 && f.z === 0) return { name: 'nether_portal', boundingBox: 'empty', position: f }
      if (frameSet.has(`${f.x},${f.y},${f.z}`)) return { name: 'obsidian', boundingBox: 'block', position: f }
      return { name: 'air', boundingBox: 'empty', position: f }
    },
    equip: async () => {},
    lookAt: async () => {},
    activateBlock: async () => { litNow = true },
    placeBlock: async () => { litNow = true },
    _genericPlace: async () => { litNow = true },
    findBlocks: () => [],
    findBlock: () => null,
    pathfinder: {
      goto: async () => { bot.entity.position = new Vec3(7.5, 64, 1.5) },
      setGoal () {}
    }
  }
  const session: any = { bot, mcData: { blocksByName: { obsidian: { id: 1 }, nether_portal: { id: 2 } } }, journal: { patch () {}, append () {}, state: {} } }
  const res = await frameMod.portal(session, { aborted: false }, { mode: 'build' })
  assert.deepEqual(planRadii, [4, 8], 'frame.ts must try radius 4 first and fall back to radius 8')
  assert.equal(res.built, true, `res.built false: ${res.stopped || JSON.stringify(res)}`)
  assert.equal(res.lit, true, `res.lit false: ${res.stopped || JSON.stringify(res)}`)
})

// ---------------------------------------------------------------------------
// 3. W17-2c: fortress/tour.ts deckLong prefers open-sky exterior bridge & F3 pie spawner
// ---------------------------------------------------------------------------
test('W17-2c: fortress/tour.ts deckLong prioritizes open-sky exterior bridge over roofed interior corridor and weights F3 pie spawner 1.8x', () => {
  const tourMod = loadModuleWithMocks('daemon/src/fortress/tour.ts', {
    '../game-clock': { now: () => 10_000 },
    '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    '../sight': { seesBlock: () => true },
    '../pick': { blockSeen: () => true },
    '../worlds': { worldOf: () => 'the_nether' },
    './look': { PLACE: 'крепость (ад)', log: () => {}, look: () => ({}), rememberSpawner: () => {}, placeOf: () => null },
    './legs': { legTo: async () => ({}), keepBlocks: () => {}, climbTo: async () => ({}), climbWalk: async () => ({}) }
  })

  // T-intersection at (0,64,0):
  // - East (+x, x=1..12): roofed interior corridor (nether_bricks ceiling at y=67 = feet+3)
  // - West (-x, x=-1..-12): exterior open-sky bridge (air at y=66 and y=67)
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (p: any) => {
      const f = p.floored ? p.floored() : p
      if (f.z === 0 && f.x >= -12 && f.x <= 12) {
        if (f.y === 63) return { name: 'nether_bricks', boundingBox: 'block', position: f }
        if (f.x > 0 && f.y === 67) return { name: 'nether_bricks', boundingBox: 'block', position: f } // roofed interior!
        return { name: 'air', boundingBox: 'empty', position: f }
      }
      return { name: 'air', boundingBox: 'empty', position: f }
    }
  }

  const views = [new Vec3(0.5, 64, 0.5)]
  const pickNoHint = tourMod.deckLong(bot, {}, views, null)
  assert.ok(pickNoHint, 'deckLong should pick a cell')
  assert.equal(pickNoHint.openSky, true, 'without hint, deckLong must choose open-sky exterior bridge')
  assert.equal(pickNoHint.floor.x < 0, true, 'must head west onto the open-sky bridge')

  // With F3 pie spawner hint pointing east (+20, 0), 1.8x pie weight must pull east even if roofed
  const pickPie = tourMod.deckLong(bot, {}, views, { x: 20, z: 0, by: 'пирог' })
  assert.ok(pickPie)
  assert.equal(pickPie.floor.x > 0, true, 'F3 pie spawner bearing must strongly pull toward hint direction')
})

// ---------------------------------------------------------------------------
// 4. W17-2d: No-FR Blaze combat (witherLintelCells, noFrFoodBail, tryQuickBlazeScreen)
// ---------------------------------------------------------------------------
test('W17-2d: witherLintelCells computes 1-wide and 2-wide overhead lintels at y+2 and skips existing lintels', () => {
  const wallMod = loadModuleWithMocks('daemon/src/blaze/wall.ts')

  // 1-wide corridor along +x: walls at z=-1 and z=+1, floor at y=63, air at y=64..66
  const blockAt1Wide = (p: any) => {
    const f = p.floored ? p.floored() : p
    if (f.y <= 63 || f.z === -1 || f.z === 1) return { name: 'nether_bricks', boundingBox: 'block', position: f }
    return { name: 'air', boundingBox: 'empty', position: f }
  }
  const c1 = wallMod.witherLintelCells(blockAt1Wide, new Vec3(0.5, 64, 0.5), new Vec3(3.5, 64, 0.5))
  assert.equal(c1.length, 1, '1-wide corridor should need 1 lintel cell')
  assert.equal(c1[0].y, 66, 'lintel must sit at feet.y + 2 (blocks 2.4-tall Wither Skeleton, allows 1.8-tall player)')

  // 2-wide corridor along +x: walls at z=-1 and z=+2, passage z=0..1
  const blockAt2Wide = (p: any) => {
    const f = p.floored ? p.floored() : p
    if (f.y <= 63 || f.z === -1 || f.z === 2) return { name: 'nether_bricks', boundingBox: 'block', position: f }
    return { name: 'air', boundingBox: 'empty', position: f }
  }
  const c2 = wallMod.witherLintelCells(blockAt2Wide, new Vec3(0.5, 64, 0.5), new Vec3(3.5, 64, 0.5))
  assert.equal(c2.length, 2, '2-wide corridor should place 2 adjacent lintel cells at y+2')
  assert.equal(c2[0].y, 66)
  assert.equal(c2[1].y, 66)

  // Already has lintel at (1,66,0) -> returns []
  const blockAtExisting = (p: any) => {
    const f = p.floored ? p.floored() : p
    if (f.x === 1 && f.y === 66 && f.z === 0) return { name: 'cobblestone', boundingBox: 'block', position: f }
    return blockAt1Wide(f)
  }
  const c3 = wallMod.witherLintelCells(blockAtExisting, new Vec3(0.5, 64, 0.5), new Vec3(3.5, 64, 0.5))
  assert.equal(c3.length, 0, 'existing lintel should return []')
})

test('W17-2d: noFrFoodBail uses flexible food-points & rods-left risk pricing instead of rigid count<=2 && hp<18', () => {
  const surviveMod = loadModuleWithMocks('daemon/src/blaze/hold/survive.ts', {
    '../../game-clock': { now: () => 10_000 },
    '../../movement': { sleep: async () => {}, xyz: (p: any) => p },
    '../../items': { countOf: () => 0 },
    '../../combat-safety': {},
    '../targets': { log: () => {}, reachTo: () => 0, lavaNear: () => false, liveBlazes: () => [], FOOD_RE: /(beef|porkchop|bread|apple|sweet_berries|mutton|chicken)/, blocksHave: () => 10 },
    '../potions': { hasEffect: () => false, drinkFireResistance: async () => '' },
    '../radar': { myEye: () => new Vec3(0, 1.62, 0), seesMe: () => false },
    '../post': { DOOR_SIDES: [], solidB: () => true },
    '../bunker': { planKillBox: () => ({ none: true }) },
    './state': {},
    './rest': {}
  })

  // 2 steaks = 16 food pts at 16 HP with 4 rods left -> must NOT bail (old rigid gate bailed!)
  assert.equal(surviveMod.noFrFoodBail({ hp: 16, items: [{ name: 'cooked_beef', count: 2 }], rodsLeft: 4 }), false)
  // 0 food at 11 HP with 1 rod left -> finish last rod, do NOT bail!
  assert.equal(surviveMod.noFrFoodBail({ hp: 11, items: [], rodsLeft: 1 }), false)
  // 0 food at 11 HP with 4 rods left -> bail safely
  assert.equal(surviveMod.noFrFoodBail({ hp: 11, items: [], rodsLeft: 4 }), true)
  // 1 sweet berry (2 food pts) at 10 HP with 3 rods left -> bail safely
  assert.equal(surviveMod.noFrFoodBail({ hp: 10, items: [{ name: 'sweet_berries', count: 1 }], rodsLeft: 3 }), true)
})

test('W17-2d: tryQuickBlazeScreen places 1-2 LOS cover blocks when no FR and full bunker unavailable', async () => {
  const placed: any[] = []
  const wallMod = loadModuleWithMocks('daemon/src/blaze/wall.ts')
  const fightMod = loadModuleWithMocks('daemon/src/blaze/hold/fight.ts', {
    '../../game-clock': { now: () => 10_000 },
    '../../movement': { sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    '../../items': { countOf: () => 0, itemNamed: () => null },
    '../../play-policy': { canUseRanged: () => false },
    '../../build': {
      placeBlockAt: async (_bot: any, pos: any) => { placed.push(pos.clone()); return { ok: true } }
    },
    '../targets': { log: () => {}, reachTo: () => 8, seesMob: () => true, ents: () => [], liveBlazes: () => [], bystanderOnLine: () => false, OTHER_FOES: new Set(), arrowsHave: () => 0, blocksHave: () => 12 },
    '../approach': { makeTrack: () => ({}), walkNear: async () => {} },
    '../radar': { MELEE: 2.8, swingMs: () => 625, BOW_MIN: 4, BOW_MAX: 16, NEAR: 16, myEye: () => new Vec3(0.5, 65.62, 0.5), floorBelow: () => true, aimFrac: () => 0.5, blazeEye: (e: any) => e.position.offset(0, 1.4, 0), seesMe: () => true },
    '../bunker': { buildBunker: async () => ({ ok: false }) },
    '../wall': wallMod,
    './state': {
      p0: () => ({}),
      fireproof: () => false,
      lockOwner: () => null,
      equipSword: async () => {},
      swingFor: async () => false,
      setShield: async () => {},
      stopWalking: () => {},
      inBunker: () => false,
      meleeThreat: () => null,
      checkSafety: () => ({ action: 'ok' }),
      dangersNow: () => [],
      faceFor: () => new Vec3(5, 65, 0)
    },
    './rest': { restNow: async () => ({ rested: false }) }
  })

  const blaze = { id: 9, name: 'blaze', position: new Vec3(6.5, 64, 0.5), isValid: true }
  const hs: any = {
    bot: {
      entity: { position: new Vec3(0.5, 64, 0.5) },
      inventory: { slots: [], items: () => [{ name: 'cobblestone', count: 12 }] },
      blockAt: (p: any) => {
        const f = p.floored ? p.floored() : p
        if (f.y <= 63) return { name: 'nether_bricks', boundingBox: 'block', position: f }
        return { name: 'air', boundingBox: 'empty', position: f }
      }
    },
    ctl: { aborted: false },
    radar: { incoming: () => [], untilDanger: () => 1500 },
    bunker: null,
    boxPlan: null,
    boxTries: 0,
    out: {},
    setPhase: () => {}
  }

  const ok = await fightMod.tryQuickBlazeScreen(hs, { now: 10_000, vis: [blaze] }, { urgent: false })
  assert.equal(ok, true, 'must place quick LOS screen wall against charging blaze without FR')
  assert.equal(placed.length >= 1 && placed.length <= 2, true, 'screenCells should place 1-2 blocks (support + LOS blocker)')
  assert.equal(hs.out.screens >= 1, true)
})

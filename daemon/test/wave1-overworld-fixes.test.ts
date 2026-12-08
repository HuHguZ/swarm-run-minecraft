'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import * as esbuild from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { structureWorth } from '../src/campaign/structure-value'
import { castHazard } from '../src/fauna/basics'
import { castPortal } from '../src/cast/portal'
import { pour, scoop } from '../src/cast/bucket'
import { castCell as castCell1 } from '../src/cast1/cell'
import { geom1 } from '../src/cast1/geometry'
import { flintGrind } from '../src/flint-grind'
import { place } from '../src/actions/place'
import { digDown } from '../src/actions/dig-down'
import { tunnel } from '../src/mining/drift'
import { shaftDown } from '../src/mining/shaft'
import { extras } from '../src/structures/handlers'
import { campaignTs } from './campaign-source'
import { cjsContext } from './cjs-context'

// ------------------------------------------------------------------ 1. P0-O1: Structure value & village golem
test('P0-O1: village prior includes expected iron golem loot (~3.5 iron) while staying negative when far', () => {
  const needs = { iron: 8, lighter: true, food: 8, portal: false, diamondPick: true, beds: 5, gold: 4 }
  const near = structureWorth('village', 40, needs)!
  const far = structureWorth('village', 400, needs)!
  const ironRow = near.items.find(row => row[0] === 'iron')
  assert.ok(ironRow && ironRow[1] >= 4.0, `expected golem iron in village prior, got ${JSON.stringify(ironRow)}`)
  assert.ok(near.net > 100, `expected strong positive net value for nearby village, got ${near.net}`)
  assert.ok(far.net < 0, `far village must remain negative, got ${far.net}`)
})

test('P0-O1: ruined_portal at 98m realistically values obsidian, lighter and golden_armor when needed', () => {
  const needs = { iron: 8, lighter: true, food: 8, portal: false, diamondPick: true, beds: 5, gold: 4 }
  const w = structureWorth('ruined_portal', 98, needs)!
  assert.ok(w.net > 0, `expected ruined_portal at 98m to pay off when kit+gold needed, got ${w.net}`)
  const goldArmor = w.items.find(r => r[0] === 'golden_armor')
  const obs = w.items.find(r => r[0] === 'obsidian')
  assert.ok(goldArmor && goldArmor[2] > 10, `expected golden_armor > 10s, got ${JSON.stringify(goldArmor)}`)
  assert.ok(obs && obs[2] >= 10, `expected obsidian >= 10s, got ${JSON.stringify(obs)}`)
})

test('P0-O1: village extras harvests visible iron_golem via golemKill and skips when low HP', async () => {
  const golemMod: typeof import('../src/fauna/golem') = require('../src/fauna/golem')
  const origKill = golemMod.golemKill
  let called = 0
  golemMod.golemKill = async () => { called++; return { killed: true, iron: 4, hits: 6, pillar: 3, steps: [] } }
  try {
    const registry = require('prismarine-registry')('1.21.11')
    const makeSession = (hp: number) => ({
      bot: {
        health: hp,
        registry,
        entity: { position: new Vec3(0, 64, 0), height: 1.8, eyeHeight: 1.62 },
        entities: {
          1: { id: 1, name: 'iron_golem', position: new Vec3(8, 64, 0), height: 2.7, isValid: true }
        },
        world: { raycast: () => null },
        inventory: { items: () => [{ name: 'cobblestone', count: 16 }] },
        blockAt: () => ({ name: 'air', boundingBox: 'empty', shapes: [] }),
        findBlocks: () => []
      }
    })
    const outOk: any = { lines: [], disarmed: [], fought: [], took: {} }
    await extras(makeSession(20), { aborted: false }, { kind: 'village', x: 0, y: 64, z: 0 }, outOk, { beds: 0, food: false })
    assert.equal(called, 1)
    assert.equal(outOk.took.iron_ingot, 4)
    assert.deepEqual(outOk.fought, ['iron_golem'])

    const outLowHp: any = { lines: [], disarmed: [], fought: [], took: {} }
    await extras(makeSession(8), { aborted: false }, { kind: 'village', x: 0, y: 64, z: 0 }, outLowHp, { beds: 0, food: false })
    assert.equal(called, 1, 'should not engage golem below 12 HP')
  } finally {
    golemMod.golemKill = origKill
  }
})

// ------------------------------------------------------------------ 2. P0-O2: Burrow 1x2 crafting_table placement & smeltAll plank reserve
test('P0-O2: place() inside a 1x2 burrow ignores hidden air behind walls, carves a safe niche, and places crafting_table', async () => {
  const registry = require('prismarine-registry')('1.21.11')
  const Block = require('prismarine-block')(registry)
  // Sealed 1x2 burrow at (0,64,0)-(0,65,0) surrounded by stone walls, with hidden cave air at x=2 (behind x=1 wall!).
  const world = new Map<string, string>()
  const set = (x: number, y: number, z: number, name: string) => world.set(`${x},${y},${z}`, name)
  for (let x = -3; x <= 3; x++) for (let y = 62; y <= 67; y++) for (let z = -3; z <= 3; z++) set(x, y, z, 'stone')
  set(0, 64, 0, 'air')
  set(0, 65, 0, 'air')
  // Hidden cave behind the east wall (x=2): old collect() returned this and failed 8x with "грань постановки не видна"!
  set(2, 64, 0, 'air')
  set(2, 65, 0, 'air')
  // Soft dirt block at north wall head level (0,65,-1) on top of solid (0,64,-1)
  set(0, 65, -1, 'dirt')

  const dug: string[] = []
  const placedBlocks: string[] = []
  const mkBlock = (p: any) => {
    const f = p.floored()
    const name = world.get(`${f.x},${f.y},${f.z}`) || 'stone'
    const b = Block.fromStateId(registry.blocksByName[name].defaultState)
    b.position = f
    return b
  }
  const bot: any = {
    registry,
    entity: { id: 1, name: 'player', position: new Vec3(0.5, 64, 0.5), width: 0.6, height: 1.8, eyeHeight: 1.62 },
    entities: {},
    game: { dimension: 'overworld', minY: -64, height: 384 },
    inventory: {
      items: () => [
        { name: 'crafting_table', type: registry.itemsByName.crafting_table.id, count: 1 },
        { name: 'stone_pickaxe', type: registry.itemsByName.stone_pickaxe.id, count: 1 }
      ]
    },
    heldItem: null,
    equip: async (it: any) => { bot.heldItem = it },
    lookAt: async () => {},
    look: async () => {},
    blockAt: mkBlock,
    world: {
      // Minimal DDA raycast so faceAim genuinely sees walls blocking x=2 and sees the carved niche at (0,65,-1)!
      raycast (origin: any, dir: any, range: number, matcher: any) {
        const step = 0.05
        const steps = Math.ceil(range / step)
        let lastKey = ''
        for (let i = 1; i <= steps; i++) {
          const cur = origin.plus(dir.scaled(i * step))
          const f = cur.floored()
          const k = `${f.x},${f.y},${f.z}`
          if (k === lastKey) continue
          lastKey = k
          const b = mkBlock(f)
          if (b.boundingBox === 'block') {
            if (!matcher || matcher(b, { intersect: () => ({ face: 1, pos: cur }) })) return b
          }
        }
        return null
      }
    },
    dig: async (b: any) => {
      dug.push(`${b.name}@${b.position.x},${b.position.y},${b.position.z}`)
      set(b.position.x, b.position.y, b.position.z, 'air')
    },
    placeBlock: async (ref: any, face: any) => {
      const target = ref.position.plus(face)
      // Enforce honest sight: refuse placing into x=2 behind wall!
      if (target.x === 2) throw new Error('грань постановки не видна')
      set(target.x, target.y, target.z, bot.heldItem?.name || 'crafting_table')
      placedBlocks.push(`${target.x},${target.y},${target.z}`)
    }
  }
  const session: any = { bot, mcData: registry, journal: { state: {}, patch () {} } }
  const res = await place(session, { aborted: false }, { block: 'crafting_table' })
  assert.equal(res.placed, 'crafting_table')
  assert.ok(dug.some(d => d.startsWith('dirt@0,65,-1')), `expected soft dirt niche carved, dug=${JSON.stringify(dug)}`)
  assert.equal(world.get('0,65,-1'), 'crafting_table')
  assert.equal(world.get('2,64,0'), 'air', 'must not place through walls into hidden cave')
})

test('P0-O2: smeltAll preserves >= 6 planks when no crafting_table is carried so iron crafting never deadlocks', async () => {
  const source = campaignTs()
  const body = source.slice(source.indexOf('async function smeltAll ('), source.indexOf('async function lightUp ('))
  const calls: any[] = []
  const state: any = { inventory: { raw_iron: 4, oak_planks: 6 }, pos: { x: 0, y: 16, z: 0 } }
  const have = (pat: any) => Object.entries(state.inventory).reduce((n, [k, v]) => n + ((typeof pat === 'string' ? k === pat : pat.test(k)) ? Number(v) : 0), 0)
  const ctx: any = {
    state, have, LOGS: /_(log|stem)$/, COBBLE: /^(cobblestone|cobbled_deepslate)$/, RAW: /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/,
    dim: () => 'overworld', died: false, strategyInterrupted: false,
    refresh: async () => {}, unclutter: async () => {}, ensureTable: async () => false,
    mineSeenAll: async () => {}, planksFor: () => null, craft: async () => false,
    log: () => {},
    act: async (m: string, p: any) => { calls.push({ m, p }); return { status: 'done' } }
  }
  vm.createContext(cjsContext(ctx))
  vm.runInContext(esbuild.transformSync(body, { loader: 'ts', format: 'cjs' }).code, ctx)
  await ctx.smeltAll('raw_iron', 'iron_ingot', { max: 4 })
  assert.equal(calls.filter(c => c.m === 'smelt').length, 0, 'must not burn the last 6 planks needed for crafting_table + sticks')
})

// ------------------------------------------------------------------ 3. P0-O3: Portal Casting Safety & Reliability
test('P0-O3: castHazard detects slime, phantom, iron_golem and enderman; castPortal aborts immediately on visible mob', async () => {
  for (const name of ['slime', 'phantom', 'iron_golem', 'enderman']) {
    const bot: any = {
      entity: { position: new Vec3(0, 64, 0), height: 1.8 },
      world: { raycast: () => null },
      entities: { 1: { id: 1, name, position: new Vec3(7, 64, 0), height: 1.8 } },
      blockAt: () => ({ name: 'air' })
    }
    const hz = castHazard(bot)
    assert.ok(hz && hz.name === name, `expected castHazard to flag ${name}`)
  }
  const session: any = {
    bot: {
      entity: { position: new Vec3(0, 64, 0), height: 1.8 },
      world: { raycast: () => null },
      entities: { 1: { id: 1, name: 'skeleton', position: new Vec3(9, 64, 0), height: 1.8 } },
      inventory: { items: () => [{ name: 'bucket', count: 2 }, { name: 'cobblestone', count: 20 }] },
      blockAt: () => ({ name: 'air' }),
      pathfinder: { setGoal () {} },
      clearControlStates () {}
    }
  }
  const r = await castPortal(session, { aborted: false, onAbort: [] })
  assert.equal(r.code, 'CAST_UNSAFE')
  assert.match(r.stopped, /skeleton/)
})

test('P0-O3: pour() aborts cleanly when ctl.aborted triggers before click and never activates bucket', async () => {
  let activated = 0
  const ctl = { aborted: false }
  const bot: any = {
    _ndLavaWork: false,
    entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8, eyeHeight: 1.62 },
    heldItem: { name: 'lava_bucket' },
    inventory: { items: () => [{ name: 'lava_bucket', count: 1 }] },
    equip: async () => {},
    lookAt: async () => { ctl.aborted = true },
    activateItem: () => { activated++ },
    world: {
      raycast: (_o: any, _d: any, _r: number, cb: any) => {
        const b: any = { name: 'stone', position: new Vec3(1, 63, 0), shapes: [[0, 0, 0, 1, 1, 1]] }
        cb(b, { intersect: () => ({ face: 1 }) })
        return b
      }
    }
  }
  const r = await pour(bot, 'lava_bucket', new Vec3(1, 63, 0), new Vec3(0, 1, 0), ctl)
  assert.equal(r.ok, false)
  assert.equal(activated, 0, 'aborted pour must never call activateItem')
  assert.equal(bot._ndLavaWork, false, '_ndLavaWork must be restored in finally')
})

test('P0-O3: scoop() refuses blind click fallback when scoopAim is blocked by a solid lip', async () => {
  let activated = 0
  const bot: any = {
    entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8, eyeHeight: 1.62 },
    heldItem: { name: 'bucket' },
    inventory: { items: () => [{ name: 'bucket', count: 1 }] },
    equip: async () => {},
    lookAt: async () => {},
    activateItem: () => { activated++ },
    blockAt: (p: any) => {
      const f = p.floored()
      if (f.equals(new Vec3(2, 64, 0))) return { name: 'lava', position: f, metadata: 0, boundingBox: 'empty', getProperties: () => ({ level: 0 }) }
      if (f.equals(new Vec3(1, 64, 0)) || f.equals(new Vec3(1, 65, 0))) return { name: 'stone', position: f, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
      return { name: 'air', position: f, boundingBox: 'empty', shapes: [] }
    },
    world: {
      // Every ray hits the obstructing stone wall at (1,64,0) before reaching (2,64,0)
      raycast: (_o: any, _d: any, _r: number, cb: any) => {
        const wall: any = { name: 'stone', position: new Vec3(1, 64, 0), boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
        if (cb) cb(wall, { intersect: () => ({ face: 4, pos: new Vec3(1, 64.5, 0.5) }) })
        return wall
      }
    }
  }
  const ok = await scoop(bot, new Vec3(2, 64, 0), 'lava', { aborted: false })
  assert.equal(ok, false)
  assert.equal(activated, 0, 'scoop must refuse when scoopAim is null instead of blind-clicking')
})

test('P0-O3: cast1/cell waits up to 450ms for delayed 250ms lava->obsidian solidification without losing water bucket', async () => {
  const g = geom1(new Vec3(0, 65, 0), 'x', 1)
  const cellPos = g.at(0, -1)
  const waterPos = g.F(0, -1)
  const lavaSrc = g.H(0, -1)
  const blocks = new Map<string, any>()
  const k = (p: any) => `${p.x},${p.y},${p.z}`
  blocks.set(k(cellPos), { name: 'air', position: cellPos, boundingBox: 'empty', shapes: [] })
  blocks.set(k(waterPos), { name: 'air', position: waterPos, boundingBox: 'empty', shapes: [] })
  blocks.set(k(lavaSrc), { name: 'lava', position: lavaSrc, metadata: 0, boundingBox: 'empty', shapes: [], getProperties: () => ({ level: 0 }) })
  blocks.set(k(lavaSrc.offset(0, 1, 0)), { name: 'air', position: lavaSrc.offset(0, 1, 0), boundingBox: 'empty', shapes: [] })
  const inv: Record<string, number> = { water_bucket: 1, bucket: 0, lava_bucket: 0 }
  let step = 0
  const bot: any = {
    entity: { position: g.G(0, 0).offset(0.5, 0, 0.5), height: 1.8, eyeHeight: 1.62 },
    heldItem: { name: 'water_bucket' },
    inventory: { items: () => Object.entries(inv).filter(([, c]) => c > 0).map(([name, count]) => ({ name, count })) },
    equip: async (it: any) => { bot.heldItem = it },
    lookAt: async () => {},
    world: {
      raycast: (origin: any, dir: any) => {
        // Return target ref with matching face for aimFor, null for scoopAim ray obstructions
        const hitPos = origin.plus(dir.scaled(2)).floored()
        return { name: 'stone', position: hitPos, face: 1, shapes: [[0, 0, 0, 1, 1, 1]] }
      }
    },
    blockAt: (p: any) => blocks.get(k(p.floored())) || { name: 'stone', position: p.floored(), boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] },
    activateItem: () => {
      step++
      if (step === 1) { // pour water
        inv.water_bucket--; inv.bucket++
        blocks.set(k(waterPos), { name: 'water', position: waterPos, metadata: 0, boundingBox: 'empty', getProperties: () => ({ level: 0 }) })
      } else if (step === 2) { // scoop lava
        inv.bucket--; inv.lava_bucket++
        blocks.set(k(lavaSrc), { name: 'air', position: lavaSrc, boundingBox: 'empty' })
      } else if (step === 3) { // pour lava -> obsidian forms after 220ms (> old 120ms timeout!)
        inv.lava_bucket--; inv.bucket++
        blocks.set(k(cellPos), { name: 'lava', position: cellPos, metadata: 0, boundingBox: 'empty', getProperties: () => ({ level: 0 }) })
        setTimeout(() => {
          blocks.set(k(cellPos), { name: 'obsidian', position: cellPos, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] })
        }, 220)
      } else if (step === 4) { // scoop water back
        inv.bucket--; inv.water_bucket++
        blocks.set(k(waterPos), { name: 'air', position: waterPos, boundingBox: 'empty' })
      }
    }
  }
  const castMod = require('../src/cast')
  const origAimFor = castMod._in.aimFor
  const origScoopAim = castMod._in.scoopAim
  castMod._in.aimFor = (_b: any, ref: any) => ref.offset(0.5, 1, 0.5)
  castMod._in.scoopAim = (_b: any, cell: any) => cell.offset(0.5, 0.5, 0.5)
  try {
    const ox: any = {
      session: { bot }, ctl: { aborted: false, onAbort: [] }, p: {}, bot,
      t0: Date.now(), deadline: Date.now() + 10000, report: { cast: [], refills: 0, trace: [] },
      g, h: 0, col: 0, pc: g.G(0, 0), used: new Set(), digKeys: new Set(), own: new Set(), support: new Map()
    }
    const r = await castCell1(ox, { c: cellPos, w: waterPos, water: [[waterPos.offset(0, -1, 0), new Vec3(0, 1, 0)]], lava: [[cellPos.offset(0, -1, 0), new Vec3(0, 1, 0)]] })
    assert.equal(r.ok, true, `expected castCell to wait for 220ms obsidian solidification, got ${JSON.stringify(r)}`)
    assert.equal(inv.water_bucket, 1, 'water bucket must be recovered cleanly')
  } finally {
    castMod._in.aimFor = origAimFor
    castMod._in.scoopAim = origScoopAim
  }
})

test('P0-O3: session.portal mode=cast includes damage in interruptOn and narrows _ndLavaWork', async () => {
  const { portal } = require('../src/session/resources')
  let lavaWorkDuringCast: boolean | undefined
  let capturedOpts: any = null
  const bot: any = {
    _ndLavaWork: false,
    entity: { position: new Vec3(0, 64, 0), height: 1.8 },
    world: { raycast: () => null },
    inventory: { items: () => [{ name: 'bucket', count: 2 }, { name: 'cobblestone', count: 20 }] },
    blockAt: () => ({ name: 'air' }),
    pathfinder: { setGoal () {} },
    clearControlStates () {},
    get entities () {
      lavaWorkDuringCast = !!bot._ndLavaWork
      return { 1: { id: 1, name: 'skeleton', position: new Vec3(8, 64, 0), height: 1.8 } }
    }
  }
  const mockSession: any = {
    bot,
    require () {},
    updateMovements () {},
    runIntent (_name: string, fn: any, opts: any) {
      capturedOpts = opts
      return fn({ aborted: false, onAbort: [] })
    }
  }
  const r = await portal.call(mockSession, { mode: 'cast' })
  assert.equal(r.code, 'CAST_UNSAFE')
  assert.ok(Array.isArray(capturedOpts?.interruptOn) && capturedOpts.interruptOn.includes('damage'),
    `expected damage in interruptOn, got ${JSON.stringify(capturedOpts?.interruptOn)}`)
  assert.equal(lavaWorkDuringCast, false, '_ndLavaWork must NOT be held true across the entire cast intent')
})

test('P0-O4: cook() refuses to mine stone during night, dusk, foes, or low HP', async () => {
  const source = campaignTs()
  const body = source.slice(source.indexOf('async function cook ('), source.indexOf('async function furnaceBack ('))
  const runCook = async (sit: any, health: number) => {
    const calls: string[] = []
    const state: any = { health, inventory: { beef: 3, oak_log: 2 } }
    const have = (pat: any) => Object.entries(state.inventory).reduce((n, [k, v]) => n + ((typeof pat === 'string' ? k === pat : pat.test(k)) ? Number(v) : 0), 0)
    const ctx: any = {
      state, sit, have, COBBLE: /^(cobblestone|cobbled_deepslate)$/, RAW: /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/,
      ROUTE_COOKED_HUNGER: { cooked_beef: 8 }, routeCookedHunger: () => 0,
      refresh: async () => {}, sense: async () => {}, smeltAll: async () => {}, furnaceBack: async () => {}, log: () => {},
      act: async (m: string) => { calls.push(m); return { status: 'done' } }
    }
    vm.createContext(cjsContext(ctx))
    vm.runInContext(esbuild.transformSync(body, { loader: 'ts', format: 'cjs' }).code, ctx)
    await ctx.cook()
    return calls
  }
  assert.deepEqual(await runCook({ night: true, dusk: false, foes: 0 }, 20), [])
  assert.deepEqual(await runCook({ night: false, dusk: true, foes: 0 }, 20), [])
  assert.deepEqual(await runCook({ night: false, dusk: false, foes: 1 }, 20), [])
  assert.deepEqual(await runCook({ night: false, dusk: false, foes: 0 }, 10), [])
  assert.ok((await runCook({ night: false, dusk: false, foes: 0 }, 20)).includes('mine'))
})

// ------------------------------------------------------------------ 4. P0-O4: flint-grind ceiling hazard & LIVE Slot 1 fractional HP
test('P0-O4: flintGrind refuses niche with lava or falling gravel above (c.offset(0,2,0)) and aborts on hostile threat', async () => {
  const world = new Map<string, string>()
  const set = (x: number, y: number, z: number, name: string) => world.set(`${x},${y},${z}`, name)
  for (let x = -2; x <= 2; x++) for (let y = 62; y <= 67; y++) for (let z = -2; z <= 2; z++) set(x, y, z, 'stone')
  set(0, 64, 0, 'air')
  set(0, 65, 0, 'air')
  // Put lava or gravel at y=66 above ALL 4 adjacent niche sides
  set(1, 66, 0, 'lava')
  set(-1, 66, 0, 'gravel')
  set(0, 66, 1, 'sand')
  set(0, 66, -1, 'water')
  let dugAny = false
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8 },
    entities: {},
    world: { raycast: () => null },
    inventory: { items: () => [{ name: 'gravel', count: 5 }] },
    blockAt: (p: any) => {
      const f = p.floored()
      const name = world.get(`${f.x},${f.y},${f.z}`) || 'stone'
      return { name, position: f, boundingBox: name === 'air' || /lava|water/.test(name) ? 'empty' : 'block', shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]] }
    },
    dig: async () => { dugAny = true }
  }
  const r = await flintGrind({ bot }, { aborted: false }, { max: 5, timeoutSeconds: 10 })
  assert.equal(r.ok, false)
  assert.equal(dugAny, false, 'flintGrind must NOT dig niche under lava/water/gravel/sand ceiling')

  // Now open a spot at (1,64,0) and spawn a visible zombie nearby -> must abort before placing gravel!
  set(1, 64, 0, 'air'); set(1, 65, 0, 'air'); set(1, 66, 0, 'air')
  bot.entities = { 1: { id: 1, name: 'zombie', position: new Vec3(5, 64, 0), height: 1.8 } }
  const rThreat = await flintGrind({ bot }, { aborted: false }, { max: 5, timeoutSeconds: 10 })
  assert.equal(rThreat.ok, false)
  assert.match(String(rThreat.stopped || ''), /zombie/)
})

test('P0-O4 (LIVE Slot 1): fractional alive HP (0 < bot.health < 1) never reports здоровья 0 or хп 0 in dig_down/tunnel/shaft', async () => {
  const registry = require('prismarine-registry')('1.21.11')
  const mkBot = () => ({
    health: 0.4,
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, height: 1.8, onGround: true },
    entities: {},
    inventory: { items: () => [{ name: 'stone_pickaxe', type: registry.itemsByName.stone_pickaxe.id, count: 1 }] },
    clearControlStates () {},
    stopDigging () {},
    pathfinder: { setGoal () {} },
    blockAt: (p: any) => ({ name: p.y < 64 ? 'stone' : 'air', position: p.floored(), boundingBox: p.y < 64 ? 'block' : 'empty', shapes: [] })
  })
  const session = { bot: mkBot(), mcData: registry, cfg: { fairPlay: true }, journal: { state: {}, patch () {} } }
  const ctl = { aborted: false, onAbort: [] }

  const stairs = await digDown(session, ctl, { mode: 'stairs', depth: 4, timeoutSeconds: 30 })
  assert.match(String(stairs.stopped), /здоровья 1/, `expected здоровья 1, got ${stairs.stopped}`)
  assert.doesNotMatch(String(stairs.stopped), /здоровья 0/)

  const dr = await tunnel(session, ctl, { direction: 'east', length: 4, timeoutSeconds: 30 })
  assert.match(String(dr.stopped), /здоровья 1/, `expected здоровья 1, got ${dr.stopped}`)
  assert.doesNotMatch(String(dr.stopped), /здоровья 0/)

  const sh = await shaftDown(session, ctl, { length: 4, timeoutSeconds: 30 })
  assert.match(String(sh.stopped), /хп 1/, `expected хп 1, got ${sh.stopped}`)
  assert.doesNotMatch(String(sh.stopped), /хп 0/)
})

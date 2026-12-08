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

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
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
// 1. W14-1a: makeBastionSearchToolFilter allows iron_pickaxe down to >= 40
//    durability reserve when no stone/wood pick exists & none is craftable
// ---------------------------------------------------------------------------
test('W14-1a: bastion search reserve allows iron_pickaxe >=40 dur when no expendable pick exists or is craftable', () => {
  const prevSpare = process.env.ND_BAST_IRON_SPARE
  delete process.env.ND_BAST_IRON_SPARE
  try {
    let craftable = 0
    let items: any[] = []
    const bot: any = { inventory: { items: () => items } }

    const legs = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
      '../game-clock': { now: () => 0, setTimeout: () => 0, clearTimeout () {} },
      '../movement': { travelXZ: async () => ({ ok: false }), gotoPath: async () => {} },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      './look': { log () {}, bastionNear: () => false },
      '../tunnel': {
        makeToolFilter: () => (it: any, block: any) => !/^(iron|diamond|netherite)_pickaxe$/.test(it.name) || /^(gold_block|obsidian)$/.test(block?.name || ''),
        pickBudget: () => ({ craftable })
      }
    })

    const netherrack = { name: 'netherrack' }
    const cobble = { name: 'cobblestone' }
    const goldBlock = { name: 'gold_block' }

    // Case 1 (Slot 3 deadlock): 0 stone/wood picks, 0 craftable, full iron_pickaxe (250 dur) -> ALLOWED for netherrack & cobble!
    const fullIron = { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 0 }
    items = [fullIron]
    craftable = 0
    const f1 = legs.makeBastionSearchToolFilter(bot, {})
    assert.equal(f1(fullIron, netherrack), true, 'full iron_pickaxe must dig netherrack when no stone pick exists or is craftable')
    assert.equal(f1(fullIron, cobble), true, 'full iron_pickaxe must dig cobblestone when no stone pick exists or is craftable')
    assert.equal(f1(fullIron, goldBlock), true, 'iron_pickaxe must dig gold_block')

    // Case 2: iron_pickaxe at 20 remaining durability (< 24 W19 reserve) -> PRESERVED for gold only!
    const lowIron = { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 230 }
    items = [lowIron]
    craftable = 0
    const f2 = legs.makeBastionSearchToolFilter(bot, {})
    assert.equal(f2(lowIron, netherrack), false, 'iron_pickaxe below 24 dur reserve must NOT dig netherrack')
    assert.equal(f2(lowIron, goldBlock), true, 'iron_pickaxe below 24 dur reserve still mines gold_block')

    // Case 3: stone_pickaxe carried -> iron_pickaxe preserved!
    const stonePick = { name: 'stone_pickaxe', maxDurability: 131, durabilityUsed: 10 }
    items = [fullIron, stonePick]
    craftable = 0
    const f3 = legs.makeBastionSearchToolFilter(bot, {})
    assert.equal(f3(fullIron, netherrack), false, 'iron_pickaxe stays preserved while stone_pickaxe is carried')
    assert.equal(f3(stonePick, netherrack), true, 'stone_pickaxe digs netherrack')

    // Case 4: 0 stone picks, but craftable >= 1 -> iron_pickaxe preserved!
    items = [fullIron]
    craftable = 2
    const f4 = legs.makeBastionSearchToolFilter(bot, {})
    assert.equal(f4(fullIron, netherrack), false, 'iron_pickaxe stays preserved when stone_pickaxe can be crafted locally')
  } finally {
    if (prevSpare === undefined) delete process.env.ND_BAST_IRON_SPARE
    else process.env.ND_BAST_IRON_SPARE = prevSpare
  }
})

// ---------------------------------------------------------------------------
// 2. W14-1b: replenishNetherTools blacklists unreachable cached stem coords
//    after 2 failed goto attempts and switches to explore instead of 20x loop
// ---------------------------------------------------------------------------
test('W14-1b: replenishNetherTools blacklists unreachable cached woodAt after 2 failed goto calls and falls back to explore', async () => {
  const NS = loadModuleWithMocks('daemon/src/campaign/nether-supply.ts', {})
  NS.resetFailedWoodTargets()

  let clock = 100_000
  const calls: Array<{ method: string; params: any }> = []
  const woodAt = { x: 42, y: 35, z: -11 }

  const makePort = () => ({
    observe: async () => ({
      dimension: 'the_nether',
      health: 20,
      inventory: { iron_pickaxe: 1, cobblestone: 136, stick: 6 },
      pickSwings: 27,
      woodAt,
      pos: { x: 32, y: 41, z: -25 }
    }),
    act: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      clock += 5_000
      if (method === 'goto') return { status: 'failed', error: 'застрял на air у netherrack: за 45с не сдвинулся' }
      return { status: 'failed' }
    },
    craft: async () => false,
    now: () => clock,
    interrupted: () => false,
    log () {}
  })

  // Call 1: tries goto (42,35,-11) -> 1st failure (not yet blacklisted)
  await NS.replenishNetherTools(makePort())
  assert.equal(calls.filter(c => c.method === 'goto').length, 1)
  assert.equal(NS.isWoodTargetBlocked(woodAt, clock), false)

  // Call 2: tries goto (42,35,-11) -> 2nd failure -> blacklisted AND immediately falls back to explore!
  await NS.replenishNetherTools(makePort())
  assert.equal(calls.filter(c => c.method === 'goto').length, 2)
  assert.equal(NS.isWoodTargetBlocked(woodAt, clock), true, '(42,35,-11) must be blacklisted after 2 failed goto calls')
  assert.ok(calls.some(c => c.method === 'explore'), 'must immediately fall back to explore once cached stem is blacklisted')

  // Call 3: must NOT call goto (42,35,-11) again! Must call explore directly.
  const gotoBefore = calls.filter(c => c.method === 'goto').length
  const exploreBefore = calls.filter(c => c.method === 'explore').length
  await NS.replenishNetherTools(makePort())
  assert.equal(calls.filter(c => c.method === 'goto').length, gotoBefore, 'blacklisted woodAt must NOT be retried with goto')
  assert.ok(calls.filter(c => c.method === 'explore').length > exploreBefore, 'call 3 must use explore instead of cached goto')

  // After TTL (>600s), blacklist expires cleanly.
  assert.equal(NS.isWoodTargetBlocked(woodAt, clock + 601_000), false, 'blacklist TTL must expire cleanly')
})

// ---------------------------------------------------------------------------
// 3. W14-1c: ensureNearGoldBoots skips retrying after a 0-nugget dry attempt
//    until bot moves >= 16 blocks OR >= 300s have elapsed
// ---------------------------------------------------------------------------
test('W14-1c: ensureNearGoldBoots throttles dry 35/36 gold top-up until moved >=16 blocks or >=300s elapsed', async () => {
  const calls: Array<{ method: string; params: any }> = []
  let nowMs = 1_000_000

  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 32, y: 41, z: -25 },
      armor: {},
      tactics: { threatLevel: 0, active: false },
      inventory: { gold_nugget: 35, iron_pickaxe: 1, cobblestone: 136 }
    };
    sit = { foes: 0, inLava: false };
    refresh = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'observe') return { status: 'done', detail: { entities: [] } };
      return { status: 'done', detail: { stopped: 'золотой руды не видно и в памяти нет' } };
    };
    module.exports = {
      ensureNearGoldBoots,
      setPos: (x, y, z) => { state.pos = { x, y, z }; }
    };
  `, {
    globals: { testCalls: calls },
    require: (name: string) => /game-clock/.test(name) ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } } : undefined
  })

  // Attempt 1 at (32,41,-25): runs ne_gold_first, gains 0 nuggets -> dry spot recorded.
  await ctx.module.exports.ensureNearGoldBoots()
  assert.equal(calls.filter(c => c.method === 'ne_gold_first').length, 1)

  // After 150s (> old 120s cooldown, < 300s) and moved only 2 blocks -> MUST SKIP!
  nowMs += 150_000
  ctx.module.exports.setPos(34, 41, -25)
  await ctx.module.exports.ensureNearGoldBoots()
  assert.equal(calls.filter(c => c.method === 'ne_gold_first').length, 1, 'must NOT spam ne_gold_first at same spot (<16 bl., <300s)')

  // Moved >= 16 blocks away (to x=50) -> ALLOWED to retry!
  ctx.module.exports.setPos(50, 41, -25)
  await ctx.module.exports.ensureNearGoldBoots()
  assert.equal(calls.filter(c => c.method === 'ne_gold_first').length, 2, 'must retry once moved >=16 blocks from dry spot')

  // Stay at (50,41,-25) and advance 305s (>= 300s) -> ALLOWED to retry!
  nowMs += 305_000
  await ctx.module.exports.ensureNearGoldBoots()
  assert.equal(calls.filter(c => c.method === 'ne_gold_first').length, 3, 'must retry once >=300s have elapsed')
})

// ---------------------------------------------------------------------------
// 4. W14-1d: closeThreat plugs the 1x2 opening facing the Piglin (even when
//    the open corridor face is NOT the dig direction N) & seals unsealed mouths
// ---------------------------------------------------------------------------
test('W14-1d: closedStep seals 1x2 corridor opening facing Piglin immediately before returning (unsealed -> 0)', async () => {
  const prevGuard = process.env.ND_COVER_MOUTH_GUARD
  process.env.ND_COVER_MOUTH_GUARD = '1'
  try {
    const key = (p: any) => `${p.x},${p.y},${p.z}`
    const botPos = new Vec3(-52.5, 53, -17.5) // floored: (-53, 53, -18)
    const placed: string[] = []
    const airSet = new Set<string>([
      '-53,53,-18', '-53,54,-18', // bot feet & head
      '-53,53,-17', '-53,54,-17', // OPEN south corridor mouth facing the Piglin!
      '-53,53,-19', '-53,54,-19'  // open north corridor behind bot
    ])

    const blockAt = (p: any) => {
      const f = p.floored ? p.floored() : p
      const k = key(f)
      if (airSet.has(k)) return { name: 'air', boundingBox: 'empty', position: f }
      return { name: 'netherrack', boundingBox: 'block', position: f }
    }

    const NC = loadModuleWithMocks('daemon/src/nether-cover.ts', {
      './game-clock': { now: () => 50_000 },
      './movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      './lava-nav': { on: () => false, hazard: () => false, rewind () {}, sealOpened: async () => false },
      './perception/eyes': {
        entities: () => [{ id: 101, name: 'piglin', seen: true, dist: 3.0, pos: new Vec3(-52.5, 53, -14.5) }]
      },
      './bastion/take-gold-block': {
        aggressive: () => true,
        goldWorn: () => false
      },
      './endportal-descent': {
        seen: (_b: any, p: any) => blockAt(p),
        waterSource: () => false,
        digCell: async () => ({ ok: true }),
        placeAt: async (_b: any, p: any) => {
          const k = key(p)
          if (!airSet.has(k)) return false
          airSet.delete(k)
          placed.push(k)
          return true
        },
        walkInto: async () => true
      }
    })

    const bot: any = {
      health: 20,
      entity: { position: botPos },
      inventory: { slots: {} },
      entities: { 101: { id: 101, name: 'piglin' } },
      blockAt,
      setControlState () {}
    }

    const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 5 }
    // Dig direction is EAST [1, 0] (solid wall!), while the hostile Piglin is to the SOUTH (+Z)!
    const res = await NC.closedStep({ bot, mcData: {} }, { aborted: false }, [1, 0], {}, out)
    assert.equal(res.danger, true)
    assert.match(String(res.why), /piglin: stopped at a newly visible opening/)
    // First two placed blocks must plug the south 1x2 corridor mouth facing the Piglin!
    assert.ok(placed.includes('-53,53,-17') && placed.includes('-53,54,-17'),
      `must immediately plug 1x2 corridor mouth facing Piglin, placed=${JSON.stringify(placed)}`)
    assert.equal(placed[0], '-53,53,-17', `south feet mouth facing Piglin must be plugged FIRST, placed=${JSON.stringify(placed)}`)
    assert.equal(placed[1], '-53,54,-17', `south head mouth facing Piglin must be plugged SECOND, placed=${JSON.stringify(placed)}`)
    assert.equal(out.unsealed, 0, `all open mouths around bot must be sealed (unsealed=0), got ${out.unsealed}`)
  } finally {
    if (prevGuard === undefined) delete process.env.ND_COVER_MOUTH_GUARD
    else process.env.ND_COVER_MOUTH_GUARD = prevGuard
  }
})

// ---------------------------------------------------------------------------
// 5. W14-1d: when digging open face N exposes a Piglin mid-step, closeThreat
//    plugs the newly dug face N immediately before returning
// ---------------------------------------------------------------------------
test('W14-1d: closedStep immediately plugs newly dug face N when breaking it reveals a hostile Piglin', async () => {
  const prevGuard = process.env.ND_COVER_MOUTH_GUARD
  process.env.ND_COVER_MOUTH_GUARD = '1'
  try {
    const key = (p: any) => `${p.x},${p.y},${p.z}`
    const botPos = new Vec3(10.5, 53, 20.5) // floored: (10, 53, 20)
    const placed: string[] = []
    let piglinExposed = false
    const airSet = new Set<string>(['10,53,20', '10,54,20'])

    const blockAt = (p: any) => {
      const f = p.floored ? p.floored() : p
      const k = key(f)
      if (airSet.has(k)) return { name: 'air', boundingBox: 'empty', position: f }
      return { name: 'netherrack', boundingBox: 'block', position: f }
    }

    const NC = loadModuleWithMocks('daemon/src/nether-cover.ts', {
      './game-clock': { now: () => 50_000 },
      './movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      './lava-nav': { on: () => false, hazard: () => false, rewind () {}, sealOpened: async () => false },
      './perception/eyes': {
        entities: () => piglinExposed ? [{ id: 102, name: 'piglin', seen: true, dist: 4.0, pos: new Vec3(14.5, 53, 20.5) }] : []
      },
      './bastion/take-gold-block': {
        aggressive: () => true,
        goldWorn: () => false
      },
      './endportal-descent': {
        seen: (_b: any, p: any) => blockAt(p),
        waterSource: () => false,
        digCell: async (_b: any, _mc: any, c: any) => {
          airSet.add(key(c))
          piglinExposed = true // breaking top block (11,54,20) reveals a hostile Piglin!
          return { ok: true }
        },
        placeAt: async (_b: any, p: any) => {
          const k = key(p)
          if (!airSet.has(k)) return false
          airSet.delete(k)
          placed.push(k)
          return true
        },
        walkInto: async () => true
      }
    })

    const bot: any = {
      health: 20,
      entity: { position: botPos },
      inventory: { slots: {} },
      entities: { 102: { id: 102, name: 'piglin' } },
      blockAt,
      setControlState () {}
    }

    const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 0 }
    const res = await NC.closedStep({ bot, mcData: {} }, { aborted: false }, [1, 0], {}, out)
    assert.equal(res.danger, true)
    assert.equal(out.dug, 1, 'must stop digging immediately after 1st block reveals Piglin')
    assert.ok(placed.includes('11,54,20'), `must immediately plug newly dug cell (11,54,20), placed=${JSON.stringify(placed)}`)
    assert.equal(out.unsealed, 0, 'opening must be fully resealed before returning')
  } finally {
    if (prevGuard === undefined) delete process.env.ND_COVER_MOUTH_GUARD
    else process.env.ND_COVER_MOUTH_GUARD = prevGuard
  }
})

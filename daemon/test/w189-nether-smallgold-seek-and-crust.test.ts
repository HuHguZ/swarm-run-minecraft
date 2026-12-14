'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import { emptyWorld, fact, amount } from '../src/core/world-state'
import { speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'

// Wave 189 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W189-1: speedrun.ts prices premature PiglinBarter on <=12 ingots (1 gold block) higher than finishing BastionBarter
//    when bastion has unmined gold and tools are available (w188-l25 s1@15..67m), while preserving PiglinBarter on big gold,
//    small pearl deficit, exhausted bastions, or unavailable tools.
// 2. W189-2: pearls/seek.ts enables pitClimb up to y=78 when stuck with 0 pickaxes (y=60 in w188-l25 s1) and exits early
//    at stuck>3 with needPick:true instead of looping.
// 3. W189-3: nether-cover.ts coverHere (ne_burrow) NEVER digs down on fragile soul_sand/soul_soil/gravel crust at y=34..62
//    or when carrying 0 pickaxes (w188-l25 s2@49.9m lava fall from y=54), sealing in place instead.

function withMockedModule<T> (relFromTest: string, mocks: Record<string, any>, run: (mod: any) => Promise<T> | T): Promise<T> {
  const targetId = require.resolve(relFromTest)
  const targetDir = path.dirname(targetId)
  const saved = new Map<string, any>()
  const touched: string[] = [targetId]
  saved.set(targetId, require.cache[targetId])
  for (const [spec, exportsObj] of Object.entries(mocks)) {
    const resolved = spec.startsWith('.') ? require.resolve(path.resolve(targetDir, spec)) : require.resolve(spec)
    if (!saved.has(resolved)) {
      saved.set(resolved, require.cache[resolved])
      touched.push(resolved)
    }
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj } as any
  }
  delete require.cache[targetId]
  const loaded = require(targetId)
  return Promise.resolve().then(() => run(loaded)).finally(() => {
    for (const id of touched) {
      const prev = saved.get(id)
      if (prev) require.cache[id] = prev
      else delete require.cache[id]
    }
  })
}

describe('Wave 189 Nether: small-gold barter pricing, y=60 pitClimb/needPick & soul_sand crust ne_burrow guard', () => {
  it('W189-1: speedrun.ts chooses BastionBarter over PiglinBarter at gold=9 with unmined bastion & tools, keeps PiglinBarter on gold>=18 or toolsUnavailable (w188-l25 s1)', () => {
    const reg = speedrunRegistry({ eyes: 11 })
    const s = emptyWorld()
    s.dimension = 'the_nether'
    s.health = 20
    s.hunger = 19
    s.resources = { gold: 9, pearls: 0, rods: 0, food: 7, iron_pick: 1, stone_tool: 1 }
    s.facts = {
      bastion: fact(true, 'observed', 0),
      nether_tools_ready: fact(true, 'observed', 0),
      nether_pick_swings: fact(260, 'observed', 0),
      bastion_gold_left: fact(72, 'observed', 0),
    }

    // 9 ingots (=1 gold block), 11 pearls missing, bastion unmined & iron_pick ready -> finish mining bastion first!
    const pSmall = plan(reg, s, x => amount(x, 'pearls') >= 11)
    assert.equal(pSmall.steps[0]?.id, 'BastionBarter',
      `with 9 ingots and 72 gold left in bastion, must finish BastionBarter before PiglinBarter; got ${pSmall.steps.map(x => x.id).join(' -> ')}`)

    // With 27 ingots (>=18, 3 gold blocks): PiglinBarter wins immediately!
    const sBig = { ...s, resources: { ...s.resources, gold: 27 } }
    const pBig = plan(reg, sBig, x => amount(x, 'pearls') >= 11)
    assert.equal(pBig.steps[0]?.id, 'PiglinBarter', 'with 27 carried ingots, PiglinBarter must win')

    // With small deficit (9/11 pearls, only 2 missing) even at 9 ingots: PiglinBarter wins immediately!
    const sClose = { ...s, resources: { ...s.resources, pearls: 9 } }
    const pClose = plan(reg, sClose, x => amount(x, 'pearls') >= 11)
    assert.equal(pClose.steps[0]?.id, 'PiglinBarter', 'when only 2 pearls missing, 9 ingots should barter directly')

    // When tools unavailable (no pickaxe): PiglinBarter remains the winning option even at 9 ingots!
    const sNoTools = {
      ...s,
      resources: { ...s.resources, iron_pick: 0, stone_tool: 0 },
      facts: { ...s.facts, nether_tools_ready: fact(false, 'observed', 0), nether_pick_swings: fact(0, 'observed', 0) },
    }
    const pNoTools = plan(reg, sNoTools, x => amount(x, 'pearls') >= 11)
    assert.equal(pNoTools.steps[0]?.id, 'PiglinBarter', 'when tools unavailable at 9 ingots, PiglinBarter must still win')
  })

  it('W189-2: pearls/seek.ts activates pitClimb at y=60 with 0 pickaxes and exits early with needPick:true on stuck>3 (w188-l25 s1)', async () => {
    const walkTargets: Array<{ x: number; y: number; z: number; climb: boolean }> = []
    let nowMs = 100000

    await withMockedModule('../src/pearls/seek', {
      '../game-clock': { now: () => nowMs, setTimeout, clearTimeout },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      '../perception/eyes': {
        entities: () => [],
        seesNow: () => false,
      },
      '../perception/senses': { heard: () => [] },
      '../brute-memory': {
        observe: () => {},
        spots: () => [],
        riskNear: () => ({ cost: 0, count: 0 }),
      },
      '../tactics/lava-escape': { inLava: () => false },
      '../bastion/take-gold-block': { goldWorn: () => true, inLava: () => false },
      '../tunnel': { lowUses: () => 0, highPickUses: () => 0 },
      './common': {
        walkTo: async (_bot: any, _ctl: any, target: any, opts: any = {}) => {
          walkTargets.push({ x: target.x, y: target.y, z: target.z, climb: !opts.noClimb })
          return { ok: false, error: 'No path to the goal!' }
        },
        log: () => {},
      },
      './barter': { barter: async () => ({ spent: 0, pearls: 0 }) },
    }, async (seekMod) => {
      const bot: any = {
        world: 'the_nether',
        entity: { position: new Vec3(-125, 60, 0) },
        health: 20,
        inventory: {
          items: () => [
            { name: 'gold_ingot', count: 9 },
            { name: 'netherrack', count: 293 },
          ],
          slots: { 8: { name: 'golden_boots' } },
        },
        blockAt: () => ({ name: 'polished_blackstone_bricks', boundingBox: 'block' }),
      }
      const session: any = { bot, mcData: {}, journal: { state: { places: {} } } }
      const ctl: any = { aborted: false, onAbort: [] }

      const res = await seekMod.seek(session, ctl, { pearls: 11, timeoutSeconds: 120 })
      assert.ok(walkTargets.some(t => t.climb && t.y >= 68),
        `at y=60 with 0 pickaxes, stuck>=2 must trigger pitClimb upward (y>=68), got ${JSON.stringify(walkTargets)}`)
      assert.equal(res.needPick, true, 'stuck seek with 0 pickaxes must report needPick:true')
      assert.match(String(res.stopped || ''), /не сдвинуться с места/)
      assert.ok(walkTargets.length <= 4, `0-pick stuck seek must exit within <=4 attempts, got ${walkTargets.length}`)
    })
  })

  it('W189-3: coverHere (ne_burrow) skips descend/digDownInPlace on fragile soul_sand crust at y=54 or with 0 pickaxes (w188-l25 s2)', async () => {
    let stairCalls = 0
    let digCellCalls = 0
    let placeCalls = 0

    await withMockedModule('../src/nether-cover', {
      './game-clock': { now: () => 100000, setTimeout, clearTimeout },
      './tactics/lava-escape': { inLava: () => false },
      './cast': { hearLava: () => [] },
      './fortify': { feetCell: (b: any) => b.entity.position.floored() },
      './navigation/geometry': { supportAt: () => null },
      './movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }), sleep: async () => {} },
      './endportal-descent': {
        seen: (b: any, p: any) => b.blockAt(p),
        stairStep: async () => { stairCalls++; return { moved: true, dug: 2, placed: 0, k: 0 } },
        digCell: async () => { digCellCalls++; return { ok: true } },
        placeAt: async () => { placeCalls++; return true },
        waterSource: () => false,
      },
    }, async (coverMod) => {
      // Case A: Standing on soul_sand at y=54 (above lava sea) with 0 pickaxes (exact w188-l25 s2@49.9m)
      const botSoulNoPick: any = {
        health: 20,
        entity: { position: new Vec3(4.5, 54, 89.5), onGround: true, isOnFire: false, effects: {}, metadata: [0] },
        registry: { effectsByName: { fire_resistance: { id: 12 }, wither: { id: 20 } } },
        entities: {},
        inventory: { items: () => [{ name: 'soul_sand', count: 148 }] },
        blockAt: (p: any) => {
          if (p.y === 53) return { name: 'soul_sand', boundingBox: 'block' }
          if (p.y < 53) return { name: 'air', boundingBox: 'empty' }
          return { name: 'air', boundingBox: 'empty' }
        },
      }
      await coverMod.coverHere({ bot: botSoulNoPick, mcData: {} }, { aborted: false, onAbort: [] }, { minY: 40 })
      assert.equal(stairCalls, 0, 'coverHere must NEVER run stairStep descend on fragile soul_sand / 0-pickaxe')
      assert.equal(digCellCalls, 0, 'coverHere must NEVER dig straight down through soul_sand crust')
      assert.ok(placeCalls > 0, 'coverHere must seal openings in place instead of digging through crust')

      // Case B: Standing on soul_sand at y=54 even WITH a pickaxe -> fragile crust still avoids digging down!
      stairCalls = 0; digCellCalls = 0; placeCalls = 0
      const botSoulWithPick: any = {
        ...botSoulNoPick,
        inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'netherrack', count: 64 }] },
      }
      await coverMod.coverHere({ bot: botSoulWithPick, mcData: {} }, { aborted: false, onAbort: [] }, { minY: 40 })
      assert.equal(stairCalls, 0, 'coverHere must NOT descend on soul_sand crust at y=54 even with a pickaxe')
      assert.equal(digCellCalls, 0, 'coverHere must NOT dig down through soul_sand crust at y=54')
      assert.ok(placeCalls > 0, 'coverHere must seal in place on fragile crust')
    })
  })
})

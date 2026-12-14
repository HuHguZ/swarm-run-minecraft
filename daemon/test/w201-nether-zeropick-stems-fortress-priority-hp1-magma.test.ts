import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact } from '../src/core/world-state'
import { campaignVm } from './campaign-source'

function patchExports (modPath: string, overrides: Record<string, any>): () => void {
  const resolved = require.resolve(modPath)
  const mod = require.cache[resolved] || (require(modPath), require.cache[resolved])!
  const orig = mod.exports
  const clone: Record<string, any> = {}
  for (const key of Object.keys(orig)) clone[key] = orig[key]
  Object.assign(clone, overrides)
  mod.exports = clone
  return () => { mod.exports = orig }
}

describe('Wave 201 Nether: zero-pick hand-stem recovery, known-fortress bastion cap, hp<=4 ReturnHome guard & Magma Cube towerUp', () => {
  it('W201-1a: speedrun unlocks AcquireNetherTools with gold>=8 when 0 pick swings observed and carrying iron/stone head (w200-l25 s1)', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const tools = reg.get('AcquireNetherTools')!

    const stuckZeroPick = emptyWorld()
    stuckZeroPick.dimension = 'the_nether'
    stuckZeroPick.health = 20
    stuckZeroPick.inventory = { gold_ingot: 10, iron_ingot: 7, blackstone: 120 }
    stuckZeroPick.resources = { gold: 10, iron: 7, pearls: 0, rods: 0, food: 5, blocks: 120 }
    stuckZeroPick.facts = {
      bastion: fact(true, 'observed', 1),
      nether_tools_ready: fact(false, 'observed', 1),
      nether_pick_swings: fact(0, 'observed', 1)
    }
    assert.equal(tools.preconditions(stuckZeroPick), true, 'observed 0 pick swings with iron_ingot=7 must unlock AcquireNetherTools despite gold=10')

    // Control (preserves intelligence-strategy.test.ts:24): unknown pick swings and no head stays false at gold=8
    const control = emptyWorld()
    control.dimension = 'the_nether'
    control.health = 20
    control.resources = { rods: 5, pearls: 2, food: 8, gold: 8 }
    control.facts = { bastion: fact(true, 'map', 0), nether_tools_ready: fact(false, 'observed', 0) }
    assert.equal(tools.preconditions(control), false, 'control without observed 0-swings/head must keep gold>=8 gate')
  })

  it('W201-1b: speedrun surcharges FindBastions after 1 dry bastion search when fortress is already known (w200-l25 s3)', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const findB = reg.get('FindBastions')!

    const base = emptyWorld()
    base.dimension = 'the_nether'
    base.health = 20
    base.resources = { pearls: 0, rods: 0, food: 8 }
    base.facts = { fortress: fact(true, 'observed', 1) }
    const cost0 = findB.estimateCost(base)
    const risk0 = findB.estimateRisk(base)

    const afterOneDry = { ...base, facts: { ...base.facts, bastion_searches: fact(1, 'observed', 2) } }
    assert.ok(findB.estimateCost(afterOneDry) >= cost0 + 240 * 20, 'FindBastions cost must increase by >=240s after 1 dry search with known fortress')
    assert.ok(findB.estimateRisk(afterOneDry) > risk0, 'FindBastions risk must increase after 1 dry search with known fortress')
  })

  it('W201-2: replenishNetherTools at 0 pickaxes with iron_ingot=7 expands stem search (40->24->16) and crafts iron_pickaxe on the spot', async () => {
    const supply = require('../src/campaign/nether-supply') as typeof import('../src/campaign/nether-supply')
    supply.resetFailedWoodTargets()

    const inv: Record<string, number> = { iron_ingot: 7, blackstone: 64 }
    let pickSwings = 0
    let t = 10000
    const exploreSteps: number[] = []
    const crafted: string[] = []
    let exploreCount = 0

    const res = await supply.replenishNetherTools({
      observe: async () => ({
        dimension: 'the_nether',
        health: 20,
        inventory: { ...inv },
        pickSwings,
        pos: { x: -108, y: 55, z: 4 }
      }),
      act: async (method, params) => {
        t += 1000
        if (method === 'explore') {
          exploreCount++
          exploreSteps.push(Number(params.stepDistance))
          assert.equal(params.maxFallHp, 0, 'stem explore must always pass maxFallHp:0')
          if (exploreCount === 2) inv.crimson_stem = 2
          return { status: 'done', detail: {} }
        }
        return { status: 'failed', error: 'none' }
      },
      craft: async (item, count) => {
        crafted.push(item)
        if (item === 'crimson_planks') { inv.crimson_stem = 0; inv.crimson_planks = (inv.crimson_planks || 0) + count; return true }
        if (item === 'crafting_table') { inv.crimson_planks -= 4; inv.crafting_table = 1; return true }
        if (item === 'stick') { inv.crimson_planks -= 2; inv.stick = (inv.stick || 0) + 4; return true }
        if (item === 'iron_pickaxe') { inv.iron_ingot -= 3; inv.stick -= 2; inv.iron_pickaxe = 1; pickSwings += 250; return true }
        if (item === 'stone_pickaxe') { inv.blackstone -= 3; inv.stick -= 2; inv.stone_pickaxe = (inv.stone_pickaxe || 0) + 1; pickSwings += 131; return true }
        return false
      },
      now: () => t,
      interrupted: () => false,
      log: () => {}
    })

    assert.equal(res.ready, true, `must craft pickaxes on the spot once 2 stems are hand-chopped; crafted=${JSON.stringify(crafted)}`)
    assert.ok(exploreSteps.includes(40) && exploreSteps.includes(24), `must expand stem search from 40 to 24 bl. on 0 pickaxes; steps=${JSON.stringify(exploreSteps)}`)
    assert.ok(crafted.includes('iron_pickaxe'), `must craft iron_pickaxe from carried iron_ingot=7; crafted=${JSON.stringify(crafted)}`)
  })

  it('W201-3: returnFromNether at hp=1 with foes=2 and 0 food skips retrace/goto and seals shelter(box) (w200-l3 s1@87m)', async () => {
    const calls: Array<{ method: string; params: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether', health: 1, food: 10,
        pos: { x: -57, y: 87, z: 110 },
        inventory: { blaze_rod: 1, netherrack: 169, iron_sword: 1 },
        tactics: { threatLevel: 1 }
      };
      sit = { foes: 2, inLava: false, onFire: false, pickLeft: 0 };
      known.netherPortal = { x: 0, y: 64, z: 0 };
      died = false;
      log = () => {};
      refresh = sense = async () => {};
      act = async (method, params) => {
        calls.push({ method, params });
        return { status: 'done', detail: { sealed: method === 'shelter' } };
      };
      module.exports = { returnFromNether };
    `, { globals: { calls }, env: { ND_BLZ_RETRACE: '1' } })

    const ok = await ctx.module.exports.returnFromNether()
    assert.equal(ok, false)
    assert.ok(!calls.some(c => c.method === 'fortress'), `must NEVER launch fortress(retrace) at hp=1; calls=${JSON.stringify(calls)}`)
    assert.ok(!calls.some(c => c.method === 'goto'), `must NEVER launch open goto at hp=1 under foes; calls=${JSON.stringify(calls)}`)
    assert.ok(calls.some(c => c.method === 'shelter' && c.params?.mode === 'box'), `must seal shelter(box) at hp=1 under foes; calls=${JSON.stringify(calls)}`)
  })

  it('W201-4: coverHere (ne_burrow) without pickaxe under Magma Cube at hp=10 uses towerUp(3) when openings remain (w200-l3 s2@72.4m)', async () => {
    let towerSteps = 0
    const restoreD = patchExports('../src/endportal-descent', {
      seen: (_bot: any, p: any) => {
        if (Math.floor(p.y) === 43) return { name: 'netherrack', boundingBox: 'block', position: p }
        return { name: 'air', boundingBox: 'empty', position: p }
      },
      placeAt: async () => false
    })
    const restoreBuild = patchExports('../src/build', {
      towerUp: async (b: any, _ctl: any, n: number) => {
        towerSteps = n
        b.entity.position = b.entity.position.offset(0, n, 0)
        return { ok: true, placed: n }
      }
    })
    const restoreLava = patchExports('../src/tactics/lava-escape', {
      inLava: () => false
    })
    const ncResolved = require.resolve('../src/nether-cover')
    const prevNc = require.cache[ncResolved]
    delete require.cache[ncResolved]
    const nc = require('../src/nether-cover') as typeof import('../src/nether-cover')

    try {
      const pos = new Vec3(47.5, 44, 29.5)
      const bot: any = {
        entity: { position: pos, yaw: 0, pitch: 0, onGround: true, isOnFire: false, metadata: [0], effects: {} },
        game: { dimension: 'the_nether' },
        registry: { effectsByName: { fire_resistance: { id: 12 }, wither: { id: 20 } } },
        health: 10,
        food: 20,
        entities: {
          1: { id: 1, name: 'magma_cube', position: new Vec3(50.0, 44, 29.5), isValid: true }
        },
        inventory: {
          items: () => [{ name: 'netherrack', count: 120 }] // 0 pickaxes!
        },
        blockAt: (p: any) => {
          if (Math.floor(p.y) === 43) return { name: 'netherrack', boundingBox: 'block', position: p }
          return { name: 'air', boundingBox: 'empty', position: p }
        }
      }
      const res: any = await nc.coverHere({ bot, mcData: {} }, { aborted: false, onAbort: [] })
      assert.equal(towerSteps, 3, 'unsealed ne_burrow without pickaxe under Magma Cube must towerUp(3)')
      assert.equal(res.ok, true)
      assert.equal(res.sealed, true)
      assert.match(String(res.how || ''), /магма-куба/)
    } finally {
      if (prevNc) require.cache[ncResolved] = prevNc
      else delete require.cache[ncResolved]
      restoreD()
      restoreBuild()
      restoreLava()
    }
  })
})

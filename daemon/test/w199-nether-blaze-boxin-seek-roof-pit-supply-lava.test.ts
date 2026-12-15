import { navigationMode } from './fixtures/navigation'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as gameClock from '../src/game-clock'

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

describe('Wave 199 Nether: fortress blaze boxIn exit/burrow, seek roof descent & zero-pick pit climb, AcquireNetherTools lava guard', () => {
  it('W199-1a: coverHere (ne_burrow) on fortress brick deck at hp=7 under Blaze seals via fortify.boxIn fallback', async () => {
    let boxInCalls = 0
    const restoreFortify = patchExports('../src/fortify', {
      boxIn: async (_bot: any, _opts: any) => {
        boxInCalls++
        return { sealed: true, placed: 9, cell: new Vec3(86, 75, 15), plan: [] }
      },
      enclosure: () => ({ sealed: true, walls: 8, roof: true }),
      patch: async () => 0
    })
    const restoreD = patchExports('../src/endportal-descent', {
      seen: (_bot: any, p: any) => {
        if (Math.floor(p.y) === 74) return { name: 'nether_bricks', boundingBox: 'block', position: p }
        return { name: 'air', boundingBox: 'empty', position: p }
      },
      placeAt: async () => false
    })
    const restoreLava = patchExports('../src/tactics/lava-escape', {
      inLava: () => false
    })
    const ncResolved = require.resolve('../src/nether-cover')
    const prevNc = require.cache[ncResolved]
    delete require.cache[ncResolved]
    const nc = require('../src/nether-cover') as typeof import('../src/nether-cover')

    try {
      const pos = new Vec3(86.5, 75, 15.5)
      const bot: any = {
        entity: { position: pos, yaw: 0, pitch: 0, onGround: true, isOnFire: false, metadata: [0], effects: {} },
        game: { dimension: 'the_nether' },
        registry: { effectsByName: { fire_resistance: { id: 12 }, wither: { id: 20 } } },
        health: 7,
        food: 20,
        entities: {
          1: { id: 1, name: 'blaze', position: new Vec3(89.5, 76, 15.5), isValid: true }
        },
        inventory: {
          items: () => [{ name: 'netherrack', count: 64 }, { name: 'iron_pickaxe', count: 1 }]
        },
        blockAt: (p: any) => {
          if (Math.floor(p.y) === 74) return { name: 'nether_bricks', boundingBox: 'block', position: p }
          return { name: 'air', boundingBox: 'empty', position: p }
        }
      }
      const res: any = await nc.coverHere({ bot, mcData: {} }, { aborted: false, onAbort: [] })
      assert.equal(boxInCalls, 1, 'coverHere on fortress deck at hp=7 under Blaze must fall back to fortify.boxIn')
      assert.equal(res.ok, true, `coverHere must return ok:true when boxIn seals: ${JSON.stringify(res)}`)
      assert.equal(res.sealed, true, `coverHere must return sealed:true when boxIn seals: ${JSON.stringify(res)}`)
    } finally {
      if (prevNc) require.cache[ncResolved] = prevNc
      else delete require.cache[ncResolved]
      restoreFortify()
      restoreD()
      restoreLava()
    }
  })

  it('W199-1b: blaze rodsLeave at hp=7 without FR seals via fortify.boxIn BEFORE open smartFlee', async () => {
    let boxInCalls = 0
    let fleeCalls = 0
    const restoreFortify = patchExports('../src/fortify', {
      boxIn: async (_bot: any, _opts: any) => {
        boxInCalls++
        return { sealed: true, placed: 10, cell: new Vec3(86, 75, 15), plan: [] }
      },
      enclosure: () => ({ sealed: true, walls: 8, roof: true }),
      patch: async () => 0
    })
    const restoreFlee = patchExports('../src/flee', {
      smartFlee: async () => { fleeCalls++; return { mode: 'flee', ran: 3 } }
    })
    const restorePotions = patchExports('../src/blaze/potions', {
      hasEffect: () => false,
      drinkFireResistance: async () => ({ drank: false })
    })
    const restoreTargets = patchExports('../src/blaze/targets', {
      liveBlazes: () => [],
      droppedRods: () => 0,
      seesMe: () => false,
      watchers: () => 2
    })
    const restoreSurvival = patchExports('../src/combat-safety', {
      safeGround: () => true,
      disengage: async () => null
    })
    const stResolved = require.resolve('../src/blaze/farm-rods/stages')
    const prevSt = require.cache[stResolved]
    delete require.cache[stResolved]
    const stages = require('../src/blaze/farm-rods/stages') as typeof import('../src/blaze/farm-rods/stages')

    try {
      const pos = new Vec3(86.5, 75, 15.5)
      const bot: any = {
        entity: { position: pos, onGround: true, effects: {} },
        game: { dimension: 'the_nether' },
        health: 7,
        food: 20,
        entities: {},
        inventory: { items: () => [{ name: 'netherrack', count: 64 }, { name: 'blaze_rod', count: 4 }] }
      }
      const fr: any = {
        bot,
        session: { bot, journal: { state: { places: {} } } },
        ctl: { aborted: false, onAbort: [] },
        here: 'the_nether',
        p: {},
        want: 6,
        dead: new Set(),
        spawner: new Vec3(80, 75, 15),
        bail: true,
        dugIn: null,
        held: {},
        deadline: gameClock.now() + 60000
      }
      await stages.rodsLeave(fr)
      assert.equal(boxInCalls, 1, 'rodsLeave at hp=7 without FR must seal via fortify.boxIn')
      assert.equal(fleeCalls, 0, 'rodsLeave must NOT fall into open smartFlee once boxIn seals')
      assert.equal(fr.dugIn?.sealed, true, `rodsLeave must record dugIn.sealed=true: ${JSON.stringify(fr.dugIn)}`)
    } finally {
      if (prevSt) require.cache[stResolved] = prevSt
      else delete require.cache[stResolved]
      restoreFortify()
      restoreFlee()
      restorePotions()
      restoreTargets()
      restoreSurvival()
    }
  })

  it('W199-2a: pearls/seek on high bastion roof (y=91) targets descending 3D y<=78 instead of flat y=91', async t => {
    navigationMode(t, false)
    const walkCalls: Array<{ target: any; xz: boolean }> = []
    const restoreCommon = patchExports('../src/pearls/common', {
      walkTo: async (b: any, _ctl: any, t: any, _r: any, _ms: any, _stop: any, xz: boolean) => {
        walkCalls.push({ target: { ...t }, xz: !!xz })
        b.entity.position = new Vec3(t.x, t.y, t.z)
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
      const bot: any = {
        game: { dimension: 'the_nether' },
        world: { getBiome: () => 1 },
        registry: { biomes: { 1: { name: 'nether_wastes' } } },
        entity: { position: new Vec3(105, 91, 2), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        health: 20,
        food: 20,
        entities: {},
        inventory: {
          items: () => [{ name: 'gold_ingot', count: 18 }, { name: 'stone_pickaxe', count: 1 }],
          slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots', maxDurability: 91, durabilityUsed: 5 }]
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        clearControlStates: () => {},
        pathfinder: { setGoal: () => {}, movements: { scafoldingBlocks: [1], allow1by1towers: true, canDig: true, maxDropDown: 3, exclusionAreasStep: [] } }
      }
      await seekMod.seek(
        { bot, mcData: {}, journal: { state: {} } },
        { aborted: false, onAbort: [] },
        { pearls: 12, timeoutSeconds: 60, avoid: { x: 53, z: 15, r: 20 } }
      )
      assert.ok(walkCalls.length >= 1, 'seek on y=91 must attempt walk steps')
      assert.ok(walkCalls[0].target.y <= 78, `first walk target from y=91 roof must descend to <=78, got y=${walkCalls[0].target.y}`)
      assert.equal(walkCalls[0].xz, false, 'high-roof descent step must use 3D goal (xz=false)')
    } finally {
      if (prevSeek) require.cache[seekResolved] = prevSeek
      else delete require.cache[seekResolved]
      restoreCommon()
      restoreEyes()
      restoreBM()
      restoreTake()
    }
  })

  it('W199-2b: pearls/seek in zero-pickaxe blackstone pit (y=44) enables allow1by1towers on stuck>=1 and uses towerUp(2) on No path', async t => {
    navigationMode(t, false)
    let sawTowersAllowed = false
    let towerUpCalls = 0
    const restoreCommon = patchExports('../src/pearls/common', {
      walkTo: async (b: any) => {
        if (b.pathfinder?.movements?.allow1by1towers === true) sawTowersAllowed = true
        return { ok: false, error: 'No path to the goal!' }
      },
      log: () => {},
      barterFreeSlots: () => 20,
      dropBarterJunk: async () => {}
    })
    const restoreBuild = patchExports('../src/build', {
      towerUp: async (b: any, _ctl: any, n: number) => {
        towerUpCalls++
        b.entity.position = b.entity.position.offset(0, n, 0)
        return { ok: true, placed: n }
      }
    })
    const restorePack = patchExports('../src/pack', {
      buildCount: () => 64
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
    const restoreTN = patchExports('../src/tunnel', {
      lowUses: () => 0,
      highPickUses: () => 0
    })
    const seekResolved = require.resolve('../src/pearls/seek')
    const prevSeek = require.cache[seekResolved]
    delete require.cache[seekResolved]
    const seekMod = require('../src/pearls/seek') as typeof import('../src/pearls/seek')

    try {
      const bot: any = {
        game: { dimension: 'the_nether' },
        world: { getBiome: () => 1 },
        registry: { biomes: { 1: { name: 'nether_wastes' } } },
        entity: { position: new Vec3(-82, 44, 44), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        health: 20,
        food: 20,
        entities: {},
        inventory: {
          items: () => [{ name: 'gold_ingot', count: 35 }, { name: 'blackstone', count: 64 }],
          slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots', maxDurability: 91, durabilityUsed: 5 }]
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        clearControlStates: () => {},
        pathfinder: { setGoal: () => {}, movements: { scafoldingBlocks: [1], allow1by1towers: false, canDig: true, maxDropDown: 3, exclusionAreasStep: [] } }
      }
      await seekMod.seek(
        { bot, mcData: {}, journal: { state: {} } },
        { aborted: false, onAbort: [] },
        { pearls: 12, timeoutSeconds: 60, avoid: { x: -94, z: 4, r: 20 } }
      )
      assert.equal(sawTowersAllowed, true, 'zero-pickaxe pitClimb must enable allow1by1towers during walk')
      assert.ok(towerUpCalls >= 1, `zero-pickaxe pit No path must trigger towerUp(2) escape, got ${towerUpCalls}`)
    } finally {
      if (prevSeek) require.cache[seekResolved] = prevSeek
      else delete require.cache[seekResolved]
      restoreCommon()
      restoreBuild()
      restorePack()
      restoreEyes()
      restoreBM()
      restoreTake()
      restoreTN()
    }
  })

  it('W199-3: replenishNetherTools (AcquireNetherTools) never calls goto into lava-sea y<=34 and enforces maxFallHp:0', async () => {
    const supply = require('../src/campaign/nether-supply') as typeof import('../src/campaign/nether-supply')
    supply.resetFailedWoodTargets()

    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    let t = 10000
    await supply.replenishNetherTools({
      observe: async () => ({
        dimension: 'the_nether',
        health: 19,
        inventory: { oak_planks: 2, stick: 6, blackstone: 4, iron_pickaxe: 1 },
        pickSwings: 96,
        pos: { x: 113, y: 40, z: 49 },
        woodAt: { x: 115, y: 32, z: 50 }
      }),
      act: async (method, params) => {
        calls.push({ method, params })
        t += 1000
        return { status: 'failed', error: 'none' }
      },
      craft: async () => false,
      now: () => t,
      interrupted: () => false,
      log: () => {}
    })

    const gotoCalls = calls.filter(c => c.method === 'goto')
    assert.equal(gotoCalls.length, 0, `must NEVER call goto toward lava-sea woodAt y=32; got ${JSON.stringify(gotoCalls)}`)
    const exploreCalls = calls.filter(c => c.method === 'explore')
    assert.ok(exploreCalls.length >= 1, 'must safely explore instead of descending to y=32')
    assert.ok(exploreCalls.every(c => c.params.maxFallHp === 0), `every Nether supply explore must pass maxFallHp:0; got ${JSON.stringify(exploreCalls)}`)

    // Part B: when already at y=33 (lava-sea level), must skip goto/explore completely
    const lowCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    await supply.replenishNetherTools({
      observe: async () => ({
        dimension: 'the_nether',
        health: 19,
        inventory: { oak_planks: 2, stick: 6, blackstone: 4, iron_pickaxe: 1 },
        pickSwings: 96,
        pos: { x: 113, y: 33, z: 49 },
        woodAt: { x: 130, y: 50, z: 50 }
      }),
      act: async (method, params) => {
        lowCalls.push({ method, params })
        t += 1000
        return { status: 'failed', error: 'none' }
      },
      craft: async () => false,
      now: () => t,
      interrupted: () => false,
      log: () => {}
    })
    assert.equal(lowCalls.filter(c => c.method === 'goto' || c.method === 'explore').length, 0,
      `at y<=34 must not launch open goto/explore over lava sea; got ${JSON.stringify(lowCalls)}`)
  })
})

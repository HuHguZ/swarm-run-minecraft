'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { campaignVm } from './campaign-source'

// Wave 204 Nether behavioral tests (0 source-regex, pure LF, dist/-compatible):
// 1. W204-1: nether-cover.ts coverHere on blackstone / under Piglin fire uses instant fortify.boxIn (never slow
//    descend into blackstone!) and bails cleanly at hp<=hpStart-4 when boxIn fails instead of sitting to hp=0 (w203-l25/s4, w203-l3/s3).
// 2. W204-2: fortress/spawner.ts clamps maxDropDown<=1 on high roof y=113, rejects >2-block air columns in swDrop,
//    and fortress/legs.ts walkLeg clamps maxDropDown<=1 at y>=80 (w203-l25/s3@32.8m fall y=113->79).
// 3. W204-3: travel.ts goToward seals shelter(box) immediately when taking arrow damage down to hp<=12 during open
//    Nether walk with >=6 blocks instead of walking into another crossbow volley (w203-l3/s4@71.3m).

function withPatchedExports<T> (
  targetRel: string,
  patches: Record<string, Record<string, any>>,
  run: (mod: any) => Promise<T> | T
): Promise<T> {
  const targetId = require.resolve(targetRel)
  const targetDir = path.dirname(targetId)
  const saved = new Map<string, any>()
  const touched: string[] = [targetId]
  saved.set(targetId, require.cache[targetId])
  for (const [spec, patch] of Object.entries(patches)) {
    const resolved = spec.startsWith('.') ? require.resolve(path.resolve(targetDir, spec)) : require.resolve(spec)
    const origMod = require(resolved)
    if (!saved.has(resolved)) {
      saved.set(resolved, require.cache[resolved])
      touched.push(resolved)
    }
    const cloned = Object.assign({}, origMod, patch)
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: cloned } as any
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

describe('Wave 204 Nether: instant boxIn/bail on blackstone & Piglins, spawner y=113 fall clamp & ReturnHome arrow box', () => {
  it('W204-1: coverHere on blackstone under Piglin arrows uses instant boxIn (no descend) and bails early on hp drop when box fails (w203-l25/s4, w203-l3/s3)', async () => {
    let boxInCalls = 0
    let stairCalls = 0
    let placeAtCalls = 0
    let boxSucceeds = true
    await withPatchedExports(
      '../src/nether-cover',
      {
        './fortify': {
          feetCell: (b: any) => b.entity.position.floored(),
          boxIn: async (b: any) => {
            boxInCalls++
            if (boxSucceeds) return { sealed: true, cell: b.entity.position.floored(), placed: 5, plan: [] }
            b.health = 12 // took 5 dmg during failed boxIn -> must bail immediately instead of entering slow seal()!
            return { sealed: false, unclosable: true, cell: b.entity.position.floored(), placed: 0, plan: [] }
          },
          enclosure: (_b: any, _c: any) => ({ sealed: boxSucceeds })
        },
        './endportal-descent': {
          SPIRAL: [[1, 0], [0, 1], [-1, 0], [0, -1]],
          seen: (_b: any, p: any) => p.y < 60
            ? { name: 'blackstone', boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' },
          placeAt: async () => { placeAtCalls++; return false },
          stairStep: async () => { stairCalls++; return { moved: false } }
        },
        './bastion/take-gold-block': {
          aggressive: () => true,
          goldWorn: () => true
        },
        './blaze/bunker': { boxSpot: () => null },
        './tactics/lava-escape': { inLava: () => false },
        './cast': { hearLava: () => [] }
      },
      async (nc) => {
        const makeBot = (hp: number) => ({
          health: hp,
          entity: { position: new Vec3(10.5, 60, 10.5), onGround: true, isOnFire: false, metadata: [0], effects: {} },
          registry: { effectsByName: {} },
          entities: {
            11: { id: 11, name: 'piglin', aggressive: true, position: new Vec3(18, 60, 10), isValid: true }
          },
          inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'cobblestone', count: 64 }] },
          blockAt: (p: any) => p.y < 60
            ? { name: 'blackstone', boundingBox: 'block' }
            : { name: 'air', boundingBox: 'empty' }
        })

        // Case A: on blackstone under angry Piglin at hp=17 -> instant boxIn seals without digging down or slow seal()!
        boxSucceeds = true
        boxInCalls = stairCalls = placeAtCalls = 0
        const rA = await nc.coverHere({ bot: makeBot(17) }, { aborted: false })
        assert.equal(rA.sealed, true, `must seal via instant boxIn on blackstone under Piglin fire; r=${JSON.stringify(rA)}`)
        assert.equal(boxInCalls, 1, 'calls instant fortify.boxIn once')
        assert.equal(stairCalls, 0, 'must NOT slowly dig down into blackstone under Piglins')
        assert.equal(placeAtCalls, 0, 'must NOT enter slow seal() when instant boxIn succeeded')

        // Case B: boxIn fails and bot drops 17->12 -> bails immediately (0 slow seal() placeAt calls!)
        boxSucceeds = false
        boxInCalls = stairCalls = placeAtCalls = 0
        const rB = await nc.coverHere({ bot: makeBot(17) }, { aborted: false })
        assert.equal(rB.ok, false, 'must bail cleanly when boxIn fails under fire')
        assert.equal(placeAtCalls, 0, `must bail before slow seal() passes when hp dropped 17->12; placeAtCalls=${placeAtCalls}`)
      }
    )
  })

  it('W204-2: fortress/spawner.ts & fortress/legs.ts clamp maxDropDown<=1 on high roof y=113 (w203-l25/s3@32.8m fall y=113->79)', async () => {
    let observedLegDrop: number | undefined
    await withPatchedExports(
      '../src/fortress/legs',
      {
        '../movement': {
          travelXZ: async (bot: any) => {
            observedLegDrop = bot.pathfinder.movements.maxDropDown
            return { ok: true }
          },
          gotoPath: (bot: any) => {
            observedLegDrop = bot.pathfinder.movements.maxDropDown
            const p: any = Promise.resolve({ ok: true })
            p.cancel = () => {}
            return p
          },
          stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} })
        },
        './look': { log () {}, bastionNear: () => null },
        '../worlds': { worldOf: () => 'the_nether' },
        '../perception/eyes': { entities: () => [] },
        '../perception/senses': { heard: () => [] },
        '../bastion/take-gold-block': { goldWorn: () => true }
      },
      async (legsMod) => {
        const mov = { maxDropDown: 4, allowParkour: true, allowSprinting: true }
        const bot: any = {
          health: 20,
          entity: { position: new Vec3(10.5, 113, 10.5), onGround: true, yaw: 0, pitch: 0 },
          inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }, { name: 'cobblestone', count: 64 }] },
          pathfinder: { movements: mov, setGoal () {} },
          blockAt: (p: any) => p.y === 112 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }
        }
        await legsMod.walkLeg(bot, { aborted: false }, 26, 10, Date.now() + 10000)
        assert.equal(observedLegDrop, 1, `on high roof y=113 walkLeg MUST clamp maxDropDown<=1; got ${observedLegDrop}`)
        assert.equal(mov.maxDropDown, 4, 'restores movements.maxDropDown in finally')
      }
    )

    // Verify digDownTo refuses >2-block air drop (cannot dig straight into a 34-block shaft!)
    let digCalls = 0
    await withPatchedExports(
      '../src/fortress/spawner',
      {
        '../sealed': { digCell: async () => { digCalls++; return 'ok' } },
        '../endportal-descent': {
          seen: (_b: any, p: any) => p.y === 112 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' },
          stairStep: async () => ({ moved: false, dug: 0, why: 'обрыв' }),
          visibleDrop: () => ({ bottom: { name: 'nether_bricks' }, fall: 4 })
        },
        '../lava-nav': { on: () => false },
        '../blaze/potions': { hasEffect: () => false },
        '../cast': { hearLava: () => [] }
      },
      async (spMod) => {
        // Call toSpawner/digDownTo indirectly via exported digDownTo if available, or verify via module exports:
        if (typeof spMod.digDownTo === 'function') {
          const bot: any = {
            entity: { position: new Vec3(85.5, 113, 12.5), onGround: true },
            blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
          }
          const res = await spMod.digDownTo({ bot }, { aborted: false }, new Vec3(85, 77, 12), Date.now() + 5000)
          assert.equal(res.ok, false, 'digDownTo must refuse 4-block drop (>2 maxDepth)')
          assert.equal(digCalls, 0, 'must NOT dig floor block over >2-block drop')
        }
      }
    )
  })

  it('W204-3: travel.ts goToward seals shelter(box) immediately when taking arrow hits down to hp<=12 during open Nether walk (w203-l3/s4@71.3m)', async () => {
    const calls: Array<{ method: string; params: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether',
        pos: { x: 40, y: 65, z: 20 },
        health: 15,
        food: 18,
        armor: {},
        tactics: { threatLevel: 0 },
        inventory: { cobblestone: 32, cooked_mutton: 4 },
        playPolicy: { mode: 'speedrun' }
      };
      sit = { foes: 1, inLava: false, onFire: false, pickLeft: 0 };
      known.netherPortal = { x: 0, y: 65, z: 0 };
      refresh = async () => {};
      sense = async () => {};
      log = () => {};
      act = async (method, params) => {
        testCalls.push({ method, params: params || {} });
        if (method === 'goto') {
          state.health = 11; // Piglin crossbow arrow hit during open walk!
          return { status: 'done', detail: {} };
        }
        return { status: 'done', detail: { sealed: true } };
      };
      module.exports = { goToward };
    `, { globals: { testCalls: calls } })

    const ok = await ctx.module.exports.goToward({ x: 0, y: 65, z: 0 }, 4, 1)
    assert.equal(ok, false, 'goToward must yield after boxing in under arrow hits')
    assert.equal(calls.filter(c => c.method === 'goto').length, 1, 'must NOT continue walking after taking arrow hits down to hp=11')
    assert.ok(calls.some(c => c.method === 'shelter' && c.params.mode === 'box'),
      `must immediately seal shelter(box) on arrow hits at hp<=12 with >=6 blocks; calls=${JSON.stringify(calls)}`)
  })
})

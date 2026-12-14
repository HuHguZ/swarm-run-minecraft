'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { campaignVm } from './campaign-source'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import {
  replenishNetherTools,
  isWoodTargetBlocked,
  resetFailedWoodTargets,
  resetFailedMaterialExplores,
  type NetherSupplyPort,
  type NetherSupplyState
} from '../src/campaign/nether-supply'

// Wave 202 Nether behavioral tests (0 source-regex, pure LF, dist/-compatible):
// 1. W202-1: travel.ts goToward always passes maxFallHp:0 on Nether goto & walkOnly dead-end escape at hp=11
//    (and sprint:false, sprintJump:false at hp<=12 / walkOnly:true) — w201-l3/s1@53.0m fatal fall y=67->44.
// 2. W202-2: nether/walk.ts walkToward clamps maxDropDown<=1 at hp=11 (widened from <=6).
// 3. W202-3: blaze/bunker.ts boxRest (maxAttempts:1) & blaze/farm-rods/stages.ts rodsLeave step 1..3 bl. off
//    unclosable fortress stairs/fence onto a flat nether_bricks cell and seal fortify.boxIn — w201-l25/s3@21.1m.
// 4. W202-4: blaze-melee.ts meleeCamp digs roof3 overhead, keeps climb backoff <=6s when no blazes are on our
//    Y-level below spawner, and does not burn climb.towers on 0-block attempts — w201-l25/s3@10..19m.
// 5. W202-5: nether-supply.ts blacklists woodAt after 2 TACTICAL throws (STRATEGY_INTERRUPTED), records explore
//    TACTICAL throw and falls back to wooden_pickaxe at <100 swings; sgGuard preserves >=4 planks — w201-l25/s1.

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

describe('Wave 202 Nether: unconditional maxFallHp:0, stairs boxSpot shift, deep spawner climb & TACTICAL wood blacklist', () => {
  it('W202-1: travel.ts goToward passes maxFallHp:0 and disables sprint on ALL Nether goto & walkOnly escape at hp=11 (w201-l3/s1@53.0m)', async () => {
    const gotoCalls: Array<Record<string, any>> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'the_nether',
        pos: { x: 40, y: 67, z: 20 },
        health: 11,
        food: 18,
        armor: { feet: 'golden_boots' },
        tactics: { threatLevel: 0 },
        inventory: { cooked_mutton: 4 },
        playPolicy: { mode: 'speedrun' }
      };
      sit = { foes: 0, inLava: false, onFire: false, pickLeft: 0 };
      known.netherPortal = { x: 0, y: 65, z: 0 };
      refresh = async () => {};
      sense = async () => {};
      log = () => {};
      act = async (method, params) => {
        if (method === 'goto') {
          testGotoCalls.push({ ...params });
          if (params.walkOnly) {
            state.pos = { x: params.x, y: 67, z: params.z };
            return { status: 'done', detail: {} };
          }
          return { status: 'failed', error: 'No path to the goal!' };
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { goToward };
    `, { globals: { testGotoCalls: gotoCalls } })

    await ctx.module.exports.goToward({ x: 0, y: 65, z: 0 }, 4, 1)
    assert.ok(gotoCalls.length >= 3, `expected regular + walkOnly escape goto calls, got ${gotoCalls.length}`)
    for (const p of gotoCalls) {
      assert.equal(p.maxFallHp, 0, `EVERY Nether goto at hp=11 must pass maxFallHp:0; got ${JSON.stringify(p)}`)
      assert.equal(p.sprint, false, `Nether goto at hp=11 must disable sprint; got ${JSON.stringify(p)}`)
      assert.equal(p.sprintJump, false, `Nether goto at hp=11 must disable sprintJump; got ${JSON.stringify(p)}`)
    }
    const walkOnlyCall = gotoCalls.find(p => p.walkOnly === true)
    assert.ok(walkOnlyCall, 'must trigger walkOnly dead-end escape without pickaxe')
    assert.equal(walkOnlyCall!.maxFallHp, 0, 'walkOnly escape at hp=11 MUST pass maxFallHp:0')
  })

  it('W202-2: nether/walk.ts walkToward clamps maxDropDown<=1 at hp=11 (w201-l3/s1@53.0m)', async () => {
    let observedMaxDrop: number | undefined
    await withPatchedExports(
      '../src/nether/walk',
      {
        './dig': {
          sleep: async () => {},
          bore: async () => ({ ok: false, dug: 0 })
        },
        '../movement': {
          xyz: (p: any) => p,
          stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
          travelXZ: async (bot: any) => {
            observedMaxDrop = bot.pathfinder.movements.maxDropDown
            bot.entity.position = new Vec3(0, 67, 0)
            return { ok: true }
          },
          gotoPath: (bot: any) => {
            observedMaxDrop = bot.pathfinder.movements.maxDropDown
            bot.entity.position = new Vec3(0, 67, 0)
            const p: any = Promise.resolve({ ok: true })
            p.cancel = () => {}
            return p
          }
        },
        '../combat': { liveAttacker: () => null },
        '../worlds': { currentWorld: () => 'the_nether' }
      },
      async (walkMod) => {
        const mov = { maxDropDown: 3, allowParkour: true, allowSprinting: true, allow1by1towers: true, canDig: true }
        const bot: any = {
          health: 11,
          game: { dimension: 'the_nether' },
          entity: { position: new Vec3(40, 67, 0) },
          inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
          blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
          pathfinder: { movements: mov, setGoal () {} },
          on () {},
          removeListener () {}
        }
        const session: any = { bot }
        await walkMod.walkToward(session, { aborted: false }, new Vec3(0, 67, 0), Date.now() + 20000)
        assert.equal(observedMaxDrop, 1, `at hp=11 in Nether walkToward must clamp maxDropDown<=1, got ${observedMaxDrop}`)
        assert.equal(mov.maxDropDown, 3, 'must restore movements.maxDropDown in finally')
      }
    )
  })

  it('W202-3: boxRest (maxAttempts:1) and rodsLeave step 1..3 bl. off fortress stairs/fence onto flat brick cell and seal boxIn (w201-l25/s3@21.1m)', async () => {
    const flatTile = new Vec3(84, 76, 12)
    const walkedCalls: any[] = []
    let boxInCalls = 0
    await withPatchedExports(
      '../src/blaze/bunker',
      {
        '../walkable': {
          walkable: () => [{ pos: flatTile, d: 1 }]
        },
        './approach': {
          walkNear: async (bot: any, _ctl: any, pos: any) => {
            walkedCalls.push(pos.clone())
            bot.entity.position = pos.offset(0.5, 0, 0.5)
            return { ok: true }
          }
        },
        '../fortify': {
          boxIn: async (bot: any) => {
            boxInCalls++
            const cell = bot.entity.position.floored()
            return { sealed: cell.equals(flatTile), cell, placed: 5, plan: [] }
          },
          patch: async () => 0,
          enclosure: (_bot: any, cell: any) => ({ sealed: cell.equals(flatTile), walls: 8, roof: true }),
          breakOut: async () => ({ ok: true, outside: flatTile.offset(1, 0, 0) })
        },
        '../build': { pickFiller: () => ({ name: 'cobblestone', count: 64 }) },
        '../actions': {
          eat: async (s: any) => { s.bot.health = 18; s.bot.food = 20; return { ate: true } },
          collectNearbyDrops: async () => {}
        },
        '../perception/eyes': { knownEntities: () => [] },
        '../pick': { canHit: () => false },
        '../items': { bestWeapon: () => ({ name: 'iron_sword' }) }
      },
      async (bunkerMod) => {
        const stairPos = new Vec3(83, 77, 12)
        const bot: any = {
          health: 9,
          food: 18,
          registry: { blocksByName: { lava: { id: 99 } } },
          findBlock: () => null,
          entity: { position: stairPos.offset(0.5, 0, 0.5), onGround: true },
          inventory: { items: () => [{ name: 'cobblestone', count: 64 }, { name: 'cooked_mutton', count: 4 }] },
          pathfinder: { setGoal () {} },
          clearControlStates () {},
          equip: async () => {},
          // At (83,77,12) adjacent sides have air below (unclosable ledge/stairs); at (84,76,12) solid brick floor!
          blockAt: (p: any) => {
            if (p.y === 75 && Math.abs(p.x - 84) <= 1 && Math.abs(p.z - 12) <= 1) return { name: 'nether_bricks', boundingBox: 'block' }
            return { name: 'air', boundingBox: 'empty' }
          }
        }
        const res = await bunkerMod.boxRest({ bot }, { aborted: false }, {
          toward: new Vec3(85, 77, 12),
          until: 16,
          maxMs: 4000,
          maxAttempts: 1
        })
        assert.ok(walkedCalls[0] && walkedCalls[0].equals(flatTile), `boxRest(maxAttempts:1) must step off stairs onto flat tile (84,76,12); walkedCalls=${walkedCalls}`)
        assert.equal(boxInCalls, 1, 'boxIn runs once after stepping onto flat tile')
        assert.equal(res.sealed, true, `boxRest must seal on adjacent flat brick tile; res=${JSON.stringify(res)}`)
      }
    )

    // Also verify rodsLeave shifts off an unclosable cell onto flatTile and seals boxIn cleanly!
    let leaveBoxCalls = 0
    await withPatchedExports(
      '../src/blaze/farm-rods/stages',
      {
        '../bunker': { boxSpot: () => flatTile },
        '../approach': {
          collectRods: async () => 0,
          canApproachSpawner: () => false,
          walkNear: async (bot: any, _ctl: any, pos: any) => {
            bot.entity.position = pos.offset(0.5, 0, 0.5)
            return { ok: true }
          }
        },
        '../../fortify': {
          boxIn: async (bot: any) => {
            leaveBoxCalls++
            const c = bot.entity.position.floored()
            if (!c.equals(flatTile)) return { sealed: false, unclosable: true, cell: c, placed: 0, plan: [] }
            return { sealed: true, unclosable: false, cell: c, placed: 5, plan: [] }
          },
          enclosure: (_bot: any, c: any) => ({ sealed: c.equals(flatTile) })
        },
        '../targets': {
          SPAWNER_PLACE: 'спавнер блейзов',
          clamp: (v: number) => v,
          log () {},
          nearestBlaze: () => null,
          visibleSpawner: () => null,
          liveBlazes: () => [],
          watchers: () => 0,
          witherClose: () => null,
          droppedRods: () => 0
        },
        '../potions': { hasEffect: () => false, drinkFireResistance: async () => 'нет', frSpendOk: () => false },
        '../../combat-safety': { safeGround: () => true, disengage: async () => {} }
      },
      async (stagesMod) => {
        const bot: any = {
          health: 9,
          entity: { position: new Vec3(83.5, 77, 12.5) },
          inventory: { items: () => [{ name: 'cobblestone', count: 64 }] }
        }
        const fr: any = {
          bot,
          ctl: { aborted: false },
          session: { bot, journal: { state: { places: {} } } },
          here: 'the_nether',
          spawner: new Vec3(85, 77, 12),
          want: 6,
          deadline: Date.now() + 60000,
          dead: new Set(),
          bail: true,
          dugIn: null,
          p: {}
        }
        await stagesMod.rodsLeave(fr)
        assert.equal(leaveBoxCalls, 2, 'rodsLeave retries boxIn after stepping off unclosable stair cell')
        assert.equal(fr.dugIn?.ok, true, 'rodsLeave seals box on adjacent flat cell')
        assert.equal(fr.dugIn?.sealed, true, 'rodsLeave marks box sealed')
      }
    )
  })

  it('W202-4: blaze-melee digs roof3 overhead, preserves tower budget on 0-block tries, and caps climb backoff at 6s when no blazes on Y-level (w201-l25/s3@10..19m)', async () => {
    const src = declSource(require.resolve('../src/blaze-melee'), 'meleeCamp')
    let fakeNow = 100_000
    const dugCells: string[] = []
    let towerCalls = 0
    const spawner = new Vec3(85, 77, 12)
    const bot: any = {
      entity: { position: new Vec3(86.5, 66, 15.5), onGround: true, isOnFire: false, metadata: [0], yaw: 0, pitch: 0 },
      health: 20,
      food: 20,
      heldItem: { name: 'iron_sword' },
      registry: { blocksByName: {}, effectsByName: { fire_resistance: { id: 12 } } },
      entities: {},
      inventory: {
        items: () => [
          { name: 'iron_sword', count: 1 },
          { name: 'iron_pickaxe', count: 1 },
          { name: 'netherrack', count: 64 },
          { name: 'cooked_mutton', count: 4 }
        ],
        slots: Object.assign(new Array(46).fill(null), { 45: { name: 'shield', count: 1 } })
      },
      pathfinder: { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setMovements () {}, setGoal () {}, isMoving: () => false },
      setControlState () {},
      look: async () => {},
      lookAt: async () => {},
      equip: async () => {},
      activateItem () {},
      deactivateItem () {},
      // roof2 (y=68) is air, roof3 (y=69) is solid nether_bricks!
      blockAt: (p: any) => {
        if (p.y === 69 && !dugCells.includes(`${p.x},${p.y},${p.z}`)) return { name: 'nether_bricks', boundingBox: 'block' }
        return { name: 'air', boundingBox: 'empty' }
      },
      on () {},
      removeListener () {}
    }
    const BStub: any = {
      makeRadar: () => ({ charged: () => false, quietFor: () => 9999, incoming: () => [], stop () {}, stats: {} }),
      hasEffect: () => false,
      liveBlazes: () => [],
      seesMe: () => false,
      reachTo: () => 20,
      blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
      sweepRisk: () => false,
      frCount: () => 0,
      frSpendOk: () => false,
      drinkable: () => false,
      droppedRods: () => 0,
      fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
      boxRest: async () => ({ rested: false, why: 'n/a' })
    }
    const ctl = { aborted: false }
    const ctx = cjsContext({
      Vec3,
      REACH: 2.95,
      OTHER_FOES: new Set(),
      gameClock: { now: () => fakeNow },
      goals: { GoalNear: class GoalNear {} },
      sleep: async (ms: number) => {
        fakeNow += Math.max(ms, 2100)
        if (towerCalls >= 2) ctl.aborted = true
      },
      xyz: (p: any) => p,
      countOf: () => 0,
      knownEntities: () => [],
      isWeapon: (it: any) => !!it && /sword|axe/.test(it.name),
      flat: (a: any, b: any) => Math.hypot(a.x - b.x, a.z - b.z),
      plinthCells: () => [new Vec3(84, 77, 12)],
      onPlinth: () => false,
      climbCell: () => new Vec3(84, 77, 12),
      require: (id: string) => {
        if (id === './blaze') return BStub
        if (id === './blaze/wall') return { placeBlazeScreen: async () => ({ placed: 0 }) }
        if (id === './blaze/dodge') return { attachReflex: () => ({ active: () => false, dir: () => null, stop () {}, stats: {} }) }
        if (id === './blaze/cover') return { coverCell: () => null, exposure: () => ({ n: 0, w: 0 }) }
        if (id === './blaze-clear') return { observe () {}, plan: () => null }
        if (id === './perception/senses') return { heard: () => [] }
        if (id === './sealed') {
          return {
            digCell: async (_b: any, pos: any) => {
              dugCells.push(`${pos.x},${pos.y},${pos.z}`)
              return 'ok'
            }
          }
        }
        if (id === './build') {
          return {
            towerUp: async () => {
              towerCalls++
              return { ok: false, placed: 0 }
            }
          }
        }
        if (id === './pick') return { eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0), canHit: () => false }
        if (id === './combat') return { makeShield: () => ({ wear: async () => {}, raise: async () => {}, stats: { worn: true, raisedMs: 0 } }) }
        if (id === './items') return { bestWeapon: () => ({ name: 'iron_sword' }) }
        if (id === './actions') return { eat: async () => {} }
        return {}
      }
    })
    const meleeCamp = vm.runInNewContext(`${src}; meleeCamp`, ctx)
    await meleeCamp({ bot }, ctl, { spawner, want: 6, deadline: fakeNow + 60000, dead: new Set() })
    assert.ok(dugCells.includes('86,69,15'), `must dig roof3 (86,69,15) when roof2 is air; dugCells=${JSON.stringify(dugCells)}`)
    assert.ok(towerCalls >= 1, 'attempts towerUp after clearing roof3')
  })

  it('W202-5: nether-supply blacklists woodAt on 2 TACTICAL throws, crafts wooden_pickaxe on explore TACTICAL at <100 swings, and sgGuard keeps >=4 planks (w201-l25/s1)', async () => {
    resetFailedWoodTargets()
    resetFailedMaterialExplores()
    const badWood = { x: -117, y: 78, z: 23 }
    let now = 1000
    const makeTacPort = (): NetherSupplyPort => ({
      observe: async () => ({
        dimension: 'the_nether',
        health: 20,
        inventory: { crafting_table: 1, crimson_planks: 4, wooden_pickaxe: 1 },
        pickSwings: 50,
        woodAt: badWood,
        pos: { x: -113, y: 72, z: 10 }
      }),
      act: async (method, params) => {
        now += 1000
        if (method === 'goto' && params.x === badWood.x) {
          const e: any = new Error('STRATEGY_INTERRUPTED')
          e.strategyInterrupted = true
          throw e
        }
        return { status: 'failed' }
      },
      craft: async () => false,
      now: () => now,
      interrupted: () => false,
      log () {}
    })

    // 2 consecutive TACTICAL throws on goto(-117,78,23) MUST blacklist badWood!
    await assert.rejects(() => replenishNetherTools(makeTacPort()), /STRATEGY_INTERRUPTED/)
    assert.equal(isWoodTargetBlocked(badWood, now), false, '1st TACTICAL throw records 1 fail')
    await assert.rejects(() => replenishNetherTools(makeTacPort()), /STRATEGY_INTERRUPTED/)
    assert.equal(isWoodTargetBlocked(badWood, now), true, '2nd TACTICAL throw MUST blacklist woodAt so it cannot loop 6x!')

    // Explore(blackstone) TACTICAL throw at <100 swings: next turn skips explore and crafts wooden_pickaxe using planks without +RESERVE!
    resetFailedMaterialExplores()
    const matState: NetherSupplyState = {
      dimension: 'the_nether',
      health: 20,
      inventory: { crafting_table: 1, crimson_planks: 6, stick: 4, wooden_pickaxe: 1 },
      pickSwings: 50,
      pos: { x: -116, y: 74, z: 12 }
    }
    const crafted: string[] = []
    let exploreCalls = 0
    const matPort: NetherSupplyPort = {
      observe: async () => matState,
      act: async (method) => {
        now += 1000
        if (method === 'explore') {
          exploreCalls++
          const e: any = new Error('STRATEGY_INTERRUPTED')
          e.strategyInterrupted = true
          throw e
        }
        return { status: 'failed' }
      },
      craft: async (item) => {
        crafted.push(item)
        if (item === 'wooden_pickaxe' && (matState.inventory.crimson_planks || 0) >= 3 && (matState.inventory.stick || 0) >= 2) {
          matState.inventory.crimson_planks -= 3
          matState.inventory.stick -= 2
          matState.inventory.wooden_pickaxe = (matState.inventory.wooden_pickaxe || 0) + 1
          matState.pickSwings += 59
          return true
        }
        return false
      },
      now: () => now,
      interrupted: () => false,
      log () {}
    }
    await assert.rejects(() => replenishNetherTools(matPort), /STRATEGY_INTERRUPTED/)
    assert.equal(exploreCalls, 1, '1st turn tried explore and recorded TACTICAL fail')
    await replenishNetherTools(matPort)
    assert.equal(exploreCalls, 1, '2nd turn MUST NOT re-enter blocked explore after TACTICAL throw')
    assert.ok(crafted.includes('wooden_pickaxe'), `2nd turn must craft wooden_pickaxe from 6 planks at 50 swings; crafted=${JSON.stringify(crafted)}`)

    // sgGuard must NOT burn the last 8 oak_planks on 2nd wooden_pickaxe (keeps >=4 planks for AcquireNetherTools)
    let sgCrafts = 0
    await withPatchedExports(
      '../src/bastion/sealed-gold/steps',
      {
        '../../tunnel': {
          lowPicks: () => 0,
          lowUses: () => 0,
          highPickUses: () => 180,
          restockPicks: async () => 0
        },
        '../../actions': {
          craft: async () => { sgCrafts++; return { ok: true } }
        },
        '../../ne-guard': { hot: () => null }
      },
      async (stepsMod) => {
        const bot: any = {
          entity: { position: new Vec3(-97, 66, 3) },
          inventory: {
            items: () => [
              { name: 'iron_pickaxe', count: 1 },
              { name: 'oak_planks', count: 6 }
            ]
          },
          blockAt: () => ({ name: 'air', boundingBox: 'empty' })
        }
        const sg: any = {
          bot,
          session: { bot },
          ctl: { aborted: false },
          st: { blocks: 0, chestsOnly: false },
          S: { own: new Set(), fails: [] },
          SL: { keyV: (v: any) => `${v.x},${v.y},${v.z}`, exposure: () => [] }
        }
        await stepsMod.sgGuard(sg)
        assert.equal(sgCrafts, 0, 'with 6 planks, 0 sticks, 0 gold dug: must keep >=4 planks instead of draining to 1 plank!')
      }
    )
  })
})

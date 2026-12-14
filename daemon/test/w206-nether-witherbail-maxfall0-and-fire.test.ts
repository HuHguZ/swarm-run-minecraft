'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { escapeFire } from '../src/director/fire'

test('W206-1: fortress/legs needsBurnBail aborts immediately on active Wither effect or close wither_skeleton <=8 bl. at hp<=15 (w205-l25/s3)', () => {
  const legsPath = require.resolve('../src/fortress/legs')
  const fnSrc = [
    declSource(legsPath, 'goldAngerActive'),
    declSource(legsPath, 'isBurningNoFireRes'),
    declSource(legsPath, 'needsBurnBail')
  ].join('\n')

  const ctx = cjsContext({
    gameClock: { now: () => 1000 },
    piglinsAround: () => false,
    require: (id: string) => {
      if (id.endsWith('blaze/potions')) return { hasEffect: (b: any, name: string) => !!b._effects?.[name] }
      if (id.endsWith('take-gold-block')) return { goldWorn: () => true, seesMob: () => true }
      return {}
    }
  })
  const needsBurnBail = vm.runInNewContext(`${fnSrc}\nneedsBurnBail`, ctx)

  // Active Wither effect -> immediate bail even at hp=18
  const botWither = {
    health: 18,
    _effects: { wither: true },
    entity: { position: new Vec3(79, 58, 11), effects: { 20: { id: 20 } } },
    entities: {}
  }
  assert.equal(needsBurnBail(botWither), true, 'must bail immediately when Wither effect is active')

  // Visible wither_skeleton within <=8 bl. at hp=15 -> immediate bail
  const ws = { name: 'wither_skeleton', position: new Vec3(84, 58, 11) }
  const botNearWs = {
    health: 15,
    _effects: {},
    entity: { position: new Vec3(79, 58, 11), effects: {} },
    entities: { 1: ws }
  }
  assert.equal(needsBurnBail(botNearWs), true, 'must bail when wither_skeleton is <=8 bl. away at hp<=15')

  // Safe at hp=18 with wither_skeleton far away (18 bl.) and no Wither effect -> keep walking
  const farWs = { name: 'wither_skeleton', position: new Vec3(97, 58, 11) }
  const botSafe = {
    health: 18,
    _effects: {},
    entity: { position: new Vec3(79, 58, 11), effects: {} },
    entities: { 1: farWs }
  }
  assert.equal(needsBurnBail(botSafe), false, 'far wither_skeleton at hp=18 without Wither must not false-trigger bail')
})

test('W206-2: nether/walk walkToward(maxFallHp:0) clamps maxDropDown<=1 at y>=40, re-applies after movement reset, and stops on >3-block drop (w205-l25/s1)', async () => {
  const walkPath = require.resolve('../src/nether/walk')
  const walkSrc = declSource(walkPath, 'walkToward')
  const seenMaxDrops: number[] = []
  const mov: any = { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true, canDig: true }
  const pos = new Vec3(-123, 57, -57)
  let tickHandler: any = null
  const bot: any = {
    health: 20,
    game: { dimension: 'the_nether' },
    entity: { position: pos },
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] },
    pathfinder: { movements: mov, setGoal () {} },
    on (ev: string, fn: any) { if (ev === 'physicsTick') tickHandler = fn },
    removeListener () {}
  }
  let legIdx = 0
  const ctx = cjsContext({
    MAX_WALK_DEPTH: 2,
    Vec3,
    gameClock: { now: () => 1000, setInterval: () => 1, clearInterval () {}, setTimeout: () => 1, clearTimeout () {} },
    worlds: { worldOf: () => 'the_nether' },
    goals: { GoalNear: class {}, GoalNearXZ: class {} },
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
    gotoPath: () => {
      seenMaxDrops.push(mov.maxDropDown)
      pos.x = -70; pos.z = -57
      return Promise.resolve()
    },
    bore: async () => ({ dug: 0, moved: 0 }),
    guarded: async (_s: any, _c: any, fn: any) => fn({ aborted: false, onAbort: [] }),
    require: (id: string) => {
      if (id.endsWith('movement')) {
        return {
          travelXZ: async () => {
            seenMaxDrops.push(mov.maxDropDown)
            // Simulate pathfinder/reflex resetting movements back to 4 between legs!
            mov.maxDropDown = 4
            legIdx++
            if (legIdx === 1) { pos.x = -99 }
            else { pos.x = -75 }
            return { ok: true }
          }
        }
      }
      return {}
    }
  })
  const walkToward = vm.runInNewContext(`${walkSrc}\nwalkToward`, ctx)
  const r = await walkToward({ bot }, { aborted: false, onAbort: [] }, new Vec3(-70, 57, -57), 500_000, { maxFallHp: 0 })
  assert.equal(r.ok, true, 'must reach target with safe maxDropDown')
  assert.ok(seenMaxDrops.length >= 3, `expected >=3 movement checkpoints (2 legs + final goto), got ${seenMaxDrops.length}`)
  assert.ok(seenMaxDrops.every(d => d <= 1), `every leg & final goto at y=57 with maxFallHp:0 must enforce maxDropDown<=1, got ${JSON.stringify(seenMaxDrops)}`)

  // Verify floorBand=3 stops immediately when dropping from y=57 to y=53 (4 blocks < startY-3)
  pos.set(-123, 57, -57)
  let goalCleared = false
  bot.pathfinder.setGoal = (g: any) => { if (g === null) goalCleared = true }
  const ctxDrop = cjsContext({
    ...ctx,
    require: (id: string) => {
      if (id.endsWith('movement')) {
        return {
          travelXZ: async () => {
            pos.y = 53
            tickHandler?.()
            return { ok: true }
          }
        }
      }
      return {}
    }
  })
  const walkTowardDrop = vm.runInNewContext(`${walkSrc}\nwalkToward`, ctxDrop)
  const rDrop = await walkTowardDrop({ bot }, { aborted: false, onAbort: [] }, new Vec3(-70, 57, -57), 500_000, { maxFallHp: 0 })
  assert.equal(rDrop.ok, false, 'must abort immediately when dropping >3 bl. under maxFallHp:0')
  assert.equal(goalCleared, true, 'must clear pathfinder goal immediately on >3 bl. drop')
})

test('W206-3: director/fire escapeFire punches fire at dy=-1 under feet AND steps diagonally up +1 when surrounded by walls (w205-l3/s1)', async () => {
  // Part A: fire block at dy=-1 under feet -> punched in 0 ticks!
  const worldA = new Map<string, string>([
    ['13,73,2', 'fire']
  ])
  const dugA: string[] = []
  const botA: any = {
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(13.5, 74, 2.5), onGround: true, isOnFire: true, yaw: 0 },
    inventory: { items: () => [] },
    blockAt: (v: any) => {
      const f = v.floored()
      const k = `${f.x},${f.y},${f.z}`
      const name = worldA.get(k) || 'air'
      return { name, boundingBox: name === 'air' || name === 'fire' ? 'empty' : 'block', position: f }
    },
    dig: async (b: any) => {
      const k = `${b.position.x},${b.position.y},${b.position.z}`
      dugA.push(k)
      worldA.delete(k)
    },
    lookAt: async () => {},
    setControlState () {},
    clearControlStates () {}
  }
  const resA = await escapeFire({ bot: botA }, { aborted: false, onAbort: [] })
  assert.equal(resA.status, 'done', `must punch dy=-1 fire under feet, got ${JSON.stringify(resA)}`)
  assert.ok(dugA.includes('13,73,2'), `expected dig on dy=-1 fire 13,73,2, got ${JSON.stringify(dugA)}`)

  // Part B: standing on magma_block surrounded on 4 cardinals by solid walls, with only a diagonal +1 step-up ledge at (14,75,3)!
  const posB = new Vec3(13.5, 74, 2.5)
  const solid = (x: number, y: number, z: number): string => {
    if (x === 13 && y === 73 && z === 2) return 'magma_block'
    // 4 cardinal walls blocking dy=0 and dy=1
    if ((Math.abs(x - 13) + Math.abs(z - 2) === 1) && (y === 74 || y === 75)) return 'netherrack'
    // Diagonal (14,74,3) is a solid step-up block with air at (14,75,3) & (14,76,3)
    if (x === 14 && y === 74 && z === 3) return 'netherrack'
    if (x === 14 && (y === 75 || y === 76) && z === 3) return 'air'
    // Ceiling above bot at (13,76,2) is air so jump-up is valid
    if (x === 13 && (y === 74 || y === 75 || y === 76) && z === 2) return 'air'
    // Everything else is air (no floor)
    return 'air'
  }
  const jumped: boolean[] = []
  const botB: any = {
    game: { dimension: 'the_nether' },
    entity: { position: posB, onGround: true, isOnFire: false, yaw: 0 },
    inventory: { items: () => [] },
    blockAt: (v: any) => {
      const f = v.floored()
      const name = solid(f.x, f.y, f.z)
      return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: f }
    },
    lookAt: async () => {},
    setControlState (ctrl: string, val: boolean) {
      if (ctrl === 'jump' && val) {
        jumped.push(true)
        posB.set(14.5, 75, 3.5)
      }
    },
    clearControlStates () {}
  }
  const resB = await escapeFire({ bot: botB }, { aborted: false, onAbort: [] })
  assert.equal(resB.status, 'done', `must jump onto diagonal +1 safe ledge instead of failing некуда, got ${JSON.stringify(resB)}`)
  assert.ok(jumped.length >= 1, 'must jump when stepping up +1 onto diagonal safe ledge')
})

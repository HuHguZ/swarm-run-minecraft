'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { Module, createRequire } from 'node:module'
import { bodySource } from './source-fixture'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { ENDGAME } from '../src/speedrun-defaults'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, fact } from '../src/core/world-state'
import { load, ready } from './campaign-seams-fixture'

test('W17-Endgame: speedrun-defaults promotes all 8 proven Stronghold/Pie flags + ND_WAIT_BUCKET', () => {
  for (const k of ['ND_END2_PIE', 'ND_SH_PIE_SKIP', 'ND_PIE_YCAP', 'ND_SH_VPROBE', 'ND_SH_PIE_STAY', 'ND_SH_PICKS', 'ND_SH_BORE', 'ND_END2_FAR', 'ND_WAIT_BUCKET']) {
    assert.equal(ENDGAME[k], '1', `expected ${k}=1 in ENDGAME defaults`)
  }
})

test('W17-Endgame: EnterEnd deadlock removed — exhausted PrepareEnd at portal with 0 obsidian & 2 beds still plans EnterEnd -> KillDragon', () => {
  const prevEndOrder = process.env.ND_GRAPH_END_ORDER
  const prevGearPrice = process.env.ND_END_GEAR_PRICE
  process.env.ND_GRAPH_END_ORDER = '1'
  delete process.env.ND_END_GEAR_PRICE
  try {
    const s = emptyWorld()
    s.dimension = 'overworld'
    s.health = 20
    s.hunger = 20
    s.resources = { eyes: 12, beds: 2, food: 8 }
    s.inventory = { ender_eye: 12, white_bed: 2, iron_sword: 1, iron_pickaxe: 1, cooked_beef: 8 }
    s.facts = {
      portal: fact(true, 'observed', 0),
      stronghold: fact(true, 'observed', 0),
      end_portal: fact(true, 'observed', 0),
      end_ready: fact(false, 'observed', 0),
    }

    const reg = speedrunRegistry({ eyes: 12 })
    // While PrepareEnd is still available, planner prefers PrepareEnd -> EnterEnd -> KillDragon (cheaper & safer).
    const normal = plan(reg, s, dragonGoal).steps.map(x => x.id)
    assert.deepEqual(normal, ['PrepareEnd', 'EnterEnd', 'KillDragon'])

    // Once PrepareEnd is exhausted/excluded at the portal, EnterEnd is NO LONGER deadlocked!
    const afterExhaust = plan(reg, s, dragonGoal, { excluded: new Set(['PrepareEnd']) }).steps.map(x => x.id)
    assert.deepEqual(afterExhaust, ['EnterEnd', 'KillDragon'], 'must fall back to priced EnterEnd instead of deadlocking')

    // Completely unarmed (no beds, no sword/axe, no bow+arrows) still cannot bypass end_ready.
    const unarmed = { ...s, resources: { eyes: 12, beds: 0, food: 8 }, inventory: { ender_eye: 12, cooked_beef: 8 } }
    const unarmedPlan = plan(reg, unarmed, dragonGoal, { excluded: new Set(['PrepareEnd']) }).steps.map(x => x.id)
    assert.deepEqual(unarmedPlan, [], 'physically unarmed bot must still be blocked')
  } finally {
    if (prevEndOrder === undefined) delete process.env.ND_GRAPH_END_ORDER
    else process.env.ND_GRAPH_END_ORDER = prevEndOrder
    if (prevGearPrice === undefined) delete process.env.ND_END_GEAR_PRICE
    else process.env.ND_END_GEAR_PRICE = prevGearPrice
  }
})

test('W17-Endgame: DONE.endkit unblocks after 3 exhausted runs at portal when armed, and dragon stage passes egg:false, xp:false', async () => {
  const state = ready({ red_bed: 2, obsidian: 0, oak_boat: 0 })
  const c = load(state, (method: string, p: any) => {
    if (method === 'stronghold' && p.mode === 'fill') { state.dimension = 'the_end'; return { entered: true } }
    if (method === 'dragon') return { dragon: { won: true, hpNow: 0 } }
    return {}
  })
  c.known.endPortal = { x: 0, y: 30, z: 0 }
  assert.equal(c.done('endkit'), false, 'before 3 runs, incomplete kit is not done')
  c.runs(3)
  assert.equal(c.done('endkit'), true, 'after 3 exhausted runs at portal with beds/sword, DONE.endkit unblocks EnterEnd')
  await c.run('dragon')
  const dCall = c.calls.find((x: any) => x.method === 'dragon')
  assert.ok(dCall, 'dragon RPC must be invoked')
  assert.equal(dCall.params.egg, false, 'speedrun must skip dragon egg')
  assert.equal(dCall.params.xp, false, 'speedrun must skip post-kill XP walk')
})

test('W17-Endgame: eyes stage preserves 2 ender pearls for The End when surplus pearls exist', async () => {
  const mkCraft = (state: any) => (method: string, p: any) => {
    if (method === 'craft') {
      if (p.item === 'blaze_powder') {
        const rods = Math.ceil(p.count / 2)
        state.inventory.blaze_rod -= rods
        state.inventory.blaze_powder = (state.inventory.blaze_powder || 0) + rods * 2
      } else if (p.item === 'ender_eye') {
        state.inventory.ender_pearl -= p.count
        state.inventory.blaze_powder -= p.count
        state.inventory.ender_eye = (state.inventory.ender_eye || 0) + p.count
      }
      return { crafted: p.count }
    }
    return {}
  }
  // With eyesWant=14 (ND_EYES_PRICE=0, no stronghold yet) and 14 pearls -> crafts 12 mandatory eyes, preserves 2 pearls.
  const state14 = ready({ ender_eye: 0, ender_pearl: 14, blaze_rod: 8 })
  const c14 = load(state14, mkCraft(state14), { ND_EYES_PRICE: '0' })
  await c14.run('eyes')
  assert.equal(state14.inventory.ender_eye, 12, 'crafts the 12 mandatory eyes')
  assert.equal(state14.inventory.ender_pearl, 2, 'keeps 2 surplus pearls reserved for End platform/clutch')

  // With 16 pearls -> crafts full eyesWant=14 and still reserves 2 pearls.
  const state16 = ready({ ender_eye: 0, ender_pearl: 16, blaze_rod: 8 })
  const c16 = load(state16, mkCraft(state16), { ND_EYES_PRICE: '0' })
  await c16.run('eyes')
  assert.equal(state16.inventory.ender_eye, 14, 'crafts full eyesWant when surplus allows')
  assert.equal(state16.inventory.ender_pearl, 2, 'still preserves 2 pearls for The End')
})

test('W17-Endgame: roomWalk post-combat heal aborts immediately when skeleton is within 16 blocks', async () => {
  const filename = require.resolve('../src/endportal/room-steps')
  const real = createRequire(filename)
  let sleeps = 0
  let eats = 0
  const mocks: Record<string, any> = {
    '../movement': { ...real('../movement'), sleep: async () => { sleeps++ } },
    '../nether': { guarded: async () => ({ fought: { target: 'zombie' }, ok: false }) },
    '../combat': { nearestHostile: () => null },
    '../actions': { eat: async () => { eats++ } }
  }
  const mod: any = new Module(filename)
  mod.filename = filename
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
  mod.require = (name: string) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : real(name)
  mod._compile(bodySource(filename), filename)

  const bot: any = {
    health: 6, food: 16,
    entity: { position: new Vec3(0.5, 30, 0.5) },
    entities: { 5: { id: 5, name: 'skeleton', isValid: true, position: new Vec3(12.5, 30, 0.5) } },
    inventory: { items: () => [] },
    blockAt: () => ({ name: 'air', light: 10, boundingBox: 'empty' })
  }
  const rx: any = {
    session: { bot }, ctl: { aborted: false }, bot, t0: 0, deadline: Date.now() + 60000,
    visited: [], frontier: new Map(), failed: new Set(), legs: [], picks: new Map(), torches: []
  }
  const res = await mod.exports.roomWalk(rx, { next: new Vec3(4, 30, 0) })
  assert.equal(res, 'next')
  assert.equal(sleeps, 0, 'must not sit sleeping for 25s while a skeleton is within 16 blocks')
  assert.equal(eats, 0)
})

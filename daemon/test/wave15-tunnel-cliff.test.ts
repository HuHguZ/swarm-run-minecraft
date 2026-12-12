'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { Vec3 } from 'vec3'
const data = require('minecraft-data')('1.21.11')
const WorldSync = require('prismarine-world/src/worldsync')

import { hasUnsafeDrop, edgeNearDrop, walkTo, sweepDrops, axisLine } from '../src/mining/dig-core'
import { tunnel } from '../src/mining/drift'
import { isSurfaceZeroProgress, resetSurfaceStallState } from '../campaign/underground'
import { campaign } from './campaign-fixture'
import { campaignSocket, campaignVm, daemonReply } from './campaign-source'

function makeTunnelBot(worldMap: Map<string, string>, opts: { cobble?: number; start?: Vec3 } = {}) {
  const key = (p: Vec3) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  const start = opts.start || new Vec3(131.5, 29, 22.5)
  const items: any[] = [
    { ...data.itemsByName.stone_pickaxe, type: data.itemsByName.stone_pickaxe.id, count: 1, durabilityUsed: 0 },
    ...(opts.cobble !== 0 ? [{ ...data.itemsByName.cobblestone, type: data.itemsByName.cobblestone.id, count: opts.cobble ?? 64 }] : [])
  ]
  const controls: Array<{ name: string; on: boolean }> = []
  const placed: string[] = []
  let aim: Vec3 = start.offset(1, 1.6, 0)
  const bot: any = {
    health: 20,
    food: 20,
    entities: {},
    game: { dimension: 'overworld' },
    registry: data,
    entity: { position: start.clone(), onGround: true, height: 1.8, eyeHeight: 1.62 },
    heldItem: items[0],
    inventory: { items: () => items.filter(i => i.count > 0), slots: [] },
    pathfinder: { setGoal () {} },
    blockAt (p: Vec3) {
      const f = p.floored()
      const name = worldMap.get(key(f)) ?? 'stone'
      const empty = /^(air|cave_air|water|lava|bubble_column)$/.test(name)
      return {
        ...data.blocksByName[name],
        name,
        position: f,
        boundingBox: empty ? 'empty' : 'block',
        shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]],
        digTime: () => 0,
        getProperties: () => ({ level: 0 })
      }
    },
    async dig (b: any) { worldMap.set(key(b.position), 'air') },
    async equip (item: any) { bot.heldItem = item },
    async lookAt (p: Vec3) { aim = p },
    async placeBlock (ref: any, face: Vec3) { return bot._placeBlockWithOptions(ref, face) },
    async _placeBlockWithOptions (ref: any, face: Vec3) {
      const p = ref.position.plus(face)
      placed.push(key(p))
      worldMap.set(key(p), bot.heldItem.name)
      bot.heldItem.count--
    },
    clearControlStates () { controls.push({ name: 'clear', on: false }) },
    stopDigging () {},
    findBlocks: () => [],
    nearestEntity: () => null,
    setControlState (name: string, on: boolean) {
      controls.push({ name, on })
      if (name === 'forward' && on) {
        const x = Math.floor(aim.x)
        const z = Math.floor(aim.z)
        const y = Math.floor(bot.entity.position.y)
        bot.entity.position = new Vec3(x + 0.5, y, z + 0.5)
      }
    }
  }
  bot.world = { getBlock: (p: Vec3) => bot.blockAt(p), raycast: WorldSync.prototype.raycast }
  const session: any = {
    bot,
    mcData: data,
    cfg: { fairPlay: true },
    journal: { state: {}, append () {} }
  }
  const ctl = { aborted: false, onAbort: [] as Array<() => void> }
  return { bot, session, ctl, controls, placed, key }
}

// ============================================================================
// W15-3b: Overworld tunnel cliff guards (hasUnsafeDrop, edgeNearDrop, walkTo, sweepDrops, drift)
// ============================================================================

test('W15-3b: hasUnsafeDrop and edgeNearDrop detect 27-block caverns, lava, and suspended gravel', () => {
  const world = new Map<string, string>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  // Standing corridor at (134,29,22) with solid floor at y=28; cavern opens at x=135..136 down to y=2!
  for (let y = 3; y <= 31; y++) {
    world.set(k(135, y, 22), 'air')
    world.set(k(136, y, 22), 'air')
  }
  world.set(k(134, 29, 22), 'air')
  world.set(k(134, 30, 22), 'air')
  // Safe 2-block drop at (134,29,23) -> floor at y=26
  world.set(k(134, 28, 23), 'air')
  world.set(k(134, 27, 23), 'air')
  world.set(k(134, 26, 23), 'stone')
  // Lava 2 blocks down at (134,29,21)
  world.set(k(134, 28, 21), 'air')
  world.set(k(134, 27, 21), 'lava')
  // Suspended gravel at (135,28,23) over air y=27..20
  world.set(k(135, 28, 23), 'gravel')
  for (let y = 20; y <= 27; y++) world.set(k(135, y, 23), 'air')

  const { bot } = makeTunnelBot(world)
  assert.equal(hasUnsafeDrop(bot, new Vec3(134, 29, 22), 3).unsafe, false, 'solid stone floor is safe')
  assert.deepEqual(hasUnsafeDrop(bot, new Vec3(135, 29, 22), 3), { unsafe: true, reason: 'cliff', drop: 4 }, '27-block cavern is unsafe cliff')
  assert.equal(hasUnsafeDrop(bot, new Vec3(134, 29, 23), 3).unsafe, false, '2-block drop to stone is safe')
  assert.equal(hasUnsafeDrop(bot, new Vec3(134, 29, 21), 3).reason, 'lava', 'lava below is unsafe')
  assert.equal(hasUnsafeDrop(bot, new Vec3(135, 29, 23), 3).reason, 'unstable_falling', 'suspended gravel over cavern is unsafe')

  // Stepping onto (134,29,22) borders open cliff at (135,29,22) -> edgeNearDrop must be true.
  assert.equal(edgeNearDrop(bot, new Vec3(134, 29, 22), { dx: 1, dz: 0 }, 2), true)
})

test('W15-3b: walkTo refuses unfloored cliff cells and holds sneak when bordering an open cavern drop', async () => {
  const world = new Map<string, string>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  // Stand at (134,29,22); (135,29,22) has solid bridged floor at y=28; (136,29,22) is open 27-block cliff!
  world.set(k(134, 29, 22), 'air'); world.set(k(134, 30, 22), 'air')
  world.set(k(135, 29, 22), 'air'); world.set(k(135, 30, 22), 'air'); world.set(k(135, 28, 22), 'cobblestone')
  for (let y = 3; y <= 31; y++) world.set(k(136, y, 22), 'air')

  const { bot, ctl, controls } = makeTunnelBot(world, { start: new Vec3(134.5, 29, 22.5) })
  // 1) Refuses unfloored cell (136,29,22) without pressing forward.
  const walkedCliff = await walkTo(bot, ctl, new Vec3(136, 29, 22), 500)
  assert.equal(walkedCliff, false, 'walkTo must refuse stepping into unfloored cliff cell')
  assert.equal(controls.some(c => c.name === 'forward' && c.on), false)

  // 2) Stepping onto (135,29,22) bordering the cliff at (136,29,22) MUST hold sneak before forward!
  const walkedLedge = await walkTo(bot, ctl, new Vec3(135, 29, 22), 500)
  assert.equal(walkedLedge, true)
  const sneakIdx = controls.findIndex(c => c.name === 'sneak' && c.on)
  const fwdIdx = controls.findIndex(c => c.name === 'forward' && c.on)
  assert.ok(sneakIdx >= 0 && sneakIdx < fwdIdx, `expected sneak before forward near cliff, got ${JSON.stringify(controls)}`)
})

test('W15-3b: sweepDrops abandons items over an unfloored cliff instead of walking off the edge', async () => {
  const world = new Map<string, string>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  world.set(k(134, 29, 22), 'air'); world.set(k(134, 30, 22), 'air')
  for (let y = 3; y <= 31; y++) world.set(k(135, y, 22), 'air')
  const { bot, ctl, controls } = makeTunnelBot(world, { start: new Vec3(134.5, 29, 22.5) })
  const cliffDrop = { id: 99, name: 'item', position: new Vec3(135.5, 29, 22.5) }
  bot.nearestEntity = (fn: any) => fn(cliffDrop) ? cliffDrop : null

  const abandoned = new Set<number>()
  await sweepDrops(bot, ctl, axisLine(new Vec3(134, 29, 22), { dx: 1, dz: 0 }), 500, abandoned)
  assert.equal(abandoned.has(99), true, 'drop over cliff must be abandoned')
  assert.equal(controls.some(c => c.name === 'forward' && c.on), false, 'must never walk forward toward cliff drop')
})

test('W15-3b: tunnel() stops on unbridgeable 27-block cliff and collapsing gravel, and sneaks onto bridged cliff edge', async () => {
  // Case A: Unbridgeable cliff (0 blocks carried) -> stops with "под шагом обрыв", never steps off.
  const worldA = new Map<string, string>()
  const k = (x: number, y: number, z: number) => `${x},${y},${z}`
  worldA.set(k(134, 29, 22), 'air'); worldA.set(k(134, 30, 22), 'air')
  for (let y = 3; y <= 31; y++) worldA.set(k(135, y, 22), 'air')
  const a = makeTunnelBot(worldA, { cobble: 0, start: new Vec3(134.5, 29, 22.5) })
  const resA: any = await tunnel(a.session, a.ctl, { direction: 'east', length: 4, torchEvery: 0 })
  assert.match(String(resA.stopped), /под шагом обрыв/)
  assert.deepEqual(resA.need, { what: 'любые блоки на засыпку пола', count: 4, have: 0 })
  assert.equal(resA.noFooting, undefined)
  assert.equal(resA.walked, 0)
  assert.equal(Math.floor(a.bot.entity.position.x), 134)

  // Case B: Suspended gravel floor over 27-block cavern -> refuses to step onto collapsing gravel!
  const worldB = new Map<string, string>()
  worldB.set(k(134, 29, 22), 'air'); worldB.set(k(134, 30, 22), 'air')
  worldB.set(k(135, 29, 22), 'air'); worldB.set(k(135, 30, 22), 'air')
  worldB.set(k(135, 28, 22), 'gravel')
  for (let y = 3; y <= 27; y++) worldB.set(k(135, y, 22), 'air')
  const b = makeTunnelBot(worldB, { cobble: 64, start: new Vec3(134.5, 29, 22.5) })
  const resB: any = await tunnel(b.session, b.ctl, { direction: 'east', length: 4, torchEvery: 0 })
  assert.match(String(resB.stopped), /под шагом обрыв.*gravel/)
  assert.equal(resB.walked, 0)

  // Case C: Bridgeable cliff edge at (135,28,22) with cavern continuing at (136,28,22) -> bridges and steps with sneak!
  const worldC = new Map<string, string>()
  worldC.set(k(134, 29, 22), 'air'); worldC.set(k(134, 30, 22), 'air')
  for (let y = 3; y <= 31; y++) {
    worldC.set(k(135, y, 22), 'air')
    worldC.set(k(136, y, 22), 'air')
  }
  const c = makeTunnelBot(worldC, { cobble: 64, start: new Vec3(134.5, 29, 22.5) })
  const resC: any = await tunnel(c.session, c.ctl, { direction: 'east', length: 1, torchEvery: 0 })
  assert.equal(resC.walked, 1)
  assert.ok(c.placed.includes('135,28,22'), 'must honestly bridge floor at 135,28,22')
  assert.ok(c.controls.some(x => x.name === 'sneak' && x.on), 'must sneak while bridging / stepping onto cliff ledge')
})

test('W129/s4: a cliff without a visible supporting face blocks the direction even with 157 blocks', async () => {
  const world = new Map<string, string>()
  world.set('134,29,22', 'air')
  world.set('134,30,22', 'air')
  for (let x = 135; x <= 136; x++) for (let z = 21; z <= 23; z++) {
    for (let y = 22; y <= 30; y++) world.set(`${x},${y},${z}`, 'air')
  }
  const f = makeTunnelBot(world, { cobble: 157, start: new Vec3(134.5, 29, 22.5) })
  const r: any = await tunnel(f.session, f.ctl, { direction: 'east', length: 11, torchEvery: 0 })
  assert.equal(r.noFooting, true)
  assert.equal(r.need, undefined)
  assert.equal(r.walked, 0)
  assert.equal(f.placed.length, 0)
  assert.equal(Math.floor(f.bot.entity.position.x), 134)
})

// ============================================================================
// W15-2b: underground.ts hand+pillar fallback & lateral escape + ensurePreNetherKit y=24 dawn
// ============================================================================

test('W15-2b: isSurfaceZeroProgress catches "Кирки нет вовсе" / "вверх ни на блок" and toSurface tries preferPillar + lateral escape', async () => {
  resetSurfaceStallState()
  const from = { x: 68, y: 24, z: 45 }
  const slot4Reply = {
    detail: {
      out: false,
      climbed: 0,
      stopped: 'Кирки нет вовсе — останавливаюсь заранее. можно скрафтить stone_pickaxe: cobblestone×122, палок 7, верстак рядом',
      note: 'вверх ни на блок. Кирки нет вовсе — останавливаюсь заранее.'
    }
  }
  assert.equal(isSurfaceZeroProgress(slot4Reply, from, from), true, 'must recognize Slot 4 zero-progress refusal immediately')

  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    pos: { x: 68, y: 24, z: 45 },
    inventory: { cobblestone: 122, stick: 7, cooked_porkchop: 8, water_bucket: 1 }
  }
  const surfaceCalls: any[] = []
  const gotoCalls: any[] = []
  const c = campaign(state, { surface: false, foes: 0, inWater: false }, (method, params) => {
    if (method === 'surface') {
      surfaceCalls.push(params)
      return { ...slot4Reply.detail }
    }
    if (method === 'goto') {
      gotoCalls.push(params)
      state.pos = { x: params.x, y: params.y, z: params.z }
      return { reached: true }
    }
    return {}
  })
  c.hooks({ spares: async () => {}, ensurePick: async () => false })
  await c.toSurface(3)
  assert.equal(surfaceCalls.length, 2, 'must try hand+preferPillar:false, then hand+preferPillar:true once, then escape laterally')
  assert.equal(surfaceCalls[0].preferPillar, false)
  assert.equal(surfaceCalls[1].preferPillar, true)
  assert.ok(gotoCalls.length >= 1, 'must fall back to lateral cave escape after pillar stall instead of looping 4,422 times')
})

test('W15-2b: ensurePreNetherKit climbs from y=24 upper cave at dawn when missing crafting_table & wood (Slot 4 +19m)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    pos: { x: 67, y: 24, z: 45 },
    inventory: { stone_pickaxe: 1, oak_planks: 1, birch_planks: 1, stick: 7, water_bucket: 1 }
  }
  const sit = { surface: false, night: false, foes: 0 }
  let climbedToSurface = false
  let choppedLogs = false
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    toSurface = async () => { climbed(); state.pos.y = 64; sit.surface = true; return true };
    lumber = async () => { chopped(); testState.inventory.oak_log = 4; state.inventory.oak_log = 4 };
    module.exports = { ensurePreNetherKit };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      if (method === 'craft' && params.item === 'oak_planks' && (state.inventory.oak_log || 0) >= 1) { state.inventory.oak_log--; state.inventory.oak_planks = (state.inventory.oak_planks || 0) + 4; return {} }
      if (method === 'craft' && params.item === 'crafting_table' && !params.ownTableBack && (state.inventory.oak_planks || 0) >= 4) { state.inventory.oak_planks -= 4; state.inventory.crafting_table = 1; return {} }
      return {}
    })),
    require: (name: string) => /underground/.test(name)
      ? { toSurface: async () => { climbedToSurface = true; state.pos.y = 64; sit.surface = true; return true } }
      : undefined,
    globals: {
      testState: state,
      testSit: sit,
      climbed: () => { climbedToSurface = true; state.pos.y = 64; sit.surface = true },
      chopped: () => { choppedLogs = true; state.inventory.oak_log = 4 }
    }
  })
  const kit = await ctx.module.exports.ensurePreNetherKit()
  assert.equal(climbedToSurface, true, 'must climb from y=24 upper cave at dawn when missing crafting_table/wood')
  assert.equal(choppedLogs, true, 'must chop logs on surface before entering Nether')
  assert.equal(kit.table, true, 'must craft crafting_table before entering Nether')
})

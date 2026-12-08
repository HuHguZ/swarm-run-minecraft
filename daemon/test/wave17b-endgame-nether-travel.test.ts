'use strict'
// Wave 17B Endgame P0: Nether 8:1 route choice, progress/interrupt-safe shNetherTries,
// soft pickaxe top-up, multi-leg detour tunnel, OW boat crossing, and near-target portal build.
import test = require('node:test')
import assert = require('node:assert/strict')
import { Vec3 } from 'vec3'
import { shRouteChoice } from '../campaign/endgame'
import { DEFAULTS } from '../src/speedrun-defaults'
import * as travelMod from '../src/travel'

test('W17B-N1: speedrun-defaults enables ND_OW_DEEP_SHAFT=1 (overworld-dev #40)', () => {
  assert.equal(DEFAULTS.ND_OW_DEEP_SHAFT, '1')
})

test('W17B-N2: shRouteChoice picks Nether 8:1 when 10 obsidian + igniter + far stronghold, walk otherwise', () => {
  const base = {
    pos: { x: 0, z: 0 },
    stronghold: { x: 1400, z: 400 },
    portal: { x: 12, z: -8 },
    dimension: 'overworld',
    obsidian: 10,
    hasDiamondPick: false,
    hasIgniter: true,
    hasBoat: true,
    shNether: true,
    canLinkNow: true
  }
  const c1 = shRouteChoice(base)
  assert.equal(c1.route, 'nether')
  assert.equal(c1.reason, 'cheaper_8to1')
  const w106 = { ...base, pos: { x: 106, z: 95 }, portal: { x: 76, z: 65 }, stronghold: { x: 320, z: 1344 }, obsidian: 14 }
  assert.equal(shRouteChoice({ ...w106, pickSwings: 65 }).route, 'walk')
  assert.equal(shRouteChoice({ ...w106, pickSwings: 400 }).route, 'nether')
  const stranded = { ...w106, pos: { x: 52, z: 97 }, dimension: 'the_nether', pickSwings: 0 }
  assert.equal(shRouteChoice(stranded).reason, 'surface_cheaper')
  assert.equal(shRouteChoice({ ...stranded, pickSwings: 200 }).reason, 'in_nether')
  assert.ok(c1.netherS < c1.walkS * 0.85, `expected netherS (${c1.netherS}) < 0.85 * walkS (${c1.walkS})`)

  // Close stronghold (<= 500 blocks): walk directly
  const cClose = shRouteChoice({ ...base, stronghold: { x: 320, z: 200 } })
  assert.equal(cClose.route, 'walk')
  assert.equal(cClose.reason, 'close_enough')

  // No obsidian and no diamond pickaxe: walk with boat
  const cNoObs = shRouteChoice({ ...base, obsidian: 4, hasDiamondPick: false })
  assert.equal(cNoObs.route, 'walk')
  assert.equal(cNoObs.reason, 'no_link_kit')

  // Diamond pickaxe without obsidian can still take arrival frame when very far
  const cDia = shRouteChoice({ ...base, obsidian: 0, hasDiamondPick: true, stronghold: { x: 1800, z: 0 } })
  assert.equal(cDia.route, 'nether')

  // No igniter: cannot light exit frame
  const cNoLighter = shRouteChoice({ ...base, hasIgniter: false })
  assert.equal(cNoLighter.route, 'walk')

  // Explicitly disabled ND_SH_NETHER=0
  const cOff = shRouteChoice({ ...base, shNether: false })
  assert.equal(cOff.route, 'walk')
})

test('W17B-N3: viaNetherTo does not burn shNetherTries on tactical interrupt or real progress toward N (w17a-l2-end s3)', async () => {
  const st = require('../campaign/state')
  const obs = require('../campaign/observe')
  const actMod = require('../campaign/act')
  const travMod = require('../campaign/travel')
  const endgame = require('../campaign/endgame')

  const origState = { ...st.state }
  const origSit = { ...st.sit }
  const origKnown = { ...st.known }
  const origDied = st.died
  const origInterrupted = st.strategyInterrupted
  const origRefresh = obs.refresh
  const origSense = obs.sense
  const origReadMem = obs.readMemory
  const origAct = actMod.act
  const origGoToward = travMod.goToward

  try {
    endgame.resetEndgameState()
    st.setDied(false)
    Object.assign(st.state, {
      dimension: 'the_nether',
      health: 20,
      food: 20,
      pos: { x: 7, y: 64, z: 9 },
      inventory: { obsidian: 10, flint_and_steel: 1, stone_pickaxe: 2, cobblestone: 64, stick: 8, crafting_table: 1 }
    })
    Object.assign(st.sit, { foes: 0, pickLeft: 400, inWater: false, surface: false })
    st.known.stronghold = { x: -1296, z: -624, refined: true, p: 1 }

    obs.refresh = async () => {}
    obs.sense = async () => {}
    obs.readMemory = async () => {}
    actMod.act = async () => ({ status: 'done', detail: {} })

    // Attempt 1: makes 106 blocks of progress toward (-162, -78), then gets interrupted by tactical!
    travMod.goToward = async () => {
      st.state.pos = { x: -98, y: 63, z: -4 }
      st.setStrategyInterrupted(true)
      return false
    }
    const r1 = await endgame.viaNetherTo({ x: -1296, z: -624 }, 'try1')
    assert.equal(r1, false)
    assert.equal(endgame.canLink(), true, 'progress + tactical interrupt must keep canLink() true')

    // Attempt 2 & 3: interrupted at (-99, 63, -4) with <12 bl progress — 2 interrupts must NOT poison canLink()!
    travMod.goToward = async () => {
      st.state.pos = { x: -99, y: 63, z: -4 }
      st.setStrategyInterrupted(true)
      return false
    }
    await endgame.viaNetherTo({ x: -1296, z: -624 }, 'try2')
    assert.equal(endgame.canLink(), true, 'first zero-progress tactical interrupt keeps canLink() true')
    await endgame.viaNetherTo({ x: -1296, z: -624 }, 'try3')
    assert.equal(endgame.canLink(), true, 'second zero-progress tactical interrupt keeps canLink() true')

    // Genuine non-interrupted stalls (0 progress, no interrupt) still cap at 2 stalls (r6-exit-resume contract)
    st.setStrategyInterrupted(false)
    travMod.goToward = async () => false
    await endgame.viaNetherTo({ x: -1296, z: -624 }, 'stall1')
    assert.equal(endgame.canLink(), true, 'one real stall still allows retry')
    await endgame.viaNetherTo({ x: -1296, z: -624 }, 'stall2')
    assert.equal(endgame.canLink(), false, 'two real zero-progress stalls cap canLink()')
  } finally {
    endgame.resetEndgameState()
    st.setDied(origDied)
    st.setStrategyInterrupted(origInterrupted)
    Object.assign(st.state, origState)
    Object.assign(st.sit, origSit)
    Object.assign(st.known, origKnown)
    obs.refresh = origRefresh
    obs.sense = origSense
    obs.readMemory = origReadMem
    actMod.act = origAct
    travMod.goToward = origGoToward
  }
})

test('W17B-N4: viaNetherTo tops up stone pickaxes and tries sideways detour tunnel when straight leg stalls >64 bl.', async () => {
  const st = require('../campaign/state')
  const obs = require('../campaign/observe')
  const actMod = require('../campaign/act')
  const travMod = require('../campaign/travel')
  const endgame = require('../campaign/endgame')

  const origState = { ...st.state }
  const origSit = { ...st.sit }
  const origKnown = { ...st.known }
  const origRefresh = obs.refresh
  const origSense = obs.sense
  const origReadMem = obs.readMemory
  const origAct = actMod.act
  const origGoToward = travMod.goToward

  const calls: Array<{ method: string; params: any }> = []
  try {
    endgame.resetEndgameState()
    st.setDied(false)
    st.setStrategyInterrupted(false)
    Object.assign(st.state, {
      dimension: 'the_nether',
      health: 20,
      food: 20,
      pos: { x: 0, y: 70, z: 0 },
      inventory: { obsidian: 10, flint_and_steel: 1, stone_pickaxe: 1, cobblestone: 32, stick: 6, crafting_table: 1 }
    })
    Object.assign(st.sit, { foes: 0, pickLeft: 90, inWater: false, surface: false })
    st.known.stronghold = { x: 1280, z: 0, refined: true, p: 1 }

    obs.refresh = async () => {}
    obs.sense = async () => {}
    obs.readMemory = async () => {}
    travMod.goToward = async () => false // straight leg stalls at 160 bl.
    actMod.act = async (method: string, params: any) => {
      calls.push({ method, params })
      if (method === 'craft' && params.item === 'stone_pickaxe') {
        st.state.inventory.stone_pickaxe = (st.state.inventory.stone_pickaxe || 0) + 1
        st.state.inventory.cobblestone -= 3
        st.state.inventory.stick -= 2
        st.sit.pickLeft += 131
        return { status: 'done', detail: {} }
      }
      if (method === 'nether_tunnel') {
        // Detour tunnel advances 50 blocks toward (160, 0)
        st.state.pos = { x: st.state.pos.x + 80, y: 70, z: params.z }
        return { status: 'done', detail: { ok: true } }
      }
      if (method === 'stronghold' && params.mode === 'travel') {
        st.state.dimension = 'overworld'
        st.state.pos = { x: 1200, y: 65, z: 20 }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }

    const ok = await endgame.viaNetherTo({ x: 1280, z: 0 }, 'detour-test')
    assert.equal(ok, true, 'must reach Overworld near stronghold via detour tunnel + travel')
    assert.ok(calls.some(c => c.method === 'craft' && c.params.item === 'stone_pickaxe'), 'must top up stone pickaxe before/during tunnel')
    const tunnels = calls.filter(c => c.method === 'nether_tunnel')
    assert.ok(tunnels.length >= 1, 'must invoke sideways detour nether_tunnel when goToward stalls at >64 bl.')
    assert.notEqual(tunnels[0].params.z, 0, 'first detour waypoint must offset perpendicularly off z=0')
  } finally {
    endgame.resetEndgameState()
    Object.assign(st.state, origState)
    Object.assign(st.sit, origSit)
    Object.assign(st.known, origKnown)
    obs.refresh = origRefresh
    obs.sense = origSense
    obs.readMemory = origReadMem
    actMod.act = origAct
    travMod.goToward = origGoToward
  }
})

test('W17B-N5: src/travel.ts falls back to local buildHere when link fails within 32 Nether blocks of N', async () => {
  const nether = require('../src/nether')
  const keys = ['findLitPortal', 'portal', 'enter', 'doorways', 'clearStand'] as const
  const origDesc = new Map(keys.map(k => [k, Object.getOwnPropertyDescriptor(nether, k)]))
  const setProp = (k: string, val: any) => Object.defineProperty(nether, k, { value: val, configurable: true, enumerable: true, writable: true })

  const modes: string[] = []
  try {
    let dim = 'the_nether'
    const bot: any = {
      entity: { position: new Vec3(140, 80, 0) }, // 20 bl. from N=(160,0) (>12, <=32!)
      game: { get dimension () { return dim } },
      inventory: { items: () => [{ name: 'obsidian', count: 10 }, { name: 'flint_and_steel', count: 1 }] },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
      pathfinder: { movements: { blocksCantBreak: new Set() } }
    }
    const session: any = { bot, mcData: { blocksByName: { obsidian: { id: 1 }, crying_obsidian: { id: 2 } } }, journal: { state: { places: {} } } }
    const ctl: any = { aborted: false }

    setProp('findLitPortal', () => null)
    setProp('doorways', () => [])
    setProp('clearStand', () => true)
    setProp('portal', async (_s: any, _c: any, opts: any) => {
      modes.push(opts.mode)
      if (opts.mode === 'link') return { lit: false, portalBlocks: 0, stopped: 'pathfinder не нашёл путь через лаву' }
      if (opts.mode === 'build') return { lit: true, portalBlocks: 6 }
      return {}
    })
    setProp('enter', async () => {
      dim = 'overworld'
      bot.entity.position = new Vec3(1220, 65, 0)
      return { went: true }
    })

    const r = await travelMod.travel(session, ctl, { x: 1280, z: 0, go: false, timeoutSeconds: 60 })
    assert.deepEqual(modes, ['link', 'build'], 'must fall back to buildHere when link fails within 32 bl. of N')
    assert.equal(r.world, 'overworld')
  } finally {
    for (const k of keys) {
      const d = origDesc.get(k)
      if (d) Object.defineProperty(nether, k, d)
    }
  }
})

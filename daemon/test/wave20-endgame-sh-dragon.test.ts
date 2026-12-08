'use strict'
// Wave 20 Endgame: buried End platform escape (k<=18, 0-pickaxe hand-dig timeout, burrowTo dig-up-first,
// dfCenter re-approach & full crystal budget), 0-pickaxe caged crystal skip, mode:full swordPerchBreath,
// stronghold roomExplore persistence (usedLures + frontier) & full-stride hallway picking, ensureEndPickaxe.
import test = require('node:test')
import assert = require('node:assert/strict')
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import { digUpThrough, hasEndCeiling, build, PHASE } from '../src/dragon/dig-down-to'
import { burrowTo } from '../src/dragon/bridge-to-island'
import { openCage, destroyCrystals } from '../src/dragon/pillar-run/crystals'
import { fightSurvive, fightFlying } from '../src/dragon/pillar-run/fight-steps'
import { openExplore } from '../src/endportal/room-state'
import { roomPick } from '../src/endportal/room-steps'

function makeEndBlockMap (blocks: Map<string, string>) {
  const key = (v: Vec3) => `${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`
  return {
    get (v: Vec3) {
      const k = key(v)
      const name = blocks.get(k) || 'air'
      return {
        name,
        position: v.floored(),
        boundingBox: name === 'air' ? 'empty' : 'block'
      }
    },
    set (x: number, y: number, z: number, name: string) {
      blocks.set(`${x},${y},${z}`, name)
    }
  }
}

test('W20-E1: digUpThrough detects deep End ceiling (k=12) on platform and hand-digs with >=15s timeout at 0 pickaxes', async () => {
  const blocks = new Map<string, string>()
  const world = makeEndBlockMap(blocks)
  // Obsidian platform at y=48 around (100,48,0)
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) world.set(100 + dx, 48, dz, 'obsidian')
  }
  // Island end_stone slab starting at y=60 (k=11 above feet y=49 -> beyond old k<=7 limit!) up to y=62
  for (let y = 60; y <= 62; y++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) world.set(100 + dx, y, dz, 'end_stone')
    }
  }
  const digTimeouts: number[] = []
  const origWithTimeout = build.withTimeout
  const origTowerUp = build.towerUp
  const pos = new Vec3(100.5, 49, 0.5)
  const bot: any = {
    entity: { position: pos, onGround: true, yaw: 0, pitch: 0 },
    entities: {},
    inventory: {
      items: () => [{ name: 'cobblestone', count: 64 }],
      slots: []
    },
    blockAt: (v: Vec3) => world.get(v),
    equip: async () => {},
    dig: async (b: any) => { world.set(b.position.x, b.position.y, b.position.z, 'air') },
    stopDigging: () => {},
    setControlState: () => {},
    clearControlStates: () => {}
  }
  build.withTimeout = async (p: Promise<any>, ms: number) => {
    digTimeouts.push(ms)
    return await p
  }
  build.towerUp = async (b: any) => {
    const f = b.entity.position.floored()
    world.set(f.x, f.y, f.z, 'cobblestone')
    b.entity.position = b.entity.position.offset(0, 1, 0)
    return { ok: true, placed: 1 }
  }
  try {
    // Platform mode (anywhere: false) must detect ceiling at k=11 (y=60) and climb out to y=63!
    const res = await digUpThrough({ bot }, { aborted: false }, 24, { anywhere: false })
    assert.equal(res.ok, true, `expected digUpThrough ok, got ${JSON.stringify(res)}`)
    assert.ok(res.dug >= 3, `expected >= 3 end_stone blocks dug, got ${res.dug}`)
    assert.ok(res.up >= 14, `expected climb to surface y=63, got up=${res.up}`)
    assert.ok(digTimeouts.length >= 3 && digTimeouts.every(ms => ms >= 15000),
      `expected >=15000ms hand-dig timeout at 0 pickaxes, got ${JSON.stringify(digTimeouts)}`)
  } finally {
    build.withTimeout = origWithTimeout
    build.towerUp = origTowerUp
  }
})

test('W20-E2: digUpThrough adapts timeout mid-shaft when pickaxe breaks', async () => {
  const blocks = new Map<string, string>()
  const world = makeEndBlockMap(blocks)
  world.set(92, 48, 0, 'end_stone')
  // Ceiling at y=51..52 with side end_stone at y=52
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      world.set(92 + dx, 51, dz, 'end_stone')
      world.set(92 + dx, 52, dz, 'end_stone')
    }
  }
  const invItems: any[] = [{ name: 'stone_pickaxe', count: 1 }, { name: 'cobblestone', count: 32 }]
  const digTimeouts: number[] = []
  const origWithTimeout = build.withTimeout
  const origTowerUp = build.towerUp
  const bot: any = {
    entity: { position: new Vec3(92.5, 49, 0.5), onGround: true, yaw: 0, pitch: 0 },
    entities: {},
    inventory: { items: () => invItems, slots: [] },
    blockAt: (v: Vec3) => world.get(v),
    equip: async () => {},
    dig: async (b: any) => {
      world.set(b.position.x, b.position.y, b.position.z, 'air')
      // Simulate pickaxe breaking on the first dug block!
      if (invItems[0]?.name === 'stone_pickaxe') invItems.shift()
    },
    stopDigging: () => {},
    setControlState: () => {},
    clearControlStates: () => {}
  }
  build.withTimeout = async (p: Promise<any>, ms: number) => {
    digTimeouts.push(ms)
    return await p
  }
  build.towerUp = async (b: any) => {
    const f = b.entity.position.floored()
    world.set(f.x, f.y, f.z, 'cobblestone')
    b.entity.position = b.entity.position.offset(0, 1, 0)
    return { ok: true, placed: 1 }
  }
  try {
    assert.equal(hasEndCeiling(bot), true)
    const res = await digUpThrough({ bot }, { aborted: false }, 12, { anywhere: true })
    assert.equal(res.ok, true, `expected escape after pickaxe broke, got ${JSON.stringify(res)}`)
    assert.ok(digTimeouts.length >= 2)
    assert.ok(digTimeouts[0] <= 6000, `first dig with pickaxe should use fast timeout, got ${digTimeouts[0]}`)
    assert.ok(digTimeouts[1] >= 15000, `second dig after pickaxe broke should use >=15s hand timeout, got ${digTimeouts[1]}`)
  } finally {
    build.withTimeout = origWithTimeout
    build.towerUp = origTowerUp
  }
})

test('W20-E3: burrowTo escapes vertically under End ceiling first instead of horizontal burrowing', async () => {
  const blocks = new Map<string, string>()
  const world = makeEndBlockMap(blocks)
  world.set(92, 48, 0, 'end_stone')
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) world.set(92 + dx, 51, dz, 'end_stone')
  }
  const origWithTimeout = build.withTimeout
  const origTowerUp = build.towerUp
  const bot: any = {
    entity: { position: new Vec3(92.5, 49, 0.5), onGround: true, yaw: 0, pitch: 0 },
    entities: {},
    inventory: { items: () => [{ name: 'cobblestone', count: 32 }], slots: [] },
    blockAt: (v: Vec3) => world.get(v),
    equip: async () => {},
    dig: async (b: any) => { world.set(b.position.x, b.position.y, b.position.z, 'air') },
    stopDigging: () => {},
    setControlState: () => {},
    clearControlStates: () => {}
  }
  build.withTimeout = async (p: Promise<any>) => await p
  build.towerUp = async (b: any) => {
    const f = b.entity.position.floored()
    world.set(f.x, f.y, f.z, 'cobblestone')
    b.entity.position = b.entity.position.offset(0, 1, 0)
    return { ok: true, placed: 1 }
  }
  try {
    // Target near current XZ so walkTo isn't needed after digUpThrough (steps=0 prevents horizontal burrow)
    const out = await burrowTo({ bot }, { aborted: false }, new Vec3(92.5, 52, 0.5), { near: 5, steps: 0 })
    assert.ok(out.up && out.up.ok, `expected burrowTo to call digUpThrough first, got ${JSON.stringify(out)}`)
    assert.equal(out.steps, 0)
    assert.ok(bot.entity.position.y >= 52, `expected bot on surface y>=52, got ${bot.entity.position.y}`)
  } finally {
    build.withTimeout = origWithTimeout
    build.towerUp = origTowerUp
  }
})

test('W20-E4: openCage & destroyCrystals skip caged crystals cleanly when 0 pickaxes; fightSurvive swordPerchBreath works in mode:full', async () => {
  const botNoPick: any = {
    entity: { position: new Vec3(10, 62, 0), onGround: true, yaw: 0, pitch: 0 },
    health: 20,
    food: 20,
    entities: {
      501: { id: 501, name: 'end_crystal', position: new Vec3(30, 82, 0), isValid: true }
    },
    inventory: {
      items: () => [{ name: 'bow', count: 1 }, { name: 'arrow', count: 12 }, { name: 'water_bucket', count: 1 }],
      slots: new Array(45).fill(null)
    },
    blockAt: (v: Vec3) => {
      const x = Math.floor(v.x); const y = Math.floor(v.y); const z = Math.floor(v.z)
      // Bedrock under crystal + obsidian pillar + iron_bars cage
      if (x === 30 && y === 81 && z === 0) return { name: 'bedrock', position: v.floored(), boundingBox: 'block' }
      if (Math.abs(x - 30) <= 1 && Math.abs(z) <= 1 && y >= 60 && y <= 80) return { name: 'obsidian', position: v.floored(), boundingBox: 'block' }
      if (Math.abs(x - 30) === 2 && Math.abs(z) <= 2 && y >= 81 && y <= 84) return { name: 'iron_bars', position: v.floored(), boundingBox: 'block' }
      if (y === 61) return { name: 'end_stone', position: v.floored(), boundingBox: 'block' }
      return { name: 'air', position: v.floored(), boundingBox: 'empty' }
    },
    equip: async () => {},
    setControlState: () => {},
    clearControlStates: () => {}
  }
  const cageRes = await openCage({ bot: botNoPick }, { aborted: false }, { id: 501, cx: 30, cz: 0, top: 81, pos: new Vec3(30, 82, 0), bars: 4 }, { crystals: { notes: [] } }, { crystals: 0 })
  assert.equal(cageRes.ok, false)
  assert.match(String(cageRes.why), /нет кирки/)

  const rep: any = { crystals: { notes: [], seen: 0, destroyed: 0, left: 0 } }
  await destroyCrystals({ bot: botNoPick }, { aborted: false }, rep, { crystals: 0, dodges: {} }, { deadline: Date.now() + 5000 })
  assert.ok(rep.crystals.notes.some((n: string) => /без кирки клетки не открыть/.test(n)),
    `expected no-pickaxe cage skip note, got ${JSON.stringify(rep.crystals.notes)}`)
  assert.ok(Array.isArray(rep.crystals.stuck) && rep.crystals.stuck.length === 1 && rep.crystals.stuck[0].caged === true)

  // fightSurvive: in mode:full (ctl.bedsOnly === false), 0 beds, SITTING (ROARING), hp >= 14,
  // 'будет облако огня' MUST NOT trigger evade (swordPerchBreath allows perchAttack to mount pedestal).
  const botFull: any = {
    entity: { position: new Vec3(3.5, 62, 0.5), onGround: true, yaw: 0, pitch: 0 },
    health: 20,
    food: 20,
    entities: {},
    inventory: { items: () => [{ name: 'stone_sword', count: 1 }], slots: new Array(45).fill(null) },
    blockAt: (v: Vec3) => ({ name: Math.floor(v.y) <= 61 ? 'end_stone' : 'air', position: v.floored(), boundingBox: Math.floor(v.y) <= 61 ? 'block' : 'empty' }),
    setControlState: () => {},
    clearControlStates: () => {}
  }
  const fx: any = {
    session: { bot: botFull },
    bot: botFull,
    ctl: { aborted: false, bedsOnly: false, beds: false },
    rep: {},
    stats: { dodges: {} },
    st: null,
    crystalRetry: 0,
    lastShot: Date.now(),
    deadline: Date.now() + 60000,
    d: { id: 1, position: new Vec3(0, 64, 0), yaw: 0, metadata: [] },
    track: {}
  }
  const turn = await fightSurvive(fx, {
    ph: PHASE.ROARING,
    ctx: { clouds: [], fireballs: [], parts: null, breath: { pos: new Vec3(3.5, 62, 0.5), r: 5 } }
  } as any)
  assert.equal(turn, undefined, 'expected swordPerchBreath to suppress evade in mode:full (bedsOnly=false)')
  assert.equal(fx.stats.dodges['будет облако огня'], undefined)

  // fightFlying: when only caged crystal remains and bot has no pickaxe, crystalRetry MUST NOT fire.
  const fxFly: any = {
    ...fx,
    session: { bot: botNoPick },
    bot: botNoPick,
    crystalRetry: 0,
    d: { id: 1, position: new Vec3(0, 80, 0), yaw: 0, metadata: [] },
    lastShot: Date.now()
  }
  const botNoPickLook = botNoPick
  botNoPickLook.lookAt = async () => {}
  botNoPickLook.look = async () => {}
  const prevRetry = fxFly.stats.crystalRetry || 0
  await fightFlying(fxFly, {
    ph: PHASE.HOLDING,
    parts: { bodyC: new Vec3(0, 80, 0) },
    me: new Vec3(11, 62, 0),
    window: false,
    perched: false
  } as any)
  assert.equal(fxFly.stats.crystalRetry || 0, prevRetry, 'crystalRetry must not trigger for caged crystals without pickaxe')
})

test('W20-E5: openExplore persists usedLures and frontier across stronghold room calls and prunes visited/failed cells', () => {
  const session: any = {
    bot: { entity: { position: new Vec3(10, 20, 10) } },
    journal: { state: { places: { stronghold: { x: 0, y: 20, z: 0 } } } }
  }
  const rx1: any = { session, ctl: { onAbort: [] }, bot: session.bot }
  openExplore(rx1)
  rx1.ctl.onAbort.forEach((fn: any) => fn())
  const deadLure = new Vec3(30, 20, 30)
  const keepCell = new Vec3(40, 20, 0)
  const visitedCell = new Vec3(11, 20, 10)
  const failedCell = new Vec3(50, 20, 0)
  rx1.usedLures.push(deadLure)
  rx1.visited.push(new Vec3(10, 20, 10))
  rx1.failed.add('50,20,0')
  rx1.frontier.set('40,20,0', keepCell)
  rx1.frontier.set('11,20,10', visitedCell)
  rx1.frontier.set('50,20,0', failedCell)

  // Second call to stronghold mode=room (e.g. after TACTICAL interrupt)
  const rx2: any = { session, ctl: { onAbort: [] }, bot: session.bot }
  openExplore(rx2)
  rx2.ctl.onAbort.forEach((fn: any) => fn())

  assert.equal(rx2.usedLures.length, 1, 'usedLures must persist across room calls')
  assert.equal(rx2.usedLures[0].x, 30)
  assert.equal(rx2.frontier.has('40,20,0'), true, 'unvisited frontier cell must persist')
  assert.equal(rx2.frontier.has('11,20,10'), false, 'visited frontier cell must be pruned')
  assert.equal(rx2.frontier.has('50,20,0'), false, 'failed frontier cell must be pruned')
})

test('W20-E6: roomPick takes full 16-block corridor stride instead of 4-block hops when lure is null', async () => {
  const me = new Vec3(10, 20, 0)
  const origin = new Vec3(0, 20, 0)
  const nearStep = new Vec3(14, 20, 0) // 4 bl ahead
  const farStep = new Vec3(26, 20, 0)  // 16 bl ahead down same corridor
  const frontier = new Map<string, Vec3>([
    ['14,20,0', nearStep],
    ['26,20,0', farStep]
  ])
  const bot: any = {
    entity: { position: me },
    blockAt: () => ({ name: 'stone_bricks' })
  }
  const rx: any = {
    session: {},
    ctl: { aborted: false },
    bot,
    deadline: Date.now() + 60000,
    visited: [],
    frontier,
    known: new Map(),
    failed: new Set(),
    legs: [],
    origin,
    lure: null
  }
  const tick: any = {
    nodes: [{ pos: nearStep, d: 4 }, { pos: farStep, d: 16 }],
    fresh: [{ pos: nearStep, d: 4 }, { pos: farStep, d: 16 }],
    me
  }
  await roomPick(rx, tick)
  assert.equal(tick.next.x, 26, `expected 16-block hallway stride (x=26), got x=${tick.next?.x}`)

  // Branch back toward origin at equal distance must still beat going further away from origin
  const meFar = new Vec3(30, 20, 0)
  const towardOrigin = new Vec3(16, 20, 0)
  const awayOrigin = new Vec3(44, 20, 0)
  const rxBack: any = {
    ...rx,
    frontier: new Map<string, Vec3>([['16,20,0', towardOrigin], ['44,20,0', awayOrigin]])
  }
  const tickBack: any = {
    nodes: [{ pos: towardOrigin, d: 14 }, { pos: awayOrigin, d: 14 }],
    fresh: [{ pos: towardOrigin, d: 14 }, { pos: awayOrigin, d: 14 }],
    me: meFar
  }
  await roomPick(rxBack, tickBack)
  assert.equal(tickBack.next.x, 16, `expected branch toward origin (x=16) to beat away (x=44), got x=${tickBack.next?.x}`)
})

test('W20-E7: route.ts and stages/end.ts invariants (k<=18, approachAfterUp, full crystal budget, ensureEndPickaxe, no const progressed)', () => {
  const routeSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/dragon/route.ts'), 'utf8')
  assert.match(routeSrc, /for \(let k = 2; k <= 18 && !ceil; k\+\+\)/, 'digUpFirst must scan k<=18')
  assert.match(routeSrc, /approachAfterUp = await dfToCenter\(df\)/, 'dfCenter must re-run dfToCenter after digUpSurface when far from center')
  assert.match(routeSrc, /crysDeadline = df\.mode === 'full'/, 'mode:full must cap destroyCrystals deadline')

  const endStageSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/end.ts'), 'utf8')
  const calls = endStageSrc.match(/await ensureEndPickaxe\(100\)/g) || []
  assert.equal(calls.length, 3, `expected ensureEndPickaxe(100) before all 3 portal entry points, got ${calls.length}`)
  assert.equal(/const progressed\s*=/.test(endStageSrc), false, 'stages/end.ts must not introduce const progressed =')

  const { ENDGAME } = require('../src/speedrun-defaults')
  assert.equal(ENDGAME.ND_END_NIGHT, '1', 'speedrun-defaults ENDGAME must enable ND_END_NIGHT=1 so nightHold does not pull bot out of stronghold')
})

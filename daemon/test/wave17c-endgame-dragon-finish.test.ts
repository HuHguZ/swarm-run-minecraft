'use strict'
// Wave 17C Endgame:
// 1. Stronghold fillFrames chunk-corner scan (11/12 -> 12/12) + auto-approach when 3..11 frames seen.
// 2. Dragon fightBedsOnly caged-crystal clear after beds spent (hp > 45) + arrow reserve + skip cages on low HP (<= 45).
// 3. Dragon perchAttack melee finish 41 HP -> 0 HP (no pointless jump, no 3.0..3.4 dead-zone, lethal bypass of 44-dmg cap, blind lift=0).
// 4. Dragon bedsGo crater Y-recovery instead of premature 'не на месте'.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as gameClock from '../src/game-clock'
import * as framesMod from '../src/endportal/frames'
import * as crystalsMod from '../src/dragon/pillar-run/crystals'
import * as walkMod from '../src/dragon/pillar-run/walk'
import { fightBedsOnly } from '../src/dragon/pillar-run/fight-beds'
import { perchAttack } from '../src/dragon/pillar-run/perch'
import { bedsGo } from '../src/dragon/pillar-run/beds-act'
import { meleeSpot } from '../src/dragon/pillar-plan'
import { sitState } from '../src/dragon/pillar-run/sight-zones'
import * as digDown from '../src/dragon/dig-down-to'
import * as stationPlan from '../src/dragon/station-plan'

function makeRingBlocks (cx: number, cy: number, cz: number, eyeSet = new Set<string>()) {
  const frames: { pos: Vec3, facing: string, eye: boolean }[] = []
  // 12 frames forming the 5x5 vanilla End Portal ring around (cx, cy, cz)
  for (let d = -1; d <= 1; d++) {
    frames.push({ pos: new Vec3(cx + d, cy, cz - 2), facing: 'south', eye: eyeSet.has(`${cx + d},${cz - 2}`) })
    frames.push({ pos: new Vec3(cx + d, cy, cz + 2), facing: 'north', eye: eyeSet.has(`${cx + d},${cz + 2}`) })
    frames.push({ pos: new Vec3(cx - 2, cy, cz + d), facing: 'east', eye: eyeSet.has(`${cx - 2},${cz + d}`) })
    frames.push({ pos: new Vec3(cx + 2, cy, cz + d), facing: 'west', eye: eyeSet.has(`${cx + 2},${cz + d}`) })
  }
  return frames
}

test('W17C-1A: scanPortalBlocks finds all 12 frames across chunk corner even when findBlocks misses diagonal chunk', () => {
  // Exact slot-4 portal coordinates (-81, 45, 1441) straddling chunks (-6/-5, 89/90)
  const cx = -81; const cy = 45; const cz = 1441
  const ring = makeRingBlocks(cx, cy, cz)
  const map = new Map<string, any>()
  for (const f of ring) {
    map.set(`${f.pos.x},${f.pos.y},${f.pos.z}`, {
      name: 'end_portal_frame',
      type: 120,
      position: f.pos,
      boundingBox: 'block',
      getProperties: () => ({ eye: String(f.eye), facing: f.facing })
    })
  }
  // Simulate mineflayer OctahedronIterator L1<=1 bug: drops frames in diagonal chunk (-6, 89)
  const bot: any = {
    findBlocks: () => ring.filter(f => !(Math.floor(f.pos.x / 16) === -6 && Math.floor(f.pos.z / 16) === 89)).map(f => f.pos),
    blockAt: (p: Vec3) => map.get(`${p.x},${p.y},${p.z}`) || { name: 'air', type: 0, boundingBox: 'empty', position: p }
  }
  // Verify the simulated mineflayer bug actually drops >=1 frame
  assert.ok(bot.findBlocks().length < 12, 'fixture should reproduce diagonal chunk omission (<12)')
  const anchor = new Vec3(-79, 45, 1441)
  const sight = require('../src/sight')
  const original = sight.seesBlock
  try {
    sight.seesBlock = () => true
    assert.equal(framesMod.scanPortalBlocks(bot, 120, 'end_portal_frame', anchor, 12).length, 12)
    sight.seesBlock = (_bot, block) => !block.position.equals(ring[0].pos)
    assert.equal(framesMod.scanPortalBlocks(bot, 120, 'end_portal_frame', anchor, 12).length, 11)
  } finally { sight.seesBlock = original }

  // estimateRingCenter must recover exact center from 11 frames and from 3 frames on one edge
  const partial11 = ring.slice(0, 11)
  const c11 = framesMod.estimateRingCenter(partial11)
  assert.deepEqual([c11.x, c11.y, c11.z], [cx, cy, cz])
  const partial3 = ring.slice(0, 3)
  const c3 = framesMod.estimateRingCenter(partial3)
  assert.deepEqual([c3.x, c3.y, c3.z], [cx, cy, cz])
})

test('W17C-1B: fillFrames auto-steps toward ring center when only 11/12 frames initially visible and lights portal', async () => {
  const cx = 0; const cy = 45; const cz = 0
  // 11 frames already have eyes, 1 frame at (-2, 45, -1) is empty AND initially hidden until bot walks closer
  const preEyes = new Set<string>()
  const ring = makeRingBlocks(cx, cy, cz)
  for (let i = 0; i < ring.length - 1; i++) {
    ring[i].eye = true
    preEyes.add(`${ring[i].pos.x},${ring[i].pos.z}`)
  }
  const hiddenFrame = ring[ring.length - 1]
  hiddenFrame.eye = false
  let approached = false
  let litPortal = false
  let eyeCount = 3

  const frameMap = new Map<string, any>()
  for (const f of ring) {
    frameMap.set(`${f.pos.x},${f.pos.y},${f.pos.z}`, {
      name: 'end_portal_frame',
      type: 120,
      position: f.pos,
      boundingBox: 'block',
      getProperties: () => ({ eye: String(f.eye), facing: f.facing })
    })
  }
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(6.5, 45, 0.5), yaw: 0, pitch: 0, onGround: true, isInLava: false },
    health: 20,
    food: 20,
    game: { dimension: 'minecraft:overworld' },
    entities: {},
    registry: { blocksByName: { end_portal_frame: { id: 120 }, end_portal: { id: 119 }, spawner: { id: 52 }, stone_brick_stairs: { id: 109 } } },
    inventory: {
      items: () => (eyeCount > 0 ? [{ name: 'ender_eye', count: eyeCount, slot: 36 }] : []),
      slots: []
    },
    world: { raycast: () => null },
    pathfinder: {
      goto: async (goal: any) => {
        // Move bot to the requested ring-perimeter spot -> now 12th frame is loaded/visible
        const tx = goal.x ?? (cx + 3)
        const ty = goal.y ?? cy
        const tz = goal.z ?? cz
        bot.entity.position = new Vec3(tx + 0.5, ty, tz + 0.5)
        approached = true
      },
      setGoal: () => {}
    },
    lookAt: async () => {},
    equip: async () => {},
    setControlState: () => {},
    _genericPlace: async (block: any) => {
      const f = ring.find(r => r.pos.equals(block.position))
      if (f && !f.eye) {
        f.eye = true
        eyeCount--
        if (ring.every(r => r.eye)) litPortal = true
      }
    },
    findBlocks: ({ matching }: any) => {
      const ids = Array.isArray(matching) ? matching : [matching]
      if (ids.includes(120)) {
        return ring.filter(f => approached || f !== hiddenFrame).map(f => f.pos)
      }
      if (ids.includes(119) && litPortal) {
        const out: Vec3[] = []
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) out.push(new Vec3(cx + dx, cy, cz + dz))
        return out
      }
      return []
    },
    blockAt: (p: Vec3) => {
      const fp = p.floored()
      if (litPortal && Math.abs(fp.x - cx) <= 1 && Math.abs(fp.z - cz) <= 1 && fp.y === cy) {
        return { name: 'end_portal', type: 119, boundingBox: 'empty', position: fp }
      }
      const fb = frameMap.get(`${fp.x},${fp.y},${fp.z}`)
      if (fb) {
        if (!approached && fp.equals(hiddenFrame.pos)) return { name: 'air', type: 0, boundingBox: 'empty', position: fp }
        return fb
      }
      // Lava under the 3x3 portal center; stone_bricks floor around perimeter
      if (fp.y === cy - 1 && Math.abs(fp.x - cx) <= 1 && Math.abs(fp.z - cz) <= 1) {
        return { name: 'lava', type: 10, boundingBox: 'empty', position: fp }
      }
      if (fp.y < cy) return { name: 'stone_bricks', type: 98, boundingBox: 'block', position: fp }
      return { name: 'air', type: 0, boundingBox: 'empty', position: fp }
    }
  })

  // Stub sight & pick so offline mock has clear LOS to frames
  const sightMod = require('../src/sight')
  const pickMod = require('../src/pick')
  const origSees = sightMod.seesBlock
  const origFace = pickMod.faceAim
  sightMod.seesBlock = () => true
  pickMod.faceAim = (_b: any, pos: Vec3) => pos.offset(0.5, 0.8125, 0.5)
  try {
    const session: any = {
      bot,
      mcData: bot.registry,
      journal: { state: { places: {} }, patch: (fn: any) => fn(session.journal.state), append: () => {} }
    }
    const ctl: any = { aborted: false, onAbort: [] }
    const res: any = await framesMod.fillFrames(session, ctl, { timeoutSeconds: 60 })
    assert.equal(approached, true, 'fillFrames must step closer to ring center when 11/12 frames visible')
    assert.equal(res.lit, true, `expected portal to light, got: ${JSON.stringify(res)}`)
    assert.equal(res.placed, 1, 'expected 1 missing eye placed')
  } finally {
    sightMod.seesBlock = origSees
    pickMod.faceAim = origFace
  }
})

test('W17C-2: fightBedsOnly breaks caged crystals after beds spent when hp > 45, and skips cages when hp <= 45', async () => {
  const origDestroy = crystalsMod.destroyCrystals
  const origRanged = stationPlan.rangedShot
  let destroyCalls = 0
  let rangedCalls = 0
  ;(crystalsMod as any).destroyCrystals = async () => { destroyCalls++ }
  ;(stationPlan as any).rangedShot = async () => { rangedCalls++; return true }

  const makeBot = (hp: number, arrows: number) => {
    const dragon = { id: 1, name: 'ender_dragon', position: new Vec3(0, 80, 20), yaw: 0, metadata: [0, hp] }
    const caged1 = { id: 2, name: 'end_crystal', position: new Vec3(42.5, 85, 0.5), isValid: true }
    const caged2 = { id: 3, name: 'end_crystal', position: new Vec3(-42.5, 85, 0.5), isValid: true }
    const bot: any = {
      entity: { id: 10, position: new Vec3(15.5, 61, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
      health: 20,
      food: 20,
      entities: { 1: dragon, 2: caged1, 3: caged2 },
      registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
      inventory: {
        items: () => [
          { name: 'iron_sword', count: 1 },
          { name: 'iron_pickaxe', count: 1 },
          { name: 'water_bucket', count: 1 },
          { name: 'bow', count: 1 },
          { name: 'arrow', count: arrows }
        ],
        slots: []
      },
      look: async () => {},
      blockAt: (p: Vec3) => {
        // Iron bars surrounding caged crystals at (±42, 85, 0)
        if (Math.abs(Math.abs(p.x) - 42) <= 2 && Math.abs(p.z) <= 2 && p.y >= 84 && p.y <= 87) {
          return { name: 'iron_bars', boundingBox: 'block', position: p.floored() }
        }
        if (Math.abs(Math.abs(p.x) - 42) <= 2 && Math.abs(p.z) <= 2 && p.y < 84) {
          return { name: 'obsidian', boundingBox: 'block', position: p.floored() }
        }
        return { name: p.y < 61 ? 'end_stone' : 'air', boundingBox: p.y < 61 ? 'block' : 'empty', position: p.floored() }
      }
    }
    return { bot, dragon }
  }

  try {
    // Case A: bedsSpent, dragon HP = 190 (> 45), 2 caged crystals, 6 arrows -> must NOT burn arrows on dragon, MUST call destroyCrystals
    {
      const { bot, dragon } = makeBot(190, 6)
      const ctl: any = { bedsOnly: true, aborted: false, stats: {} }
      const fx: any = { session: { bot }, ctl, rep: { dragon: {}, crystals: { notes: [] } }, stats: { arrows: 0 }, bot, track: { vel: () => new Vec3(0, 0, 0) }, d: dragon, lastShot: 0, deadline: gameClock.now() + 60000 }
      const t: any = { ph: 0, hp: 190, parts: { bodyC: dragon.position }, holdOut: false, me: bot.entity.position, window: false, perched: false }
      const turn = await fightBedsOnly(fx, t)
      assert.equal(turn, 'next')
      assert.equal(rangedCalls, 0, 'must preserve arrows for caged crystals instead of shooting 190 HP dragon')
      assert.equal(destroyCalls, 1, 'must invoke destroyCrystals to open the 2 caged crystals')
    }

    // Case B: bedsSpent, dragon HP = 41 (<= 45), 2 caged crystals, 6 arrows -> must skip cages and shoot/finish dragon immediately!
    {
      destroyCalls = 0
      rangedCalls = 0
      const { bot, dragon } = makeBot(41, 6)
      const ctl: any = { bedsOnly: true, aborted: false, stats: {} }
      const fx: any = { session: { bot }, ctl, rep: { dragon: {}, crystals: { notes: [] } }, stats: { arrows: 0 }, bot, track: { vel: () => new Vec3(0, 0, 0) }, d: dragon, lastShot: 0, deadline: gameClock.now() + 60000 }
      const t: any = { ph: 0, hp: 41, parts: { bodyC: dragon.position }, holdOut: false, me: bot.entity.position, window: false, perched: false }
      const turn = await fightBedsOnly(fx, t)
      assert.equal(turn, 'next')
      assert.equal(destroyCalls, 0, 'must NOT waste time climbing cages when dragon HP is 41 (<= 45)')
      assert.equal(rangedCalls, 1, 'must fire bow immediately to help finish 41 HP dragon')
    }
  } finally {
    ;(crystalsMod as any).destroyCrystals = origDestroy
    ;(stationPlan as any).rangedShot = origRanged
  }
})

test('W17C-3: perchAttack kills 41 HP dragon on a single perch without jumping or aborting at 44 dmg', async () => {
  // Dragon sitting in FLAMING phase (ph = 5) at (0.5, 62, 0.5) facing +Z (yaw = PI -> dir = (0, 0, 1))
  // With dir = (0,0,1), head is around (0.5, 62.5, 6.2) -> meleeSpot is around (0.5, 61+lift, 8.5)
  let dragonHp = 41
  const dragon: any = {
    id: 999173,
    name: 'ender_dragon',
    position: new Vec3(0.5, 62, 0.5),
    yaw: Math.PI,
    pitch: 0,
    metadata: [5, dragonHp]
  }
  const sword = { name: 'iron_sword', count: 1, slot: 36 }
  let jumps = 0
  let headSwings = 0
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(0.5, 61, 8.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    health: 20,
    food: 20,
    entities: { 999173: dragon },
    effects: {},
    heldItem: sword,
    registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
    inventory: {
      items: () => [sword, { name: 'cobblestone', count: 64 }],
      slots: []
    },
    look: async () => {},
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    clearControlStates: () => {},
    setControlState: (k: string, v: boolean) => { if (k === 'jump' && v) jumps++ },
    attack: (target: any) => {
      if (target && target.id === dragon.id + digDown.PART.head) {
        headSwings++
        dragonHp = Math.max(0, dragonHp - 7)
        dragon.metadata[1] = dragonHp
        if (dragonHp <= 0) dragon.metadata[0] = digDown.PHASE.DYING
      }
    },
    blockAt: (p: Vec3) => ({
      name: p.y < 61 ? 'end_stone' : 'air',
      boundingBox: p.y < 61 ? 'block' : 'empty',
      position: p.floored()
    })
  })

  // Stub build.towerUp and walkTo for offline sim
  const origTower = digDown.build.towerUp
  const origWalkTo = walkMod.walkTo
  ;(digDown.build as any).towerUp = async (b: any, _ctl: any, n: number) => {
    b.entity.position = b.entity.position.offset(0, n, 0)
    return { placed: n }
  }
  ;(walkMod as any).walkTo = async (_s: any, _ctl: any, g: Vec3) => {
    bot.entity.position = new Vec3(g.x, g.y, g.z)
    return { ok: true }
  }

  // Pre-seed sitRec with dmg = 38 (just below the 44 cap!) to prove lethal finish does NOT abort after 1 swing!
  const rec = sitState(dragon, 5, gameClock.now() - 1500)
  rec.roared = true
  rec.dmg = 38

  // Also verify blind meleeSpot chooses lift=0 when ground can reach head
  const parts = digDown.partsOf(bot, dragon, null)
  const blindSpot = meleeSpot(bot, dragon, parts, { blind: true })
  assert.ok(blindSpot, 'blind meleeSpot should exist')
  assert.equal(blindSpot.lift, 0, 'blind meleeSpot should prefer lift=0 on flat ground to avoid pedestal mismatch')
  const spot = meleeSpot(bot, dragon, parts, { blind: false })
  assert.ok(spot, 'seeing meleeSpot should exist')
  bot.entity.position = spot.ground.clone()

  const track = { tick: () => (dragonHp > 0 ? dragon : null), vel: () => new Vec3(0, 0, 0) }
  const ctl: any = { aborted: false, beds: false, onAbort: [] }
  const stats: any = { melee: 0, dmg: 0, perches: [], dodges: {} }
  const rep: any = { dragon: {} }

  try {
    await perchAttack({ bot }, ctl, rep, stats, track)
    assert.equal(dragonHp, 0, `expected 41 HP dragon to be killed on single perch, left at ${dragonHp} HP (swings=${headSwings})`)
    assert.ok(headSwings >= 6, `expected >= 6 head swings to deal 41 dmg, got ${headSwings}`)
    assert.equal(jumps, 0, 'must NOT blindly jump when already within reach on pedestal (no crits on EnderDragonPart)')
  } finally {
    ;(digDown.build as any).towerUp = origTower
    ;(walkMod as any).walkTo = origWalkTo
  }
})

test('W17C-4: bedsGo recovers from 1-block blast crater via walkTo instead of returning "не на месте"', async () => {
  const origWalkTo = walkMod.walkTo
  let walkToCalls = 0
  const plan: any = {
    B: { x: 10, z: 0 },
    y: 61,
    feet: new Vec3(10.5, 61, 0.5),
    lift: 0
  }
  const bot: any = {
    // Same XZ as plan.feet so REAL 2D stepTo exits immediately with ok:true while Y is still 60 (1 block below in blast crater!)
    entity: { position: new Vec3(10.5, 60, 0.5), onGround: true, yaw: 0, pitch: 0 },
    health: 20,
    entities: {},
    clearControlStates: () => {},
    setControlState: () => {},
    blockAt: (p: Vec3) => ({ name: p.y < 61 ? 'end_stone' : 'air', boundingBox: p.y < 61 ? 'block' : 'empty', position: p.floored() })
  }
  ;(walkMod as any).walkTo = async (_s: any, _ctl: any, g: Vec3) => {
    walkToCalls++
    bot.entity.position = new Vec3(g.x, g.y, g.z)
    return { ok: true }
  }
  try {
    const res: any = await bedsGo({ bot }, { aborted: false }, plan, true, null)
    assert.equal(res.ok, true, `expected bedsGo to climb out of crater and succeed, got: ${JSON.stringify(res)}`)
    assert.ok(walkToCalls >= 1, 'expected bedsGo to invoke walkTo when Y is off after 2D stepTo')
  } finally {
    ;(walkMod as any).walkTo = origWalkTo
  }
})

test('W17C-5: one-cycle bed damage upgrades (BEDS_TAKEOFF default ON, lift=1/tsPlan >= 55 dmg, 4-bed kill >= 200 HP)', () => {
  const pillarPlan = require('../src/dragon/pillar-plan')
  const { bedsLayout } = require('../src/dragon/pillar-run/beds-plan')
  const { tsPlan } = require('../src/dragon/ts-plan')
  const registry = require('minecraft-data')('1.21.11')
  const KEYS = registry.entitiesByName.ender_dragon.metadataKeys

  // BEDS_TAKEOFF enabled by default (unless ND_BEDS_TAKEOFF=0)
  assert.equal(pillarPlan.BEDS_TAKEOFF, true, 'BEDS_TAKEOFF should be enabled by default for multi-bed takeoff blasts')

  // Flat End island (ground feet at y=61, podium top y=64, dragon sitting at y=64 facing +X)
  const blockAt = (p: Vec3) => {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    const solid = (y <= 60 && y >= 40) || (x === 0 && z === 0 && y >= 60 && y <= 63)
    return { name: solid ? 'end_stone' : 'air', boundingBox: solid ? 'block' : 'empty', position: new Vec3(x, y, z), shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [] }
  }
  const meta: any[] = []
  meta[KEYS.indexOf('phase')] = digDown.PHASE.SCANNING
  meta[KEYS.indexOf('health')] = 200
  const d: any = { id: 910, name: 'ender_dragon', position: new Vec3(0.5, 64, 0.5), yaw: Math.PI / 2, metadata: meta, isValid: true }
  const bot: any = { registry, entity: { position: new Vec3(15.5, 61, 0.5), yaw: 0, pitch: 0, onGround: true }, entities: { 910: d }, blockAt }
  const parts = digDown.partsOf(bot, d, null)

  // Ground bed vs trench station (tsPlan used by L / seeStation / blind B): trench reaches dist < 1.0 with expo <= 0.02 and >= 55 dmg!
  const p0 = bedsLayout(bot, d, parts, { brave: true, noTurn: true, liftMax: 0 })
  const p1 = bedsLayout(bot, d, parts, { brave: true, noTurn: true, liftMax: 1 })
  assert.ok(p0 && p1, 'both ground and elevated layouts should exist')
  assert.ok(p1.expect >= p0.expect && p1.expect >= 50, `bedsLayout should yield >= 50 dmg (got p1=${p1.expect}, p0=${p0.expect})`)

  const head = new Vec3(parts.headC.x, parts.head.min.y, parts.headC.z)
  const tpSit = tsPlan(bot, head, { lift: 2, dpos: d.position }) || tsPlan(bot, head, { lift: 1, dpos: d.position })
  assert.ok(tpSit, 'trench station plan for sitting dragon should exist')
  assert.ok(tpSit.expo <= 0.02, `trench exposure must be <= 0.02, got ${tpSit.expo}`)
  assert.ok(tpSit.expect >= 55, `trench sitting blast should deal >= 55 dmg, got ${tpSit.expect}`)

  // Landing head target (y=63.9 above y=61 ground): lift=2 trench yields >= 58 dmg with 0 exposure!
  const tpLand = tsPlan(bot, new Vec3(7.2, 63.9, 0.6), { lift: 2, dpos: d.position }) || tsPlan(bot, new Vec3(7.2, 63.9, 0.6), { lift: 1, dpos: d.position })
  assert.ok(tpLand && tpLand.expo <= 0.02 && tpLand.expect >= 58, `landing trench blast should deal >= 58 dmg (got ${tpLand?.expect}, expo=${tpLand?.expo})`)

  // 4-bed one-cycle damage budget: L0 (~50) + L (tpLand >= 58) + A (capped 45) + B (tpSit >= 55) >= 208 > 200 HP!
  const fourBedTotal = 50 + tpLand.expect + 45 + tpSit.expect
  assert.ok(fourBedTotal >= 200, `4-bed one-cycle total must kill 200 HP dragon, got ${fourBedTotal}`)
})

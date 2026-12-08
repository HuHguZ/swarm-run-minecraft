'use strict'
// Wave 23 Endgame: 0-arrow mode:'dragon' -> fightFlying -> crystalRetry -> destroyCrystals -> openCage(melee)
// on wide End pillars (r=3..5, diameter 7..11) via dynamic pillarOutDist + obsidian roof walk-in + blast shield,
// plus off=+-1 fallback when off=0 has an existing tower ('наш столб').
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { build, boxDist, EYE, PHASE } from '../src/dragon/dig-down-to'
import { exposure } from '../src/dragon/evade-raw'
import { pillarOutDist, openCage } from '../src/dragon/pillar-run/crystals'
import { fightFlying } from '../src/dragon/pillar-run/fight-steps'

function makeWorld (blocks: Map<string, string>) {
  const key = (v: Vec3) => `${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`
  return {
    get (v: Vec3) {
      const name = blocks.get(key(v)) || 'air'
      return {
        name,
        position: v.floored(),
        boundingBox: name === 'air' ? 'empty' : 'block',
        shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]]
      }
    },
    set (x: number, y: number, z: number, name: string) {
      blocks.set(`${x},${y},${z}`, name)
    }
  }
}

test('W23-1: pillarOutDist measures real End pillar radius r=2..5 (dOut=3..6) instead of hardcoding d=3', () => {
  for (const r of [2, 3, 4, 5]) {
    const blocks = new Map<string, string>()
    const world = makeWorld(blocks)
    const cx = 40; const top = 85; const cz = 0
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let y = 60; y <= top; y++) world.set(cx + dx, y, cz + dz, 'obsidian')
      }
    }
    world.set(cx, top, cz, 'bedrock')
    const bot: any = { blockAt: (v: Vec3) => world.get(v) }
    const dOut = pillarOutDist(bot, { cx, top, cz }, { x: -1, z: 0 })
    assert.equal(dOut, r + 1, `expected dOut=${r + 1} for pillar radius r=${r}, got ${dOut}`)
  }
})

test('W23-2: blast shield gives exposure=0 and melee reach<=2.05 on wide r=4 obsidian roof and off=1 fallback', () => {
  // 1) Wide r=4 pillar: player walked onto flat obsidian roof at (cx-3, top+1, cz) behind 1 shield block at (cx-2, top+1, cz)
  const b1 = new Map<string, string>()
  const w1 = makeWorld(b1)
  const cx = 40; const top = 90; const cz = 0
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      for (let y = 60; y <= top; y++) w1.set(cx + dx, y, cz + dz, 'obsidian')
    }
  }
  w1.set(cx, top, cz, 'bedrock')
  w1.set(cx - 2, top + 1, cz, 'cobblestone')
  const blast = new Vec3(cx + 0.5, top + 1.0, cz + 0.5)
  const feetWide = new Vec3(cx - 3 + 0.5, top + 1, cz + 0.5)
  assert.equal(exposure({ blockAt: (v: Vec3) => w1.get(v) }, blast, feetWide), 0, 'r=4 roof shield must give exposure=0')

  // 2) r=2 pillar off=1 fallback: player at (cx-3, top+1, cz-1) behind 2 shield blocks at (cx-2, top+1, cz-1) & (cx-2, top+1, cz)
  const b2 = new Map<string, string>()
  const w2 = makeWorld(b2)
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let y = 60; y <= top; y++) w2.set(cx + dx, y, cz + dz, 'obsidian')
    }
  }
  w2.set(cx, top, cz, 'bedrock')
  w2.set(cx - 2, top + 1, cz - 1, 'cobblestone')
  w2.set(cx - 2, top + 1, cz, 'cobblestone')
  const feetOff = new Vec3(cx - 3 + 0.5, top + 1, cz - 1 + 0.5)
  assert.equal(exposure({ blockAt: (v: Vec3) => w2.get(v) }, blast, feetOff), 0, 'off=1 dual shield must give exposure=0')
  const crystalBox = { min: new Vec3(cx - 0.5, top + 1, cz - 0.5), max: new Vec3(cx + 1.5, top + 3, cz + 1.5) }
  assert.ok(boxDist(feetOff.offset(0, EYE, 0), crystalBox) <= 2.05, 'off=1 melee reach must stay <= 2.05')
})

test('W23-3: mode:dragon -> fightFlying crystalRetry -> destroyCrystals smashes crystal on wide r=4 pillar with 0 arrows', async () => {
  const origPlace = build.placeBlockAt
  const origWithTimeout = build.withTimeout
  const origTowerUp = build.towerUp
  const blocks = new Map<string, string>()
  const world = makeWorld(blocks)
  const cx = 36; const top = 64; const cz = 0
  // End island ground around pillar (y=55..64 so gy=65 = top+1 makes tower instant while testing full roof walk-in!)
  for (let x = 25; x <= 44; x++) {
    for (let z = -8; z <= 8; z++) {
      for (let y = 55; y <= 64; y++) world.set(x, y, z, 'end_stone')
    }
  }
  // Wide r=4 obsidian pillar (x=32..40, z=-4..4, y=60..64) + bedrock at (36,64,0)
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      for (let y = 60; y <= top; y++) world.set(cx + dx, y, cz + dz, 'obsidian')
    }
  }
  world.set(cx, top, cz, 'bedrock')
  // Outer base at dOut=5 -> (31, 65, 0) is on end_stone (whereas old d=3 -> (33,65,0) was obsidian!)
  const crystal: any = { id: 901, name: 'end_crystal', position: new Vec3(cx + 0.5, top + 1, cz + 0.5), isValid: true }
  const slots = new Array(45).fill(null)
  const wb = { name: 'water_bucket', count: 1, slot: 36 }
  const cob = { name: 'cobblestone', count: 64, slot: 37 }
  const sword = { name: 'stone_sword', count: 1, slot: 38 }
  slots[36] = wb; slots[37] = cob; slots[38] = sword

  let attacks = 0
  const bot: any = new EventEmitter()
  // Start right at the outer base of the r=4 pillar (x=31.5, y=65, z=0.5) so walkTo is skipped and roof stepTo runs!
  bot.entity = { position: new Vec3(31.5, 65, 0.5), onGround: true, yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0) }
  bot.health = 20
  bot.food = 20
  bot.quickBarSlot = 0
  bot.heldItem = wb
  bot.entities = { 901: crystal }
  bot.inventory = { items: () => slots.filter(Boolean), slots }
  bot.blockAt = (v: Vec3) => world.get(v)
  bot.setControlState = (_k: string, _v: boolean) => {
    // Simulate stepTo walking smoothly toward goal when forward is pressed
    if (_k === 'forward' && _v) {
      const dx = -Math.sin(bot.entity.yaw) * 0.5
      const dz = -Math.cos(bot.entity.yaw) * 0.5
      bot.entity.position = bot.entity.position.offset(dx, 0, dz)
    }
  }
  bot.getControlState = () => false
  bot.clearControlStates = () => {}
  bot.setQuickBarSlot = (s: number) => { bot.quickBarSlot = s; bot.heldItem = slots[36 + s] }
  bot.equip = async (it: any) => { bot.heldItem = it }
  bot.look = async (yaw: number, pitch: number) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch }
  bot.lookAt = async (pt: Vec3) => {
    const dx = pt.x - bot.entity.position.x
    const dz = pt.z - bot.entity.position.z
    bot.entity.yaw = Math.atan2(-dx, -dz)
  }
  bot.attack = (ent: any) => {
    attacks++
    if (ent && ent.id === 901) delete bot.entities[901]
  }
  bot.pathfinder = { setGoal: () => {} }
  const origOnce = bot.once.bind(bot)
  bot.once = (ev: string, fn: any) => {
    if (ev === 'physicsTick') { setImmediate(fn); return bot }
    return origOnce(ev, fn)
  }

  build.withTimeout = async (p: Promise<any>) => await p
  build.towerUp = async () => ({ ok: true, placed: 0 })
  build.placeBlockAt = async (_b: any, pos: Vec3) => {
    world.set(pos.x, pos.y, pos.z, 'cobblestone')
    return { ok: true }
  }
  try {
    // Simulate exact mode:'dragon' -> fightFlying -> crystalRetry path at 0 arrows & dragonHp=200!
    const rep: any = { crystals: { notes: [], seen: 0, destroyed: 0, left: 1 }, cages: [] }
    const stats: any = { crystals: 0, dodges: {}, crystalRetry: 0 }
    const fx: any = {
      session: { bot },
      bot,
      ctl: { aborted: false, bedsOnly: false, beds: false },
      rep,
      stats,
      st: null,
      crystalRetry: 0,
      lastShot: Date.now(),
      deadline: Date.now() + 60000,
      d: { id: 1, position: new Vec3(0, 85, 0), yaw: 0, metadata: [] },
      track: {}
    }
    const turn = await fightFlying(fx, {
      ph: PHASE.HOLDING,
      hp: 200,
      parts: { bodyC: new Vec3(0, 85, 0) },
      me: bot.entity.position,
      window: false,
      perched: false
    } as any)
    assert.equal(turn, 'next')
    assert.equal(stats.crystalRetry, 1, 'crystalRetry must fire in mode:dragon at 0 arrows & hp=200')
    assert.equal(attacks, 1, 'bot must walk onto r=4 obsidian roof, place shield, and smash crystal')
    assert.equal(rep.crystals.destroyed, 1)
    assert.equal(rep.crystals.left, 0)
    assert.equal(rep.cages[0]?.dOut, 5, 'r=4 pillar must use dOut=5')
    assert.equal(world.get(new Vec3(34, 65, 0)).name, 'cobblestone', 'blast shield must be placed at (cx-2, top+1, cz)')
  } finally {
    build.placeBlockAt = origPlace
    build.withTimeout = origWithTimeout
    build.towerUp = origTowerUp
  }
})

test('W23-4: openCage melee falls back to off=1 when off=0 side is blocked by an existing tower (наш столб)', async () => {
  const origPlace = build.placeBlockAt
  const origWithTimeout = build.withTimeout
  const origTowerUp = build.towerUp
  const blocks = new Map<string, string>()
  const world = makeWorld(blocks)
  const cx = 30; const top = 64; const cz = 0
  for (let x = 24; x <= 34; x++) {
    for (let z = -5; z <= 5; z++) {
      for (let y = 55; y <= 64; y++) world.set(x, y, z, 'end_stone')
    }
  }
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let y = 60; y <= top; y++) world.set(cx + dx, y, cz + dz, 'obsidian')
    }
  }
  world.set(cx, top, cz, 'bedrock')
  // Block ALL 4 off=0 sides with an existing 6-high cobblestone tower ('наш столб')!
  for (const [sx, sz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    for (let y = 60; y <= 65; y++) world.set(cx + 3 * sx, y, cz + 3 * sz, 'cobblestone')
  }
  // Start bot at the first off=1 side: main=(-1,0), off=1 -> x=27, z=-1 (y=65)
  const crystal: any = { id: 902, name: 'end_crystal', position: new Vec3(cx + 0.5, top + 1, cz + 0.5), isValid: true }
  const slots = new Array(45).fill(null)
  slots[36] = { name: 'water_bucket', count: 1, slot: 36 }
  slots[37] = { name: 'cobblestone', count: 64, slot: 37 }
  let attacks = 0
  const bot: any = new EventEmitter()
  bot.entity = { position: new Vec3(27.5, 65, -0.5), onGround: true, yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0) }
  bot.health = 20; bot.food = 20; bot.quickBarSlot = 0; bot.heldItem = slots[36]
  bot.entities = { 902: crystal }
  bot.inventory = { items: () => slots.filter(Boolean), slots }
  bot.blockAt = (v: Vec3) => world.get(v)
  bot.setControlState = () => {}; bot.getControlState = () => false; bot.clearControlStates = () => {}
  bot.setQuickBarSlot = (s: number) => { bot.quickBarSlot = s; bot.heldItem = slots[36 + s] }
  bot.equip = async (it: any) => { bot.heldItem = it }
  bot.look = async () => {}; bot.lookAt = async () => {}
  bot.attack = (ent: any) => { attacks++; if (ent?.id === 902) delete bot.entities[902] }
  bot.pathfinder = { setGoal: () => {} }
  const origOnce = bot.once.bind(bot)
  bot.once = (ev: string, fn: any) => { if (ev === 'physicsTick') { setImmediate(fn); return bot } return origOnce(ev, fn) }

  build.withTimeout = async (p: Promise<any>) => await p
  build.towerUp = async () => ({ ok: true, placed: 0 })
  build.placeBlockAt = async (_b: any, pos: Vec3) => { world.set(pos.x, pos.y, pos.z, 'cobblestone'); return { ok: true } }
  try {
    const res = await openCage({ bot }, { aborted: false }, { id: 902, cx, cz, top, pos: new Vec3(cx + 0.5, top + 1, cz + 0.5), bars: 0 }, { crystals: { notes: [] } }, { crystals: 0, dodges: {} }, { melee: true })
    assert.equal(res.ok, true, `expected off=1 fallback to smash crystal when off=0 blocked, got ${JSON.stringify(res)}`)
    assert.equal(attacks, 1)
    assert.equal(world.get(new Vec3(28, 65, -1)).name, 'cobblestone', 'off=1 shield block 1 must be placed')
    assert.equal(world.get(new Vec3(28, 65, 0)).name, 'cobblestone', 'off=1 shield block 2 must be placed')
  } finally {
    build.placeBlockAt = origPlace
    build.withTimeout = origWithTimeout
    build.towerUp = origTowerUp
  }
})

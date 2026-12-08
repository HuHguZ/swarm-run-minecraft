'use strict'
// Wave 29 regression tests:
// 1) Caged & wide End crystal melee geometry (1.21.11 SpikeFeature: obsidian roof at cr.top-1, iron_bars at cr.top..cr.top+2;
//    w28 s2 stuck on last 2 caged crystals with iron_bars×1).
// 2) Own end_stone 1×1 tower detection + nearEdge(1) Pass-2 fallback + mineEndStone broken-pick failover + fillerItem fallback.
// 3) Ocean-shore stronghold entry (w28 s3 44m beach loop: goToCorner triggers goAround on 4-turn stall & wet.ts mr=4->2 fallback).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Vec3 } from 'vec3'
import { openCage, mineEndStone } from '../src/dragon/pillar-run/crystals'
import { fillerItem } from '../src/dragon/dig-down-to'
const build: any = require('../src/build')

function makeCagedPillarBot ({ cx = 30, cz = 0, top = 66, r = 2 }: any = {}) {
  const world = new Map<string, string>()
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`
  // Ground directly at y = top (gy = top + 1 -> need = 0, so fastTower finishes instantly like W21-2!)
  // while keeping exact 1.21.11 SpikeFeature top geometry: obsidian at y=top-1 (and at d=3..r roof=top-1!),
  // bedrock at (cx, top, cz), iron_bars cage walls at |dx|=2 or |dz|=2 for y = top, top+1, top+2, roof at top+3.
  const gy = top + 1
  for (let x = cx - 12; x <= cx + 12; x++) {
    for (let z = cz - 12; z <= cz + 12; z++) {
      for (let y = top - 4; y <= top; y++) world.set(key(x, y, z), 'end_stone')
    }
  }
  for (let x = cx - r; x <= cx + r; x++) {
    for (let z = cz - r; z <= cz + r; z++) {
      world.delete(key(x, top, z)) // obsidian roof is at y = top - 1!
      for (let y = top - 4; y <= top - 1; y++) world.set(key(x, y, z), 'obsidian')
    }
  }
  world.set(key(cx, top, cz), 'bedrock')
  for (let dy = 0; dy <= 3; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (Math.abs(dx) !== 2 && Math.abs(dz) !== 2 && dy !== 3) continue
        world.set(key(cx + dx, top + dy, cz + dz), 'iron_bars')
      }
    }
  }

  const crystal: any = { id: 701, name: 'end_crystal', isValid: true, position: new Vec3(cx + 0.5, top + 1, cz + 0.5) }
  const dugBars: string[] = []
  const placedCells: string[] = []
  let destroyed = false
  const dOut = r + 1
  const tx = cx - dOut // main direction toward CENTER (0,0) is -X

  const invItems: any[] = [
    { name: 'iron_pickaxe', count: 1, slot: 36 },
    { name: 'water_bucket', count: 1, slot: 37 },
    { name: 'end_stone', count: 64, slot: 38 }
  ]
  const slots: any[] = new Array(45).fill(null)
  slots[36] = invItems[0]
  slots[37] = invItems[1]
  slots[38] = invItems[2]

  const bot: any = {
    health: 20,
    food: 20,
    heldItem: invItems[2],
    entity: { position: new Vec3(tx + 0.5, gy, cz + 0.5), onGround: true, isInWater: false, yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0) },
    entities: { 701: crystal },
    inventory: { items: () => invItems, slots },
    blockAt: (v: Vec3) => {
      const f = v.floored()
      const name = world.get(key(f.x, f.y, f.z)) || 'air'
      return { name, position: f, boundingBox: name === 'air' ? 'empty' : 'block' }
    },
    equip: async (it: any) => { bot.heldItem = it },
    look: async (yaw: number) => { bot.entity.yaw = yaw },
    lookAt: async (pt: Vec3) => {
      const dx = pt.x - bot.entity.position.x
      const dz = pt.z - bot.entity.position.z
      if (Math.hypot(dx, dz) > 0.01) bot.entity.yaw = Math.atan2(-dx, -dz)
    },
    setControlState: (ctrl: string, val: boolean) => {
      // Simulate stepTo walking 1 block onto the obsidian roof (y = top, 1 below top+1!) when stepping forward on r=3.
      if (ctrl === 'forward' && val) {
        const fx = -Math.sin(bot.entity.yaw || 0)
        const fz = -Math.cos(bot.entity.yaw || 0)
        const nx = bot.entity.position.x + fx * 0.5
        const nz = bot.entity.position.z + fz * 0.5
        const under = bot.blockAt(new Vec3(Math.floor(nx), Math.floor(bot.entity.position.y) - 1, Math.floor(nz)))
        const ny = under && under.boundingBox === 'block' ? bot.entity.position.y : bot.entity.position.y - 1
        bot.entity.position = new Vec3(nx, ny, nz)
      }
    },
    getControlState: () => false,
    clearControlStates: () => {},
    once: (_ev: string, fn: any) => { setImmediate(fn) },
    dig: async (b: any) => {
      const k = key(b.position.x, b.position.y, b.position.z)
      if (b.name === 'iron_bars') dugBars.push(`${b.position.x},${b.position.y},${b.position.z}`)
      world.delete(k)
    },
    _genericPlace: async (ref: any, face: Vec3) => {
      const p = ref.position.plus(face).floored()
      world.set(key(p.x, p.y, p.z), 'end_stone')
      placedCells.push(`${p.x},${p.y},${p.z}`)
      if (p.x === Math.floor(bot.entity.position.x) && p.z === Math.floor(bot.entity.position.z) && p.y === Math.floor(bot.entity.position.y)) {
        bot.entity.position = new Vec3(p.x + 0.5, p.y + 1, p.z + 0.5)
      }
    },
    attack: (e: any) => {
      if (e && e.id === 701) {
        destroyed = true
        e.isValid = false
        delete bot.entities[701]
      }
    },
    _client: { on: () => {}, removeListener: () => {} },
    pathfinder: { setMovements: () => {}, setGoal: () => {}, goto: async () => {} }
  }
  return { bot, world, key, crystal, dugBars, placedCells, isDestroyed: () => destroyed }
}

test('W29-1: openCage melee breaks iron_bars at sup (y=cr.top), places solid base + shield, and smashes caged r=2 & r=3 crystals', async () => {
  const origPlaceBlockAt = build.placeBlockAt
  const origTowerUp = build.towerUp
  const origWithTimeout = build.withTimeout

  let towerUpCalls = 0
  build.withTimeout = async (p: Promise<any>) => await p
  // Enforce REAL Minecraft 1.21.11 rule: cannot place a full shield block on top of thin iron_bars!
  build.placeBlockAt = async (bot: any, pos: Vec3) => {
    const below = bot.blockAt(pos.offset(0, -1, 0))
    if (!below || below.boundingBox !== 'block' || below.name === 'iron_bars') {
      return { ok: false, why: 'cannot place full shield on iron_bars or air' }
    }
    await bot._genericPlace(below, new Vec3(0, 1, 0))
    return { ok: true }
  }
  build.towerUp = async (bot: any, _ctl: any, n: number) => {
    towerUpCalls += n
    for (let i = 0; i < n; i++) {
      const f = bot.entity.position.floored()
      await bot._genericPlace({ position: f.offset(0, -1, 0) }, new Vec3(0, 1, 0))
    }
    return { placed: n }
  }

  try {
    // Case A: caged r=2 pillar (dOut=3)
    const r2 = makeCagedPillarBot({ cx: 30, cz: 0, top: 66, r: 2 })
    const res2 = await openCage(
      { bot: r2.bot }, { aborted: false, onAbort: [] },
      { id: 701, cx: 30, cz: 0, top: 66, pos: new Vec3(30.5, 67, 0.5), bars: 40 },
      { crystals: { notes: [] } }, { crystals: 0, dodges: {} }, { melee: true }
    )
    assert.equal(res2.ok, true, `caged r=2 melee must succeed, got ${JSON.stringify(res2)}`)
    assert.equal(r2.isDestroyed(), true, 'caged r=2 crystal must be smashed')
    assert.ok(r2.dugBars.includes('28,66,0'), 'must dig iron_bars at sup (y=cr.top=66) under shieldCell')
    assert.ok(r2.placedCells.includes('28,66,0'), 'must place full base block at y=cr.top=66')
    assert.ok(r2.placedCells.includes('28,67,0'), 'must place full shield block at y=cr.top+1=67')

    // Case B: caged r=3 wide pillar (dOut=4, stepping onto obsidian roof drops feet to y=cr.top=66 -> towerUp(1) lifts to 67!)
    towerUpCalls = 0
    const r3 = makeCagedPillarBot({ cx: 30, cz: 0, top: 66, r: 3 })
    const res3 = await openCage(
      { bot: r3.bot }, { aborted: false, onAbort: [] },
      { id: 701, cx: 30, cz: 0, top: 66, pos: new Vec3(30.5, 67, 0.5), bars: 40 },
      { crystals: { notes: [] } }, { crystals: 0, dodges: {} }, { melee: true }
    )
    assert.equal(res3.ok, true, `caged r=3 wide melee must succeed, got ${JSON.stringify(res3)}`)
    assert.equal(r3.isDestroyed(), true, 'caged r=3 wide crystal must be smashed')
    assert.equal(towerUpCalls, 1, 'must towerUp(1) on obsidian roof so feet are at cr.top+1 (above shield)')
  } finally {
    build.placeBlockAt = origPlaceBlockAt
    build.towerUp = origTowerUp
    build.withTimeout = origWithTimeout
  }
})

test('W29-2: openCage skips own end_stone 1×1 pole and uses safe nearEdge(1) Pass-2 fallback without picking outward void face', async () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/crystals.ts'), 'utf8')
  assert.match(src, /const isEndStonePole =/, 'openCage must detect leftover 1×1 end_stone towers')
  assert.match(src, /edgeR: 1/, 'openCage must have Pass-2 nearEdge(1) fallback when Pass-1 nearEdge(2) finds no cell')
  assert.match(src, /pillarR >= 30\r?\n\s*\? \[main,/, 'openCage must still exclude outward -main face at r>=30')
})

test('W29-3: mineEndStone switches to next pickaxe when first breaks, fillerItem falls back to FILLER_RE, and route.ts stockpiles 48 blocks at 0 arrows', async () => {
  // 1) fillerItem fallback to stone_bricks (in FILLER_RE, not in build.pickFiller)
  const origPickFiller = (build as any).pickFiller
  ;(build as any).pickFiller = () => null
  try {
    const botBricks: any = { inventory: { items: () => [{ name: 'stone_bricks', count: 7 }] } }
    assert.equal(fillerItem(botBricks), 'stone_bricks', 'fillerItem must fall back to FILLER_RE items like stone_bricks')
  } finally {
    ;(build as any).pickFiller = origPickFiller
  }

  // 2) mineEndStone switches from broken iron_pickaxe to stone_pickaxe seamlessly
  const endStone = { name: 'end_stone', count: 2 }
  const inv: any[] = [
    { name: 'iron_pickaxe', count: 1 },
    { name: 'stone_pickaxe', count: 1 },
    endStone
  ]
  const equipped: string[] = []
  let digs = 0
  const botMine: any = {
    health: 20,
    food: 20,
    entity: { position: new Vec3(14.5, 60, 0.5), onGround: true, yaw: 0, pitch: 0 },
    entities: {},
    inventory: { items: () => inv, slots: new Array(45).fill(null) },
    blockAt: (v: Vec3) => {
      const f = v.floored()
      return { name: f.y <= 59 ? 'end_stone' : 'air', position: f, boundingBox: f.y <= 59 ? 'block' : 'empty' }
    },
    equip: async (it: any) => { equipped.push(it.name) },
    dig: async () => {
      digs++
      endStone.count++
      // Simulate iron_pickaxe breaking after 2 swings!
      if (digs === 2) inv.splice(0, 1)
    }
  }
  const got = await mineEndStone({ bot: botMine }, { aborted: false, onAbort: [] }, 6, { mined: 0 })
  assert.equal(got, 4, `expected mineEndStone to mine 4 blocks (2->6) across pickaxe break, got ${got}`)
  assert.ok(equipped.includes('iron_pickaxe') && equipped.includes('stone_pickaxe'),
    `must switch from broken iron_pickaxe to stone_pickaxe, equipped=${JSON.stringify(equipped)}`)

  // 3) route.ts stockpiles up to 48 blocks at 0 arrows
  const routeSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/dragon/route.ts'), 'utf8')
  assert.match(routeSrc, /countOf\(bot, \/arrow\$\/\) === 0 && countOf\(bot, FILLER_RE\) < 36/)
  assert.match(routeSrc, /mineEndStone\(session, ctl, 48, df\.stats\)/)
})

test('W29-4: go-steps.ts triggers goAround on ocean-bay 4-turn stall and wet.ts falls back from mr=4 to mr=2 on coastal shores', () => {
  const goSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/go-steps.ts'), 'utf8')
  assert.match(goSrc, /впереди вода\|на сухой берег\|хода нет: 4 витков/, 'goToCorner must trigger goAround on coastal water/4-turn stall')
  assert.match(goSrc, /\(sea \|\| \(w\.sea && w\.sea\.open\) \|\| waterBlocked\)/, 'goToCorner must wire waterBlocked into goAround')

  const wetSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/wet.ts'), 'utf8')
  assert.match(wetSrc, /const mrPasses = honestDescent\(\) \? \[4, 2\] : \[2\]/, 'goAround must fall back from mr=4 to mr=2 on narrow beaches')
  assert.match(wetSrc, /wetNear\(bot, f\.x, f\.y, f\.z, 2\) \|\| wetColumn/, 'arrival dry check must use r=2 so 5×5 beaches are not rejected')
})

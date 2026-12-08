'use strict'
// Wave 21 Endgame: 0-arrow tower + 1-block blast-shield melee crystal smash (exact exposure=0 physics),
// openCage melee mode (uncaged & caged + safety refusal without shield), fallGuard airborne water_bucket
// hotbar rescue + low-HP 5-block clutch, endportal wet.ts unreachable shore blacklisting, stages/end.ts canTower & 760s cap.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import { build, boxDist, EYE, PHASE } from '../src/dragon/dig-down-to'
import { exposure } from '../src/dragon/evade-raw'
import { fallGuard } from '../src/dragon/fall-guard'
import { openCage, destroyCrystals } from '../src/dragon/pillar-run/crystals'
import { fightFlying } from '../src/dragon/pillar-run/fight-steps'
import { goReport } from '../src/endportal/go-steps'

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

test('W21-1: blast-shield melee geometry gives exposure=0 from crystal explosion and melee reach=2.0 <= 3.0', () => {
  const blocks = new Map<string, string>()
  const world = makeWorld(blocks)
  const cx = 30; const top = 80; const cz = 0
  // Obsidian pillar 3x3 + bedrock at (cx, top, cz)
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let y = 60; y <= top; y++) world.set(cx + dx, y, cz + dz, 'obsidian')
    }
  }
  world.set(cx, top, cz, 'bedrock')
  // Support + solid blast shield at (cx-2, top..top+1, cz) toward center (s = (-1, 0))
  world.set(cx - 2, top, cz, 'cobblestone')
  world.set(cx - 2, top + 1, cz, 'cobblestone')
  // Player tower at (cx-3, 60..top, cz), feet at (cx-2.5, top+1, cz+0.5)
  for (let y = 60; y <= top; y++) world.set(cx - 3, y, cz, 'cobblestone')

  const bot: any = { blockAt: (v: Vec3) => world.get(v) }
  const crystalBlast = new Vec3(cx + 0.5, top + 1.0, cz + 0.5)
  const playerFeet = new Vec3(cx - 3 + 0.5, top + 1, cz + 0.5)
  const exp = exposure(bot, crystalBlast, playerFeet)
  assert.equal(exp, 0, `expected 0 blast exposure behind solid shield at top+1, got ${exp}`)

  // Eye at (cx-2.5, top+2.62, cz+0.5) -> crystal 2x2x2 AABB [cx-0.5..cx+1.5, top+1..top+3, cz-0.5..cz+1.5]
  const eye = playerFeet.offset(0, EYE, 0)
  const crystalBox = {
    min: new Vec3(cx - 0.5, top + 1, cz - 0.5),
    max: new Vec3(cx + 1.5, top + 3, cz + 1.5)
  }
  const reach = boxDist(eye, crystalBox)
  assert.ok(reach <= 2.05, `expected melee reach <= 2.05 (well inside 3.0), got ${reach}`)
})

test('W21-2: openCage melee mode smashes uncaged & caged crystals with 0 arrows behind shield, and refuses without shield', async () => {
  const origPlace = build.placeBlockAt
  const origWithTimeout = build.withTimeout
  const origTowerUp = build.towerUp

  function makeTowerBot ({ caged, allowShield }: { caged: boolean, allowShield: boolean }) {
    const blocks = new Map<string, string>()
    const world = makeWorld(blocks)
    // Island floor at y=60..61
    for (let x = 20; x <= 36; x++) {
      for (let z = -6; z <= 6; z++) {
        for (let y = 54; y <= 60; y++) world.set(x, y, z, 'end_stone')
      }
    }
    // Pillar at (30, top=64, 0) — short 3-block pillar so tower test is instant
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        for (let y = 61; y <= 64; y++) world.set(30 + dx, y, dz, 'obsidian')
      }
    }
    world.set(30, 64, 0, 'bedrock')
    if (caged) {
      for (let dy = 1; dy <= 3; dy++) {
        world.set(28, 64 + dy, 0, 'iron_bars')
      }
    }
    const crystal: any = { id: 701, name: 'end_crystal', position: new Vec3(30.5, 65, 0.5), isValid: true }
    const slots = new Array(45).fill(null)
    const wb = { name: 'water_bucket', count: 1, slot: 36 }
    const cob = { name: 'cobblestone', count: 64, slot: 37 }
    const pick = caged ? { name: 'iron_pickaxe', count: 1, slot: 38 } : null
    slots[36] = wb; slots[37] = cob; if (pick) slots[38] = pick
    let attacks = 0
    const bot: any = new EventEmitter()
    bot.entity = { position: new Vec3(27.5, 65, 0.5), onGround: true, yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0) }
    bot.health = 20
    bot.food = 20
    bot.quickBarSlot = 0
    bot.heldItem = wb
    bot.entities = { 701: crystal }
    bot.inventory = { items: () => slots.filter(Boolean), slots }
    bot.blockAt = (v: Vec3) => world.get(v)
    bot.setControlState = () => {}
    bot.getControlState = () => false
    bot.clearControlStates = () => {}
    bot.setQuickBarSlot = (s: number) => { bot.quickBarSlot = s; bot.heldItem = slots[36 + s] }
    bot.equip = async (it: any) => { bot.heldItem = it }
    bot.look = async () => {}
    bot.lookAt = async () => {}
    bot.dig = async (b: any) => { world.set(b.position.x, b.position.y, b.position.z, 'air') }
    bot.attack = (ent: any) => {
      attacks++
      if (ent && ent.id === 701) { delete bot.entities[701] }
    }
    bot.pathfinder = { setGoal: () => {} }
    // Emit physicsTick immediately for sneakPlace
    const origOnce = bot.once.bind(bot)
    bot.once = (ev: string, fn: any) => {
      if (ev === 'physicsTick') { setImmediate(fn); return bot }
      return origOnce(ev, fn)
    }
    // Start already on ground at base (27.5, 61, 0.5) with tower simulated by fastTower?
    // Set bot at (27.5, 61, 0.5) and world tower top at y=64 so topY = cr.top + 1 = 65 -> need = 4,
    // actually put bot at (27.5, 65, 0.5) with pillar top=64 and floor at y=64 (gy=65 -> need=0) so fastTower is instant!
    for (let x = 26; x <= 28; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = 61; y <= 64; y++) world.set(x, y, z, x === 28 && z === 0 ? 'obsidian' : 'end_stone')
      }
    }
    world.set(27, 65, 0, 'air')
    world.set(27, 66, 0, 'air')
    return { bot, world, getAttacks: () => attacks, allowShield }
  }

  build.withTimeout = async (p: Promise<any>) => await p
  build.towerUp = async () => ({ ok: true, placed: 0 })
  try {
    // 1. Uncaged crystal, 0 arrows, 0 pickaxes -> places shield at (28,65,0), smashes crystal!
    const u = makeTowerBot({ caged: false, allowShield: true })
    build.placeBlockAt = async (_b: any, pos: Vec3) => {
      u.world.set(pos.x, pos.y, pos.z, 'cobblestone')
      return { ok: true }
    }
    const r1 = await openCage({ bot: u.bot }, { aborted: false }, { id: 701, cx: 30, cz: 0, top: 64, pos: new Vec3(30.5, 65, 0.5), bars: 0 }, { crystals: { notes: [] } }, { crystals: 0, dodges: {} }, { melee: true })
    assert.equal(r1.ok, true, `expected uncaged melee smash ok, got ${JSON.stringify(r1)}`)
    assert.equal(u.getAttacks(), 1)
    assert.equal(u.world.get(new Vec3(28, 65, 0)).name, 'cobblestone', 'solid blast shield must be placed at cr.top+1')

    // 2. Safety refusal when shield cannot be placed -> NEVER attacks crystal!
    const fail = makeTowerBot({ caged: false, allowShield: false })
    build.placeBlockAt = async () => ({ ok: false, reason: 'blocked' })
    const r2 = await openCage({ bot: fail.bot }, { aborted: false }, { id: 701, cx: 30, cz: 0, top: 64, pos: new Vec3(30.5, 65, 0.5), bars: 0 }, { crystals: { notes: [] } }, { crystals: 0, dodges: {} }, { melee: true })
    assert.equal(r2.ok, false)
    assert.equal(fail.getAttacks(), 0, 'must NEVER attack crystal without blast shield')
    assert.match(String(r2.why), /заслон/)

    // 3. Caged crystal, 0 arrows, with iron_pickaxe -> breaks iron_bars at top+2 & top+1, places solid shield at top+1, smashes!
    const c = makeTowerBot({ caged: true, allowShield: true })
    build.placeBlockAt = async (_b: any, pos: Vec3) => {
      c.world.set(pos.x, pos.y, pos.z, 'cobblestone')
      return { ok: true }
    }
    const r3 = await openCage({ bot: c.bot }, { aborted: false }, { id: 701, cx: 30, cz: 0, top: 64, pos: new Vec3(30.5, 65, 0.5), bars: 3 }, { crystals: { notes: [] } }, { crystals: 0, dodges: {} }, { melee: true })
    assert.equal(r3.ok, true, `expected caged melee smash ok, got ${JSON.stringify(r3)}`)
    assert.equal(c.getAttacks(), 1)
    assert.equal(c.world.get(new Vec3(28, 66, 0)).name, 'air', 'window bar at top+2 must be broken')
    assert.equal(c.world.get(new Vec3(28, 65, 0)).name, 'cobblestone', 'solid shield must replace bar at top+1')
  } finally {
    build.placeBlockAt = origPlace
    build.withTimeout = origWithTimeout
    build.towerUp = origTowerUp
  }
})

test('W21-3: destroyCrystals & fightFlying still attempt crystals with 0 arrows when water_bucket + blocks available', async () => {
  const botNoArrowsNoWater: any = {
    entity: { position: new Vec3(10, 62, 0), onGround: true, yaw: 0, pitch: 0 },
    health: 20,
    food: 20,
    entities: {
      502: { id: 502, name: 'end_crystal', position: new Vec3(30, 82, 0), isValid: true }
    },
    inventory: {
      items: () => [{ name: 'stone_sword', count: 1 }],
      slots: new Array(45).fill(null)
    },
    blockAt: (v: Vec3) => ({ name: Math.floor(v.y) <= 61 ? 'end_stone' : 'air', position: v.floored(), boundingBox: Math.floor(v.y) <= 61 ? 'block' : 'empty' }),
    equip: async () => {},
    look: async () => {},
    lookAt: async () => {},
    setControlState: () => {},
    clearControlStates: () => {}
  }
  const rep: any = { crystals: { notes: [], seen: 0, destroyed: 0, left: 0 } }
  await destroyCrystals({ bot: botNoArrowsNoWater }, { aborted: false }, rep, { crystals: 0, dodges: {} }, { deadline: Date.now() + 5000 })
  assert.ok(rep.crystals.notes.some((n: string) => /стрел нет и на столб не хватает/.test(n)),
    `expected no-arrows no-tower skip note, got ${JSON.stringify(rep.crystals.notes)}`)

  // With water_bucket + cobblestone (0 arrows), fightFlying MUST trigger crystalRetry (incrementing stats.crystalRetry)
  const slots = new Array(45).fill(null)
  slots[36] = { name: 'water_bucket', count: 1 }
  slots[37] = { name: 'cobblestone', count: 64 }
  const botTower: any = {
    ...botNoArrowsNoWater,
    inventory: { items: () => [slots[36], slots[37]], slots }
  }
  const fx: any = {
    session: { bot: botTower },
    bot: botTower,
    ctl: { aborted: true, bedsOnly: false, beds: false },
    rep: { crystals: { notes: [], seen: 0, destroyed: 0, left: 0 } },
    stats: { crystals: 0, dodges: {}, crystalRetry: 0 },
    st: null,
    crystalRetry: 0,
    lastShot: Date.now(),
    deadline: Date.now() + 60000,
    d: { id: 1, position: new Vec3(0, 80, 0), yaw: 0, metadata: [] },
    track: {}
  }
  await fightFlying(fx, {
    ph: PHASE.HOLDING,
    parts: { bodyC: new Vec3(0, 80, 0) },
    me: new Vec3(11, 62, 0),
    window: false,
    perched: false
  } as any)
  assert.equal(fx.stats.crystalRetry, 1, 'fightFlying must trigger crystalRetry when 0 arrows but water_bucket + blocks allow tower smash')
})

test('W21-4: fallGuard equips water_bucket from main inventory while airborne and clutches at low HP from 5.5 blocks', async () => {
  const bot: any = new EventEmitter()
  const slots = new Array(45).fill(null)
  const wb = { name: 'water_bucket', count: 1, slot: 12 } // main inventory, NOT hotbar!
  slots[12] = wb
  let equippedToHotbar = false
  let activated = 0
  bot.entity = { position: new Vec3(10.5, 67.0, 0.5), onGround: false, isInWater: false, yaw: 0, pitch: 0, velocity: new Vec3(0, 0.7, 0) }
  bot.health = 10
  bot.quickBarSlot = 0
  bot.heldItem = null
  bot.inventory = { items: () => slots.filter(Boolean), slots }
  bot.blockAt = (v: Vec3) => ({ name: Math.floor(v.y) <= 60 ? 'end_stone' : 'air', position: v.floored(), boundingBox: Math.floor(v.y) <= 60 ? 'block' : 'empty' })
  bot.equip = async (it: any) => {
    equippedToHotbar = true
    slots[12] = null
    slots[36] = it
    bot.heldItem = it
  }
  bot.setQuickBarSlot = (s: number) => { bot.quickBarSlot = s; bot.heldItem = slots[36 + s] }
  bot.setControlState = () => {}
  bot.clearControlStates = () => {}
  bot.activateItem = () => { activated++ }
  bot.pathfinder = { setGoal: () => {} }
  bot._client = { write: () => {} }

  const stats: any = {}
  const stop = fallGuard(bot, stats)
  try {
    // Tick 1: dragon launched upward (vy=0.7) -> must rescue water_bucket from slot 12 to hotbar!
    bot.emit('physicsTick')
    await new Promise(r => setImmediate(r))
    assert.equal(equippedToHotbar, true, 'fallGuard must equip water_bucket from main inventory while airborne')

    // Tick 2: falling at low HP (10 <= 12) from peak 67.0 to gy 61 (fall = 6.0 >= 5), above = 2.82 <= 2.85 -> must clutch!
    bot.entity.position = new Vec3(10.5, 63.82, 0.5)
    bot.entity.velocity = new Vec3(0, -1.6, 0)
    bot.emit('physicsTick')
    bot._client.write('position_look', {})
    assert.equal(stats.clutch.water, 1, 'fallGuard must trigger water clutch at above=2.82 and fall=6 at hp=10')
    assert.equal(activated, 1)
  } finally {
    stop()
  }
})

test('W21-5: endportal wet.ts blacklists unreachable shore via avoidHere and goReport exposes ocean.alternatives', () => {
  const wetSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/wet.ts'), 'utf8')
  assert.match(wetSrc, /if \(!w\.ok\) return avoidHere\(`до сухой клетки не дошёл:/, 'wet.ts must call avoidHere on unreachable dry cell')

  const rep = goReport({
    session: {},
    bot: { entity: { position: new Vec3(-1293, 62, -622) }, inventory: { items: () => [] } },
    t0: Date.now(),
    tDescent: Date.now(),
    corner: { x: -1296, z: -624 },
    walks: [],
    throws: [],
    refined: true,
    shaft: { x: -1292, z: -620 },
    dig: { found: null, dug: 0, stopped: 'над лестницей старта вода, обойти не вышло: сухой земли (без воды в 2 блоках) в 112 блоках нет' },
    around: { ok: false, why: 'сухой земли (без воды в 2 блоках) в 112 блоках нет' },
    broke: null
  } as any)
  assert.ok(rep.ocean && rep.ocean.ocean === true && rep.ocean.onTheWay === false && Array.isArray(rep.ocean.alternatives) && rep.ocean.alternatives.length >= 2,
    `expected goReport ocean.alternatives when no dry ground exists, got ${JSON.stringify(rep.ocean)}`)
})

test('W21-6: stages/end.ts bounds dragon loop game-clock budget below 800s strategy timeout and route.ts allows canTowerCrystals', () => {
  const endSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/end.ts'), 'utf8')
  assert.match(endSrc, /gameClock\.now\(\) - tDragonStage >= 680000/)
  assert.match(endSrc, /const stepTimeout = Math\.max\(120, Math\.min\(380,/)
  assert.match(endSrc, /if \(strategyInterrupted \|\| r\.status === 'interrupted'\) break/)
  assert.equal(/const progressed\s*=/.test(endSrc), false, 'must never introduce const progressed =')

  const routeSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/dragon/route.ts'), 'utf8')
  assert.match(routeSrc, /const canTowerCrystals =/)
  assert.match(routeSrc, /if \(df\.mode === 'full' && !hasBowArrows && !canTowerCrystals\)/)
})

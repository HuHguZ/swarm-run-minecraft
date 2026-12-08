'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
import * as gameClock from '../src/game-clock'
import * as unstuckDiag from '../src/unstuck/diagnose'
import * as unstuckRungs from '../src/unstuck/rungs'
import * as unstuckWatch from '../src/unstuck/watch'
import * as holdOut from '../src/survival/hold-out'
import * as refugeBodyMod from '../src/survival/refuge-body'
import { observeTactics } from '../src/tactics/minecraft/observe'
import { TacticalSystem } from '../src/tactics/minecraft/system'

const EMPTY_NAME = /^(air|cave_air|water|lava|flowing_lava|fire|short_grass)$/

function makeBlock (name: string, x: number, y: number, z: number) {
  const empty = EMPTY_NAME.test(name)
  const shapes = empty
    ? []
    : name === 'dirt_path'
      ? [[0, 0, 0, 1, 0.9375, 1]]
      : [[0, 0, 0, 1, 1, 1]]
  return {
    name,
    type: mcData.blocksByName[name]?.id ?? 1,
    position: new Vec3(x, y, z),
    boundingBox: empty ? 'empty' : 'block',
    shapes,
    metadata: 0,
    diggable: name !== 'bedrock',
    hardness: name === 'bedrock' ? -1 : 0.6,
    digTime: () => 500,
    getProperties: () => ({})
  }
}

function makeBot (opts: {
  pos: [number, number, number]
  blocks: Map<string, string>
  defaultBlock?: (x: number, y: number, z: number) => string
  items?: Array<{ name: string; count: number; type?: number }>
  health?: number
  food?: number
  dimension?: string
  isInLava?: boolean
  onFire?: boolean
  fireResistance?: boolean
  entities?: Record<number, any>
}) {
  const bot: any = new EventEmitter()
  bot._client = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = mcData
  bot.game = { dimension: opts.dimension ?? 'overworld', gameMode: 'survival' }
  bot.health = opts.health ?? 14
  bot.food = opts.food ?? 20
  bot.oxygenLevel = 20
  bot.time = { timeOfDay: 18000 }
  const frId = mcData.effectsByName?.FireResistance?.id ?? mcData.effectsByName?.fire_resistance?.id ?? 12
  bot.entity = {
    id: 1,
    position: new Vec3(opts.pos[0], opts.pos[1], opts.pos[2]),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    height: 1.8,
    eyeHeight: 1.62,
    width: 0.6,
    onGround: true,
    isInWater: false,
    isInLava: !!opts.isInLava,
    metadata: [opts.onFire ? 1 : 0],
    effects: opts.fireResistance ? { [frId]: { id: frId, amplifier: 0, duration: 1200 } } : {}
  }
  bot.entities = { 1: bot.entity, ...(opts.entities || {}) }
  const invItems = (opts.items || []).map((it, idx) => ({
    name: it.name,
    count: it.count,
    type: it.type ?? mcData.itemsByName[it.name]?.id ?? (100 + idx),
    slot: 36 + idx
  }))
  bot.inventory = {
    slots: new Array(46).fill(null),
    items: () => invItems.filter(i => i.count > 0)
  }
  for (const it of invItems) bot.inventory.slots[it.slot] = it
  bot.heldItem = invItems[0] || null
  bot.equip = async (item: any) => { bot.heldItem = item }
  bot.look = async (yaw: number, pitch: number) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch }
  bot.lookAt = async (pt: any) => {
    const eye = bot.entity.position.offset(0, 1.62, 0)
    const dx = pt.x - eye.x
    const dy = pt.y - eye.y
    const dz = pt.z - eye.z
    bot.entity.yaw = Math.atan2(-dx, -dz)
    bot.entity.pitch = Math.atan2(dy, Math.hypot(dx, dz))
  }
  bot.controls = {} as Record<string, boolean>
  bot.setControlState = (k: string, v: boolean) => { bot.controls[k] = v }
  bot.getControlState = (k: string) => !!bot.controls[k]
  bot.clearControlStates = () => { bot.controls = {} }
  bot.stopDigging = () => {}
  bot.pathfinder = { setGoal: () => {}, isMoving: () => false, isMining: () => false, isBuilding: () => false }
  bot.blockAt = (p: any) => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
    const k = `${x},${y},${z}`
    const name = opts.blocks.has(k) ? opts.blocks.get(k)! : (opts.defaultBlock ? opts.defaultBlock(x, y, z) : (y < 0 ? 'stone' : 'air'))
    return makeBlock(name, x, y, z)
  }
  return { bot, invItems }
}

// ---------------------------------------------------------------------------
// W13-3a: Slot 2 unstuck {cause:"in_wall"} lava quench with water_bucket
// ---------------------------------------------------------------------------
test('W13-3a (Slot 2): unstuck prioritizes lava over buried and quenches Overworld lava with water_bucket instead of digging into lava', async () => {
  // Exact Slot 2 (75,0,40) geometry: gravel at feet (75,0,40), lava at head (75,1,40) & (75,2,40), andesite walls around, water_bucket in hand.
  const blocks = new Map<string, string>([
    ['75,-1,40', 'andesite'],
    ['75,0,40', 'gravel'],
    ['75,1,40', 'lava'],
    ['75,2,40', 'lava'],
    ['75,1,39', 'lava'],
    ['75,0,39', 'air'],
    ['74,0,40', 'andesite'], ['76,0,40', 'andesite'], ['75,0,41', 'andesite'],
    ['74,1,40', 'andesite'], ['76,1,40', 'andesite'], ['75,1,41', 'andesite']
  ])
  const { bot, invItems } = makeBot({
    pos: [75.53, 0, 40.68],
    blocks,
    defaultBlock: (_x, y) => (y <= -1 ? 'andesite' : 'air'),
    items: [
      { name: 'water_bucket', count: 1 },
      { name: 'stone_pickaxe', count: 1 },
      { name: 'cobblestone', count: 64 }
    ],
    health: 14,
    isInLava: true,
    onFire: true
  })

  // 1) diagnose must classify feet=gravel + head=lava as 'lava' (NOT 'buried')
  const diag = unstuckDiag.diagnose(bot)
  assert.equal(diag.lava, true)
  assert.equal(diag.buried, true)
  assert.equal(diag.cls, 'lava', 'lava must outrank buried when body is burning in lava')

  // 2) Wire realistic water pour + scoop on activateItem; ensure bot.dig is NEVER called into lava
  let poured = 0
  let scooped = 0
  let dugCalls = 0
  bot.dig = async () => { dugCalls++ }
  bot.activateItem = () => {
    const wb = invItems.find(i => i.name === 'water_bucket' && i.count > 0)
    if (bot.heldItem?.name === 'water_bucket' && wb && wb.count > 0) {
      poured++
      wb.count = 0
      const empty = { name: 'bucket', count: 1, type: mcData.itemsByName.bucket.id, slot: 39 }
      invItems.push(empty)
      bot.heldItem = empty
      blocks.set('75,2,40', 'obsidian')
      blocks.set('75,1,40', 'water')
      blocks.set('75,1,39', 'water')
      blocks.set('75,0,39', 'water')
      bot.entity.isInLava = false
      bot.entity.metadata[0] = 0
    } else if (bot.heldItem?.name === 'bucket') {
      scooped++
      blocks.set('75,1,40', 'air')
      blocks.set('75,1,39', 'air')
      blocks.set('75,0,39', 'air')
      const b = invItems.find(i => i.name === 'bucket' && i.count > 0)
      if (b) b.count = 0
      const wbNew = { name: 'water_bucket', count: 1, type: mcData.itemsByName.water_bucket.id, slot: 36 }
      invItems.push(wbNew)
      bot.heldItem = wbNew
    }
  }

  const session: any = { bot, mcData }
  const ctl: any = { aborted: false, onAbort: [] }
  const r = await unstuckRungs.RUNGS.digOut({ bot, session, ctl, sleep: async () => {} })
  assert.equal(r.applied, true)
  assert.equal((r as any).quenched, true)
  assert.equal(poured, 1, 'digOut must immediately pour water_bucket when inLava')
  assert.equal(dugCalls, 0, 'digOut must abort digging into lava instead of burning')
  assert.equal(bot.entity.isInLava, false)
  assert.ok(scooped >= 0)

  // 3) freeHere must also quench lava with water_bucket immediately when triggered
  blocks.set('75,0,40', 'air')
  blocks.set('75,1,40', 'lava')
  blocks.set('75,1,39', 'lava')
  bot.entity.isInLava = true
  bot.entity.metadata[0] = 1
  if (!invItems.some(i => i.name === 'water_bucket' && i.count > 0)) {
    invItems.push({ name: 'water_bucket', count: 1, type: mcData.itemsByName.water_bucket.id, slot: 36 })
  }
  const beforePour = poured
  const free = await unstuckWatch.freeHere(session, ctl, { log: () => {} })
  assert.equal(free.ok, true)
  assert.equal((free as any).quenched, true)
  assert.equal(poured, beforePour + 1, 'freeHere must invoke quenchLavaWithWater immediately')

  // 4) Negative check: Nether must NEVER attempt water_bucket quench
  blocks.set('75,1,40', 'lava')
  bot.game.dimension = 'the_nether'
  bot.entity.isInLava = true
  if (!invItems.some(i => i.name === 'water_bucket' && i.count > 0)) {
    invItems.push({ name: 'water_bucket', count: 1, type: mcData.itemsByName.water_bucket.id, slot: 36 })
  }
  const netherBefore = poured
  const qNether = await unstuckRungs.quenchIfLavaOrFire({ bot, session, ctl })
  assert.equal(qNether.attempted, false, 'Nether must never pour water')
  assert.equal(poured, netherBefore)
})

test('W13-3a (Slot 2): observeTactics & TacticalSystem yield FreeEmbedded to lava water quench when lava pours in during burial', async () => {
  const blocks = new Map<string, string>([
    ['75,-1,40', 'andesite'],
    ['75,0,40', 'air'],
    ['75,1,40', 'lava'],
    ['74,1,40', 'andesite'], ['76,1,40', 'andesite'], ['75,1,41', 'andesite']
  ])
  const { bot } = makeBot({
    pos: [75.5, 0, 40.5],
    blocks,
    defaultBlock: (_x, y) => (y <= -1 ? 'andesite' : 'air'),
    items: [{ name: 'water_bucket', count: 1 }],
    health: 10,
    isInLava: true,
    onFire: true
  })

  // Simulate Slot 2: stale 2s in_wall receipt (buriedBy returns { name: 'in_wall', block: null }) while lava just poured onto head
  const session: any = {
    bot,
    mcData,
    bus: new EventEmitter(),
    _tacticalInWallAt: gameClock.now(),
    _tacticalInWallDimension: 'overworld',
    _tacticalEmbedded: true,
    autopilot: {
      buriedBy: () => ({ name: 'in_wall', block: null }),
      syncDamageContext: () => {},
      lastHurt: { at: gameClock.now(), type: 'lava', byMob: false, dimension: 'overworld' }
    }
  }

  const st = observeTactics(session)
  assert.ok(st)
  assert.equal(st!.lava, true)
  assert.equal(st!.lavaClimb, true, 'lavaCapabilities must advertise water_quench climb')
  assert.equal(st!.embedded, false, 'lava without fire_resistance must override stale/quenchable burial so TacticalSystem quenches lava')

  // Verify TacticalSystem selects ClimbOut/Flee (NOT FreeEmbedded) and executes water quench
  const picked: string[] = []
  const sys = new TacticalSystem(session, {
    record: () => {},
    execute: async (action) => { picked.push(action.id); return { ok: true, safe: true } }
  })
  try {
    sys.attach(bot)
    sys.update(true)
    await new Promise(r => setImmediate(r))
    assert.ok(picked.length >= 1)
    assert.notEqual(picked[0], 'FreeEmbedded', 'must NOT stay trapped in FreeEmbedded while burning in lava')
    assert.ok(['ClimbOut', 'Flee', 'CreateDistance'].includes(picked[0]), `expected lava escape action, got ${picked[0]}`)
  } finally {
    sys.detach()
  }
})

// ---------------------------------------------------------------------------
// W13-3b: Slot 3 refuge NEVER pillars UP while on_fire or standing on magma_block
// ---------------------------------------------------------------------------
test('W13-3b (Slot 3): pillarPlan & refugeBody NEVER pillar up while on_fire or standing on magma_block, and step off magma first', async () => {
  // 1) Open ground with dirt×36, ZERO foes, bot is on_fire (Slot 3 exact state at hp=7, food=20)
  const flatBlocks = new Map<string, string>()
  const { bot: fireBot } = makeBot({
    pos: [114.5, 68, 83.5],
    blocks: flatBlocks,
    defaultBlock: (_x, y) => (y <= 67 ? 'grass_block' : 'air'),
    items: [{ name: 'dirt', count: 36 }, { name: 'porkchop', count: 5 }],
    health: 7,
    food: 20,
    onFire: true
  })
  const fireSession: any = { bot: fireBot, mcData, journal: { append: () => {} } }

  assert.equal(holdOut.isOnFire(fireBot), true)
  assert.equal(holdOut.pillarPlan(fireBot, 36, [], []), null, 'pillarPlan must return null while on_fire')
  const lookFire = holdOut.refugeLook(fireSession)
  assert.equal(lookFire.onFire, true)
  assert.equal(lookFire.pillar, null, 'refugeLook must set pillar=null while on_fire')
  const choiceFire = holdOut.chooseRefuge(lookFire)
  assert.notEqual(choiceFire.how, 'pillar', 'chooseRefuge must NEVER pick pillar while on_fire')

  // Negative check: with fire_resistance, pillarPlan IS allowed when no shooters/climbers
  const { bot: frBot } = makeBot({
    pos: [114.5, 68, 83.5],
    blocks: flatBlocks,
    defaultBlock: (_x, y) => (y <= 67 ? 'grass_block' : 'air'),
    items: [{ name: 'dirt', count: 36 }],
    health: 12,
    food: 20,
    onFire: true,
    fireResistance: true
  })
  assert.equal(holdOut.isOnFire(frBot), false)
  assert.ok(holdOut.pillarPlan(frBot, 36, [], []), 'pillarPlan remains valid with fire_resistance')

  // 2) Standing on magma_block with dirt×36 and ZERO foes
  const magmaBlocks = new Map<string, string>([['114,67,83', 'magma_block']])
  const { bot: magmaBot } = makeBot({
    pos: [114.5, 68, 83.5],
    blocks: magmaBlocks,
    defaultBlock: (_x, y) => (y <= 67 ? 'netherrack' : 'air'),
    items: [{ name: 'dirt', count: 36 }, { name: 'cooked_porkchop', count: 3 }],
    health: 11,
    food: 20,
    onFire: false
  })
  const magmaSession: any = { bot: magmaBot, mcData, journal: { append: () => {} } }
  assert.equal(holdOut.isOnHotFloor(magmaBot), true)
  assert.equal(holdOut.pillarPlan(magmaBot, 36, [], []), null, 'pillarPlan must return null while standing on magma_block')
  const lookMagma = holdOut.refugeLook(magmaSession)
  assert.equal(lookMagma.hotFloor, true)
  assert.equal(lookMagma.pillar, null)
  assert.equal(holdOut.chooseRefuge(lookMagma).code, 'HOT_FLOOR')

  // 3) Full refugeBody while standing on magma_block: calls director.escapeFire to step off magma first, NEVER pillars
  let escapedMagma = 0
  magmaSession.director = {
    escapeFire: async () => {
      escapedMagma++
      magmaBot.entity.position = new Vec3(115.5, 68, 83.5) // moved onto safe netherrack
      return { status: 'done', detail: { how: 'вышел из огня' } }
    }
  }
  const ctl: any = { aborted: false, onAbort: [] }
  // Heal immediately after stepping off magma so refugeBody finishes quickly in test
  let placedTower = 0
  magmaBot.placeBlock = async () => { placedTower++ }
  const out = await refugeBodyMod.refuge(magmaSession, ctl, { minHp: 10, maxSeconds: 10, why: 'отлёжка: хп 11' })
  assert.ok(escapedMagma >= 1, 'refuge must step off magma_block first via escapeFire')
  assert.notEqual(out.how, 'pillar', 'refuge must NEVER pillar on magma_block')
  assert.equal(placedTower, 0)
})

// ---------------------------------------------------------------------------
// W13-3c: Slot 1 stayIn=true with netherrack×207 builds box IN PLACE instead of fleeing into Drowned
// ---------------------------------------------------------------------------
test('W13-3c (Slot 1): stayIn=true with netherrack×207 on dirt_path builds box IN PLACE instead of fleeing into Drowned', async () => {
  // Exact Slot 1 scenario: standing on dirt_path at (26, 62.9375, 15) with netherrack×207, wooden_pickaxe,
  // a tempting 2-wall cell at (24,63,15) 2 blocks away, and a coastal drowned at 11 blocks (outside melee reach).
  const blocks = new Map<string, string>([
    ['26,62,15', 'dirt_path'],
    ['27,62,15', 'dirt_path'],
    ['25,62,15', 'dirt_path'],
    ['26,62,16', 'dirt_path'],
    ['26,62,14', 'dirt_path'],
    // Existing 2 walls around (24,63,15) that previously lured refugeCell away from (26,63,15)
    ['23,63,15', 'cobblestone'], ['23,64,15', 'cobblestone'],
    ['24,63,14', 'cobblestone'], ['24,64,14', 'cobblestone'],
    ['24,62,15', 'grass_block']
  ])
  const { bot } = makeBot({
    pos: [26.5, 62.9375, 15.5],
    blocks,
    defaultBlock: (_x, y) => (y <= 62 ? 'grass_block' : 'air'),
    items: [
      { name: 'netherrack', count: 207 },
      { name: 'wooden_pickaxe', count: 1 },
      { name: 'stone_sword', count: 1 },
      { name: 'water_bucket', count: 1 }
    ],
    health: 12,
    food: 8
  })
  const session: any = {
    bot,
    mcData,
    playPolicy: { mode: 'speedrun' },
    journal: { append: () => {} }
  }

  // 1) standCellOf resolves dirt_path (y=62.9375) to air cell (26,63,15)
  const stand = holdOut.standCellOf(bot)
  assert.deepEqual({ x: stand.x, y: stand.y, z: stand.z }, { x: 26, y: 63, z: 15 })

  // 2) refugeLook with stayIn=true selects IN-PLACE box (dist=0 at 26,63,15), NOT remote (24,63,15)
  const look = holdOut.refugeLook(session, { stayIn: true })
  assert.equal(look.stayIn, true)
  assert.ok(look.blocks >= 207)
  assert.equal(look.canBreakOut, true, 'wooden_pickaxe breaks netherrack quickly')
  assert.ok(look.cell, 'in-place box plan must exist on dirt_path')
  assert.equal(look.cell.dist, 0, 'stayIn with blocks>=16 must build IN PLACE (dist=0) instead of walking away')
  assert.deepEqual({ x: look.cell.cell.x, y: look.cell.cell.y, z: look.cell.cell.z }, { x: 26, y: 63, z: 15 })

  // 3) chooseRefuge picks 'box' (NOT 'flee' or 'hole')
  const pick = holdOut.chooseRefuge(look)
  assert.equal(pick.how, 'box', `expected box for stayIn with 207 netherrack, got ${pick.how} (${pick.why})`)

  // 4) Run full refugeBody({ stayIn: true }) with realistic jump + block placement: seals box IN PLACE & NEVER flees!
  const baseY = 62.9375
  const origSetControl = bot.setControlState
  bot.setControlState = (k: string, v: boolean) => {
    origSetControl(k, v)
    if (k === 'jump') {
      bot.entity.position.y = v ? baseY + 0.85 : baseY
      bot.entity.onGround = !v
    }
  }
  bot.placeBlock = async (ref: any, face: any) => {
    const p = ref.position.plus(face)
    blocks.set(`${p.x},${p.y},${p.z}`, 'netherrack')
  }
  bot._genericPlace = async (ref: any, face: any) => {
    const p = ref.position.plus(face)
    blocks.set(`${p.x},${p.y},${p.z}`, 'netherrack')
  }
  const ctl: any = { aborted: false, onAbort: [] }
  const res = await refugeBodyMod.refuge(session, ctl, {
    minHp: 20,
    maxSeconds: 15,
    stayIn: true,
    why: 'ночь: вниз здесь нельзя — коробка'
  })
  assert.equal(res.how, 'box', `stayIn with 207 netherrack must build box, got ${res.how} (${res.note})`)
  assert.equal(res.stayed, true, 'stayIn must stay inside the sealed box')
  assert.equal(res.ran || 0, 0, 'must NOT flee into coastal Drowned when building box in place')
  assert.equal(blocks.get('26,65,15'), 'netherrack', 'roof must be sealed over dirt_path box')

  // 5) Even if box placement is impossible/rejected with stayIn=true and 0 foes, NEVER fall through to blind flee!
  const blockedMap = new Map<string, string>([['26,62,15', 'dirt_path']])
  const { bot: bot2 } = makeBot({
    pos: [26.5, 62.9375, 15.5],
    blocks: blockedMap,
    defaultBlock: (_x, y) => (y <= 62 ? 'grass_block' : 'air'),
    items: [
      { name: 'netherrack', count: 207 },
      { name: 'wooden_pickaxe', count: 1 }
    ],
    health: 12,
    food: 8
  })
  bot2.placeBlock = async () => { throw new Error('server rejected') }
  bot2._genericPlace = async () => { throw new Error('server rejected') }
  const session2: any = { bot: bot2, mcData, playPolicy: { mode: 'speedrun' }, journal: { append: () => {} } }
  const res2 = await refugeBodyMod.refuge(session2, { aborted: false, onAbort: [] }, {
    minHp: 20,
    maxSeconds: 10,
    stayIn: true,
    why: 'ночь: вниз здесь нельзя — коробка'
  })
  assert.notEqual(res2.how, 'flee', 'stayIn with 207 blocks and 0 foes must NEVER blindly flee into the night')
})

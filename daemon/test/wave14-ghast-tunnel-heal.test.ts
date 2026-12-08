'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')
import * as holdOut from '../src/survival/hold-out'
import * as refugeBodyMod from '../src/survival/refuge-body'
import * as surfaceBodyMod from '../src/survival/surface-body'

const EMPTY_NAME = /^(air|cave_air|water|lava|flowing_lava|fire|short_grass)$/

function makeBlock (name: string, x: number, y: number, z: number) {
  const empty = EMPTY_NAME.test(name)
  return {
    name,
    type: mcData.blocksByName[name]?.id ?? 1,
    position: new Vec3(x, y, z),
    boundingBox: empty ? 'empty' : 'block',
    shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]],
    metadata: 0,
    diggable: name !== 'bedrock',
    hardness: name === 'bedrock' ? -1 : (name === 'obsidian' ? 50 : 0.4),
    digTime: () => (name === 'obsidian' ? 9400 : name === 'netherrack' ? 150 : 400),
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
  entities?: Record<number, any>
}) {
  const bot: any = new EventEmitter()
  bot._client = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = mcData
  bot.game = { dimension: opts.dimension ?? 'the_nether', gameMode: 'survival' }
  bot.health = opts.health ?? 12
  bot.food = opts.food ?? 18
  bot.oxygenLevel = 20
  bot.time = { timeOfDay: 6000 }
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
    isInLava: false,
    metadata: [0],
    effects: {}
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
    const dx = pt.x - eye.x, dy = pt.y - eye.y, dz = pt.z - eye.z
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
    const name = opts.blocks.has(k) ? opts.blocks.get(k)! : (opts.defaultBlock ? opts.defaultBlock(x, y, z) : (y <= 78 ? 'netherrack' : 'air'))
    return makeBlock(name, x, y, z)
  }
  return { bot, invItems }
}

// ---------------------------------------------------------------------------
// W14-2a: Slot 1 Ghast — blast-resistant filler priority & ridge hole fallback
// ---------------------------------------------------------------------------
test('W14-2a (Slot 1): Nether refuge prioritizes blast-resistant blocks over netherrack and digs hole under Ghast when only fragile netherrack is carried', async () => {
  const ghast = {
    id: 42,
    name: 'ghast',
    type: 'mob',
    position: new Vec3(35.5, 86, 42.5),
    height: 4,
    width: 4,
    isValid: true,
    metadata: []
  }

  // 1) Carrying netherrack×150 + cobblestone×16 + obsidian×4 + iron_pickaxe:
  //    must strictly pick cobblestone (>= 6.0 blast resistance, breakable) ahead of netherrack (0.4) & unbreakable obsidian!
  const blocks1 = new Map<string, string>()
  const { bot: bot1 } = makeBot({
    pos: [35.5, 79, 21.5],
    blocks: blocks1,
    defaultBlock: (_x, y) => (y <= 78 ? 'netherrack' : 'air'),
    items: [
      { name: 'netherrack', count: 150 },
      { name: 'cobblestone', count: 16 },
      { name: 'obsidian', count: 4 },
      { name: 'iron_pickaxe', count: 1 }
    ],
    health: 9,
    dimension: 'the_nether',
    entities: { 42: ghast }
  })
  const session1: any = { bot: bot1, mcData, journal: { append: () => {} } }
  const blast = holdOut.blastResistantFiller(bot1, 10)
  assert.ok(blast)
  assert.equal(blast!.item.name, 'cobblestone', 'cobblestone must beat netherrack and unbreakable obsidian')

  const look1 = holdOut.refugeLook(session1)
  assert.equal(look1.ghastThreat, true)
  assert.equal(look1.blastFiller, 'cobblestone')
  assert.equal(look1.filler, 'cobblestone', 'refugeLook must select blast-resistant cobblestone ahead of netherrack')
  assert.ok(look1.hole, 'solid Nether ridge under Ghast must expose holePlan as fallback')
  assert.equal(holdOut.chooseRefuge(look1).how, 'box', 'with 16 cobblestone, blast-proof box is chosen')

  // Verify takeBox places cobblestone (NOT netherrack!)
  const placedNames: string[] = []
  const baseY = 79
  const origCtrl = bot1.setControlState
  bot1.setControlState = (k: string, v: boolean) => {
    origCtrl(k, v)
    if (k === 'jump') { bot1.entity.position.y = v ? baseY + 0.85 : baseY; bot1.entity.onGround = !v }
  }
  const doPlace = async (ref: any, face: any) => {
    const p = ref.position.plus(face)
    const mat = bot1.heldItem?.name || 'unknown'
    placedNames.push(mat)
    blocks1.set(`${p.x},${p.y},${p.z}`, mat)
  }
  bot1.placeBlock = doPlace
  bot1._genericPlace = doPlace
  const built = await holdOut.takeBox(session1, { aborted: false, onAbort: [] }, look1, () => {})
  assert.ok(built, 'blast-resistant box must seal under Ghast')
  assert.ok(placedNames.length >= 8)
  assert.ok(placedNames.every(n => n === 'cobblestone'), `all placed blocks must be cobblestone, got ${JSON.stringify(placedNames)}`)

  // 2) Carrying ONLY fragile netherrack×150 (no blast-resistant blocks) on a solid ridge under Ghast fire:
  //    chooseRefuge MUST pick 'hole' (dig 2-3 blocks into solid ridge) instead of building a fragile netherrack box!
  const { bot: bot2 } = makeBot({
    pos: [35.5, 79, 21.5],
    blocks: new Map(),
    defaultBlock: (_x, y) => (y <= 78 ? 'netherrack' : 'air'),
    items: [
      { name: 'netherrack', count: 150 },
      { name: 'iron_pickaxe', count: 1 }
    ],
    health: 6,
    dimension: 'the_nether',
    entities: { 42: ghast }
  })
  const session2: any = { bot: bot2, mcData, journal: { append: () => {} } }
  const look2 = holdOut.refugeLook(session2)
  assert.equal(look2.ghastThreat, true)
  assert.equal(look2.blastFiller, null)
  assert.ok(look2.hole, 'solid ridge under Ghast must produce a valid holePlan')
  const pick2 = holdOut.chooseRefuge(look2)
  assert.equal(pick2.how, 'hole', `expected hole under Ghast without blast-resistant blocks, got ${pick2.how} (${pick2.why})`)

  // 3) Negative check: Nether with NO Ghast and ND_NE_REFUGE_HOLE unset keeps hole=null (legacy Nether contract)
  const prevEnv = process.env.ND_NE_REFUGE_HOLE
  delete process.env.ND_NE_REFUGE_HOLE
  try {
    const { bot: bot3 } = makeBot({
      pos: [35.5, 79, 21.5],
      blocks: new Map(),
      defaultBlock: (_x, y) => (y <= 78 ? 'netherrack' : 'air'),
      items: [{ name: 'netherrack', count: 150 }, { name: 'iron_pickaxe', count: 1 }],
      health: 12,
      dimension: 'the_nether'
    })
    const look3 = holdOut.refugeLook({ bot: bot3, mcData })
    assert.equal(look3.ghastThreat, false)
    assert.equal(look3.hole, null)
  } finally {
    if (prevEnv !== undefined) process.env.ND_NE_REFUGE_HOLE = prevEnv
  }
})

// ---------------------------------------------------------------------------
// W14-2b: Slot 4 1×2 tunnel Piglin — immediate 1-2 block corridor plug
// ---------------------------------------------------------------------------
test('W14-2b (Slot 4): 1×2 tunnel with advancing Piglin at d<=4.5 immediately places 2-block corridor plug instead of CORNERED flee loop', async () => {
  // Exact Slot 4 (-53,53,-21) 1×2 netherrack tunnel along Z: walls at x=-54 & x=-52, dead-end at z=-22, open at z=-20..-18.
  const blocks = new Map<string, string>()
  const defaultBlock = (x: number, y: number, z: number) => {
    if (x === -53 && (y === 53 || y === 54) && z >= -21 && z <= -17) return 'air'
    return 'netherrack'
  }
  const piglin = {
    id: 77,
    name: 'piglin',
    type: 'mob',
    position: new Vec3(-52.5, 53, -18.5), // d = 2.5 bl. down the 1×2 tunnel
    height: 1.95,
    width: 0.6,
    isValid: true,
    metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4] // aggressive mob flag
  }
  const { bot } = makeBot({
    pos: [-52.5, 53, -20.9], // inside cell (-53,53,-21)
    blocks,
    defaultBlock,
    items: [
      { name: 'netherrack', count: 206 },
      { name: 'stone_sword', count: 1 },
      { name: 'stone_pickaxe', count: 1 }
    ],
    health: 12,
    food: 18,
    dimension: 'the_nether',
    entities: { 77: piglin }
  })
  // Piglin actively attacking (liveAttacker)
  const session: any = {
    bot,
    mcData,
    autopilot: { lastHurt: { at: Date.now(), sourceId: 77, byMob: true, type: 'mob_attack', dimension: 'the_nether' } },
    journal: { append: () => {} }
  }

  // 1) isCorridorAhead detects the 1×2 tunnel (and rejects open plains)
  assert.equal(holdOut.isCorridorAhead(bot, piglin.position), true, 'must detect 1×2 tunnel ahead toward Piglin')
  const { bot: openBot } = makeBot({
    pos: [0.5, 64, 0.5],
    blocks: new Map(),
    defaultBlock: (_x, y) => (y <= 63 ? 'stone' : 'air'),
    dimension: 'overworld'
  })
  assert.equal(holdOut.isCorridorAhead(openBot, new Vec3(0.5, 64, 3.5)), false, 'open plain must NOT be classified as a 1×2 corridor')

  // 2) Full refugeBody plugs (-53,53,-20) & (-53,54,-20) IMMEDIATELY before failing CORNERED!
  const placedAt: string[] = []
  const placeFn = async (ref: any, face: any) => {
    const p = ref.position.plus(face)
    const k = `${p.x},${p.y},${p.z}`
    placedAt.push(k)
    blocks.set(k, bot.heldItem?.name || 'netherrack')
  }
  bot.placeBlock = placeFn
  bot._genericPlace = placeFn
  const ctl: any = { aborted: false, onAbort: [] }
  const res = await refugeBodyMod.refuge(session, ctl, {
    minHp: 12,
    maxSeconds: 10,
    stayIn: true,
    why: 'tactical BlockOff'
  })
  assert.ok(placedAt.includes('-53,53,-20') && placedAt.includes('-53,54,-20'),
    `expected 2-block corridor plug at -53,53,-20 & -53,54,-20, placed: ${JSON.stringify(placedAt)}`)
  assert.equal(blocks.get('-53,53,-20'), 'netherrack')
  assert.equal(blocks.get('-53,54,-20'), 'netherrack')
  assert.notEqual(res.code, 'CORNERED', `sealed 1×2 tunnel must NOT return CORNERED, got ${JSON.stringify(res)}`)
  assert.equal(res.ran || 0, 0, 'must plug the tunnel immediately without wasting time running into the dead end')
})

// ---------------------------------------------------------------------------
// W14-2c: Slot 2 surface climb low-HP abort & safe eating
// ---------------------------------------------------------------------------
test('W14-2c (Slot 2): surface stops cleanly at hp<=4 (even without food) and at hp<=6 after taking damage, eating safe food when available', async () => {
  // 1) Underground at hp=4, food=10, NO food in inventory (Slot 2 exact lethal state): must stop immediately with lowHp=true!
  const caveBlocks = new Map<string, string>()
  const caveDefault = (x: number, y: number, z: number) => {
    if (x === 80 && z === 27 && (y === -1 || y === 0)) return 'air'
    return 'deepslate'
  }
  const { bot: botLow } = makeBot({
    pos: [80.5, -1, 27.5],
    blocks: caveBlocks,
    defaultBlock: caveDefault,
    items: [{ name: 'stone_pickaxe', count: 1 }, { name: 'cobblestone', count: 64 }],
    health: 4,
    food: 10,
    dimension: 'overworld'
  })
  let dugLow = 0
  botLow.dig = async () => { dugLow++ }
  const rLow = await surfaceBodyMod.surface({ bot: botLow, mcData }, { aborted: false, onAbort: [] }, { timeoutSeconds: 30, preferPillar: true })
  assert.equal(dugLow, 0, 'surface must NOT dig/climb at hp=4')
  assert.equal(rLow.lowHp, true)
  assert.match(String(rLow.stopped || ''), /здоровья 4/, `expected low-HP stop at hp=4, got ${rLow.stopped}`)

  // 2) Starts at hp=12, food=10, no food; takes spider hit mid-climb dropping to hp=6 -> must stop cleanly with lowHp=true!
  const { bot: botHit } = makeBot({
    pos: [80.5, -1, 27.5],
    blocks: new Map(),
    defaultBlock: caveDefault,
    items: [{ name: 'stone_pickaxe', count: 1 }, { name: 'cobblestone', count: 64 }],
    health: 12,
    food: 10,
    dimension: 'overworld'
  })
  let digsHit = 0
  botHit.dig = async (b: any) => {
    digsHit++
    // Simulate Cave Spider hits dropping HP 12 -> 6 during first climb step
    botHit.health = 6
    throw new Error('interrupted by hit')
  }
  const rHit = await surfaceBodyMod.surface({ bot: botHit, mcData }, { aborted: false, onAbort: [] }, { timeoutSeconds: 30, preferPillar: false })
  assert.ok(digsHit >= 1)
  assert.equal(rHit.lowHp, true, 'surface must report lowHp=true after taking damage down to hp=6')
  assert.match(String(rHit.stopped || ''), /здоровья 6/, `expected low-HP stop after damage to hp=6, got ${rHit.stopped}`)

  // 3) At hp=6, food=10 with carried cooked_porkchop and NO visible mobs: eats before stopping/continuing
  const { bot: botEat } = makeBot({
    pos: [80.5, -1, 27.5],
    blocks: new Map(),
    defaultBlock: caveDefault,
    items: [
      { name: 'stone_pickaxe', count: 1 },
      { name: 'cooked_porkchop', count: 3 }
    ],
    health: 5,
    food: 10,
    dimension: 'overworld'
  })
  let ate = 0
  botEat.consume = async () => { ate++; botEat.food = 18 }
  const rEat = await surfaceBodyMod.surface({ bot: botEat, mcData }, { aborted: false, onAbort: [] }, { timeoutSeconds: 30 })
  assert.ok(ate >= 1, 'surface must eat carried safe food when hp<=6, food<20, and safe')
  assert.equal(rEat.lowHp, true)
  assert.match(String(rEat.stopped || ''), /здоровья 5/)
})

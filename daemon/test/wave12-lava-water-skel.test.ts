'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { canQuenchLava, findQuenchFaces, quenchLavaWithWater, lavaCapabilities, climbFromLava, inLava } from '../src/tactics/lava-escape'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { Director } from '../src/director/director'
import * as hold from '../src/survival/hold-out'
import { closeArcherFirst } from '../src/survival/refuge-body'
import * as flee from '../src/flee'

const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)
const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

function blockOf (name: string, pos: Vec3) {
  const b = Block.fromStateId(registry.blocksByName[name].defaultState, 0)
  b.position = pos.clone()
  return b
}

function makeScene (opts: {
  feet?: [number, number, number]
  hp?: number
  food?: number
  dim?: string
  inLava?: boolean
  onFire?: boolean
  items?: Array<[string, number]>
  mobs?: Array<[string, number, number, number]>
  blockName?: (x: number, y: number, z: number) => string
} = {}) {
  const feet = opts.feet ?? [0.5, 64, 0.5]
  const dim = opts.dim ?? 'overworld'
  const blocks = new Map<string, any>()
  const blockName = opts.blockName ?? ((_x, y, _z) => (y <= 63 ? 'stone' : 'air'))
  const getBlock = (p: Vec3) => {
    const v = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    const k = `${v.x},${v.y},${v.z}`
    if (!blocks.has(k)) blocks.set(k, blockOf(blockName(v.x, v.y, v.z), v))
    return blocks.get(k)
  }
  const setBlock = (p: Vec3, name: string) => {
    const v = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    blocks.set(`${v.x},${v.y},${v.z}`, blockOf(name, v))
  }
  const invItems = (opts.items ?? []).map(([name, count], i) => ({
    name,
    count,
    type: registry.itemsByName[name]?.id ?? (100 + i),
    slot: 9 + i,
    metadata: 0
  }))
  const slots: any[] = Array(46).fill(null)

  const bot: any = new EventEmitter()
  bot.version = '1.21.11'
  bot.registry = registry
  bot.health = opts.hp ?? 20
  bot.food = opts.food ?? 20
  bot.game = { dimension: dim, gameMode: 'survival', minY: -64, height: 384 }
  bot.entity = {
    id: 1,
    position: new Vec3(feet[0], feet[1], feet[2]),
    velocity: new Vec3(0, 0, 0),
    onGround: !opts.inLava,
    isInWater: false,
    isInLava: !!opts.inLava,
    height: 1.8,
    width: 0.6,
    eyeHeight: 1.62,
    yaw: 0,
    pitch: 0,
    effects: {},
    metadata: [opts.onFire ? 1 : 0]
  }
  bot.entities = { 1: bot.entity }
  for (let i = 0; i < (opts.mobs ?? []).length; i++) {
    const [name, x, y, z] = opts.mobs![i]
    bot.entities[10 + i] = {
      id: 10 + i,
      name,
      type: 'hostile',
      position: new Vec3(x, y, z),
      velocity: new Vec3(0, 0, 0),
      height: 1.95,
      width: 0.6,
      isValid: true,
      metadata: [],
      equipment: []
    }
  }
  bot.heldItem = invItems[0] ?? null
  bot.inventory = { items: () => invItems, slots }
  bot.blockAt = (p: Vec3) => getBlock(p)
  bot.world = {
    raycast: (from: Vec3, dir: Vec3, dist: number, matcher: any) => {
      for (let t = 0.2; t <= dist; t += 0.2) {
        const pt = from.offset(dir.x * t, dir.y * t, dir.z * t)
        const b = getBlock(pt)
        if (!b) continue
        if (typeof matcher === 'function') {
          const iter = {
            intersect: (shapes: number[][], pos: Vec3) => {
              for (const s of shapes) {
                if (pt.x >= pos.x + s[0] && pt.x <= pos.x + s[3] &&
                    pt.y >= pos.y + s[1] && pt.y <= pos.y + s[4] &&
                    pt.z >= pos.z + s[2] && pt.z <= pos.z + s[5]) {
                  return { pos: pt }
                }
              }
              return null
            }
          }
          if (matcher(b, iter)) return b
        } else if (b.boundingBox === 'block') return b
      }
      return null
    }
  }
  bot.equip = async (item: any) => { bot.heldItem = item }
  bot.look = async (yaw: number, pitch: number) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch }
  bot.lookAt = async () => {}
  bot.setControlState = () => {}
  bot.clearControlStates = () => {}
  bot.getControlState = () => false
  return { bot, mcData, invItems, setBlock }
}

// ---------- W12-3a: SLOT 2 OVERWORLD inLava WATER-BUCKET QUENCH ----------

test('W12-3a (Slot 2): Overworld inLava with water_bucket finds adjacent solid face, quenches lava via quenchLavaWithWater & lavaCapabilities', async () => {
  // Exact Slot 2 geometry at (87, -50, -71): cobblestone under feet, lava in feet+head, deepslate walls east/south & ceiling.
  const scene = makeScene({
    feet: [87.54, -49.8, -70.7],
    hp: 16,
    inLava: true,
    onFire: true,
    items: [['bucket', 1], ['water_bucket', 1], ['cobblestone', 64]],
    blockName: (x, y, z) => {
      if (x === 87 && z === -71 && y === -51) return 'cobblestone'
      if (x === 87 && z === -71 && (y === -50 || y === -49)) return 'lava'
      if (x === 87 && z === -71 && y === -48) return 'deepslate'
      if ((x === 88 || z === -70) && y >= -51 && y <= -48) return 'deepslate'
      return 'air'
    }
  })

  assert.equal(inLava(scene.bot), true)
  assert.equal(canQuenchLava(scene.bot), true, 'must detect Overworld water_bucket quench capability')
  const faces = findQuenchFaces(scene.bot)
  assert.ok(faces.length > 0, 'must find visible adjacent cobblestone/deepslate faces around lava cell')
  assert.deepEqual(lavaCapabilities({ bot: scene.bot }), { potion: false, climb: true, exit: 'water_quench' })

  // Nether must NEVER attempt water_bucket quench.
  const nether = makeScene({
    feet: [0.5, 64, 0.5],
    dim: 'the_nether',
    inLava: true,
    items: [['water_bucket', 1]],
    blockName: (x, y, z) => (y <= 63 ? 'netherrack' : x === 0 && z === 0 && y === 64 ? 'lava' : 'air')
  })
  assert.equal(canQuenchLava(nether.bot), false, 'Nether must never use water_bucket')

  // Simulate pouring water_bucket solidifying lava & extinguishing fire!
  let activatedWith: string | null = null
  let aimedPoint: any = null
  scene.bot.lookAt = async (pt: any) => { aimedPoint = pt }
  scene.bot.activateItem = () => {
    activatedWith = scene.bot.heldItem?.name ?? null
    if (activatedWith === 'water_bucket') {
      const idx = scene.invItems.findIndex(i => i.name === 'water_bucket')
      if (idx >= 0) scene.invItems[idx] = { ...scene.invItems[idx], name: 'bucket' }
      scene.bot.heldItem = scene.invItems[idx]
      scene.setBlock(new Vec3(87, -50, -71), 'water')
      scene.setBlock(new Vec3(87, -49, -71), 'air')
      scene.bot.entity.isInLava = false
      scene.bot.entity.onGround = true
      scene.bot.entity.metadata[0] = 0
    }
  }
  const res = await quenchLavaWithWater({ bot: scene.bot }, { aborted: false })
  assert.equal(res.ok, true, `quenchLavaWithWater must succeed, got ${JSON.stringify(res)}`)
  assert.equal(activatedWith, 'water_bucket', 'must equip and activate water_bucket')
  assert.ok(aimedPoint, 'must aim at a visible solid face before pouring')
  assert.equal(inLava(scene.bot), false, 'bot must be out of lava after quench')
})

test('W92: a submerged bot starts swimming up even when the shore is out of range; the RPC preserves a failed rescue', async () => {
  const { directorMethods } = require('../src/rpc/director')
  const { RUNGS } = require('../src/unstuck')
  const s = makeScene({ feet: [-12.5, 24, 40.5], hp: 16, inLava: true,
    blockName: (_x, y) => y <= 31 ? 'lava' : 'air' })
  s.bot.game.dimension = 'the_nether'
  const ctl = { aborted: false, onAbort: [] }
  const controls = []
  s.bot.setControlState = (key, enabled) => { if (key === 'jump') controls.push(enabled) }
  const result = await RUNGS.swimOutLava({ bot: s.bot, ctl, sleep: async () => { ctl.aborted = true } })
  assert.equal(result.applied, false)
  assert.deepEqual(controls, [true, false])
  const rpc = directorMethods({
    session: { require() {}, runIntent: (_name, run) => run(ctl) },
    director: { escapeFire: async c => { assert.equal(c, ctl); return { status: 'failed', detail: { why: 'берега рядом нет' } } } }
  })
  await assert.rejects(() => rpc.escape_fire(), /берега рядом нет/)
})

test('W12-3a (Slot 2): Director.escapeFire, climbFromLava, and TacticalSystem UseWater/Flee quench Overworld inLava with water_bucket', async () => {
  const buildLavaBot = () => {
    const s = makeScene({
      feet: [87.54, -49.8, -70.7],
      hp: 16,
      inLava: true,
      onFire: true,
      items: [['water_bucket', 1]],
      blockName: (x, y, z) => {
        if (x === 87 && z === -71 && y === -51) return 'cobblestone'
        if (x === 87 && z === -71 && (y === -50 || y === -49)) return 'lava'
        if (x === 88 && y >= -51 && y <= -48) return 'deepslate'
        return 'air'
      }
    })
    let pours = 0
    let scoops = 0
    s.bot.activateItem = () => {
      if (s.bot.heldItem?.name === 'water_bucket') {
        pours++
        s.invItems[0] = { ...s.invItems[0], name: 'bucket' }
        s.bot.heldItem = s.invItems[0]
        s.setBlock(new Vec3(87, -50, -71), 'water')
        s.setBlock(new Vec3(87, -49, -71), 'air')
        s.bot.entity.isInLava = false
        s.bot.entity.onGround = true
        s.bot.entity.metadata[0] = 0
      } else if (s.bot.heldItem?.name === 'bucket') {
        scoops++
        s.invItems[0] = { ...s.invItems[0], name: 'water_bucket' }
        s.bot.heldItem = s.invItems[0]
        s.setBlock(new Vec3(87, -50, -71), 'air')
      }
    }
    return { ...s, getPours: () => pours, getScoops: () => scoops }
  }

  // 1) Director.escapeFire (called by campaign RPC `escape_fire {}`)
  const dScene = buildLavaBot()
  const dir = new Director({ bot: dScene.bot, cfg: {} as any })
  const dirRes = await dir.escapeFire({ aborted: false, onAbort: [] })
  assert.equal(dirRes.status, 'done', 'Director.escapeFire must quench Overworld lava immediately')
  assert.equal(dScene.getPours(), 1)
  assert.equal(inLava(dScene.bot), false)

  // 2) climbFromLava (called by TacticalSystem ClimbOut)
  const cScene = buildLavaBot()
  const climbRes = await climbFromLava({ bot: cScene.bot, bus: { emit () {} } }, { aborted: false })
  assert.equal(climbRes.ok, true)
  assert.equal(climbRes.method, 'water quench')
  assert.equal(cScene.getPours(), 1)

  // 3) TacticalSystem.execute('Flee') & TacticalSystem.execute('UseWater') when state.lava=true
  for (const actionId of ['Flee', 'UseWater'] as const) {
    const tScene = buildLavaBot()
    const sys: any = new TacticalSystem({ bot: tScene.bot, bus: { emit () {} } })
    const res = await sys.execute({ id: actionId, score: 145, reason: 'lava' }, { aborted: false, onAbort: [] }, {
      lava: true, burning: true, water: true, fireResistance: false, enemies: [], health: 16
    })
    assert.equal(tScene.getPours(), 1, `TacticalSystem ${actionId} must pour water_bucket when inLava in Overworld`)
    assert.equal(inLava(tScene.bot), false, `TacticalSystem ${actionId} must leave bot out of lava`)
    assert.ok(res && !res.failed)
  }
})

// ---------- W12-3b: SLOT 4 CAVE SKELETON AT 3.5 BLOCKS ----------

test('W12-3b (Slot 4): straight cave corridor with skeleton at 3.5 blocks sets closeArcherNoCorner, disables outrun flee, and drops 2-block shield wall at low HP', async () => {
  // Straight 1-wide deepslate corridor along X (z=0 open, z=-1 and z=+1 solid deepslate, y=-5 ceiling).
  // Bot at (0.5, -7, 0.5) with hp=6, skeleton at (4.0, -7, 0.5) (3.5 blocks east), 292 cobblestone.
  const cave = makeScene({
    feet: [0.5, -7, 0.5],
    hp: 6,
    food: 20,
    items: [['cobblestone', 292], ['stone_pickaxe', 1], ['stone_sword', 1]],
    mobs: [['skeleton', 4.0, -7, 0.5]],
    blockName: (_x, y, z) => {
      if (y <= -8 || y >= -5) return 'deepslate'
      if (z !== 0) return 'deepslate'
      return 'air'
    }
  })
  const placeImpl = async (ref: any, face: Vec3) => {
    cave.setBlock(ref.position.plus(face), 'cobblestone')
  }
  cave.bot.placeBlock = placeImpl
  cave.bot._genericPlace = placeImpl

  assert.equal(hold.hasQuickLosCorner(cave.bot, new Vec3(4.0, -7, 0.5), 3), false, 'straight 1-wide corridor has no quick LOS corner')
  const look = hold.refugeLook(cave)
  assert.equal(look.closeArcherNoCorner, true, 'refugeLook must flag closeArcherNoCorner in straight tunnel')
  assert.equal(hold.outrun(look, 'box'), false, 'outrun must NOT turn back and run for 2.5-5s down straight tunnel from skeleton at 3.5 bl.')

  // closeArcherFirst at hp=6 with blocks >= 2 immediately drops 2-block cover wall between bot and skeleton!
  const steps: string[] = []
  const rf: any = {
    session: cave,
    ctl: { aborted: false, onAbort: [] },
    bot: cave.bot,
    flee,
    out: {},
    step: (s: string) => steps.push(s),
    a: look,
    pick: hold.chooseRefuge(look)
  }
  const acted = await closeArcherFirst(rf)
  assert.equal(acted, true, 'closeArcherFirst must act at hp=6 with blocks >= 2')
  assert.equal(cave.bot.blockAt(new Vec3(1, -7, 0)).name, 'cobblestone', 'lower wall block placed toward skeleton')
  assert.equal(cave.bot.blockAt(new Vec3(1, -6, 0)).name, 'cobblestone', 'upper wall block placed toward skeleton')
  assert.equal(rf.out.placed, 2)
})

test('W12-3b (Slot 4): healthy armed bot (hp>=12) vs solo close cave skeleton (3.5 bl.) engages melee instead of fleeing, while a real corner breaks LOS in pickDirection', async () => {
  // 1) Straight cave corridor, hp=16, stone_sword, solo skeleton at 3.5 blocks -> closeArcherFirst calls combat.fight!
  const cave = makeScene({
    feet: [0.5, -7, 0.5],
    hp: 16,
    food: 20,
    items: [['stone_sword', 1], ['cobblestone', 64]],
    mobs: [['skeleton', 4.0, -7, 0.5]],
    blockName: (_x, y, z) => {
      if (y <= -8 || y >= -5) return 'deepslate'
      if (z !== 0) return 'deepslate'
      return 'air'
    }
  })
  const combatPath = require.resolve('../src/combat')
  const oldCombat = require.cache[combatPath]
  const origExports = require('../src/combat')
  let foughtTarget: string | null = null
  require.cache[combatPath] = {
    id: combatPath,
    filename: combatPath,
    loaded: true,
    exports: { ...origExports, fight: async (_s: any, _ctl: any, p: any) => { foughtTarget = p.target; return { killed: true } } }
  } as any
  try {
    const look = hold.refugeLook(cave)
    const rf: any = {
      session: cave,
      ctl: { aborted: false, onAbort: [] },
      bot: cave.bot,
      flee,
      out: {},
      step () {},
      a: look,
      pick: hold.chooseRefuge(look)
    }
    const acted = await closeArcherFirst(rf)
    assert.equal(acted, true)
    assert.equal(foughtTarget, '#10', 'armed healthy bot (hp>=12) must melee-close solo skeleton at 3.5 blocks in straight cave')
  } finally {
    if (oldCombat) require.cache[combatPath] = oldCombat
    else delete require.cache[combatPath]
  }

  // 2) Cave with a real 2-block side corner at z=-1..-2 breaking skeleton LOS:
  //    hasQuickLosCorner returns true AND flee.pickDirection prefers ducking into the side corner over running straight down the open tunnel!
  const cornerCave = makeScene({
    feet: [0.5, -7, 0.5],
    hp: 8,
    food: 20,
    mobs: [['skeleton', 4.5, -7, 0.5]],
    blockName: (x, y, z) => {
      if (y <= -8 || y >= -5) return 'deepslate'
      // Main straight east-west tunnel at z=0 (x from -12..+12)
      if (z === 0) return 'air'
      // Side alcove going north at x=0 (z=-1..-4) and turning west (x=-1..-3, z=-2..-3)
      if (x === 0 && z <= -1 && z >= -4) return 'air'
      if (x <= -1 && x >= -3 && z <= -2 && z >= -3) return 'air'
      return 'deepslate'
    }
  })
  assert.equal(hold.hasQuickLosCorner(cornerCave.bot, new Vec3(4.5, -7, 0.5), 3), true, 'side alcove within 3 blocks must be detected as quick LOS corner')
  const hs = flee.hostilesAround(cornerCave.bot, 32)
  const dir = flee.pickDirection(cornerCave.bot, hs)
  assert.ok(dir, 'pickDirection must find escape route')
  assert.ok(dir.dir.z < -0.5, `pickDirection should duck north into LOS-breaking side corner instead of running straight west in full LOS, got dir=(${dir.dir.x.toFixed(2)},${dir.dir.z.toFixed(2)})`)
})

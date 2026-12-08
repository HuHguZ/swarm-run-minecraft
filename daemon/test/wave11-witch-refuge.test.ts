'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as flee from '../src/flee'
import { dangerousNow } from '../src/survival/out-of-water'
import * as hold from '../src/survival/hold-out'
import { hostilesWithin } from '../src/mining/seal'
import * as gameClock from '../src/game-clock'
import { boxBuildCost, threatLevel, type TacticalState } from '../src/tactics/state'
import { observeTactics } from '../src/tactics/minecraft/observe'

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
  items?: Array<[string, number]>
  armor?: Array<[number, string]>
  shield?: boolean
  mobs?: Array<[string, number, number, number]>
  blockName?: (x: number, y: number, z: number) => string
  raycast?: (from: Vec3, dir: Vec3, dist: number, matcher: any) => any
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
  for (const [slot, name] of opts.armor ?? []) {
    slots[slot] = { name, count: 1, type: registry.itemsByName[name]?.id ?? 1, slot, metadata: 0 }
  }
  if (opts.shield) {
    slots[45] = { name: 'shield', count: 1, type: registry.itemsByName.shield?.id ?? 1, slot: 45, metadata: 0 }
  }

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
    onGround: true,
    isInWater: false,
    isInLava: false,
    height: 1.8,
    width: 0.6,
    eyeHeight: 1.62,
    yaw: 0,
    pitch: 0,
    effects: {},
    metadata: []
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
    raycast: opts.raycast ?? ((from: Vec3, dir: Vec3, dist: number, matcher: any) => {
      // Simple stepping raycast across blocks for honest sight tests.
      const step = 0.2
      for (let t = 0.2; t <= dist; t += step) {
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
        } else if (b.boundingBox === 'block') {
          return b
        }
      }
      return null
    })
  }
  bot.equip = async (item: any) => { bot.heldItem = item }
  bot.look = async () => {}
  bot.lookAt = async () => {}
  bot.setControlState = () => {}
  bot.clearControlStates = () => {}
  bot.getControlState = () => false
  return { bot, mcData, setBlock }
}

// ---------- SLOT 4: WITCH CLASSIFICATION & PROTECTION ----------

test('W11-1 (Slot 4): flee.DOCTRINE classifies witch as high-danger ranged (range >= 10, weight >= 8) and shaken holds at 10 blocks', () => {
  assert.ok((flee.DOCTRINE.witch.range ?? 0) >= 10, `witch range should be >= 10, got ${flee.DOCTRINE.witch.range}`)
  assert.ok(flee.DOCTRINE.witch.weight >= 8, `witch weight should be >= 8, got ${flee.DOCTRINE.witch.weight}`)
  assert.ok(flee.DOCTRINE.witch.radius >= 6, `witch radius should be >= 6, got ${flee.DOCTRINE.witch.radius}`)

  // Visible witch at 10 blocks is still within throwing range -> NOT shaken!
  const { bot } = makeScene({ mobs: [['witch', 10.5, 64, 0.5]] })
  const hs = flee.hostilesAround(bot, 32)
  assert.equal(flee.shaken(bot, hs, 8), false, 'visible witch at 10 blocks must NOT be considered shaken')

  // Witch beyond 12 blocks (13.5) with safeDist=12 -> shaken.
  const far = makeScene({ mobs: [['witch', 14.5, 64, 0.5]] })
  assert.equal(flee.shaken(far.bot, flee.hostilesAround(far.bot, 32), 12), true)
})

test('W11-2 (Slot 4): surface dangerousNow NEVER ignores a witch at 2 blocks on shaft rim, and stays honest behind solid rock', () => {
  // Exact Slot 4 rim geometry: bot in 1-deep sand hole at (0, 62, 0), witch on rim at (-1, 63, 0) (~1.4-2.0 blocks away).
  // Strict eye-to-eye ray clips corner of sand block at (-1, 62, 0), while canSeePoint (1.2 forgiveness) sees the witch!
  const rimScene = makeScene({
    feet: [0.5, 62, 0.5],
    mobs: [['witch', -0.5, 63, 0.5]],
    blockName: (x, y, z) => {
      if (y <= 61) return 'sand'
      if (y === 62 && !(x === 0 && z === 0)) return 'sand'
      return 'air'
    }
  })
  const witch = rimScene.bot.entities[10]
  const dist = witch.position.distanceTo(rimScene.bot.entity.position)
  const verdict = dangerousNow(rimScene, { who: witch, dist })
  assert.ok(verdict, `witch at ${dist.toFixed(1)} blocks on shaft rim MUST be dangerous, got ${verdict}`)

  // Honesty check: witch 4 blocks away behind a solid 3-thick stone wall is NOT x-rayed.
  const walledScene = makeScene({
    feet: [0.5, 64, 0.5],
    mobs: [['witch', 4.5, 64, 0.5]],
    blockName: (x, y, _z) => {
      if (y <= 63) return 'stone'
      if (x >= 1 && x <= 3 && y >= 64 && y <= 67) return 'stone'
      return 'air'
    }
  })
  const hiddenWitch = walledScene.bot.entities[10]
  assert.equal(dangerousNow(walledScene, { who: hiddenWitch, dist: 4.0 }), null, 'witch behind solid wall must not be x-rayed')

  // outsideDanger must also keep bot inside shelter when a witch waits within 12 blocks.
  const outside = makeScene({ hp: 20, mobs: [['witch', 9.5, 64, 0.5]] })
  assert.match(hold.outsideDanger(outside.bot, new Vec3(0, 64, 0)) || '', /стрелок/, 'outsideDanger must detect waiting witch within 12 blocks')
})

test('W11-3 (Slot 4): observeTactics & state treat witch as armor- and shield-bypassing ranged threat up to 12 blocks', () => {
  // Full iron armor + shield in hand, visible witch at 10 blocks!
  const s = makeScene({
    hp: 20,
    food: 20,
    items: [['stone_sword', 1], ['cobblestone', 64], ['stone_pickaxe', 1]],
    armor: [[5, 'iron_helmet'], [6, 'iron_chestplate'], [7, 'iron_leggings'], [8, 'iron_boots']],
    shield: true,
    mobs: [['witch', 10.5, 64, 0.5]]
  })
  const st = observeTactics(s as any)!
  assert.ok(st, 'observeTactics should return state')
  const witch = st.enemies.find(e => e.kind === 'witch')
  assert.ok(witch && witch.threatening, 'visible witch at 10 blocks must be threatening')
  assert.equal(st.contact, true, 'witch at 10 blocks must set contact=true (range 12)')
  assert.ok((witch!.hit ?? 0) >= 6, `witch potion hit bypasses iron armor (>= 6), got ${witch!.hit}`)
  assert.ok((st.owRangedApproachHp ?? 0) > 0, 'witch approach must be priced even with a shield (potions bypass shield)')
  assert.ok(st.shelter, 'refuge shelter should be evaluated when witch is in range')

  // boxBuildCost must price witch potion damage (not return undefined).
  const bCost = boxBuildCost([{ kind: 'witch', distance: 0, hit: 6, everyMs: 3000 }], 2400)
  assert.ok(typeof bCost === 'number' && bCost >= 6, `boxBuildCost should price witch, got ${bCost}`)

  // threatLevel escalates to 3 when poisoned with witch in 12 blocks at hp=11.
  const poisonedState: TacticalState = {
    ...st,
    health: 11,
    poison: true
  }
  assert.equal(threatLevel(poisonedState), 3, 'poisoned at hp=11 with witch within 12 blocks must escalate to level 3')
})

// ---------- SLOT 2: SURFACE SKELETON CORNERED ×4 FIX ----------

test('mining keeps the drift open beside a calm enderman and reacts to a scream or a confirmed hit', () => {
  const { bot } = makeScene({ mobs: [['enderman', 4.5, 64, 0.5], ['zombie', 5.5, 64, 0.5]] })
  const enderman = bot.entities[10], zombie = bot.entities[11]
  assert.deepEqual(hostilesWithin(bot, 6), [zombie])
  const creepy = registry.entitiesByName.enderman.metadataKeys.indexOf('creepy')
  enderman.metadata[creepy] = true
  assert.deepEqual(hostilesWithin(bot, 6), [enderman, zombie])
  enderman.metadata[creepy] = false
  bot._ndGuard = { session: { bot, lastAttacker: { id: enderman.id, at: gameClock.now() } } }
  assert.deepEqual(hostilesWithin(bot, 6), [enderman, zombie])
})

test('a miner retreats along the cave floor when a zombie reaches the ledge before the box closes', () => {
  const scene = makeScene({
    hp: 17, items: [['cobblestone', 406], ['stone_pickaxe', 1]],
    mobs: [['zombie', 4.7, 64, 0.5]],
    blockName: (x, y, z) => y <= 63 && z === 0 ? 'stone' : 'air'
  })
  const a = hold.refugeLook(scene, { stayIn: true })
  assert.equal(a.cell.ledge, true)
  assert.equal(a.cell.footings.length, 2)
  assert.equal(hold.chooseRefuge(a).how, 'box')
  assert.equal(hold.outrun(a, 'box'), true)
})

test('a miner in a roofed niche can close its only doorway before running towards the skeleton', () => {
  const scene = makeScene({
    hp: 20, shield: true, items: [['oak_planks', 8], ['stone_pickaxe', 1]],
    mobs: [['skeleton', 3.1, 64, .5], ['zombie', 4.5, 64, .5]],
    blockName: (x, y, z) => y < 64 || y >= 66 || x < 0 || z !== 0 ? 'stone' : 'air'
  })
  const a = hold.refugeLook(scene, { stayIn: true })
  assert.equal(a.sealDoor, true)
  assert.equal(a.cell.blocks, 2)
  assert.equal(hold.chooseRefuge(a).how, 'box')
  assert.equal(hold.outrun(a, 'box'), false)
  scene.bot.entities[11].position.x = 1.5
  assert.equal(hold.refugeLook(scene, { stayIn: true }).sealDoor, false, 'the doorway is already occupied')
})

test('W11-4 (Slot 2): 1x1 sky-pillar top with 215 cobblestone + skeleton chooses ledge box (NOT NO_BLOCKS/flee/pillar)', () => {
  // Exact Slot 2 geometry: bot on a 1x1 cobblestone pillar at (89, 62, -43), air all around down to y=41,
  // 215 cobblestone + stone pickaxe, skeleton at 9.5 blocks shooting arrows!
  const s = makeScene({
    feet: [89.5, 62, -42.5],
    hp: 9,
    food: 20,
    items: [['cobblestone', 215], ['stone_pickaxe', 1], ['stone_sword', 1]],
    mobs: [['skeleton', 80.5, 64, -42.5]],
    blockName: (x, y, z) => {
      if (y <= 41) return 'stone'
      if (x === 89 && z === -43 && y <= 61) return 'cobblestone'
      return 'air'
    }
  })
  const a = hold.refugeLook(s)
  assert.ok(a.cell && a.cell.ledge === true, 'refugeLook must produce a ledgeBoxPlan on a 1x1 sky-pillar')
  assert.equal(a.cell.footings.length, 4, 'all 4 sides of a 1x1 pillar need footings')
  assert.equal(a.cell.dist, 0, 'ledge box is right at feet')
  assert.ok(a.cell.blocks <= 14, `ledge box should cost <= 14 blocks, got ${a.cell.blocks}`)
  const choice = hold.chooseRefuge(a)
  assert.equal(choice.how, 'box', `must choose box on pillar with 215 blocks, got ${choice.how}: ${choice.why}`)
  assert.equal(hold.outrun(a, 'box'), false, 'must NOT waste 2.5s running off a 1x1 pillar before building ledge box')

  // Even if skeleton momentarily loses LOS (inSight=false), pillarPlan must NEVER allow building an open pillar in front of a skeleton!
  const hiddenSkele = makeScene({
    feet: [0.5, 64, 0.5],
    hp: 9,
    items: [['cobblestone', 6]], // too few for a box, enough for a 4-block pillar
    mobs: [['skeleton', 8.5, 64, 0.5]],
    raycast: () => blockOf('stone', new Vec3(4, 64, 0))
  })
  const hiddenLook = hold.refugeLook(hiddenSkele)
  assert.equal(hiddenLook.pillar, null, 'pillarPlan must refuse open pillar when a skeleton is within firing range even if momentarily occluded')
  assert.notEqual(hold.chooseRefuge(hiddenLook).how, 'pillar')
})

test('W11-5 (Slot 2): distant box cell across a ravine gap is rejected in favor of local ledgeBoxPlan at feet', () => {
  // Bot stands at (0, 62, 0) on a 1x1 pillar; flat solid ground exists 3 blocks away at (-3, 62, 0) across a 2-block deep chasm!
  const s = makeScene({
    feet: [0.5, 62, 0.5],
    hp: 6,
    items: [['cobblestone', 209], ['stone_pickaxe', 1]],
    mobs: [['skeleton', 5.5, 62, 0.5]],
    blockName: (x, y, z) => {
      if (y <= 41) return 'stone'
      if (x === 0 && z === 0 && y <= 61) return 'cobblestone'
      if (x <= -3 && y <= 61) return 'stone'
      return 'air'
    }
  })
  assert.equal(hold.ledgePathClear(s.bot, new Vec3(0, 62, 0), new Vec3(-3, 62, 0)), false, 'ravine gap must not be considered straight-line walkable')
  const a = hold.refugeLook(s)
  assert.ok(a.cell && a.cell.ledge === true && a.cell.dist === 0, 'must build ledge box at feet instead of walking across a ravine chasm')
  assert.equal(hold.chooseRefuge(a).how, 'box')
})

test('W11-6 (Slot 2): pickDirection finds 1-block LOS-breaking step on narrow shelf & emergencyCoverWall shields against skeleton when box impossible', async () => {
  // Narrow 2-block shelf at (0, 64, 0) and (1, 64, 0) with a stone pillar at (1, 64..65, 1) blocking skeleton at (1, 64, 8)!
  // Everywhere else drops 10 blocks -> no 2-block run exists, only 1-block step east to (1, 64, 0) behind cover.
  const shelf = makeScene({
    feet: [0.5, 64, 0.5],
    hp: 8,
    mobs: [['skeleton', 1.5, 64, 8.5]],
    blockName: (x, y, z) => {
      if (y <= 50) return 'stone'
      if ((x === 0 || x === 1) && z === 0 && y === 63) return 'stone'
      if (x === 1 && z === 1 && (y === 63 || y === 64 || y === 65)) return 'stone'
      return 'air'
    }
  })
  const hs = flee.hostilesAround(shelf.bot, 32)
  const dir = flee.pickDirection(shelf.bot, hs)
  assert.ok(dir, 'pickDirection must find the 1-block step behind cover on a narrow shelf instead of returning null (CORNERED)')
  assert.ok(dir.dir.x > 0.5, `1-block escape should step east behind the stone pillar, got dir=(${dir.dir.x.toFixed(2)},${dir.dir.z.toFixed(2)})`)

  // emergencyCoverWall places a 2-block shield wall toward skeleton even when a full 4-wall box is impossible (e.g. only 3 blocks).
  const wallScene = makeScene({
    feet: [0.5, 64, 0.5],
    hp: 6,
    items: [['cobblestone', 3]],
    mobs: [['skeleton', 8.5, 64, 0.5]]
  })
  // Stub placeBlock / _genericPlace to materialize placed blocks in the scene map cleanly.
  const placeImpl = async (ref: any, face: Vec3) => {
    const targetPos = ref.position.plus(face)
    wallScene.setBlock(targetPos, 'cobblestone')
  }
  wallScene.bot.placeBlock = placeImpl
  wallScene.bot._genericPlace = placeImpl
  const shooter = flee.hostilesAround(wallScene.bot, 16)[0]
  const steps: string[] = []
  const res = await hold.emergencyCoverWall(wallScene, { aborted: false, onAbort: [] }, shooter, s => steps.push(s))
  assert.equal(res.placed, 2, 'emergencyCoverWall must place 2 blocks between bot and skeleton')
  assert.equal(res.blocked, true, '2-block shield wall must break skeleton line of sight')
  assert.equal(wallScene.bot.blockAt(new Vec3(1, 64, 0)).name, 'cobblestone')
  assert.equal(wallScene.bot.blockAt(new Vec3(1, 65, 0)).name, 'cobblestone')
})

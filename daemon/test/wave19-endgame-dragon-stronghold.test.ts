'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Vec3 } from 'vec3'

const digDown: typeof import('../src/dragon/dig-down-to') = require('../src/dragon/dig-down-to')
const pillarPlan: typeof import('../src/dragon/pillar-plan') = require('../src/dragon/pillar-plan')
const bedsPlan: typeof import('../src/dragon/pillar-run/beds-plan') = require('../src/dragon/pillar-run/beds-plan')
const perchMod: typeof import('../src/dragon/pillar-run/perch') = require('../src/dragon/pillar-run/perch')
const walkMod: typeof import('../src/dragon/pillar-run/walk') = require('../src/dragon/pillar-run/walk')
const sightZones: typeof import('../src/dragon/pillar-run/sight-zones') = require('../src/dragon/pillar-run/sight-zones')
const descent: typeof import('../src/endportal-descent') = require('../src/endportal-descent')
const epCommon: typeof import('../src/endportal/common') = require('../src/endportal/common')

const ROOT = path.resolve(__dirname, '..')

const mcData = require('minecraft-data')('1.21.11')

function makeBlock (name: string, x: number, y: number, z: number) {
  const def = mcData.blocksByName[name]
  const solid = name !== 'air' && name !== 'cave_air' && name !== 'water' && name !== 'lava' && name !== 'fire'
  const isBed = /_bed$/.test(name)
  return {
    name,
    type: def ? def.id : (name === 'air' ? 0 : 1),
    stateId: def ? def.defaultState : (name === 'air' ? 0 : 1),
    boundingBox: solid ? 'block' : 'empty',
    shapes: isBed ? [[0, 0, 0, 1, 0.5625, 1]] : solid ? [[0, 0, 0, 1, 1, 1]] : [],
    position: new Vec3(x, y, z),
    getProperties: () => ({})
  }
}

test('W19-1: blind meleeSpot prefers closest side and dragonStepCost(melee) allows meleePad 1.15 while blocking 1.05', () => {
  const dragonPos = new Vec3(0.5, 64, 0.5)
  const headC = new Vec3(0.5, 64.5, -4.0) // dragon facing -Z
  const parts: any = {
    pos: dragonPos,
    dir: new Vec3(0, 0, -1),
    headC,
    head: { min: headC.offset(-0.5, -0.5, -0.5), max: headC.offset(0.5, 0.5, 0.5) },
    neck: { min: new Vec3(-0.5, 64, -3.2), max: new Vec3(1.5, 65, -2.2) },
    body: { min: new Vec3(-1.5, 63.5, -1.5), max: new Vec3(2.5, 66.5, 2.5) }
  }
  // Bot stands on the +X side of the head (closer to x=3, z=-4 than front z=-7).
  const bot: any = {
    entity: { id: 1, position: new Vec3(4.5, 63, -3.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities: {},
    blockAt (p: Vec3) {
      const y = Math.floor(p.y)
      if (y <= 62) return makeBlock('end_stone', Math.floor(p.x), y, Math.floor(p.z))
      return makeBlock('air', Math.floor(p.x), y, Math.floor(p.z))
    }
  }
  const d: any = { id: 999191, name: 'ender_dragon', position: dragonPos, yaw: 0, metadata: {} }
  const spot = pillarPlan.meleeSpot(bot, d, parts, { blind: true })
  assert.ok(spot, 'blind meleeSpot should find a valid cell')
  assert.ok(spot.ground.x > 1, `blind meleeSpot should choose closer +X side near bot, got ${spot.ground.toString()}`)

  // Populate zonesCache via a sitting dragon entity on bot so dragonStepCost checks real parts
  const dragonEnt: any = {
    id: 999192,
    name: 'ender_dragon',
    position: dragonPos,
    yaw: 0,
    isValid: true,
    metadata: { 16: digDown.PHASE.SCANNING }
  }
  bot.entities = { 999192: dragonEnt }
  bot.registry = { entitiesByName: { ender_dragon: { metadataKeys: new Array(17).fill('x').map((_, i) => i === 16 ? 'phase' : `k${i}`) } } }
  // Make dragon blind so sweep does not interfere
  const rec = sightZones.sitState(dragonEnt, digDown.PHASE.SCANNING, digDown.gameClock.now() - 2000)
  if (rec) { rec.blind = true; rec.nearAt = digDown.gameClock.now() - 2000 }
  walkMod.zonesCache.t = 0
  const realParts = digDown.partsOf(bot, dragonEnt, null)
  const sp2 = pillarPlan.meleeSpot(bot, dragonEnt, realParts, { blind: true })
  assert.ok(sp2, 'meleeSpot with real dragon parts should exist')
  const costMelee = walkMod.dragonStepCost(bot, sp2.ground.floored(), { melee: true })
  assert.equal(costMelee, 0, 'melee mode dragonStepCost must NOT penalize valid meleeSpot cell')
  // Directly inside head hurt box (<= 1.05) must still be penalized 200
  const insideHead = realParts.headC.floored()
  const costInside = walkMod.dragonStepCost(bot, insideHead, { melee: true })
  assert.equal(costInside, 200, 'melee mode dragonStepCost must still block real 1.05 head hurt box')
})

test('W19-2: perchAttack aborts cleanly if dragon takes off during approach (no phantom reached:true hits:0)', async () => {
  let ph = digDown.PHASE.SCANNING
  const dragonPos = new Vec3(0.5, 64, 0.5)
  const dragonEnt: any = {
    id: 999193,
    name: 'ender_dragon',
    position: dragonPos,
    yaw: 0,
    isValid: true,
    metadata: { 9: 40, 16: ph }
  }
  const bot: any = {
    entity: { id: 2, position: new Vec3(10.5, 63, -4.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    health: 20,
    food: 20,
    heldItem: { name: 'iron_sword', type: 1 },
    entities: { 999193: dragonEnt },
    inventory: { items: () => [{ name: 'iron_sword', type: 1, count: 1 }, { name: 'cobblestone', type: 2, count: 32 }], slots: [] },
    registry: mcData,
    _client: { on () {}, removeListener () {}, write () {} },
    on () {},
    removeListener () {},
    once (_ev: string, fn: any) { setTimeout(fn, 1) },
    setControlState () {},
    getControlState () { return false },
    clearControlStates () {},
    lookAt: async () => {},
    equip: async () => {},
    attack () {},
    pathfinder: {
      setMovements () {},
      setGoal () {},
      goto: async () => {
        // Dragon takes off while walking
        ph = digDown.PHASE.HOLDING
        dragonEnt.metadata[16] = ph
        throw new Error('stopped')
      }
    },
    blockAt (p: Vec3) {
      const y = Math.floor(p.y)
      if (y <= 62) return makeBlock('end_stone', Math.floor(p.x), y, Math.floor(p.z))
      return makeBlock('air', Math.floor(p.x), y, Math.floor(p.z))
    }
  }
  const rec = sightZones.sitState(dragonEnt, digDown.PHASE.SCANNING, digDown.gameClock.now() - 1000)
  if (rec) rec.blind = true
  const stats: any = { perches: [], dodges: {}, dmg: 0, melee: 0 }
  const ctl: any = { aborted: false, onAbort: [], beds: false }
  const track = { tick: () => dragonEnt, vel: () => new Vec3(0, 0, 0) }
  await perchMod.perchAttack({ bot }, ctl, {}, stats, track)
  assert.equal(stats.perches.length, 1)
  assert.notEqual(stats.perches[0].reached, true, 'must NOT mark reached:true after dragon already took off')
  assert.equal(stats.perches[0].why, 'уже взлетел')
})

test('W19-3: bedsBuild places 1-block support under W when crater removed it and bedsLayout checks W placeability', async () => {
  // World with ground at y=62 EXCEPT crater hole at W=(1,62,0) (under wall W=(1,63,0))
  const world = new Map<string, string>()
  const key = (x: number, y: number, z: number) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
  for (let x = -4; x <= 6; x++) {
    for (let z = -4; z <= 4; z++) {
      world.set(key(x, 61, z), 'end_stone')
      world.set(key(x, 62, z), 'end_stone')
    }
  }
  // Blow crater directly under W=(1,62,0)
  world.set(key(1, 62, 0), 'air')
  // Bed already sitting at F=(2,63,0) and H=(3,63,0) (reuse=true to focus on wall support)
  world.set(key(2, 63, 0), 'red_bed')
  world.set(key(3, 63, 0), 'red_bed')

  const placedLog: string[] = []
  const bot: any = {
    entity: { id: 3, position: new Vec3(0.28, 63, 0.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities: {},
    heldItem: { name: 'cobblestone', type: 4, count: 32 },
    inventory: { items: () => [{ name: 'cobblestone', type: 4, count: 32 }], slots: [] },
    registry: mcData,
    getControlState () { return false },
    setControlState () {},
    clearControlStates () {},
    once (_ev: string, fn: any) { fn() },
    equip: async (it: any) => { bot.heldItem = it },
    lookAt: async () => {},
    _placeBlockWithOptions: async (ref: any, face: Vec3) => {
      const target = ref.position.plus(face)
      const k = key(target.x, target.y, target.z)
      world.set(k, 'cobblestone')
      placedLog.push(k)
    },
    blockAt (p: Vec3) {
      const k = key(p.x, p.y, p.z)
      const name = world.get(k) || 'air'
      return makeBlock(name, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    }
  }
  const plan: any = {
    B: { x: 0, z: 0 },
    W: { x: 1, z: 0 },
    F: { x: 2, z: 0 },
    H: { x: 3, z: 0 },
    D: { x: 1, z: 0 },
    y: 63,
    feet: new Vec3(0.28, 63, 0.5),
    fills: [],
    reuse: true
  }
  const stats: any = {}
  const res = await pillarPlan.bedsBuild({ bot }, { aborted: false }, stats, plan)
  assert.equal(res.ok, true, `bedsBuild should repair crater under W and place wall, got: ${JSON.stringify(res)}`)
  assert.deepEqual(placedLog, ['1,62,0', '1,63,0'], 'must place 1-block support at W.y-1 before shield wall at W.y')

  // Verify beds-plan.ts checks W placeability before picking a bed layout
  const bedsPlanSrc = fs.readFileSync(path.join(ROOT, 'src', 'dragon', 'pillar-run', 'beds-plan.ts'), 'utf8')
  assert.match(bedsPlanSrc, /заслон не встанет/, 'bedsLayout must validate wall W fillPlaceable upfront')
})

test('W19-4: End underground hasEndCeiling + digUpThrough(anywhere) and crystalWait failed-move blacklisting', async () => {
  const world = new Map<string, string>()
  const key = (x: number, y: number, z: number) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
  // Bot underground at (15, 49, 0) inside End island (ceiling at y=51..53, surface at y=54)
  for (let x = 13; x <= 17; x++) {
    for (let z = -2; z <= 2; z++) {
      world.set(key(x, 48, z), 'end_stone')
      for (let y = 51; y <= 53; y++) world.set(key(x, y, z), 'end_stone')
    }
  }
  const bot: any = {
    entity: { id: 4, position: new Vec3(15.5, 49, 0.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities: {},
    heldItem: { name: 'iron_pickaxe', type: 10, count: 1 },
    inventory: { items: () => [{ name: 'iron_pickaxe', type: 10, count: 1 }, { name: 'cobblestone', type: 4, count: 32 }], slots: [] },
    setControlState () {},
    getControlState () { return false },
    clearControlStates () {},
    stopDigging () {},
    equip: async (it: any) => { bot.heldItem = it },
    dig: async (b: any) => { world.set(key(b.position.x, b.position.y, b.position.z), 'air') },
    blockAt (p: Vec3) {
      const k = key(p.x, p.y, p.z)
      return makeBlock(world.get(k) || 'air', Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    }
  }
  assert.equal(digDown.hasEndCeiling(bot), true, 'must detect end_stone ceiling underground near center')
  // Inside portal fountain (< 5 blocks from center) should NOT trigger hasEndCeiling
  bot.entity.position = new Vec3(0.5, 49, 0.5)
  assert.equal(digDown.hasEndCeiling(bot), false, 'must ignore portal center < 5 bl.')
  bot.entity.position = new Vec3(15.5, 49, 0.5)

  // Verify crystalWait blacklists failed move spots and fight-beds escalates stuck crystalWait to destroyCrystals
  const crysSrc = fs.readFileSync(path.join(ROOT, 'src', 'dragon', 'pillar-run', 'crystals.ts'), 'utf8')
  const fbSrc = fs.readFileSync(path.join(ROOT, 'src', 'dragon', 'pillar-run', 'fight-beds.ts'), 'utf8')
  const routeSrc = fs.readFileSync(path.join(ROOT, 'src', 'dragon', 'dragon', 'route.ts'), 'utf8')
  assert.match(crysSrc, /C\.bad\.push\(spot\.feet\)/, 'crystalWait must blacklist unreachable spot.feet when move fails')
  assert.match(crysSrc, /C\.failMoves\s*=\s*\(C\.failMoves \|\| 0\) \+ 1/, 'crystalWait must count consecutive failed moves')
  assert.match(fbSrc, /hasEndCeiling\(bot\)/, 'fight-beds must dig up if underground')
  assert.match(fbSrc, /crysStuck/, 'fight-beds must escalate stuck crystalWait to destroyCrystals')
  assert.match(routeSrc, /digUpThrough\(session, ctl, 24, \{ anywhere: true \}\)/, 'dfCenter must escape underground tunnel before fight')
})

test('W19-5: stronghold falling sand physics guard in endportal-descent.ts', async () => {
  assert.equal(descent.FALLING_BLOCK.test('sand'), true)
  assert.equal(descent.FALLING_BLOCK.test('red_sand'), true)
  assert.equal(descent.FALLING_BLOCK.test('gravel'), true)
  assert.equal(descent.FALLING_BLOCK.test('sandstone'), false, 'sandstone is NOT a falling block')

  // Simulate digging sand at (10, 55, 10) while a falling_block entity lands after 200ms and refills (10, 55, 10)
  const world = new Map<string, string>()
  const key = (x: number, y: number, z: number) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
  world.set(key(10, 55, 10), 'sand')
  world.set(key(10, 56, 10), 'sand')
  let digCalls = 0
  const bot: any = {
    game: { minY: -64, height: 384, dimension: 'overworld' },
    world: {
      getColumn: (cx: number, cz: number) => ({
        getBlockStateId: (p: any) => {
          const x = (cx << 4) + p.x
          const z = (cz << 4) + p.z
          const name = world.get(key(x, p.y, z)) || 'air'
          return mcData.blocksByName[name]?.defaultState ?? 0
        }
      })
    },
    entity: { id: 5, position: new Vec3(9.5, 55, 10.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities: {},
    inventory: { items: () => [{ name: 'iron_pickaxe', type: 10, count: 1 }], slots: [] },
    registry: mcData,
    digTime: () => 250,
    equip: async () => {},
    dig: async (b: any) => {
      digCalls++
      world.set(key(b.position.x, b.position.y, b.position.z), 'air')
      if (digCalls === 1) {
        // Sand above turns into falling_block entity and lands into (10,55,10) after 180ms
        world.set(key(10, 56, 10), 'air')
        bot.entities[77] = { id: 77, name: 'falling_block', position: new Vec3(10.5, 56.1, 10.5), isValid: true }
        setTimeout(() => {
          delete bot.entities[77]
          world.set(key(10, 55, 10), 'sand')
        }, 180)
      }
    },
    blockAt (p: Vec3) {
      const k = key(p.x, p.y, p.z)
      return makeBlock(world.get(k) || 'air', Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    }
  }
  // Override eyes.seesNow check indirectly: bot is directly next to (10,55,10) with air between
  const res = await descent.digCell(bot, mcData, new Vec3(10, 55, 10), { aborted: false })
  assert.equal(res.ok, true)
  assert.equal(digCalls, 2, 'digCell must wait >180ms for falling_block sand to land and dig the refilled sand too')

  // Test clearOwnHeadIfSuffocating digs solid block in bot head cell
  world.set(key(9, 56, 10), 'sand')
  const freed = await descent.clearOwnHeadIfSuffocating(bot, mcData)
  assert.equal(freed, true)
  assert.equal(world.get(key(9, 56, 10)), 'air', 'clearOwnHeadIfSuffocating must clear suffocating head block')
})

test('W19-6: stronghold corridor lava avoidance + stages/end.ts tactical resume contract', () => {
  const world = new Map<string, string>()
  const key = (x: number, y: number, z: number) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`
  world.set(key(5, 40, 5), 'lava')
  world.set(key(6, 40, 5), 'stone_bricks')
  world.set(key(8, 40, 5), 'stone_bricks')
  const bot: any = {
    entity: { position: new Vec3(6.5, 41, 5.5), yaw: 0, pitch: 0 },
    registry: { blocksByName: { infested_stone_bricks: { id: 99, name: 'infested_stone_bricks' } } },
    pathfinder: { movements: { blocksCantBreak: new Set<number>(), exclusionAreasStep: [] as any[] } },
    blockAt (p: Vec3) {
      const k = key(p.x, p.y, p.z)
      return makeBlock(world.get(k) || 'air', Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    }
  }
  assert.equal(epCommon.lavaStepCost(bot, new Vec3(5, 41, 5)), Infinity, 'cell directly over visible lava must have Infinity cost')
  assert.equal(epCommon.lavaStepCost(bot, new Vec3(6, 41, 5)), 150, 'cell orthogonally adjacent to visible lava must have +150 penalty')
  assert.equal(epCommon.lavaStepCost(bot, new Vec3(8, 41, 5)), 0, 'safe corridor cell away from lava must have 0 cost')

  const restore = epCommon.noInfested(bot)
  assert.equal(bot.pathfinder.movements.exclusionAreasStep.length, 1, 'noInfested must register lava exclusionAreasStep')
  restore()
  assert.equal(bot.pathfinder.movements.exclusionAreasStep.length, 0, 'restore must cleanly remove lava exclusionAreasStep')

  // Verify stages/end.ts propagates STRATEGY_INTERRUPTED on TACTICAL interrupts and avoids colliding `const progressed`
  const endStageSrc = fs.readFileSync(path.join(ROOT, 'campaign', 'stages', 'end.ts'), 'utf8')
  assert.match(endStageSrc, /STRATEGY_INTERRUPTED: разведка крепости прервана тактикой/, 'stronghold stage must throw strategyInterrupted on TACTICAL')
  assert.match(endStageSrc, /known\.stronghold\.entered = true/, 'stronghold stage must record stronghold entry progress')
  assert.doesNotMatch(endStageSrc, /\bconst progressed\s*=/, 'must not shadow const progressed checked by intelligence-bastion-state.test.ts')
})

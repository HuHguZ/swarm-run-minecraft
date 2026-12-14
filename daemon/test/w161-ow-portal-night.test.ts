'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import * as pathing from '../src/session/pathing'
import { campaignVm, campaignSocket, daemonReply } from './campaign-source'

const registry = (require('prismarine-registry') as typeof import('prismarine-registry'))('1.21.11')
const Block = (require('prismarine-block') as typeof import('prismarine-block'))(registry)

// W161-1 (w160-l3-fullrun s1@35m): pathfinder with diamond_pickaxe MUST NOT break obsidian / portal frames / spawner
test('W161-1: pathing updateMovements protects obsidian, nether_portal, end_portal_frame, and spawner in blocksCantBreak', () => {
  const items = [{ name: 'diamond_pickaxe', type: registry.itemsByName.diamond_pickaxe.id, count: 1, slot: 36 }]
  const slots = Array(46).fill(null)
  slots[36] = items[0]
  const bot: any = {
    version: '1.21.11', registry, health: 20, food: 20, entities: {},
    game: { dimension: 'overworld', gameMode: 'survival', minY: -64, height: 384 },
    entity: { id: 1, position: new Vec3(38.5, -53, -24.5), velocity: new Vec3(0, 0, 0), onGround: true, effects: {} },
    inventory: { items: () => items, slots }, _ndFallGuard: { barAt: 0 },
    blockAt (pos: any) {
      const p = pos.floored()
      const b = Block.fromStateId(registry.blocksByName.stone.defaultState, 0)
      b.position = p
      return b
    },
    pathfinder: { movements: null as any, bestHarvestTool: () => null, isMoving: () => false, setMovements (m: any) { this.movements = m } }
  }
  const s: any = Object.assign({ bot, surfaceWalk: false, surfaceStrict: false, pathGoalY: null,
    bridgeWanted: false, sprintWanted: false, stuckCells: new Map() }, pathing)
  s.updateMovements(true)
  const cantBreak: Set<number> = bot.pathfinder.movements.blocksCantBreak
  assert.ok(cantBreak, 'blocksCantBreak must exist on movements')
  for (const name of ['obsidian', 'crying_obsidian', 'nether_portal', 'end_portal_frame', 'end_portal', 'spawner']) {
    const id = registry.blocksByName[name]?.id
    assert.ok(id !== undefined, `block ${name} must exist in 1.21.11 registry`)
    assert.equal(cantBreak.has(id), true, `movements.blocksCantBreak must protect ${name} (id=${id}) from diamond_pickaxe pathing`)
  }
})

// W161-2a (w160-l3-fullrun s3@51m): ND_OW_NIGHT_KIT must NOT exit a surface night box (y=67) to cast at surface lava (y=66)
test('W161-2a: loopNight ND_OW_NIGHT_KIT refuses surface lava (y>=50) from a surface night box', async () => {
  const state: any = {
    health: 20, food: 20, dimension: 'overworld',
    pos: { x: 121, y: 67, z: 102 },
    inventory: { iron_pickaxe: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 64 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = {
    surface: false, night: true, dusk: false, foes: 0, inWater: false, tod: 15000,
    work: { sealed: true, walls: 4, roof: true }
  }
  let castCalled = 0
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    known.lava = { x: 115, y: 66, z: 81 };
    setLavaSourceKnown(true);
    setSkyLavaSeen({ x: 115, y: 66, z: 81 });
    nightWorkStep = async () => ({ progress: false });
    STAGES.find(s => s.name === 'cast').run = async () => { onCast(); };
    module.exports = { loopNight };
  `, {
    env: { ND_OW_NIGHT_KIT: '1', ND_OW_NIGHT_SKY_CAST: '1', ND_OW_NIGHT_LOOK: '0', ND_OW_NIGHT_DEEP: '0' },
    socket: campaignSocket(daemonReply(state, sit, () => ({}))),
    globals: { testState: state, testSit: sit, onCast: () => { castCalled++ } }
  })
  await ctx.module.exports.loopNight({ lastProgressAt: 0 })
  assert.equal(castCalled, 0, 'unshielded bot in surface night box must NOT break out onto night surface for y=66 lava')
})

// W161-2b (w160-l3-fullrun s3@52.6m): ND_OW_NIGHT_SKY_CAST refuses unshielded night surface cast, and caps shielded attempt to 1x
test('W161-2b: ND_OW_NIGHT_SKY_CAST requires shield and tries a sky lake at most once per night', async () => {
  const runCase = async (hasShield: boolean, turns: number) => {
    const state: any = {
      health: 20, food: 20, dimension: 'overworld',
      pos: { x: 121, y: 20, z: 102 },
      inventory: {
        iron_pickaxe: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 64,
        ...(hasShield ? { shield: 1 } : {})
      },
      playPolicy: { mode: 'speedrun' }
    }
    const sit: any = {
      surface: false, night: true, dusk: false, foes: 0, inWater: false, tod: 15000,
      work: { sealed: true, walls: 4, roof: true }
    }
    let skyCasts = 0
    const ctx = campaignVm(`
      state = testState; sit = testSit;
      setSkyLavaSeen({ x: 115, y: 66, z: 81 });
      nightWorkStep = async () => ({ progress: false });
      toSurface = async () => true;
      STAGES.find(s => s.name === 'cast').run = async () => { onCast(); };
      module.exports = { loopNight };
    `, {
      env: { ND_OW_NIGHT_KIT: '1', ND_OW_NIGHT_SKY_CAST: '1', ND_OW_NIGHT_LOOK: '0', ND_OW_NIGHT_DEEP: '0' },
      socket: campaignSocket(daemonReply(state, sit, () => ({}))),
      globals: { testState: state, testSit: sit, onCast: () => { skyCasts++ } }
    })
    for (let i = 0; i < turns; i++) await ctx.module.exports.loopNight({ lastProgressAt: 0 })
    return skyCasts
  }
  assert.equal(await runCase(false, 2), 0, 'unshielded bot must NOT climb out to open night surface to cast')
  assert.equal(await runCase(true, 3), 1, 'shielded bot must try a given sky lake at most once at night')
})

// W161-3 (w160-l3-fullrun s3@51m): cast stage drops stalled "луч к грани ... упирается в" site instead of looping 5x
test('W161-3: cast stage drops site on repeated zero-progress "луч к грани" instead of spinning 5x', async () => {
  const state: any = {
    health: 20, food: 20, dimension: 'overworld',
    pos: { x: 118, y: 67, z: 82 },
    inventory: { iron_pickaxe: 1, water_bucket: 1, flint_and_steel: 1, cobblestone: 64 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: true, night: false, dusk: false, foes: 0, inWater: false }
  let castCalls = 0
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    known.lava = { x: 115, y: 66, z: 81 };
    setLavaSourceKnown(true);
    lootSeenStructures = async () => {};
    module.exports = { runCast: () => stageRun('cast')(), getLava: () => known.lava };
  `, {
    env: { ND_CAST_SAME_FAIL: '1', ND_OW_KIT_FRAME: '0' },
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      if (method === 'portal' && params?.mode === 'cast') {
        castCalls++
        return { stopped: 'клетка 120,70,83: вода: луч к грани 119,70,82 упирается в 119,70,82', cast: [] }
      }
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.runCast()
  assert.ok(castCalls <= 2, `must drop stalled ray-blocked frame within <=2 attempts, got ${castCalls}`)
  assert.equal(ctx.module.exports.getLava(), null, 'stalled ray-blocked lava site must be cleared from known.lava')
})

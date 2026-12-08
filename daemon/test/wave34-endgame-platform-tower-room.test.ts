'use strict'
// Wave 34 Endgame tests (honest RSG 1.21.11):
// 1) w33 s2: dragonBridgeThreat guards obsidian platform (100,49,0) & void bridge against dragon swoops/charges;
// 2) w33 s3: towerUnsafe checks horizontal <26 even when dragon orbits overhead (dy=+30), dragonTowerThreat + mid-dig abort,
//    and fallGuard pre-aims/selects water_bucket + triggers impactNext & retry click on high-speed knockback falls;
// 3) w33 s1: roomPick returns to unexplored stronghold-floor frontier (holdCells) before wandering into deepslate caves,
//    and roomLureMove refuses cave-lava honestBore when 0 bricks visible or 0 pickaxes.
import test = require('node:test')
import assert = require('node:assert/strict')
import fs = require('node:fs')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { REPO_ROOT } from '../src/paths'
import { dragonBridgeThreat } from '../src/dragon/bridge-to-island'
import { towerUnsafe } from '../src/dragon/station-plan'
import { dragonTowerThreat } from '../src/dragon/pillar-run/crystals'
import { fallGuard } from '../src/dragon/fall-guard'
import { PHASE } from '../src/dragon/dig-down-to'
import { roomPick, roomLureMove } from '../src/endportal/room-steps'
import { roomKey } from '../src/endportal/room-state'

function dragonBot (mePos: Vec3, dPos: Vec3, phase = PHASE.HOLDING) {
  return {
    entity: { id: 1, position: mePos, onGround: true },
    entities: {
      10: { id: 10, name: 'ender_dragon', position: dPos, isValid: true, metadata: [phase, 200] }
    },
    registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
    version: '1.21.11'
  }
}

test('W34-1: dragonBridgeThreat guards obsidian platform & void bridge against nearby/charging dragon (w33 s2)', () => {
  // Dragon swooping near obsidian platform (100, 49, 0) at dist=28 -> MUST warn!
  const near = dragonBot(new Vec3(100, 49, 0), new Vec3(74, 58, 0), PHASE.HOLDING)
  assert.ok(dragonBridgeThreat(near), 'dragon 28 bl from platform must trigger dragonBridgeThreat')

  // Dragon CHARGING anywhere -> MUST warn!
  const chg = dragonBot(new Vec3(100, 49, 0), new Vec3(20, 70, 0), PHASE.CHARGING)
  assert.equal(dragonBridgeThreat(chg), 'таран дракона')

  // Dragon orbiting far on opposite side of island (x=-40, dist=140) -> safe to bridge!
  const far = dragonBot(new Vec3(100, 49, 0), new Vec3(-40, 80, 0), PHASE.HOLDING)
  assert.equal(dragonBridgeThreat(far), null)

  // Verify bridgeToIsland waits on platform & guards bridge:rise with dragonBridgeThreat
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/dragon/bridge-to-island.ts'), 'utf8')
  assert.match(src, /while \(!ctl\.aborted && \(dragonBridgeThreat\(bot\) \|\| hazardNow\(bot\)\)/,
    'bridgeToIsland must wait at center of obsidian platform while dragon threatens')
  assert.match(src, /abortIf: \(\) => dragonBridgeThreat\(bot\) \|\| \(hazardNow\(bot\) \|\| \{\}\)\.kind/,
    'bridge:rise fastTower must abort on dragonBridgeThreat / hazardNow')
})

test('W34-2: towerUnsafe horizontal overhead check, wider dragonTowerThreat, and high-speed fallGuard clutch (w33 s3)', () => {
  // Dragon orbiting directly over tower top (y=92) while bot is at tower base (y=60, dy=+32, horiz=12) -> UNSAFE!
  const overhead = dragonBot(new Vec3(-31, 60, 29), new Vec3(-22, 92, 22), PHASE.HOLDING)
  assert.ok(towerUnsafe(overhead), 'towerUnsafe must reject climbing when dragon orbits horizontally overhead (dy=+32)')

  // Dragon 16 bl from tower top -> dragonTowerThreat triggers early enough to bail out
  const topThreat = dragonBot(new Vec3(-31, 88, 29), new Vec3(-17, 94, 24), PHASE.HOLDING)
  assert.equal(dragonTowerThreat(topThreat), 'дракон у башни')

  // Verify openCage aborts iron_bars dig mid-swing on threat()
  const crysSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/dragon/pillar-run/crystals.ts'), 'utf8')
  assert.match(crysSrc, /const digBarGuarded = async/, 'openCage must monitor threat() mid-dig during iron_bars breaking')

  // High-speed fall from dragon knockback (peak=95, vy=-2.4): pre-selects water_bucket at above=4.8, clutches on impactNext (above=3.4)
  const ee: any = new EventEmitter()
  let slotSet = -1
  let activated = 0
  const wbItem = { name: 'water_bucket', slot: 38 }
  const slots = new Array(46).fill(null)
  slots[38] = wbItem
  ee.entity = { position: new Vec3(-31.5, 95, 29.5), velocity: new Vec3(0.4, 0, -0.3), onGround: false, isInWater: false, yaw: 0, pitch: 0 }
  ee.health = 16
  ee.quickBarSlot = 0
  ee.heldItem = null
  ee.inventory = { slots, items: () => [wbItem] }
  ee.setQuickBarSlot = (s: number) => { slotSet = s; ee.quickBarSlot = s; ee.heldItem = slots[36 + s] }
  ee.setControlState = () => {}
  ee.clearControlStates = () => {}
  ee.activateItem = () => { activated++ }
  ee._client = { write: () => true }
  ee.blockAt = (p: Vec3) => Math.floor(p.y) <= 59 ? { name: 'end_stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }
  const stats: any = {}
  const stop = fallGuard(ee, stats)
  try {
    // 1) Peak at y=95
    ee.emit('physicsTick')
    // 2) Fast drop at y=64.8 (above=4.8, vy=-2.4): must pre-select water_bucket and aim down!
    ee.entity.position = new Vec3(-31.5, 64.8, 29.5)
    ee.entity.velocity = new Vec3(0.4, -2.4, -0.3)
    ee.emit('physicsTick')
    assert.equal(slotSet, 2, 'must pre-select water_bucket slot before entering 2.85 reach during fast fall')
    assert.ok(ee.entity.pitch < -1.0, 'must pre-aim downward during fast fall')

    // 3) Next tick at y=63.4 (above=3.4, vy=-2.4 -> above + vy = 1.0 > 0.15) then y=62.3 (above=2.3 -> impactNext / in reach!)
    ee.entity.position = new Vec3(-31.5, 62.3, 29.5)
    ee.entity.velocity = new Vec3(0.4, -2.5, -0.3)
    ee.emit('physicsTick')
    ee._client.write('position_look', {})
    assert.equal(activated, 1, 'must activate water_bucket before hitting ground')
    assert.equal(stats.clutch.water, 1)
  } finally {
    stop()
  }
})

test('W34-3: roomPick backtracks to stronghold holdCells before deepslate caves, and roomLureMove skips cave-lava bore (w33 s1)', async () => {
  // 1) roomPick: live visible tile is deepslate cave, while frontier still has an unexplored stronghold-floor cell -> pick stronghold!
  const cavePos = new Vec3(-1152, -9, -1064)
  const holdPos = new Vec3(-1240, 0, -1080)
  const frontier = new Map<string, Vec3>([
    [roomKey(cavePos), cavePos],
    [roomKey(holdPos), holdPos]
  ])
  const holdCells = new Set<string>([roomKey(holdPos)])
  const bot: any = {
    entity: { position: new Vec3(-1156, -9, -1064) },
    blockAt: (p: Vec3) => {
      if (p.x === holdPos.x && p.z === holdPos.z) return { name: 'stone_bricks', boundingBox: 'block' }
      return { name: 'deepslate', boundingBox: 'block' }
    },
    inventory: { items: () => [] }
  }
  const rx: any = {
    session: { bot },
    ctl: { aborted: false },
    bot,
    deadline: Date.now() + 60000,
    visited: [],
    frontier,
    holdCells,
    known: new Map(),
    failed: new Set(),
    legs: [],
    origin: new Vec3(-1244, 0, -1084),
    lure: null,
    lureKind: null,
    lurePie: false,
    lurePrecise: false,
    digOuts: 0,
    lureBores: 0,
    usedLures: []
  }
  const tick: any = {
    me: bot.entity.position,
    nodes: [{ pos: cavePos, d: 4 }],
    fresh: [{ pos: cavePos, d: 4 }]
  }
  await roomPick(rx, tick)
  assert.deepEqual(tick.next, holdPos, 'roomPick must backtrack to unexplored stronghold corridor instead of wandering into deepslate cave')

  // 2) roomLureMove: lava lure in cave with 0 visible stronghold bricks -> must discard into usedLures without boring!
  const lavaLure = new Vec3(-1140, -9, -1060)
  rx.lure = lavaLure
  rx.lureKind = 'lava'
  rx.lureStale = 10
  rx.brickIds = [98]
  rx.bot.findBlocks = () => []
  await roomLureMove(rx, tick)
  assert.equal(rx.lure, null, 'cave-lava lure with 0 visible bricks must be cleared immediately')
  assert.equal(rx.lureBores, 0, 'must NOT call honestBore on cave lava when no stronghold bricks are visible')
  assert.equal(rx.usedLures.length, 1, 'cave-lava lure must be recorded in usedLures so it is not repeated')
})

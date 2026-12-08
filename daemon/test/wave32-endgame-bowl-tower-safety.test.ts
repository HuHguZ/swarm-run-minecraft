'use strict'
// Wave 32 Endgame tests (honest RSG 1.21.11):
// 1) P0 bowlPerchAttack high-perch (d.y = P + 0.80): jump-swing never self-cancels on feet.y > P - 3.4,
//    only swings on descent strictly below wing.min.y (feet.y + 1.8 <= d.y - 2.02), deals >50 HP & crouches on TAKEOFF;
// 2) P0 bowlMeleeSpot rejects low perch (d.y < P - 0.15), bowlPerchAttack skips 4th-flame entry & uses safe back-side approach + abort recovery;
// 3) P1 Crystal tower safety (w31 s3 (-12,79,-43)): dragonTowerThreat, towerUnsafe, and openCage top-of-tower bailout during bar dig / shield place.
import test = require('node:test')
import assert = require('node:assert/strict')
import fs = require('node:fs')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as digDown from '../src/dragon/dig-down-to'
import * as fallGuard from '../src/dragon/fall-guard'
import * as gameClock from '../src/game-clock'
import { bowlMeleeSpot } from '../src/dragon/pillar-plan'
import { perchAttack } from '../src/dragon/pillar-run/perch'
import { sitState } from '../src/dragon/pillar-run/sight-zones'
import { dragonTowerThreat, openCage } from '../src/dragon/pillar-run/crystals'
import { towerUnsafe } from '../src/dragon/station-plan'

const TEST_REG = {
  blocksByName: {},
  entitiesByName: {
    ender_dragon: { metadataKeys: ['phase', 'health'] },
    area_effect_cloud: { metadataKeys: ['radius'] }
  },
  foodsByName: { cooked_porkchop: { name: 'cooked_porkchop', foodPoints: 8, saturation: 12.8, effectiveQuality: 20.8 } }
}

function makeFountainWorld (P = 64) {
  return (p: any) => {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    const r = Math.hypot(x, z)
    if (x === 0 && z === 0 && y >= P - 5 && y <= P - 1) return { name: 'bedrock', boundingBox: 'block', position: new Vec3(x, y, z) }
    if (y === P - 2 && ((Math.abs(x) === 1 && z === 0) || (x === 0 && Math.abs(z) === 1))) return { name: 'wall_torch', boundingBox: 'empty', position: new Vec3(x, y, z) }
    if (y === P - 5 && r <= 2.55) return { name: 'bedrock', boundingBox: 'block', position: new Vec3(x, y, z) }
    if (y === P - 4 && r > 2.55 && r <= 3.55) return { name: 'bedrock', boundingBox: 'block', position: new Vec3(x, y, z) }
    if (y <= P - 5 && r <= 48) return { name: 'end_stone', boundingBox: 'block', position: new Vec3(x, y, z) }
    return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
  }
}

test('W32-1: bowlPerchAttack on high perch (d.y = P + 0.80) swings ONLY on safe descent below wing.min.y, deals >50 HP & sneaks on TAKEOFF', async () => {
  const P = 64
  const dY = P + 0.80 // standing reach = 64.8 - 61.62 = 3.18 > 2.99 -> MUST jump!
  const blockAt = makeFountainWorld(P)
  const stoneSword = { name: 'stone_sword', type: 10, count: 1 }
  let dragonHp = 200
  let sitDmg = 0
  let phase = digDown.PHASE.FLAMING
  const dragon: any = {
    id: 910,
    name: 'ender_dragon',
    position: new Vec3(0.5, dY, 0.5),
    yaw: 0,
    pitch: 0,
    get metadata () { return [phase, dragonHp] }
  }
  const swingHeights: number[] = []
  const swingVy: number[] = []
  let sawSneakOnTakeoff = false
  let sneakNow = false
  // Simulate simple jump physics when bot presses jump: ground -> rising (+0.42, y=61.1 > wing safe!) -> falling (-0.25, y=60.65, max.y=62.45 < wing.min.y=62.80!) -> ground
  let jumpStage = 0
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(1.5, P - 4, -0.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities: { [dragon.id]: dragon },
    blockAt,
    health: 18,
    food: 20,
    heldItem: stoneSword,
    inventory: { items: () => [stoneSword], slots: [] },
    registry: TEST_REG,
    setControlState: (k: string, v: boolean) => {
      if (k === 'sneak') {
        sneakNow = v
        if (v && phase === digDown.PHASE.TAKEOFF) sawSneakOnTakeoff = true
      }
      if (k === 'jump' && v && bot.entity.onGround) {
        jumpStage = 1
        bot.entity.onGround = false
        bot.entity.position = new Vec3(1.5, P - 2.85, -0.5) // rising peak: max.y = 62.95 > wing.min.y = 62.80!
        bot.entity.velocity = new Vec3(0, 0.25, 0)
      }
    },
    getControlState: (k: string) => k === 'sneak' ? sneakNow : false,
    look: async (y: number, p: number) => { bot.entity.yaw = y; bot.entity.pitch = p },
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    attack: (target: any) => {
      assert.equal(target.id, dragon.id + digDown.PART.body)
      swingHeights.push(bot.entity.position.y)
      swingVy.push(bot.entity.velocity.y)
      // Must NEVER swing while rising or with head above wing.min.y - 0.02!
      assert.ok(bot.entity.velocity.y <= 0, `must only swing on descent, got vy=${bot.entity.velocity.y}`)
      assert.ok(bot.entity.position.y + 1.8 <= dY - 2.02, `must swing strictly below wing.min.y (${dY - 2.0}), got max.y=${bot.entity.position.y + 1.8}`)
      dragonHp = Math.max(0, dragonHp - 2.25)
      sitDmg += 2.25
      if (sitDmg > 50) {
        phase = digDown.PHASE.TAKEOFF
        // Keep dragon near fountain for 2 ticks so holdTakeoffInBowl sets sneak, then fly clear!
        setTimeout(() => { dragon.position = new Vec3(0.5, P + 6, 16) }, 25)
      }
    }
  })

  const stats: any = { perches: [], dmg: 0, melee: 0, dodges: {}, ate: [], hid: [] }
  const ctl: any = { aborted: false, beds: false, onAbort: [], stats }
  const track = {
    tick: () => {
      if (jumpStage === 1) {
        jumpStage = 2
        // Transition to safe descent below wing.min.y = 62.80 (y=60.65 -> max.y=62.45, eye=62.27 -> reach=2.53 <= 2.99!)
        bot.entity.position = new Vec3(1.5, P - 3.35, -0.5)
        bot.entity.velocity = new Vec3(0, -0.25, 0)
      } else if (jumpStage === 2) {
        jumpStage = 0
        bot.entity.position = new Vec3(1.5, P - 4, -0.5)
        bot.entity.onGround = true
        bot.entity.velocity = new Vec3(0, 0, 0)
      }
      return dragon
    },
    vel: () => new Vec3(0, 0, 0),
    yAgo: () => null
  }

  const origNow = gameClock.now
  let fakeMs = origNow()
  ;(gameClock as any).now = () => fakeMs
  const ticker = setInterval(() => { fakeMs += 120 }, 1)
  try {
    await perchAttack({ bot }, ctl, { dragon: {} }, stats, track)
  } finally {
    clearInterval(ticker)
    ;(gameClock as any).now = origNow
  }

  assert.ok(swingHeights.length >= 23, `high-perch jump-swing must land >=23 hits without self-cancel, got ${swingHeights.length}`)
  assert.ok(200 - dragonHp > 50, `expected >50 HP dealt on high perch, got ${(200 - dragonHp).toFixed(2)}`)
  assert.equal(sawSneakOnTakeoff, true, 'must hold sneak=true on P-4 during TAKEOFF to drop max.y to P-2.50')
  assert.equal(sneakNow, false, 'must release sneak after TAKEOFF hold completes')
})

test('W32-2: bowlMeleeSpot rejects low perch d.y < P-0.15 and bowlPerchAttack skips 4th-flame entry & keeps safe back-side approach', async () => {
  const P = 64
  const blockAt = makeFountainWorld(P)
  const makeBot = (dragon: any, pos = new Vec3(0.5, P - 4, 15.5)) => ({
    entity: { id: 1, position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities: { [dragon.id]: dragon },
    blockAt,
    health: 20,
    food: 20,
    inventory: { items: () => [{ name: 'stone_sword', count: 1 }], slots: [] },
    registry: TEST_REG,
    setControlState: () => {},
    getControlState: () => false,
    look: async () => {}
  })

  // Low perch d.y = P - 0.30 -> wing.min.y = P - 2.30 clips standing head (P - 2.20) -> MUST return null!
  const lowDragon: any = { id: 920, name: 'ender_dragon', position: new Vec3(0.5, P - 0.30, 0.5), yaw: 0, pitch: 0, metadata: [digDown.PHASE.FLAMING, 160] }
  const bLow = makeBot(lowDragon)
  assert.equal(bowlMeleeSpot(bLow, lowDragon, digDown.partsOf(bLow, lowDragon, null)), null, 'must reject d.y < P - 0.15')

  // Safe perch d.y = P - 0.10 -> accepted!
  const okDragon: any = { id: 921, name: 'ender_dragon', position: new Vec3(0.5, P - 0.10, 0.5), yaw: 0, pitch: 0, metadata: [digDown.PHASE.FLAMING, 160] }
  const bOk = makeBot(okDragon)
  assert.ok(bowlMeleeSpot(bOk, okDragon, digDown.partsOf(bOk, okDragon, null)), 'must accept d.y >= P - 0.15')

  // 4th flame when outside bowl -> refuses to walk onto rim right before TAKEOFF!
  const rec = sitState(okDragon, digDown.PHASE.FLAMING, gameClock.now())
  rec.flames = 4
  const stats: any = { perches: [], dmg: 0, melee: 0, dodges: {}, ate: [], hid: [] }
  await perchAttack({ bot: bOk }, { aborted: false, beds: false, onAbort: [], stats }, { dragon: {} }, stats, { tick: () => okDragon, vel: () => new Vec3(0, 0, 0), yAgo: () => null })
  assert.equal(stats.perches.length, 1)
  assert.match(String(stats.perches[0].why || ''), /четвёртый огонь/, 'must refuse late 4th-flame bowl entry from outside')

  // Source guards for back-side approach, full hazards:true, and takeoff/head abort recovery
  const perchSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/perch.ts'), 'utf8')
  assert.match(perchSrc, /pickWp\(8\.5, -1\.5\)/, 'bowlPerchAttack must route via back-side waypoint (dir=-1.5)')
  assert.match(perchSrc, /hazards: true, stopIf: stopApproach/, 'bowl approach must use full hazards: true (HURT_PAD=1.5)')
  assert.match(perchSrc, /takeoffSidestep\(bot, ctl, dd, 'взлёт на подходе к чаше'\)/, 'aborted rim approach on TAKEOFF must sidestep')
  assert.match(perchSrc, /awayFromHead\(dd, pp, bot\.entity\.position, 3\.5\)/, 'aborted approach on nearHead must step away')
})

test('W32-3: P1 tower safety — dragonTowerThreat, towerUnsafe, and openCage bailout when dragon swoops onto tower top', async () => {
  const mkBot = (dPos: Vec3, phase = digDown.PHASE.HOLDING, dId = 950) => {
    const dragon: any = { id: dId, name: 'ender_dragon', position: dPos, yaw: 0, pitch: 0, metadata: [phase, 200] }
    const bot: any = {
      entity: { id: 1, position: new Vec3(-12, 79, -43), yaw: 0, pitch: 0, onGround: true },
      entities: { [dId]: dragon },
      registry: TEST_REG,
      inventory: { items: () => [], slots: [] },
      blockAt: () => ({ name: 'air', boundingBox: 'empty', position: new Vec3(0, 0, 0) })
    }
    return { bot, dragon }
  }

  // 1) Dragon swooping right at tower (-12, 79, -43) from dist=11, dy=4 -> dragonTowerThreat + towerUnsafe fire!
  const close = mkBot(new Vec3(-12, 83, -32), digDown.PHASE.HOLDING, 951)
  assert.equal(dragonTowerThreat(close.bot), 'дракон у башни')
  assert.equal(towerUnsafe(close.bot), 'дракон рядом с башней')

  // 2) Dragon at dist=18 closing fast toward tower -> dragonTowerThreat fires 'дракон летит на башню'!
  const closing = mkBot(new Vec3(-12, 82, -25), digDown.PHASE.HOLDING, 952)
  const tNow = gameClock.now()
  fallGuard.dragonHist.length = 0
  fallGuard.dragonHist.push(
    { id: 952, t: tNow - 200, x: -12, y: 82, z: -21 },
    { id: 952, t: tNow - 50, x: -12, y: 82, z: -24 } // moving -Z at ~1.0 bl/tick straight toward z=-43!
  )
  assert.equal(dragonTowerThreat(closing.bot), 'дракон летит на башню')

  // 3) Dragon far away (dist=35) -> safe (null)
  const far = mkBot(new Vec3(20, 88, -30), digDown.PHASE.HOLDING, 953)
  assert.equal(dragonTowerThreat(far.bot), null)
  assert.equal(towerUnsafe(far.bot), null)

  // 4) Source guard: openCage checks threat() inside barsToDig & shieldCells loops and bails out with sneak protection
  const crysSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/crystals.ts'), 'utf8')
  assert.match(crysSrc, /for \(const bp of barsToDig\) \{\s*const why = threat\(\)/, 'openCage must check threat() before digging each iron bar')
  assert.match(crysSrc, /for \(const sp of shieldCells\) \{\s*const why = threat\(\)/, 'openCage must check threat() before placing each shield block')
  assert.match(crysSrc, /if \(bailedTop\) \{\s*await bailOut\(bailedTop\)/, 'openCage must bailOut immediately on top-of-tower dragon threat')
  void openCage
})

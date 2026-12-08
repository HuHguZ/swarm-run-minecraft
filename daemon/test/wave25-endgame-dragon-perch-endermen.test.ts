'use strict'
// Wave 25 Endgame (w24-l2-sh-dragon/slot-2: 10/10 crystals cleared by +16m, 0 damage over 12m mode=dragon):
// 1) fightCriticalSurvive skips predicted 'будет облако огня' & HURT_PAD=1.5 'голова дракона' in 0-bed sword perch mode (still evades real 'облако' & 1.05 head);
// 2) perchSpot classifies sitting dragon breath by XZ (not 3D dy=4..5), never aborts on !straightWalkable across bedrock fountain when fb=[],
//    enters through flame at hp>=13 (or hp>=7 when 0 food) from up to 24 bl, and shields perchWalk from cloudReflex/guard;
// 3) meleeSpot tries baseLift+1 (up to 3) so high podium P=64..65 over gy=58..59 has 24/24 angle coverage instead of 0/24 noSpot;
// 4) fightSurvive does not abandon sitting perch for non-adjacent enderman or waste ROARING eating, and fightEnderman uses axe (no sweep) near neutral endermen.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as digDown from '../src/dragon/dig-down-to'
import * as evadeRaw from '../src/dragon/evade-raw'
import * as fallGuard from '../src/dragon/fall-guard'
import * as walkMod from '../src/dragon/pillar-run/walk'
import { fightCriticalSurvive, fightSurvive } from '../src/dragon/pillar-run/fight-steps'
import { perchAttack } from '../src/dragon/pillar-run/perch'
import { sitState } from '../src/dragon/pillar-run/sight-zones'
import { meleeSpot } from '../src/dragon/pillar-plan'
import * as gameClock from '../src/game-clock'

test('W25-1: fightCriticalSurvive skips sword-perch predicted breath & HURT_PAD=1.5 head pad, but still evades real cloud and 1.05 head', async () => {
  const dragon: any = { id: 9901, name: 'ender_dragon', position: new Vec3(0.5, 63, 0.5), yaw: 0, pitch: 0, metadata: [digDown.PHASE.ROARING, 190] }
  const botBase = (pos: Vec3, hp: number, food = 20, items: any[] = [{ name: 'stone_sword', count: 1 }]): any => ({
    entity: { id: 1, position: pos, onGround: true, isInWater: false, yaw: 0, pitch: 0 },
    health: hp,
    food,
    effects: {},
    entities: { 9901: dragon },
    registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
    inventory: { items: () => items, slots: new Array(45).fill(null) },
    blockAt: (v: Vec3) => ({ name: Math.floor(v.y) <= 59 ? 'end_stone' : 'air', boundingBox: Math.floor(v.y) <= 59 ? 'block' : 'empty', position: v.floored() }),
    setControlState: () => {},
    clearControlStates: () => {}
  })

  let evades = 0
  const origEvade = evadeRaw.evade
  ;(evadeRaw as any).evade = async () => { evades++; return true }
  try {
    const parts = digDown.partsOf(botBase(new Vec3(0.5, 60, 11.5), 18), dragon, null)
    const breath = fallGuard.breathOf(botBase(new Vec3(0.5, 60, 11.5), 18), dragon, parts)

    // 1) Predicted breath ('будет облако огня') during ROARING with 0 beds -> MUST NOT evade in fightCriticalSurvive!
    const botRoar = botBase(new Vec3(0.5, 60, 11.5), 18)
    const fxRoar: any = { session: { bot: botRoar }, bot: botRoar, ctl: { aborted: false, beds: false, bedsOnly: false }, rep: {}, stats: { hid: [], dodges: {} }, st: null }
    const tRoar: any = { ph: digDown.PHASE.ROARING, ctx: { clouds: [], fireballs: [], parts, breath } }
    assert.equal(await fightCriticalSurvive(fxRoar, tRoar), undefined)
    assert.equal(evades, 0, 'fightCriticalSurvive must NOT evade predicted breath during 0-bed sword perch')

    // 2) Head HURT_PAD=1.5 outside real 1.05 box at hp=8 with 0 food -> MUST NOT evade!
    const safeMe = new Vec3(0.5, 61, 8.95) // head max.z = 7.5, playerBox min.z = 8.65 -> gap 1.15 (>1.05, <1.5)
    const botPad = botBase(safeMe, 8, 15, [{ name: 'stone_sword', count: 1 }])
    const fxPad: any = { session: { bot: botPad }, bot: botPad, ctl: { aborted: false, beds: false, bedsOnly: false }, rep: {}, stats: { hid: [], dodges: {} }, st: null }
    const tPad: any = { ph: digDown.PHASE.FLAMING, ctx: { clouds: [], fireballs: [], parts, breath: null } }
    assert.equal(await fightCriticalSurvive(fxPad, tPad), undefined)
    assert.equal(evades, 0, 'fightCriticalSurvive must NOT evade HURT_PAD=1.5 outside real 1.05 box')

    // 3) Real active cloud ('облако') at feet -> MUST STILL evade!
    const botCloud = botBase(new Vec3(0.5, 60, 10.5), 18)
    const fxCloud: any = { session: { bot: botCloud }, bot: botCloud, ctl: { aborted: false, beds: false, bedsOnly: false }, rep: {}, stats: { hid: [], dodges: {} }, st: null }
    const tCloud: any = { ph: digDown.PHASE.FLAMING, ctx: { clouds: [{ pos: new Vec3(0.5, 60, 10.5), r: 5 }], fireballs: [], parts, breath: null } }
    assert.equal(await fightCriticalSurvive(fxCloud, tCloud), 'next')
    assert.equal(evades, 1, 'fightCriticalSurvive MUST still evade real active breath cloud')

    // 4) Inside real 1.05 head hurt box -> MUST STILL evade!
    const dangerMe = new Vec3(0.5, 61, 8.5) // gap 0.7 <= 1.05
    const botDanger = botBase(dangerMe, 18)
    const fxDanger: any = { session: { bot: botDanger }, bot: botDanger, ctl: { aborted: false, beds: false, bedsOnly: false }, rep: {}, stats: { hid: [], dodges: {} }, st: null }
    const tDanger: any = { ph: digDown.PHASE.FLAMING, ctx: { clouds: [], fireballs: [], parts, breath: null } }
    assert.equal(await fightCriticalSurvive(fxDanger, tDanger), 'next')
    assert.equal(evades, 2, 'fightCriticalSurvive MUST still evade real 1.05 head hurt box')
  } finally {
    ;(evadeRaw as any).evade = origEvade
  }
})

test('W25-2: meleeSpot covers 24/24 angles on high podium P=64..65 over gy=58..59 (lift=2..3) and clears real flame height', () => {
  for (const [P, gy] of [[64, 58], [65, 59], [65, 58], [64, 59]]) {
    let ok = 0
    for (let deg = 0; deg < 360; deg += 15) {
      const yaw = deg * Math.PI / 180
      const d: any = { id: 1, name: 'ender_dragon', position: new Vec3(0.5, P, 0.5), yaw, metadata: [digDown.PHASE.FLAMING, 190] }
      const bot: any = {
        entity: { position: new Vec3(10, gy, 0) },
        registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
        blockAt: (p: Vec3) => ({ name: p.y < gy ? 'end_stone' : 'air', boundingBox: p.y < gy ? 'block' : 'empty', position: p.floored() })
      }
      const parts = digDown.partsOf(bot, d, null)
      const sp = meleeSpot(bot, d, parts, { blind: false })
      if (sp) ok++
    }
    assert.equal(ok, 24, `expected 24/24 angles for P=${P}, gy=${gy}, got ${ok}/24`)
  }
})

test('W25-3: perchAttack walks around bedrock fountain through high-dy sitting flame at hp=14 from 18 bl away and damages dragon (no perchCloudy/waitedFlame/cloudReflex)', async () => {
  let dragonHp = 190
  // Podium P=64 over gy=59 (dy=4.5 -> 3D distance from headC to breath cloud > 5.5, previously misclassified as fb!)
  const dragon: any = { id: 9903, name: 'ender_dragon', position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, metadata: [digDown.PHASE.FLAMING, dragonHp] }
  const flameCloud: any = { id: 8801, name: 'area_effect_cloud', position: new Vec3(0.5, 59, 9.5), metadata: [5.0] }
  const sword = { name: 'stone_sword', count: 1, slot: 36 }
  let headSwings = 0
  let perchThroughSeenInWalk = false
  const ctl: any = { aborted: false, beds: false, onAbort: [] }
  // Start BEHIND the 4-block-tall bedrock fountain at z=-9 (18 blocks from spot at z=+9!) so straightWalkable is FALSE!
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(0.5, 59, -9.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    health: 14,
    food: 18,
    entities: { 9903: dragon, 8801: flameCloud },
    effects: {},
    heldItem: sword,
    registry: {
      entitiesByName: {
        ender_dragon: { metadataKeys: ['phase', 'health'] },
        area_effect_cloud: { metadataKeys: ['radius'] }
      }
    },
    inventory: { items: () => [sword, { name: 'cobblestone', count: 32 }], slots: [] },
    look: async () => {},
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    clearControlStates: () => {},
    setControlState: () => {},
    getControlState: () => false,
    attack: (target: any) => {
      if (target && target.id === dragon.id + digDown.PART.head) {
        headSwings++
        dragonHp = Math.max(0, dragonHp - 5)
        dragon.metadata[1] = dragonHp
        if (headSwings >= 4) dragon.metadata[0] = digDown.PHASE.TAKEOFF
      }
    },
    blockAt: (p: Vec3) => {
      // 4-block tall bedrock fountain at |x|<=3, |z|<=3 blocking straightWalkable!
      if (Math.abs(Math.floor(p.x)) <= 3 && Math.abs(Math.floor(p.z)) <= 3 && p.y >= 59 && p.y <= 63) {
        return { name: 'bedrock', boundingBox: 'block', position: p.floored() }
      }
      return { name: p.y < 59 ? 'end_stone' : 'air', boundingBox: p.y < 59 ? 'block' : 'empty', position: p.floored() }
    }
  })

  // Also verify cloudReflex does NOT fire while ctl.perchThrough is active at hp>=7
  const stats: any = { melee: 0, dmg: 0, perches: [], dodges: {}, skippedPerch: 0, perchCloudy: 0, waitedFlame: 0 }
  const uncloud = fallGuard.cloudReflex(bot, ctl, stats)
  const origTower = digDown.build.towerUp
  const origWalkTo = walkMod.walkTo
  ;(digDown.build as any).towerUp = async (b: any, _ctl: any, n: number) => { b.entity.position = b.entity.position.offset(0, n, 0); return { placed: n } }
  ;(walkMod as any).walkTo = async (_s: any, c: any, g: Vec3) => {
    if (c.perchThrough) perchThroughSeenInWalk = true
    bot.entity.position = new Vec3(g.x, g.y, g.z)
    bot.emit('physicsTick')
    return { ok: true }
  }

  const rec = sitState(dragon, digDown.PHASE.FLAMING, gameClock.now() - 500)
  rec.roared = true
  rec.dmg = 0
  const track = { tick: () => dragon, vel: () => new Vec3(0, 0, 0) }
  try {
    await perchAttack({ bot }, ctl, { dragon: {} }, stats, track)
    assert.equal(stats.perchCloudy, 0, 'must NOT reject sitting dragon flame or bedrock fountain as perchCloudy')
    assert.equal(stats.waitedFlame, 0, 'must NOT wait out flame at hp=14 from 18 bl away')
    assert.equal(perchThroughSeenInWalk, true, 'perchWalk must set ctl.perchThrough while crossing flame')
    assert.equal(ctl.perchThrough, false, 'perchWalk must clear ctl.perchThrough in finally')
    assert.equal(stats.dodges.рефлекс || 0, 0, 'cloudReflex must NOT interrupt perchWalk while ctl.perchThrough=true')
    assert.ok(headSwings >= 4, `expected >= 4 head swings, got ${headSwings}`)
    assert.ok(dragonHp <= 170, `expected dragon damaged from 190 -> <=170, got ${dragonHp}`)
  } finally {
    uncloud()
    ;(digDown.build as any).towerUp = origTower
    ;(walkMod as any).walkTo = origWalkTo
  }
})

test('W25-4: fightEnderman equips axe (no sweep) when neutral enderman is nearby, and fightSurvive keeps sitting perch instead of chasing 3.0 bl enderman', async () => {
  // 1) fightEnderman near neutral enderman -> chooses stone_axe instead of stone_sword
  const axe = { name: 'stone_axe', count: 1, slot: 37 }
  const sword = { name: 'stone_sword', count: 1, slot: 36 }
  const target: any = { id: 501, name: 'enderman', position: new Vec3(2.0, 60, 0), isValid: true, metadata: [true] }
  const neutral: any = { id: 502, name: 'enderman', position: new Vec3(3.5, 60, 1.0), isValid: true, metadata: [false] }
  let weaponUsed: string | null = null
  const botE: any = {
    entity: { id: 1, position: new Vec3(0, 60, 0), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    health: 20,
    food: 20,
    effects: {},
    heldItem: sword,
    entities: { 501: target, 502: neutral },
    registry: { entitiesByName: { enderman: { metadataKeys: ['creepy'] } } },
    inventory: { items: () => [sword, axe], slots: [] },
    lookAt: async () => {},
    equip: async (it: any) => { botE.heldItem = it },
    setControlState: () => {},
    clearControlStates: () => {},
    blockAt: (p: Vec3) => ({ name: p.y < 60 ? 'end_stone' : 'air', boundingBox: p.y < 60 ? 'block' : 'empty', position: p.floored() }),
    attack: () => { weaponUsed = botE.heldItem?.name; target.isValid = false }
  }
  await walkMod.fightEnderman({ bot: botE }, { aborted: false }, { endermen: 0, dodges: {} }, target, null)
  assert.equal(weaponUsed, 'stone_axe', 'fightEnderman must equip axe (no sweep) when neutral enderman is within 3.5 bl')

  // 2) fightSurvive during SITTING perch with 0 beds does not abandon perch for an enderman at 3.0 bl
  const dragon: any = { id: 9904, name: 'ender_dragon', position: new Vec3(0.5, 63, 0.5), yaw: 0, metadata: [digDown.PHASE.ROARING, 190] }
  const farAngry: any = { id: 503, name: 'enderman', position: new Vec3(13.0, 60, 0), isValid: true, metadata: [true] }
  fallGuard.hitBy.set(503, gameClock.now())
  const botS: any = {
    entity: { id: 1, position: new Vec3(10.0, 60, 0), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    health: 14,
    food: 16,
    effects: {},
    entities: { 9904: dragon, 503: farAngry },
    registry: {
      entitiesByName: {
        ender_dragon: { metadataKeys: ['phase', 'health'] },
        enderman: { metadataKeys: ['creepy'] }
      }
    },
    inventory: { items: () => [sword, { name: 'cooked_porkchop', count: 2 }], slots: new Array(45).fill(null) },
    blockAt: (p: Vec3) => ({ name: p.y < 60 ? 'end_stone' : 'air', boundingBox: p.y < 60 ? 'block' : 'empty', position: p.floored() }),
    setControlState: () => {},
    clearControlStates: () => {}
  }
  const fxS: any = { session: { bot: botS }, bot: botS, ctl: { aborted: false, beds: false, bedsOnly: false }, rep: {}, stats: { endermen: 0, hid: [], dodges: {} }, st: null }
  const turn = await fightSurvive(fxS, { ph: digDown.PHASE.ROARING, ctx: { clouds: [], fireballs: [], parts: null, breath: null } })
  assert.equal(turn, undefined, 'fightSurvive must let perchAttack run instead of chasing 3.0 bl enderman during ROARING')
  assert.equal(fxS.stats.endermen, 0)
  fallGuard.hitBy.delete(503)
})

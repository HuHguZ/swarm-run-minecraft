'use strict'
// Wave 18 Endgame:
// 1. Dragon crystal-first bed discipline when 0-1 obsidian (hold beds until 10->0 crystals, release immediately at 0 crystals or hp<=65).
// 2. Dragon perchAttack melee DPS without HURT_PAD=1.5 tick-1 abort and without fightSurvive 'будет облако огня' evade loop.
// 3. TacticalSystem strongholdFillOwned (silverfish at hp>=12 never aborts mode=fill) + expanded strongholdRoomResume.
// 4. PrepareEnd (endkit) crafts bow before wool/beds, skips homeLeash food walkback far from spawn, and exits on zero local progress.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import * as gameClock from '../src/game-clock'
import * as crystalsMod from '../src/dragon/pillar-run/crystals'
import * as walkMod from '../src/dragon/pillar-run/walk'
import * as bedsPerchMod from '../src/dragon/pillar-run/beds-perch'
import * as evadeRaw from '../src/dragon/evade-raw'
import { fightBedsPlan, fightBedsPerch, fightBedsOnly } from '../src/dragon/pillar-run/fight-beds'
import { fightSurvive } from '../src/dragon/pillar-run/fight-steps'
import { perchAttack } from '../src/dragon/pillar-run/perch'
import { meleeSpot } from '../src/dragon/pillar-plan'
import { sitState } from '../src/dragon/pillar-run/sight-zones'
import * as digDown from '../src/dragon/dig-down-to'
import { TacticalSystem } from '../src/tactics/minecraft/system'
import { type TacticalState } from '../src/tactics/state'

function makeDragonFixture (hp: number, cagedCount: number, beds: number, obsidian = 0) {
  const dragon: any = { id: 9801, name: 'ender_dragon', position: new Vec3(0.5, 62, 0.5), yaw: Math.PI, metadata: [0, hp] }
  const entities: Record<number, any> = { 9801: dragon }
  if (cagedCount >= 1) entities[9802] = { id: 9802, name: 'end_crystal', position: new Vec3(42.5, 85, 0.5), isValid: true }
  if (cagedCount >= 2) entities[9803] = { id: 9803, name: 'end_crystal', position: new Vec3(-42.5, 85, 0.5), isValid: true }
  const items: any[] = [
    { name: 'iron_sword', count: 1 },
    { name: 'iron_pickaxe', count: 1 },
    { name: 'water_bucket', count: 1 },
    { name: 'bow', count: 1 },
    { name: 'arrow', count: 32 },
    { name: 'cobblestone', count: 64 }
  ]
  if (beds > 0) items.push({ name: 'red_bed', count: beds })
  if (obsidian > 0) items.push({ name: 'obsidian', count: obsidian })
  const bot: any = {
    entity: { id: 10, position: new Vec3(15.5, 61, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    health: 20,
    food: 20,
    entities,
    registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
    inventory: { items: () => items, slots: [] },
    look: async () => {},
    blockAt: (p: Vec3) => {
      if (Math.abs(Math.abs(p.x) - 42) <= 2 && Math.abs(p.z) <= 2 && p.y >= 84 && p.y <= 87) {
        return { name: 'iron_bars', boundingBox: 'block', position: p.floored() }
      }
      if (Math.abs(Math.abs(p.x) - 42) <= 2 && Math.abs(p.z) <= 2 && p.y < 84) {
        return { name: 'obsidian', boundingBox: 'block', position: p.floored() }
      }
      return { name: p.y < 61 ? 'end_stone' : 'air', boundingBox: p.y < 61 ? 'block' : 'empty', position: p.floored() }
    }
  }
  return { bot, dragon }
}

test('W18-1: crystal-first bed discipline holds 6 beds until 0/10 crystals when 0 obsidian, then releases beds immediately', async () => {
  const origDestroy = crystalsMod.destroyCrystals
  const origBedsPerch = bedsPerchMod.bedsPerch
  let destroyCalls = 0
  let bedsPerchCalls = 0
  ;(crystalsMod as any).destroyCrystals = async () => { destroyCalls++ }
  ;(bedsPerchMod as any).bedsPerch = async () => { bedsPerchCalls++ }

  try {
    // Case A: 0 obsidian, 6 beds, 2 caged crystals alive, hp=200 -> hold beds & clear cages first!
    {
      const { bot, dragon } = makeDragonFixture(200, 2, 6, 0)
      const ctl: any = { bedsOnly: true, pillarMode: false, aborted: false, stats: {} }
      const fx: any = { session: { bot }, ctl, rep: { dragon: {}, crystals: { notes: [] } }, stats: { arrows: 0 }, bot, track: { vel: () => new Vec3(0, 0, 0) }, feed: {}, d: dragon, lastShot: 0, deadline: gameClock.now() + 60000 }
      const tSit: any = { ph: digDown.PHASE.FLAMING, hp: 200, parts: { bodyC: dragon.position }, holdOut: false, me: bot.entity.position, window: true, perched: false }
      await fightBedsPlan(fx, tSit)
      assert.equal(tSit.holdForCrystals, true, 'must hold beds when 0 obsidian and live crystals exist at hp=200')
      await fightBedsPerch(fx, tSit)
      assert.equal(bedsPerchCalls, 0, 'must NOT waste beds on sitting perch while crystals still heal dragon')

      const tFly: any = { ph: digDown.PHASE.HOLDING, hp: 200, parts: { bodyC: dragon.position }, holdOut: false, me: bot.entity.position, window: false, perched: false, holdForCrystals: true }
      await fightBedsOnly(fx, tFly)
      assert.equal(destroyCalls, 1, 'must invoke destroyCrystals to clear caged crystals while holding all 6 beds')
    }

    // Case B: 0 crystals remaining -> beds are IMMEDIATELY released for a clean 4-5 bed kill!
    {
      const { bot, dragon } = makeDragonFixture(200, 0, 6, 0)
      const ctl: any = { bedsOnly: true, pillarMode: false, aborted: false, stats: {} }
      const fx: any = { session: { bot }, ctl, rep: { dragon: {}, crystals: { notes: [] } }, stats: { arrows: 0 }, bot, track: { vel: () => new Vec3(0, 0, 0) }, feed: {}, d: dragon, lastShot: 0, deadline: gameClock.now() + 60000 }
      const tSit: any = { ph: digDown.PHASE.FLAMING, hp: 200, parts: { bodyC: dragon.position }, holdOut: false, me: bot.entity.position, window: true, perched: false }
      await fightBedsPlan(fx, tSit)
      assert.equal(tSit.holdForCrystals, false, 'must release beds immediately once 0 crystals remain')
      await fightBedsPerch(fx, tSit)
      assert.equal(bedsPerchCalls, 1, 'must immediately run bedsPerch with all 6 fresh beds')
    }

    // Case C: hp <= 65 even with 2 caged crystals -> 1 bed kills immediately, do NOT hold!
    {
      const { bot, dragon } = makeDragonFixture(58, 2, 6, 0)
      const ctl: any = { bedsOnly: true, pillarMode: false, aborted: false, stats: {} }
      const fx: any = { session: { bot }, ctl, rep: { dragon: {}, crystals: { notes: [] } }, stats: { arrows: 0 }, bot, track: { vel: () => new Vec3(0, 0, 0) }, feed: {}, d: dragon, lastShot: 0, deadline: gameClock.now() + 60000 }
      const tSit: any = { ph: digDown.PHASE.FLAMING, hp: 58, parts: { bodyC: dragon.position }, holdOut: false, me: bot.entity.position, window: true, perched: false }
      await fightBedsPlan(fx, tSit)
      assert.equal(tSit.holdForCrystals, false, 'must NOT hold lethal bed when dragon hp <= 65')
    }
  } finally {
    ;(crystalsMod as any).destroyCrystals = origDestroy
    ;(bedsPerchMod as any).bedsPerch = origBedsPerch
  }
})

test('W18-2: perchAttack deals >= 42 melee dmg per perch without HURT_PAD=1.5 tick-1 abort and fightSurvive ignores roaring breath warning when sword-finishing', async () => {
  // 1) Verify fightSurvive does NOT evade 'будет облако огня' when bedsSpent + SITTING + hp>=14
  const origEvade = evadeRaw.evade
  let evades = 0
  ;(evadeRaw as any).evade = async () => { evades++; return true }
  try {
    const bot: any = {
      entity: { position: new Vec3(0.5, 61, 8.5), onGround: true },
      health: 20,
      food: 20,
      entities: {},
      inventory: { items: () => [{ name: 'iron_sword', count: 1 }], slots: [] },
      blockAt: () => ({ name: 'end_stone', boundingBox: 'block' })
    }
    const ctl: any = { bedsOnly: true, aborted: false }
    const breathCloud = { pos: new Vec3(0.5, 61, 8.5), r: 5 }
    const fx: any = { session: { bot }, ctl, rep: { dragon: {} }, stats: { dodges: {} }, bot }
    const tRoar: any = { ph: digDown.PHASE.ROARING, ctx: { clouds: [], fireballs: [], breath: breathCloud } }
    await fightSurvive(fx, tRoar)
    assert.equal(evades, 0, 'fightSurvive must NOT drag bot away on roaring "будет облако огня" when sword-finishing')

    // Real active cloud MUST still trigger evade!
    const tCloud: any = { ph: digDown.PHASE.FLAMING, ctx: { clouds: [breathCloud], fireballs: [], breath: null } }
    await fightSurvive(fx, tCloud)
    assert.equal(evades, 1, 'fightSurvive MUST still evade real active breath clouds')
  } finally {
    ;(evadeRaw as any).evade = origEvade
  }

  // 2) Verify meleeSpot picks closer safe cell (outside 1.0 server hurt box, well within 3.0 reach)
  //    and perchAttack lands >= 6 swings (42+ dmg) on a 120-HP dragon without aborting on tick 1!
  let dragonHp = 120
  const dragon: any = { id: 9818, name: 'ender_dragon', position: new Vec3(0.5, 62, 0.5), yaw: Math.PI, pitch: 0, metadata: [5, dragonHp] }
  const sword = { name: 'iron_sword', count: 1, slot: 36 }
  let headSwings = 0
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(0.5, 61, 8.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    health: 20,
    food: 20,
    entities: { 9818: dragon },
    effects: {},
    heldItem: sword,
    registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
    inventory: { items: () => [sword, { name: 'cobblestone', count: 64 }], slots: [] },
    look: async () => {},
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    clearControlStates: () => {},
    setControlState: () => {},
    attack: (target: any) => {
      if (target && target.id === dragon.id + digDown.PART.head) {
        headSwings++
        dragonHp = Math.max(0, dragonHp - 7)
        dragon.metadata[1] = dragonHp
      }
    },
    blockAt: (p: Vec3) => ({ name: p.y < 61 ? 'end_stone' : 'air', boundingBox: p.y < 61 ? 'block' : 'empty', position: p.floored() })
  })

  const origTower = digDown.build.towerUp
  const origWalkTo = walkMod.walkTo
  ;(digDown.build as any).towerUp = async (b: any, _ctl: any, n: number) => { b.entity.position = b.entity.position.offset(0, n, 0); return { placed: n } }
  ;(walkMod as any).walkTo = async (_s: any, _ctl: any, g: Vec3) => { bot.entity.position = new Vec3(g.x, g.y, g.z); return { ok: true } }

  const parts = digDown.partsOf(bot, dragon, null)
  const spot = meleeSpot(bot, dragon, parts, { blind: false })
  assert.ok(spot, 'seeing meleeSpot must exist')
  // Spot must be strictly outside real 1.0 server hurt box and comfortably within 3.0 reach
  assert.equal(digDown.overlap(digDown.playerBox(spot.feet), digDown.inflate(parts.head, 1.0)), false, 'meleeSpot must stay strictly outside real 1.0 head hurt box')
  assert.ok(spot.reach <= 2.7, `meleeSpot reach should be <= 2.7, got ${spot.reach}`)
  bot.entity.position = spot.ground.clone()

  const rec = sitState(dragon, 5, gameClock.now() - 500)
  rec.roared = true
  rec.dmg = 0
  const track = { tick: () => dragon, vel: () => new Vec3(0, 0, 0) }
  const stats: any = { melee: 0, dmg: 0, perches: [], dodges: {} }
  try {
    await perchAttack({ bot }, { aborted: false, beds: false, onAbort: [] }, { dragon: {} }, stats, track)
    assert.ok(headSwings >= 6, `expected >= 6 head swings (42+ dmg) before 44-dmg cap, got ${headSwings} (left=${stats.perches[0]?.left})`)
    assert.ok(120 - dragonHp >= 42, `expected >= 42 melee dmg on single perch, dealt ${120 - dragonHp}`)
  } finally {
    ;(digDown.build as any).towerUp = origTower
    ;(walkMod as any).walkTo = origWalkTo
  }
})

test('W18-3: TacticalSystem strongholdFillOwned protects mode=fill from silverfish at hp>=12 and yields on low HP or lava', () => {
  const baseState = (over: Partial<TacticalState> = {}): TacticalState => ({
    dimension: 'minecraft:overworld',
    at: 1000,
    health: 20,
    food: 20,
    armor: 6,
    weapon: true,
    shield: true,
    enemies: [{ id: 50, kind: 'silverfish', distance: 2.5, player: false, threatening: true, hit: 1 }],
    incomingProjectiles: [],
    burning: false, hotFloor: false, wither: false, poison: false, hungry: false,
    lava: false, lavaAhead: false, fireResistance: false, explosion: false,
    dangerousFall: false, emergencyController: false, waterEmergency: false,
    inWater: false, drowning: false, criticalAir: false, waterEscape: false,
    inWeb: false, inCloud: false, endermanExposed: false, piglinWitnesses: false,
    cover: false, portal: false, escapeRoute: true, blocks: 64, water: true,
    edible: true, canFight: true, contact: true, niche: false, netherHide: false,
    ghastEdge: false, shelter: null, protectedEncounter: false, embedded: false,
    airborne: false, aerialCombat: false, flightEscape: false, pearlEscape: false,
    fireResistancePotion: false, lavaClimb: false, lavaEscapePending: false,
    webBoatEscape: false, boatLavaHop: false,
    ...over
  } as TacticalState)

  let aborted = false
  const ctl: any = { get aborted () { return aborted }, abort () { aborted = true }, onAbort: [], interruptedBy: null }
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(0, 45, 0), onGround: true, yaw: 0, pitch: 0 },
    game: { dimension: 'minecraft:overworld' },
    health: 20, food: 20,
    entities: { 50: { id: 50, name: 'silverfish', isValid: true, position: new Vec3(2, 45, 0) } },
    inventory: { items: () => [], slots: [] },
    blockAt: () => ({ name: 'stone_bricks', boundingBox: 'block' }),
    clearControlStates () {}, setControlState () {},
    _client: new EventEmitter()
  })
  const session: any = {
    bot, bus: new EventEmitter(),
    current: { name: 'stronghold', params: { mode: 'fill', enter: true }, ctl },
    cfg: { lowHealth: 8 }, replanRevision: 0
  }
  let currentState = baseState()
  let executed = 0
  const sys = new TacticalSystem(session, {
    observe: () => currentState,
    execute: async () => { executed++; return { ok: true } },
    record: () => {}
  })
  sys.attach(bot)
  try {
    // 1) Silverfish during mode=fill at hp=20 -> frames.ts owns it natively, 0 interrupts!
    sys.update(true)
    assert.equal(ctl.aborted, false, 'silverfish at hp=20 must NOT abort stronghold mode=fill')
    assert.equal(executed, 0, 'strongholdFillOwned must not preempt mode=fill for silverfish at hp=20')

    // 2) Lava during mode=fill -> TacticalSystem MUST still intervene immediately!
    currentState = baseState({ lava: true })
    sys.update(true)
    assert.equal(ctl.aborted, true, 'lava hazard during mode=fill must still abort and rescue')
  } finally {
    sys.detach()
  }
})

test('W18-4: stages/end.ts endkit crafts bow before makeBed, guards food/homeLeash far from portal, and exits on zero progress', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'campaign', 'stages', 'end.ts'), 'utf8')
  const bowIdx = src.indexOf("if (!have('bow') && have('string') >= 3)")
  const makeBedIdx = src.indexOf('await makeBed()')
  assert.ok(bowIdx > 0 && makeBedIdx > 0, 'both bow craft and makeBed must exist in endkit')
  assert.ok(bowIdx < makeBedIdx, 'bow craft must run BEFORE makeBed so string×6 crafts bow instead of 1 white_wool')
  assert.ok(src.includes('!farFromPortal && have(FOOD) < 6'), 'endkit must skip stageRun(food)/homeLeash when far from spawn portal')
  assert.ok(src.includes('afterSnap === beforeSnap && canHurtEnd()'), 'endkit must exhaust runs on zero local progress when canHurtEnd is true')
})

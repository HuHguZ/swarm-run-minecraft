'use strict'
// Wave 31 Endgame tests (honest RSG 1.21.11):
// 1) bowlMeleeSpot: vanilla End fountain bowl (y=P-4) safe across all 16 yaws, >=6.5 bl from breath, LOS-checked;
// 2) bowlPerchAttack: deals >50 HP in a single seeing perch with stone_sword (0 beds, 0 breath dmg, stays through SCANNING#2, safe TAKEOFF hold);
// 3) fightFlying sword staging ring (14.8..16.2 outside landing=14.5 & inside STAY_R=16.5, portal:true bowl exit),
//    fightEnderman axe preference (no sweep chain-aggro), and porkchop conservation at hp=20 food=17;
// 4) Head-melee wideCone fallback + pre-End pocket bow craft in stages/end.ts.
import test = require('node:test')
import assert = require('node:assert/strict')
import fs = require('node:fs')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import * as digDown from '../src/dragon/dig-down-to'
import * as fallGuard from '../src/dragon/fall-guard'
import * as gameClock from '../src/game-clock'
import { bowlMeleeSpot, meleeSpot } from '../src/dragon/pillar-plan'
import { perchAttack, bestBodyWeapon, bodyCooldownMs } from '../src/dragon/pillar-run/perch'
import { fightSurvive, fightFlying } from '../src/dragon/pillar-run/fight-steps'
import { sitState } from '../src/dragon/pillar-run/sight-zones'
const walkMod: any = require('../src/dragon/pillar-run/walk')

function makeFountainWorld (P = 64, extraBlocks: Record<string, string> = {}) {
  return (p: any) => {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    const key = `${x},${y},${z}`
    if (extraBlocks[key]) {
      const n = extraBlocks[key]
      return { name: n, boundingBox: n === 'air' ? 'empty' : 'block', position: new Vec3(x, y, z) }
    }
    const r = Math.hypot(x, z)
    // Central bedrock pillar (0, P-4..P-1, 0)
    if (x === 0 && z === 0 && y >= P - 5 && y <= P - 1) return { name: 'bedrock', boundingBox: 'block', position: new Vec3(x, y, z) }
    // Torches on pillar sides at y = P - 2
    if (y === P - 2 && ((Math.abs(x) === 1 && z === 0) || (x === 0 && Math.abs(z) === 1))) return { name: 'wall_torch', boundingBox: 'empty', position: new Vec3(x, y, z) }
    // Bedrock bowl floor at y = P - 5 (r <= 2.5)
    if (y === P - 5 && r <= 2.55) return { name: 'bedrock', boundingBox: 'block', position: new Vec3(x, y, z) }
    // Bedrock rim at y = P - 4 (2.5 < r <= 3.5)
    if (y === P - 4 && r > 2.55 && r <= 3.55) return { name: 'bedrock', boundingBox: 'block', position: new Vec3(x, y, z) }
    // Flat end_stone island floor outside fountain at y <= P - 5
    if (y <= P - 5 && r <= 48) return { name: 'end_stone', boundingBox: 'block', position: new Vec3(x, y, z) }
    return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
  }
}

const TEST_REG = {
  blocksByName: {},
  entitiesByName: {
    ender_dragon: { metadataKeys: ['phase', 'health'] },
    area_effect_cloud: { metadataKeys: ['radius'] }
  },
  foodsByName: { cooked_porkchop: { name: 'cooked_porkchop', foodPoints: 8, saturation: 12.8, effectiveQuality: 20.8 } }
}

test('W31-1: bowlMeleeSpot finds safe LOS-clear bowl cell across all 16 yaws, rejects blocked LOS & cloudy bowl', () => {
  const P = 64
  const blockAt = makeFountainWorld(P)
  const makeBot = (entities: Record<string, any> = {}, pos = new Vec3(0.5, P - 4, 15.5)) => ({
    entity: { id: 1, position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities,
    blockAt,
    registry: TEST_REG,
    inventory: { items: () => [], slots: [] },
    health: 20,
    food: 20
  })

  // 1) All 16 yaw directions -> valid bowl cell at y=P-4, behind/beside dragon, >=6.5 bl from breath, outside 1.15 head/neck, below takeoff wings
  for (let i = 0; i < 16; i++) {
    const yaw = (i / 16) * Math.PI * 2
    const dragon: any = { id: 500 + i, name: 'ender_dragon', position: new Vec3(0.5, P + 0.5, 0.5), yaw, pitch: 0, metadata: [digDown.PHASE.FLAMING, 180] }
    const breathPos = new Vec3(0.5 + Math.sin(yaw) * 9, P - 4, 0.5 + Math.cos(yaw) * 9)
    const cloud: any = { id: 900 + i, name: 'area_effect_cloud', position: breathPos, metadata: [5.0] }
    const bot = makeBot({ [dragon.id]: dragon, [cloud.id]: cloud })
    const parts = digDown.partsOf(bot, dragon, null)
    const spot = bowlMeleeSpot(bot, dragon, parts)
    assert.ok(spot, `bowlMeleeSpot must exist for yaw index ${i}`)
    assert.equal(spot.feet.y, P - 4, 'bowl feet must be at P - 4 (max.y = P - 2.2 <= wing.min.y)')
    assert.ok(spot.feet.y + 1.8 <= P - 2.0, 'player head must stay strictly below Y - 2.0 takeoff wing box')
    assert.ok(Math.hypot(spot.feet.x - breathPos.x, spot.feet.z - breathPos.z) >= 6.5, 'bowl cell must be >= 6.5 bl from breath cloud center')
    assert.equal(digDown.overlap(digDown.playerBox(spot.feet), digDown.inflate(parts.head, 1.15)), false)
    assert.equal(digDown.overlap(digDown.playerBox(spot.feet), digDown.inflate(parts.neck, 1.15)), false)
    assert.ok(spot.reach <= 2.95 || spot.jumpReach <= 2.95, 'body must be within honest 2.95 melee reach')
  }

  // 2) Blocking overhead cells with solid blocks -> honest LOS check rejects all blocked cells
  const blocked: Record<string, string> = {}
  for (const [bx, bz] of [[1, 1], [-1, 1], [1, -1], [-1, -1], [0, 2], [0, -2], [2, 0], [-2, 0]]) {
    blocked[`${bx},${P - 2},${bz}`] = 'cobblestone'
  }
  const dragonB: any = { id: 600, name: 'ender_dragon', position: new Vec3(0.5, P + 0.5, 0.5), yaw: 0, pitch: 0, metadata: [digDown.PHASE.FLAMING, 180] }
  const botBlocked = { ...makeBot({ [dragonB.id]: dragonB }), blockAt: makeFountainWorld(P, blocked) }
  assert.equal(bowlMeleeSpot(botBlocked, dragonB, digDown.partsOf(botBlocked, dragonB, null)), null, 'must reject cells with solid block overhead')

  // 3) Fireball cloud covering entire bowl -> returns null so perchAttack falls back safely
  const centerCloud: any = { id: 999, name: 'area_effect_cloud', position: new Vec3(0.5, P - 4, 0.5), metadata: [4.5] }
  const botCloudy = makeBot({ [dragonB.id]: dragonB, [centerCloud.id]: centerCloud })
  assert.equal(bowlMeleeSpot(botCloudy, dragonB, digDown.partsOf(botCloudy, dragonB, null)), null, 'must reject bowl covered by fireball cloud')
})

test('W31-2: bowlPerchAttack deals >50 HP on a single perch with stone_sword (0 breath dmg, holds through SCANNING#2 & TAKEOFF)', async () => {
  const P = 64
  const blockAt = makeFountainWorld(P)
  const stoneSword = { name: 'stone_sword', type: 10, count: 1 }
  const stoneAxe = { name: 'stone_axe', type: 11, count: 1 }
  const ironAxe = { name: 'iron_axe', type: 12, count: 1 }
  const ironSword = { name: 'iron_sword', type: 13, count: 1 }

  // Weapon selection math for body (dmg/4 + 1)*speed
  assert.equal(bestBodyWeapon({ inventory: { items: () => [stoneAxe, stoneSword], slots: [] } }).name, 'stone_sword')
  assert.equal(bestBodyWeapon({ inventory: { items: () => [ironAxe, stoneSword], slots: [] } }).name, 'stone_sword')
  assert.equal(bestBodyWeapon({ inventory: { items: () => [stoneSword, ironSword], slots: [] } }).name, 'iron_sword')
  assert.equal(bodyCooldownMs(stoneSword), 575)

  // Live single-perch simulation: dragon starts at 200 HP in ROARING -> FLAMING -> SCANNING#2 -> TAKEOFF at sittingDamageReceived > 50!
  let dragonHp = 200
  let sitDmg = 0
  let phase = digDown.PHASE.ROARING
  const dragon: any = {
    id: 777,
    name: 'ender_dragon',
    position: new Vec3(0.5, P + 0.5, 0.5),
    yaw: 0, // facing +Z, breath cloud at (0.5, 60, 9.5)
    pitch: 0,
    get metadata () { return [phase, dragonHp] }
  }
  const flameCloud: any = { id: 778, name: 'area_effect_cloud', position: new Vec3(0.5, P - 4, 9.5), metadata: [5.0] }
  const partsHit: number[] = []
  let equipped = stoneSword
  let enteredCloud = false

  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(1.5, P - 4, -0.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
    entities: { [dragon.id]: dragon, [flameCloud.id]: flameCloud },
    blockAt,
    health: 15, // below old 16 takeoffMinHp threshold — bowl must NOT skip!
    food: 18,
    heldItem: stoneSword,
    inventory: { items: () => [stoneSword, stoneAxe], slots: [] },
    registry: TEST_REG,
    setControlState: () => {},
    getControlState: () => false,
    look: async (y: number, p: number) => { bot.entity.yaw = y; bot.entity.pitch = p },
    lookAt: async () => {},
    equip: async (it: any) => { equipped = it; bot.heldItem = it },
    attack: (target: any) => {
      partsHit.push(target.id - dragon.id)
      // Check bot never entered breath cloud
      if (Math.hypot(bot.entity.position.x - flameCloud.position.x, bot.entity.position.z - flameCloud.position.z) < 5.0) enteredCloud = true
      // Exact 1.21.11 PART.body stone_sword damage = 5/4 + 1 = 2.25
      const dmg = target.id === dragon.id + digDown.PART.body ? 2.25 : 5.0
      dragonHp = Math.max(0, dragonHp - dmg)
      sitDmg += dmg
      // Cycle phases like real perch: ROARING -> FLAMING -> SCANNING#2 -> FLAMING#2 -> TAKEOFF once sitDmg > 50!
      if (partsHit.length === 2) phase = digDown.PHASE.FLAMING
      else if (partsHit.length === 12) phase = digDown.PHASE.SCANNING
      else if (partsHit.length === 15) phase = digDown.PHASE.FLAMING
      if (sitDmg > 50) {
        phase = digDown.PHASE.TAKEOFF
        dragon.position = new Vec3(0.5, P + 5.5, 13.0) // clears fountain so takeoff hold exits cleanly
      }
    }
  })

  // Seed sitState with roared=true & prior sitRec.dmg=45 (would abort head-melee at 44 cap!)
  const rec = sitState(dragon, digDown.PHASE.ROARING, gameClock.now())
  rec.dmg = 45
  const stats: any = { perches: [], dmg: 0, melee: 0, dodges: {}, ate: [], hid: [] }
  const ctl: any = { aborted: false, beds: false, onAbort: [], stats }
  const track = { tick: () => dragon, vel: () => new Vec3(0, 0, 0), yAgo: () => null }

  // Speed up test clock slightly by shrinking sleep? No, use fast gameClock rate if available, or test real timing (23 * 575ms = 13s wall if 1x) -> accelerate gameClock!
  const origNow = gameClock.now
  const origSleep = digDown.sleep
  let fakeMs = origNow()
  ;(gameClock as any).now = () => fakeMs
  const origSetTimeout = gameClock.setTimeout
  ;(gameClock as any).setTimeout = (fn: any, ms: number) => setTimeout(fn, Math.min(5, ms))
  // Patch sleep via perch's digDown reference? perch imports sleep directly; advance fakeMs on yieldTick/setImmediate!
  const ticker = setInterval(() => { fakeMs += 120 }, 1)
  try {
    await perchAttack({ bot }, ctl, { dragon: {} }, stats, track)
  } finally {
    clearInterval(ticker)
    ;(gameClock as any).now = origNow
    ;(gameClock as any).setTimeout = origSetTimeout
    void origSleep
  }

  assert.equal(equipped.name, 'stone_sword', 'bowlPerchAttack must use stone_sword for body DPS')
  assert.equal(enteredCloud, false, 'bowlPerchAttack must NEVER enter the breath cloud')
  assert.ok(partsHit.length >= 23, `expected >=23 body hits to cross 50 HP cap, got ${partsHit.length}`)
  assert.ok(partsHit.every(p => p === digDown.PART.body), 'all bowl attacks must target PART.body')
  assert.ok(200 - dragonHp > 50, `expected >50 HP dealt in a single perch, got ${(200 - dragonHp).toFixed(2)}`)
  assert.equal(phase, digDown.PHASE.TAKEOFF, 'dragon must transition to TAKEOFF after >50 sitting dmg')
  assert.equal(stats.perches[0].bowl, true, 'telemetry must tag bowl perch')
  assert.match(String(stats.perches[0].left || ''), /переждал в чаше/, 'must hold safely on P-4 during TAKEOFF')
})

test('W31-3: fightFlying waits on 14.8..16.2 ring (outside landing=14.5), fightEnderman prefers axe, fightSurvive saves porkchops at hp=20 food=17', async () => {
  // 1) fightFlying ring & bowl exit with portal:true
  const fightSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/fight-steps.ts'), 'utf8')
  assert.match(fightSrc, /rMinWait = swordRing \? 14\.8 : 9/, 'pure sword wait ring must start outside landing r=14.5')
  assert.match(fightSrc, /rMaxWait = swordRing \? 16\.2 : 14/, 'pure sword wait ring must stay inside STAY_R=16.5')
  assert.match(fightSrc, /portal: fromBowl/, 'exiting from bowl (fromC < 5) must pass portal: true')

  // Behavioral check: at r=15.5 (inside 14.8..16.2), fightFlying does NOT call walkTo/stepTo!
  const dragon: any = { id: 801, name: 'ender_dragon', position: new Vec3(30, 80, 0), yaw: 0, pitch: 0, metadata: [digDown.PHASE.HOLDING, 150] }
  let moved = false
  const botFly: any = {
    entity: { id: 1, position: new Vec3(16.0, 60, 0.5), yaw: 0, pitch: 0, onGround: true },
    entities: { [dragon.id]: dragon },
    blockAt: makeFountainWorld(64),
    health: 20,
    food: 17,
    inventory: { items: () => [{ name: 'stone_sword', count: 1 }, { name: 'cooked_porkchop', count: 3 }], slots: [] },
    registry: TEST_REG,
    look: async () => {},
    setControlState: () => {},
    getControlState: () => false
  }
  const origWalkTo = walkMod.walkTo
  walkMod.walkTo = async () => { moved = true; return { ok: true } }
  try {
    const parts = digDown.partsOf(botFly, dragon, null)
    const turn = await fightFlying(
      { session: { bot: botFly }, ctl: { aborted: false, beds: false, stats: {} }, rep: {}, stats: {}, bot: botFly, track: {}, d: dragon, deadline: gameClock.now() + 60000, crystalRetry: gameClock.now() + 60000, lastShot: 0 } as any,
      { ph: digDown.PHASE.HOLDING, hp: 150, parts, me: botFly.entity.position, window: false, perched: false }
    )
    assert.equal(moved, false, 'fightFlying must hold steady at r=15.5 without unnecessary reposition')
    assert.equal(turn, undefined)
  } finally {
    walkMod.walkTo = origWalkTo
  }

  // 2) fightEnderman equips stone_axe even WITHOUT neutral enderman within 3.5 bl (3-shot crit, 0 sweep)
  let usedWeapon: string | null = null
  const target: any = { id: 501, name: 'enderman', isValid: true, position: new Vec3(2.2, 60, 0) }
  const botE: any = {
    entity: { id: 1, position: new Vec3(0, 60, 0), yaw: 0, pitch: 0, onGround: false, velocity: new Vec3(0, -0.1, 0) },
    entities: { 501: target },
    health: 20,
    food: 20,
    heldItem: null,
    inventory: { items: () => [{ name: 'stone_sword', count: 1 }, { name: 'stone_axe', count: 1 }], slots: [] },
    blockAt: () => ({ name: 'end_stone', boundingBox: 'block', position: new Vec3(0, 59, 0) }),
    lookAt: async () => {},
    setControlState: () => {},
    getControlState: () => false,
    equip: async (w: any) => { botE.heldItem = w; usedWeapon = w.name },
    attack: () => { target.isValid = false }
  }
  await walkMod.fightEnderman({ bot: botE }, { aborted: false }, { endermen: 0, dodges: {} }, target, null)
  assert.equal(usedWeapon, 'stone_axe', 'fightEnderman must prefer stone_axe over stone_sword (faster 3-shot crit, zero sweep)')

  // 3) fightSurvive porkchop conservation: hp=20 food=17 -> do NOT eat; hp=20 food=14 -> DO eat; hp=18 food=17 -> DO eat
  const runSurvive = async (health: number, food: number) => {
    let eats = 0
    const pork = { name: 'cooked_porkchop', count: 3, type: 20 }
    const botS: any = {
      entity: { id: 1, position: new Vec3(15.5, 60, 0.5), yaw: 0, pitch: 0, onGround: true, isInWater: false },
      entities: {},
      blockAt: makeFountainWorld(64),
      health,
      food,
      heldItem: null,
      inventory: { items: () => [pork], slots: [] },
      registry: TEST_REG,
      setControlState: () => {},
      getControlState: () => false,
      equip: async (it: any) => { botS.heldItem = it },
      consume: async () => { eats++; botS.food = Math.min(20, botS.food + 8) }
    }
    await fightSurvive(
      { session: { bot: botS, mcData: TEST_REG }, ctl: { aborted: false, stats: { ate: [], dodges: {} } }, rep: {}, stats: { ate: [], dodges: {} }, bot: botS } as any,
      { ph: digDown.PHASE.HOLDING, ctx: { clouds: [], fireballs: [], parts: null, breath: null } }
    )
    return eats
  }
  assert.equal(await runSurvive(20, 17), 0, 'must NOT waste a whole porkchop at hp=20 food=17')
  assert.equal(await runSurvive(20, 14), 1, 'must eat porkchop once food<=14 (6+ hunger utilized)')
  assert.equal(await runSurvive(18, 17), 1, 'must eat porkchop at hp=18 food=17 to restore natural regen')
})

test('W31-4: meleeSpot wideCone recovers head spot when dead-center 0.14 cone is blocked, and stages/end.ts crafts pre-End bow', () => {
  const P = 64
  const dragon: any = { id: 850, name: 'ender_dragon', position: new Vec3(0.5, P, 0.5), yaw: 0, pitch: 0, metadata: [digDown.PHASE.FLAMING, 120] }
  // Head is at (0.5, 63, 7.0); block x=0 (dead center) at z=8..10 with lava so 0.14 cone has no spot, while x=2 (ang ~0.18..0.22) is open!
  const bot: any = {
    entity: { id: 1, position: new Vec3(2.5, 61, 10.5), yaw: 0, pitch: 0, onGround: true },
    entities: { [dragon.id]: dragon },
    blockAt: (p: any) => {
      const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
      if (y === 60 && (x === 0 || x === -1 || x === 1) && z >= 8 && z <= 10) return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
      if (y < 60 && (x === 0 || x === -1 || x === 1) && z >= 8 && z <= 10) return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
      if (y <= 60) return { name: 'end_stone', boundingBox: 'block', position: new Vec3(x, y, z) }
      return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) }
    },
    inventory: { items: () => [], slots: [] },
    registry: { blocksByName: {} }
  }
  const parts = digDown.partsOf(bot, dragon, null)
  assert.equal(meleeSpot(bot, dragon, parts, { blind: false, wideCone: false }), null, 'strict 0.14 cone should miss when center x=-1..1 is void')
  const wide = meleeSpot(bot, dragon, parts, { blind: false, wideCone: true })
  assert.ok(wide, 'wideCone fallback during locked ROARING/FLAMING must recover a valid head spot')
  assert.equal(digDown.overlap(digDown.playerBox(wide.feet), digDown.inflate(parts.head, 1.15)), false)

  const endSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/end.ts'), 'utf8')
  assert.match(endSrc, /if \(!have\('bow'\) && arrowsNow\(\) > 0 && have\('string'\) >= 3 && have\('crafting_table'\)\)/,
    'ensureEndPickaxe must craft bow from pocket string+stick before End entry when carrying arrows')
})

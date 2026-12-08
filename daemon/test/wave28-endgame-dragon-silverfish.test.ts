'use strict'
// Wave 28 regression tests:
// 1) Dragon melee hurt-box & healing discipline (w27 s2 died at (6,60,1) inside neck/head hurt box with food=17 & porkchops×4).
// 2) Stronghold silverfish 1-shot axe defense + walk/dig intercept (w27 s1@4m & s3@19.1m died to Silverfish swarm after stone_sword 5dmg woke infested bricks).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Vec3 } from 'vec3'
import { EventEmitter } from 'node:events'
import * as gameClock from '../src/game-clock'
import { PHASE } from '../src/dragon/dig-down-to'
import { inDragonHurtBox } from '../src/dragon/pillar-run/walk'
import { meleeSpot } from '../src/dragon/pillar-plan'
import { partsOf } from '../src/dragon/dig-down-to'
import { fightSurvive } from '../src/dragon/pillar-run/fight-steps'
import {
  bestSilverfishWeapon,
  clearSilverfish,
  watchSilverfishWalk,
  guardedStrongholdDig
} from '../src/endportal/silverfish'

test('W28-1: inDragonHurtBox blocks perched neck/head at (6,60,1) while allowing valid meleeSpot, and walk.ts/perch.ts guard real hurt box', () => {
  // Dragon perched on fountain (0, 62, 0), facing +X (Mineflayer dragon yaw = +pi/2 -> dir = (+1, 0, 0)):
  // neck is ~5.5 blocks ahead -> (5.5, 62, 0), head ~6.5 ahead -> (6.5, 62, 0).
  const dragon: any = {
    id: 10,
    name: 'ender_dragon',
    position: new Vec3(0.5, 61.5, 0.5),
    yaw: Math.PI / 2,
    metadata: []
  }
  const mkBot = (pos: Vec3): any => ({
    entity: { position: pos, onGround: true, yaw: 0, pitch: 0 },
    health: 20,
    food: 20,
    entities: { 10: dragon },
    inventory: { items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cobblestone', count: 32 }], slots: new Array(45).fill(null) },
    blockAt: (v: Vec3) => ({
      name: Math.floor(v.y) <= 59 ? 'end_stone' : 'air',
      position: v.floored(),
      boundingBox: Math.floor(v.y) <= 59 ? 'block' : 'empty'
    })
  })

  // Point-blank inside neck/head hurt box (w27 s2 death spot ~(6, 60, 1))
  const botInside = mkBot(new Vec3(6.0, 60.0, 0.8))
  assert.equal(inDragonHurtBox(botInside), true, 'must detect player inside 1.05 neck/head hurt box')

  // Valid meleeSpot (meleePad = 1.15 > 1.05) must NOT trigger inDragonHurtBox
  const parts = partsOf(botInside, dragon, null)
  const spot = meleeSpot(botInside, dragon, parts, { blind: false, flame: null })
  assert.ok(spot, 'expected valid meleeSpot on flat floor around fountain')
  const botSpot = mkBot(spot.ground)
  assert.equal(inDragonHurtBox(botSpot), false, 'valid meleeSpot (pad 1.15) must stay outside 1.05 hurt box')

  // Source guards: walk.ts uses !inDragonHurtBox in both walkTo & walkOnce; perch.ts checks nearHead in stopAir & perchHitMove + low HP / takeoffOnHit
  const walkSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/walk.ts'), 'utf8')
  assert.equal((walkSrc.match(/!inDragonHurtBox\(/g) || []).length, 2, 'both walkTo and walkOnce skipMelee must check !inDragonHurtBox')

  const perchSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/perch.ts'), 'utf8')
  assert.match(perchSrc, /stopAir = \(\) => !pa\.standing\(\) \? 'уже взлетел' : pa\.nearHead\(\)/, 'perchWalk stopAir must abort walkTo when nearHead triggers')
  assert.match(perchSrc, /riskyTakeoff = pa\.perch\.hits > 0 && takeoffOnHit\(\)/, 'perchHitTrack must guard cumulative takeoffOnHit mid-perch')
  assert.match(perchSrc, /const minMeleeHp = canHealNow\(bot\) \? 12 : 4/, 'perchHitGuard must bail out on low HP mid-melee')
  assert.match(perchSrc, /!pa\.standing\(\) \|\| pa\.nearHead\(\) \|\| \(hitBy\.get/, 'perchHitMove stepTo must stop on !standing or nearHead')
})

test('W28-2: fightSurvive eats during SITTING when food<18 (regen off) with porkchops, while holding at hp=16 food=20', async () => {
  const fightSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/fight-steps.ts'), 'utf8')
  assert.match(fightSrc, /swordSitHold = countOf\(bot, \/_bed\$\/\) < 1 && SITTING\.has\(ph\) && \(bot\.health \?\? 20\) >= 14 && \(bot\.food \?\? 20\) >= 18/,
    'swordSitHold must require hp>=14 AND food>=18 so regen-off bots eat before diving')

  let ateCount = 0
  const mcData = {
    foodsByName: {
      cooked_porkchop: { name: 'cooked_porkchop', foodPoints: 8, saturation: 12.8, effectiveQuality: 20.8 }
    }
  }
  const mkBot = (hp: number, food: number): any => ({
    entity: { position: new Vec3(14, 60, 0), onGround: true, yaw: 0, pitch: 0 },
    health: hp,
    food,
    entities: {},
    heldItem: null,
    registry: mcData,
    inventory: {
      items: () => [{ name: 'iron_sword', count: 1 }, { name: 'cooked_porkchop', count: 4 }],
      slots: new Array(45).fill(null)
    },
    equip: async (it: any) => { bRef.heldItem = it },
    consume: async () => { ateCount++; bRef.food = 20 },
    activateItem: () => {},
    deactivateItem: () => {},
    blockAt: (v: Vec3) => ({
      name: Math.floor(v.y) <= 59 ? 'end_stone' : 'air',
      position: v.floored(),
      boundingBox: Math.floor(v.y) <= 59 ? 'block' : 'empty'
    }),
    setControlState: () => {},
    clearControlStates: () => {}
  })

  // Case A: hp=13, food=17 (exact w27 s2 state — regen OFF, porkchop×4 in pocket) during SITTING -> MUST eat!
  let bRef = mkBot(13, 17)
  const fxLow: any = {
    session: { bot: bRef, mcData },
    bot: bRef,
    ctl: { aborted: false, beds: false, stats: { dodges: {}, ate: [], hid: [] } },
    rep: {},
    stats: { dodges: {}, ate: [], hid: [] },
    st: null
  }
  await fightSurvive(fxLow, {
    ph: PHASE.FLAMING,
    ctx: { clouds: [], fireballs: [], parts: null, breath: null }
  } as any)
  assert.equal(ateCount, 1, 'fightSurvive must eat during SITTING when hp=13 & food=17 (regen OFF) with food in pocket')

  // Case B: hp=16, food=20 during SITTING -> should NOT waste perch time eating
  ateCount = 0
  bRef = mkBot(16, 20)
  const fxFull: any = {
    session: { bot: bRef, mcData },
    bot: bRef,
    ctl: { aborted: false, beds: false, stats: { dodges: {}, ate: [], hid: [] } },
    rep: {},
    stats: { dodges: {}, ate: [], hid: [] },
    st: null
  }
  await fightSurvive(fxFull, {
    ph: PHASE.FLAMING,
    ctx: { clouds: [], fireballs: [], parts: null, breath: null }
  } as any)
  assert.equal(ateCount, 0, 'fightSurvive must NOT eat during SITTING when hp=16 & food=20')
})

test('W28-3: bestSilverfishWeapon selects >=8dmg 1-shot axe over stone_sword and clearSilverfish kills in 1 charged hit without hitting through walls', async () => {
  const mkInv = (names: string[]) => ({
    inventory: { items: () => names.map(name => ({ name, count: 1 })) }
  })
  // Typical stronghold kit (w27 s1 & s3): stone_sword + stone_axe -> MUST pick stone_axe (9 dmg >= 8 HP -> 1-shot!)
  const w1 = bestSilverfishWeapon(mkInv(['stone_sword', 'stone_axe', 'iron_pickaxe']))
  assert.ok(w1 && w1.name === 'stone_axe' && w1.oneShot === true && w1.damage >= 8 && w1.cooldownMs >= 1250,
    `expected 1-shot stone_axe over stone_sword, got ${JSON.stringify(w1)}`)

  // Iron sword (6 dmg < 8 HP) + iron axe (9 dmg >= 8 HP) -> MUST pick iron_axe
  const w2 = bestSilverfishWeapon(mkInv(['iron_sword', 'iron_axe']))
  assert.ok(w2 && w2.name === 'iron_axe' && w2.oneShot === true)

  // Netherite sword (8 dmg >= 8 HP, 680ms) beats stone_axe (1320ms)
  const w3 = bestSilverfishWeapon(mkInv(['stone_axe', 'netherite_sword']))
  assert.ok(w3 && w3.name === 'netherite_sword' && w3.oneShot === true)

  // Live clearSilverfish test with mocked fast clock
  let fakeNow = 10000
  const origNow = gameClock.now
  const origSleep = gameClock.sleep
  ;(gameClock as any).now = () => fakeNow
  ;(gameClock as any).sleep = async (ms: number) => { fakeNow += ms }
  try {
    const sf: any = { id: 77, name: 'silverfish', isValid: true, position: new Vec3(2.0, 0, 0) }
    const equipped: string[] = []
    const attacked: { id: number, at: number, weapon: string | null }[] = []
    const bot: any = {
      entity: { position: new Vec3(0, 0, 0), yaw: 0, pitch: 0 },
      health: 18,
      food: 20,
      heldItem: { name: 'stone_sword' },
      entities: { 77: sf },
      inventory: {
        items: () => [{ name: 'stone_sword', count: 1 }, { name: 'stone_axe', count: 1 }]
      },
      equip: async (it: any) => { equipped.push(it.name); bot.heldItem = it },
      lookAt: async () => {},
      attack: (e: any) => {
        attacked.push({ id: e.id, at: fakeNow, weapon: bot.heldItem?.name ?? null })
        // 1-shot kill on full-charge axe
        e.isValid = false
        delete bot.entities[e.id]
      },
      setControlState: () => {},
      clearControlStates: () => {},
      blockAt: (v: Vec3) => ({
        name: Math.floor(v.y) < 0 ? 'stone_bricks' : 'air',
        position: v.floored(),
        boundingBox: Math.floor(v.y) < 0 ? 'block' : 'empty'
      })
    }
    const res = await clearSilverfish({ bot }, { aborted: false, onAbort: [] }, { radius: 6, timeoutSeconds: 10, retreatAtHealth: 10 })
    assert.deepEqual(equipped, ['stone_axe'], 'must switch from stone_sword to stone_axe')
    assert.equal(attacked.length, 1, 'must kill 8 HP silverfish in 1 charged swing')
    assert.equal(attacked[0].weapon, 'stone_axe')
    assert.ok(attacked[0].at >= 10000 + 1320, `must wait full axe cooldown after equip (>=11320), swung at ${attacked[0].at}`)
    assert.equal(res.killed, 1)

    // Wall LOS check: silverfish behind solid stone_bricks wall at x=1 must NOT be attacked
    const sfWall: any = { id: 88, name: 'silverfish', isValid: true, position: new Vec3(2.2, 0, 0) }
    let wallSwings = 0
    const botWall: any = {
      ...bot,
      entities: { 88: sfWall },
      heldItem: { name: 'stone_axe' },
      attack: () => { wallSwings++ },
      blockAt: (v: Vec3) => {
        const isWall = Math.floor(v.x) === 1 && Math.floor(v.y) >= 0 && Math.floor(v.y) <= 2
        return {
          name: isWall || Math.floor(v.y) < 0 ? 'stone_bricks' : 'air',
          position: v.floored(),
          boundingBox: isWall || Math.floor(v.y) < 0 ? 'block' : 'empty'
        }
      }
    }
    await clearSilverfish({ bot: botWall }, { aborted: false, onAbort: [] }, { radius: 6, timeoutMs: 250, retreatAtHealth: 10 })
    assert.equal(wallSwings, 0, 'must NEVER attack silverfish through a solid wall')
  } finally {
    ;(gameClock as any).now = origNow
    ;(gameClock as any).sleep = origSleep
  }
})

test('W28-4: watchSilverfishWalk aborts walk BEFORE silverfish bites and guardedStrongholdDig aborts dig & clears silverfish', async () => {
  // 1) watchSilverfishWalk
  const sf: any = { id: 5, name: 'silverfish', isValid: true, position: new Vec3(3.5, 0, 0) }
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 0, 0) },
    health: 20,
    food: 20,
    entities: { 5: sf },
    pathfinder: { setGoal: () => {} },
    clearControlStates: () => {},
    setControlState: () => {},
    inventory: { items: () => [{ name: 'stone_axe', count: 1 }] },
    heldItem: { name: 'stone_axe' },
    equip: async () => {},
    lookAt: async () => {},
    attack: (e: any) => { e.isValid = false; delete bot.entities[e.id] }
  })
  const sub = { aborted: false, onAbort: [] as (() => void)[] }
  const walkRes = await watchSilverfishWalk(bot, sub, () => new Promise(resolve => {
    sub.onAbort.push(() => resolve({ ok: false, error: 'прервано' }))
  }))
  assert.equal(sub.aborted, true, 'watchSilverfishWalk must abort sub when silverfish <= 4.2 bl.')
  assert.equal(walkRes.silverfish, true, 'watchSilverfishWalk must flag silverfish=true')

  // 2) guardedStrongholdDig aborts dig on silverfish spawn and clears it with 1-shot axe
  const sf2: any = { id: 9, name: 'silverfish', isValid: true, position: new Vec3(1.8, 0, 0) }
  bot.entities = {}
  let digAborted = false
  await guardedStrongholdDig({ bot }, { aborted: false, onAbort: [] }, async digSub => {
    bot.entities[9] = sf2
    bot.emit('entityHurt', bot.entity)
    digAborted = digSub.aborted
    return { ok: false, dug: 1, moved: 0 }
  })
  assert.equal(digAborted, true, 'guardedStrongholdDig must abort digSub immediately on silverfish hurt')
  assert.equal(bot.entities[9], undefined, 'guardedStrongholdDig must kill the spawned silverfish after aborting dig')

  // 3) Source wiring checks
  const roomSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/room-steps.ts'), 'utf8')
  assert.match(roomSrc, /watchSilverfishWalk\(/, 'roomWalk must watch for silverfish during walkTo')
  assert.match(roomSrc, /guardedStrongholdDig\(/, 'room-steps must guard honestBore/toLevel/breakIn')
  const framesSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/frames.ts'), 'utf8')
  assert.match(framesSrc, /clearSilverfish\(/, 'frames.ts must use 1-shot clearSilverfish')
})

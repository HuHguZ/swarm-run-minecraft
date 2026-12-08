'use strict'
// Wave 24 Endgame: 0-food End fight deadlock removal (canHealNow -> hideAndHeal exits immediately,
// fightCriticalSurvive/fightSurvive/route.ts skip impossible hole heal, perchAttack keeps swinging at hp>=5 without food),
// stages/end.ts recoverFirst guard + lastDragonHp persistence + underground cliff goto + stronghold corridor torches.
import test = require('node:test')
import assert = require('node:assert/strict')
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Vec3 } from 'vec3'
import * as digDown from '../src/dragon/dig-down-to'
import * as walkMod from '../src/dragon/pillar-run/walk'
import { canHealNow, hideAndHeal } from '../src/dragon/pillar-run/walk'
import { fightCriticalSurvive, fightSurvive } from '../src/dragon/pillar-run/fight-steps'
import { perchAttack } from '../src/dragon/pillar-run/perch'
import { sitState } from '../src/dragon/pillar-run/sight-zones'
import { meleeSpot } from '../src/dragon/pillar-plan'
import * as gameClock from '../src/game-clock'

test('W24-1: canHealNow accurately distinguishes healable vs 0-food/low-hunger states and hideAndHeal exits immediately when 0 food', async () => {
  const mkBot = (food: number, items: any[], effects: any = {}): any => ({
    entity: { position: new Vec3(10, 60, 0), onGround: true, isInWater: false, yaw: 0, pitch: 0 },
    health: 6,
    food,
    effects,
    entities: {},
    inventory: { items: () => items, slots: [] },
    blockAt: () => ({ name: 'end_stone', boundingBox: 'block', position: new Vec3(10, 59, 0) })
  })

  // 0 food + food=16 + no regen -> CANNOT heal
  const hungryBot = mkBot(16, [{ name: 'stone_sword', count: 1 }, { name: 'netherrack', count: 40 }])
  assert.equal(canHealNow(hungryBot), false)

  // food >= 18 -> CAN natural regen
  assert.equal(canHealNow(mkBot(18, [])), true)

  // food < 18 but has cooked_porkchop -> CAN eat & heal
  assert.equal(canHealNow(mkBot(15, [{ name: 'cooked_porkchop', count: 1 }])), true)

  // hideAndHeal with 0 food must return immediately without digging a hole or sleeping 60s!
  const stats: any = { hid: [], dodges: {} }
  const t0 = Date.now()
  await hideAndHeal({ bot: hungryBot }, { aborted: false }, {}, stats, { until: 16, maxMs: 60000 })
  assert.ok(Date.now() - t0 < 200, 'hideAndHeal with 0 food must exit immediately, not wait 60s')
  assert.equal(stats.hid.length, 0, 'hideAndHeal with 0 food must NOT dig a hole')
})

test('W24-2: fightCriticalSurvive and fightSurvive do NOT deadlock on hideAndHeal at hp<=7 when 0 food & food<18', async () => {
  const bot: any = {
    entity: { position: new Vec3(10, 62, 0), onGround: true, isInWater: false, yaw: 0, pitch: 0 },
    health: 6,
    food: 15,
    effects: {},
    entities: {},
    inventory: { items: () => [{ name: 'stone_sword', count: 1 }], slots: new Array(45).fill(null) },
    blockAt: (v: Vec3) => ({ name: Math.floor(v.y) <= 61 ? 'end_stone' : 'air', boundingBox: Math.floor(v.y) <= 61 ? 'block' : 'empty', position: v.floored() }),
    setControlState: () => {},
    clearControlStates: () => {}
  }
  const fx: any = {
    session: { bot },
    bot,
    ctl: { aborted: false, bedsOnly: false, beds: false },
    rep: {},
    stats: { hid: [], dodges: {} },
    st: null
  }
  const tick: any = { ph: digDown.PHASE.HOLDING, ctx: { clouds: [], fireballs: [], parts: null, breath: null } }

  const rCrit = await fightCriticalSurvive(fx, tick)
  assert.equal(rCrit, undefined, 'fightCriticalSurvive must NOT return next/hideAndHeal when 0 food')
  const rSurv = await fightSurvive(fx, tick)
  assert.equal(rSurv, undefined, 'fightSurvive must NOT return next/hideAndHeal when 0 food')
  assert.equal(fx.stats.hid.length, 0)
})

test('W24-3: perchAttack continues hitting sitting dragon at hp=8 when 0 food (no skippedPerch deadlock)', async () => {
  let dragonHp = 40
  const dragon: any = { id: 9824, name: 'ender_dragon', position: new Vec3(0.5, 62, 0.5), yaw: Math.PI, pitch: 0, metadata: [5, dragonHp] }
  const sword = { name: 'stone_sword', count: 1, slot: 36 }
  let headSwings = 0
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(0.5, 61, 8.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    health: 8,
    food: 15,
    entities: { 9824: dragon },
    effects: {},
    heldItem: sword,
    registry: { entitiesByName: { ender_dragon: { metadataKeys: ['phase', 'health'] } } },
    inventory: { items: () => [sword, { name: 'netherrack', count: 40 }], slots: [] },
    look: async () => {},
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    clearControlStates: () => {},
    setControlState: () => {},
    attack: (target: any) => {
      if (target && target.id === dragon.id + digDown.PART.head) {
        headSwings++
        dragonHp = Math.max(0, dragonHp - 5)
        dragon.metadata[1] = dragonHp
        if (headSwings >= 4) dragon.metadata[0] = digDown.PHASE.TAKEOFF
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
  assert.ok(spot)
  bot.entity.position = spot.ground.clone()
  const rec = sitState(dragon, 5, gameClock.now() - 500)
  rec.roared = true
  rec.dmg = 0
  const track = { tick: () => dragon, vel: () => new Vec3(0, 0, 0) }
  const stats: any = { melee: 0, dmg: 0, perches: [], dodges: {}, skippedPerch: 0 }
  try {
    await perchAttack({ bot }, { aborted: false, beds: false, onAbort: [] }, { dragon: {} }, stats, track)
    assert.equal(stats.skippedPerch, 0, 'must NOT skip perch at hp=8 when 0 food')
    assert.ok(headSwings >= 4, `expected >= 4 head swings at hp=8 with 0 food, got ${headSwings}`)
    assert.ok(dragonHp < 40, `expected dragon damaged from 40, got ${dragonHp}`)
  } finally {
    ;(digDown.build as any).towerUp = origTower
    ;(walkMod as any).walkTo = origWalkTo
  }
})

test('W24-4: stages/end.ts and route.ts guard recoverFirst on food/hunger, persist lastDragonHp, use surface:false underground cliff goto, and craft stronghold torches', () => {
  const routeSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/dragon/route.ts'), 'utf8')
  assert.match(routeSrc, /df\.p\.recoverFirst && \(bot\.health \?\? 20\) < 14 && canHealNow\(bot\)/)

  const endSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/end.ts'), 'utf8')
  assert.match(endSrc, /\(state\.health \?\? 20\) < 14 && \(have\(FOOD\) > 0 \|\| \(state\.food \?\? 0\) >= 18\)/)
  assert.match(endSrc, /let lastDragonHp: number \| null = null/)
  assert.match(endSrc, /if \(sit\.surface\) await goToward\(\{ x: sx, z: sz \}, 2\)/)
  assert.match(endSrc, /surface: false, timeoutSeconds: 45/)
  assert.match(endSrc, /have\('torch'\) < 4 && have\(\/\^\(coal\|charcoal\)\$\/\) >= 1 && have\('stick'\) >= 1/)
  assert.equal(/const progressed\s*=/.test(endSrc), false)
})

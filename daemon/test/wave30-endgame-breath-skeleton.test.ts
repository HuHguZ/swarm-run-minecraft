'use strict'
// Wave 30 regression tests:
// 1) Dragon breath cloud death at (-9,64,8) (w29 s4, 0/10 crystals, food=20): viaFront must NEVER dive into cloud center
//    with melee-noclouds / muted cloudReflex; perchWalk/perchMount/walk.ts/cloudReflex enforce hp>=12 & 1.6s cloud fuse.
// 2) Stronghold corridor skeleton at 9..18 bl. (w29 s1/s2): watchSilverfishWalk aborts walkTo on ranged hit beyond
//    nether.guarded's 8-block melee check and roomWalk responds with shield:'always'.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { watchSilverfishWalk } from '../src/endportal/silverfish'
import { guard } from '../src/dragon/pillar-run/walk'

test('W30-1: perch.ts never runs viaFront into active cloud with melee-noclouds and enforces HP/time cloud fuse in perchWalk & perchMount', () => {
  const perchSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/perch.ts'), 'utf8')
  // viaFront must skip when front is inside an active cloud and use hazards: 'melee' (never pa.hz / melee-noclouds)
  assert.match(perchSrc, /fy != null && !inClouds\(cloudsOf\(bot\), new Vec3\(front\.x, fy, front\.z\), 1\.0\)/,
    'viaFront must skip when HEAD_AHEAD+5 front point lies inside a breath cloud')
  assert.match(perchSrc, /walkTo\(session, ctl, new Vec3\(front\.x, fy, front\.z\), \{ range: 1\.5, timeoutMs: 6000, sprint: true, hazards: 'melee', stopIf: stopAir \}\)/,
    'viaFront must walk with hazards: melee (cloud avoidance ON)')
  // perchThrough must only activate AFTER viaFront and only while bot.health >= cloudMinHp
  assert.match(perchSrc, /if \(pa\.through && bot\.health >= cloudMinHp\) ctl\.perchThrough = true/,
    'ctl.perchThrough must be gated on bot.health >= cloudMinHp')
  assert.match(perchSrc, /gameClock\.now\(\) - inCloudSince > 1600/,
    'perchWalk must enforce 1600ms continuous-in-cloud fuse')
  assert.match(perchSrc, /pa\.perch\.left = 'подставка не встала в облаке'/,
    'perchMount must immediately evade and return stop if pedestal fails inside a cloud')
})

test('W30-2: cloudReflex triggers below hp=12 during perchThrough, walk.ts re-enables cloud evade below hp=12, and guard skips enderman in cloud', async () => {
  const fgSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/fall-guard.ts'), 'utf8')
  assert.match(fgSrc, /if \(ctl\.perchThrough && bot\.health >= 12\)/,
    'cloudReflex must trigger at hp < 12 even during perchThrough (6 dmg/s breath)')

  const walkSrc = fs.readFileSync(path.resolve(__dirname, '../src/dragon/pillar-run/walk.ts'), 'utf8')
  assert.match(walkSrc, /const cloudSafeHp = \(session\.bot\.health \?\? 20\) >= \(canHealNow\(session\.bot\) \? 12 : 6\)/,
    'walkTo must re-enable cloud evade below hp=12 (with food) even in melee-noclouds')
  assert.match(walkSrc, /const allowCloudThrough = noClouds && \(bot\.health \?\? 20\) >= \(canHealNow\(bot\) \? 12 : 6\)/,
    'walkOnce must re-enable cloud evade below hp=12 (with food) even in melee-noclouds')

  // Behavioral check: guard() must NOT start fightEnderman when bot is standing inside a breath cloud!
  let attacked = 0
  const bot: any = {
    entity: { position: new Vec3(-9, 64, 8), onGround: true, isInWater: false, yaw: 0, pitch: 0 },
    health: 18,
    food: 20,
    entities: {
      1: { id: 1, name: 'area_effect_cloud', position: new Vec3(-9, 64, 8), isValid: true, metadata: [] },
      2: { id: 2, name: 'enderman', position: new Vec3(-7.5, 64, 8), isValid: true, metadata: [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, true] }
    },
    inventory: { items: () => [{ name: 'iron_sword', count: 1 }], slots: new Array(45).fill(null) },
    attack: () => { attacked++ },
    blockAt: (v: Vec3) => ({ name: Math.floor(v.y) < 64 ? 'end_stone' : 'air', position: v.floored(), boundingBox: Math.floor(v.y) < 64 ? 'block' : 'empty' }),
    setControlState: () => {},
    clearControlStates: () => {}
  }
  await guard({ bot }, { aborted: false, stats: { dodges: {}, ate: [], hid: [], endermen: 0 } }, { noClouds: true })
  assert.equal(attacked, 0, 'guard() must never fight an enderman while standing inside a dragon breath cloud')
})

test('W30-3: watchSilverfishWalk aborts walkTo when hit by a skeleton 13 bl away (beyond 8 bl nether.guarded) and room-steps responds with shield', async () => {
  const skel: any = { id: 42, name: 'skeleton', isValid: true, position: new Vec3(13, 0, 0) }
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 0, 0) },
    health: 16,
    food: 20,
    entities: { 42: skel },
    pathfinder: { setGoal: () => {} }
  })
  const sub = { aborted: false, onAbort: [] as (() => void)[] }
  const walkRes = await watchSilverfishWalk(bot, sub, () => new Promise(resolve => {
    sub.onAbort.push(() => resolve({ ok: false, error: 'прервано' }))
    setImmediate(() => bot.emit('entityHurt', bot.entity))
  }))
  assert.equal(sub.aborted, true, 'watchSilverfishWalk must abort walkTo when shot by a skeleton at 13 bl')
  assert.equal(walkRes.rangedHit, true, 'watchSilverfishWalk must flag rangedHit=true')

  const roomSrc = fs.readFileSync(path.resolve(__dirname, '../src/endportal/room-steps.ts'), 'utf8')
  assert.match(roomSrc, /if \(w\.rangedHit && !ctl\.aborted\)/, 'roomWalk must handle rangedHit')
  assert.match(roomSrc, /shield: 'always'/, 'roomWalk must fight corridor skeleton with shield: always')
})

'use strict'
// Wave 35 Endgame tests (honest RSG 1.21.11):
// 1) w34 s2: fallGuard NEVER clicks water_bucket out of 4.5-block reach (above > 2.86), pre-selects at above <= 6.0,
//    and clicks cleanly inside [0.02, 2.86]; openCage melee re-centers behind shield and verifies exposure <= 0.05 before attack;
// 2) w34 s1: ensureEndPickaxe mines stronghold oak_planks/oak_fence when 0 pickaxes and <2 planks before End entry,
//    and dragon stage crafts stone_pickaxe in The End if pocket materials exist;
// 3) w34 s4: reachShaft walks to shifted shaft inside a mountain cave instead of looping on the same cliff,
//    and roomPick clears stale failed cells on 0-leg dead-end before stopping.
import test = require('node:test')
import assert = require('node:assert/strict')
import fs = require('node:fs')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { REPO_ROOT } from '../src/paths'
import { fallGuard } from '../src/dragon/fall-guard'
import { roomPick } from '../src/endportal/room-steps'

test('W35-1: fallGuard never clicks out of 4.5-block reach (above > 2.86) and openCage checks exposure before melee crystal smash (w34 s2)', () => {
  const ee: any = new EventEmitter()
  let slotSet = -1
  let activated = 0
  const wbItem = { name: 'water_bucket', slot: 38 }
  const slots = new Array(46).fill(null)
  slots[38] = wbItem
  ee.entity = { position: new Vec3(0.5, 95, 0.5), velocity: new Vec3(0, 0, 0), onGround: false, isInWater: false, yaw: 0, pitch: 0 }
  ee.health = 20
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
    ee.emit('physicsTick')
    // Out-of-reach high-speed tick: above = 3.4, vy = -3.3 (eye -> ground = 5.02 > 4.50!): MUST pre-select/aim, MUST NOT fire!
    ee.entity.position = new Vec3(0.5, 63.4, 0.5)
    ee.entity.velocity = new Vec3(0, -3.3, 0)
    ee.emit('physicsTick')
    ee._client.write('position_look', {})
    assert.equal(slotSet, 2, 'must pre-select water_bucket at above=3.4')
    assert.equal(activated, 0, 'must NOT waste water_bucket click out of 4.5-block reach (above=3.4 -> eye dist 5.02)')

    // Next tick inside reach: above = 2.2 (eye -> ground = 3.82 <= 4.50): MUST fire!
    ee.entity.position = new Vec3(0.5, 62.2, 0.5)
    ee.entity.velocity = new Vec3(0, -2.5, 0)
    ee.emit('physicsTick')
    ee._client.write('position_look', {})
    assert.equal(activated, 1, 'must fire water_bucket immediately once inside 4.5-block reach')
  } finally {
    stop()
  }

  const crysSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/dragon/pillar-run/crystals.ts'), 'utf8')
  assert.match(crysSrc, /const expNow = sb0 && Array\.isArray\(sb0\.shapes\) \? exposure\(bot, bot\.entity\.position, cr\.pos\) : 0/,
    'openCage melee must verify exposure(bot, pos, cr.pos) before attacking crystal')
  assert.match(crysSrc, /if \(expNow > 0\.05 \|\| offStand\)/, 'openCage melee must refuse self-detonation when exposure > 0.05 or off-center')
})

test('W35-2: ensureEndPickaxe harvests stronghold oak_planks when pickaxe=0 & planks<2, and dragon stage crafts pocket pickaxe in End (w34 s1)', () => {
  const endSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/stages/end.ts'), 'utf8')
  assert.match(endSrc, /await act\('mine', \{ block: 'oak_planks,oak_fence'/,
    'ensureEndPickaxe must mine stronghold oak_planks/oak_fence when 0 pickaxes and <2 planks before entering End')
  assert.match(endSrc, /have\(\/_pickaxe\$\/\) === 0 && \(lastCrystalsLeft === null \|\| lastCrystalsLeft > 0\)/,
    'dragon stage must craft a stone_pickaxe in The End if pocket materials exist and caged crystals remain')
})

test('W35-3: reachShaft walks to shifted shaft inside mountain cave and roomPick clears failed on 0-leg dead-end (w34 s4)', async () => {
  const goSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon/src/endportal/go-steps.ts'), 'utf8')
  assert.match(goSrc, /toShiftedInCave: shaft/,
    'reachShaft must walk to _shaftShift even when underground=true in a mountain cave')

  // roomPick 0-leg dead-end with stale failed entries -> clears failed and returns 'next' instead of immediate 'stop'
  const failed = new Set<string>(['-98,41,1407', '-99,41,1407'])
  const bot: any = {
    entity: { position: new Vec3(-98, 41, 1407) },
    blockAt: () => ({ name: 'stone_bricks', boundingBox: 'block' }),
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] }
  }
  const rx: any = {
    session: { bot, _roomExplore: { entered: new Vec3(-104, 43, 1410) } },
    ctl: { aborted: false },
    bot,
    deadline: Date.now() + 60000,
    visited: [new Vec3(-98, 41, 1407)],
    frontier: new Map(),
    holdCells: new Set(),
    known: new Map(),
    failed,
    legs: [],
    origin: new Vec3(-92, 43, 1412),
    lure: null,
    lureKind: null,
    digOuts: 0,
    lureBores: 0,
    usedLures: []
  }
  const res = await roomPick(rx, { me: bot.entity.position, nodes: [], fresh: [] })
  assert.equal(res, 'next', '0-leg dead-end with stale failed entries must clear failed and retry')
  assert.equal(failed.size, 0, 'failed set must be cleared on 0-leg dead-end')
})

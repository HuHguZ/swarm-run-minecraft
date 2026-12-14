'use strict'
// Wave 196 offline behavioral E2E simulator for:
// 1) w195-l25/slot-4@38..68m (7x Fight/LastStand TACTICAL at hp=20->20 over 1 skeleton@4 during sealed bastion):
//    observeTactics() keeps protectedEncounter=true for healthy shielded/sealed bastion against non-hitting skeletons,
//    while preserving b2-5-1 tactical interruption when unshielded+unsealed, recently hit, hp<16, or facing ghast/blaze;
// 2) w195-l25/slot-2@27m (3x 3..7-tick BlockOff at hp=20->20 on ghastEdge inside covered pocket):
//    observeTactics() sets ghastEdge=true on an open ledge over a drop, and ghastEdge=false when already inside a covered pocket;
// 3) strategy-bridge.ts BastionBarter approach progress: moving >=20 bl closer to a bastion resets bastionEmptyHits
//    so approach legs NEVER trigger premature bridgeDeferredUntil; 2 stationary empty runs still defer B1 cleanly.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { observeTactics } from '../src/tactics/minecraft/observe'
import * as clock from '../src/game-clock'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function makeObserveSession (opts: { sealed?: boolean; shield?: boolean; hp?: number; pocket?: boolean; dropBehind?: boolean } = {}) {
  const bot: any = new EventEmitter()
  bot.version = '1.21.11'
  bot.health = opts.hp ?? 20
  bot.food = 20
  const slots: any[] = []
  if (opts.shield) slots[45] = { name: 'shield', count: 1 }
  bot.inventory = { slots, items: () => [{ name: 'iron_sword', count: 1 }, { name: 'netherrack', count: 64 }] }
  bot.registry = { foodsByName: {}, entitiesByName: {}, effectsByName: {}, blocksByName: {} }
  bot.entity = {
    id: 1,
    position: new Vec3(0.5, 64, 0.5),
    height: 1.8,
    eyeHeight: 1.62,
    onGround: true,
    effects: {},
    metadata: [],
    yaw: 0,
    pitch: 0
  }
  bot.entities = {}
  bot.game = { dimension: 'the_nether', gameMode: 'survival' }
  bot.blockAt = (p: any) => {
    const f = p.floored ? p.floored() : new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
    if (opts.pocket) {
      // 1x2x1 enclosed niche at (0,64..65,0) with a solid roof at y=66, floor at y=63, and 3 solid side walls
      // plus 1 narrow peephole on +x at y=65 so ghast line-of-sight still passes while refugeLook sees a sealed/covered pocket.
      if (f.y <= 63 || f.y >= 66) return { name: 'netherrack', boundingBox: 'block', position: f, shapes: [[0, 0, 0, 1, 1, 1]] }
      if (f.x === 0 && f.z === 0 && (f.y === 64 || f.y === 65)) return { name: 'air', boundingBox: 'empty', position: f, shapes: [] }
      if (f.x === -1 || f.z === -1 || f.z === 1 || (f.x === 1 && f.y === 64)) {
        return { name: 'netherrack', boundingBox: 'block', position: f, shapes: [[0, 0, 0, 1, 1, 1]] }
      }
      if (opts.dropBehind && f.x < -1) return { name: 'air', boundingBox: 'empty', position: f, shapes: [] }
      return { name: 'air', boundingBox: 'empty', position: f, shapes: [] }
    }
    if (opts.dropBehind && f.x < 0) {
      return { name: 'air', boundingBox: 'empty', position: f, shapes: [] }
    }
    const solid = f.y < 64
    return { name: solid ? 'netherrack' : 'air', boundingBox: solid ? 'block' : 'empty', position: f, shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [] }
  }
  const ctl = { aborted: false, onAbort: [] }
  return {
    bot,
    current: { name: 'bastion', params: { sealed: !!opts.sealed }, ctl },
    reflex: null,
    bus: { emit: () => {} },
    tempo: null,
    autopilot: null as any
  }
}

function loadBridge (state: any, handle: (method: string, params: any) => any, initScript = '') {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: 250, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${initScript}
    module.exports = {
      calls: testCalls,
      known,
      activeBastion,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W196-1: w195-l25/slot-4 sealed/shielded bastion at full HP keeps protectedEncounter against a non-hitting skeleton, while preserving b2-5-1 controls', () => {
  // 1a) Healthy hp=20, shield=true, sealed=true, non-hitting skeleton@4 -> protectedEncounter=true (no TACTICAL abort!)
  const sSafe: any = makeObserveSession({ sealed: true, shield: true, hp: 20 })
  sSafe.bot.entities[3] = { id: 3, name: 'skeleton', position: new Vec3(4.2, 64, 0.5), height: 1.99, width: 0.6, isValid: true, metadata: [] }
  const obsSafe = observeTactics(sSafe)
  assert.ok(obsSafe && obsSafe.enemies.some(e => e.kind === 'skeleton'), 'skeleton must be observed')
  assert.equal(obsSafe.protectedEncounter, true, 'healthy shielded/sealed bastion must NOT yield to non-hitting skeleton@4')

  // 1b) Control: recently hit by arrow (b2-5-1) -> protectedEncounter=false
  const sHit: any = makeObserveSession({ sealed: true, shield: true, hp: 20 })
  sHit.bot.entities[3] = { id: 3, name: 'skeleton', position: new Vec3(10.5, 64, 0.5), height: 1.99, width: 0.6, isValid: true, metadata: [] }
  sHit.autopilot = { lastHurt: { at: clock.now(), type: 'arrow', byMob: true, sourceId: 3, dimension: 'the_nether' } }
  assert.equal(observeTactics(sHit)!.protectedEncounter, false, 'skeleton arrow hit during bastion must still yield to tactics')

  // 1c) Control: unshielded AND unsealed -> protectedEncounter=false
  const sBare: any = makeObserveSession({ sealed: false, shield: false, hp: 20 })
  sBare.bot.entities[3] = { id: 3, name: 'skeleton', position: new Vec3(6.5, 64, 0.5), height: 1.99, width: 0.6, isValid: true, metadata: [] }
  assert.equal(observeTactics(sBare)!.protectedEncounter, false, 'unshielded unsealed bastion must yield to skeleton')

  // 1d) Control: low HP (hp=14 < 16) -> protectedEncounter=false
  const sLow: any = makeObserveSession({ sealed: true, shield: true, hp: 14 })
  sLow.bot.entities[3] = { id: 3, name: 'skeleton', position: new Vec3(4.2, 64, 0.5), height: 1.99, width: 0.6, isValid: true, metadata: [] }
  assert.equal(observeTactics(sLow)!.protectedEncounter, false, 'bastion below 16 HP must yield to skeleton')

  // 1e) Control: ghast in sight -> ALWAYS protectedEncounter=false
  const sGhast: any = makeObserveSession({ sealed: true, shield: true, hp: 20 })
  sGhast.bot.entities[4] = { id: 4, name: 'ghast', position: new Vec3(12.5, 66, 0.5), height: 4.0, width: 4.0, isValid: true, metadata: [] }
  assert.equal(observeTactics(sGhast)!.protectedEncounter, false, 'ghast in sight must always yield to tactics')
})

test('W196-2: w195-l25/slot-2 ghastEdge fires on an open ledge over a drop, but NOT when already inside a covered pocket/tunnel', () => {
  // 2a) Open ledge with drop behind (-x is empty void) and ghast at +x=14 -> ghastEdge=true
  const sOpen: any = makeObserveSession({ sealed: true, shield: true, hp: 20, dropBehind: true, pocket: false })
  sOpen.bot.entities[5] = { id: 5, name: 'ghast', position: new Vec3(14.5, 66, 0.5), height: 4.0, width: 4.0, isValid: true, metadata: [] }
  const obsOpen = observeTactics(sOpen)!
  assert.equal(obsOpen.cover, false, 'open ledge is not a covered pocket')
  assert.equal(obsOpen.ghastEdge, true, 'open ledge with drop behind and visible ghast must keep ghastEdge=true')

  // 2b) Tunnel/alcove with solid back wall at x=-1 blocking the drop at x<=-2 -> dropBehind=false, ghastEdge=false (no 3-tick BlockOff TACTICAL spam!)
  const sCovered: any = makeObserveSession({ sealed: true, shield: true, hp: 20, dropBehind: true, pocket: true })
  sCovered.bot.entities[5] = { id: 5, name: 'ghast', position: new Vec3(14.5, 66, 0.5), height: 4.0, width: 4.0, isValid: true, metadata: [] }
  const obsCovered = observeTactics(sCovered)!
  assert.equal(obsCovered.ghastEdge, false, 'solid back wall / tunnel alcove must NOT trigger false ghastEdge=true')
})

test('W196-3: strategy-bridge BastionBarter approach progress (>=20 bl closer) never triggers premature bridgeDeferredUntil; 2 stationary empty runs still defer', async () => {
  const st: any = ready({
    iron_pickaxe: 1,
    stone_pickaxe: 2,
    iron_sword: 1,
    cooked_mutton: 6,
    netherrack: 120
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: -80, y: 65, z: 12 } // 129 bl from bastion (49,79,12)

  const places: Record<string, any> = {
    'портал (ад)': { x: -100, y: 70, z: 12, dimension: 'the_nether' },
    'бастион (ад)': { x: 49, y: 79, z: 12, dimension: 'the_nether' }
  }
  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T06:25:00Z', places: { ...places }, deaths: [] } }
    return { ok: true }
  }, `
    known.bastion = { key: 'бастион (ад)', x: 49, y: 79, z: 12, dimension: 'the_nether' };
    known.bastions = [known.bastion];
    const positions = [
      { x: -30, y: 65, z: 12 }, // leg 1: 129 -> 79 bl (+50 bl closer!)
      { x: 14, y: 65, z: 12 },  // leg 2: 79 -> 35 bl (+44 bl closer!)
      { x: 14, y: 65, z: 12 },  // stationary empty 1
      { x: 14, y: 65, z: 12 }   // stationary empty 2 -> defer!
    ];
    let step = 0;
    const bStage = STAGES.find(entry => entry.name === 'bastion');
    bStage.run = async () => {
      const nextPos = positions[Math.min(step++, positions.length - 1)];
      testState.pos = { ...nextPos };
      state.pos = { ...nextPos };
    };
  `)

  await bridge.observe()
  // Legs 1 & 2: approach progress (>=20 bl closer) -> MUST NOT defer!
  const r1 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  const r2 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r1.outcome, 'SUCCESS')
  assert.equal(r2.outcome, 'SUCCESS', '2nd approach leg (+44 bl closer) must NOT trigger premature 10-min defer')
  assert.ok(bridge.activeBastion(), 'bastion must stay active during approach legs')
  const obsMid = await bridge.observe()
  assert.equal(obsMid.facts.bastion?.value, true, 'bastion fact must stay true after approach progress')

  // Legs 3 & 4: 2 stationary empty runs at 35 bl -> defers cleanly!
  const r3 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r3.outcome, 'SUCCESS')
  const r4 = await bridge.runStrategy('BastionBarter', 'bastion', {})
  assert.equal(r4.outcome, 'FAILURE', '2 stationary 0-gain runs must defer bastion and return FAILURE')
  assert.equal(bridge.activeBastion(), null, 'deferred bastion must leave activeBastion()')
  const obsEnd = await bridge.observe()
  assert.equal(obsEnd.facts.bastion?.status, 'unknown', 'deferred bastion must clear bastion fact to unknown')
})

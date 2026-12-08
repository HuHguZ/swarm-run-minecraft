'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { EventEmitter } from 'node:events'
import { Module, createRequire } from 'node:module'
import { bodySource } from './source-fixture'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as gameClock from '../src/game-clock'
import { clickLead } from '../src/dragon/pillar-run/runner-click'
import { runnerPlan } from '../src/dragon/pillar-plan'
import { fightBedsPlan } from '../src/dragon/pillar-run/fight-beds'

test('W17-Dragon: clickLead uses +1 tick at 20 TPS and 400 TPS lockstep, 0 at free-running >100 TPS, and respects ND_CLICK_LEAD', () => {
  const saved = process.env.ND_CLICK_LEAD
  delete process.env.ND_CLICK_LEAD
  try {
    assert.equal(clickLead(20, false), 1)
    assert.equal(clickLead(400, true), 1, 'lockstep 400 TPS synchronizes packets per tick like 20 TPS')
    assert.equal(clickLead(750, true), 1, 'lockstep 750 TPS also synchronizes packets per tick')
    assert.equal(clickLead(400, false), 0, 'non-lockstep 400 TPS needs 0 lead')
    assert.equal(clickLead(750, false), 0, 'non-lockstep 750 TPS needs 0 lead')
    process.env.ND_CLICK_LEAD = '0'
    assert.equal(clickLead(400, true), 0)
  } finally {
    if (saved === undefined) delete process.env.ND_CLICK_LEAD
    else process.env.ND_CLICK_LEAD = saved
  }
})

test('W17-Dragon: runnerPlan with checkObs rejects <4 obsidian and dfFight/fightBedsPlan never deadlock beds when obsidian < 2', async () => {
  const P = 64
  const makeEndBot = (obsCount: number, bedCount: number) => {
    const itemsList: Array<{ name: string, count: number }> = []
    if (obsCount > 0) itemsList.push({ name: 'obsidian', count: obsCount })
    if (bedCount > 0) itemsList.push({ name: 'white_bed', count: bedCount })
    itemsList.push({ name: 'cobblestone', count: 32 }, { name: 'iron_sword', count: 1 })
    return {
      health: 20, food: 20, isAlive: true,
      game: { dimension: 'the_end' },
      entity: { position: new Vec3(0.5, P - 4, 2.5), onGround: true, yaw: 0, pitch: 0 },
      entities: {},
      inventory: { items: () => itemsList, slots: [] },
      blockAt: (p: any) => {
        const f = p.floored()
        // Exit portal fountain pillar (0, P-4..P-1, 0) + bedrock bowl floor at P-5.
        const isPillar = f.x === 0 && f.z === 0 && f.y >= P - 4 && f.y <= P - 1
        const isBowl = Math.abs(f.x) <= 2 && Math.abs(f.z) <= 2 && f.y === P - 5
        if (isPillar || isBowl) return { name: 'bedrock', position: f, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
        if (f.y < P - 5) return { name: 'end_stone', position: f, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
        return { name: 'air', position: f, boundingBox: 'empty', shapes: [] }
      }
    }
  }

  // 0 or 2 obsidian -> runnerPlan({ checkObs: true }) must return null with 'мало обсидиана'.
  assert.equal(runnerPlan(makeEndBot(0, 5), P, { checkObs: true }), null)
  assert.ok((runnerPlan.why?.['мало обсидиана'] ?? 0) > 0)
  assert.equal(runnerPlan(makeEndBot(2, 5), P, { checkObs: true }), null)
  assert.ok((runnerPlan.why?.['мало обсидиана'] ?? 0) > 0)
  // 4 obsidian -> runnerPlan succeeds.
  const rp4 = runnerPlan(makeEndBot(4, 5), P, { checkObs: true })
  assert.ok(rp4 && rp4.runner && rp4.nObs === 4, '4 obsidian should build runnerPlan')

  // Simulate fightBedsPlan with 0 obsidian + 3 beds: keepBeds MUST be false so bedsPerch/ocLanding are NOT blocked!
  const bot0 = makeEndBot(0, 3)
  const fx0: any = {
    session: { bot: bot0 },
    ctl: { aborted: false, bedsOnly: true, pillarMode: false, pillarTries: 0 },
    rep: { dragon: {} }, stats: {}, bot: bot0, track: {}, feed: {},
    d: { id: 1, position: new Vec3(0.5, P, 0.5) }, ocLandStart: 0, ocLandKey: null
  }
  const tick0: any = { ph: 6 /* SCANNING */, hp: 200 }
  await fightBedsPlan(fx0, tick0)
  assert.equal(tick0.keepBeds, false, '0 obsidian must NEVER lock keepBeds=true')

  // Even if pillarMode was forced true, 0 obsidian without built station must NOT set keepBeds=true.
  const fx0Forced: any = { ...fx0, ctl: { aborted: false, bedsOnly: true, pillarMode: true, pillarTries: 0 } }
  const tick0Forced: any = { ph: 6, hp: 200 }
  await fightBedsPlan(fx0Forced, tick0Forced)
  assert.equal(tick0Forced.keepBeds, false, '0 obsidian with unbuilt pillarMode must not hold beds')

  // With 2 obsidian + pillarMode true, stationLater IS true so it holds beds for 2-obsidian pillar station.
  const bot2 = makeEndBot(2, 5)
  const fx2: any = { ...fx0, session: { bot: bot2 }, bot: bot2, ctl: { aborted: false, bedsOnly: true, pillarMode: true, pillarTries: 0 } }
  const tick2: any = { ph: 0 /* HOLDING */, hp: 200 }
  await fightBedsPlan(fx2, tick2)
  assert.equal(tick2.keepBeds, true, '2 obsidian with 5 beds holds beds while building 2-obs pillar station')
})

test('W17-Dragon: cloudReflex never clears sneak or towers up over void, and fallGuard throws void pearl clutch', async () => {
  const filename = require.resolve('../src/dragon/fall-guard')
  const real = createRequire(filename)
  let clearCalls = 0
  const activated: Array<{ slot: number, pitch: number, yaw: number }> = []
  let now = 1000
  const digMod = real('./dig-down-to')

  const makeBot = (overVoid: boolean) => {
    const ee: any = new EventEmitter()
    let sneak = overVoid
    let slot = 0
    const slots = new Array(45).fill(null)
    slots[38] = { name: 'ender_pearl', count: 1 }
    ee.health = 20
    ee.entity = { position: new Vec3(98.5, 49, 0.5), onGround: true, isInWater: false, yaw: 0, pitch: 0, velocity: new Vec3(0, 0, 0) }
    ee.entities = {}
    ee.inventory = { items: () => [{ name: 'cobblestone', count: 32 }, { name: 'ender_pearl', count: 1 }], slots }
    ee.quickBarSlot = slot
    ee.setQuickBarSlot = (s: number) => { slot = s; ee.quickBarSlot = s }
    ee.getControlState = (k: string) => k === 'sneak' ? sneak : false
    ee.setControlState = (k: string, v: boolean) => { if (k === 'sneak') sneak = v }
    ee.clearControlStates = () => { clearCalls++; sneak = false }
    ee.stopDigging = () => {}
    ee.pathfinder = { setGoal: () => {} }
    ee.activateItem = () => { activated.push({ slot, pitch: ee.entity.pitch, yaw: ee.entity.yaw }) }
    ee._client = { write: (_name: string) => {} }
    ee.blockAt = (p: any) => {
      const f = p.floored()
      if (overVoid) {
        const isBridge = f.y === 48 && f.x === 98 && f.z === 0
        return { name: isBridge ? 'cobblestone' : 'air', position: f, boundingBox: isBridge ? 'block' : 'empty' }
      }
      const isGround = f.y <= 48
      return { name: isGround ? 'end_stone' : 'air', position: f, boundingBox: isGround ? 'block' : 'empty' }
    }
    return ee
  }

  // Test cloudReflex over void vs on island using real module (with mocked cloud & dig-down-to).
  const modExports = (() => {
    const mocks: Record<string, any> = {
      './dig-down-to': {
        ...digMod,
        gameClock: { ...gameClock, now: () => now, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout: () => {} },
        cloudsOf: () => [{ e: { id: 77 }, pos: new Vec3(98.5, 49, 0.5), r: 3 }],
        cloudHits: () => true,
        cloudBorn: new Map([[77, 0]]),
        clearControls: (b: any) => b.clearControlStates()
      }
    }
    const mod: any = new Module(filename)
    mod.filename = filename
    mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
    mod.require = (name: string) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : real(name)
    mod._compile(bodySource(filename), filename)
    return mod.exports
  })()

  // 1) Over void on 1-wide bridge: cloudReflex MUST NOT fire (sneak preserved, 0 clearControls).
  const voidBot = makeBot(true)
  const ctlVoid: any = { aborted: false }
  const statsVoid: any = { dodges: {}, clutch: {} }
  const unVoid = modExports.cloudReflex(voidBot, ctlVoid, statsVoid)
  voidBot.emit('physicsTick')
  now += 200
  voidBot.emit('physicsTick')
  unVoid()
  assert.equal(statsVoid.dodges.рефлекс ?? 0, 0, 'cloudReflex must never trigger over void')
  assert.equal(clearCalls, 0, 'sneak/controls must never be cleared over void')
  assert.equal(voidBot.getControlState('sneak'), true, 'sneak must stay enabled over void')

  // 2) Falling into pure void with ender_pearl in hotbar: fallGuard throws pearl toward CENTER.
  const fallBot = makeBot(true)
  fallBot.entity.position = new Vec3(95, 50, 0.5)
  fallBot.entity.onGround = false
  fallBot.entity.velocity = new Vec3(0, -0.5, 0)
  const statsFall: any = { clutch: {} }
  const unFall = modExports.fallGuard(fallBot, statsFall, { aborted: false })
  fallBot.emit('physicsTick') // sets peak=50
  fallBot.entity.position = new Vec3(95, 44, 0.5) // dropped 6 blocks over pure void
  fallBot.emit('physicsTick')
  fallBot._client.write('position', {})
  unFall()
  assert.equal(statsFall.clutch.voidPearl, 1, 'void fall with pearl in hotbar must trigger pearl clutch')
  assert.equal(activated.length, 1)
  assert.equal(activated[0].slot, 2, 'must switch to hotbar slot 2 (inventory slot 38)')
  assert.ok(activated[0].pitch > 0.3, `must aim upward toward island edge, got pitch=${activated[0].pitch}`)
})

test('W17-Dragon: speedrun dfFight with egg:false, xp:false skips collectXp and takeEgg and goes straight to goHome', async () => {
  const filename = require.resolve('../src/dragon/dragon/route')
  const real = createRequire(filename)
  const calls: string[] = []
  const mocks: Record<string, any> = {
    '../dig-down-to': { ...real('../dig-down-to'), sleep: async () => {}, gameClock: { now: () => 0 } },
    '../blind-pit': {
      ...real('../blind-pit'),
      collectXp: async () => { calls.push('xp'); return 100 },
      takeEgg: async () => { calls.push('egg'); return { have: true } },
      goHome: async () => { calls.push('home'); return { home: true } },
      blindPit: async () => { calls.push('blindPit') }
    },
    '../pillar-run': {
      ...real('../pillar-run'),
      makeDragonFeed: () => ({}),
      fightDragon: async (_s: any, _c: any, rep: any) => { calls.push('fight'); rep.dragon.won = true }
    },
    '../evade-raw': { ...real('../evade-raw'), countOf: () => 0 }
  }
  const mod: any = new Module(filename)
  mod.filename = filename
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
  mod.require = (name: string) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : real(name)
  mod._compile(bodySource(filename), filename)

  const bot: any = { inventory: { items: () => [] } }
  const df: any = {
    bot, ctl: { aborted: false }, session: { bot }, mode: 'beds', deadline: 60000,
    p: { egg: false, xp: false },
    rep: { dragon: {} }, stats: {},
    report: () => df.rep
  }
  await mod.exports.dfFight(df)
  assert.equal(df.ctl.pillarMode, false, '0 obsidian must disable pillarMode')
  assert.deepEqual(calls, ['blindPit', 'fight', 'home'], 'must skip collectXp and takeEgg in any% speedrun')
})

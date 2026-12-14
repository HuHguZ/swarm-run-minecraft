'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Vec3 } from 'vec3'

function stubModule (id: string, overrides: Record<string, any>) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  const base = prev?.exports ?? require(resolved)
  const merged = Object.assign(Object.create(null), base, overrides)
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: merged } as any
  return () => {
    if (prev) require.cache[resolved] = prev
    else delete require.cache[resolved]
  }
}

function reloadFresh (id: string) {
  const resolved = require.resolve(id)
  const prev = require.cache[resolved]
  delete require.cache[resolved]
  const mod = require(resolved)
  return {
    mod,
    restore () {
      if (prev) require.cache[resolved] = prev
      else delete require.cache[resolved]
    }
  }
}

test('a visible angry piglin inside the sealed pocket is dealt with before mining can resume', async () => {
  const pos = new Vec3(0.5, 43, 0.5)
  const piglin = { id: 21, name: 'piglin', position: pos.offset(1, 0, 0) }
  const bot = { health: 20, entity: { position: pos }, blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }),
    clearControlStates() {}, pathfinder: { setGoal() {} } }
  const attacks = []
  let present = true
  const restore = [
    stubModule('../src/bastion/take-gold-block', { inOwnTunnel: () => true, seesMob: () => true, log() {} }),
    stubModule('../src/bastion/tower-scan', { foesNear: () => present ? [piglin] : [] }),
    stubModule('../src/sealed', { exposure: () => [], fillerCount: () => 10 }),
    stubModule('../src/ne-guard', { meleeFoes: () => [piglin], sit: async (_s, _c, _ms, opts) => {
      assert.equal(opts.swing, true); assert.equal(opts.hitStop, true)
      attacks.push('hold-cover'); present = false
      return { swings: 3, left: 0 }
    } }),
    stubModule('../src/combat', { liveAttacker: () => null, fight: async (_s, _c, p) => { attacks.push(p.target); return { killed: true } } })
  ]
  const fresh = reloadFresh('../src/bastion/defense')
  try {
    const body = { sealedState: { own: new Set() }, fights: [] }
    assert.equal(await fresh.mod.hunker({ bot }, { aborted: false }, body, 'заплатка не встала'), true)
    assert.deepEqual(attacks, ['hold-cover'])
  } finally { fresh.restore(); for (const fn of restore.reverse()) fn() }
})

test('W129/s2: a brute behind a wall cannot restart a 25-second seal wait or mask a visible brute', async () => {
  const pos = new Vec3(127.5, 55, 16.5)
  const hidden = { name: 'piglin_brute', position: pos.offset(4.5, 0, 0) }
  const visible = { name: 'piglin_brute', position: pos.offset(0, 0, 7) }
  const bot = { health: 20, game: { dimension: 'the_nether' }, entity: { position: pos }, entities: { 1: hidden },
    blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }), clearControlStates() {} }
  let now = 30000
  const S = { own: new Set(['127,55,16']), exposed: true }
  const st = { fastSafe: true, sealedState: S, preHunkers: 0 }
  const sg = { session: { bot }, ctl: { aborted: false }, st, S, bot, dimension: bot.game.dimension }
  const restore = [
    stubModule('../src/bastion/take-gold-block', {
      gameClock: { now: () => now }, sleep: async ms => { now += ms },
      seesMob: (_b, e) => e === visible, inLava: () => false, log() {}
    }),
    stubModule('../src/bastion/tower-scan', { foesNear: () => [hidden] }),
    stubModule('../src/sealed', { exposure: () => [], fillerCount: () => 10 }),
    stubModule('../src/combat', { liveAttacker: () => null })
  ]
  const defense = reloadFresh('../src/bastion/defense')
  const steps = reloadFresh('../src/bastion/sealed-gold/steps')
  try {
    assert.equal(await steps.mod.sgVitals(sg), undefined)
    assert.equal(st.preHunkers, 0)
    assert.equal(now, 30000)
    Object.assign(bot.entities, { 2: visible })
    assert.equal(await steps.mod.sgVitals(sg), 'next')
    assert.equal(st.preHunkers, 1)
    assert.ok(now < 35000, 'an unseen brute cannot prolong waiting after the opening closes')
  } finally { steps.restore(); defense.restore(); for (const fn of restore.reverse()) fn() }
})

test('W120/s24: a brute still visible in the pocket takes priority over the next chest or mining step', async () => {
  const pos = new Vec3(11.34, 81, 156.53)
  const brute = { name: 'piglin_brute', position: pos.offset(-0.85, 1, -1.51) }
  const other = { name: 'piglin_brute', position: pos.offset(-4, 1, -2) }
  const bot = { health: 20, game: { dimension: 'the_nether' }, entity: { position: pos }, entities: { 1796: other, 1797: brute },
    blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }), clearControlStates() {} }
  const S = { own: new Set(['11,81,156']), exposed: false }
  const st = { fastSafe: true, sealedState: S, brutes: 0 }
  const sg = { session: { bot }, ctl: { aborted: false }, st, S, bot, dimension: bot.game.dimension }
  let visible = true, hides = 0
  const restore = [
    stubModule('../src/bastion/take-gold-block', { seesMob: () => visible, inLava: () => false, log() {} }),
    stubModule('../src/bastion/tower-scan', { foesNear: () => [brute] }),
    stubModule('../src/bastion/predict-gold', { eatIfHungry: async () => {} }),
    stubModule('../src/sealed', { exposure: () => [], fillerCount: () => 10 }),
    stubModule('../src/combat', { liveAttacker: () => null }),
    stubModule('../src/ne-guard', { holeFits: () => true, hideDown: async () => { hides++; return { ok: true } }, sit: async () => ({}) })
  ]
  const defense = reloadFresh('../src/bastion/defense')
  const steps = reloadFresh('../src/bastion/sealed-gold/steps')
  try {
    assert.equal(await defense.mod.hunker(sg.session, sg.ctl, st, 'брут у пролома', brute), true)
    assert.equal(hides, 1, 'a failed seal must trigger immediate defense even before taking damage')
    assert.equal(await steps.mod.sgVitals(sg), 'next')
    assert.equal(hides, 2, 'a visible brute must interrupt planning even when the tunnel is marked closed')
    visible = false
    assert.equal(await steps.mod.sgVitals(sg), undefined)
    assert.equal(hides, 2, 'no reaction through a solid wall')
  } finally { steps.restore(); defense.restore(); for (const fn of restore.reverse()) fn() }
})

test('W120/s24: line up inside the protected cell before opening the gold window', async () => {
  const f = new Vec3(0, 93, 155), t = f.offset(1, 0, 0), drop = t.offset(0.65, 0, 0.5)
  const SL = { ...require('../src/sealed'), fillerCount: () => 10, exposure: () => [] }
  const { inPickup } = require('../src/drops')
  const bot = { entity: { position: f.offset(0.15, 0, 0.5), onGround: true }, health: 20, entities: {},
    blockAt: (p: Vec3) => p.x === 0 && p.y >= 93 ? { name: 'air', boundingBox: 'empty' }
      : { name: p.equals(t) ? 'gold_block' : 'blackstone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] } }
  const S = { own: new Set(['0,93,155', '0,94,155']), exposed: false }
  const sg = { bot, session: { bot }, ctl: { aborted: false }, SL, S, st: { fastSafe: true } }
  const tk = { t: { k: SL.keyV(t), pos: t } }
  let centered = 0, threat = false
  const restore = [
    stubModule('../src/bastion/defense', { goldExposes: () => true }),
    stubModule('../src/bastion/tower-scan', { foesNear: () => threat ? [{}] : [] }),
    stubModule('../src/bastion/take-gold-block', { log() {}, seesMob: () => true, centerIn: async (_bot, cell) => {
      assert.deepEqual(cell, f)
      centered++
      bot.entity.position = cell.offset(0.5, 0, 0.5)
      return true
    } })
  ]
  const gold = reloadFresh('../src/bastion/sealed-gold/gold')
  try {
    assert.equal(inPickup(bot.entity.position, drop), false)
    threat = true
    await gold.mod.sgWindow(sg, tk)
    assert.equal(centered, 0)
    threat = false
    assert.equal(await gold.mod.sgWindow(sg, tk), undefined)
    assert.equal(centered, 1)
    assert.equal(inPickup(bot.entity.position, drop), true)
    await gold.mod.sgWindow(sg, tk)
    assert.equal(centered, 1, 'already aligned')
  } finally { gold.restore(); for (const fn of restore.reverse()) fn() }
})

test('W23-1a (slot-1/4 no-pick recovery): sgGuard tries restockPicks and sets st.supplyNeeded=true on no-pick failure instead of closing bastion', async () => {
  let restockCalled = 0
  const restore = [
    stubModule('../src/tunnel', {
      lowPicks: () => 0,
      highPickUses: () => 16,
      restockPicks: async () => { restockCalled++; return 0 }
    }),
    stubModule('../src/ne-guard', { hot: () => null })
  ]
  const fresh = reloadFresh('../src/bastion/sealed-gold/steps')
  try {
    const bot: any = {
      entity: { position: new Vec3(0.5, 50, 0.5) },
      inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' })
    }
    const st: any = { supplyNeeded: false, chestsOnly: false }
    const sg: any = {
      bot, session: { bot }, ctl: { aborted: false }, st,
      S: { own: new Set(), fails: ['копка 1,50,0: no-pick:blackstone'] },
      SL: { keyV: (p: any) => `${p.x},${p.y},${p.z}` }
    }
    const turn = await fresh.mod.sgGuard(sg)
    assert.equal(restockCalled, 1, 'sgGuard must try crafting stone picks before stopping')
    assert.equal(turn, 'stop', 'sgGuard must stop sealedGold so campaign replenishes stone picks')
    assert.equal(st.supplyNeeded, true, 'sgGuard must flag st.supplyNeeded=true so campaign never counts a dry run')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W23-1b (slot-1/4 6 dry runs on side 0): nether.ts treats supplyNeeded as non-dry interrupt and tries alternate sides on blocked hasPredGold bastions', () => {
  const netherSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.match(netherSrc, /if \(ns\.pickSwings < 260 && \(canCraftNetherPick \|\| !hasGoldPickNow\)\)/)
  assert.match(netherSrc, /const sideEvery = hasPredGold \? 4 : 2/)
  assert.match(netherSrc, /bs\.sidesTried = \(bs\.sidesTried \|\| 0\) \+ 1\s*bs\.noGain = 0(?:\s*bs\.totalNoGain = 0)?/)
})

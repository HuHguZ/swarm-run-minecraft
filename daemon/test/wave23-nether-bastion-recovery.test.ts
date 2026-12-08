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
  assert.match(netherSrc, /bs\.sidesTried = \(bs\.sidesTried \|\| 0\) \+ 1\s*bs\.noGain = 0\s*bs\.totalNoGain = 0/)
})

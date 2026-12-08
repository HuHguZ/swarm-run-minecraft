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

test('W21-1a (treasure s2/s3/s4): probeTarget projects >= 26 blocks THROUGH outer brick wall and fans out across probes 1..4', () => {
  const { probeTarget } = require('../src/bastion/run-loop') as typeof import('../src/bastion/run-loop')
  // Mirrors w20-l2-bastion slot-4: bot at (57,64,4), nearest brick recorded as center (59,65,4) only 2 blocks east!
  const me = { x: 57, z: 4 }
  const center = { x: 59, z: 4 }
  const bricks = new Map<string, { x: number, z: number }>([
    ['59,65,4', { x: 59, z: 4 }],
    ['60,65,4', { x: 60, z: 4 }],
    ['60,65,5', { x: 60, z: 5 }]
  ])

  const p1 = probeTarget(me, center, bricks, 1)
  const p2 = probeTarget(me, center, bricks, 2)
  const p3 = probeTarget(me, center, bricks, 3)
  const p4 = probeTarget(me, center, bricks, 4)

  const d1 = Math.hypot(p1.x - me.x, p1.z - me.z)
  assert.ok(d1 >= 25, `probe 1 must bore deep past 2-block outer wall, got dist=${d1.toFixed(1)} to ${p1.x},${p1.z}`)
  assert.ok(p1.x > me.x + 20, `probe 1 must push east into the bastion, got x=${p1.x}`)
  assert.notDeepEqual(p1, p2, 'probe 2 must fan out to a distinct flank angle')
  assert.notDeepEqual(p2, p3, 'probe 3 must fan out to the opposite flank')
  assert.notDeepEqual(p3, p4, 'probe 4 must explore another angle')
  // Check opposite signs of z offset for +55° vs -55°
  assert.ok((p2.z - me.z) * (p3.z - me.z) < 0, `probes 2 and 3 must flank opposite sides (z=${p2.z}, ${p3.z})`)
})

test('W21-1b (slot-1 No path to the goal!): sgRoute plans directly from me on walkFails >= 1 even when !S.own.has(me)', async () => {
  let reachCalled = 0
  let capturedStarts: any[] = []
  const me = new Vec3(-104, 52, 8)
  const target = new Vec3(-100, 52, 8)
  const fakeSL: any = {
    AIR: 0, UNKNOWN: 3,
    key: (x: number, y: number, z: number) => `${x},${y},${z}`,
    keyV: (p: any) => `${p.x},${p.y},${p.z}`,
    bodyCells: () => [me],
    reachCells: () => { reachCalled++; return [{ x: -120, y: 52, z: 8, d: 16 }] },
    adjacentGoal: () => () => false,
    manhattan: () => () => 4,
    fillerCount: () => 32,
    plan: async (opts: any) => { capturedStarts = opts.starts; return { ok: false, why: 'test-stop', path: [] } },
    worldView: () => ({ cls: () => 1, dig: () => 1 }),
    classOf: () => 1
  }
  const restore = [
    stubModule('../src/nether-cover', { blind: () => false }),
    stubModule('../src/sealed', fakeSL),
    stubModule('../src/bastion/take-gold-block', {
      log: () => {}, sleep: async () => {}, xyz: (p: any) => `${p.x},${p.y},${p.z}`,
      mobs: () => [], goals: {}, gameClock: { now: () => 10000, wall: { now: () => 10000 } },
      angerSet: () => [], Vec3
    }),
    stubModule('../src/bastion/booth-trade', { walkUnlessBrute: async () => ({ ok: false }) }),
    stubModule('../src/bastion/defense', { burrow: async () => ({ ok: false, why: 'mock' }), sealBody: async () => {}, hunker: async () => {} })
  ]
  const fresh = reloadFresh('../src/bastion/sealed-gold/route')
  try {
    const bot: any = { entity: { position: me.offset(0.5, 0, 0.5) }, blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }) }
    const sg: any = {
      bot, session: { bot }, ctl: { aborted: false }, noPlan: 0,
      st: { pred: new Map(), skip: new Map(), breach: false },
      S: { own: new Set(), exposed: true, walkFails: 1, honest: false, fails: [], plans: 0, planMs: 0 },
      SL: fakeSL
    }
    const tk: any = { tg: [{ k: '-100,52,8', pos: target, rank: 100 }], minRank: 100 }
    await fresh.mod.sgRoute(sg, tk)
    assert.equal(reachCalled, 0, 'walkFails >= 1 must bypass unreachable reachCells even when !S.own.has(me)')
    assert.equal(capturedStarts.length, 1)
    assert.deepEqual(capturedStarts[0], { x: -104, y: 52, z: 8, g: 0 })

    // Also verify walkFails === 0 still includes me in starts as fallback even when !S.own.has(me)
    sg.S.walkFails = 0
    capturedStarts = []
    await fresh.mod.sgRoute(sg, tk)
    assert.equal(reachCalled, 1)
    assert.ok(capturedStarts.some((s: any) => s.x === -104 && s.y === 52 && s.z === 8), 'walkFails === 0 must still include me as fallback start')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W21-1c (slot-1 pick conservation & treasure stepEntry cap): nether.ts guards perimeter reposition with sideEvery and minPickForSide', () => {
  const netherSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.match(netherSrc, /const sideEvery = hasPredGold \? 4 : 2/)
  assert.match(netherSrc, /\(sit\.pickLeft \?\? 0\) >= minPickForSide/)
  const loopSrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/run-loop.ts'), 'utf8')
  assert.match(loopSrc, /st\.entryTries > 10/)
  assert.match(loopSrc, /probeTarget\(bot\.entity\.position, center, st\.bricks, st\.probes\)/)
  const entrySrc = fs.readFileSync(path.resolve(__dirname, '../src/bastion/entry-route.ts'), 'utf8')
  assert.match(entrySrc, /maxSteps:start\?64:24/)
})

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

test('W24-1a (w23-l3-fullrun s1@87.9m lava cliff drop): lavaCliffEdge detects y=31 lava sea below y=44 ledge and walkLeg refuses open walk', async () => {
  const restore = [
    stubModule('../src/perception/eyes', { seesNow: () => true })
  ]
  const fresh = reloadFresh('../src/fortress/legs')
  try {
    // Mirrors w23-l3-fullrun slot-1: standing at (149,44,28) overlooking lava at (150,31,29)
    const cliffBot: any = {
      entity: { position: new Vec3(149.5, 44, 28.5) },
      blockAt: (p: any) => {
        if (p.x === 149 && p.z === 28 && p.y <= 43) return { name: 'netherrack', boundingBox: 'block' }
        if (p.x === 150 && p.z === 29 && p.y === 31) return { name: 'lava', boundingBox: 'empty' }
        if (p.x === 150 && p.z === 29 && p.y > 31) return { name: 'air', boundingBox: 'empty' }
        return p.y <= 43 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }
      }
    }
    assert.equal(fresh.mod.lavaCliffEdge(cliffBot), true, 'must detect visible lava sea 13 blocks below adjacent drop')
    const walkRes = await fresh.mod.walkLeg(cliffBot, { aborted: false }, 165, 28, Date.now() + 10000)
    assert.equal(walkRes.ok, false, 'walkLeg must refuse open walk on y<=48 lava cliff edge')
    assert.match(String(walkRes.error || ''), /обрыв над лавой/)

    // Safe solid plateau -> lavaCliffEdge is false
    const safeBot: any = {
      entity: { position: new Vec3(149.5, 44, 28.5) },
      blockAt: (p: any) => (p.y <= 43 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' })
    }
    assert.equal(fresh.mod.lavaCliffEdge(safeBot), false, 'solid netherrack floor must not trigger lavaCliffEdge')
  } finally {
    fresh.restore()
    for (const fn of restore) fn()
  }
})

test('W24-1b (w23-l2-bastion s1 tunnel progress & supplyNeeded guard): nether.ts preserves active sealed tunnel progress and avoids supplyBlocked loop without wood', () => {
  const netherSrc = fs.readFileSync(path.resolve(__dirname, '../campaign/stages/nether.ts'), 'utf8')
  assert.match(netherSrc, /const tunnelProgress = got \|\| \(hasPredGold && \(approached \|\| dugInTunnel >= 6 \|\| movedInBastion >= 3\)\)/)
  assert.match(netherSrc, /bs\.noGain = tunnelProgress \? 0 : \(bs\.noGain \|\| 0\) \+ 1/)
  assert.match(netherSrc, /if \(ns\.pickSwings < 260 && \(canCraftNetherPick \|\| !hasGoldPickNow\)\)/)
})

test('a fortress-height approach respects a visible 34-block drop into lava only on the crossing side', async () => {
  let visible = true
  const restore = stubModule('../src/perception/eyes', { seesNow: () => visible })
  const fresh = reloadFresh('../src/fortress/legs')
  try {
    const bot = {
      entity: { position: new Vec3(-12.15, 65, 38.5) },
      blockAt: p => p.z > 38 && p.y >= 31
        ? { name: p.y === 31 ? 'lava' : 'air', boundingBox: 'empty' }
        : { name: p.y < 65 ? 'nether_bricks' : 'air', boundingBox: p.y < 65 ? 'block' : 'empty' }
    }
    const crossing = { x: -13, z: 44 }
    const blocked = await fresh.mod.walkLeg(bot, { aborted: false }, crossing.x, crossing.z, Infinity)
    assert.match(blocked.error, /обрыв над лавой/)
    assert.equal(fresh.mod.lavaCliffEdge(bot, { x: -13, z: 30 }), false)
    visible = false
    assert.equal(fresh.mod.lavaCliffEdge(bot, crossing), false, 'a hidden lava block contributes no information')
  } finally { fresh.restore(); restore() }
})

'use strict'
// NeuroDown 2.0 Stage 1.3b — 100% behavioral tests for walkWithMiniBaritone & ND_USE_NAV=1 bridge in daemon/src/nether/walk.ts.
import test = require('node:test')
import assert = require('node:assert/strict')
import { Vec3 } from 'vec3'
import { walkToward, walkWithMiniBaritone } from '../src/nether/walk'

function createNetherCliffBot (start: { x: number; y: number; z: number }) {
  const pos = new Vec3(start.x + 0.5, start.y, start.z + 0.5)
  const controls: Record<string, boolean> = {}
  const visited: Array<{ x: number; y: number; z: number }> = []
  let lookTarget: Vec3 | null = null
  let nowMs = 1000

  // 20-block lava cliff across x=2..4, z=-1..1; safe nether_bricks detour at z=2..3
  const blockAt = (v: Vec3) => {
    const x = Math.floor(v.x), y = Math.floor(v.y), z = Math.floor(v.z)
    let name = 'air'
    if (y === 43 && x >= 2 && x <= 4 && z >= -1 && z <= 1) name = 'lava'
    else if (y === 63) {
      if (x >= 2 && x <= 4 && z >= -1 && z <= 1) name = 'air'
      else if (x >= -1 && x <= 8 && z >= -2 && z <= 4) name = 'nether_bricks'
    }
    const empty = name === 'air' || name === 'lava'
    return { name, boundingBox: empty ? 'empty' : 'block', position: v.floored() }
  }

  const bot: any = {
    game: { dimension: 'minecraft:the_nether' },
    health: 18,
    food: 18,
    entity: { position: pos, onGround: true, isInWater: false },
    inventory: { items: () => [] },
    blockAt,
    setControlState (c: string, s: boolean) { controls[c] = s },
    clearControlStates () { for (const k of Object.keys(controls)) controls[k] = false },
    async lookAt (pt: Vec3) {
      lookTarget = pt
      // Advance immediately on step tick in walkToward tests where default sleep is used
      if (controls.forward || controls.jump) {
        pos.x = pt.x; pos.y = pt.y; pos.z = pt.z
        visited.push({ x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) })
      }
    },
    async dig () {},
    async equip () {},
    async placeBlock () {}
  }

  // Also advance on setControlState('forward', true) so default timer/sleep doesn't wait when testing ND_USE_NAV=1
  const origSet = bot.setControlState
  bot.setControlState = (c: string, s: boolean) => {
    origSet(c, s)
    if (s && c === 'forward' && lookTarget) {
      pos.x = lookTarget.x; pos.y = lookTarget.y; pos.z = lookTarget.z
      visited.push({ x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) })
    }
  }

  const sleep = async (ms: number) => {
    nowMs += ms
    if (lookTarget && (controls.forward || controls.jump)) {
      pos.x = lookTarget.x; pos.y = lookTarget.y; pos.z = lookTarget.z
      visited.push({ x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) })
    }
  }

  return { bot, visited, sleep, now: () => nowMs }
}

test('NAV-WALK-1: walkWithMiniBaritone detours safely around a 20-block lava cliff under maxFallHp=0', async () => {
  const sim = createNetherCliffBot({ x: 0, y: 64, z: 0 })
  const res = await walkWithMiniBaritone(
    sim.bot,
    { aborted: false },
    { x: 6, y: 64, z: 0 },
    { range: 0, maxFallHp: 0, sleep: sim.sleep, now: sim.now }
  )
  assert.equal(res.ok, true, 'walkWithMiniBaritone must reach target across cliff detour')
  assert.equal(res.via, 'nav')
  assert.equal(sim.visited.some(v => v.x >= 2 && v.x <= 4 && v.z >= -1 && v.z <= 1), false, 'must NEVER enter 20-block lava chasm')
})

test('NAV-WALK-2: walkToward routes cleanly through Mini-Baritone when ND_USE_NAV=1', async () => {
  const prev = process.env.ND_USE_NAV
  process.env.ND_USE_NAV = '1'
  try {
    const sim = createNetherCliffBot({ x: 0, y: 64, z: 0 })
    const session: any = { bot: sim.bot, handLock: null }
    const res = await walkToward(
      session,
      { aborted: false, onAbort: [] },
      { x: 6, y: 64, z: 0 },
      Date.now() + 10000,
      { range: 1, maxFallHp: 0 }
    )
    assert.equal(res.ok, true, 'walkToward under ND_USE_NAV=1 must reach target safely')
    assert.equal(res.via, 'nav')
    assert.equal(sim.visited.some(v => v.x >= 2 && v.x <= 4 && v.z >= -1 && v.z <= 1), false, 'ND_USE_NAV=1 must detour around lava cliff')

    // Опасность появляется после первого шага. Второй ввод уже недопустим.
    const interrupted = createNetherCliffBot({ x: 0, y: 64, z: 0 })
    const stopped = await walkToward({ bot: interrupted.bot }, { aborted: false },
      { x: 6, y: 64, z: 0 }, Date.now() + 10000, { stopIf: () => interrupted.visited.length > 0 })
    assert.equal(stopped.stopped, 'stopIf')
    assert.equal(interrupted.visited.length, 1)
  } finally {
    if (prev === undefined) delete process.env.ND_USE_NAV
    else process.env.ND_USE_NAV = prev
  }
})

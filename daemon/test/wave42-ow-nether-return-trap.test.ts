'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaignTs, withSetters } from './campaign-source'
import { cjsContext } from './cjs-context'

function makeGoTowardCtx (opts: {
  pos: { x: number; y: number; z: number }
  hasPick: boolean
  onAct: (method: string, params: any, state: any) => any
}) {
  const source = campaignTs()
  const code = declarationsOf(source, 'goToward')
  const state: any = {
    dimension: 'the_nether',
    pos: { ...opts.pos },
    health: 20,
    food: 20,
    inventory: opts.hasPick ? { stone_pickaxe: 1 } : {},
    tactics: { threatLevel: 0 }
  }
  const ctx: any = {
    process: { env: { ND_NE_TUNNEL: '0', ND_NE_BASTION_EYES: '0' } },
    died: false,
    tacticalRevision: 0,
    netherDetourState: null,
    bastionWalkRefusals: 0,
    state,
    sit: { surface: false, inLava: false, onFire: false, foes: 0, night: false },
    known: { bastions: [], netherPortal: { x: -35, y: 65, z: -56 } },
    dim: () => state.dimension,
    have: (q: any) => {
      if (!opts.hasPick) return 0
      if (typeof q === 'object' && q && typeof q.test === 'function' && q.test('stone_pickaxe')) return 1
      return 0
    },
    nextBastion: () => null,
    nearBastion: () => null,
    goldOn: () => true,
    netherVia: () => [],
    pearlsNow: () => 0,
    eyesWant: () => 12,
    log: () => {},
    refresh: async () => {},
    sense: async () => {},
    ensurePick: async () => opts.hasPick,
    nightGuard: async () => {},
    act: async (method: string, params: any = {}) => opts.onAct(method, params, state)
  }
  const c = cjsContext(withSetters(ctx))
  vm.createContext(c)
  vm.runInContext(transformSync(code + '\nthis.goToward = goToward', { loader: 'ts' }).code, c)
  return { c, state }
}

test('W125/s17: finishing both lateral detours in basalt releases the cursor for the next home approach', async () => {
  const home = { x: 7, y: 87, z: 12 }
  const pos = { x: -7, y: 73, z: 84 }
  const legs: number[] = []
  let backout = false
  const { c } = makeGoTowardCtx({ pos, hasPick: false, onAct: (method, params, state) => {
    assert.equal(method, 'goto')
    if (params.walkOnly) backout = true
    else {
      legs.push(params.z)
      if (params.z < 60) {
        state.pos = { ...home }
        return { status: 'done' }
      }
    }
    return { status: 'failed', error: 'из ямы вылез на 0 — basalt голыми руками не ломается, а кирки в рюкзаке нет вовсе' }
  } })
  c.netherDetourState = { ...pos, tx: home.x, tz: home.z, offset: 5 }
  assert.equal(await c.goToward(home, 4), false)
  assert.equal(await c.goToward(home, 4), true)
  assert.equal(legs.length, 3)
  assert.ok(backout, 'a visible basalt wall blocks a pickless exit just like netherrack')
})

// ============================================================================
// W42-1a (P0 — w41-l25-ne-run slot-1@24..60m):
//         0-pickaxe dead-end tunnel oscillation (x=-23 <-> x=-15 at z=31):
//         after 2 failed forward legs, backs out via walkOnly reverse/lateral
//         leg and reaches the portal from the open mouth!
// ============================================================================

test('W42-1a: goToward in Nether with 0 pickaxes escapes dead-end tunnel oscillation via walkOnly reverse leg and reaches portal', async () => {
  const calls: Array<{ method: string; params: any }> = []
  let escaped = false
  let failToggle = 0
  const { c } = makeGoTowardCtx({
    pos: { x: -23, y: 86, z: 31 },
    hasPick: false,
    onAct: (method, params, state) => {
      calls.push({ method, params })
      if (method === 'goto') {
        assert.ok(params.timeoutSeconds <= 45, `0-pick Nether goto must use bounded <=45s timeout, got ${params.timeoutSeconds}`)
        // Reverse/lateral walkOnly escape moves out of dead-end mouth (z=31 -> z=55)
        if (params.walkOnly === true && params.z > 40) {
          escaped = true
          state.pos = { x: -23, y: 86, z: 55 }
          return { status: 'done', detail: {} }
        }
        // Before escaping dead-end, forward north attempts oscillate x=-23 <-> x=-15 at z=31 (8 bl. apart!)
        if (!escaped) {
          failToggle++
          state.pos = { x: failToggle % 2 ? -15 : -23, y: 86, z: 31 }
          return { status: 'failed', error: 'netherrack голыми руками не ломается: застрял (dig-flag)' }
        }
        // Once out of the dead-end mouth, bot walks smoothly around to portal (-35, 65, -56)
        state.pos = { x: -35, y: 65, z: -56 }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  })

  const ok = await c.goToward({ x: -35, y: 65, z: -56 }, 4)
  assert.equal(ok, true, 'must escape dead-end tunnel via walkOnly backout and reach portal')
  assert.ok(calls.some(x => x.method === 'goto' && x.params.walkOnly === true && x.params.z > 40), 'must attempt reverse walkOnly escape out of dead-end')
})

// ============================================================================
// W42-1b (P0 — w41-l25-ne-run slot-1@24..60m):
//         Even if reverse escape is also blocked, 8-block horizontal tunnel
//         oscillation (x=-23 <-> x=-15) aborts cleanly on 3rd non-nearing leg
//         instead of spinning 7x 120s legs!
// ============================================================================

test('W42-1b: goToward breaks 8-bl. dead-end tunnel oscillation on 3rd non-nearing leg and persists netherDetourState', async () => {
  const forwardCalls: any[] = []
  let toggle = 0
  const { c } = makeGoTowardCtx({
    pos: { x: -23, y: 86, z: 31 },
    hasPick: false,
    onAct: (method, params, state) => {
      if (method === 'goto') {
        if (!params.walkOnly) {
          forwardCalls.push(params)
          toggle++
          // Oscillate 8 blocks east/west (used to reset netherZeroStalls=0 forever!)
          state.pos = { x: toggle % 2 ? -15 : -23, y: 86, z: 31 }
        }
        return { status: 'failed', error: 'застрял (dig-flag)' }
      }
      return { status: 'done', detail: {} }
    }
  })

  const ok = await c.goToward({ x: -35, y: 65, z: -56 }, 4)
  assert.equal(ok, false)
  assert.equal(forwardCalls.length, 3, `must abort on 3rd non-nearing leg despite 8-bl. oscillation, got ${forwardCalls.length}`)
  assert.ok(c.netherDetourState, 'must persist netherDetourState for next attempt')
})

// ============================================================================
// W42-1c (P0 — w41-l25-ne-run slot-1 elevation drop y=88 -> y=65):
//         With a pickaxe, 2 stalled goto legs while +23 bl. above portal
//         trigger safe dig_down stairs (maxFallHp:0) toward portal Y level!
// ============================================================================

test('W42-1c: goToward with pickaxe descends safely via dig_down stairs when stalled +23 bl. above Nether portal', async () => {
  const calls: Array<{ method: string; params: any }> = []
  let descended = false
  const { c } = makeGoTowardCtx({
    pos: { x: -26, y: 88, z: 31 },
    hasPick: true,
    onAct: (method, params, state) => {
      calls.push({ method, params })
      if (method === 'dig_down' && params.mode === 'stairs') {
        assert.equal(params.maxFallHp, 0, 'Nether descent must keep maxFallHp:0')
        descended = true
        state.pos = { x: -26, y: 72, z: 20 }
        return { status: 'done', detail: {} }
      }
      if (method === 'goto') {
        if (!descended) return { status: 'failed', error: 'No path' }
        state.pos = { x: -35, y: 65, z: -56 }
        return { status: 'done', detail: {} }
      }
      return { status: 'done', detail: {} }
    }
  })

  const ok = await c.goToward({ x: -35, y: 65, z: -56 }, 4)
  assert.equal(ok, true, 'must descend safely and reach portal')
  assert.ok(calls.some(x => x.method === 'dig_down' && x.params.mode === 'stairs'), 'must use dig_down stairs on +23 elevation stall')
})

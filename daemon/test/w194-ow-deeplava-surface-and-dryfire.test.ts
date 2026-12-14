'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { runDeepLava, resetDeepLavaMemory, type DeepLavaPort } from '../src/campaign/deep-lava'
import { campaignVm } from './campaign-source'

// ============================================================================
// W194-1 (P0 #1 — w193-l3/slot-4@80..150m 70m blind y=-54 drilling without lava):
//   A) runDeepLava rotates 90 deg after 48 bl. straight (2x24) without sound,
//      carries dryBudgets across budgets, and on the 3rd consecutive dry budget
//      at y=-54 surfaces via act('surface', { targetY: 64, preferPillar: true })
//      instead of drilling 70 min in a barren slate sector!
//   B) Control: hearing lava resets dryBudgets so the bot keeps tracking it.
// ============================================================================

test('W194-1: runDeepLava rotates after 48 bl. straight and surfaces after 3 consecutive dry y=-54 budgets', async () => {
  resetDeepLavaMemory()
  let clockMs = 100_000
  const pos = { x: 151, y: -54, z: -164 }
  const acts: Array<{ m: string; p: any }> = []
  const makePort = (hearLava = false, initialTurn?: number): DeepLavaPort => ({
    now: () => clockMs,
    stopped: () => false,
    position: () => ({ ...pos }),
    portal: () => false,
    water: () => true,
    hear: hearLava,
    ...(initialTurn !== undefined ? { initialTurn } : {}),
    prepare: async () => {},
    cast: async () => ({ status: 'done', detail: {} }),
    act: async (m, p = {}) => {
      acts.push({ m, p })
      if (m === 'portal' && p.listen) {
        return {
          status: 'done',
          detail: { heard: hearLava ? [{ dir: 'east', dist: 12, flat: 10 }] : [] }
        }
      }
      if (m === 'tunnel') {
        clockMs += 35_000
        if (p.direction === 'north') pos.z -= 24
        else if (p.direction === 'east') pos.x += 24
        else if (p.direction === 'south') pos.z += 24
        else if (p.direction === 'west') pos.x -= 24
        return { status: 'done', detail: { walked: 24, dug: 48 } }
      }
      if (m === 'surface') {
        pos.y = 64
        return { status: 'done', detail: { out: true } }
      }
      return { status: 'done', detail: { blocks: [] } }
    }
  })

  // Budget #1: 2x24=48 bl. north -> rotates to east (dryBudgets = 1)
  const r1 = await runDeepLava(makePort(false, 0), 60)
  assert.equal(r1, 'бюджет глубокого пути исчерпан')
  const t1 = acts.filter(a => a.m === 'tunnel').map(a => a.p.direction)
  assert.deepEqual(t1, ['north', 'north'])

  // Budget #2: starts east, 2x24=48 bl. east -> rotates to south (dryBudgets = 2), no surface yet!
  clockMs += 1000
  const r2 = await runDeepLava(makePort(false), 60)
  assert.equal(r2, 'бюджет глубокого пути исчерпан')
  assert.equal(acts.some(a => a.m === 'surface'), false, 'must NOT surface before 3rd consecutive dry budget')

  // Budget #3: 3rd consecutive dry budget without lava/sound -> surfaces to relocate!
  clockMs += 1000
  const r3 = await runDeepLava(makePort(false), 60)
  assert.match(r3, /выхожу наверх/)
  const surf = acts.find(a => a.m === 'surface')
  assert.ok(surf, `3rd consecutive dry y=-54 budget must call surface() to relocate; acts=${JSON.stringify(acts.map(a => a.m))}`)
  assert.equal(surf?.p?.targetY, 64)
  assert.equal(surf?.p?.preferPillar, true)

  // Control: hearing lava on Budget #2 resets dryBudgets so Budget #3 does NOT abandon the heard lava!
  resetDeepLavaMemory()
  acts.length = 0
  pos.x = 300; pos.y = -54; pos.z = 300
  clockMs = 500_000
  await runDeepLava(makePort(false, 0), 60)
  clockMs += 1000
  await runDeepLava(makePort(true), 60)
  clockMs += 1000
  const rHeardNext = await runDeepLava(makePort(false), 60)
  assert.equal(rHeardNext, 'бюджет глубокого пути исчерпан', 'hearing lava on budget #2 must reset dryBudgets counter')
  assert.equal(acts.some(a => a.m === 'surface'), false, 'must NOT prematurely surface after hearing lava')
})

// ============================================================================
// W194-2 (P0 #2 — w193-l25/slot-3@32.6m Blaze hp=3, foes=4 & w193-l3/slot-1@103m):
//   A) markDryEscapeFire() persists across setState() object replacement, so
//      rest() NEVER repeats a 2nd dry escape_fire within 12s!
//   B) At critical hp<=6 under >=2 Blazes with >=6 blocks, rest() seals an
//      instant 0.4s shelter(box) BEFORE slow ne_burrow!
// ============================================================================

test('W194-2: persistent markDryEscapeFire survives setState() replacement and hp<=6 under >=2 Blazes seals fast shelter(box)', async () => {
  const acts: Array<{ m: string; p: any }> = []
  let nowMs = 800_000
  const ctx = campaignVm(`
    resetDryEscapeFire();
    state = {
      dimension: 'the_nether', health: 3, food: 17, onFire: true, fireResistance: false,
      pos: { x: 78, y: 76, z: 14 },
      inventory: { iron_pickaxe: 1, stone_pickaxe: 1, netherrack: 672, cooked_mutton: 4 }
    };
    sit = {
      surface: false, night: false, inWater: false, inLava: false, onFire: true, buried: false, foes: 4,
      first: { name: 'blaze', dist: 10, ranged: true },
      fight: {
        first: { name: 'blaze', dist: 10, ranged: true },
        order: [{ name: 'blaze', dist: 10, ranged: true }, { name: 'blaze', dist: 13, ranged: true }]
      }
    };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    refresh = async () => {};
    act = async (m, p = {}) => {
      onAct(m, p);
      if (m === 'shelter' && p.mode === 'box') { state.health = 10; sit.foes = 0; return { status: 'done', detail: { sealed: true } }; }
      if (m === 'eat') { state.food = 20; return { status: 'done', detail: { ate: 'cooked_mutton' } }; }
      if (m === 'wait') { state.health = 18; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = {
      markDryEscapeFire,
      replaceState: () => {
        // Simulate observe.ts setState() replacing the whole state object (wipes any expando fields!)
        state = {
          dimension: 'the_nether', health: 3, food: 17, onFire: true, fireResistance: false,
          pos: { x: 78, y: 76, z: 14 },
          inventory: { iron_pickaxe: 1, stone_pickaxe: 1, netherrack: 672, cooked_mutton: 4 }
        };
      },
      rest
    };
  `, {
    globals: { onAct: (m: string, p: any) => acts.push({ m, p }) },
    require: (name: string) => /game-clock/.test(name)
      ? { now: () => nowMs, setTimeout, clearTimeout, changes: { once () {}, on () {}, off () {} } }
      : undefined
  })

  // Record dry escape_fire (as act.ts/select.ts does), then replace state object as observe.ts setState() does
  ctx.module.exports.markDryEscapeFire()
  ctx.module.exports.replaceState()
  nowMs += 500

  await ctx.module.exports.rest(16)
  assert.equal(acts.some(a => a.m === 'escape_fire'), false,
    `rest() must NOT fire a 2nd dry escape_fire even after setState() replaced state; acts=${JSON.stringify(acts)}`)
  assert.equal(acts[0]?.m, 'shelter', `at hp=3 under 4 Blazes with 672 blocks, must seal instant shelter(box) first; acts=${JSON.stringify(acts)}`)
  assert.equal(acts[0]?.p?.mode, 'box')
  assert.equal(acts.some(a => a.m === 'ne_burrow'), false, 'must not call slow ne_burrow once shelter(box) sealed')
})

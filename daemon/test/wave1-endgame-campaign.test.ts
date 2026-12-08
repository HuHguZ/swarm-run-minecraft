'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import { load, ready } from './campaign-seams-fixture'
import { campaign } from './campaign-fixture'

test('P0-E2: low-HP dragon retry without beds never runs unguarded wait 15s and passes recoverFirst + flexible', async () => {
  const state = ready({ red_bed: 0 })
  state.dimension = 'the_end'
  state.health = 10
  state.food = 16
  let callsDragon = 0
  const c = load(state, (method: string) => {
    if (method === 'eat') { state.food = 20; return {} }
    if (method === 'dragon') {
      callsDragon++
      if (callsDragon === 1) { state.health = 18; return { dragon: { hpNow: 30 } } }
      return { dragon: { won: true, hpNow: 0 } }
    }
    return {}
  })
  c.known.endPortal = { x: 0, y: 60, z: 0 }
  await c.run('dragon')
  assert.equal(c.calls.some((x: any) => x.method === 'wait'), false, 'never run unguarded wait in the End')
  const dCalls = c.calls.filter((x: any) => x.method === 'dragon')
  assert.equal(dCalls.length, 2)
  assert.equal(dCalls[0].params.flexible, true)
  assert.equal(dCalls[0].params.recoverFirst, true)
  assert.equal(dCalls[0].params.mode, 'full')
  assert.equal(dCalls[1].params.mode, 'dragon')
})

test('P0-E1: dragon stage switches directly to perch-melee mode dragon with flexible:true when no beds and no bow/arrows', async () => {
  const state = ready({ red_bed: 0, bow: 0, spectral_arrow: 0 })
  state.dimension = 'the_end'
  state.health = 20
  const c = load(state, (method: string) => {
    if (method === 'dragon') return { dragon: { won: true, hpNow: 0 } }
    return {}
  })
  c.known.endPortal = { x: 0, y: 60, z: 0 }
  await c.run('dragon')
  const dCalls = c.calls.filter((x: any) => x.method === 'dragon')
  assert.equal(dCalls.length, 1)
  assert.equal(dCalls[0].params.mode, 'dragon')
  assert.equal(dCalls[0].params.flexible, true)
})

test('P0-E3: ND_GRAPH_END_ORDER=1 finds portal first without entering End while endkit is pending, then checks kit before entry', async () => {
  const state = ready({ red_bed: 1, ender_eye: 12 })
  const c = load(state, (method: string, p: any) => {
    if (method === 'stronghold' && p.mode === 'room') return { room: { centre: { x: 0, y: 30, z: 0 } } }
    if (method === 'stronghold' && p.mode === 'fill') { state.dimension = 'the_end'; return { entered: true } }
    return {}
  }, { ND_GRAPH_END_ORDER: '1', ND_END_ENTRY: '1' })
  c.known.stronghold = { x: 0, y: 60, z: 0, refined: true, p: 0.99 }
  await c.run('stronghold')
  assert.ok(c.known.endPortal, 'portal room discovered')
  assert.equal(c.calls.some((x: any) => x.method === 'stronghold' && x.params.mode === 'fill'), false, 'must not enter End before endkit')
  assert.equal(state.dimension, 'overworld')

  // Once endkit is satisfied, re-entering stronghold stage runs kit + checkEndEntry before fill enter:true.
  state.inventory.red_bed = 5
  await c.run('stronghold')
  const kitIdx = c.calls.findIndex((x: any) => x.method === 'kit' && x.params.for === 'end')
  const fillIdx = c.calls.findIndex((x: any) => x.method === 'stronghold' && x.params.mode === 'fill' && x.params.enter === true)
  assert.ok(kitIdx >= 0 && fillIdx > kitIdx, `expected kit before fill: ${JSON.stringify(c.calls.map((x: any) => x.method))}`)
  assert.equal(state.dimension, 'the_end')
})

test('P0-E3: single-throw unrefined stronghold guess (p < 0.8) does not trigger Nether link; refined (p >= 0.8) does', async () => {
  const mkState = () => ({
    health: 20, food: 20, dimension: 'overworld', pos: { x: 0, y: 70, z: 0 },
    inventory: { ender_eye: 12, obsidian: 10, flint_and_steel: 1, cooked_beef: 8, crafting_table: 1, stone_pickaxe: 6, stick: 16 }
  })

  // Unrefined single throw -> must NOT enter Nether for a ±800-block guess.
  const unrefCalls: any[] = []
  const c1 = campaign(mkState(), { surface: true, foes: 0, pickLeft: 1000 }, (method: string, params: any) => {
    unrefCalls.push({ method, params })
    if (method === 'stronghold' && params.mode === 'find') return { at: { x: 1800, y: 30, z: 0 }, refined: false, p: 0.14 }
    return {}
  }, { env: { ND_ENDKIT: '0' } })
  c1.known.portal = { x: 1, y: 70, z: 1 }
  await c1.runStage('stronghold').catch(() => {})
  assert.equal(unrefCalls.some(x => x.method === 'portal' && x.params?.mode === 'enter'), false, 'unrefined guess must not trigger Nether link')

  // Refined triangulation -> DOES trigger Nether link.
  const refCalls: any[] = []
  const c2 = campaign(mkState(), { surface: true, foes: 0, pickLeft: 1000 }, (method: string, params: any) => {
    refCalls.push({ method, params })
    if (method === 'stronghold' && params.mode === 'find') return { at: { x: 1800, y: 30, z: 0 }, refined: true, p: 0.99 }
    return {}
  }, { env: { ND_ENDKIT: '0' } })
  c2.known.portal = { x: 1, y: 70, z: 1 }
  await c2.runStage('stronghold').catch(() => {})
  assert.equal(refCalls.some(x => x.method === 'portal' && x.params?.mode === 'enter'), true, 'refined stronghold should trigger Nether link')
})

test('P0-E5: changing known.stronghold resets shNetherTries so canLink is not permanently poisoned across targets', async () => {
  const state: any = {
    health: 20, food: 20, dimension: 'the_nether', pos: { x: 0, y: 70, z: 0 },
    inventory: { ender_eye: 12, obsidian: 10, flint_and_steel: 1, stone_pickaxe: 6, crafting_table: 1, stick: 16 }
  }
  const c = campaign(state, { surface: false, foes: 0, pickLeft: 1000 }, () => ({}), { env: { ND_EXIT_KIT: '0', ND_SH_NETHER: '1' } })
  c.known.stronghold = { x: 1600, z: 0, refined: true, p: 0.99 }
  await c.viaNetherTo({ x: 1600, z: 0 }, 'try1')
  await c.viaNetherTo({ x: 1600, z: 0 }, 'try2')
  // Different target resets tries counter.
  c.known.stronghold = { x: -1600, z: 1200, refined: true, p: 0.99 }
  const calls: string[] = []
  const c2 = campaign(state, { surface: false, foes: 0, pickLeft: 1000 }, (m: string) => { calls.push(m); return {} }, { env: { ND_EXIT_KIT: '0', ND_SH_NETHER: '1' } })
  c2.known.stronghold = { x: 1600, z: 0, refined: true, p: 0.99 }
  await c2.viaNetherTo({ x: 1600, z: 0 }, 't1')
  await c2.viaNetherTo({ x: 1600, z: 0 }, 't2')
  c2.known.stronghold = { x: -1600, z: 1200, refined: true, p: 0.99 }
  const before = calls.length
  await c2.viaNetherTo({ x: -1600, z: 1200 }, 'new-target')
  assert.ok(calls.length > before, 'new stronghold target must allow Nether link retry')
})

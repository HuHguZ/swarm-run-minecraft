'use strict'
// W140 (P1): toSurface по своей вырытой лестнице (goto walkOnly) — при interrupted раньше возвращал false
// без действий (бот оставал на месте, часто в воде). Новый fallback: выйти из воды + подъём tunnel-up,
// иначе пасть в общий цикл подъёма; не повторять тот же walkOnly.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { REPO_ROOT } from '../src/paths'

function fixture() {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'daemon/campaign/underground.ts'), 'utf8')
  const start = source.indexOf('async function toSurface (')
  const end = source.indexOf('\nexport { descend, toSurface }', start)
  assert.ok(start >= 0 && end > start)
  const field = source.indexOf('let owStairNoProgress')
  const state: any = { pos: { x: 40, y: 14, z: -65 }, health: 20 }
  const entrance = { x: 20, y: 63, z: -20, dim: 'overworld' }
  const calls: string[] = []
  const context: any = { module: { exports: {} }, process: { env: { ND_OW_BURIAL_STEP: '1', ND_OW_STAIR_HOME: '1' } },
    state, stairEntrance: entrance, sit: { surface: false, inWater: false }, died: false,
    gameClock: { now: () => 1000 }, sense: async () => {}, leaveWater: async () => {},
    dim: () => 'overworld', y: () => state.pos.y, log: () => {}, spares: async () => {}, ensurePick: async () => true,
    have: () => 0, fillerCount: () => 0,
    act: async (method: string, params: any) => { calls.push(method); return { status: 'done', detail: {} } } }
  vm.runInNewContext((field >= 0 && field < start ? source.slice(field, start) : '') +
    source.slice(start, end) + '\nmodule.exports = toSurface', context)
  return { run: () => context.module.exports(1), state, entrance, calls, context }
}

test('W140 P1: walkOnly stair interrupted while in water → leaveWater + tunnel-up fallback reaches surface', async () => {
  const f = fixture()
  f.context.sit.inWater = true
  let leftWater = 0
  f.context.leaveWater = async () => { leftWater++; f.context.sit.inWater = false }
  f.context.act = async (method: string, params: any) => {
    f.calls.push(method)
    if (method === 'goto') return { status: 'interrupted', detail: { stopped: 'mob' } }
    if (method === 'tunnel' && params.direction === 'up') { f.context.sit.surface = true; return { status: 'done', detail: {} } }
    return { status: 'done', detail: {} }
  }
  const ok = await f.run()
  assert.equal(leftWater, 1, 'fallback must leave the water')
  assert.ok(f.calls.includes('tunnel'), 'fallback tunnels up instead of repeating walkOnly')
  assert.equal(f.calls.filter(c => c === 'goto').length, 1, 'walkOnly must not be repeated')
  assert.equal(ok, true, 'reaches surface via fallback, not false')
})

test('W140 P1: walkOnly stair interrupted (dry) → does not return false; falls into the climb loop, walkOnly not repeated', async () => {
  const f = fixture()
  f.context.act = async (method: string) => {
    f.calls.push(method)
    if (method === 'goto') return { status: 'interrupted', detail: { stopped: 'ledge' } }
    if (method === 'surface') { f.context.sit.surface = true; return { status: 'done', detail: {} } }
    return { status: 'done', detail: {} }
  }
  const ok = await f.run()
  assert.equal(f.calls.filter(c => c === 'goto').length, 1, 'walkOnly must not be repeated after interruption')
  assert.ok(ok === true || f.calls.includes('surface'), 'must act (climb fallback), not silently return false')
})

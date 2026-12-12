import { campaignScript, withSetters } from './campaign-source'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { functionSource, transpiledSource } from './source-fixture'
import { cjsContext } from './cjs-context'
import { campaign as campaignFixture } from './campaign-fixture'
import { speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld } from '../src/core/world-state'

test('spending the last boards on the first pick completes wood and enables stone', () => {
  const registry = speedrunRegistry()
  const wood = registry.get('AcquireWood')!
  const before = emptyWorld()
  const after = { ...before, inventory: { crafting_table: 1, wooden_pickaxe: 1, stick: 2 } }
  assert.equal(wood.successCondition(before, after), true)
  assert.equal(wood.successCondition(after, after), false)
  assert.equal(registry.get('AcquireStoneTools')!.preconditions(after), true)
})

const campaign = path.join(__dirname, '../campaign.js')
function fixture() {
  const source = campaignScript(process.env.WOOD_BOOTSTRAP_SOURCE)
  const wood = source.slice(source.indexOf('let woodRoofed ='), source.indexOf("defStage(\"stone\""))
  const inventory: Record<string, number> = {}, calls: any[] = [], stages: any[] = []
  const have = re => Object.entries(inventory).reduce((n, [name, count]) => n + ((typeof re === 'string' ? name === re : re.test(name)) ? count : 0), 0)
  const context: any = { process: { env: {} }, STAGES: stages, inventory, known: {}, died: false, state: {},
    sit: { surface: true, night: false }, LOGS: /_(log|stem)$/, have,
    woodNow: () => have(/_log$/) + Math.floor(have(/_planks$/) / 4),
    defStage: (name, _needed, run) => stages.push({ name, run }), planksFor: () => 'oak_planks',
    sense: async () => {}, nightGuard: async () => {}, recoverGuard: async () => {}, refresh: async () => {},
    log() {}, act: async (method, params) => { calls.push({ method, params }); if (method === 'mine') inventory.oak_log = (inventory.oak_log || 0) + params.count; return { status: 'done', detail: { dug: params.count || 0 } } },
    craft: async (item, count = 1) => {
      if (item === 'oak_planks') { inventory.oak_log -= Math.ceil(count / 4); inventory.oak_planks = (inventory.oak_planks || 0) + Math.ceil(count / 4) * 4 }
      else { inventory.oak_planks -= item === 'crafting_table' ? 4 : 3; inventory[item] = 1; if (item === 'wooden_pickaxe') inventory.stick -= 2 }
    }, sticks: async count => { inventory.oak_planks -= Math.ceil(count / 4) * 2; inventory.stick = Math.ceil(count / 4) * 4 },
    strategyExecuting: false, strategyInterrupted: false }
  assert.ok(wood.startsWith('let woodRoofed =') && wood.includes('defStage'), 'actual wood actor source must be captured')
  vm.runInNewContext(transformSync(wood, { loader: 'js', format: 'cjs' }).code, cjsContext(withSetters(context)))
  vm.runInNewContext(functionSource(process.env.WOOD_BOOTSTRAP_SOURCE || campaign, 'executeStrategy') + ';this.execute=executeStrategy', cjsContext(withSetters(context)))
  return { context, calls, inventory, wood: stages[0].run }
}

test('AcquireWood harvests the five-log bootstrap before returning control to the planner', async () => {
  const f = fixture()
  const result = await f.context.execute({ skill: 'wood', strategy: 'AcquireWood', params: {} }, new AbortController().signal)
  assert.equal(result.outcome, 'SUCCESS')
  assert.equal(f.calls.find(c => c.method === 'mine').params.count, 5)
  assert.equal(f.inventory.crafting_table, 1); assert.equal(f.inventory.wooden_pickaxe, 1)
  assert.ok(f.inventory.stick >= 2)
  assert.ok(f.inventory.oak_log * 4 + f.inventory.oak_planks >= 5, 'remaining real wood satisfies the graph receipt')
})

test('the standalone legacy wood actor retains its original reserve', async () => {
  const f = fixture(); await f.wood()
  assert.equal(f.calls.find(c => c.method === 'mine').params.count, 14)
})

test('in speedrun the legacy wood actor starts with six logs, the rest comes from reserve on the way (cl-u 14.10)', async () => {
  const f = fixture(); f.context.state.playPolicy = { mode: 'speedrun' }; await f.wood()
  assert.equal(f.calls.find(c => c.method === 'mine').params.count, 6)
})

test('W106: in the stronghold library make the missing handle from visible planks before climbing', async () => {
  const inventory: Record<string, number> = { stick: 1, crafting_table: 2, cobbled_deepslate: 127, ender_eye: 12, iron_sword: 4 }
  const state = { dimension: 'overworld', pos: { x: 287, y: -16, z: 1349 }, health: 20, food: 16,
    inventory, armor: {}, playPolicy: { mode: 'speedrun' } }
  const made: string[] = []
  const c = campaignFixture(state, { surface: false, night: false, foes: 0 }, (method, p) => {
    if (method === 'mine') {
      assert.equal(p.block, 'any_planks'); assert.equal(p.count, 2); assert.equal(p.fair, true)
      inventory.oak_planks = 2
      return { dug: 2, gained: { oak_planks: 2 } }
    }
    if (method === 'craft') {
      made.push(p.item)
      if (p.item === 'stick') { assert.equal(inventory.oak_planks, 2); inventory.oak_planks -= 2; inventory.stick += 4 }
      if (p.item === 'stone_pickaxe') { inventory.cobbled_deepslate -= 3; inventory.stick -= 2; inventory.stone_pickaxe = 1 }
    }
    assert.ok(!['surface', 'dig_down', 'explore'].includes(method))
    return {}
  })
  c.known.stronghold = { entered: { x: 325, y: -1, z: 1348 } }
  c.known.portal = { x: 373, y: 80, z: 760 }
  const result = await c.executeStrategy({ skill: 'wood', strategy: 'AcquireWood', params: {} }, new AbortController().signal)
  assert.equal(result.outcome, 'SUCCESS')
  assert.deepEqual(made, ['stick', 'stone_pickaxe'])
  assert.equal(inventory.stone_pickaxe, 1)
  assert.equal(inventory.stick, 3)
})

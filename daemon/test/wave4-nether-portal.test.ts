'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declSource } from './source-fixture'
import { cjsContext } from './cjs-context'
import { campaignVm } from './campaign-source'
import { REPO_ROOT } from '../src/paths'
import { DEFAULTS, NETHER } from '../src/speedrun-defaults'
import { loadCosts } from '../src/environments/cost-data'
import { fact } from '../src/core/world-state'
import { plan } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { applyCosts } from '../src/core/cost-model'
import { worldFromObservation } from '../src/environments/mineflayer'

function runEnGate({ from, health, food = 17, items = [] as Array<{ name: string }>, env = {} as Record<string, string | undefined> }) {
  const enterSource = path.join(REPO_ROOT, 'daemon', 'src', 'nether', 'enter.ts')
  const code = transformSync(declSource(enterSource, 'enGate') + '\nthis.run = enGate', { loader: 'ts' }).code
  const saved: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    const bot = {
      health,
      food,
      inventory: { items: () => items }
    }
    const ctx: any = {
      MIN_ENTER_HP: 10,
      IGNITERS: ['flint_and_steel', 'fire_charge'],
      worlds: { worldOf: () => from },
      itemNamed: (_b: any, name: string) => items.find(i => i.name === name) || null,
      igniterShortfall: () => ({ need: ['flint_and_steel'], stopped: 'нет огнива' }),
      process
    }
    vm.runInNewContext(code, cjsContext(ctx))
    return ctx.run({ bot, p: {}, from, base: { mode: 'enter', world: from } })
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

function withRealDefaults<T>(fn: () => T): T {
  const saved = { ...process.env }
  for (const [k, v] of Object.entries({ ...DEFAULTS, ...NETHER })) if (process.env[k] === undefined) process.env[k] = v
  try { return fn() } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test('W4-1a: enGate allows leaving the_nether -> overworld at any alive HP (1-3 HP), never blocking home escape', () => {
  for (const health of [0.5, 1, 2, 3, 9]) {
    const res = runEnGate({ from: 'the_nether', health, food: 17, items: [] })
    assert.equal(res, undefined, `leaving the_nether at hp=${health} must not be blocked`)
  }
  // Even with food in inventory, leaving the Nether when portal enter is requested is allowed.
  assert.equal(runEnGate({ from: 'the_nether', health: 2, food: 17, items: [{ name: 'cooked_beef' }] }), undefined)
  // Entering the_nether from overworld at 2 HP is still guarded by MIN_ENTER_HP.
  const owBlocked = runEnGate({ from: 'overworld', health: 2, food: 17, items: [{ name: 'flint_and_steel' }] })
  assert.equal(owBlocked?.went, false)
  assert.match(String(owBlocked?.stopped || ''), /в портал не шагаю/)
})

test('W4-1b: guards.rest in the_nether with 0 food and 2 HP returns home instead of Overworld hunt or NO_FOOD refuge spin', async () => {
  const calls: string[] = []
  const logs: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 2, food: 17, pos: { x: 2, y: 42, z: 8 },
      inventory: { stone_pickaxe: 1, flint_and_steel: 1 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: false, foes: 0, buried: false, inWater: false };
    known.netherPortal = { x: 1, y: 44, z: 6 };
    sense = refresh = readMemory = async () => {};
    log = msg => testLogs.push(String(msg));
    returnFromNether = async () => {
      testCalls.push('returnFromNether');
      state.dimension = 'overworld';
      return true;
    };
    refugeRun = async (why) => { testCalls.push('refugeRun:' + why); return { detail: { code: 'NO_FOOD' } } };
    act = async (m) => { testCalls.push('act:' + m); return { status: 'done', detail: {} } };
    module.exports = { rest, getState: () => state };
  `, { globals: { testCalls: calls, testLogs: logs } })

  await ctx.module.exports.rest(16)
  assert.ok(calls.includes('returnFromNether'), `expected returnFromNether, got ${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.startsWith('refugeRun')), false, `must not call refugeRun in Nether: ${JSON.stringify(calls)}`)
  assert.equal(calls.includes('act:wait'), false, `must not wait 120s in Overworld with 0 food: ${JSON.stringify(calls)}`)
  assert.equal(logs.some(l => l.includes('лечит только охота')), false, `must not trigger Overworld daytime hunt in Nether: ${JSON.stringify(logs)}`)
})

test('W4-1b: guards.rest in the_nether does not fall through to NO_FOOD refuge spin when returnFromNether fails with 0 foes', async () => {
  const calls: string[] = []
  const logs: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 2, food: 17, pos: { x: 2, y: 42, z: 8 },
      inventory: { stone_pickaxe: 1, flint_and_steel: 1 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: false, foes: 0, buried: false, inWater: false };
    known.netherPortal = { x: 1, y: 44, z: 6 };
    sense = refresh = readMemory = async () => {};
    log = msg => testLogs.push(String(msg));
    returnFromNether = async () => { testCalls.push('returnFromNether'); return false };
    refugeRun = async (why) => { testCalls.push('refugeRun:' + why); return { detail: { code: 'NO_FOOD' } } };
    act = async (m) => { testCalls.push('act:' + m); return { status: 'done', detail: {} } };
    module.exports = { rest };
  `, { globals: { testCalls: calls, testLogs: logs } })

  await ctx.module.exports.rest(16)
  assert.deepEqual(calls, ['returnFromNether'])
  assert.equal(logs.some(l => l.includes('лечит только охота')), false)
})

test('W4-2a: speedrun planner enters DeepLavaPortal at y=-54 immediately instead of climbing 124 blocks for surface food', () => {
  withRealDefaults(() => {
    const registry = speedrunRegistry({ eyes: 12, beds: 7, deepLava: true })
    applyCosts(registry, loadCosts())
    const makeState = (y: number) => worldFromObservation({
      state: {
        dimension: 'overworld',
        health: 19,
        food: 6,
        pos: { x: 79, y, z: 19 },
        inventory: {
          stone_pickaxe: 1,
          flint_and_steel: 1,
          fire_charge: 1,
          water_bucket: 1,
          cobbled_deepslate: 334,
          cobblestone: 44,
          jungle_log: 3,
          crafting_table: 1
        }
      },
      known: { portal: { x: 79, y, z: 19 } },
      facts: {
        nether_ready: fact(false, 'observed', 0),
        end_ready: fact(false, 'observed', 0),
        tod: fact(6000, 'observed', 0)
      }
    }, 0)

    const deepState = makeState(-54)
    const surfaceState = makeState(64)

    const findFood = registry.get('FindFood')!
    assert.ok(findFood.estimateCost(deepState) >= findFood.estimateCost(surfaceState) + 5000,
      `FindFood cost at y=-54 (${findFood.estimateCost(deepState)}) must include deep surface ascent over y=64 (${findFood.estimateCost(surfaceState)})`)
    assert.ok(findFood.estimateRisk(deepState) >= findFood.estimateRisk(surfaceState) + 0.07,
      `FindFood risk at y=-54 (${findFood.estimateRisk(deepState)}) must include underground ascent risk over y=64 (${findFood.estimateRisk(surfaceState)})`)

    const result = plan(registry, deepState, dragonGoal)
    assert.equal(result.reason, 'goal')
    assert.equal(result.steps[0]?.id, 'EnterNether',
      `expected EnterNether at DeepLavaPortal y=-54, got plan: ${result.steps.slice(0, 4).map(s => s.id).join(' -> ')}`)
  })
})

test('W4-2b: prep stage skips surface food ascent at DeepLavaPortal y=-54 and enterNether never climbs to Overworld surface for a deep portal', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 19, food: 6, pos: { x: 79, y: -54, z: 19 },
      inventory: { stone_pickaxe: 1, flint_and_steel: 1, cobbled_deepslate: 334, jungle_log: 3 },
      armor: {}, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: false, foes: 0 };
    known.portal = { x: 79, y: -54, z: 19 };
    sense = refresh = readMemory = nightGuard = async () => {};
    cook = makeBed = lumber = async () => { testCalls.push('chore') };
    foodRun = async () => { testCalls.push('foodRun') };
    const foodStage = STAGES.find(s => s.name === 'food');
    if (foodStage) foodStage.run = async () => { testCalls.push('stage:food') };
    goToward = async () => { testCalls.push('goToward'); return true };
    act = async (m, p) => { testCalls.push('act:' + m); return { status: 'done', detail: { went: m === 'portal' } } };
    module.exports = { prep: STAGES.find(s => s.name === 'prep'), enterNether, setY: (ny) => { state.pos.y = ny } };
  `, { env: { ND_OW_FAST: '0', ND_OW_NETHER_STICKS: '0', ND_NETHER_COOK: '0' }, globals: { testCalls: calls } })

  await ctx.module.exports.prep.run()
  assert.deepEqual(calls, [], `prep at DeepLavaPortal y=-54 must not hunt/surface/exit shelter, got: ${JSON.stringify(calls)}`)

  // Even when 6 blocks below a deep portal (y=-60 vs portal y=-54), enterNether must walk toward it instead of calling surface.
  ctx.module.exports.setY(-60)
  await ctx.module.exports.enterNether()
  assert.equal(calls.includes('act:surface'), false, `enterNether must not climb to surface for deep portal: ${JSON.stringify(calls)}`)
  assert.ok(calls.includes('goToward'))
  assert.ok(calls.includes('act:portal'))
})

'use strict'
// W142 (impl-wood-underground): регрессия W141 в обычном мире — бот уходит под землю (шахта/колодец),
// теряет кирку и еду, застревает в воде на y≈50-52: не может скрафтить кирку (нет палок/дерева), не может
// вылезть (хп критический), не может добыть еду (охота под землёй невозможна).
//   P1 — рубка any_log под землёй/в воде заведомо невозможна («не вижу any_log»): spares→lumber каждый ход
//        жжёг бюджет mine/explore → livelock 45 мин → wood-watchdog@65м (slot-4 seed 1049124005993980408).
//        Фикс: 2× подряд тупик → стоп рубки и подъём наверх (toSurface) вместо livelock.
//   P2 — «еды нет» под землёй/ночью в rest просто ставил idle (+60 с), что не лечит (реген 1.21.11 требует
//        сытость ≥18, а еды нет) и заглубляло голодную ловушку (slot-4f2: хп 16→1). Фикс: путь — подъём
//        через act (tunnel-up/surface, рекурсионно-безопасно, не toSurface) + охота/еда поверху.
//   P5 — счётчик _ndLumberAttempts инкрементился даже когда рубка пропущена (под землёй/ночью) и не сбрасывался.
//        Фикс: инкремент только при фактической рубке; сброс при успехе и при смене измерения.
import test from 'node:test'
import { pickMaterials, spareStickTarget } from '../src/campaign/nether-supply'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { REPO_ROOT } from '../src/paths'
import { declarationsOf } from './source-fixture'
import { cjsContext } from './cjs-context'
import { campaignVm, campaignSocket, daemonReply } from './campaign-source'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

// ---------------------------------------------------------------------------
// P1 — stop futile underground/in-water cutting cleanly instead of livelock (W158: без ночного/подземного climbOutForWood).
// ---------------------------------------------------------------------------
test('W142 P1: lumber underground with «не вижу any_log» stops dead-end cutting after 2 tries instead of livelock', async () => {
  const state: any = { health: 20, food: 10, dimension: 'overworld', pos: { x: 0, y: 52, z: 0 }, inventory: {}, playPolicy: { mode: 'speedrun' } }
  const sit: any = { surface: false, night: false, foes: 0, inWater: false, dusk: false }
  let mineLogs = 0
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { lumber };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      if (method === 'mine' && params && params.block === 'any_log') { mineLogs++; return { note: 'не вижу any_log в радиусе 40' } }
      if (method === 'explore' && params && params.block === 'any_log') return { found: false, note: 'пути нет ни в одну из 8 сторон' }
      return {}
    })),
    globals: { testState: state, testSit: sit },
  })
  const lumber = ctx.module.exports.lumber
  await lumber(4) // ход 1: тупик (mine+explore), счётчик = 1
  await lumber(4) // ход 2: тупик, счётчик = 2
  await lumber(4) // ход 3: ранний выход без mine/explore
  assert.ok(mineLogs <= 2, `must not burn mine budget on futile cutting (got ${mineLogs} mine any_log calls)`)
})

test('W142 P1: lumber in water returns immediately without futile cutting', async () => {
  const state: any = { health: 20, food: 10, dimension: 'overworld', pos: { x: 0, y: 50, z: 0 }, inventory: {}, playPolicy: { mode: 'speedrun' } }
  const sit: any = { surface: false, night: false, foes: 0, inWater: true, dusk: false }
  let mineLogs = 0
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { lumber };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      if (method === 'mine' && params && params.block === 'any_log') mineLogs++
      return {}
    })),
    globals: { testState: state, testSit: sit },
  })
  const lumber = ctx.module.exports.lumber
  await lumber(4)
  await lumber(4)
  assert.equal(mineLogs, 0, 'in-water cutting must return immediately without futile mining')
})

// ---------------------------------------------------------------------------
// P2 — hunger trap underground: pick a path (climb via act), not idle.
// ---------------------------------------------------------------------------
test('W142 P2: rest underground no-food weak climbs toward surface via act instead of idling', async () => {
  const state: any = { health: 6, food: 0, dimension: 'overworld', pos: { x: 0, y: 12, z: 0 }, inventory: {}, playPolicy: { mode: 'speedrun' } }
  const sit: any = { surface: false, night: false, foes: 0, inWater: false, dusk: false }
  const methods: string[] = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { rest };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method) => { methods.push(method); return {} })),
    globals: { testState: state, testSit: sit },
  })
  await ctx.module.exports.rest()
  assert.ok(methods.includes('tunnel') || methods.includes('surface'),
    `must climb toward surface via act (not idle), got ${JSON.stringify(methods)}`)
})

test('W142 P2: rest underground no-food with foes does NOT climb (refuge/idle path kept)', async () => {
  const state: any = { health: 6, food: 0, dimension: 'overworld', pos: { x: 0, y: 12, z: 0 }, inventory: {}, playPolicy: { mode: 'speedrun' } }
  const sit: any = { surface: false, night: false, foes: 2, inWater: false, dusk: false }
  const methods: string[] = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { rest };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method) => { methods.push(method); return {} })),
    globals: { testState: state, testSit: sit },
  })
  await ctx.module.exports.rest()
  assert.ok(!methods.includes('tunnel') && !methods.includes('surface'),
    `with foes nearby rest must not climb via act (refuge/idle), got ${JSON.stringify(methods)}`)
})

// ---------------------------------------------------------------------------
// P5 — _ndLumberAttempts counter: increment only on actual cutting; reset on success/context.
// ---------------------------------------------------------------------------
function p5Ctx (inventory: Record<string, number>, state: Record<string, any>, sit: any, y: number, lumber: () => void) {
  const have = (re: RegExp | string) => Object.entries(inventory)
    .reduce((n, [k, v]) => n + ((typeof re === 'string' ? k === re : re.test(k)) ? v : 0), 0)
  return {
    died: false, strategyInterrupted: false,
    LOGS: /_(log|stem)$/, PICK_IRON: /^(iron|diamond|netherite)_pickaxe$/,
    state, sit, dim: () => 'overworld', y: () => y, have, pickMaterials, spareStickTarget,
    refresh: async () => {}, sense: async () => {}, log: () => {},
    ensureTable: async () => false, lumber, sticks: async () => {}, smeltAll: async () => {},
    craft: async () => false, act: async () => ({ status: 'done', detail: {} }),
  }
}
function runPreNether (ctx: any) {
  const code = declarationsOf(read('daemon/campaign/kit.ts'), 'ensurePreNetherKit')
  vm.runInNewContext(transformSync(code + '\nthis.ensurePreNetherKit = ensurePreNetherKit', { loader: 'ts' }).code, cjsContext(ctx))
  return ctx
}

test('W142 P5: counter NOT incremented when cutting is skipped underground/night', async () => {
  // W153 P1: рубка доступна и ночью при стёртой/отсутствующей кирке (pickReserveNeeded → climbOutForWood + lumber).
  // Пропуск рубки (счётчик не тратится) теперь — когда кирка исправна (iron_pickaxe), дерево не нужно:
  // underground/night с рабочей киркой → pickReserveNeeded false → рубка пропущена, счётчик не тратится.
  const inventory: Record<string, number> = { oak_planks: 2, iron_pickaxe: 1 }
  const state: Record<string, any> = { health: 20, pos: { x: 0, y: 24, z: 0 }, inventory }
  let lumberCalls = 0
  const ctx = runPreNether(p5Ctx(inventory, state, { surface: false, night: true, foes: 0 }, 24, () => { lumberCalls++ }))
  await ctx.ensurePreNetherKit()
  assert.equal(lumberCalls, 0, 'must not cut underground/night')
  assert.ok(!state._ndLumberAttempts, `counter must not be spent when cutting skipped, got ${state._ndLumberAttempts}`)
})

test('W142 P5: counter incremented only on actual cutting (surface)', async () => {
  const inventory: Record<string, number> = { oak_planks: 2 }
  const state: Record<string, any> = { health: 20, pos: { x: 0, y: 64, z: 0 }, inventory }
  let lumberCalls = 0
  const ctx = runPreNether(p5Ctx(inventory, state, { surface: true, night: false, foes: 0 }, 64, () => { lumberCalls++ }))
  await ctx.ensurePreNetherKit()
  assert.equal(lumberCalls, 1, 'surface cutting runs lumber once')
  assert.equal(state._ndLumberAttempts, 1, 'counter incremented on actual cutting')
})

test('W142 P5: counter resets on context (dimension) change', async () => {
  const inventory: Record<string, number> = { oak_planks: 2 }
  const state: Record<string, any> = { health: 20, pos: { x: 0, y: 64, z: 0 }, inventory, _ndLumberAttempts: 5, _ndLumberDim: 'the_nether' }
  let lumberCalls = 0
  const ctx = runPreNether(p5Ctx(inventory, state, { surface: true, night: false, foes: 0 }, 64, () => { lumberCalls++ }))
  await ctx.ensurePreNetherKit()
  assert.equal(state._ndLumberAttempts, 1, 'counter reset to 0 on dimension change, then +1 (was 5, not 6)')
})

test('W142 P5: cap still holds after 10 surface attempts (no 77× livelock)', async () => {
  const inventory: Record<string, number> = { oak_planks: 2 }
  const state: Record<string, any> = { health: 20, pos: { x: 0, y: 64, z: 0 }, inventory }
  let lumberCalls = 0
  const ctx = runPreNether(p5Ctx(inventory, state, { surface: true, night: false, foes: 0 }, 64, () => { lumberCalls++ }))
  for (let i = 0; i < 10; i++) await ctx.ensurePreNetherKit()
  assert.ok(lumberCalls <= 6, `lumber capped at 6 attempts, got ${lumberCalls}`)
  assert.equal(state._ndLumberAttempts, 6, 'attempt counter persisted on state')
})

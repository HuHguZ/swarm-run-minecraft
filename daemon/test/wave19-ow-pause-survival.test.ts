'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaign } from './campaign-fixture'

function makeCjs (extra: Record<string, any> = {}) {
  const mod = { exports: {} as any }
  return { module: mod, exports: mod.exports, ...extra }
}

const read = (name: string) => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8')

function loadLoopStage (opts: {
  state?: any
  sit?: any
  env?: Record<string, string>
} = {}) {
  const fails = new Map<string, any>()
  const failCalls: string[] = []
  const logs: string[] = []
  const state = opts.state || { dimension: 'overworld', pos: { x: 0, y: 64, z: 0 }, tactics: { threatLevel: 0 } }
  const sit = opts.sit || { surface: true, foes: 0, inWater: false, inLava: false, onFire: false }
  const loop: any = {
    fails,
    failureKey: (n: string) => n,
    failStage: (n: string) => failCalls.push(n),
    resetPauses: () => {},
    lastProgressAt: 0,
    lastStage: ''
  }
  const context: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1', ...(opts.env || {}) } },
    dim: () => state.dimension || 'overworld',
    setStage: () => {},
    state,
    sit,
    bag: () => '',
    log: (m: string) => logs.push(m),
    stageProgress: () => ({}),
    telemetry: { on: () => false },
    gameClock: { now: () => 1000, wall: { now: () => 1000 } },
    strategyExecuting: false,
    manualControl: false,
    died: false,
    only: null,
    refresh: async () => {},
    sense: async () => {},
    readMemory: async () => {}
  }
  vm.runInNewContext(
    transformSync(declarationsOf(read('campaign/loop/stage.ts'), 'loopStage') + ';this.run=loopStage', { loader: 'ts' }).code,
    context
  )
  return { run: (s: any, turn = 1) => context.run(loop, s, turn), loop, failCalls, logs, state, sit }
}

test('W19-1a: loopStage does NOT pause FindStronghold after moving >=6 blocks before TACTICAL interrupt (w18-l2-sh-dragon slot-1)', async () => {
  const f = loadLoopStage({
    state: { dimension: 'overworld', pos: { x: -1239, y: 69, z: -1087 }, tactics: { threatLevel: 2 } },
    sit: { surface: true, foes: 1 }
  })
  await f.run({
    name: 'stronghold',
    pauseKey: 'FindStronghold',
    needed: () => true,
    done: () => false,
    defer: () => false,
    interrupted: () => true,
    run: async () => {
      // Simulates stronghold mode=room descending 67 blocks and walking 43 blocks before spider TACTICAL
      f.state.pos = { x: -1247, y: 0, z: -1098 }
      f.sit.surface = false
    }
  }, 2)
  assert.deepEqual(f.failCalls, [], 'substantial spatial movement before TACTICAL must NOT pause FindStronghold')
})

test('W19-1b: loopStage tolerates 2 consecutive 0-move TACTICAL interrupts then pauses on 3rd (anti-loop)', async () => {
  const f = loadLoopStage({
    state: { dimension: 'overworld', pos: { x: 100, y: 15, z: -50 }, tactics: { threatLevel: 2 } },
    sit: { surface: false, foes: 1 }
  })
  const stage = {
    name: 'food',
    pauseKey: 'FindFood',
    needed: () => true,
    done: () => false,
    defer: () => false,
    interrupted: () => true,
    run: async () => {}
  }
  await f.run(stage, 1)
  assert.deepEqual(f.failCalls, [], '1st 0-move TACTICAL interrupt should retry without pause')
  await f.run(stage, 2)
  assert.deepEqual(f.failCalls, [], '2nd 0-move TACTICAL interrupt should retry without pause')
  await f.run(stage, 3)
  assert.deepEqual(f.failCalls, ['FindFood'], '3rd consecutive 0-move TACTICAL interrupt must pause to prevent infinite loop')
})

test('W19-1c: loopStage does NOT pause underground FindFood when climbing >=2 blocks toward surface (w18-l2-ow slot-4)', async () => {
  const f = loadLoopStage({
    state: { dimension: 'overworld', pos: { x: 193, y: 14, z: -70 }, tactics: { threatLevel: 0 } },
    sit: { surface: false, foes: 0 }
  })
  await f.run({
    name: 'food',
    pauseKey: 'FindFood',
    needed: () => true,
    done: () => false,
    defer: () => false,
    interrupted: () => false,
    run: async () => {
      f.state.pos = { x: 193, y: 16, z: -70 }
    }
  }, 12)
  assert.deepEqual(f.failCalls, [], 'upward climb progress (+2 blocks) in underground FindFood must not pause')
})

test('W19-2a: stone stage drops Silk Touch golden_pickaxe when stone increases without cobblestone and relocates when dig_down hits water (w18-l2-ow slot-1)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    pos: { x: 20, y: 63, z: -2 },
    inventory: { golden_pickaxe: 1, wooden_pickaxe: 2, crafting_table: 1, stick: 6, oak_planks: 8, cobblestone: 1 }
  }
  const calls: Array<{ method: string; params: any }> = []
  let mineCalls = 0
  const c = campaign(state, { surface: true, foes: 0, inWater: false }, (method, params) => {
    calls.push({ method, params })
    if (method === 'mine' && params.block === 'stone') {
      mineCalls++
      if (state.inventory.golden_pickaxe > 0) {
        state.inventory.stone = (state.inventory.stone || 0) + 4
        return { dug: 4 }
      }
      state.inventory.cobblestone = (state.inventory.cobblestone || 0) + 4
      return { dug: 4 }
    }
    if (method === 'drop' && params.item === 'golden_pickaxe') {
      state.inventory.golden_pickaxe = 0
      return { dropped: 1 }
    }
    if (method === 'craft' && params.item === 'stone_pickaxe') {
      state.inventory.stone_pickaxe = 1
      return { crafted: 1 }
    }
    if (method === 'craft' && params.item === 'stone_sword') {
      state.inventory.stone_sword = 1
      return { crafted: 1 }
    }
    return {}
  }, { env: { ND_OW_FAST: '1' } })
  c.hooks({ recoverGuard: async () => {} })
  await c.runStage('stone')
  assert.ok(calls.some(x => x.method === 'drop' && x.params.item === 'golden_pickaxe'), 'must drop Silk Touch golden_pickaxe when stone grows without cobblestone')
  assert.equal(state.inventory.golden_pickaxe, 0)
  assert.ok((state.inventory.cobblestone || 0) >= 5, 'normal wooden_pickaxe should mine cobblestone after dropping Silk Touch pick')
  assert.ok(mineCalls <= 2, `stone stage must not loop mining stone forever (mineCalls=${mineCalls})`)
})

test('W126/s20: once the eight-second shore request is spent, do not start a second swim or dig', async () => {
  const src = read('src/survival/refuge-body.ts')
  let now = 0, budget = 0, digs = 0
  const ctx: any = makeCjs({
    require: (id: string) => {
      if (id.includes('hold-out')) return {
        openSkyOver: () => true,
        toShore: async (_s, _ctl, p) => { budget = p.timeoutMs; now += 8000; return { ok: false } }
      }
      if (id.includes('enter-shelter')) return {
        inWater: () => true, findNearestLand: () => ({ x: 56, y: 65, z: -17 }),
        gameClock: { now: () => now, setTimeout: () => 1, clearTimeout: () => {} }
      }
      if (id.includes('tactics/minecraft/system')) return { digAirPocket: async () => { digs++; return { ok: false } } }
      return {}
    },
    console: { log() {} }, process: { env: {} }
  })
  vm.runInNewContext(transformSync(src + '\n;emergencySwimToLand = async () => { throw Error("second swim") }; module.exports = { refuge }',
    { loader: 'ts', format: 'cjs' }).code, ctx)
  const pos = { x: 54, y: 57, z: -16, floored: () => pos, offset: () => pos }
  const bot = { health: 19, entity: { position: pos }, blockAt: () => ({ name: 'water', boundingBox: 'empty' }) }
  const r = await ctx.module.exports.refuge({ bot }, { aborted: false, onAbort: [] }, { shore: true, maxSeconds: 8 })
  assert.equal(budget, 8000)
  assert.equal(digs, 0)
  assert.equal(r.code, 'IN_WATER')
})

test('W19-2b: refuge({shore:true}) underground skips unreachable surface land above cave ceiling and calls digAirPocket (w18-l2-ow slot-1)', async () => {
  const src = read('src/survival/refuge-body.ts')
  let airPocketCalls = 0
  let emergencySwimCalls = 0
  const bot: any = {
    health: 18,
    oxygenLevel: 18,
    entity: {
      id: 1,
      position: {
        x: 16, y: 55, z: -8,
        floored () { return { x: 16, y: 55, z: -8, offset (dx: number, dy: number, dz: number) { return { x: 16 + dx, y: 55 + dy, z: -8 + dz } } } },
        offset (dx: number, dy: number, dz: number) { return { x: 16 + dx, y: 55 + dy, z: -8 + dz } },
        clone () { return this }
      },
      yaw: 0,
      onGround: false
    },
    blockAt: (p: any) => {
      if (p.y >= 57) return { name: 'stone', boundingBox: 'block' }
      return { name: 'air', boundingBox: 'empty' }
    },
    pathfinder: { setGoal: () => {} },
    clearControlStates: () => {},
    _client: { on: () => {}, removeListener: () => {} }
  }
  const session: any = { bot, lastDeath: null, journal: { append: () => {} } }
  const ctl: any = { aborted: false, onAbort: [] }
  const ctx: any = makeCjs({
    require: (id: string) => {
      if (id.includes('hold-out')) {
        return {
          openSkyOver: () => false,
          toShore: async () => ({ ok: false, seconds: 1 })
        }
      }
      if (id.includes('surface-body')) return { aliveHp: (v: number) => Math.round(v) }
      if (id.includes('enter-shelter')) {
        return {
          inWater: () => airPocketCalls === 0,
          findNearestLand: () => ({ x: 15, y: 63, z: -9 }), // 8 blocks ABOVE cave ceiling!
          xyz: (p: any) => `${p.x},${p.y},${p.z}`,
          sleep: async () => {},
          gameClock: { now: () => 1000, setTimeout: (fn: any) => { fn(); return 1 }, clearTimeout: () => {} }
        }
      }
      if (id.includes('tactics/minecraft/system')) {
        return {
          digAirPocket: async () => { airPocketCalls++; return { ok: true, how: 'wall', dug: 2 } }
        }
      }
      return {}
    },
    console: { log: () => {} },
    process: { env: {} }
  })
  const wrapped = transformSync(
    src + '\n;emergencySwimToLand = async () => { globalThis.__swimCalled++; return { ok: false }; };\nmodule.exports = { refuge }',
    { loader: 'ts', format: 'cjs' }
  ).code
  ctx.__swimCalled = 0
  vm.runInNewContext(wrapped, ctx)
  const res = await ctx.module.exports.refuge(session, ctl, { shore: true, minHp: 16, maxSeconds: 25 })
  emergencySwimCalls = ctx.__swimCalled
  assert.equal(emergencySwimCalls, 0, 'must skip horizontal emergencySwimToLand toward surface land 8 blocks above cave ceiling')
  assert.equal(airPocketCalls, 1, 'must call digAirPocket directly when underground land is unreachable above ceiling')
  assert.equal(res.code, 'OK')
})

test('W19-3a: iron stage detects missing crafting_table with <4 planks even when stick>=2 and surfaces while pick swings remain (w18-l2-ow slot-2)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    pos: { x: 101, y: 26, z: 42 },
    inventory: {
      wooden_pickaxe: 1,
      stone_pickaxe: 1,
      stick: 4,
      oak_planks: 2,
      cobblestone: 218
    }
  }
  const calls: string[] = []
  let surfaced = false
  const c = campaign(state, { surface: false, foes: 0, night: false, dusk: false, pickLeft: 41 }, (method, params) => {
    calls.push(`${method}:${params.block || params.direction || ''}`)
    if (method === 'mine' && params.block === 'any_log') {
      state.inventory.oak_log = (state.inventory.oak_log || 0) + 10
      return { dug: 10 }
    }
    return {}
  })
  c.hooks({
    recoverGuard: async () => {},
    spares: async () => {},
    toSurface: async () => { surfaced = true; state.pos.y = 68; return true }
  })
  await c.runStage('iron')
  assert.ok(calls.includes('mine:crafting_table'), 'should first try reclaiming a nearby crafting_table')
  assert.equal(surfaced, true, 'must climb to surface while 41 pick swings remain when table is lost and planks < 4')
  assert.ok(calls.includes('mine:any_log'), 'must chop logs on surface to craft table + spare picks')
})

test('W19-3b: loopIdle rescues underground bot with missing crafting_table, <4 planks and low pick swings (w18-l2-ow slot-2)', async () => {
  const calls: string[] = []
  const state: any = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    pos: { x: 101, y: 26, z: 42 },
    inventory: { wooden_pickaxe: 1, stick: 4, oak_planks: 2, cobblestone: 120 },
    tactics: { threatLevel: 0 }
  }
  const sit: any = { night: false, dusk: false, surface: false, inWater: false, inLava: false, pickLeft: 41 }
  const loop: any = { fails: new Map(), failureKey: (n: string) => n, cooling: () => false, resetPauses: () => {} }
  const haveFn = (pat: any) => Object.entries(state.inventory).reduce((n, [k, v]: any) => n + ((typeof pat === 'string' ? k === pat : pat.test(k)) ? Number(v) : 0), 0)
  const context: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    state,
    sit,
    died: false,
    only: null,
    known: {},
    setStage: () => {},
    dim: () => 'overworld',
    have: haveFn,
    FOOD: /^cooked_/,
    RAW: /^beef$/,
    STAGES: [],
    OTHER_WORLD: new Set(),
    continueFortressChoice: async () => false,
    log: () => {},
    NIGHT_DOWN2: () => false,
    gameClock: { now: () => 0 },
    nightGuard: async () => {},
    leaveWater: async () => {},
    act: async (name: string, p: any) => { calls.push(`${name}:${p?.block || ''}`); return { status: 'done' } },
    walkAway: async () => calls.push('walkAway'),
    toSurface: async () => { calls.push('toSurface'); sit.surface = true; return true },
    refresh: async () => {},
    sense: async () => {},
    readMemory: async () => {}
  }
  vm.runInNewContext(
    transformSync(declarationsOf(read('campaign/loop/idle.ts'), 'loopIdle') + ';this.run=loopIdle', { loader: 'ts' }).code,
    context
  )
  const flow = await context.run(loop, [], 0)
  assert.equal(flow, 'continue')
  assert.ok(calls.includes('mine:crafting_table'), 'idle should try reclaiming visible crafting_table')
  assert.ok(calls.includes('toSurface'), 'idle should climb to surface before pick breaks')
  assert.ok(calls.includes('mine:any_log'), 'idle should chop logs once on surface')
})

test('W19-4: cast pivots to deepCast after 1 empty surface explore when kit is ready in speedrun (w18-l2-ow slot-3)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    playPolicy: { mode: 'speedrun' },
    pos: { x: 477, y: 68, z: -328 },
    inventory: { stone_pickaxe: 3, water_bucket: 1, flint_and_steel: 1, cobblestone: 91 }
  }
  const logs: string[] = []
  let lavaExploreCalls = 0
  const c = campaign(state, { surface: true, foes: 0, night: false }, (method, params) => {
    if (method === 'portal') return { stopped: 'не вижу лавы-источника в 24 блоках' }
    if (method === 'explore' && params.block === 'lava') { lavaExploreCalls++; return { note: 'не нашёл' } }
    if (method === 'dig_down') return { stopped: 'стоп теста' }
    return {}
  }, { logs })
  c.hooks({
    recoverGuard: async () => {},
    spares: async () => {}
  })
  await c.runStage('cast')
  assert.equal(lavaExploreCalls, 1, 'speedrun with ready kit must not waste a 2nd 150s blind lava explore before deepCast')
  assert.ok(logs.some(l => l.includes('сразу к deepCast')), 'cast must pivot to deepCast after 1 empty surface explore when kit is ready')
})

test('W19-5a: boxAndDown keeps sealed pocket at critical hp<=6 without opening floor via shelter depth=3 (w18-l2-ow slot-4)', async () => {
  const src = read('campaign/danger.ts')
  const calls: string[] = []
  const ctx: any = makeCjs({
    require: (id: string) => {
      if (id.includes('state')) {
        return {
          state: { health: 3, pos: { x: 192, y: 16, z: -70 } },
          sit: { surface: false, foes: 1 },
          died: false,
          fighting: false,
          setFighting: () => {}
        }
      }
      if (id.includes('act')) {
        return {
          act: async (m: string, p: any) => {
            calls.push(m)
            if (m === 'refuge') return { detail: { how: 'pocket', stayed: true, hp: 3, code: 'NO_FOOD' } }
            return { detail: {} }
          }
        }
      }
      if (id.includes('queries')) return { have: () => 1, dim: () => 'overworld' }
      if (id.includes('log')) return { log: () => {} }
      if (id.includes('observe')) return { sense: async () => {} }
      if (id.includes('guards')) return { closedShelter: () => false }
      if (id.includes('kit')) return { ensurePick: async () => {} }
      if (id.includes('game-clock')) return { now: () => 1000 }
      return {}
    },
    process: { env: {} }
  })
  const code = transformSync(src, { loader: 'ts', format: 'cjs' }).code
  vm.runInNewContext(code, ctx)
  const ok = await ctx.module.exports.boxAndDown('тест hp3')
  assert.equal(ok, true, 'should remain safely sealed in pocket at hp<=6')
  assert.deepEqual(calls, ['refuge'], 'must NOT dig out floor with shelter depth=3 at hp=3')
})

test('W19-5b: loopIdle trySurfaceOrWalk uses tunnel up to break hp<=5 0-food underground deadlock (w18-l2-ow slot-4)', async () => {
  const calls: string[] = []
  const state: any = {
    health: 3,
    food: 8,
    dimension: 'overworld',
    pos: { x: 193, y: 15, z: -73 },
    inventory: { stone_pickaxe: 3, cobblestone: 190, crafting_table: 1 },
    tactics: { threatLevel: 0 }
  }
  const sit: any = { night: false, dusk: false, surface: false, inWater: false, inLava: false, pickLeft: 300 }
  const loop: any = {
    fails: new Map([['FindFood', { owPause: true, observed: 'x', until: Infinity }]]),
    failureKey: (n: string) => n,
    cooling: (s: any) => s.name === 'FindFood',
    resetPauses: () => {}
  }
  const haveFn = (pat: any) => Object.entries(state.inventory).reduce((n, [k, v]: any) => n + ((typeof pat === 'string' ? k === pat : pat.test(k)) ? Number(v) : 0), 0)
  const context: any = {
    process: { env: { ND_OW_PAUSE_CAUSE: '1' } },
    state,
    sit,
    died: false,
    only: null,
    known: {},
    setStage: () => {},
    dim: () => 'overworld',
    have: haveFn,
    FOOD: /^(cooked_|bread|apple)/,
    RAW: /^(beef|porkchop|mutton|chicken)$/,
    STAGES: [],
    OTHER_WORLD: new Set(),
    continueFortressChoice: async () => false,
    log: () => {},
    NIGHT_DOWN2: () => false,
    gameClock: { now: () => 0 },
    nightGuard: async () => {},
    leaveWater: async () => {},
    act: async (name: string, p: any) => {
      calls.push(`${name}:${p?.direction || ''}`)
      if (name === 'tunnel' && p?.direction === 'up') state.pos.y += 12
      return { status: 'done' }
    },
    walkAway: async () => calls.push('walkAway'),
    toSurface: async () => { calls.push('toSurface'); return false },
    refresh: async () => {},
    sense: async () => {},
    readMemory: async () => {}
  }
  vm.runInNewContext(
    transformSync(declarationsOf(read('campaign/loop/idle.ts'), 'loopIdle') + ';this.run=loopIdle', { loader: 'ts' }).code,
    context
  )
  await context.run(loop, [{ name: 'food', defer: () => false, ready: () => true }], 0)
  assert.ok(calls.includes('toSurface'), 'should try normal toSurface first')
  assert.ok(calls.includes('tunnel:up'), 'must fall back to tunnel:up when surface refuses at hp=3 with 0 food')
  assert.equal(calls.includes('walkAway'), false, 'should not walk sideways into dark cave once tunnel:up makes progress')
})

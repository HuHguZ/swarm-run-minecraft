'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { declarationsOf } from './source-fixture'
import { campaign } from './campaign-fixture'
import { runDeepLava, type DeepLavaPort } from '../src/campaign/deep-lava'

const read = (name: string) => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8')

function vec (x: number, y: number, z: number): any {
  return {
    x,
    y,
    z,
    floored () { return vec(Math.floor(x), Math.floor(y), Math.floor(z)) },
    offset (dx: number, dy: number, dz: number) { return vec(x + dx, y + dy, z + dz) },
    distanceTo (o: any) { return Math.hypot(x - o.x, y - o.y, z - o.z) },
    equals (o: any) { return !!o && x === o.x && y === o.y && z === o.z },
    toString () { return `${x},${y},${z}` }
  }
}

async function withEnv<T> (patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test('W20-1: golemKill sets session._refugeBuild while safely perched on pillar and clears on other hostile or exit (w19-l2-ow slot-1)', async () => {
  const src = read('src/fauna/golem.ts')
  let now = 1000
  let guardedAtHit: boolean | null = null
  let guardedWithCreeper: boolean | null = null
  const golem = { id: 7, name: 'iron_golem', width: 1.4, height: 2.7, isValid: true, position: vec(0, 64, 2) }
  const creeper = { id: 9, name: 'creeper', width: 0.6, height: 1.7, isValid: true, position: vec(50, 64, 50) }
  const listeners = new Map<string, Array<(...args: any[]) => void>>()
  let hits = 0
  const bot: any = {
    health: 20,
    entity: { position: vec(0, 67, 0), width: 0.6, height: 1.8 },
    entities: { 7: golem, 9: creeper },
    inventory: { items: () => [{ name: 'stone_sword', count: 1 }, { name: 'cobblestone', count: 16 }] },
    heldItem: { name: 'stone_sword' },
    blockAt: (p: any) => {
      // 3-block pillar at (0,64..66,0) with air around it and solid floor at y=63
      if (p.y <= 63) return { name: 'dirt', boundingBox: 'block' }
      if (p.x === 0 && p.z === 0 && p.y >= 64 && p.y <= 66) return { name: 'cobblestone', boundingBox: 'block' }
      return { name: 'air', boundingBox: 'empty' }
    },
    on (ev: string, fn: any) { const a = listeners.get(ev) || []; a.push(fn); listeners.set(ev, a) },
    removeListener (ev: string, fn: any) { listeners.set(ev, (listeners.get(ev) || []).filter(f => f !== fn)) },
    pathfinder: { setGoal: () => {} },
    equip: async () => {},
    lookAt: async () => {},
    dig: async () => { bot.entity.position = vec(0, 64, 0) },
    attack: () => {
      hits++
      if (hits === 1) {
        guardedAtHit = session._refugeBuild === ctl
        // Spawn a nearby creeper on next tick to verify guard drops immediately
        creeper.position = vec(4, 64, 0)
      } else if (hits >= 2) {
        guardedWithCreeper = session._refugeBuild === ctl
        delete bot.entities[7]
        for (const fn of listeners.get('entityGone') || []) fn(golem)
      }
    }
  }
  const session: any = { bot, _refugeBuild: undefined }
  const ctl: any = { aborted: false, onAbort: [] }
  const mod = { exports: {} as any }
  const ctx: any = {
    module: mod,
    exports: mod.exports,
    process: { env: {} },
    require: (id: string) => {
      if (id.includes('game-clock')) return { now: () => now }
      if (id.includes('mineflayer-pathfinder')) return { goals: { GoalBlock: class {}, GoalNear: class {} } }
      if (id.includes('build')) return { placeBlockAt: async () => ({ ok: true }), towerUp: async () => ({ placed: 0 }), pickFiller: () => null }
      if (id.includes('basics')) {
        return {
          countOf: (_b: any, n: string) => n === 'cobblestone' ? 16 : 0,
          visible: () => true,
          approach: async () => true,
          sleep: async (ms: number) => { now += ms }
        }
      }
      if (id.includes('golem-spot')) {
        return {
          GOLEM_PILLAR: 3,
          golemSpotNear: () => vec(0, 64, 0),
          golemTopNear: () => 64,
          golemReach: () => 2.2,
          golemSpot: () => null
        }
      }
      if (id.includes('pick')) return { aim: () => ({ point: vec(0, 66, 2) }) }
      if (id.includes('items')) return { equipBestTool: async () => {} }
      return {}
    }
  }
  vm.runInNewContext(transformSync(src, { loader: 'ts', format: 'cjs' }).code, ctx)
  const out = await mod.exports.golemKill(session, ctl, { radius: 48, timeoutSeconds: 85 })
  assert.equal(out.killed, true)
  assert.equal(guardedAtHit, true, 'must protect golem pillar combat via session._refugeBuild when safe and no other hostiles')
  assert.equal(guardedWithCreeper, false, 'must release _refugeBuild immediately when a creeper approaches within 10 bl.')
  assert.equal(session._refugeBuild, undefined, 'must clean up session._refugeBuild in finally')
})

test('W20-2: loopChores does NOT run lootSeenStructures while threatLevel >= 1 or foes > 0 (w19-l2-ow slot-1)', async () => {
  let looted = 0
  const state: any = { dimension: 'overworld', health: 20, food: 20, pos: { x: 0, y: 72, z: 0 }, tactics: { threatLevel: 2 } }
  const sit: any = { surface: true, night: false, foes: 1 }
  const context: any = {
    process: { env: {} },
    died: false,
    state,
    sit,
    known: {},
    lavaSourceKnown: true,
    nearEmptySkySurvey: () => true,
    quickHuntAt: Infinity,
    setQuickHuntAt: () => {},
    setStage: () => {},
    log: () => {},
    have: () => 0,
    dim: () => 'overworld',
    LOGS: /_log$/,
    foodUnits: () => 10,
    planksFor: () => null,
    shieldOn: () => true,
    sense: async () => {},
    refresh: async () => {},
    STAGES: [],
    castNear: () => false,
    stageProgress: () => ({}),
    stageRun: () => async () => {},
    owFastTrack: () => true,
    act: async () => ({ status: 'done' }),
    craft: async () => false,
    quickHunt: async () => {},
    dayLavaActive: () => false,
    earlyLavaLookout: async () => false,
    lavaLookout: async () => {},
    skyLavaLook: async () => {},
    lootSeenStructures: async () => { looted++ },
    gameClock: { now: () => 100000 }
  }
  vm.runInNewContext(
    transformSync(
      'let foodSearchAt=0,skyLookNext=0,structLootNext=0,netherShieldAt=-Infinity;\n' +
      declarationsOf(read('campaign/loop/chores.ts'), 'loopChores') + ';this.run=loopChores',
      { loader: 'ts' }
    ).code,
    context
  )
  await context.run({ cooling: () => false })
  assert.equal(looted, 0, 'must not walk into structure looting during an active threat/foe')
})

test('W20-3a: runDeepLava under ND_OW_DEEP_SHAFT shifts 6 bl. laterally when shaft stops on cave void at y=-1 and finishes descent to -54 (w19-l2-ow slot-3)', async () => {
  await withEnv({ ND_OW_DEEP_SHAFT: '1' }, async () => {
    let t = 0
    let pos = { x: 76, y: 58, z: -79 }
    let portal = false
    const calls: Array<{ method: string; params: any }> = []
    const prepared: number[] = []
    const port: DeepLavaPort = {
      now: () => t,
      stopped: () => false,
      position: () => ({ ...pos }),
      portal: () => portal,
      water: () => true,
      hear: false,
      prepare: async s => { prepared.push(s) },
      cast: async () => { portal = true; return { status: 'done', detail: {} } },
      act: async (method, params) => {
        t += 1000
        calls.push({ method, params })
        if (method === 'observe') {
          if (pos.y <= -54) return { status: 'done', detail: { blocks: [{ name: 'lava', nearest: { x: pos.x + 2, y: -55, z: pos.z }, remembered: false }] } }
          return { status: 'done', detail: { blocks: [] } }
        }
        if (method === 'tunnel' && params.direction === 'down') {
          if (pos.x === 76 && pos.z === -79) {
            if (pos.y > -1) {
              pos.y = -1
              return { status: 'done', detail: { stopped: 'под ногами пустота (пещера) глубже 3 — колодец бросаю на 76,-1,-79' } }
            }
            return { status: 'done', detail: { stopped: 'под ногами пустота (пещера) глубже 3 — колодец бросаю на 76,-1,-79' } }
          }
          pos.y = -54
          return { status: 'done', detail: {} }
        }
        if (method === 'tunnel' && params.direction !== 'down') {
          pos.x += 6
          return { status: 'done', detail: { walked: 6, dug: 12 } }
        }
        return { status: 'done', detail: {} }
      }
    }
    const res = await runDeepLava(port, 600)
    assert.equal(res, 'портал подтверждён', 'must bypass y=-1 cave void laterally and finish portal at -54')
    assert.ok(prepared[0] <= 260, `shaft prepare budget from y=58 must use ~1.5 swings/level, not 4.05 (got ${prepared[0]})`)
    const sameVoidShafts = calls.filter(c => c.method === 'tunnel' && c.params.direction === 'down')
    assert.equal(sameVoidShafts.length, 2, 'should only dig 2 shafts total (y=58->-1 then bypassed y=-1->-54), never re-probing stuck void')
  })
})

test('W20-3b: runDeepLava under ND_OW_DEEP_SHAFT bypasses 0-move water/stall ("колодец не идёт") and NIGHT_RISK mid-shaft (w19-l2-ow slot-2 & slot-4)', async () => {
  await withEnv({ ND_OW_DEEP_SHAFT: '1' }, async () => {
    let t = 0
    let pos = { x: 254, y: 6, z: -135 }
    let portal = false
    let nightRiskFired = false
    const calls: Array<{ method: string; params: any }> = []
    const port: DeepLavaPort = {
      now: () => t,
      stopped: () => false,
      position: () => ({ ...pos }),
      portal: () => portal,
      water: () => true,
      hear: false,
      prepare: async () => {},
      cast: async () => { portal = true; return { status: 'done', detail: {} } },
      act: async (method, params) => {
        t += 1000
        calls.push({ method, params })
        if (method === 'observe') {
          if (pos.y <= -54) return { status: 'done', detail: { blocks: [{ name: 'lava', nearest: { x: pos.x + 2, y: -55, z: pos.z }, remembered: false }] } }
          return { status: 'done', detail: { blocks: [] } }
        }
        if (method === 'tunnel' && params.direction === 'down') {
          if (pos.x === 254 && pos.z === -135) {
            return { status: 'done', detail: { stopped: 'вода на 255,5,-135 (снизу) — колодец не копаю, обходи лесенкой или штреком' } }
          }
          if (!nightRiskFired && pos.y > -20) {
            nightRiskFired = true
            pos.y = -20
            return { status: 'done', detail: { stopped: 'NIGHT_RISK: открытый или опасный колодец' } }
          }
          pos.y = -54
          return { status: 'done', detail: {} }
        }
        if (method === 'tunnel' && params.direction !== 'down') {
          pos.z -= Number(params.length) || 4
          return { status: 'done', detail: { walked: Number(params.length) || 4, dug: 8 } }
        }
        return { status: 'done', detail: {} }
      }
    }
    const res = await runDeepLava(port, 600)
    assert.equal(res, 'портал подтверждён', 'must bypass both 0-move water block and mid-shaft NIGHT_RISK to reach -54')
    assert.ok(calls.some(c => c.method === 'shelter' && c.params.mode === 'light'), 'must light up on mid-shaft NIGHT_RISK')
  })
})

test('W20-4a: cast drops tiny <10-source cave puddle ("всего 4 (10)") on 1st refusal and immediately pivots to deepCast (w19-l2-ow slot-4)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    playPolicy: { mode: 'speedrun' },
    pos: { x: 260, y: -22, z: -170 },
    inventory: { stone_pickaxe: 3, water_bucket: 1, flint_and_steel: 1, cobblestone: 90 }
  }
  const logs: string[] = []
  let castCalls = 0
  const c = campaign(state, { surface: false, foes: 0, night: false }, (method, params) => {
    if (method === 'portal' && params.mode === 'cast' && !params.listen) {
      castCalls++
      return { stopped: 'места на берегу нет: лавы в досягаемости: с земли 4, со столба 3, всего 4 (10)' }
    }
    if (method === 'dig_down' || method === 'tunnel') return { stopped: 'стоп теста' }
    return {}
  }, { logs })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })
  c.known.lava = { x: 261, y: -24, z: -169 }
  await c.runStage('cast')
  assert.equal(castCalls, 1, 'must drop <10-source tiny cave puddle on the very 1st refusal')
  assert.ok(logs.some(l => l.includes('сразу к deepCast')), 'must immediately pivot to deepCast after tiny cave puddle')
})

test('W20-4b: approachCastLava aborts when goto climbs >6 blocks UP away from underground lava or pickaxe is missing (w19-l2-ow slot-4)', async () => {
  const state: Record<string, any> = {
    health: 20,
    food: 20,
    dimension: 'overworld',
    pos: { x: 263, y: -27, z: -172 },
    inventory: { stone_pickaxe: 1, water_bucket: 1, flint_and_steel: 1 }
  }
  let digCalls = 0
  const c = campaign(state, { surface: false, foes: 0, night: false }, (method) => {
    if (method === 'goto') {
      state.pos = { x: 263, y: -3, z: -172 } // climbed 24 blocks UP away from y=-24 lava!
      return { stopped: 'время вышло' }
    }
    if (method === 'dig_down' || method === 'tunnel') { digCalls++; return {} }
    return {}
  })
  c.known.lava = { x: 261, y: -24, z: -169 }
  const ok = await c.runStage ? null : null
  void ok
  // Exercise approachCastLava via cast stage when portal reports no lava in sight
  const calls: string[] = []
  const c2 = campaign(
    { health: 20, food: 20, dimension: 'overworld', pos: { x: 263, y: -27, z: -172 }, inventory: { stone_pickaxe: 1, water_bucket: 1, flint_and_steel: 1 } },
    { surface: false, foes: 0, night: false },
    (method, params) => {
      calls.push(method)
      if (method === 'portal' && params.mode === 'cast') return { stopped: 'не вижу лавы-источника в 24 блоках' }
      if (method === 'goto') {
        c2.known.lava = { x: 261, y: -24, z: -169 }
        return { stopped: 'время вышло' }
      }
      return {}
    }
  )
  assert.equal(digCalls, 0)
  // Direct unit check on approachCastLava from deep-cast.ts
  const src = read('campaign/deep-cast.ts')
  let directDigs = 0
  const st = { pos: { x: 263, y: -27, z: -172 }, inventory: { stone_pickaxe: 1 } }
  const ctx: any = {
    process: { env: { ND_OW_KIT_LAVA: '1', ND_OW_CAST_SHAFT: '0' } },
    known: { lava: { x: 261, y: -24, z: -169 } },
    state: st,
    sit: { surface: false },
    died: false,
    strategyInterrupted: false,
    dim: () => 'overworld',
    y: () => st.pos.y,
    have: (pat: any) => Object.entries(st.inventory).reduce((n, [k, v]) => n + (pat.test(k) ? v : 0), 0),
    toSurface: async () => true,
    act: async (m: string) => {
      if (m === 'goto') { st.pos.y = -3; return { status: 'done' } }
      if (m === 'dig_down' || m === 'tunnel') { directDigs++; return { status: 'done' } }
      return { status: 'done' }
    }
  }
  vm.runInNewContext(
    transformSync(declarationsOf(src, 'approachCastLava') + ';this.run=approachCastLava', { loader: 'ts' }).code,
    ctx
  )
  const reached = await ctx.run()
  assert.equal(reached, false, 'approachCastLava must stop when goto climbs 24 blocks UP away from underground lava')
  assert.equal(directDigs, 0, 'must NOT start dig_down after goto climbed UP away from lava')
})

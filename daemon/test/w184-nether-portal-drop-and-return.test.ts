'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { EventEmitter } from 'node:events'
import '../src/speedrun-defaults'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W184-1: walkNear in Nether clamps sprint/towers/parkour/drop, aborts on Y-floor guard, and never calls unstick (w183-l25 s1@1.8m)', async () => {
  const { Vec3 } = require('vec3')
  const digPath = require.resolve('../src/nether/dig')
  const movePath = require.resolve('../src/movement')
  const worldsPath = require.resolve('../src/worlds')
  const saved = new Map<string, any>()
  for (const p of [digPath, movePath, worldsPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    let unstickCalls = 0
    let seenMov: any = null
    const origMove = require(movePath)
    const origWorlds = require(worldsPath)
    require.cache[worldsPath] = fakeModule(worldsPath, { ...origWorlds, worldOf: () => 'the_nether' })
    require.cache[movePath] = fakeModule(movePath, {
      ...origMove,
      stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
      unstick: async () => { unstickCalls++ },
      gotoPath: (bot: any) => {
        seenMov = { ...bot.pathfinder.movements }
        const p: any = new Promise(() => {})
        p.cancel = () => {}
        setImmediate(() => {
          bot.entity.position = new Vec3(-39, 58, -54) // dropped > 6 bl. below min(69, 65)=65 -> Y-floor guard (59) triggers!
          bot.emit('physicsTick')
        })
        return p
      }
    })
    delete require.cache[digPath]
    const ND = require(digPath)

    const movements = { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true }
    const bot: any = Object.assign(new EventEmitter(), {
      entity: { position: new Vec3(-35, 69, -55) },
      pathfinder: { movements, setGoal () {} }
    })
    const res = await ND.walkNear({ bot }, { aborted: false, onAbort: [] }, new Vec3(-33, 65, -56), 0, 10000)

    assert.equal(res.ok, false)
    assert.match(String(res.error || ''), /ниже порога/, `must abort via Y-floor guard; got ${JSON.stringify(res)}`)
    assert.deepEqual(seenMov, { maxDropDown: 2, allowParkour: false, allowSprinting: false, allow1by1towers: false })
    assert.equal(unstickCalls, 0, 'walkNear in Nether MUST NEVER call unstick() on a cliff')
    assert.deepEqual(movements, { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true }, 'must restore movements in finally')
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W184-2: walkToward skips tall bore climb at 0 picks / hp=6 (w183-l3 s1@92m) and coveredTo(matchY) clamps minY near target.y', async () => {
  const { Vec3 } = require('vec3')
  const walkPath = require.resolve('../src/nether/walk')
  const digPath = require.resolve('../src/nether/dig')
  const movePath = require.resolve('../src/movement')
  const worldsPath = require.resolve('../src/worlds')
  const saved = new Map<string, any>()
  for (const p of [walkPath, digPath, movePath, worldsPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    let boreCalls = 0
    const origMove = require(movePath)
    const origWorlds = require(worldsPath)
    const origDig = require(digPath)
    require.cache[worldsPath] = fakeModule(worldsPath, { ...origWorlds, worldOf: () => 'the_nether' })
    require.cache[digPath] = fakeModule(digPath, {
      ...origDig,
      bore: async () => { boreCalls++; return { ok: false, moved: 0, dug: 0 } }
    })
    require.cache[movePath] = fakeModule(movePath, {
      ...origMove,
      stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
      travelXZ: async () => ({ ok: false, error: 'no path' }),
      gotoPath: () => {
        const p: any = Promise.reject(new Error('No path'))
        p.cancel = () => {}
        return p
      }
    })
    delete require.cache[walkPath]
    const NW = require(walkPath)

    const movements = { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true }
    const bot: any = Object.assign(new EventEmitter(), {
      health: 6,
      entity: { position: new Vec3(4, 42, 5) },
      inventory: { items: () => [] },
      pathfinder: { movements, setGoal () {} }
    })
    const res = await NW.walkToward({ bot }, { aborted: false, onAbort: [] }, new Vec3(1, 74, 7), Date.now() + 30000, { range: 0 })
    assert.equal(res.ok, false)
    assert.equal(boreCalls, 0, 'walkToward MUST NOT dig a 32-block upward bore staircase in Nether with 0 pickaxes / hp=6')
    assert.deepEqual(movements, { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true })
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W184-3: goToward without pickaxe triggers deadEndWall escape at movedFromAnchor=0 on y=86 ridge WITHOUT lethal descent:true drop (W194)', async () => {
  const state: any = {
    health: 20,
    food: 20,
    dimension: 'the_nether',
    pos: { x: 97, y: 86, z: 65 },
    armor: { feet: 'golden_boots' },
    inventory: { netherrack: 117, cobblestone: 45, cobbled_deepslate: 59, crafting_table: 1 }
  }
  const gotoCalls: any[] = []
  const c = campaign(state, { foes: 0, inLava: false, onFire: false, free: 20 }, (method, params) => {
    if (method === 'goto') {
      gotoCalls.push(params)
      // W194 + W202: all Nether goto calls now pass maxFallHp:0; scaffold escape uses timeoutSeconds:30 with descent:false + maxFallHp:0 (y>=84).
      if (params.descent === false && !params.walkOnly && params.maxFallHp === 0 && params.timeoutSeconds === 30) {
        state.pos = { x: 75, y: 84, z: 50 }
        return { ok: true }
      }
      if (state.pos.x <= 80) {
        state.pos = { x: 6, y: 65, z: -8 }
        return { ok: true }
      }
      // Exact w183-l25 s4 error with 0 displacement (movedFromAnchor === 0):
      return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'не дошёл (2 попытки). Последняя: No path to the goal!', state, events: [] } }
    }
    return {}
  })
  c.hooks({ ensurePick: async () => false })

  const ok = await c.goToward({ x: 6, y: 65, z: -8 }, 4, 1, null, { home: true })
  assert.equal(ok, true, 'must trigger deadEndWall at movedFromAnchor=0 and escape y=86 ridge safely')
  assert.equal(gotoCalls.some(p => p.descent === true), false,
    `must NEVER pass lethal descent:true from y=86 Nether cliff without picks; calls=${JSON.stringify(gotoCalls)}`)
  assert.ok(gotoCalls.some(p => p.descent === false && !p.walkOnly && p.maxFallHp === 0 && (p.y ?? 86) >= 84),
    `must escape y=86 ridge via safe scaffold (descent:false, maxFallHp:0, y>=84); calls=${JSON.stringify(gotoCalls)}`)
})

test('W184-4: loopNetherThreat flees immediately at hp=11 with point-blank Wither Skeleton (w183-l25 s3@24.1m) and coverHere skips descend when wounded/Withered', async () => {
  const threatSrc = declSource(require.resolve('../campaign/loop/select'), 'loopNetherThreat')
  const calls: string[] = []
  const ctx = vm.createContext(cjsContext({
    state: { dimension: 'the_nether', health: 11, food: 18, pos: { x: 58, y: 75, z: 28 }, fireResistance: false, tactics: { active: true, action: 'CreateDistance' } },
    sit: { inLava: false, onFire: false, foes: 3, armed: true, fight: { order: [{ name: 'wither_skeleton', dist: 3.0, ranged: false }] } },
    died: false,
    known: { netherPortal: { x: 6, y: 64, z: 9 } },
    memorySnapshot: { places: {} },
    blazeDugInAt: -Infinity,
    EYES_NEED: 12,
    FOOD: /mutton/,
    gameClock: { now: () => 500000 },
    dim: () => 'the_nether',
    y: () => 75,
    setStage () {},
    log () {},
    have: () => 6,
    pearlsNow: () => 0,
    eyesWant: () => 12,
    rodsWanted: () => true,
    bastionPearlsPending: () => false,
    bastionSearchWanted: () => false,
    bastionSearchRuns: 0,
    bastionSearchSeconds: 0,
    fireResReady: () => false,
    fightReady: () => true,
    goldOn: () => true,
    inSealedBurrow: () => false,
    markSealedBurrow () {},
    shouldBurrowInNether: () => ({ allow: true, sealBlock: 'netherrack' }),
    sense: async () => {},
    stageRun: () => async () => {},
    boxAndDown: async () => false,
    act: async (method: string) => { calls.push(method); return { status: 'done', detail: {} } },
    returnFromNether: async () => false,
    carriedExitEyes: () => 0,
    STAGES: [],
    require: (id: string) => (id === '../stages/nether' ? { blazeFrPaused: () => false } : require(id))
  }))
  vm.runInContext(threatSrc, ctx)
  await (ctx as any).loopNetherThreat({ netherThreatWaits: 0, threatHp0: 11, threatBurrowAt: 0 })
  assert.deepEqual(calls, ['flee'], `must flee immediately at hp=11 against point-blank Wither Skeleton instead of ne_burrow; got ${JSON.stringify(calls)}`)
})

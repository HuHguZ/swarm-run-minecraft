'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import '../src/speedrun-defaults'
import { campaignVm } from './campaign-source'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W182-1: nether/dig walkNear and nether/walk walkToward clamp maxDropDown<=2 and allowParkour=false in Nether and restore them (w181-l3 s1@39.4m)', async () => {
  const { Vec3 } = require('vec3')
  const digPath = require.resolve('../src/nether/dig')
  const walkPath = require.resolve('../src/nether/walk')
  const movePath = require.resolve('../src/movement')
  const worldsPath = require.resolve('../src/worlds')
  const saved = new Map<string, any>()
  for (const p of [digPath, walkPath, movePath, worldsPath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    const seenMov: Array<{ drop: number; parkour: boolean }> = []
    const origMove = require(movePath)
    const origWorlds = require(worldsPath)
    require.cache[worldsPath] = fakeModule(worldsPath, { ...origWorlds, worldOf: () => 'the_nether' })
    require.cache[movePath] = fakeModule(movePath, {
      ...origMove,
      stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
      unstick: async () => {},
      gotoPath: (bot: any) => {
        seenMov.push({ drop: bot.pathfinder.movements.maxDropDown, parkour: bot.pathfinder.movements.allowParkour })
        bot.entity.position = new Vec3(1.5, 74, 7.5)
        const p: any = Promise.resolve()
        p.cancel = () => {}
        return p
      }
    })
    delete require.cache[digPath]
    delete require.cache[walkPath]
    const ND = require(digPath)
    const NW = require(walkPath)

    const movements = { maxDropDown: 4, allowParkour: true }
    const bot: any = {
      entity: { position: new Vec3(13.5, 70, 3.5) },
      pathfinder: { movements, setGoal () {} }
    }
    await ND.walkNear({ bot }, { aborted: false, onAbort: [] }, new Vec3(1, 74, 7), 0, 5000)
    assert.deepEqual(seenMov[0], { drop: 2, parkour: false }, 'walkNear MUST clamp maxDropDown<=2 and allowParkour=false in Nether')
    assert.deepEqual(movements, { maxDropDown: 4, allowParkour: true }, 'walkNear MUST restore movements in finally')

    bot.entity.position = new Vec3(13.5, 70, 3.5)
    await NW.walkToward({ bot }, { aborted: false, onAbort: [] }, new Vec3(1, 74, 7), Date.now() + 15000, { range: 0 })
    assert.deepEqual(seenMov[1], { drop: 2, parkour: false }, 'walkToward MUST clamp maxDropDown<=2 and allowParkour=false in Nether')
    assert.deepEqual(movements, { maxDropDown: 4, allowParkour: true }, 'walkToward MUST restore movements in finally')
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W182-2: loopSelect records unclosable cliff box and skips shelter(box) on nearby high cliff burn (w181-l25 s3@19..20m)', async () => {
  const src = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const calls: string[] = []
  let fakeNow = 1_200_000
  const st: any = {
    dimension: 'the_nether',
    health: 17,
    food: 20,
    pos: { x: 66, y: 90, z: 46 },
    fireResistance: false,
    tactics: { threatLevel: 1, state: { fireResistance: false, enemies: [] } }
  }
  const ctx = vm.createContext(cjsContext({
    state: st,
    sit: { inLava: false, onFire: true, inWater: false, foes: 1, fight: { order: [] } },
    died: false,
    known: {},
    memorySnapshot: { places: {} },
    gameClock: { now: () => fakeNow },
    dim: () => 'the_nether',
    setStage () {},
    log () {},
    have: (pat: any) => (typeof pat?.test === 'function' && pat.test('netherrack') ? 64 : 0),
    fireResNow: () => 0,
    sense: async () => {},
    leaveBlazeFire: async () => false,
    act: async (method: string) => {
      calls.push(method)
      if (method === 'shelter') return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } }
      return { status: 'done', detail: {} }
    }
  }))
  const loopSelect = vm.runInContext(`${src}; loopSelect`, ctx)

  // Tick 1 at (66,90,46), hp=17: shelter(box) fails with unclosable cliff -> MUST immediately escape_fire (no refuge!) and remember sector!
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.deepEqual(calls, ['shelter', 'escape_fire'], `unclosable cliff box MUST immediately escape_fire without standing in refuge; got ${JSON.stringify(calls)}`)

  // Tick 2: 60s later at (66,96,50) (7.2 bl. away on same cliff, hp=13) -> MUST skip shelter(box) completely and call escape_fire!
  fakeNow += 60_000
  st.pos = { x: 66, y: 96, z: 50 }
  st.health = 13
  calls.length = 0
  await loopSelect({ fails: new Map(), failureKey: () => '', cooling: () => false })
  assert.equal(calls.includes('shelter'), false, `must NOT re-enter shelter(box) on recently unclosable cliff at hp=13; got ${JSON.stringify(calls)}`)
  assert.equal(calls.includes('escape_fire'), true, 'must go straight to escape_fire')
})

test('W182-3: sealed-gold sgVitals triggers bruteDefense on visible Piglin Brute at 5 bl. inside own tunnel (w181-l25 s4@20.2m)', async () => {
  const { Vec3 } = require('vec3')
  const stepsPath = require.resolve('../src/bastion/sealed-gold/steps')
  const defPath = require.resolve('../src/bastion/defense')
  const takePath = require.resolve('../src/bastion/take-gold-block')
  const saved = new Map<string, any>()
  for (const p of [stepsPath, defPath, takePath]) saved.set(p, require.cache[p])

  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    let bruteDefenseCalls = 0
    const origDef = require(defPath)
    const origTake = require(takePath)
    require.cache[defPath] = fakeModule(defPath, {
      ...origDef,
      answerAttack: async () => false,
      bruteDefense: async () => { bruteDefenseCalls++; return true }
    })
    require.cache[takePath] = fakeModule(takePath, {
      ...origTake,
      inLava: () => false,
      inOwnTunnel: () => true,
      mobs: (_b: any, name: string, r: number) => (name === 'piglin_brute' && r >= 5 ? [{ id: 1, name: 'piglin_brute', position: new Vec3(48, 35, 25) }] : []),
      seesMob: () => true,
      countOf: () => 0
    })
    delete require.cache[stepsPath]
    const { sgVitals } = require(stepsPath)

    const bot: any = {
      health: 20,
      entity: { position: new Vec3(48, 35, 30) },
      game: { dimension: 'the_nether' },
      inventory: { items: () => [], emptySlotCount: () => 10 }
    }
    const turn = await sgVitals({
      bot,
      session: { bot },
      ctl: { aborted: false },
      st: { blocks: 0, gold: new Set() },
      S: { exposed: false, own: new Set(), fails: [] },
      SL: { exposure: () => [] },
      dimension: 'the_nether'
    })
    assert.equal(turn, 'next')
    assert.equal(bruteDefenseCalls, 1, 'sgVitals MUST trigger bruteDefense on visible Piglin Brute at 5 bl. inside own tunnel')
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

test('W182-4: unarmored callFortress breaks out underground after 1st TACTICAL instead of repeating open walk into Piglins (w181-l3 s2@45.3m)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 5, y: 45, z: -3 },
      armor: { head: null, torso: null, legs: null, feet: null },
      tactics: { threatLevel: 0 },
      inventory: { cobblestone: 100, stone_pickaxe: 3 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { inLava: false, onFire: false, foes: 0, pickLeft: 300 };
    refresh = async () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'fortress') {
        testRuns.n++;
        if (testRuns.n === 1) throw Object.assign(new Error('STRATEGY_INTERRUPTED: tactical'), { strategyInterrupted: true });
        return { status: 'done', detail: { found: false } };
      }
      if (method === 'shelter') { state.pos.y -= 3; return { status: 'done', detail: { sealed: true } }; }
      if (method === 'tunnel') { state.pos.z -= 12; return { status: 'done', detail: { walked: 12 } }; }
      return { status: 'done', detail: {} };
    };
    resetFortressTacticalState();
    module.exports = { callFortress };
  `, { globals: { testCalls: calls, testRuns: { n: 0 } } })

  // 1st unarmored open fortress call interrupted by Piglin TACTICAL at (5,45,-3)
  await assert.rejects(() => ctx.module.exports.callFortress({ high: true }), /STRATEGY_INTERRUPTED/)
  // 2nd call WITHOUT gold armor MUST descend (shelter) + tunnel away BEFORE calling fortress again!
  await ctx.module.exports.callFortress({ high: true })
  const methods = calls.map(c => c.method)
  assert.deepEqual(methods, ['fortress', 'shelter', 'tunnel', 'fortress'],
    `unarmored callFortress MUST break out underground after 1st TACTICAL; got ${JSON.stringify(methods)}`)
})

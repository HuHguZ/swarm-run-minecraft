import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { miningProgress, needsKnownGoldApproach } from '../src/bastion/mining-cycle'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

// Цикл добычи и торга bastion() — mineLoop и его шаги (bastion/run-loop.ts, шаг закрытого пути — bastion/run-trade.ts);
// состояние вызова — bx, общие мелочи (done, spare, goldReady, …) — заглушки контекста.
const LOOP_STEPS = ['mineLoop', 'MINE_STEPS', 'stepSafe', 'stepEntry', 'stepBarterBetween', 'stepGoldOver', 'stepSealed', 'sealedSurvey',
  'stepYard', 'stepTower', 'stepPredicted', 'stepDeferred', 'stepVantage']
const TRADE_STEPS = ['stepTunnelBarter', 'barterAtSite', 'chooseSite', 'tradeAtSite', 'noSite', 'pickStrayPearls']

test('a blind survey returns for supplies as soon as its last digging pick runs out mid-probe', async () => {
  const src = declSource(require.resolve('../src/bastion/run-loop'), 'sealedSurvey')
  const st = { supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(), chestSeen: new Map(), looted: new Set() }
  let bores = 0
  const bx = { st, bot: { entity: { position: { x: 0, y: 88, z: 0 } } }, center: { x: 4, y: 77, z: 6 }, ctl: {}, session: {}, deadline: 150_000 }
  const cover = { blind: () => true, closedBore: async () => {
    bores++
    st.supplyNeeded = true
    return { moved: 5, dug: 10, down: 0, why: 'BASTION_SEARCH_SUPPLY: preserve iron_pickaxe reserve' }
  } }
  const ctx = cjsContext({ bx, gameClock: { now: () => 1000 }, goldWorn: () => false, bruteDefense: async () => false,
    survey() {}, log() {}, probeTarget: () => ({ x: 8, z: 8 }), require: (p: string) => p.endsWith('nether-cover') ? cover : { lowPicks: () => 1, lowUses: () => 131 } })
  const turn = await runInNewContext(src + '\nsealedSurvey(bx)', ctx)
  assert.equal(bores, 1)
  assert.equal(turn, 'stop')
})

test('W130/s5: supply a worn pick before the next blind bore seals the workbench space', async t => {
  const src = declSource(require.resolve('../src/bastion/run-loop'), 'sealedSurvey')
  const tunnel = require('../src/tunnel') as typeof import('../src/tunnel')
  const craft = require('../src/actions/craft') as typeof import('../src/actions/craft')
  const bag = { oak_planks: 12, stick: 2, raw_iron: 2, crafting_table: 2, cobbled_deepslate: 65 }
  const picks = [{ name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 108 }]
  const bot = { entity: { position: { x: 99, y: 45, z: 39 } },
    inventory: { items: () => [...Object.entries(bag).map(([name, count]) => ({ name, count })), ...picks] } }
  const st = { supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(), chestSeen: new Map(), looted: new Set() }
  const bx = { st, bot, center: { x: 99, y: 43, z: 48 }, ctl: { aborted: false }, session: { bot }, deadline: 150_000 }
  const calls = []
  t.mock.method(craft, 'craft', async (_session, _ctl, p) => {
    calls.push(p.item)
    if (p.item === 'stick') { bag.oak_planks -= 2; bag.stick += 4 }
    if (p.item === 'stone_pickaxe') {
      bag.stick -= 2 * p.count
      bag.cobbled_deepslate -= 3 * p.count
      for (let i = 0; i < p.count; i++) picks.push({ ...picks[0], durabilityUsed: 0 })
    }
  })
  const cover = { blind: () => true, closedBore: async () => {
    calls.push('bore')
    st.supplyNeeded = true
    return { moved: 1, dug: 6, down: 0 }
  } }
  const ctx = cjsContext({ bx, gameClock: { now: () => 1000 }, goldWorn: () => false, bruteDefense: async () => false,
    survey() {}, log() {}, bastionChestPieAim: () => null, probeTarget: () => ({ x: 92, z: 62 }), require: (p: string) => p.endsWith('nether-cover') ? cover : tunnel })
  await runInNewContext(src + '\nsealedSurvey(bx)', ctx)
  assert.deepEqual(calls, ['stick', 'stone_pickaxe', 'bore'])
  assert.ok(tunnel.lowUses(bot) >= 131)
  assert.ok(bag.stick >= 2, 'two sticks remain for the iron pick')
  st.supplyNeeded = false
  calls.length = 0
  await runInNewContext(src + '\nsealedSurvey(bx)', ctx)
  assert.deepEqual(calls, ['bore'], 'no extra crafting when there is enough durability')
})

async function runMiningLoop(firstProgress: boolean, mode = 'auto') {
  const filename = require.resolve('../src/bastion/bastion')
  const source = declSource(require.resolve('../src/bastion/run-trade'), ...TRADE_STEPS) + '\n' +
    declSource(require.resolve('../src/bastion/run'), 'miningSnapshot') + '\n' +
    declSource(require.resolve('../src/bastion/run-loop'), ...LOOP_STEPS)
  assert.ok(source.includes('async function mineLoop('), 'test executes the actual Bastion mining/trading loop')
  const own = new Set(['23,52,50', '23,53,50'])
  const st = { sealed: true, sealedDone: mode === 'barter', sealedState: { own, dug: 0 }, pitDone: false,
    pred: new Map([['87,35,139', { pos: { x: 87, y: 35, z: 139 } }]]), gold: new Map(),
    noPick: false, blocks: 0, chests: [], towered: 3, barterRetry: '', chestSeen: new Map(), looted: new Set() }
  let mined = 0
  const bx = { st, mode, deadline: 1_200_000, goldPhaseEnd: 1_200_000, barterWalks: 0, minedSinceRetry: false, idle: 0, vantage: 0,
    bot: { health: 20 }, ctl: { aborted: false }, session: {}, p: { exit: false }, keep: 0 }
  const context = { bx,
    // Открытый торг (q10, ND_BARTER_OPEN_SITE) выключен: заглушки модуля open-site.
    stoppedReturn: () => false, OpenSite: { enabled: () => false },
    gameClock: { now: () => 1000 }, BF: { enabled: () => true }, miningCycle: { miningProgress },
    inLava: () => false, eatIfHungry: async () => {}, answerAttack: async () => false,
    bruteDefense: async () => false, done: () => false, spare: () => 0, goldReady: async () => true,
    countOf: () => 0, goldTarget: () => 144, log() {}, survey() {},
    sealedGold: async () => {
      if (++mined > 3) throw new Error('unbounded no-progress mining loop')
      if (firstProgress && mined === 1) { st.sealedState.dug++; own.add('24,52,50') }
    },
    HF: { on: () => false, focus () {}, predAllowed: () => true, chestAllowed: () => true, clusterLeft: () => 0 }, setImmediate,
    process: { env: { ND_GOLD_ROUTE: '0', ND_BASTION_HYP_FOCUS: '0' } }, require: createRequire(filename),
    out: () => ({ mined, retry: st.barterRetry, remaining: st.pred.size }) }
  return await runInNewContext('(async () => {\n' + source + '\n await mineLoop(bx)\n return out() })()', cjsContext(context))
}

test('failed mining returns with mapped gold preserved instead of starving native packets in a retry loop', async () => {
  const result = await runMiningLoop(false)
  assert.equal(result.mined, 1)
  assert.equal(result.remaining, 1, 'no route cannot assert exhaustion')
  assert.match(result.retry, /добыча не продвинулась/)
  assert.equal((await runMiningLoop(false, 'barter')).mined, 0, 'barter cannot silently switch into mining')
})

test('another gold batch is allowed after actual excavation, then bounded when that progress stops', async () => {
  const result = await runMiningLoop(true)
  assert.equal(result.mined, 2)
  assert.equal(result.remaining, 1)
})

test('a partial own tunnel still requires approaching far mapped gold', () => {
  const target = { x: 87, y: 35, z: 139 }
  assert.equal(needsKnownGoldApproach({ x: 23, y: 52, z: 50 }, target, true, false), true)
  assert.equal(needsKnownGoldApproach({ x: 23, y: 52, z: 50 }, target, true, true), true)
  assert.equal(needsKnownGoldApproach({ x: 57, y: 47, z: 118 }, target, true, true), true,
    'Full21 own partial route is still outside the mapped mining area')
  assert.equal(needsKnownGoldApproach({ x: 86, y: 60, z: 138 }, target, true, true), true,
    'being horizontally close does not prove reaching the gold level')
  assert.equal(needsKnownGoldApproach({ x: 86, y: 35, z: 138 }, target, true, true), false)
})

async function routeHandoff(ok: boolean, aborted = false) {
  const { Vec3 }: typeof import('vec3') = require('vec3')
  // Ход по сетке к известному золоту — routeToGold (bastion/run-approach.ts); подход — объект a, состояние вызова — bx.
  const source = declSource(require.resolve('../src/bastion/run-approach'), 'routeToGold')
  assert.ok(source.includes('const rStart = bot.entity.position.floored()'))
  const own = new Set(['24,58,48', '24,59,48'])
  const receipt = { ok, own, steps: 40, dug: 60, at: { x: 24, y: 58, z: 48 }, why: ok ? undefined : 'время вышло' }
  const st: { sealedState?: { own: Set<string>; exposed: boolean } } = {}
  const remembered: string[][] = []
  const bx = { st, bot: { entity: { position: new Vec3(3.5, 69, 4.5) } }, ctl: { aborted }, session: {}, deadline: 720000 }
  const a = { goal: { x: 87, y: 35, z: 139 }, nearG: { x: 87, y: 35, z: 139 }, KG0: [{ x: 87, y: 35, z: 139 }], far1: 100,
    me0: new Vec3(3.5, 69, 4.5), routed: false,
    NR: { enabled: () => true, gridOf: () => ({}), routeTo: async () => receipt } }
  const context = { gameClock: { now: () => 0 },
    log() {}, lavaWatched: async (_bot, _ctl, run) => run(_ctl),
    require: name => {
      if (name.endsWith('/tunnel')) return { rememberOwn: (_session, cells) => remembered.push([...cells]) }
      if (name.endsWith('/sealed')) return { exposure: () => ['24,58,49'] }
      throw new Error(`unexpected dependency ${name}`)
    } }
  const routeToGold = runInNewContext(source + '\nrouteToGold', cjsContext(context))
  await routeToGold(bx, a)
  return { st, remembered, routed: a.routed }
}

test('partial mapped route keeps actual excavated cells for sealed mining without claiming a closed cover', async () => {
  const result = await routeHandoff(false)
  assert.deepEqual([...result.st.sealedState!.own], ['24,58,48', '24,59,48'])
  assert.equal(result.st.sealedState!.exposed, true, 'current native geometry can still expose a completed walk')
  assert.equal(result.routed, false, 'partial cells do not fabricate arrival')
  assert.deepEqual(result.remembered, [['24,58,48', '24,59,48']])
})

test('completed mapped route still checks exposure and aborted route cannot write shared ownership', async () => {
  const completed = await routeHandoff(true)
  assert.equal(completed.routed, true)
  assert.equal(completed.st.sealedState!.exposed, true)
  const cancelled = await routeHandoff(false, true)
  assert.equal(cancelled.st.sealedState, undefined)
  assert.deepEqual(cancelled.remembered, [])
})

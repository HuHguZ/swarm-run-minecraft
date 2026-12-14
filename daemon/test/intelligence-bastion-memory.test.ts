import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { Vec3 } from 'vec3'
import { cjsContext } from './cjs-context'
import { functionSource, declSource } from './source-fixture'

const restoreSource = () => declSource(require.resolve('../src/bastion/run-setup'), 'restoreMemo')
const saveSource = () => declSource(require.resolve('../src/bastion/run'), 'memoSave')
// sealedGold: сундук по пути — шаг sgChest (bastion/sealed-gold/gold.ts), задачи сундуков — chestTargets (sealed-gold/state.ts);
// places — restoreMemo (bastion/run-setup.ts), memoSave — bastion/run.ts.
const chestStepSource = () => functionSource(require.resolve('../src/bastion/sealed-gold'), 'sgChest')
const chestTasksSource = () => declSource(require.resolve('../src/bastion/sealed-gold'), 'chestTargets')
const chest = new Vec3(90, 73, 137)
const chestKey = '90,73,137'

async function chestRead(receipt: unknown, aborted = false) {
  const body = chestStepSource()
  assert.ok(body.includes('.chest) {') && body.includes('takeWorth('))
  const st = { looted: new Set<string>(), skip: new Map<string, number>(), chests: [] }
  const ctl = { aborted }
  const context = { st, ctl, session: {}, t: { chest: true, k: chestKey, pos: chest }, gameClock: { now: () => 1000 },
    routeRetryAt: (ms: number) => 1000 + ms, log() {}, miningCycle: (require('../src/bastion/mining-cycle') as typeof import('../src/bastion/mining-cycle')),
    require: () => ({ takeWorth: async () => {
      if (receipt instanceof Error) throw receipt
      return receipt
    } }) }
  await runInNewContext(body + '\n;(async () => { await sgChest({ st, ctl, session }, { t }) })()', cjsContext(context))
  return st
}

function memoRound(memos: Map<string, unknown>, looted: Set<string>, bot: object, dimension = 'the_nether') {
  // places/память — restoreMemo (bastion/run-setup.ts), запись памяти — memoSave (bastion/run.ts); состояние вызова — bx.
  const restore = restoreSource()
  const save = saveSource()
  const tasks = chestTasksSource()
  assert.ok(restore.includes('const places = ') && save.includes('function memoSave(') && tasks.includes('function chestTargets('))
  const target = new Vec3(87, 35, 139)
  const st = { sealed: true, lootChests: true, pred: new Map([['87,35,139', { pos: target, rank: 0 }]]),
    looted, chestSeen: new Map([[chestKey, { pos: chest }]]), skip: new Map(),
    sealedState: { own: new Set(['90,73,135', '90,74,135']), filled: new Set(), exposed: false, entry: new Vec3(90, 73, 135) } }
  const context = { st, bot, MEMO: memos, p: { x: 87, y: 35, z: 139 }, mode: 'auto',
    session: { journal: { state: {} } }, PLACE: 'бастион (ад)', Vec3,
    worlds: { worldOf: () => dimension }, gameClock: { now: () => 1000, wall: { now: () => 1000 } },
    require: () => ({ coverRecord: () => null }), log() {} }
  const result = runInNewContext('(function () {\n' + restore + '\n' + save +
    '\n' + tasks + '\n const bx = { session, p, bot, st, mode };\n restoreMemo(bx);\n memoSave(bx);\n const chestsT = chestTargets(st)' +
    '\n return { tasks: chestsT, remaining: st.pred.size } })()', cjsContext(context))
  return { st, tasks: result.tasks as unknown[], remaining: result.remaining as number }
}

function fakeBot() {
  return { entity: { position: new Vec3(90.5, 73, 135.5) }, blockAt: () => ({ name: 'air' }) }
}

test('server-read empty chest survives the next Bastion call and is excluded without exhausting gold', async () => {
  const st = await chestRead({ at: { x: chest.x, y: chest.y, z: chest.z }, kind: 'chest', took: {} })
  assert.equal(st.looted.has(chestKey), true)
  const memos = new Map<string, unknown>()
  const bot = fakeBot()
  memoRound(memos, st.looted, bot)
  const next = memoRound(memos, new Set(), bot)
  assert.equal(next.st.looted.has(chestKey), true)
  assert.equal(next.tasks.length, 0, 'actual repeated RPC must not schedule the read chest again')
  assert.equal(next.remaining, 1, 'a read chest does not fabricate exhaustion of mapped gold')
})

test('interrupted, unread, failed and partial chest requests remain available for a later verified read', async () => {
  const good = { at: { x: chest.x, y: chest.y, z: chest.z }, kind: 'chest', took: {} }
  for (const [receipt, aborted] of [[{ ...good, stopped: 'время вышло' }, false],
    [new Error('windowOpen timeout'), false], [good, true],
    [{ ...good, notTaken: { iron_ingot: 'инвентарь полон' } }, false],
    [{ took: {} }, false], [{ ...good, at: { x: 0, y: 0, z: 0 } }, false]] as const) {
    const read = await chestRead(receipt, aborted)
    assert.equal(read.looted.size, 0, 'failed native read must not enter the memo')
    const result = memoRound(new Map(), read.looted, fakeBot())
    assert.equal(result.tasks.length, 1)
  }
})

test('loot memo is scoped to the original connection and dimension', async () => {
  const bot = fakeBot()
  const memos = new Map<string, unknown>()
  memoRound(memos, new Set([chestKey]), bot)
  assert.equal(memoRound(memos, new Set(), fakeBot()).tasks.length, 1, 'new world connection has its own chest contents')
  memoRound(memos, new Set([chestKey]), bot)
  assert.equal(memoRound(memos, new Set(), bot, 'overworld').tasks.length, 1)
})

test('the existing unsealed chest path also leaves failed or partial reads retryable', async () => {
  const body = readFileSync(require.resolve('../src/bastion/take-gold-block'), 'utf8')
  const start = body.indexOf('async function lootChest(')
  const end = body.indexOf('\nasync function unpackGold(', start)
  assert.ok(start >= 0 && end > start)
  const confirmed = { at: { x: chest.x, y: chest.y, z: chest.z }, kind: 'chest', took: {} }
  for (const receipt of [confirmed, { ...confirmed, stopped: 'время вышло' },
    { ...confirmed, notTaken: { iron_ingot: 'инвентарь полон' } }]) {
    const st = { looted: new Set<string>(), skip: new Map<string, number>(), chests: [] }
    // W149-P1: lootChest теперь после лута надевает зол.броню (goldWorn/wearGold/countOf/GOLD_ARMOR/log) —
    // мок даёт их пустыми, блок брони пропускается, тест остаётся о retryability сундука.
    const context = { canReach: () => true, keyOf: () => chestKey, gameClock: { now: () => 1000 },
      goldWorn: () => false, countOf: () => 0, GOLD_ARMOR: [] as string[], wearGold: async () => false, log() {},
      require: name => name.endsWith('/structures')
        ? { takeWorth: async () => receipt, piglinsWatching: () => [] }
        : (require('../src/bastion/mining-cycle') as typeof import('../src/bastion/mining-cycle')) }
    const run = runInNewContext(body.slice(start, end) + '\nlootChest', cjsContext(context))
    const result = await run({ bot: {} }, { aborted: false }, chest, st)
    assert.equal(st.looted.has(chestKey), receipt === confirmed)
    assert.equal(result, receipt === confirmed ? 'looted' : 'partial')
  }
})

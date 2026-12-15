import { campaignTs, campaignSocket, campaignVm } from './campaign-source'
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { cjsContext } from './cjs-context'
import { withClockFixture } from './clock-fixture'
import { campaign } from './campaign-fixture'

test('Крафт уступает спасению после смены обстановки и возобновляется при свободном дыхании', async () => {
  const calls: string[] = []
  const state: any = { health: 20, food: 17, dimension: 'overworld', pos: { x: 67, y: 49, z: 78 },
    inventory: { iron_pickaxe: 1, cobblestone: 12, crafting_table: 1, oak_planks: 4 } }
  const sit = { inWater: false, surface: false, foes: 0, free: 2, picks: [{ name: 'iron_pickaxe', left: 60 }] }
  const c = campaign(state, sit, method => { calls.push(method); return {} }, { onStatus: () => {
    sit.inWater = true
    state.tactics = { state: { inWater: true, waterCeilingBlocked: true } }
  } })
  c.stage('cast')
  await assert.rejects(c.spares(200, { carriedStoneOnly: true }), { strategyInterrupted: true })
  assert.deepEqual(calls, [])
  state.tactics = { active: true, owner: 'Emergency', state: { inWater: true } }
  await assert.rejects(c.craft('stick'), { strategyInterrupted: true })
  assert.deepEqual(calls, [])
  state.tactics = { active: false, state: { inWater: true } }
  assert.equal(await c.craft('stick'), true)
  assert.deepEqual(calls, ['pack', 'craft'])
})

function fixture(receipt: any = {}, preflight = false, health = 12) {
  const calls: string[] = [], recovery: string[] = []
  const state = { health, food: 8, dimension: 'overworld', replanRevision: 0,
    inventory: { stone_sword: 1 }, pos: { x: 104, y: 53, z: 137 } }
  const socket = campaignSocket(method => {
    calls.push(method)
    return { status: 'done', state, events: [], detail: {}, ...(method === 'dig_down' ? receipt : {}) }
  })
  const context = campaignVm(`
    state = testState; sit = { foes: 1, surface: false }; stage = 'MineIron'; restIdleUntil = Infinity;
    if (preflight) state.busy = 'refuge';
    answerThreat = async () => { recovery.push('answerThreat') };
    afterRefuge = async () => { recovery.push('afterRefuge') };
    tunnelAway = async () => { recovery.push('tunnelAway'); return false };
    awaitRefuge = async () => { recovery.push('awaitRefuge'); acceptResult(receipt); return receipt };
    STAGES.push({ name: 'testMining', run: async () => { await act('dig_down', { mode: 'stairs', depth: 24 }); await act('mine', { block: 'iron_ore' }) } });
    module.exports = { executeStrategy, act };`, { socket, wrap: withClockFixture, globals: { testState: state, receipt, preflight, recovery } })
  return { calls, recovery, context, run: () => context.module.exports.executeStrategy({ skill: 'testMining' }, new AbortController().signal) }
}

for (const receipt of [
  { status: 'interrupted', code: 'TACTICAL', by: { type: 'tactical' }, events: [{ type: 'damage' }] },
  { status: 'interrupted', by: { type: 'emergency' }, events: [{ type: 'damage' }] },
  { status: 'done', events: [{ type: 'tactical_released' }, { type: 'damage' }] },
  { status: 'done', state: { health: 12, food: 8, replanRevision: 1, dimension: 'overworld', inventory: {}, pos: { x: 104, y: 53, z: 137 } } }
]) test(`actual campaign yields interrupted mining before legacy recovery: ${JSON.stringify(receipt)}`, async () => {
  const f = fixture(receipt)
  const result = await f.run()
  assert.equal(result.outcome, 'INTERRUPTED')
  assert.deepEqual(f.calls, ['dig_down'])
  assert.deepEqual(f.recovery, [], 'receipt goes back to the graph before the recursive fight/refuge chain')
})

test('a tactical interruption during the preflight refuge wait yields before afterRefuge or mining', async () => {
  const f = fixture({ status: 'interrupted', by: { type: 'emergency' }, state: { health: 12, food: 8, inventory: {}, dimension: 'overworld' } }, true)
  assert.equal((await f.run()).outcome, 'INTERRUPTED')
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.recovery, ['awaitRefuge'])
})

test('Граф продолжает выбранную работу при прежнем здоровье и пересматривает план по отказу тела', async () => {
  const cheap = fixture({ detail: { steps: 1 } }, false, 4)
  assert.equal((await cheap.run()).outcome, 'SUCCESS')
  assert.deepEqual(cheap.calls, ['dig_down', 'mine'])
  const refused = fixture({ detail: { steps: 0, lowHp: true } }, false, 4)
  assert.equal((await refused.run()).outcome, 'FAILURE')
  assert.deepEqual(refused.calls, ['dig_down'])
})

test('ordinary mining still completes and legacy campaign still answers an unhandled damage receipt', async () => {
  const ordinary = fixture()
  assert.equal((await ordinary.run()).outcome, 'SUCCESS')
  assert.deepEqual(ordinary.calls, ['dig_down', 'mine'])
  const legacy = fixture({ status: 'done', events: [{ type: 'damage' }] })
  await legacy.context.module.exports.act('dig_down', {})
  assert.deepEqual(legacy.recovery, ['answerThreat'])
})

for (const only of [null, ['food']]) test(`campaign stage entry leaves recovery to the graph unless stages were explicitly selected: ${only}`, async () => {
  const source = campaignTs()
  const entry = source.indexOf('const attemptedKey = failureKey(')
  assert.ok(entry >= 0)
  const start = source.indexOf('try {', entry) + 'try {'.length
  const end = source.indexOf('} catch (e)', start)
  assert.ok(end > start)
  const calls: string[] = []
  await vm.runInNewContext(`(async () => { ${source.slice(start, end)} })()`, cjsContext({
    only, recoverGuard: async () => { calls.push('recoverGuard') }, s: { run: async () => { calls.push('run') } }
  }))
  assert.deepEqual(calls, only ? ['recoverGuard', 'run'] : ['run'])
})

test('legacy urgent food does not replace a graph step that prepares already carried ingredients', () => {
  const source = campaignTs()
  const start = source.indexOf('const urgent = only && weakAndHungry()')
  const end = source.indexOf('if (!s &&', start)
  assert.ok(start >= 0 && end > start)
  const food = { name: 'food', ready: () => true, defer: () => false }
  const context = { only: null, weakAndHungry: () => true, urgentOk: () => true, need: [food], cooling: () => false,
    selection: { stage: { name: 'PrepareBread' } }, intelligence: { wrap: () => ({ name: 'Recovery_food' }) } }
  assert.equal(vm.runInNewContext(`(() => { ${source.slice(start, end)}; return s.name })()`, cjsContext(context)), 'PrepareBread')
})

test('Кампания отдаёт действующую защиту одному исполнителю и возобновляет выбор после освобождения', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { health: 2, food: 12, inventory: {}, tactics: { owner: 'Tactical', action: 'BlockOff', threatLevel: 3, active: true } }
    sit = { foes: 2, surface: false }
    sense = async () => {}
    act = async m => { testCalls.push(m); return { status: 'done' } }
    respondToThreat = async () => { testCalls.push('answer'); if (!fighting) throw Error('reentrant response') }
    module.exports = { rest, afterRefuge, answerThreat, state }
  `, { globals: { testCalls: calls } }).module.exports
  await ctx.rest()
  await ctx.afterRefuge()
  ctx.state.tactics.threatLevel = 1
  await ctx.answerThreat()
  assert.deepEqual(calls, [])
  ctx.state.tactics.active = false
  await ctx.answerThreat()
  assert.deepEqual(calls, ['answer'])
})

test('При голоде в закрытом укрытии берём еду на месте и переоцениваем доступные источники', async () => {
  const calls: any[] = []
  const ctx = campaignVm(`
    state = { health: 2, food: 14, dimension: 'overworld', inventory: {}, pos: { x: 10, y: 62, z: 8 },
      tactics: { threatLevel: 1, state: { cover: true, heardCloseHostile: true } }, playPolicy: { mode: 'speedrun' } }
    sit = { foes: 0, night: true, surface: false, work: { sealed: true } }
    known.portal = { x: 12, y: 63, z: 9 }
    cook = makeBed = refresh = sense = async () => {}
    act = async (m, p) => {
      testCalls.push({m, p})
      if (m === 'observe') return { status: 'done', detail: { blocks: [
        { name: 'chest', remembered: true, nearest: {x: 8, y: 62, z: 8} },
        { name: 'barrel', nearest: {x: 11, y: 62, z: 8} }] } }
      if (m === 'chest_take') state.inventory.bread = 1
      return { status: 'done' }
    }
    module.exports = { foodRun, state }
  `, { globals: { testCalls: calls } }).module.exports
  await ctx.foodRun()
  assert.deepEqual(calls.map(c => c.m), ['observe', 'chest_take', 'eat'])
  assert.equal(calls[0].p.forage, true)
  assert.equal(calls[1].p.x, 11)
  assert.equal(calls[1].p.stay && calls[1].p.visibleOnly, true)
  assert.ok(calls[1].p.item.split(',').includes('bread'))
})

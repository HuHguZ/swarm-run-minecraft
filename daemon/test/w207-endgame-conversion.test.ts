'use strict'
// Wave 207 offline behavioral simulator for Nether conversion stalls in strategy-bridge.ts:
// 1) w206-l3/slot-4@79..80m: AcquireNetherTools crafts stick + stone_pickaxe directly when backpack already has
//    >=3 stone/blackstone, crafting_table, and oak_planks×3 + stick×1 (no 22-min explore(stem) loop);
// 2) w206-l3/slot-4@80..101m: 2 consecutive dry replenishNetherSupply() failures while still holding a pickaxe
//    temporarily unblock nether_tools_ready for 5 min (while keeping nether_tools_ready=false when 0 pickaxes);
// 3) w206-l3/slot-4@30..67m: 2 consecutive dry FindFortress sweeps with !known.fortress && !known.bastion && !FR
//    return FAILURE on run 2 so StrategicDirector pivots to FindBastions instead of burning 37 min (controls:
//    FR>=1 or known.bastion stay protected from premature FAILURE).
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (state: any, handle: (method: string, params: any) => any, initScript = '') {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    const detail = method === 'situation'
      ? { foes: 0, surface: false, timeOfDay: 14000, pickLeft: state._pickLeft ?? 15, armed: true, work: { sealed: false }, verdict: 'ок' }
      : handle(method, params)
    return detail?.rpcResult || { status: 'done', state, detail: detail || {}, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: testState._pickLeft ?? 15, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${initScript}
    module.exports = {
      calls: testCalls,
      observe: () => intelligence.environment.observe(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0', ND_NE_RECOVER: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W207-1: w206-l3/slot-4@79m AcquireNetherTools crafts stone_pickaxe directly from backpack (3 planks + 1 stick + blackstone + table)', async () => {
  const st: any = ready({
    oak_planks: 3,
    stick: 1,
    blackstone: 10,
    crafting_table: 1,
    iron_pickaxe: 1,
    stone_sword: 1,
    netherrack: 200
  })
  delete st.inventory.stone_pickaxe
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.blaze_rod
  st.dimension = 'the_nether'
  st.pos = { x: 112, y: 54, z: 30 }
  st._pickLeft = 15

  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T12:39:00Z', places: {}, deaths: [] } }
    if (method === 'craft') {
      if (params?.item === 'stick') {
        st.inventory.oak_planks = Math.max(0, (st.inventory.oak_planks || 0) - 2)
        st.inventory.stick = (st.inventory.stick || 0) + 4
      } else if (params?.item === 'stone_pickaxe') {
        st.inventory.stick = Math.max(0, (st.inventory.stick || 0) - 2)
        st.inventory.blackstone = Math.max(0, (st.inventory.blackstone || 0) - 3)
        st.inventory.stone_pickaxe = (st.inventory.stone_pickaxe || 0) + 1
        st._pickLeft = (st._pickLeft || 0) + 131
      }
    }
    return { ok: true }
  })

  const res = await bridge.runStrategy('AcquireNetherTools', 'netherTools', {})
  assert.equal(res.outcome, 'SUCCESS', 'AcquireNetherTools must craft stone_pickaxe directly from backpack materials')
  assert.equal(st.inventory.stone_pickaxe, 2, 'must craft 2 stone pickaxes from 3 planks + 1 stick + 10 blackstone')
  assert.equal(bridge.calls.filter((c: any) => c.method === 'explore').length, 0, 'must NOT waste time exploring for stems when backpack can already craft pickaxes')
})

test('W207-2: w206-l3/slot-4@80m 2x dry AcquireNetherTools defers for 5 min when still holding iron_pickaxe, but NOT when 0 pickaxes', async () => {
  const st: any = ready({ iron_pickaxe: 1, netherrack: 200 })
  delete st.inventory.stone_pickaxe
  delete st.inventory.oak_planks
  delete st.inventory.stick
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.blaze_rod
  st.dimension = 'the_nether'
  st.pos = { x: 120, y: 78, z: 30 }
  st._pickLeft = 0

  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T12:39:30Z', places: {}, deaths: [] } }
    if (method === 'mine') return { rpcResult: { status: 'failed', state: st, detail: {}, events: [], error: 'не вижу stem' } }
    return { ok: true }
  }, `
    replenishNetherSupply = async () => ({ ready: false, interrupted: false, reason: 'дерева в Аду нет' });
  `)

  const r1 = await bridge.runStrategy('AcquireNetherTools', 'netherTools', {})
  assert.equal(r1.outcome, 'FAILURE')
  const o1 = await bridge.observe()
  assert.equal(o1.facts.nether_tools_ready?.value, false, '1st dry failure must NOT defer yet')

  const r2 = await bridge.runStrategy('AcquireNetherTools', 'netherTools', {})
  assert.equal(r2.outcome, 'FAILURE')
  const o2 = await bridge.observe()
  assert.equal(o2.facts.nether_tools_ready?.value, true, '2nd dry failure while holding iron_pickaxe must temporarily unblock nether_tools_ready')

  // Control: if truly 0 pickaxes remain, nether_tools_ready MUST stay false so ReturnHomeForSupply runs!
  delete st.inventory.iron_pickaxe
  const o0 = await bridge.observe()
  assert.equal(o0.facts.nether_tools_ready?.value, false, 'with 0 pickaxes total, nether_tools_ready must stay false')
})

test('W207-3: w206-l3/slot-4@30..67m 2x dry FindFortress without known bastion returns FAILURE to pivot to FindBastions (control: FR>=1 stays SUCCESS)', async () => {
  const st: any = ready({ stone_pickaxe: 3, iron_pickaxe: 1, stone_sword: 1, netherrack: 200 })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.blaze_rod
  st.dimension = 'the_nether'
  st.pos = { x: -85, y: 63, z: -51 }
  st._pickLeft = 300

  const bridge = loadBridge(st, (method) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T12:36:00Z', places: {}, deaths: [] } }
    return { ok: true }
  }, `
    known.fortress = null;
    known.bastion = null;
    known.bastions = [];
    const nStage = STAGES.find(entry => entry.name === 'nether');
    nStage.run = async () => {};
  `)

  const r1 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(r1.outcome, 'SUCCESS', '1st dry FindFortress run still continues')
  const r2 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(r2.outcome, 'FAILURE', '2nd consecutive dry FindFortress with !known.bastion & !FR must return FAILURE to pivot to FindBastions')

  // Control: when holding Fire Resistance (FR>=1), dry FindFortress must NOT fail into FindBastions
  st.potions = { fire_resistance: 2 }
  const r3 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  const r4 = await bridge.runStrategy('FindFortress', 'findFortress', {})
  assert.equal(r3.outcome, 'SUCCESS')
  assert.equal(r4.outcome, 'SUCCESS', 'with FR>=1, FindFortress must stay active and not pivot back to FindBastions')
})

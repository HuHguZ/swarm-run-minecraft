'use strict'
// Wave 199 offline behavioral E2E simulator for:
// 1) w198-l25/slot-4@27..66m (39 min stuck on bastion roof y=88..91 with 0 piglins; traded 17 ingots instantly once down at y=63):
//    relocateForBarter from y>=84 descends via nether_tunnel(y = from.y - 18, matchY: true) with pickaxe,
//    or safe goto(y = from.y - 18, descent: true, maxFallHp: 0) when pickless; control at y=62 keeps horizontal move;
// 2) w198-l25/slot-4@37..55m (18 min pickless with cobblestonex39 + stickx2 + crafting_tablex1 while gold>=8 locked out AcquireNetherTools):
//    PiglinBarter runs tryNetherPickRecovery() before relocating/trading, crafts stone_pickaxe, descends off y=89, and trades;
// 3) w198-l25/slot-1@35..48m & @66..75m (blocked TACTICAL relocate moved=0 fell through into runSeek() on the exact same brute/pit cell):
//    when relocateForBarter after TACTICAL moves <16 bl, PiglinBarter skips runSeek() and returns FAILURE when pickless or seekTacCount>=2;
// 4) w198-l25/slot-1@66..75m (15x goto NO_PATH/ROUTE_BLOCKED + pit foxhole 105 bl from unreachable warpedForest -47,65,-52):
//    stagePearls aborts approach without calling pearls(hunt) far from forest, puts unreachable forest on cooldown (0 goto on retry),
//    and automatically clears cooldown once a pickaxe is obtained and approach succeeds;
// 5) Full StrategicDirector E2E from w198-l25/slot-4@37m through PiglinBarter -> FindFortress -> GetBlazeRods -> LeaveNether (netherPass) -> KillDragon.
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import { createRequire } from 'node:module'
import { StrategicDirector } from '../src/core/strategy'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { emptyWorld, fact, cloneWorld } from '../src/core/world-state'
import type { Environment, ExecutionResult, SkillCommand } from '../src/core/environment'
import { netherPass } from '../src/campaign/nether-progress'
import { ready } from './campaign-seams-fixture'
import { campaignSocket, campaignVm } from './campaign-source'

function loadBridge (state: any, handle: (method: string, params: any) => any, opts: { pickLeft?: number; initScript?: string } = {}) {
  const calls: Array<{ method: string; params: any }> = []
  const daemon = process.env.CAMPAIGN_TEST_ROOT || path.resolve(__dirname, '..')
  const requireDaemon = createRequire(path.join(daemon, 'campaign.js'))
  const socket = campaignSocket((method: string, params: any) => {
    calls.push({ method, params })
    if (method === 'situation') {
      return {
        status: 'done',
        state,
        detail: { foes: 0, surface: false, timeOfDay: 14000, pickLeft: opts.pickLeft ?? 250, armed: true, work: { sealed: false }, verdict: 'ок' },
        events: []
      }
    }
    const detail = handle(method, params) || {}
    return detail.rpcResult || { status: 'done', state, detail, events: [] }
  })
  const ctx = campaignVm(`
    state = testState;
    sit = { foes: 0, surface: false, pickLeft: ${opts.pickLeft ?? 250}, armed: true, work: { sealed: false }, verdict: 'ок' };
    ${opts.initScript || ''}
    module.exports = {
      calls: testCalls,
      known,
      observe: () => intelligence.environment.observe(),
      runPearlsStage: () => stageRun('pearls')(),
      runStrategy: (strategy, skill, params = {}) =>
        intelligence.environment.execute({ strategy, skill, params }, { aborted: false, addEventListener () {}, removeEventListener () {} })
    };
  `, {
    socket,
    log: () => {},
    base: requireDaemon,
    dirname: daemon,
    env: { ND_MAP: '0', ND_NE_RECOVER: '1', ND_BARTER_SEEK: '1' },
    globals: { testState: state, testCalls: calls },
    source: process.env.CAMPAIGN_TEST_SOURCE
  })
  return ctx.module.exports
}

test('W199-1: w198-l25/slot-4 roof y>=84 relocateForBarter descends via matchY tunnel (with pick) or safe descent goto (pickless), while y=62 stays horizontal', async () => {
  // 1a) With pickaxe on bastion roof (105, 91, 2): descends via nether_tunnel(y:73, matchY:true) -> trades 18 ingots
  const stPick: any = ready({ gold_ingot: 18, stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 6, netherrack: 200 })
  delete stPick.inventory.ender_eye
  delete stPick.inventory.ender_pearl
  stPick.armor = { feet: 'golden_boots' }
  stPick.dimension = 'the_nether'
  stPick.pos = { x: 105, y: 91, z: 2 }

  let seekCallA = 0
  const bridgeA = loadBridge(stPick, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:10:00Z', places: { 'бастион (ад)': { x: 53, y: 65, z: 15, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCallA++
      if (seekCallA === 1) return { spent: 0, pearls: 0, stopped: 'пиглинов не нашёл' }
      stPick.inventory.gold_ingot = 0
      stPick.inventory.ender_pearl = 6
      return { spent: 18, pearls: 6, stopped: 'золото кончилось' }
    }
    if (method === 'nether_tunnel') {
      stPick.pos = { x: params.x, y: params.y ?? stPick.pos.y, z: params.z }
      return { reached: true }
    }
    return {}
  }, {
    initScript: `
      known.bastion = { key: 'бастион (ад)', x: 53, y: 65, z: 15, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridgeA.observe()
  const resA = await bridgeA.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(resA.outcome, 'SUCCESS', `roof descent + barter must succeed; got ${JSON.stringify(resA)}`)
  const tunnelA = bridgeA.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(tunnelA, 'must call nether_tunnel to descend off y=91 roof')
  assert.equal(tunnelA.params.y, 73, `expected target y=73 (91-18), got ${tunnelA.params.y}`)
  assert.equal(tunnelA.params.matchY, true, 'roof descent tunnel must pass matchY:true so coveredTo actually bores down')
  assert.equal(stPick.inventory.gold_ingot, 0)

  // 1b) Pickless with 0 craftable materials on roof (107, 89, -1): goto uses descent:true, maxFallHp:0, y=71
  const stNoPick: any = ready({ gold_ingot: 18, iron_sword: 1, cooked_mutton: 6, netherrack: 200 })
  delete stNoPick.inventory.ender_eye
  delete stNoPick.inventory.ender_pearl
  delete stNoPick.inventory.stone_pickaxe
  delete stNoPick.inventory.iron_pickaxe
  delete stNoPick.inventory.cobblestone
  delete stNoPick.inventory.crafting_table
  stNoPick.armor = { feet: 'golden_boots' }
  stNoPick.dimension = 'the_nether'
  stNoPick.pos = { x: 107, y: 89, z: -1 }

  const bridgeB = loadBridge(stNoPick, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:12:00Z', places: { 'бастион (ад)': { x: 53, y: 65, z: 15, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') return { spent: 0, pearls: 0, stopped: 'пиглинов не нашёл' }
    if (method === 'goto') {
      stNoPick.pos = { x: params.x, y: params.y ?? 71, z: params.z }
      return { ok: true }
    }
    return {}
  }, {
    pickLeft: 0,
    initScript: `
      known.bastion = { key: 'бастион (ад)', x: 53, y: 65, z: 15, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridgeB.observe()
  await bridgeB.runStrategy('PiglinBarter', 'piglinBarter', {})
  const gotoB = bridgeB.calls.find((c: any) => c.method === 'goto')
  assert.ok(gotoB, 'pickless roof relocate must fall back to safe descent goto')
  assert.equal(gotoB.params.descent, true, 'pickless roof y=89 must enable descent:true')
  assert.equal(gotoB.params.maxFallHp, 0, 'pickless roof descent must keep maxFallHp:0')
  assert.equal(gotoB.params.y, 71, `expected goto target y=71 (89-18), got ${gotoB.params.y}`)

  // 1c) Control: at normal y=62, tunnel stays horizontal (no matchY:true, no y override)
  const stMid: any = ready({ gold_ingot: 18, stone_pickaxe: 2, iron_sword: 1, netherrack: 200 })
  delete stMid.inventory.ender_eye
  delete stMid.inventory.ender_pearl
  stMid.armor = { feet: 'golden_boots' }
  stMid.dimension = 'the_nether'
  stMid.pos = { x: 90, y: 62, z: 15 }

  const bridgeC = loadBridge(stMid, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:12:00Z', places: { 'бастион (ад)': { x: 53, y: 65, z: 15, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'pearls' && params?.mode === 'seek') return { spent: 0, pearls: 0, stopped: 'пиглинов не нашёл' }
    if (method === 'nether_tunnel') {
      stMid.pos = { x: params.x, y: 62, z: params.z }
      return { reached: true }
    }
    return {}
  }, {
    initScript: `
      known.bastion = { key: 'бастион (ад)', x: 53, y: 65, z: 15, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridgeC.observe()
  await bridgeC.runStrategy('PiglinBarter', 'piglinBarter', {})
  const tunnelC = bridgeC.calls.find((c: any) => c.method === 'nether_tunnel')
  assert.ok(tunnelC, 'control y=62 must still call nether_tunnel')
  assert.equal(tunnelC.params.matchY, undefined, 'control y=62 must NOT force matchY descent')
  assert.equal(tunnelC.params.y, undefined, 'control y=62 must NOT force y override')
})

test('W199-2: w198-l25/slot-4@37m PiglinBarter recovers stone_pickaxe from carried cobble+sticks+table when gold>=8 locks out AcquireNetherTools', async () => {
  const st: any = ready({
    gold_ingot: 18,
    cobblestone: 39,
    blackstone: 27,
    stick: 2,
    oak_planks: 2,
    crafting_table: 1,
    iron_sword: 1,
    cooked_mutton: 6,
    netherrack: 300
  })
  delete st.inventory.ender_eye
  delete st.inventory.ender_pearl
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: 105, y: 89, z: 0 }

  let seekCalls = 0
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:11:00Z', places: { 'бастион (ад)': { x: 53, y: 65, z: 15, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'craft' && params?.item === 'stone_pickaxe') {
      st.inventory.stone_pickaxe = (st.inventory.stone_pickaxe || 0) + (params.count || 1)
      st.inventory.cobblestone = Math.max(0, (st.inventory.cobblestone || 0) - 3)
      st.inventory.stick = Math.max(0, (st.inventory.stick || 0) - 2)
      return { ok: true }
    }
    if (method === 'craft' && params?.item === 'stick') {
      st.inventory.stick = (st.inventory.stick || 0) + (params.count || 4)
      st.inventory.oak_planks = Math.max(0, (st.inventory.oak_planks || 0) - 2)
      return { ok: true }
    }
    if (method === 'nether_tunnel') {
      st.pos = { x: params.x, y: params.y ?? 71, z: params.z }
      return { reached: true }
    }
    if (method === 'pearls' && params?.mode === 'seek') {
      seekCalls++
      if (seekCalls === 1) return { spent: 0, pearls: 0, stopped: 'пиглинов не нашёл' }
      st.inventory.gold_ingot = 0
      st.inventory.ender_pearl = 5
      return { spent: 18, pearls: 5, stopped: 'золото кончилось' }
    }
    return {}
  }, {
    pickLeft: 0,
    initScript: `
      known.bastion = { key: 'бастион (ад)', x: 53, y: 65, z: 15, dimension: 'the_nether' };
      known.bastions = [known.bastion];
    `
  })

  await bridge.observe()
  const res = await bridge.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(res.outcome, 'SUCCESS', `PiglinBarter must craft stone_pickaxe, descend, and trade; got ${JSON.stringify(res)}`)
  const craftedPick = bridge.calls.some((c: any) => c.method === 'craft' && c.params?.item === 'stone_pickaxe')
  assert.equal(craftedPick, true, `must craft stone_pickaxe inside PiglinBarter when pickless with cobble+sticks+table; calls=${bridge.calls.map((c: any) => c.method).join(',')}`)
  const dugTunnel = bridge.calls.some((c: any) => c.method === 'nether_tunnel' && c.params?.matchY === true)
  assert.equal(dugTunnel, true, 'after crafting stone_pickaxe on y=89 roof, must descend via matchY nether_tunnel')
  assert.equal(st.inventory.gold_ingot, 0)
  assert.equal(st.inventory.ender_pearl, 5)
})

test('W199-3: w198-l25/slot-1 blocked TACTICAL relocation (moved=0) skips redundant runSeek() when pickless or seekTacCount>=2', async () => {
  // 3a) Pickless pit after 1 TACTICAL seek (s1@66..75m): relocate moves 0 -> returns FAILURE with 0 seek calls on retry!
  const stPit: any = ready({ gold_ingot: 35, iron_sword: 1, netherrack: 100 })
  delete stPit.inventory.ender_eye
  delete stPit.inventory.ender_pearl
  delete stPit.inventory.stone_pickaxe
  delete stPit.inventory.iron_pickaxe
  delete stPit.inventory.cobblestone
  delete stPit.inventory.crafting_table
  stPit.armor = { feet: 'golden_boots' }
  stPit.dimension = 'the_nether'
  stPit.pos = { x: -97, y: 56, z: 44 }

  const bridgePit = loadBridge(stPit, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:15:00Z', places: { 'бастион (ад)': { x: -94, y: 66, z: 4, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'goto') return { rpcResult: { status: 'failed', code: 'NO_PATH', state: stPit, error: 'No path to the goal!', detail: {}, events: [] } }
    if (method === 'pearls' && params?.mode === 'seek') {
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', state: stPit, detail: { spent: 0, pearls: 0, stopped: 'tactical' }, by: { type: 'tactical' }, events: [{ type: 'tactical' }] } }
    }
    return {}
  }, {
    pickLeft: 0,
    initScript: `
      known.bastion = { key: 'бастион (ад)', x: -94, y: 66, z: 4, dimension: 'the_nether' };
      known.bastions = [known.bastion];
      seekTacCount = 1;
      seekTacPos = { x: -97, y: 56, z: 44 };
    `
  })

  await bridgePit.observe()
  const rPit = await bridgePit.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(rPit.outcome, 'FAILURE', `pickless blocked relocate after TACTICAL must fail fast; got ${JSON.stringify(rPit)}`)
  assert.equal(
    bridgePit.calls.filter((c: any) => c.method === 'pearls' && c.params?.mode === 'seek').length,
    0,
    'must NOT call pearls(seek) again on the exact same blocked pickless pit cell'
  )

  // 3b) With pickaxe after 2x TACTICAL on brute cell (s1@35..48m): relocate moves 0 -> returns FAILURE with 0 seek calls!
  const stBrute: any = ready({ gold_ingot: 36, stone_pickaxe: 2, iron_sword: 1, netherrack: 200 })
  delete stBrute.inventory.ender_eye
  delete stBrute.inventory.ender_pearl
  stBrute.armor = { feet: 'golden_boots' }
  stBrute.dimension = 'the_nether'
  stBrute.pos = { x: -100, y: 63, z: 22 }

  const bridgeBrute = loadBridge(stBrute, (method, params) => {
    if (method === 'recall') return { state: { updatedAt: '2026-12-14T08:11:00Z', places: { 'бастион (ад)': { x: -94, y: 66, z: 4, dimension: 'the_nether' } }, deaths: [] } }
    if (method === 'nether_tunnel') return { rpcResult: { status: 'timeout', code: 'TIMEOUT', state: stBrute, detail: { reached: false, stopped: 'timeout' }, events: [] } }
    if (method === 'goto') return { rpcResult: { status: 'timeout', code: 'TIMEOUT', state: stBrute, error: 'brute memory: covered exit requires replan', detail: {}, events: [] } }
    if (method === 'pearls' && params?.mode === 'seek') return { spent: 0, pearls: 0, stopped: 'tactical' }
    return {}
  }, {
    initScript: `
      known.bastion = { key: 'бастион (ад)', x: -94, y: 66, z: 4, dimension: 'the_nether' };
      known.bastions = [known.bastion];
      seekTacCount = 2;
      seekTacPos = { x: -100, y: 63, z: 22 };
    `
  })

  await bridgeBrute.observe()
  const rBrute = await bridgeBrute.runStrategy('PiglinBarter', 'piglinBarter', {})
  assert.equal(rBrute.outcome, 'FAILURE', `seekTacCount>=2 with blocked relocate must return FAILURE; got ${JSON.stringify(rBrute)}`)
  assert.equal(
    bridgeBrute.calls.filter((c: any) => c.method === 'pearls' && c.params?.mode === 'seek').length,
    0,
    'must NOT fall through into pearls(seek) on a brute-locked cell after 2x TACTICAL + 0-bl relocate'
  )
})

test('W199-4: w198-l25/slot-1@66..75m stagePearls stops unreachable warpedForest NO_PATH/foxhole pit loop and recovers once pickaxe unlocks approach', async () => {
  const st: any = ready({ ender_pearl: 4, iron_sword: 1, blackstone: 90, netherrack: 50 })
  delete st.inventory.ender_eye
  delete st.inventory.stone_pickaxe
  delete st.inventory.iron_pickaxe
  st.armor = { feet: 'golden_boots' }
  st.dimension = 'the_nether'
  st.pos = { x: -82, y: 44, z: 45 }

  let allowReachForest = false
  const bridge = loadBridge(st, (method, params) => {
    if (method === 'recall') {
      return {
        state: {
          updatedAt: '2026-12-14T08:16:00Z',
          places: {
            'портал': { x: -241, y: 66, z: -384, dimension: 'overworld' },
            'портал (ад)': { x: -35, y: 65, z: -55, dimension: 'the_nether' },
            'искажённый лес (ад)': { x: -47, y: 65, z: -52, dimension: 'the_nether', note: 'отсюда видел 3 эндерменов' }
          },
          deaths: []
        }
      }
    }
    if (method === 'perceive') return { entities: [] }
    if (method === 'goto' || method === 'nether_tunnel') {
      if (allowReachForest) {
        st.pos = { x: -47, y: 65, z: -52 }
        return { ok: true, reached: true }
      }
      return { rpcResult: { status: 'failed', code: 'NO_PATH', state: st, error: 'No path to the goal!', detail: {}, events: [] } }
    }
    if (method === 'pearls' && params?.mode !== 'seek') {
      st.inventory.ender_pearl = (st.inventory.ender_pearl || 0) + 8
      return { prepared: true, seenEndermen: 4, kills: 4, pearls: 8 }
    }
    return {}
  }, {
    pickLeft: 0,
    initScript: `
      known.portal = { x: -241, y: 66, z: -384, dimension: 'overworld' };
      known.netherPortal = { x: -35, y: 65, z: -55, dimension: 'the_nether' };
      known.warpedForest = { x: -47, y: 65, z: -52, note: 'отсюда видел 3 эндерменов' };
    `
  })

  await bridge.observe()

  // Turn 1: pickless in blackstone pit 105 bl from warpedForest -> fails approach, MUST NOT run pearls(hunt) in the pit!
  await assert.rejects(() => bridge.runPearlsStage(), /не дошёл до искажённого леса/)
  assert.equal(
    bridge.calls.filter((c: any) => c.method === 'pearls' && c.params?.mode !== 'seek').length,
    0,
    'must NEVER dig a foxhole 105 bl away from warpedForest inside a blocked pit'
  )
  assert.equal(
    bridge.calls.filter((c: any) => c.method === 'goto' && c.params?.exactY === true).length,
    0,
    'must skip redundant exactY/climb goto when pickless goToward stalled >48 bl away'
  )

  // Turn 2 (still pickless): cooldown active -> fails immediately with ZERO goto calls and ZERO hunt calls!
  const callsBeforeT2 = bridge.calls.length
  await assert.rejects(() => bridge.runPearlsStage(), /недостижим без кирки/)
  const t2Calls = bridge.calls.slice(callsBeforeT2)
  assert.equal(t2Calls.filter((c: any) => c.method === 'goto').length, 0, 'cooldown must prevent repeated 15x goto NO_PATH spin')
  assert.equal(t2Calls.filter((c: any) => c.method === 'pearls').length, 0, 'cooldown must prevent pit foxhole spin')

  // Control: once bot obtains a pickaxe and can reach (-47,65,-52), cooldown lifts and enderman hunt succeeds!
  st.inventory.stone_pickaxe = 1
  allowReachForest = true
  await bridge.observe()
  await bridge.runPearlsStage()
  assert.equal(
    bridge.calls.filter((c: any) => c.method === 'pearls' && c.params?.mode !== 'seek').length,
    1,
    'obtaining a pickaxe must lift unreachable-forest cooldown and run enderman hunt at the forest'
  )
  assert.ok(st.inventory.ender_pearl >= 12)
})

test('W199-5: StrategicDirector E2E from w198-l25/slot-4@37m (pickless roof + 18 gold) completes PiglinBarter -> FindFortress -> GetBlazeRods -> LeaveNether (netherPass) -> KillDragon', async () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 105, y: 89, z: 0 }
  s.health = 20
  s.hunger = 17
  s.tod = 14000
  s.facts.tod = fact(14000, 'observed', 0)
  s.facts.night = fact(false, 'observed', 0)
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: 0, y: 65, z: 0 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: 8, y: 65, z: 2 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(false, 'observed', 0)
  s.facts.nether_pick_swings = fact(0, 'observed', 0)
  s.facts.bastion = fact(true, 'observed', 0)
  s.facts.bastion_position = fact({ x: 53, y: 65, z: 15 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.endermen_seconds_per_pearl = fact(900, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 4, stone_tool: 0, iron: 1, raw_iron: 0, iron_pick: 0, diamond_pick: 0,
    food: 6, food_points: 36, bucket: 2, water: 1, lighter: 2, obsidian: 0,
    beds: 1, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 18, blocks: 300, shield: 1
  }
  s.inventory = {
    gold_ingot: 18, cobblestone: 39, stick: 2, oak_planks: 2, crafting_table: 1,
    iron_sword: 1, cooked_mutton: 6, golden_boots: 1, flint_and_steel: 2, water_bucket: 1,
    white_bed: 1, shield: 1, netherrack: 300
  }

  const cur = cloneWorld(s)
  let now = 0
  let leftNetherOk = false
  const history: string[] = []
  const env: Environment = {
    observe: async () => cloneWorld(cur),
    now: () => now,
    sleep: async (ms: number) => { now += ms },
    cancel: async () => {},
    execute: async (cmd: SkillCommand): Promise<ExecutionResult> => {
      history.push(cmd.strategy)
      now += 15000
      if (cmd.strategy === 'AcquireNetherTools') {
        cur.resources.stone_tool = 2
        cur.inventory.stone_pickaxe = 2
        cur.facts.nether_tools_ready = fact(true, 'observed', now)
        cur.facts.nether_pick_swings = fact(262, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'PiglinBarter') {
        // Simulates W199: pick recovery + descent from y=89 to y=63 + 18-ingot trade
        cur.resources.stone_tool = 2
        cur.inventory.stone_pickaxe = 2
        cur.facts.nether_tools_ready = fact(true, 'observed', now)
        cur.facts.nether_pick_swings = fact(262, 'observed', now)
        cur.position = { x: 80, y: 63, z: 12 }
        cur.resources.gold = 0
        cur.inventory.gold_ingot = 0
        cur.resources.pearls = 12
        cur.inventory.ender_pearl = 12
        cur.facts.fire_resistance_count = fact(2, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'FindFortress') {
        cur.facts.fortress = fact(true, 'observed', now)
        cur.facts.fortress_position = fact({ x: 200, y: 65, z: -120 }, 'observed', now)
        cur.facts.spawner = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'GetBlazeRods') {
        cur.resources.rods = 7
        cur.inventory.blaze_rod = 7
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'BastionBarter' || cmd.strategy === 'HuntEndermen') {
        cur.resources.pearls = 14
        cur.inventory.ender_pearl = 14
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'CraftEyes') {
        cur.resources.eyes = 14
        cur.inventory.ender_eye = 14
        cur.resources.pearls = 0
        cur.inventory.ender_pearl = 0
        cur.resources.rods = 0
        cur.inventory.blaze_rod = 0
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'LeaveNether') {
        cur.dimension = 'overworld'
        cur.position = { x: 0, y: 65, z: 0 }
        leftNetherOk = netherPass({ dimension: cur.dimension, health: cur.health, deaths: 0, inventory: cur.inventory, eyesNeed: 12 })
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'PrepareEnd') {
        cur.facts.end_ready = fact(true, 'observed', now)
        cur.resources.beds = 5
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'FindStronghold') {
        cur.facts.stronghold = fact(true, 'observed', now)
        cur.facts.end_portal = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'EnterEnd') {
        cur.dimension = 'the_end'
        return { outcome: 'SUCCESS', events: [] }
      }
      if (cmd.strategy === 'KillDragon') {
        cur.facts.dragon_dead = fact(true, 'observed', now)
        return { outcome: 'SUCCESS', events: [] }
      }
      return { outcome: 'SUCCESS', events: [] }
    }
  }

  const director = new StrategicDirector(speedrunRegistry({ eyes: 12, beds: 4, endPrepPrice: true }), env, { goal: dragonGoal })
  let stopped: string | undefined
  for (let i = 0; i < 35; i++) {
    const step = await director.tick()
    stopped = step.stopped
    if (stopped) break
  }
  assert.equal(stopped, 'goal', `E2E must kill dragon; stopped=${stopped} history=${history.join('->')}`)
  assert.ok(['PiglinBarter', 'AcquireNetherTools'].includes(history[0]), `must start with PiglinBarter or AcquireNetherTools carrying 18 gold; got ${history[0]}`)
  assert.ok(history.includes('PiglinBarter'), `must execute PiglinBarter carrying 18 gold; history=${history.join('->')}`)
  assert.ok(history.includes('LeaveNether'), 'must leave Nether after PiglinBarter + FindFortress + GetBlazeRods + CraftEyes')
  assert.equal(leftNetherOk, true, 'must pass honest netherPass on LeaveNether')
})

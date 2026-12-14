'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { campaignVm } from './campaign-source'
import * as build from '../src/build'

// ============================================================================
// W175-1 (w174-l3 s4@81..126m WATCHDOG:food at (263,7,-61) with hp=1, food=14,
//   0 pickaxes, 1 plank, cobblestone x97):
//   A) rest() & loopIdle() pass allowLowHp:true on bare-hand side breakout and
//      climb upward via tunnel(up, allowLowHp:true, hand:true) when calm!
//   B) build.digUp(..., { hand: true }) allows breaking overhead stone
//      (hardness=1.5) by hand while still refusing obsidian (hardness=50)
//      and refusing stone when hand=false!
// ============================================================================

test('W175-1: calm hp=1 bare-hand underground breakout passes allowLowHp and climbs up by hand (no WATCHDOG)', async () => {
  // Subcase A1: rest() at y=7 with hp=1, 0 pickaxes, 0 food, calm (foes=0, threat=0), cobble x97
  const restActs: Array<{ m: string; p: any }> = []
  const restCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 14, pos: { x: 263, y: 7, z: -61 },
      inventory: { jungle_planks: 1, stick: 1, cobblestone: 97, netherrack: 440, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: false, inWater: false, buried: false, foes: 0, work: { sealed: true, walls: 4 } };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    setRestIdleUntil = () => {};
    act = async (method, params = {}) => {
      onAct(method, params);
      if (method === 'tunnel' && params.direction === 'up' && params.hand && params.allowLowHp) {
        state.pos.y += 16;
        if (state.pos.y >= 60) sit.surface = true;
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest, state };
  `, { globals: { onAct: (m: string, p: any) => restActs.push({ m, p }) } })

  await restCtx.module.exports.rest(16)
  const sideTunnel = restActs.find(a => a.m === 'tunnel' && a.p.direction === 'north')
  assert.ok(sideTunnel && sideTunnel.p.allowLowHp === true, `side breakout must pass allowLowHp:true; got ${JSON.stringify(sideTunnel)}`)
  const upTunnels = restActs.filter(a => a.m === 'tunnel' && a.p.direction === 'up' && a.p.hand === true && a.p.allowLowHp === true)
  assert.ok(upTunnels.length >= 1, `must climb via tunnel(up, hand:true, allowLowHp:true); acts=${JSON.stringify(restActs)}`)
  assert.ok(restCtx.module.exports.state.pos.y >= 23, `must make vertical progress above y=7; y=${restCtx.module.exports.state.pos.y}`)

  // Subcase A2: loopIdle() when recentlyStalled at y=7 with hp=1, 0 pickaxes, 0 food
  const idleActs: Array<{ m: string; p: any }> = []
  const idleCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 14, pos: { x: 263, y: 7, z: -61 },
      inventory: { jungle_planks: 1, stick: 1, cobblestone: 97 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: false, night: false, dusk: false, inWater: false, foes: 0, work: { sealed: false, walls: 2 } };
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    readMemory = async () => {};
    toSurface = async () => false;
    walkAway = async () => ({ status: 'done', detail: {} });
    act = async (method, params = {}) => {
      onAct(method, params);
      if (method === 'tunnel' && params.direction === 'up' && params.hand && params.allowLowHp) {
        state.pos.y += 16;
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { loopIdle, state };
  `, {
    env: { ND_OW_PAUSE_CAUSE: '1' },
    globals: { onAct: (m: string, p: any) => idleActs.push({ m, p }) }
  })

  const fails = new Map<string, any>([['food', { owPause: true, until: Date.now() + 60000, views: 0 }]])
  const loopObj: any = {
    fails, failureKey: (n: string) => n, cooling: () => true, resetPauses: () => {},
    lastProgressAt: 0, surfaceStallAt: { x: 263, y: 7, z: -61, t: Date.now() }
  }
  await idleCtx.module.exports.loopIdle(loopObj, [{ name: 'food', ready: () => true, defer: () => false }], Date.now())
  const idleUp = idleActs.find(a => a.m === 'tunnel' && a.p.direction === 'up' && a.p.hand === true && a.p.allowLowHp === true)
  assert.ok(idleUp, `loopIdle must break stone shaft with tunnel(up, hand:true, allowLowHp:true); acts=${JSON.stringify(idleActs)}`)
  assert.ok(idleCtx.module.exports.state.pos.y >= 23)
  assert.equal(loopObj.surfaceStallAt, null, 'surfaceStallAt must clear after vertical progress')

  // Subcase B: real build.digUp() with hand=true vs hand=false on real 1.21.11 stone & obsidian mcData
  const mcData = require('minecraft-data')('1.21.11')
  const makeDigBot = (ceilName: string) => {
    const dug: string[] = []
    const pos = new Vec3(0, 7, 0)
    const def = mcData.blocksByName[ceilName]
    const bot: any = {
      entity: { position: pos.clone(), onGround: true },
      game: { dimension: 'overworld' },
      health: 1,
      heldItem: null,
      inventory: { items: () => [] },
      blockAt: (p: Vec3) => {
        if (p.equals(new Vec3(0, 9, 0))) return { type: def.id, name: ceilName, boundingBox: 'block', hardness: def.hardness, diggable: true, position: p.clone(), harvestTools: def.harvestTools }
        return { type: 0, name: 'air', boundingBox: 'empty', hardness: 0, diggable: false, position: p.clone() }
      },
      equip: async () => {},
      dig: async (b: any) => { dug.push(b.name) }
    }
    return { bot, dug }
  }

  const noHandStone = makeDigBot('stone')
  const rNoHand = await build.digUp(noHandStone.bot, { aborted: false }, { blocks: 1, mcData, tower: false, hand: false })
  assert.equal(rNoHand.dug, 0, 'digUp(hand:false) must still refuse bare-hand stone')
  assert.ok(rNoHand.stopped)

  const withHandStone = makeDigBot('stone')
  const rHand = await build.digUp(withHandStone.bot, { aborted: false }, { blocks: 1, mcData, tower: false, hand: true })
  assert.equal(rHand.dug, 1, `digUp(hand:true) must dig overhead stone; stopped=${rHand.stopped}`)
  assert.deepEqual(withHandStone.dug, ['stone'])

  const withHandObs = makeDigBot('obsidian')
  const rObs = await build.digUp(withHandObs.bot, { aborted: false }, { blocks: 1, mcData, tower: false, hand: true })
  assert.equal(rObs.dug, 0, 'digUp(hand:true) must still refuse obsidian (hardness 50)')
})

// ============================================================================
// W175-2 (w174-l3 s1@12.2m Drowned during mine(coal_ore, radius:32) AFTER 7/7 iron):
//   A) smeltAll(raw_iron, { fetchCoal: true }) with ND_OW_PLANK_FUEL=1 and
//      3 oak_logs + crafting_table skips coal_ore detour and smelts on planks!
//   B) When no plank fuel exists underground (y=21), caps mine(coal_ore) to
//      radius=12 and minY=17 (y-4) instead of jumping off a cliff!
// ============================================================================

test('W175-2: smeltAll skips coal_ore detour when plank fuel suffices and bounds underground coal radius/minY', async () => {
  const runSmelt = async (inventory: Record<string, number>) => {
    const acts: Array<{ m: string; p: any }> = []
    const ctx = campaignVm(`
      state = {
        dimension: 'overworld', health: 20, food: 14, pos: { x: 13, y: 21, z: 5 },
        inventory: invIn, playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
      };
      sit = { surface: false, night: true, inWater: false, foes: 0 };
      died = false;
      strategyInterrupted = false;
      log = () => {};
      refresh = async () => {};
      unclutter = async () => {};
      ensureTable = async () => {};
      mineSeenAll = async () => {};
      craft = async (item, count = 1) => {
        if (/_planks$/.test(item) && (state.inventory.oak_log || 0) > 0) {
          const logsUsed = Math.min(state.inventory.oak_log, Math.ceil(count / 4));
          state.inventory.oak_log -= logsUsed;
          state.inventory[item] = (state.inventory[item] || 0) + logsUsed * 4;
        }
        return true;
      };
      act = async (method, params = {}) => {
        onAct(method, params);
        if (method === 'smelt') {
          const n = Math.min(state.inventory.raw_iron || 0, params.count || 0);
          state.inventory.raw_iron -= n;
          state.inventory.iron_ingot = (state.inventory.iron_ingot || 0) + n;
        }
        return { status: 'done', detail: {} };
      };
      module.exports = { smeltAll, state };
    `, {
      env: { ND_OW_PLANK_FUEL: '1' },
      globals: {
        invIn: { ...inventory },
        onAct: (m: string, p: any) => acts.push({ m, p })
      }
    })
    await ctx.module.exports.smeltAll('raw_iron', 'iron_ingot', { fetchCoal: true, max: 6 })
    return { acts, inv: ctx.module.exports.state.inventory }
  }

  // Case A: 3 oak_logs + crafting_table -> 0 coal_ore mine calls, all 6 raw_iron smelted!
  const withLogs = await runSmelt({ raw_iron: 6, oak_log: 3, crafting_table: 1, furnace: 1, stone_pickaxe: 2 })
  const coalMinesA = withLogs.acts.filter(a => a.m === 'mine' && /coal_ore/.test(String(a.p.block || '')))
  assert.equal(coalMinesA.length, 0, `must NOT mine coal_ore when 3 logs suffice; acts=${JSON.stringify(withLogs.acts)}`)
  assert.equal(withLogs.inv.iron_ingot, 6)

  // Case B: 0 logs underground at y=21 -> coal_ore mine keeps radius=32 (W4-4c) but bounds minY=17 (y-4)!
  const noLogs = await runSmelt({ raw_iron: 6, crafting_table: 1, furnace: 1, stone_pickaxe: 2 })
  const coalMineB = noLogs.acts.find(a => a.m === 'mine' && /coal_ore/.test(String(a.p.block || '')))
  assert.ok(coalMineB, 'must still search local coal_ore when carrying 0 fuel')
  assert.equal(coalMineB.p.radius, 32, `coal_ore radius preserves W4-4c contract (32); got ${coalMineB.p.radius}`)
  assert.equal(coalMineB.p.minY, 17, `underground coal_ore minY must be y-4 (17); got ${coalMineB.p.minY}`)
})

// ============================================================================
// W175-3 (w174-l3 s2@125.5m Phantom after fight pig -> +porkchop x2 at hp=1, food=17):
//   A) foodRun() eats safe raw porkchop immediately after hunt at hp=1, food=17
//      BEFORE cook(), restoring food=20 so regen starts right away!
//   B) rest() at hp=1, food=17 with porkchop skips open cook() and calls eat
//      immediately!
// ============================================================================

test('W175-3: foodRun and rest eat safe raw porkchop immediately at hp=1, food=17 before cooking', async () => {
  // Subcase A: foodRun kills pig at hp=1, food=17 -> eats immediately BEFORE cook()!
  const foodOrder: string[] = []
  const foodCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 17, pos: { x: 147, y: 64, z: 162 },
      inventory: { stone_sword: 1, stone_pickaxe: 2, oak_log: 3, coal: 17, crafting_table: 1 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
    known.portal = null;
    died = false;
    log = () => {};
    refresh = async () => {};
    sense = async () => {};
    unclutter = async () => {};
    toSurface = async () => true;
    nightGuard = async () => {};
    recoverGuard = async () => {};
    makeBed = async () => {};
    cook = async () => { onStep('cook'); };
    act = async (method, params = {}) => {
      onStep(method);
      if (method === 'observe') return { status: 'done', detail: { entities: [{ name: 'pig', dist: 10, pos: { x: 155, y: 63, z: 166 } }], blocks: [] } };
      if (method === 'fight') { state.inventory.porkchop = 2; return { status: 'done', detail: { kills: ['pig'] } }; }
      if (method === 'eat') { state.inventory.porkchop = Math.max(0, (state.inventory.porkchop || 0) - 1); state.food = 20; return { status: 'done', detail: {} }; }
      return { status: 'done', detail: {} };
    };
    module.exports = { foodRun, state };
  `, { globals: { onStep: (s: string) => foodOrder.push(s) } })

  await foodCtx.module.exports.foodRun()
  const fightIdx = foodOrder.indexOf('fight')
  const eatIdx = foodOrder.indexOf('eat', fightIdx)
  const cookAfterFight = foodOrder.indexOf('cook', fightIdx)
  assert.ok(fightIdx >= 0 && eatIdx > fightIdx, `must eat raw porkchop right after fight; order=${JSON.stringify(foodOrder)}`)
  assert.ok(cookAfterFight < 0 || eatIdx < cookAfterFight, `eat must happen BEFORE cook at hp=1, food=17; order=${JSON.stringify(foodOrder)}`)
  assert.equal(foodCtx.module.exports.state.food, 20)

  // Subcase B: rest() at hp=1, food=17 with porkchop x2 skips cook() and eats immediately!
  const restOrder: string[] = []
  const restCtx = campaignVm(`
    state = {
      dimension: 'overworld', health: 1, food: 17, pos: { x: 158, y: 63, z: 167 },
      inventory: { porkchop: 2, stone_sword: 1, stone_pickaxe: 2 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: true, night: false, inWater: false, buried: false, foes: 0 };
    died = false;
    resting = false;
    fighting = false;
    log = () => {};
    sense = async () => {};
    cook = async () => { onStep('cook'); };
    refugeRun = async () => { onStep('refuge'); return { detail: {} }; };
    act = async (method) => {
      onStep(method);
      if (method === 'eat') { state.food = 20; state.health = 16; }
      return { status: 'done', detail: {} };
    };
    module.exports = { rest, state };
  `, { globals: { onStep: (s: string) => restOrder.push(s) } })

  await restCtx.module.exports.rest(16)
  assert.equal(restOrder.includes('cook'), false, `rest() at hp=1, food=17 must skip open cook(); order=${JSON.stringify(restOrder)}`)
  assert.ok(restOrder.includes('eat'), `rest() at hp=1, food=17 must immediately eat safe raw porkchop; order=${JSON.stringify(restOrder)}`)
})

// ============================================================================
// W175-4 (w174-l3 s2 80m mountain water loop on hidden water (41,111,-14)):
//   When explore returns the same unreachable water cell a 2nd time, water
//   stage calls walkAway(60) instead of looping goto(41,111,-14) forever!
// ============================================================================

test('W175-4: water stage leaves mountain peak via walkAway when explore repeats an unreachable water cell', async () => {
  const gotos: any[] = []
  let walks = 0
  let exploreN = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'overworld', health: 20, food: 20, pos: { x: 65, y: 116, z: -26 },
      inventory: { bucket: 1, stone_pickaxe: 2 },
      playPolicy: { mode: 'speedrun' }, tactics: { threatLevel: 0 }
    };
    sit = { surface: true, night: false, dusk: false, inWater: false, foes: 0 };
    known.portal = null;
    died = false;
    strategyInterrupted = false;
    log = () => {};
    sense = async () => {};
    recoverGuard = async () => {};
    nightGuard = async () => {};
    kitWaterHere = async () => false;
    toSurface = async () => true;
    waterSearchDirection = async () => 'south';
    walkAway = async () => { onWalk(); state.inventory.water_bucket = 1; return { status: 'done', detail: {} }; };
    act = async (method, params = {}) => {
      if (method === 'bucket') return { status: 'done', detail: { stopped: 'не вижу источника воды' } };
      if (method === 'explore') {
        onExplore();
        return { status: 'done', detail: { found: true, at: { x: 41, y: 111, z: -14 } } };
      }
      if (method === 'goto') {
        onGoto(params);
        state.pos = { x: 43, y: 115, z: -17 };
        return { status: 'done', detail: {} };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { STAGES };
  `, {
    globals: {
      onGoto: (p: any) => gotos.push(p),
      onWalk: () => { walks++ },
      onExplore: () => { exploreN++ }
    }
  })

  const waterStage = ctx.module.exports.STAGES.find((s: any) => s.name === 'water')
  assert.ok(waterStage)
  await waterStage.run()
  assert.equal(gotos.length, 1, `must goto unreachable (41,111,-14) at most ONCE, not loop; gotos=${gotos.length}`)
  assert.equal(walks, 1, 'must call walkAway(60) when explore repeats the already-failed water cell')
  assert.equal(exploreN, 2)
})

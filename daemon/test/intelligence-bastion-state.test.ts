import { campaignScript, campaignSocket, campaignVm } from './campaign-source'
import { cjsContext } from './cjs-context'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
import { withClockFixture } from './clock-fixture'
import { createCampaignIntelligence } from '../src/campaign/intelligence'
import { fact, type WorldState } from '../src/core/world-state'

function campaignFixture(interrupted = false, conversion = true, goldLeft = 17, endermen = '1') {
  const state = { health: 20, food: 20, dimension: 'the_nether', pos: { x: 87, y: 35, z: 139 },
    armor: { feet: 'golden_boots' }, potions: {} as Record<string, number>, inventory: { stone_pickaxe: 2, iron_pickaxe: 1, cooked_beef: 12,
      crafting_table: 1, oak_planks: 16, stick: 8, cobblestone: 64 } as Record<string, number> }
  const calls: string[] = []
  const trade = { interrupted: null as number | null }
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const socket = campaignSocket((method, params) => {
    calls.push(method)
    requests.push({ method, params })
    if (method === 'pearls' && params.mode === 'seek' && trade.interrupted !== null) {
      state.inventory.gold_ingot = 7
      state.inventory.ender_pearl = 2
      return { status: 'interrupted', code: 'TACTICAL', by: { type: 'tactical' },
        detail: { spent: trade.interrupted, unconfirmedGold: 29 - trade.interrupted }, state, events: [] }
    }
    if (method === 'craft' && params.item === 'gold_ingot' && conversion) {
      state.inventory.gold_ingot = state.inventory.gold_block * 9
      delete state.inventory.gold_block
    }
    const detail = method === 'recall' ? { state: { places: {
      'бастион (ад)': { x: 87, y: 35, z: 139, dimension: 'the_nether', gold: [[87,35,139]] },
      'бастион 2 (ад)': { x: 545, y: 48, z: -99, dimension: 'the_nether', gold: [[545,48,-99]],
        chests: [[550,43,-97]], starts: [{ type: 'hoglin_stable', rotation: 0 }] },
      'выработан: бастион (ад)': { x: 93, y: 39, z: 128, dimension: 'the_nether', note: 'Бартер завершён: золото выработано или два сухих захода подряд' }
    } } } : method === 'bastion'
      ? interrupted ? {} : { goldBlocksDug: 0, ingotsTraded: 0, knownGoldLeft: goldLeft, stopped: 'время вышло' }
      : method === 'situation' ? { surface: false, foes: 0, pickLeft: 512 } : {}
    const cut = method === 'bastion' && interrupted
    return { status: cut ? 'interrupted' : 'done',
      ...(cut ? { code: 'TACTICAL', by: { type: 'tactical' }, error: 'reflex: действие прервано' } : {}), detail, state, events: [] }
  })
  const context = campaignVm(`
    state = fixtureState; sit = { surface: false, foes: 0, pickLeft: 512 };
    recoverGuard = async () => {};
    known.portal = { x: 1, y: 64, z: 1 };
    known.bastions = [{ key: 'бастион (ад)', x: 87, y: 35, z: 139, gold: [[87,35,139]] }];
    module.exports = { run: () => stageRun('bastion')(), next: nextBastion, endermen: () => STAGES.find(s => s.name === 'pearls').needed(),
      execute: skill => executeStrategy({ skill, params: {} }, new AbortController().signal), recall: readMemory,
      observation: intelligenceObservation, nether: () => stageRun('nether')(), fact: graphFact, pearlGoal: eyesWant,
      spent: () => { for (const b of known.bastions) bState(b).spent = true } };
    module.exports.blockSupply = () => { sit.pickLeft = 0; replenishNetherSupply = async () => ({ ready: false, interrupted: false, reason: 'visible wood unavailable' }) };
    module.exports.deferBarter = () => { bState(known.bastions[0]).barterUntil = gameClock.now() + 60000 };
    module.exports.deferMining = () => { for (const b of known.bastions) deferBastionMining(b) };
    module.exports.active = () => activeBastion();
    module.exports.runStage = loopStage;
  `, { socket, wrap: withClockFixture, globals: { AbortController, fixtureState: state },
    env: { ND_BASTION_HYP_FOCUS: '0', ND_NE_RECOVER: '0', ND_NE_ROUTE: '1', ND_NE_STAY: '1', ND_GOLD_FAST_SAFE: '1', ND_GOLD_ROUTE: '1', ND_ENDERMEN: endermen } }) // прежний путь (J2 сам включает ND_NE_RECOVER)
  return { context, state, calls, requests, trade }
}

test('two dry approaches preserve mapped gold while hunting remains available by price', async () => {
  const { context, calls } = campaignFixture()
  await context.module.exports.run()
  await context.module.exports.run()
  assert.equal(context.module.exports.next()?.key, 'бастион (ад)')
  assert.equal(context.module.exports.endermen(), true)
  assert.equal(calls.includes('remember'), false)
})

test('an unsuccessful tool refill cannot launch real bastion excavation or exhaust mapped gold', async () => {
  const { context, state, requests } = campaignFixture()
  delete state.inventory.oak_planks
  delete state.inventory.crafting_table
  delete state.inventory.iron_pickaxe
  delete state.inventory.stone_pickaxe
  context.module.exports.blockSupply()
  await context.module.exports.run()
  assert.equal(requests.filter(request => request.method === 'bastion').length, 0)
  assert.equal(context.module.exports.next()?.key, 'бастион (ад)')
  assert.equal(requests.some(request => request.method === 'remember'), false)
  state.inventory.gold_ingot = 62
  await context.module.exports.run()
  assert.equal(requests.find(request => request.method === 'bastion')?.params.mode, 'barter')
})

test('stage progress respects graph verification when incidental blocks increase', async () => {
  const { context, state } = campaignFixture()
  const { recall, runStage } = context.module.exports
  await recall()
  async function check (gained: number, progressed?: () => boolean) {
    const loop = { fails: new Map(), failureKey: n => n, failStage () {}, lastProgressAt: -1 }
    await runStage(loop, { name: 'stone', needed: () => true, defer: () => false, progressed,
      run: async () => { state.inventory.cobblestone += gained } }, 1)
    return loop.lastProgressAt !== -1
  }
  assert.equal(await check(64, () => false), false)
  assert.equal(await check(0, () => true), true)
  assert.equal(await check(2), true)
})

test('a failed trade is priced by its producer, leaving the same site available for mining', async t => {
  const saved = process.env
  process.env = { ...saved, ND_NE_RECOVER: '1', ND_USE_NAV: '1', ND_KNOWLEDGE: 'rsg', ND_GRAPH_TOOLS_PRICE: '1' }
  t.after(() => { process.env = saved })
  const { context, state } = campaignFixture()
  const { runStage, recall } = context.module.exports
  await recall()
  state.inventory = { iron_pickaxe: 1, netherrack: 64, cooked_beef: 12, gold_ingot: 2, ender_pearl: 10 }
  const facts: WorldState['facts'] = { bastion: fact(true, 'observed', 0), bastions_exhausted: fact(false, 'observed', 0),
    bastion_position: fact(state.pos, 'observed', 0), nether_pick_swings: fact(250, 'observed', 0),
    nether_tools_ready: fact(false, 'observed', 0), barter_trader_seen: fact(true, 'observed', 0),
    barter_setup_seconds: fact(0, 'observed', 0), endermen_allowed: fact(true, 'observed', 0) }
  const graph = createCampaignIntelligence({ eyes: 12, beds: 5, now: () => 0, sleep: async () => {}, record() {},
    observe: async () => ({ state, facts }), call: async () => ({}), execute: async () => ({ outcome: 'FAILURE', events: [] }) })
  const stage = { name: 'bastion', needed: () => true, ready: () => true, defer: () => false, done: () => false, run: async () => {} }
  const loop = { fails: new Map(), failureKey: n => n, failStage: n => loop.fails.set(n, true), lastProgressAt: -1 }
  const select = () => graph.select([stage], s => loop.fails.has(s.name))
  const first = await select()
  assert.equal(first?.strategy?.id, 'PiglinBarter')
  await runStage(loop, first!.stage, 1)
  assert.equal(loop.lastProgressAt, -1)
  assert.equal(loop.fails.size, 0)
  facts.barter_trader_seen = fact(false, 'observed', 1)
  facts.barter_setup_seconds = fact(60, 'observed', 1)
  assert.equal((await select())?.strategy?.id, 'BastionBarter')
  const trade = graph.registry.get('PiglinBarter')!
  const failed = await graph.environment.observe()
  const explored = { ...failed, position: { ...failed.position!, x: failed.position!.x + 23 },
    facts: { ...failed.facts, nether_search_state: fact('new terrain', 'observed', 2), fortress_explored: fact(630, 'observed', 2) } }
  assert.equal(trade.retryCondition!(failed, explored), false)
  assert.equal(trade.progressCondition!(explored, failed), false, 'walking back to the same bastion did not reveal a trader')
  const seen = { ...explored, facts: { ...explored.facts, barter_trader_seen: fact(true, 'observed', 3) } }
  assert.equal(trade.retryCondition!(failed, seen), true)
  assert.equal(trade.progressCondition!(failed, seen), true)
  await runStage(loop, stage, 2)
  assert.equal(loop.fails.get('bastion'), true, 'raw stages still need loop-level recovery')
})

test('an unreachable graph cannot send the body home for rods while factual Bastion pearls are still pending', () => {
  const source = campaignScript()
  const start = source.indexOf("if (!selection && dim() === \"the_nether\"") // выбор шага — campaign/loop/select
  assert.ok(start >= 0)
  const end = source.indexOf('{', start)
  const guard = source.slice(start, end) + '{ result = true }'
  const returnsHome = (pending: boolean) => {
    const context = { selection: null, dim: () => 'the_nether', bastionPearlsPending: () => pending,
      need: [{ name: 'nether' }, { name: 'bastion' }], READY: { nether: () => false }, fightGearWanted: false,
      fightReady: () => false, result: false, gameClock: { now: () => 0 }, homeForGearAfter: -Infinity, homeForGearState: null, netherRetryState: () => "same" }
    vm.runInNewContext(guard, cjsContext(context))
    return context.result
  }
  assert.equal(returnsHome(true), false, 'unfinished mapped Bastions and missing pearls retain their resource phase')
  assert.equal(returnsHome(false), true, 'after actual pearl completion, missing blaze gear can still trigger the return')
})

test('two completed dry mining attempts defer mapped B1 for another known Bastion without claiming exhaustion or skipping carried-gold barter', async () => {
  const { context, state, calls, requests } = campaignFixture()
  await context.module.exports.recall()
  await context.module.exports.run()
  assert.equal(context.module.exports.next().key, 'бастион (ад)', 'one failure retains the same target')
  await context.module.exports.run()
  assert.equal(context.module.exports.next().key, 'бастион 2 (ад)', 'the untouched alternative becomes executable')
  assert.equal(context.module.exports.endermen(), false)
  assert.equal(calls.includes('remember'), false, 'remaining mapped gold is not falsely persisted as spent')
  assert.deepEqual(requests.filter(request => request.method === 'bastion').map(request => request.params.x), [87, 87])
  state.inventory.gold_ingot = 36
  await context.module.exports.observation()
  assert.equal(context.module.exports.next().key, 'бастион (ад)', 'actual carried gold retains the nearby protected trader priority')
})

test('W130/s5: a tactical interruption returns control after recording confirmed handoffs exactly once', async () => {
  for (const spent of [29, 0]) {
    const { context, state, trade } = campaignFixture()
    trade.interrupted = spent
    state.inventory.gold_ingot = 36
    vm.runInContext(`
      process.env.ND_BARTER_SEEK = '1';
      process.env.ND_EM_PRICE_RECEIPTS = '1';
      barterZero = 1;
      module.exports.receipts = () => ({ traded: bastionIngotsTraded, empty: barterZero, hunted: pearlTrips.pearls });
    `, context)
    const result = await context.module.exports.execute('piglinBarter')
    assert.equal(result.outcome, 'INTERRUPTED')
    const receipts = context.module.exports.receipts()
    assert.equal(receipts.traded, spent)
    assert.equal(receipts.empty, spent ? 0 : 1)
    assert.equal(receipts.hunted, 0, 'bartered pearls must not change the estimate for hunting')
  }
})

test('a trade interrupted by a brute retains receipts and returns control before another seek', async () => {
  const { context, state } = campaignFixture()
  state.inventory.gold_ingot = 72
  vm.runInContext(`
    process.env.ND_BARTER_SEEK = '1';
    const realAct = act;
    module.exports.seeks = 0;
    module.exports.traded = () => bastionIngotsTraded;
    act = async (method, params) => {
      if (method === 'pearls') {
        if (++module.exports.seeks > 1) throw Error('repeated open barter');
        return { status: 'interrupted', code: 'TACTICAL', by: { type: 'tactical' }, detail: { spent: 9 } };
      }
      return realAct(method, params);
    };
  `, context)
  await assert.rejects(context.module.exports.run(), /STRATEGY_INTERRUPTED/)
  assert.equal(context.module.exports.seeks, 1)
  assert.equal(context.module.exports.traded(), 9)
})

test('with ten pearls the final three ingots at a proven trading site go to the trader before a fresh gold search', async () => {
  const { context, state } = campaignFixture()
  state.inventory.gold_ingot = 3
  state.inventory.ender_pearl = 10
  vm.runInContext(`
    process.env.ND_BASTION_PRICE = '1';
    process.env.ND_BARTER_SEEK = '1';
    setBastionIngotsTraded(87);
    bState(known.bastions[0]).tradedHere = true;
    const original = act;
    module.exports.handoffs = 0;
    act = async (method, p) => {
      if (method === 'bastion' || method === 'nether_tunnel') throw Error('went mining with three unused ingots');
      if (method !== 'pearls') return original(method, p);
      ++module.exports.handoffs;
      fixtureState.inventory.gold_ingot = state.inventory.gold_ingot = 0;
      fixtureState.inventory.ender_pearl = state.inventory.ender_pearl = eyesWant();
      return { status: 'done', detail: { spent: 3 } };
    };
  `, context)
  await context.module.exports.run()
  assert.equal(context.module.exports.handoffs, 1)
})

test('a nearby hoglin sends the trader away from its observed position before the next barter attempt', async () => {
  const { context, state } = campaignFixture()
  state.inventory.gold_ingot = 21
  vm.runInContext(`
    process.env.ND_BARTER_SEEK = '1';
    const realAct = act;
    let seeks = 0;
    goToward = async (target) => { module.exports.escape = target; return true };
    act = async (method, params) => {
      if (method === 'pearls') {
        if (++seeks > 1) state.inventory.ender_pearl = 14;
        return { status: 'done', detail: { stopped: 'hoglin вплотную — не отворачиваюсь',
          threat: { name: 'hoglin', pos: { x: 82, y: 35, z: 139 } } } };
      }
      return realAct(method, params);
    };
  `, context)
  await context.module.exports.run()
  assert.ok(context.module.exports.escape?.x > state.pos.x)
})

test('W24: only a moving or digging tunnel toward predicted gold resets the failure count', async () => {
  for (const [predLeft, dug, moved, failures] of [[8, 6, 0, 0], [8, 0, 3, 0], [8, 5, 2, 2], [0, 6, 3, 2]]) {
    const { context } = campaignFixture()
    vm.runInContext(`
      const b = known.bastions[0];
      bState(b).noGain = 1;
      const realAct = act;
      act = async (method, params) => {
        if (method !== 'bastion') return realAct(method, params);
        state.pos.x += ${moved};
        return { status: 'done', detail: { goldBlocksDug: 0, ingotsTraded: 0, predLeft: ${predLeft}, sealed: { dug: ${dug} } } };
      };
      module.exports.failures = () => bState(b).noGain;
    `, context)
    await context.module.exports.run()
    assert.equal(context.module.exports.failures(), failures, JSON.stringify({ predLeft, dug, moved }))
  }
})

test('W129/s2: breaking eight gold blocks without collecting them does not renew bastion progress', async () => {
  for (const [blocks, spent, retained] of [[0, 0, 0], [3, 0, 3], [0, 72, 8]]) {
    const { context, state } = campaignFixture()
    Object.assign(state.inventory, { gold_ingot: 4, ender_pearl: 6, obsidian: 11 })
    vm.runInContext(`
      const b = known.bastions[0];
      Object.assign(bState(b), { noGain: 1, totalNoGain: 1 });
      bastionGoldDug = 9;
      const realAct = act;
      act = async (method, params) => method === 'bastion' ? { status: 'done', detail: {
        stopped: 'бартер встал: брут рядом', goldBlocksDug: 8, ingotsTraded: ${spent},
        bag: { gold_ingot: 4, gold_block: ${blocks} }, chests: [{ took: { magma_cream: 3 } }],
        sealed: { dug: 30 }, predLeft: 8
      } } : realAct(method, params);
      module.exports.progress = () => ({ blocks: bastionGoldDug, failures: bState(b).noGain });
    `, context)
    await context.module.exports.run()
    const result = context.module.exports.progress()
    assert.equal(result.blocks, 9 + retained)
    assert.equal(result.failures, retained ? 0 : 2)
  }
})

test('a blind chest with a smithing template does not exhaust every gold deposit in the bastion', async () => {
  const { context, calls } = campaignFixture()
  vm.runInContext(`
    process.env.ND_GOLD_FAST_SAFE = '0';
    const b = known.bastions[0];
    delete b.gold;
    const realAct = act;
    act = async (method, params) => method === 'bastion' ? { status: 'done', detail: {
      stopped: 'золото кончилось: видимых блоков больше нет', goldBlocksDug: 0, ingotsTraded: 0,
      chests: [{ took: { netherite_upgrade_smithing_template: 1 } }]
    } } : realAct(method, params);
  `, context)
  await context.module.exports.run()
  assert.equal(context.module.exports.next()?.key, 'бастион (ад)')
  assert.equal(calls.includes('remember'), false)
})

test('a tunnel stopped at a cave mouth does not exhaust an unseen side of a bastion', async () => {
  const { context, calls, state } = campaignFixture()
  state.pos = { x: 108, y: 50, z: 130 }
  vm.runInContext(`
    const b = known.bastions[0];
    delete b.gold; b.y = 49;
    Object.assign(bState(b), { noGain: 1, totalNoGain: 1, dry: 1 });
    const realAct = act;
    act = async (method, params) => {
      if (method === 'bastion') return { status: 'done', detail: { stopped: 'бастион не узнан', goldBlocksDug: 0, ingotsTraded: 0 } };
      if (method === 'nether_tunnel') return { status: 'done', detail: { ok: false, moved: 0, why: 'устье в пещеру (проёмов 7)' } };
      return realAct(method, params);
    };
  `, context)
  await context.module.exports.run()
  await context.module.exports.run()
  assert.equal(calls.includes('remember'), false)
  assert.equal(context.module.exports.next()?.key, 'бастион (ад)')
  assert.ok(calls.includes('dig_down'), 'a visible cave mouth admits the existing covered stair detour')
})

test('a goldless approach at an open cave actually descends before its flanking tunnel', async () => {
  const { context, state } = campaignFixture()
  state.pos = { x: -15, y: 67, z: 51 }
  state.armor.feet = ''
  vm.runInContext(`
    Object.assign(known.bastions[0], { x: 10, y: 79, z: 91, gold: [] });
    module.exports.legs = [];
    const realAct = act;
    act = async (method, params) => {
      if (method === 'nether_tunnel') {
        module.exports.legs.push(method);
        return { status: 'done', detail: { ok: false, moved: 0, why: 'устье в пещеру (проёмов 2)' } };
      }
      if (method === 'dig_down') {
        module.exports.legs.push(params.direction || method);
        if (!params.direction) return { status: 'done', detail: { steps: 0, ledge: { other: 'west' } } };
        state.pos.y -= params.depth;
        return { status: 'done', detail: {} };
      }
      if (method === 'bastion') return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      return realAct(method, params);
    };
  `, context)
  await assert.rejects(context.module.exports.run(), /STRATEGY_INTERRUPTED/)
  assert.deepEqual(Array.from(context.module.exports.legs).slice(0, 4), ['nether_tunnel', 'dig_down', 'west', 'nether_tunnel'])
})

test('a descent above the bastion follows visible footing for the remaining steps only', async () => {
  const { context, state } = campaignFixture()
  state.pos = { x: 26, y: 111, z: 85 }
  state.armor.feet = ''
  vm.runInContext(`
    Object.assign(known.bastions[0], { x: 9, y: 79, z: 91, gold: [] });
    module.exports.legs = [];
    const realAct = act;
    act = async (method, p) => {
      if (method === 'dig_down') {
        module.exports.legs.push([p.direction, p.depth, p.maxFallHp].join('/'));
        if (p.direction === 'north') return { status: 'done', detail: { steps: 3, ledge: { other: 'west' } } };
        return { status: 'done', detail: {} };
      }
      if (method === 'bastion') return { status: 'interrupted', code: 'TACTICAL', detail: {} };
      return realAct(method, p);
    };
  `, context)
  await assert.rejects(context.module.exports.run(), /STRATEGY_INTERRUPTED/)
  assert.deepEqual(Array.from(context.module.exports.legs), ['north/22/0', 'west/19/0'])
})

test('one to three remaining mapped gold blocks cannot be reported exhausted', async () => {
  for (const goldLeft of [1, 2, 3]) {
    const { context, calls } = campaignFixture(false, true, goldLeft)
    await context.module.exports.run()
    await context.module.exports.run()
    assert.equal(context.module.exports.next()?.key, 'бастион (ад)')
    assert.equal(context.module.exports.endermen(), true)
    assert.equal(calls.includes('remember'), false)
  }
})

test('an interrupted Bastion RPC without detail cannot change exhaustion or remember a dry result', async () => {
  const { context, calls } = campaignFixture(true)
  const initial = context.module.exports.next()
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await context.module.exports.execute('bastion')
    assert.equal(result.outcome, 'INTERRUPTED')
    assert.equal(context.module.exports.next().key, initial.key)
  }
  assert.equal(context.module.exports.endermen(), true)
  assert.equal(calls.filter(method => method === 'bastion').length, 3)
  assert.equal(calls.includes('remember'), false)
})

test('a miner hit with five gold blocks responds to the attacker before opening the crafting inventory', async () => {
  const { context } = campaignFixture()
  vm.runInContext(`
    const realAct = act;
    module.exports.responses = [];
    answerThreat = async (cause, source) => module.exports.responses.push({cause, source, fighting});
    act = async (method, params) => {
      if (method !== 'bastion') return realAct(method, params);
      state.health = 12;
      state.inventory.gold_block = 5;
      return { status: 'interrupted', code: 'TACTICAL', detail: { goldBlocksDug: 5 },
        events: [{type: 'damage', cause: 'mob_attack', source: 'piglin'}] };
    };
  `, context)
  await assert.rejects(context.module.exports.run(), /STRATEGY_INTERRUPTED/)
  assert.deepEqual(JSON.parse(JSON.stringify(context.module.exports.responses)), [{ cause: 'mob_attack', source: 'piglin', fighting: true }])
})

test('Nether spares use a carried wooden pick and one visible blackstone before spending more wood', async () => {
  for (const available of [false, true]) {
    const { context, state } = campaignFixture()
    state.inventory = { wooden_pickaxe: 4, stick: 7, oak_planks: 6, cobblestone: 2, crafting_table: 1 }
    vm.runInContext(`
      sit.pickLeft = 228; sense = refresh = async () => {};
      module.exports.mines = []; module.exports.crafts = [];
      act = async (method, p) => {
        if (method !== 'mine') throw Error(method);
        module.exports.mines.push(p); if (${available}) state.inventory.blackstone = 1;
        return { status: ${available ? "'done'" : "'failed'"} };
      };
      craft = async item => {
        module.exports.crafts.push(item);
        if (item !== 'stone_pickaxe') throw Error(item);
        state.inventory.stone_pickaxe = 1; state.inventory.blackstone = state.inventory.cobblestone = 0;
        sit.pickLeft += 131; return true;
      };
      module.exports.checkSpares = () => spares(260);
    `, context)
    await context.module.exports.checkSpares()
    assert.deepEqual(JSON.parse(JSON.stringify(context.module.exports.crafts)), available ? ['stone_pickaxe'] : [])
    assert.equal(context.module.exports.mines[0].fair, true)
    assert.equal(context.module.exports.mines[0].count, 1)
    assert.equal(state.inventory.oak_planks, 6)
  }
})

test('W126/s23: a dropped table at our feet does not trigger a zero-range pillar climb', async () => {
  const { context } = campaignFixture()
  vm.runInContext(`
    module.exports.methods = [];
    refresh = async () => {};
    unclutter = async () => { if (module.exports.methods.length) state.inventory.crafting_table = 1 };
    act = async (method, p) => {
      module.exports.methods.push(method);
      state.inventory.crafting_table = 0;
      return { status: 'done', detail: { tableBack: false, note: 'crafting_table@87,35,139' } };
    };
    module.exports.make = () => craft('wooden_pickaxe');
  `, context)
  assert.equal(await context.module.exports.make(), true)
  assert.deepEqual(Array.from(context.module.exports.methods), ['craft'])
})

test('an interrupted pick craft with the item already in inventory leaves the next supply decision to the observer', async () => {
  const { context } = campaignFixture()
  vm.runInContext(`
    unclutter = async () => {}; ensureTable = async () => true;
    module.exports.methods = [];
    act = async (method, p) => {
      module.exports.methods.push(method);
      state.inventory.wooden_pickaxe = 4;
      return { status: 'interrupted', code: 'TACTICAL', error: 'не прибавилось', detail: { tableBack: false } };
    };
    module.exports.partialCraft = () => craft('wooden_pickaxe');
    module.exports.woodenPicks = () => have('wooden_pickaxe');
  `, context)
  assert.equal(await context.module.exports.partialCraft(), false)
  assert.equal(context.module.exports.woodenPicks(), 4)
  assert.deepEqual(Array.from(context.module.exports.methods), ['craft'])
})

test('the strategic Piglin barter converts carried gold blocks and verifies ingots before handing them over', async () => {
  for (const conversion of [true, false]) {
    const { context, state, calls, requests } = campaignFixture(false, conversion)
    state.inventory.gold_block = 9
    const result = await context.module.exports.execute('piglinBarter')
    assert.equal(result.outcome, conversion ? 'SUCCESS' : 'FAILURE')
    assert.equal(calls.includes('bastion'), conversion)
    if (conversion) {
      assert.equal(state.inventory.gold_ingot, 81)
      assert.ok(calls.indexOf('craft') < calls.indexOf('bastion'))
      const params = requests.find(request => request.method === 'bastion')!.params
      assert.deepEqual([params.x, params.y, params.z], [87, 35, 139])
      assert.equal(params.mode, 'barter')
      assert.equal(params.sealed, true)
    }
  }
})

test('ambiguous persisted dry checkpoints do not exhaust the first or untouched second mapped Bastion', async () => {
  const { context } = campaignFixture()
  await context.module.exports.recall()
  assert.equal(context.module.exports.next().key, 'бастион (ад)')
  assert.equal(context.module.exports.endermen(), false)
})

test('the barter adapter binds to the nearest observed Bastion instead of the first journal place', async () => {
  const { context, state, requests } = campaignFixture()
  await context.module.exports.recall()
  state.pos = { x: 545, y: 48, z: -99 }
  state.inventory.gold_ingot = 36
  await context.module.exports.execute('piglinBarter')
  const params = requests.find(request => request.method === 'bastion')!.params
  assert.deepEqual([params.x, params.y, params.z], [545, 48, -99])
  assert.equal(JSON.stringify(params.knownChests), JSON.stringify([[550,43,-97]]))
  assert.equal(JSON.stringify(params.starts), JSON.stringify([{ type: 'hoglin_stable', rotation: 0 }]))
  assert.equal(params.timeoutSeconds, 540, 'construction gets time inside the existing 600-second director watchdog')
})

test('141 carried ingots continue bounded protected barter at the current Bastion before a distant untouched Bastion', async () => {
  const { context, state, requests } = campaignFixture()
  await context.module.exports.recall()
  state.pos = { x: 102, y: 62, z: 134 }
  state.inventory.gold_ingot = 141
  context.module.exports.deferBarter()
  assert.equal(context.module.exports.next().key, 'бастион (ад)')
  await context.module.exports.run()
  const params = requests.find(request => request.method === 'bastion')!.params
  assert.deepEqual([params.x, params.y, params.z], [87, 35, 139])
  assert.equal(params.mode, 'barter')
  assert.equal(params.timeoutSeconds, 540)
  assert.equal(requests.some(request => request.method === 'remember'), false, 'a dry barter cannot exhaust mapped native gold')
})

test('one fire-resistance potion cannot send the graph or legacy body to rods before pearls and carried gold are settled', async () => {
  const { context, state, calls } = campaignFixture()
  state.potions.fire_resistance = 1
  state.inventory.gold_ingot = 44
  state.inventory.gold_block = 2
  let observation = await context.module.exports.observation()
  assert.equal(observation.facts.blaze_allowed.value, false)
  await context.module.exports.nether()
  assert.equal(calls.includes('fortress'), false)
  assert.equal(calls.includes('blaze'), false)
  context.module.exports.spent()
  observation = await context.module.exports.observation()
  assert.equal(observation.facts.blaze_allowed.value, false, '62 carried ingots still have to be offered to a real trader')
  state.inventory.ender_pearl = context.module.exports.pearlGoal()
  observation = await context.module.exports.observation()
  assert.equal(observation.facts.blaze_allowed.value, true, 'actual pearl goal and FR permit the fortress stage')
})

test('a deferred Bastion no longer holds rods and endermen behind the pearl gate', async () => {
  const { context, state } = campaignFixture()
  state.potions.fire_resistance = 1
  let observation = await context.module.exports.observation()
  assert.equal(observation.facts.bastions_exhausted.value, false)
  context.module.exports.deferMining()
  assert.equal(context.module.exports.active(), null)
  assert.ok(context.module.exports.next(), 'nextBastion still offers a deferred site when nothing else is left')
  observation = await context.module.exports.observation()
  assert.equal(observation.facts.bastions_exhausted.value, true)
  assert.equal(observation.facts.blaze_allowed.value, true)
})

test('fire resistance with nothing left to trade opens rods before the pearl goal; carried gold still trades first', async () => {
  const { context, state } = campaignFixture()
  let observation = await context.module.exports.observation()
  assert.equal(observation.facts.blaze_allowed.value, false, 'active Bastion, nothing to trade, no FR: its gold is the cheaper next step')
  state.potions.fire_resistance = 2
  observation = await context.module.exports.observation()
  assert.equal(observation.facts.blaze_allowed.value, true, 'active Bastion, 0 gold, FR in the bag')
  state.inventory.gold_ingot = 8
  observation = await context.module.exports.observation()
  assert.equal(observation.facts.blaze_allowed.value, false)
})

test('two carried barters without a single ingot exhaust barter and defer the Bastion', async () => {
  const { context, state } = campaignFixture()
  await context.module.exports.recall()
  state.pos = { x: 102, y: 62, z: 134 }
  state.inventory.gold_ingot = 58
  await context.module.exports.run()
  let observation = await context.module.exports.observation()
  assert.equal(observation.facts.barter_exhausted.value, false)
  await context.module.exports.run()
  observation = await context.module.exports.observation()
  assert.equal(observation.facts.barter_exhausted.value, true)
  assert.equal(context.module.exports.active().key, 'бастион 2 (ад)', 'the barren Bastion waits; the next mapped one is still work')
  assert.equal(observation.facts.bastions_exhausted.value, false)
})


test('pearl stage ignores the old flag, incomplete rods and still available mapped gold', () => {
  const { context, state } = campaignFixture(false, true, 17, '0')
  assert.equal(state.inventory.blaze_rod || 0, 0)
  assert.ok(context.module.exports.next())
  assert.equal(context.module.exports.endermen(), true)
})

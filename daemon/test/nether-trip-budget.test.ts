import test from 'node:test'
import assert from 'node:assert/strict'
import '../src/speedrun-defaults'
import { dragonGoal, speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { meanPerIngot } from '../src/core/barter-model'
import { applyEffect, emptyWorld, fact, usefulProgress, type WorldState } from '../src/core/world-state'
import { campaignVm } from './campaign-source'
import { campaign } from './campaign-fixture'

const registry = speedrunRegistry({ eyes: 12 })
function project(state: WorldState, id: string) {
  const effect = registry.get(id)!.expectedEffects
  return applyEffect(state, typeof effect === 'function' ? effect(state) : effect)
}

test('eight ingots cannot fund a full pearl trip or be counted twice at the bastion', () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.resources = { gold: 8, eyes: 2 }
  s.facts = { bastion: fact(true, 'observed', 0), bastion_gold_left: fact(72, 'observed', 0) }
  const trade = project(s, 'PiglinBarter')
  assert.equal(trade.resources.gold, 0)
  assert.equal(trade.resources.pearls, 8 * meanPerIngot('ender_pearl', 0.85))
  assert.equal(trade.facts.fire_resistance_count, undefined)
  const sample = registry.get('PiglinBarter')!.sampleEffects!
  assert.deepEqual(sample(s, () => 0.999).resources, { gold: -8, pearls: 0 })
  assert.deepEqual(sample(s, () => 0).resources, { gold: -5, pearls: 10 })
  const mine = project(trade, 'BastionBarter')
  assert.ok(Math.abs(mine.resources.pearls - 80 * meanPerIngot('ender_pearl', 0.85)) < 1e-8)
  assert.equal(registry.get('BastionBarter')!.successCondition(s, mine), false)
  assert.equal(project(mine, 'HuntEndermen').resources.pearls, 10)
})

test('W121: replace a broken pick at the portal when cheap, but keep direct entry available', async () => {
  const s = emptyWorld()
  s.resources = { stone_tool: 3, iron_pick: 0, raw_iron: 1, food: 10, food_points: 60, wood: 8, blocks: 100, bucket: 1 }
  s.inventory = { stone_pickaxe: 3, raw_iron: 1 }
  s.facts = { portal: fact(true, 'observed', 0), nether_ready: fact(true, 'observed', 0), bastion: fact(true, 'observed', 0) }
  const mine = registry.get('MineBastionIron')!
  const enter = registry.get('EnterNether')!
  assert.ok(enter.preconditions(s))
  assert.deepEqual(plan(registry, s, x => x.facts.bastions_exhausted?.value === true).steps.map(x => x.id),
    ['MineBastionIron', 'EnterNether', 'BastionBarter'])
  const equipped = project(s, mine.id)
  assert.equal(equipped.resources.raw_iron, 0)
  assert.ok(mine.successCondition(s, equipped))
  assert.equal(enter.estimateCost(equipped), enter.estimateCost(s))
  assert.equal(mine.preconditions({ ...s, inventory: {} }), false)
  for (const extra of [{ iron: 2 }, { iron_pick: 1 }, { pearls: 12 }, { gold: 8 }]) {
    assert.equal(mine.preconditions({ ...s, resources: { ...s.resources, ...extra } }), false)
  }
  const c = campaign({ dimension: 'overworld', pos: { x: 63, y: -54, z: -25 }, health: 20, food: 20,
    inventory: { raw_iron: 1, stone_pickaxe: 3 } }, { foes: 0 })
  const calls: boolean[] = []
  c.ironOnly(async portalOnly => { calls.push(portalOnly) })
  await c.executeStrategy({ strategy: mine.id, skill: mine.skill }, new AbortController().signal)
  assert.deepEqual(calls, [true])
})

test('W123: night readiness does not erase the price of an empty food supply at the surface portal', () => {
  const s = emptyWorld()
  s.position = { x: 73, y: 63, z: -36 }
  s.hunger = 13
  s.resources = { stone_tool: 3, iron_pick: 1, food: 0, blocks: 42 }
  s.facts = { portal: fact(true, 'observed', 0), portal_position: fact(s.position, 'observed', 0),
    nether_ready: fact(true, 'observed', 0), night: fact(true, 'observed', 0) }
  const goal = (state: WorldState) => state.dimension === 'the_nether'
  assert.ok(registry.get('EnterNether')!.preconditions(s))
  assert.equal(plan(registry, s, goal).steps[0]?.id, 'FindFood')
  assert.equal(plan(registry, project(s, 'FindFood'), goal).steps[0]?.id, 'EnterNether')
})

test('Nether RPCs leave room for barter and for reporting a fortress discovery to the director', async () => {
  const clock = { t: 100000 }
  const calls: number[] = []
  const state = { dimension: 'the_nether', pos: { x: 8, y: 80, z: 91 }, health: 20, food: 20, inventory: { iron_pickaxe: 1 } }
  const c = campaign(state, { foes: 0, pickLeft: 220 }, (method, p) => {
    if (method === 'bastion' || method === 'fortress') calls.push(p.timeoutSeconds)
    return {}
  }, { clock })
  const run = (skill, strategy) => c.executeStrategy({ skill, strategy }, new AbortController().signal)
  c.bastionOnly(async () => {
    clock.t += 60000
    await c.act('bastion', { timeoutSeconds: 1219 })
  })
  await run('bastion', 'BastionBarter')
  c.netherOnly(async searchOnly => {
    assert.equal(searchOnly, true)
    await c.act('fortress', { timeoutSeconds: 420 })
  })
  await run('findFortress', 'FindFortress')
  await c.act('bastion', { timeoutSeconds: 1219 })
  assert.deepEqual(calls, [655, 355, 1219])
})

test('W120: fresh lava observation after interrupted gold mining takes priority over burrowing', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', pos: { x: 6, y: 31, z: -49 }, health: 20, inventory: { gold_nugget: 21 } };
    sit = { foes: 0 };
    died = false;
    log = () => {};
    sense = async () => { sit.inLava = true };
    act = async name => { calls.push(name); return { status: 'interrupted' } };
    module.exports = { goldFirstStep };
  `, { globals: { calls }, env: { ND_NE_GOLD_FIRST: '1' } })
  await ctx.module.exports.goldFirstStep()
  assert.deepEqual(calls, ['ne_gold_first', 'escape_fire'])
})

test('W103: low HP and no food trigger recovery instead of an empty fortress attempt', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', health: 11, food: 17, inventory: {} };
    sit = { foes: 0 };
    died = false;
    log = () => {};
    rest = async () => { calls.push('rest'); state.dimension = 'overworld' };
    refresh = async () => {};
    act = async name => { calls.push(name) };
    module.exports = { run: stageRun('nether') };
  `, { globals: { calls }, env: { ND_NE_RECOVER: '1' } })
  await ctx.module.exports.run()
  assert.deepEqual(calls, ['rest'])
})

test('W103: a return trip needs a real approach to the portal, not pick wear or blocks from digging', () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 0, y: 70, z: 0 }
  s.facts = { nether_portal_position: fact({ x: 40, y: 70, z: 0 }, 'observed', 0),
    nether_pick_swings: fact(100, 'observed', 0), deep_lava_pick_swings: fact(100, 'observed', 0), nether_tools_ready: fact(true, 'observed', 0) }
  const worn = applyEffect(s, { facts: { nether_pick_swings: 90, deep_lava_pick_swings: 90, nether_tools_ready: false } })
  assert.equal(usefulProgress(s, worn), false)
  assert.equal(usefulProgress(worn, s), true)
  const home = registry.get('ReturnHomeForSupply')!
  worn.resources.blocks = 10
  assert.equal(home.progressCondition!(s, worn), false)
  worn.position = { x: -12, y: 70, z: 0 }
  assert.equal(home.progressCondition!(s, worn), false)
  worn.position.x = 12
  assert.equal(home.progressCondition!(s, worn), true)
  assert.equal(home.successCondition(s, { ...worn, dimension: 'overworld' }), true)
})

test('W100: a planned wood trip actually reduces the next pick cost, without inventing log species', () => {
  const s = emptyWorld()
  s.position = { x: 162, y: 66, z: -11 }
  s.inventory = { crafting_table: 1, iron_pickaxe: 1, stick: 1, cobblestone: 73, cooked_chicken: 2 }
  s.resources = { food: 2, food_points: 12, stone_tool: 1, iron_pick: 1, blocks: 73, shield: 1 }
  s.facts = { portal: fact(true, 'observed', 0), nether_tools_ready: fact(false, 'observed', 0),
    nether_pick_swings: fact(19, 'observed', 0), nether_ready: fact(true, 'observed', 0), tod: fact(20190, 'observed', 0),
    nether_portal: fact(true, 'observed', 0), bastion: fact(true, 'observed', 0), blaze_allowed: fact(true, 'observed', 0) }
  const route = plan(registry, s, dragonGoal)
  assert.equal(route.reason, 'goal')
  assert.equal(route.steps[0].id, 'RecoverNetherWood')
  const tools = registry.get('AcquireNetherTools')!
  const wood = project(s, 'RecoverNetherWood')
  assert.deepEqual(wood.inventory, s.inventory)
  assert.equal(tools.estimateCost(project(s, 'EnterNether')), 600 * 20)
  assert.equal(tools.estimateCost(project(wood, 'EnterNether')), 15 * 20)
  delete wood.inventory.cobblestone
  assert.equal(tools.estimateCost(project(wood, 'EnterNether')), 45 * 20)
})

test('a projected Nether leg wears the pick and cannot eat the same meal twice', () => {
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.inventory = { cooked_beef: 1, iron_pickaxe: 1 }
  s.resources = { food: 1, food_points: 8 }
  s.facts = { nether_pick_swings: fact(120, 'observed', 0), nether_tools_ready: fact(true, 'observed', 0) }
  const rods = project(s, 'GetBlazeRods')
  assert.equal(rods.facts.nether_pick_swings.value, 51)
  assert.equal(rods.facts.nether_tools_ready.value, false)
  assert.deepEqual([rods.hunger, rods.inventory.cooked_beef, rods.resources.food, rods.resources.food_points], [20, 0, 0, 0])
  const next = project(rods, 'FindBastions')
  assert.equal(next.facts.nether_pick_swings.value, 0)
  assert.equal(next.hunger, 19)
  assert.equal(s.inventory.cooked_beef, 1)
  const unlucky = registry.get('BastionBarter')!.sampleEffects!(s, () => 0.999)
  assert.equal(unlucky.resources?.pearls, 0)
  assert.equal(unlucky.facts?.nether_pick_swings, 36)
  assert.equal(unlucky.hunger, 19)
})

test('a hypothetical Nether trip cannot time the stronghold search to the minute', () => {
  const risk = registry.get('FindStronghold')!.estimateRisk
  const s = emptyWorld()
  const later = project(project(s, 'EnterNether'), 'LeaveNether')
  assert.equal(risk({ ...later, tod: 1000 }), risk({ ...later, tod: 13000 }))
  assert.ok(risk({ ...s, tod: 1000 }) < risk({ ...s, tod: 13000 }))
})

test('predicted rations feed the journey and real food stays available at hunger 19', () => {
  const start = project(emptyWorld(), 'PrepareNether')
  start.facts.nether_pick_swings = fact(260, 'observed', 0)
  const trip = project(start, 'EnterNether')
  const leg = project(trip, 'FindFortress')
  const eat = registry.get('EatFood')!
  assert.equal(leg.hunger, 19)
  assert.equal(eat.preconditions(leg), false)
  const fight = project(leg, 'GetBlazeRods')
  assert.ok(fight.resources.food_points < leg.resources.food_points)
  assert.equal(fight.hunger, 20)
  leg.facts.entered_nether = fact(true, 'observed', 0)
  assert.equal(eat.preconditions(leg), true)
})

test('at night a safe return for wood lets the planner resupply before portal entry', async () => {
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 20, playPolicy: { mode: 'speedrun' },
      pos: { x: 162, y: 66, z: -11 }, inventory: { iron_pickaxe: 1, crafting_table: 1, stick: 1, cooked_chicken: 2 } };
    sit = { night: true, surface: true, foes: 0, pickLeft: 35 };
    known.portal = state.pos;
    known.netherPortal = { x: 20, y: 62, z: -1 };
    died = false;
    nightHeld = true;
    enterNether = async () => { throw new Error('unexpected portal entry') };
    module.exports = { loopNight, held: () => nightHeld };
  `, { env: { ND_NIGHT_HOLD: '1' } })
  assert.equal(await ctx.module.exports.loopNight({}), undefined)
  assert.equal(ctx.module.exports.held(), false)
})

test('a fast portal entry with a worn iron pick spends recovered wood on a spare', async () => {
  const calls: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 20, playPolicy: { mode: 'speedrun' },
      pos: { x: 162, y: 66, z: -11 }, inventory: { iron_pickaxe: 1, crafting_table: 1, stick: 1,
        oak_planks: 8, flint_and_steel: 1, cobblestone: 73, cooked_chicken: 3 } };
    sit = { surface: true, foes: 0, pickLeft: 35 };
    known.portal = state.pos;
    died = false;
    log = () => {};
    refresh = sense = async () => {};
    act = async (m, p) => {
      if (m === 'craft') {
        calls.push(p.item);
        const inv = state.inventory;
        inv[p.item] = (inv[p.item] || 0) + (p.item === 'stick' ? 4 : 1);
        if (p.item === 'stone_pickaxe') inv.stick -= 2;
      }
      if (m === 'portal') { calls.push('enter'); state.dimension = 'the_nether' }
      return { status: 'done', detail: { went: m === 'portal' } };
    };
    module.exports = { enterNether, owFastTrack };
  `, { env: { ND_OW_FAST: '1' }, globals: { calls } })
  assert.ok(ctx.module.exports.owFastTrack())
  await ctx.module.exports.enterNether()
  assert.deepEqual(calls.slice(0, 3), ['stick', 'stone_pickaxe', 'stone_pickaxe'])
  assert.ok(calls.indexOf('enter') > 2)
})

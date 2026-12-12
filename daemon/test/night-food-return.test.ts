import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignSocket, campaignVm, daemonReply, fakeDate } from './campaign-source'
import { withClockFixture } from './clock-fixture'
import { DEFAULTS, NETHER, ENDGAME } from '../src/speedrun-defaults'
import { speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, fact, type WorldState } from '../src/core/world-state'

for (const outcome of ['clear', 'blocked', 'threat']) {
  test(`W130/s6: change the night food exit under cover after hiding from a mob (${outcome})`, async () => {
    const state = { health: 16, food: 5, dimension: 'overworld', pos: { x: -99, y: 70, z: 88 },
      playPolicy: { mode: 'speedrun' }, inventory: { iron_pickaxe: 1, stone_sword: 1, torch: 8, coal: 3, stick: 1,
        raw_iron: 1, flint_and_steel: 1, netherrack: 34, water_bucket: 1, cobblestone: 106, cobbled_deepslate: 128, cooked_beef: 0 } }
    const sit = { night: true, dusk: false, tod: 15887, surface: true, foes: 1, free: 15, pickLeft: 35,
      work: { sealed: false, roof: false, walls: 0, floor: true, block: 0, sky: 13 } }
    const calls: string[] = []
    const places = { 'портал': { x: -95, y: 27, z: 75 }, 'портал (ад)': { x: -11, y: 46, z: 11 } }
    const socket = campaignSocket(daemonReply(state, sit, (method, p) => {
      if (method === 'recall') return { state: { places } }
      calls.push(method)
      if (method === 'shelter') {
        state.pos.y = 67
        Object.assign(sit, { surface: false, foes: 0, pickLeft: 32, work: { sealed: true, roof: true, walls: 4, floor: true, block: 0, sky: 0 } })
        return { sealed: true, depth: 3 }
      }
      if (method === 'tunnel') {
        assert.equal(p.nightWork, true)
        assert.ok(p.length * 2 + 3 <= sit.pickLeft)
        if (outcome === 'blocked') return { stopped: 'NIGHT_RISK', walked: 0 }
        state.pos.z += p.direction === 'north' ? -p.length : p.direction === 'south' ? p.length : 0
        state.pos.x += p.direction === 'west' ? -p.length : p.direction === 'east' ? p.length : 0
        sit.pickLeft -= 2 * p.length
        sit.work.sealed = false
        return { walked: p.length }
      }
      if (method === 'surface') {
        state.pos.y = 70
        Object.assign(sit, { surface: true, foes: outcome === 'threat' ? 2 : 0 })
        return { out: true }
      }
      if (method === 'observe') return { entities: [{ name: 'cow', dist: 3 }] }
      if (method === 'fight') state.inventory.cooked_beef = 8
      return {}
    }))
    const c = campaignVm(`
      state = testState; sit = testSit
      module.exports = { loopNight, readMemory, setStage, foodRun, trip: () => nightTrip }
    `, { socket, env: { ...DEFAULTS, ...NETHER, ...ENDGAME }, date: fakeDate({ t: 1000000 }), wrap: withClockFixture,
      globals: { testState: state, testSit: sit } }).module.exports
    await c.readMemory()
    assert.equal(await c.loopNight({}), 'continue')
    assert.ok(calls.includes('shelter'), calls.join())
    assert.equal(await c.loopNight({}), undefined)
    c.setStage('food')
    await c.foodRun()
    assert.ok(calls.includes('tunnel'), calls.join())
    assert.equal(calls.includes('surface'), outcome !== 'blocked')
    if (outcome !== 'blocked') assert.ok(Math.hypot(state.pos.x + 99, state.pos.z - 88) >= 5)
    assert.equal(calls.includes('fight'), outcome === 'clear')
    assert.equal(calls.some(m => ['wait', 'sleep', 'explore'].includes(m)), false)
    assert.equal(c.trip(), false)
  })
}

test('W129/s3: losing HP below 14 cannot remove the hunger cost of an available Nether entry', () => {
  const registry = speedrunRegistry({ eyes: 12 })
  const enter = registry.get('EnterNether')!
  const goal = (s: WorldState) => s.dimension === 'the_nether'
  const s = emptyWorld()
  s.position = { x: 65, y: 71, z: -5 }
  s.hunger = 13
  s.resources = { stone_tool: 3, iron_pick: 1, blocks: 98, food: 0 }
  s.facts = { portal: fact(true, 'observed', 0), portal_position: fact(s.position, 'observed', 0),
    nether_ready: fact(true, 'observed', 0), food_return_seconds: fact(102.4, 'observed', 0),
    night: fact(true, 'observed', 0), tod: fact(18460, 'observed', 0) }
  let prev = 0
  for (const hp of [20, 14, 13, 9]) {
    s.health = hp
    const fed = { ...s, resources: { ...s.resources, food: 3, food_points: 18 } }
    assert.ok(enter.preconditions(s))
    assert.ok(enter.estimateRisk(s) >= prev, `risk fell at HP ${hp}`)
    assert.ok(enter.extraRisk!(s) > enter.extraRisk!(fed))
    assert.equal(plan(registry, s, goal).steps[0].id, 'FindFood')
    assert.equal(plan(registry, fed, goal).steps[0].id, 'EnterNether')
    prev = enter.estimateRisk(s)
  }
  assert.equal(plan(registry, s, goal, { excluded: new Set(['FindFood']) }).steps[0].id, 'EnterNether')
})

for (const outcome of ['clear', 'blocked', 'threat', 'low pick']) {
  test(`W131/s2: food paused under the portal roof at night (${outcome})`, async () => {
    const state = { health: 16, food: 1, dimension: 'overworld', pos: { x: 65, y: 72, z: -5 },
      inventory: { stone_pickaxe: 2, netherrack: 298, stone_sword: 1 }, tactics: { threatLevel: 0 } }
    const sit = { night: true, dusk: false, tod: 17070, surface: false, foes: outcome === 'threat' ? 1 : 0,
      pickLeft: outcome === 'low pick' ? 9 : 137, work: { block: 10, sky: 15, walls: 3, roof: true, floor: true, sealed: false } }
    const calls: string[] = []
    const origin = { ...state.pos }
    const c = campaignVm(`
      state = testState; sit = testSit
      known.portal = { x: 65, y: 71, z: -5 }; known.foodReturnSeconds = 300
      refresh = sense = readMemory = leaveWater = async () => {}
      act = onAct
      module.exports = { loopIdle, overworldFailureState, now: gameClock.now }
    `, { env: { ...DEFAULTS, ...NETHER, ...ENDGAME, ND_OW_PAUSE_CAUSE: '1' }, globals: {
      testState: state, testSit: sit,
      onAct: async (method, p) => {
        calls.push(method === 'tunnel' ? p.direction : method)
        if (method === 'tunnel') {
          assert.equal(p.nightWork, true)
          assert.ok(p.length * 2 < sit.pickLeft)
          if (outcome === 'blocked') return { detail: { walked: 0, stopped: 'NIGHT_RISK' } }
          state.pos.z += p.direction === 'north' ? -p.length : p.direction === 'south' ? p.length : 0
          state.pos.x += p.direction === 'west' ? -p.length : p.direction === 'east' ? p.length : 0
        }
        return { status: 'done' }
      }
    } }).module.exports
    const observed = c.overworldFailureState(origin)
    const cooling = ({ name }) => name === 'FindFood' && observed === c.overworldFailureState(origin)
    const loop = { fails: new Map([['FindFood', { owPause: true, observed, origin }]]), failureKey: name => name, cooling }
    const idle = () => c.loopIdle(loop, [{ name: 'food', defer: () => false, ready: () => true }], c.now())
    await idle()
    if (outcome === 'clear') {
      assert.equal(cooling({ name: 'FindFood' }), false, 'a real change of view reopens the hunt')
      assert.equal(calls.includes('wait'), false)
    } else if (outcome === 'blocked') {
      for (let i = 0; i < 4; i++) await idle()
      assert.deepEqual(calls.slice(0, 4).sort(), ['east', 'north', 'south', 'west'])
      assert.equal(calls.at(-1), 'wait')
      assert.equal(cooling({ name: 'FindFood' }), true)
    } else assert.deepEqual(calls, ['wait'])
  })
}

test('W130/s5 and W132/s8: price every active leg of one supply return after tactical interruptions', async () => {
  const state = { health: 18, food: 6, dimension: 'the_nether', pos: { x: 39, y: 58, z: -54 }, inventory: {} }
  const clock = { t: 1000000 }
  const c = campaignVm(`
    state = testState; sit = { surface: true, foes: 0 }
    returnFromNether = returnLeg
    module.exports = { executeStrategy, known, foodReturnOffer }
  `, { date: fakeDate(clock), wrap: withClockFixture, globals: {
    testState: state,
    returnLeg: async () => {
      if (state.pos.x === 39) {
        clock.t += 220000
        state.pos.x = 33
        throw Object.assign(new Error('interrupted'), { strategyInterrupted: true })
      }
      if (state.pos.x === 33) { clock.t += 214000; state.pos.x = -5; return false }
      clock.t += 59000
      state.dimension = 'overworld'
      return true
    }
  } }).module.exports
  const run = () => c.executeStrategy({ skill: 'leaveNether', strategy: 'ReturnHomeForSupply' }, new AbortController().signal)
  assert.equal((await run()).outcome, 'INTERRUPTED')
  clock.t += 180000 // unrelated recovery does not count as travel
  await run()
  assert.equal(c.foodReturnOffer().repeat, 0)
  await run()
  assert.equal(c.foodReturnOffer().repeat, 2 * (220 + 214 + 59))
  state.dimension = 'the_nether'
  await run()
  assert.equal(c.foodReturnOffer().repeat, 2 * 59, 'a new journey has its own cost')
})

for (const dusk of [false, true]) {
  test(`W129/s3: a hungry supply return at ${dusk ? 'dusk' : 'night'} keeps the next portal trip priced`, async () => {
    const state = { health: 9, food: 13, dimension: 'the_nether', pos: { x: 41, y: 68, z: 33 },
      playPolicy: { mode: 'speedrun' }, inventory: { iron_pickaxe: 1, stone_pickaxe: 2, water_bucket: 1, stone_sword: 1,
        flint_and_steel: 1, oak_log: dusk ? 9 : 3, stick: dusk ? 9 : 3, oak_planks: 1, crafting_table: 1, netherrack: 178, cobblestone: 108 } }
    const sit = { night: !dusk, dusk, tod: dusk ? 12400 : 18460, surface: true, foes: 0, free: 24, pickLeft: 235,
      work: { sealed: false, roof: false, walls: 0, floor: true, block: 8, sky: 15 } }
    const clock = { t: 1000000 }, calls: string[] = []
    // Recorded durations of the two walks and crossing, without the old recursive rest.
    const socket = campaignSocket(daemonReply(state, sit, (method, p) => {
      calls.push(method)
      if (method === 'goto') {
        clock.t += state.pos.x === 41 ? 11900 : 26300
        state.pos = state.pos.x === 41 ? { x: 22, y: 70, z: 12 } : { x: 12, y: 79, z: 2 }
      }
      if (method === 'portal') {
        clock.t += 13000
        state.dimension = state.dimension === 'the_nether' ? 'overworld' : 'the_nether'
        state.pos = { x: 65, y: 71, z: -5 }
      }
      if (method === 'wait') clock.t += p.seconds * 1000
      return {}
    }))
    const c = campaignVm(`
      state = testState; sit = testSit
      module.exports = { executeStrategy, loopNight, known, foodReturnOffer, empty: () => foodHuntEmpty, setStage, ready: READY.nether }
    `, { socket, env: { ...DEFAULTS, ...NETHER, ...ENDGAME }, date: fakeDate(clock), wrap: withClockFixture,
      globals: { testState: state, testSit: sit } }).module.exports
    c.known.netherPortal = { x: 10, y: 84, z: 0 }
    c.known.portal = { x: 65, y: 71, z: -5 }
    const signal = new AbortController().signal
    c.setStage('ReturnHomeForSupply')
    await c.executeStrategy({ skill: 'leaveNether', strategy: 'ReturnHomeForSupply' }, signal)
    if (!dusk) {
      c.setStage('food')
      await c.executeStrategy({ skill: 'food', strategy: 'FindFood' }, signal)
      assert.equal(c.empty(), 0, 'a hunt deferred in shelter is not an empty hunt')
    }
    c.setStage('-')
    assert.equal(c.ready(), true, 'the portal shortcut would be available')
    assert.equal(c.foodReturnOffer().repeat, 102.4)
    const flow = await c.loopNight({})
    assert.equal(state.dimension, 'overworld')
    assert.equal(flow, undefined, 'the graph should compare food and the next trip')
    assert.equal(calls.filter(s => s === 'portal').length, 1)
    assert.equal(calls.includes('wait'), false)
  })
}

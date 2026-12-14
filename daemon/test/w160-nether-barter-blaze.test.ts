import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import '../src/speedrun-defaults'
import { speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, fact } from '../src/core/world-state'
import { replenishNetherTools, netherToolsReady, type NetherSupplyPort, type NetherSupplyState } from '../src/campaign/nether-supply'
import { openRun } from '../src/bastion/run'
import { checkGear } from '../src/bastion/run-setup'
import { probeTarget } from '../src/bastion/run-loop'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W160-1: MineBastionIron at y=-54 with 0 iron prices above BastionBarter no-pick surcharge so planner enters Nether directly', () => {
  const prev = process.env.ND_OW_KIT_PICK
  process.env.ND_OW_KIT_PICK = '1'
  try {
    const registry = speedrunRegistry({ eyes: 12 })
    // Deep deepslate aquifer after cast 10/10 (w159 s4@65m: y=-54, 0 iron, planks=2, stick=5)
    const deep = emptyWorld()
    deep.dimension = 'overworld'
    deep.position = { x: 423, y: -54, z: -33 }
    deep.health = 20
    deep.hunger = 20
    deep.resources = { stone_tool: 3, iron_pick: 0, iron: 0, raw_iron: 0, food: 10, food_points: 60, wood: 2, blocks: 100, bucket: 1 }
    deep.inventory = { stone_pickaxe: 3, jungle_planks: 2, stick: 5, crafting_table: 1 }
    deep.facts = {
      portal: fact(true, 'observed', 0),
      portal_position: fact({ x: 423, y: -54, z: -33 }, 'observed', 0),
      nether_ready: fact(true, 'observed', 0),
      bastion: fact(true, 'observed', 0)
    }
    const deepPlan = plan(registry, deep, x => x.facts.bastions_exhausted?.value === true)
    assert.equal(deepPlan.steps[0]?.id, 'EnterNether', `deep y=-54 should enter Nether directly, got ${deepPlan.steps.map(x => x.id).join(' -> ')}`)

    // Upper level (y=16) with raw_iron=1 and wood=8 still picks cheap MineBastionIron (W121)
    const shallow = emptyWorld()
    shallow.dimension = 'overworld'
    shallow.position = { x: 10, y: 16, z: 10 }
    shallow.health = 20
    shallow.hunger = 20
    shallow.resources = { stone_tool: 3, iron_pick: 0, raw_iron: 1, food: 10, food_points: 60, wood: 16, blocks: 100, bucket: 1 }
    shallow.inventory = { stone_pickaxe: 3, raw_iron: 1, oak_planks: 16, stick: 4, crafting_table: 1 }
    shallow.facts = {
      portal: fact(true, 'observed', 0),
      nether_ready: fact(true, 'observed', 0),
      bastion: fact(true, 'observed', 0)
    }
    const shallowPlan = plan(registry, shallow, x => x.facts.bastions_exhausted?.value === true)
    assert.deepEqual(shallowPlan.steps.map(x => x.id), ['MineBastionIron', 'EnterNether', 'BastionBarter'])
  } finally {
    if (prev === undefined) delete process.env.ND_OW_KIT_PICK
    else process.env.ND_OW_KIT_PICK = prev
  }
})

test('W160-2: bastion never enables breach without gold armor (both in stages/nether.ts RPC and in bastion checkGear/openBastion)', async () => {
  const prevBreach = process.env.ND_SEALED_BREACH
  process.env.ND_SEALED_BREACH = '1'
  try {
    // 1) openBastion respects explicit breach: false even when ND_SEALED_BREACH=1
    const fakeBot: any = {
      world: 'the_nether',
      game: { minY: 0, height: 128, dimension: 'the_nether' },
      health: 20,
      on: () => {},
      once: () => {},
      removeListener: () => {},
      _client: { on: () => {}, removeListener: () => {} },
      entity: { position: { x: 86, y: 35, z: 28, floored: () => ({ x: 86, y: 35, z: 28 }) } },
      inventory: {
        slots: [],
        items: () => [{ name: 'iron_pickaxe', count: 1 }]
      },
      entities: {},
      blockAt: () => null
    }
    const fakeSession: any = { bot: fakeBot, journal: { state: {} } }
    const bxExplicitFalse = openRun(fakeSession, { aborted: false }, { x: 86, y: 35, z: 28, sealed: true, breach: false })
    assert.equal(bxExplicitFalse.st.breach, false, 'openRun must honor explicit breach: false even when ND_SEALED_BREACH=1')

    // 2) checkGear disables st.breach while st.goldless=true (saves st.breachWanted=true)
    const bxTrue = openRun(fakeSession, { aborted: false }, { x: 86, y: 35, z: 28, sealed: true, breach: true })
    assert.equal(bxTrue.st.breach, true)
    const gearStop = await checkGear(bxTrue)
    assert.equal(gearStop, undefined, 'sealed bastion without gold armor proceeds in goldless sealed mode')
    assert.equal(bxTrue.st.goldless, true)
    assert.equal(bxTrue.st.breach, false, 'checkGear must turn off breach while goldless')
    assert.equal(bxTrue.st.breachWanted, true, 'checkGear remembers breachWanted for after gold armor is equipped')

    // 3) stages/nether.ts sends breach: false when goldOn() === false
    const bastionCalls: any[] = []
    const c = campaign(
      {
        dimension: 'the_nether',
        pos: { x: 84, y: 35, z: 27 },
        health: 20,
        food: 20,
        armor: {},
        inventory: { iron_pickaxe: 1, stone_pickaxe: 4, cobblestone: 64, crafting_table: 1, oak_planks: 8, stick: 4 }
      },
      { foes: 0, pickLeft: 500 },
      (method, params) => {
        if (method === 'bastion') {
          bastionCalls.push(params)
          return { status: 'done', detail: { goldBlocksDug: 0, ingotsTraded: 0, stopped: 'ok' } }
        }
        return { status: 'done', detail: {} }
      }
    )
    c.known.bastion = { x: 86, y: 35, z: 28, key: 'бастион (ад)' }
    c.known.bastions = [c.known.bastion]
    await c.executeStrategy({ strategy: 'BastionBarter', skill: 'bastion' }, new AbortController().signal)
    assert.ok(bastionCalls.length >= 1, 'expected bastion RPC call')
    assert.equal(bastionCalls[0].breach, false, 'stages/nether must send breach: false when not wearing gold armor')
  } finally {
    if (prevBreach === undefined) delete process.env.ND_SEALED_BREACH
    else process.env.ND_SEALED_BREACH = prevBreach
  }
})

test('W160-3: replenishNetherTools crafts wooden pickaxes up to >=260 swings when carrying abundant planks and no blackstone is visible', async () => {
  const state: NetherSupplyState = {
    dimension: 'the_nether',
    health: 20,
    pickSwings: 0,
    inventory: { crimson_planks: 84, stick: 9, crafting_table: 1, netherrack: 40 }
  }
  const crafts: string[] = []
  let now = 0
  const port: NetherSupplyPort = {
    observe: async () => state,
    now: () => now,
    interrupted: () => false,
    log () {},
    act: async (method) => {
      now += 1000
      if (method === 'mine') return { status: 'failed', code: 'FAILED' }
      if (method === 'explore') return { status: 'done', detail: { found: false } }
      return { status: 'done' }
    },
    craft: async (item, count = 1) => {
      crafts.push(item)
      if (item === 'stick') {
        if ((state.inventory.crimson_planks || 0) < 2) return false
        state.inventory.crimson_planks -= 2
        state.inventory.stick = (state.inventory.stick || 0) + 4 * count
        return true
      }
      if (item === 'wooden_pickaxe') {
        if (!state.inventory.crafting_table || (state.inventory.crimson_planks || 0) < 3 || (state.inventory.stick || 0) < 2) return false
        state.inventory.crimson_planks -= 3
        state.inventory.stick -= 2
        state.inventory.wooden_pickaxe = (state.inventory.wooden_pickaxe || 0) + 1
        state.pickSwings += 59
        return true
      }
      return false
    }
  }
  const res = await replenishNetherTools(port)
  assert.equal(res.ready, true, 'abundant planks must satisfy Nether tool reserve via wooden pickaxes without ReturnHomeForSupply')
  assert.ok(state.pickSwings >= 260, `expected >= 260 swings, got ${state.pickSwings}`)
  assert.ok((state.inventory.crimson_planks || 0) >= 4, 'must preserve at least 4 planks reserve')
  assert.equal(netherToolsReady(state), true)
  assert.ok(crafts.filter(c => c === 'wooden_pickaxe').length >= 4)
})

test('W160-4: GetBlazeRods switches fortress mode=spawner to tunnel:true after a TACTICAL interrupt without gold armor', async () => {
  const prevTunnel = process.env.ND_SPAWNER_TUNNEL
  delete process.env.ND_SPAWNER_TUNNEL
  try {
    const fortressCalls: any[] = []
    let activeAc: AbortController | null = null
    const c = campaign(
      {
        dimension: 'the_nether',
        pos: { x: 40, y: 68, z: -27 },
        health: 20,
        food: 20,
        armor: {},
        inventory: { stone_sword: 1, stone_pickaxe: 3, cooked_beef: 6, netherrack: 64, crafting_table: 1, crimson_planks: 40, stick: 8 }
      },
      { foes: 0, pickLeft: 350 },
      (method, params) => {
        if (method === 'fortress' && params.mode === 'spawner') {
          fortressCalls.push({ ...params })
          if (fortressCalls.length === 1) {
            activeAc?.abort()
            return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'reflex: действие прервано' } }
          }
          return { status: 'done', detail: { reached: true, spawner: { x: 60, y: 64, z: -80 }, dist: 4 } }
        }
        if (method === 'blaze') {
          return { status: 'done', detail: { kills: 0, stopped: 'done' } }
        }
        return { status: 'done', detail: {} }
      }
    )
    c.known.fortress = { x: 60, y: 64, z: -80 }
    activeAc = new AbortController()
    await c.executeStrategy({ strategy: 'GetBlazeRods', skill: 'nether' }, activeAc.signal).catch(() => null)
    activeAc = new AbortController()
    await c.executeStrategy({ strategy: 'GetBlazeRods', skill: 'nether' }, activeAc.signal)
    assert.ok(fortressCalls.length >= 2, `expected >=2 spawner calls, got ${fortressCalls.length}`)
    assert.equal(fortressCalls[0].tunnel, undefined, 'first un-interrupted spawner call starts normally')
    assert.equal(fortressCalls[1].tunnel, true, 'after TACTICAL interrupt without gold armor, next spawner call must pass tunnel: true')
  } finally {
    if (prevTunnel !== undefined) process.env.ND_SPAWNER_TUNNEL = prevTunnel
  }
})

test('W160-5: bastion sealedSurvey continues to probe 2+ on piglin opening (moved=0) and stays in survey at 37 bl. mid-probe', async () => {
  const src = declSource(require.resolve('../src/bastion/run-loop'), 'sealedSurvey')

  // Case A: probe 1 hits piglin opening with moved=0, down=0 -> returns 'next' (tries probe 2+), NOT 'stop' / notRecognized
  const aimsA: Array<{ x: number; z: number }> = []
  const stA: any = {
    supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(),
    chestSeen: new Map(), looted: new Set(), notRecognized: false, sealedDone: false, probes: 0
  }
  const bxA: any = {
    st: stA,
    bot: { entity: { position: { x: 47, y: 52, z: 37 } }, inventory: { items: () => [{ name: 'stone_pickaxe' }] } },
    center: { x: 50, y: 52, z: 36 },
    ctl: { aborted: false },
    session: {},
    deadline: 600_000,
    vantage: 0,
    points: []
  }
  const coverA = {
    blind: () => true,
    closedBore: async (_s: any, _c: any, aim: { x: number; z: number }) => {
      aimsA.push(aim)
      return { ok: false, moved: 0, down: 0, dug: 0, why: 'piglin: stopped at a newly visible opening' }
    }
  }
  const ctxA = cjsContext({
    bx: bxA,
    gameClock: { now: () => 1000 },
    goldWorn: () => false,
    bruteDefense: async () => false,
    survey () {},
    log () {},
    mobs: () => [],
    seesMob: () => false,
    walkUnlessBrute: async () => { throw new Error('must not walk open') },
    bastionChestPieAim: () => null,
    probeTarget,
    require: (p: string) => p.endsWith('nether-cover') ? coverA : { lowPicks: () => 2, lowUses: () => 200, highPickUses: () => 200, pickBudget: () => ({ craftable: 0 }) }
  })
  const turn1 = await vm.runInNewContext(src + '\nsealedSurvey(bx)', ctxA)
  assert.equal(turn1, 'next', 'probe 1 piglin opening stop must return next to try probe 2')
  assert.equal(stA.notRecognized, false)
  assert.equal(stA.probes, 1)
  const turn2 = await vm.runInNewContext(src + '\nsealedSurvey(bx)', ctxA)
  assert.equal(turn2, 'next', 'probe 2 continues to probe 3')
  assert.equal(stA.probes, 2)
  assert.notDeepEqual(aimsA[0], aimsA[1], 'probe 2 must aim at a rotated angle different from probe 1')

  // Case B: mid-survey (probes=1) at 37 bl. from center does NOT bounce out as >32 bl. and aims back toward center
  const aimsB: Array<{ x: number; z: number }> = []
  const stB: any = {
    supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(),
    chestSeen: new Map(), looted: new Set(), notRecognized: false, sealedDone: false, probes: 1
  }
  const bxB: any = {
    st: stB,
    bot: { entity: { position: { x: 86, y: 50, z: 34 } }, inventory: { items: () => [{ name: 'stone_pickaxe' }] } },
    center: { x: 50, y: 52, z: 36 },
    ctl: { aborted: false },
    session: {},
    deadline: 600_000,
    vantage: 0,
    points: []
  }
  const coverB = {
    blind: () => true,
    closedBore: async (_s: any, _c: any, aim: { x: number; z: number }) => {
      aimsB.push(aim)
      return { ok: true, moved: 12, down: 0, dug: 24 }
    }
  }
  const ctxB = cjsContext({
    bx: bxB,
    gameClock: { now: () => 1000 },
    goldWorn: () => false,
    bruteDefense: async () => false,
    survey () {},
    log () {},
    mobs: () => [],
    seesMob: () => false,
    walkUnlessBrute: async () => { throw new Error('must not walk open') },
    bastionChestPieAim: () => null,
    probeTarget,
    require: (p: string) => p.endsWith('nether-cover') ? coverB : { lowPicks: () => 2, lowUses: () => 200, highPickUses: () => 200, pickBudget: () => ({ craftable: 0 }) }
  })
  const turnB = await vm.runInNewContext(src + '\nsealedSurvey(bx)', ctxB)
  assert.equal(turnB, 'next', 'mid-survey at 37 bl. must not abort with notRecognized')
  assert.equal(aimsB.length, 1)
  assert.ok(aimsB[0].x < 86, `mid-survey probe from x=86 toward center x=50 must aim west (<86), got x=${aimsB[0].x}`)
})

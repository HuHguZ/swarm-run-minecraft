'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaign } from './campaign-fixture'
import { digUp, escapePit } from '../src/build'

const mcData = (require('minecraft-data') as typeof import('minecraft-data'))('1.21.11')

function makeNetherPitBot (startY: number, withPick = false) {
  let pos = new Vec3(48.5, startY, -3.5)
  const placed = new Set<string>()
  const cleared = new Set<string>()
  let digCalls = 0
  const b: any = {
    game: { dimension: 'the_nether' },
    entity: { position: pos, onGround: true },
    inventory: {
      items: () => [
        { name: 'netherrack', count: 64, type: mcData.itemsByName.netherrack.id },
        ...(withPick ? [{ name: 'stone_pickaxe', count: 1, type: mcData.itemsByName.stone_pickaxe.id }] : [])
      ],
      slots: []
    },
    heldItem: null,
    equip: async () => {},
    look: async () => {},
    lookAt: async () => {},
    setControlState (k: string, v: boolean) {
      if (k === 'jump' && v) {
        pos = new Vec3(pos.x, Math.floor(pos.y) + 1.2, pos.z)
        b.entity.position = pos
        b.entity.onGround = false
      }
    },
    _genericPlace: async (ref: any) => {
      const at = ref.position.offset(0, 1, 0)
      placed.add(`${at.x},${at.y},${at.z}`)
      pos = new Vec3(pos.x, at.y + 1, pos.z)
      b.entity.position = pos
      b.entity.onGround = true
    },
    blockAt: (p: any) => {
      const k = `${p.x},${p.y},${p.z}`
      if (placed.has(k)) return { name: 'netherrack', boundingBox: 'block', position: p }
      if (cleared.has(k)) return { name: 'air', boundingBox: 'empty', position: p }
      const fy = Math.floor(pos.y)
      if (p.x === 48 && p.z === -4) {
        if (p.y === fy || p.y === fy + 1) return { name: 'air', boundingBox: 'empty', position: p }
      }
      const def = mcData.blocksByName.netherrack
      return { name: 'netherrack', boundingBox: 'block', position: p, type: def.id, harvestTools: def.harvestTools }
    },
    dig: async (blk: any) => {
      digCalls++
      cleared.add(`${blk.position.x},${blk.position.y},${blk.position.z}`)
    }
  }
  return { bot: b, getDigs: () => digCalls }
}

test('W171-1a: build.ts escapePit and digUp block Nether bedrock ceiling climbs (y>=86 bare-handed, y>=104/toward.y+12 cap, bare-handed <=4)', async () => {
  // 1) w170-l3 s4 exact scenario: y=87 in Nether, 0 pickaxes, portal at y=35 -> MUST refuse immediately!
  const high = makeNetherPitBot(87, false)
  const rHigh = await escapePit(high.bot, { aborted: false }, { maxClimb: 24, mcData, toward: { x: 33, y: 35, z: 11 } })
  assert.equal(rHigh.climbed, 0, 'must NOT climb upward in Nether when already far above toward.y=35')
  assert.equal(high.getDigs(), 0)

  // 2) Bare-handed pit at y=48 with maxClimb=24 -> capped at <=4 blocks (never a 15-block bare-handed chimney!)
  const lowBare = makeNetherPitBot(48, false)
  const rBare = await escapePit(lowBare.bot, { aborted: false }, { maxClimb: 24, mcData })
  assert.ok(rBare.climbed <= 4, `bare-handed Nether escapePit must be capped at <=4 blocks, climbed ${rBare.climbed}`)

  // 3) Even with a pickaxe, escapePit caps at y=104 (and toward.y + 12) and digUp refuses at y>=108!
  const roofPick = makeNetherPitBot(104, true)
  const rRoof = await escapePit(roofPick.bot, { aborted: false }, { maxClimb: 24, mcData })
  assert.equal(rRoof.climbed, 0, 'escapePit must stop at Nether ceiling y=104 even with pickaxe')

  const digRoof = makeNetherPitBot(108, true)
  const rDigRoof = await digUp(digRoof.bot, { aborted: false }, { blocks: 3, mcData, tower: true })
  assert.equal(rDigRoof.dug, 0, 'digUp must refuse to dig into Nether roof at y>=108')
})

test('W171-1b: travel returnFromNether descends from Nether roof y>=96 and passes target y on high intermediate goToward legs', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = { 'портал (ад)': { x: 33, y: 35, z: 11, dimension: 'the_nether' } }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 48, y: 102, z: -4 },
    health: 20,
    food: 20,
    inventory: { stone_pickaxe: 1, netherrack: 64 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  const c = campaign(st, { foes: 0, pickLeft: 100, inLava: false, onFire: false }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'dig_down') {
      st.pos.y = Math.max(76, st.pos.y - 12)
      return { rpcResult: { status: 'done', detail: { ok: true }, state: st, events: [] } }
    }
    if (method === 'goto') {
      return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'No path', state: st, events: [] } }
    }
    if (method === 'portal') {
      st.dimension = 'overworld'
      return { rpcResult: { status: 'done', detail: { went: true }, state: st, events: [] } }
    }
    return {}
  })

  await c.readMemory()
  await c.returnFromNether()

  const firstDigDownIdx = calls.findIndex(x => x.method === 'dig_down')
  const firstGotoIdx = calls.findIndex(x => x.method === 'goto')
  assert.ok(firstDigDownIdx >= 0, 'returnFromNether at y=102 with portal at y=35 and pickaxe must descend via dig_down')
  if (firstGotoIdx >= 0) {
    assert.ok(firstDigDownIdx < firstGotoIdx, 'high-altitude descent must run BEFORE goToward goto legs')
  }

  // Also test goToward directly from y=87 with portal at y=35 (non-direct 47-bl. leg): must pass y < state.pos.y!
  const calls2: Array<{ method: string, params: any }> = []
  const st2: any = {
    dimension: 'the_nether',
    pos: { x: 80, y: 87, z: 11 },
    health: 20,
    food: 20,
    inventory: { netherrack: 64 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  const c2 = campaign(st2, { foes: 0, pickLeft: 0, inLava: false, onFire: false }, (method, params) => {
    calls2.push({ method, params })
    if (method === 'goto') return { rpcResult: { status: 'failed', code: 'NO_PATH', error: 'No path', state: st2, events: [] } }
    return {}
  })
  await c2.goToward({ x: 33, y: 35, z: 11 }, 4, 1)
  const gotoCall = calls2.find(x => x.method === 'goto')
  assert.ok(gotoCall, 'goToward must invoke goto')
  assert.equal(typeof gotoCall!.params.y, 'number', 'intermediate Nether goto leg far above target.y must pass y so goto.goalBelow() suppresses escapePit')
  assert.ok(gotoCall!.params.y < 87, `expected leg y < 87, got ${gotoCall!.params.y}`)
})

test('W171-2a: swTour ignores 1-2 hop TACTICAL stubs outside fortress deck and runs coveredTo first when tunnel:true far from fortress (w170-l3 s3)', async () => {
  const src = declSource(require.resolve('../src/fortress/spawner'), 'swTour')
  let coveredCalls = 0
  let journalPatches = 0
  let tourResult: any = { hops: [{ at: { x: 32, y: 61, z: -22 } }], deckSteps: 0, spawners: [], blazes: { seen: 0 } }
  const bot: any = {
    entity: { position: new Vec3(32, 61, -22) },
    health: 20
  }
  const session: any = {
    bot,
    mcData,
    journal: {
      patch: () => { journalPatches++ }
    }
  }
  const ctx = cjsContext({
    Vec3,
    PLACE: 'крепость (ад)',
    gameClock: { now: () => 100000 },
    worlds: { worldOfRecord: () => 'the_nether' },
    xyz: (p: any) => p,
    log () {},
    tour: async () => tourResult,
    require: (id: string) => {
      if (id.includes('./look')) return { look: () => ({ seen: 0 }) }
      if (id.includes('./sweep')) return { regionOf: () => [0, -1] }
      if (id.includes('./scout')) return { scout: async () => ({ found: false }) }
      if (id.includes('nether-cover')) return {
        coveredTo: async () => { coveredCalls++; return { ok: true } }
      }
      return {}
    }
  })
  const swTour = vm.runInNewContext(`${src}; swTour`, ctx)

  // Part A: tunnel:true at 52 bl. with 0 visible fortress bricks -> must call NC.coveredTo before open tour!
  const sbTunnel: any = {
    bot, session, ctl: { aborted: false }, deadline: 500000,
    fort: { x: 84, y: 60, z: -22, dimension: 'the_nether' },
    tunnel: true, sp: null, legs: [], spawnerNear: () => null
  }
  await swTour(sbTunnel)
  assert.equal(coveredCalls, 1, 'swTour with tunnel:true at >36 bl. and 0 bricks must bore via coveredTo first')

  // Part B: 12 repeated TACTICAL-aborted 1-hop stubs (deckSteps: 0) must NEVER blacklist the real fortress!
  session._ndThroneTours = {}
  journalPatches = 0
  for (let i = 0; i < 12; i++) {
    const sbStub: any = {
      bot, session, ctl: { aborted: false }, deadline: 500000,
      fort: { x: 40, y: 60, z: -22, dimension: 'the_nether' },
      tunnel: false, sp: null, legs: [], spawnerNear: () => null
    }
    // Simulate TACTICAL abort occurring during tour()
    ctx.tour = async () => { sbStub.ctl.aborted = true; return { hops: [{ at: { x: 32, y: 61, z: -22 } }], deckSteps: 0, spawners: [], blazes: { seen: 0 } } }
    await swTour(sbStub)
  }
  assert.equal(journalPatches, 0, '12 TACTICAL 1-hop stubs with deckSteps=0 must NEVER delete the fortress as throneless')
  assert.equal(session._ndThroneTours['0,-1']?.tours || 0, 0)

  // Part C: 3 genuine tours with >=5 hops & deckSteps>0 still mark throneless cleanly!
  ctx.tour = async () => ({
    hops: [{}, {}, {}, {}, {}], deckSteps: 8, spawners: [], blazes: { seen: 0 }
  })
  for (let i = 0; i < 3; i++) {
    const sbReal: any = {
      bot, session, ctl: { aborted: false }, deadline: 500000,
      fort: { x: 40, y: 60, z: -22, dimension: 'the_nether' },
      tunnel: false, sp: null, legs: [], spawnerNear: () => null
    }
    await swTour(sbReal)
  }
  assert.equal(journalPatches, 1, '3 genuine multi-hop fortress deck tours with 0 hints/blazes must still mark throneless')
})

test('W171-2b: stages/nether gives roaming blazes at least 120s timeout instead of 35-62s (w170-l25 s3)', async () => {
  const calls: Array<{ method: string, params: any }> = []
  const places = { 'крепость (ад)': { x: 64, y: 69, z: 6, dimension: 'the_nether' } }
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 64, y: 69, z: 6 },
    health: 20,
    food: 20,
    inventory: { iron_sword: 1, stone_pickaxe: 2, cooked_mutton: 6, netherrack: 64 },
    armor: { head: null, torso: null, legs: null, feet: 'golden_boots' }
  }
  const c = campaign(st, { foes: 0, pickLeft: 200, inLava: false, onFire: false, food: 6 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'recall') return { state: { places } }
    if (method === 'fortress') {
      return {
        rpcResult: {
          status: 'done',
          detail: { found: false, reached: false, blazes: { seen: 2, nearest: 12 }, stopped: 'у крепости спавнера не видно' },
          state: st,
          events: []
        }
      }
    }
    if (method === 'blaze') {
      st.inventory.blaze_rod = 7
      return { rpcResult: { status: 'done', detail: { kills: 2, rods: 7 }, state: st, events: [] } }
    }
    return {}
  })
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })
  await c.readMemory()
  await c.runStage('nether')

  const blazeCall = calls.find(x => x.method === 'blaze')
  assert.ok(blazeCall, 'expected blaze fight call for visible roaming blazes')
  assert.ok(blazeCall!.params.timeoutSeconds >= 120, `expected roaming blaze timeoutSeconds >= 120, got ${blazeCall!.params.timeoutSeconds}`)
})

test('W171-3: goldUp throttles craft(gold_ingot) after missing crafting_table instead of spamming 14x (w170-l3 s2)', async () => {
  const src = declSource(require.resolve('../campaign/nether-trip'), 'goldUp')
  let craftIngotCalls = 0
  let nowMs = 500000
  const inv: Record<string, number> = { gold_nugget: 27, gold_ingot: 2, crimson_planks: 2 }
  const ctx = cjsContext({
    state: { dimension: 'the_nether', health: 20, inventory: inv, tactics: { threatLevel: 0 } },
    sit: { foes: 0, onFire: false, inLava: false },
    died: false,
    gameClock: { now: () => nowMs },
    dim: () => 'the_nether',
    goldOn: () => false,
    hasActiveNetherThreat: () => false,
    nearKnownBastion: () => true,
    refresh: async () => {},
    wearGold: async () => {},
    act: async () => ({ status: 'done' }),
    log () {},
    have: (pat: any) => Object.entries(inv).reduce((n, [k, v]) => n + (typeof pat?.test === 'function' ? (pat.test(k) ? v : 0) : (k === pat ? v : 0)), 0),
    craft: async (item: string) => {
      if (item === 'gold_ingot') craftIngotCalls++
      return false
    }
  })
  const goldUp = vm.runInNewContext(`${src}; goldUp`, ctx)

  await goldUp()
  assert.equal(craftIngotCalls, 1, '1st goldUp may attempt craft(gold_ingot) once (in case a world table is nearby)')

  // 5 rapid retries within 60s without crafting_table must NOT spam craft(gold_ingot)!
  for (let i = 0; i < 5; i++) {
    nowMs += 2000
    await goldUp()
  }
  assert.equal(craftIngotCalls, 1, `expected no repeated craft(gold_ingot) spam within 60s without table, got ${craftIngotCalls}`)
})

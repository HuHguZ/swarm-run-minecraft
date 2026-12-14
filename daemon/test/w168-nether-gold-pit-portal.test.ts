'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import * as vm from 'node:vm'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { digUp, escapePit } from '../src/build'

test('W168-1a: sealed.execute places 1-block support under hanging mv.floor before failing unreliable floor', async () => {
  const execSrc = declSource(require.resolve('../src/sealed'), 'execute')
  const gameClock = require('../src/game-clock')
  const filledCells: string[] = []
  const world = new Map<string, string>([
    ['0,64,0', 'netherrack'],
    ['0,65,0', 'air'],
    ['0,66,0', 'air'],
    ['1,63,0', 'air'],   // under fv -> needs 1 support block
    ['1,64,0', 'air'],   // fv -> hanging floor!
    ['1,65,0', 'air'],
    ['1,66,0', 'air']
  ])
  const kOf = (p: any) => `${p.x},${p.y},${p.z}`
  const blk = (p: any) => {
    const nm = world.get(kOf(p)) || 'netherrack'
    return { name: nm, boundingBox: nm === 'air' ? 'empty' : 'block', position: p }
  }
  const AIR = 0, SOLID = 1, HARD = 2, GUARD = 3, FLUID = 4, FALL = 5, PARTIAL = 6, UNKNOWN = 7, HOT = 8
  const classOf = (b: any) => !b ? UNKNOWN : b.name === 'air' ? AIR : SOLID
  const bot: any = {
    entity: { position: new Vec3(0.5, 65, 0.5), onGround: true },
    health: 20,
    blockAt: (p: any) => blk(p)
  }
  const ctx: any = cjsContext({
    gameClock,
    Vec3,
    AIR, SOLID, HARD, GUARD, FLUID, FALL, PARTIAL, UNKNOWN, HOT,
    FACES: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]],
    vec: (p: any) => new Vec3(p.x, p.y, p.z),
    keyV: kOf,
    bodyCells: () => [new Vec3(0, 65, 0), new Vec3(0, 66, 0)],
    feetCell: () => new Vec3(0, 65, 0),
    classOf,
    liveCls: (_b: any, p: any) => classOf(blk(p)),
    openingClass: () => null,
    fillerCount: () => 32,
    fillerName: () => 'netherrack',
    exposure: () => [],
    bonusGold: async () => {},
    digCell: async () => 'ok',
    fillCell: async (_b: any, v: any) => {
      const k = kOf(v)
      // Simulate fv (1,64,0) failing until under (1,63,0) is placed first!
      if (k === '1,64,0' && world.get('1,63,0') === 'air') return false
      world.set(k, 'netherrack')
      filledCells.push(k)
      return true
    },
    stepMove: async () => { bot.entity.position = new Vec3(1.5, 65, 0.5); return true },
    require: (p: string) => {
      if (p === './worlds') return { worldOf: () => 'overworld' }
      return require(p)
    }
  })
  vm.runInNewContext(`${execSrc}\nthis.execute = execute`, ctx)

  const S: any = {
    honest: true,
    own: new Set(['0,65,0', '0,66,0']),
    deadline: gameClock.now() + 30000,
    noGuard: true,
    noBonus: true,
    view: { cls: (x: number, y: number, z: number) => classOf(blk(new Vec3(x, y, z))), forget () {} }
  }
  const path = [{ kind: 'flat', to: { x: 1, y: 65, z: 0 }, floor: { x: 1, y: 64, z: 0 }, clear: [] }]
  const res = await ctx.execute({ bot }, { aborted: false }, path, S)
  assert.equal(res.ok, true, `expected bridged floor step to succeed, got ${JSON.stringify(res)}`)
  assert.deepEqual(filledCells, ['1,63,0', '1,64,0'], 'must place support under fv then place fv')
})

test('W168-1b: sealed-gold sgRoute descends to gold horizon after 2 unreliable-floor stops high above hoglin_stable', async () => {
  const routeSrc = declSource(require.resolve('../src/bastion/sealed-gold/route'), 'sgRoute')
  const gameClock = require('../src/game-clock')
  const boreCalls: any[] = []
  const bot: any = {
    entity: { position: new Vec3(60.5, 65, 43.5), onGround: true },
    health: 20,
    entities: {},
    blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
  }
  const SL = {
    AIR: 0, HARD: 2, SOLID: 1, UNKNOWN: 7,
    key: (x: number, y: number, z: number) => `${x},${y},${z}`,
    keyV: (v: any) => `${v.x},${v.y},${v.z}`,
    bodyCells: () => [new Vec3(Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y), Math.floor(bot.entity.position.z))],
    fillerCount: () => 64,
    exposure: () => [],
    adjacentGoal: () => () => true,
    manhattan: () => () => 20,
    reachCells: () => [],
    plan: async () => ({ ok: true, nodes: 10, cost: 10, start: { x: 60, y: 65, z: 43 }, path: [{ kind: 'flat', to: { x: 62, y: 65, z: 42 }, clear: [] }] }),
    execute: async () => ({ ok: false, why: 'пол хода 62,65,42 ненадёжен', done: 0 })
  }
  const ctx: any = cjsContext({
    gameClock,
    Vec3,
    log () {},
    sleep: async () => {},
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    mobs: () => [],
    seesMob: () => false,
    goals: { GoalBlock: class {} },
    angerSet: () => [],
    walkUnlessBrute: async () => ({ ok: true }),
    burrow: async () => ({ ok: false }),
    sealBody: async () => {},
    hunker: async () => {},
    routeRetryAt: (ms: number) => gameClock.now() + ms,
    lowY: () => 33,
    downPillar: async () => false,
    noteRouteStop () {},
    planView: () => ({ cls: () => 1, dig: () => 1, forget () {} }),
    require: (p: string) => {
      if (p === '../../nether-cover') return {
        closedBore: async (_s: any, _c: any, aim: any, opts: any) => {
          boreCalls.push({ aim, opts })
          bot.entity.position = new Vec3(60.5, 51, 43.5)
          return { ok: true, down: 14, moved: 2, dug: 28, placed: 4 }
        }
      }
      return require(p)
    }
  })
  vm.runInNewContext(`${routeSrc}\nthis.sgRoute = sgRoute`, ctx)

  const S: any = {
    honest: true,
    own: new Set(['60,65,43']),
    exposed: false,
    fails: [],
    dug: 0, moves: 0, fills: 0, plans: 0, planMs: 0,
    badFloorStops: 1, // 2nd badFloor stop happens in this turn!
    deadline: gameClock.now() + 180000
  }
  const st: any = {
    breach: true,
    goldless: false,
    pred: new Map([['100,42,48', { pos: new Vec3(100, 42, 48), rank: 1 }]]),
    skip: new Map(),
    gold: new Map(),
    descendsSG: 0
  }
  const sg: any = { bot, session: { bot }, ctl: { aborted: false }, st, S, SL }
  const tk: any = {
    tg: [{ k: '100,42,48', pos: new Vec3(100, 42, 48), chest: false, rank: 1 }],
    minRank: 1
  }
  const turn = await ctx.sgRoute(sg, tk)
  assert.equal(turn, 'next')
  assert.equal(boreCalls.length, 1, '2nd badFloor stop at y=65 above y=42 gold must trigger closedBore descent')
  assert.ok(boreCalls[0].opts.descendFirst >= 6, 'closedBore must request downward descent toward gold horizon')
})

test('W168-2: digUp(handNetherrack) and escapePit break netherrack bare-handed with 0 pickaxes, while rejecting stone and lava', async () => {
  const mcData = require('minecraft-data')('1.21.11')
  const makePitBot = (ceilName: string, aboveCeilName = 'air') => {
    const dug: string[] = []
    let pos = new Vec3(9.5, 51, -69.5)
    const cleared = new Set<string>()
    const placed = new Set<string>()
    const b: any = {
      entity: { position: pos, onGround: true, isInWater: false },
      inventory: {
        items: () => [{ name: 'netherrack', count: 64, type: mcData.itemsByName.netherrack.id }],
        slots: []
      },
      heldItem: null,
      equip: async () => {},
      look: async () => {},
      lookAt: async () => {},
      setControlState (k: string, v: boolean) {
        if (k === 'jump' && v) { pos = new Vec3(pos.x, Math.floor(pos.y) + 1.2, pos.z); b.entity.position = pos; b.entity.onGround = false }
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
        const ceilDef = mcData.blocksByName[ceilName]
        if (p.x === 9 && p.z === -70) {
          if (p.y === fy - 1) return { name: 'netherrack', boundingBox: 'block', position: p }
          if (p.y === fy || p.y === fy + 1) return { name: 'air', boundingBox: 'empty', position: p }
          if (p.y === fy + 2) return { name: ceilName, boundingBox: 'block', position: p, type: ceilDef?.id, harvestTools: ceilDef?.harvestTools }
          if (p.y === fy + 3) return { name: aboveCeilName, boundingBox: aboveCeilName === 'air' ? 'empty' : 'block', position: p }
        }
        return { name: 'netherrack', boundingBox: 'block', position: p }
      },
      dig: async (blk: any) => {
        dug.push(blk.name)
        cleared.add(`${blk.position.x},${blk.position.y},${blk.position.z}`)
      }
    }
    return { bot: b, dug }
  }

  // Case A: bare-handed digUp on netherrack with handNetherrack=false -> refused; with handNetherrack=true -> succeeds!
  const a1 = makePitBot('netherrack')
  const rNo = await digUp(a1.bot, { aborted: false }, { blocks: 1, mcData, tower: false })
  assert.equal(rNo.dug, 0)
  const a2 = makePitBot('netherrack')
  const rYes = await digUp(a2.bot, { aborted: false }, { blocks: 1, mcData, tower: false, handNetherrack: true })
  assert.equal(rYes.dug, 1, 'handNetherrack:true must break soft netherrack bare-handed')

  // Case B: handNetherrack must still reject stone bare-handed AND lava behind ceiling!
  const bStone = makePitBot('stone')
  const rStone = await digUp(bStone.bot, { aborted: false }, { blocks: 1, mcData, tower: false, handNetherrack: true })
  assert.equal(rStone.dug, 0, 'stone must NOT be broken bare-handed by handNetherrack')

  const bLava = makePitBot('netherrack', 'lava')
  const rLava = await digUp(bLava.bot, { aborted: false }, { blocks: 1, mcData, tower: false, handNetherrack: true })
  assert.equal(rLava.dug, 0, 'lava behind ceiling must still block digUp')

  // Case C: escapePit passes handNetherrack:true so bot breaks netherrack ceiling and climbs out!
  const cPit = makePitBot('netherrack')
  const rEsc = await escapePit(cPit.bot, { aborted: false }, { maxClimb: 1, mcData })
  assert.equal(rEsc.wasInPit, true)
  assert.equal(rEsc.climbed, 1, 'escapePit must climb out of netherrack pit with 0 pickaxes and carried blocks')
})

test('W168-3: portal enThreshold enters immediately when already inside lit portal (dist=0), and enExit bridges hanging portal', async () => {
  const threshSrc = declSource(require.resolve('../src/nether/enter'), 'enThreshold')
  const gameClock = require('../src/game-clock')
  const portalCell = new Vec3(-11, 47, -41)
  const bot: any = {
    entity: { position: new Vec3(-10.5, 47, -40.5) },
    health: 20
  }
  let prepCalls = 0
  const ctx: any = cjsContext({
    gameClock,
    Vec3,
    insidePortal: () => true,
    doorways: () => [{ pos: new Vec3(-11, 47, -40), cell: portalCell, side: 1 }],
    clearStand: () => false,
    prepareDoorway: async () => { prepCalls++; return { ok: false } },
    doorwayPlan: () => null,
    eyes: () => new Vec3(-10.5, 48.62, -40.5),
    centre: (p: any) => p.offset(0.5, 0.5, 0.5),
    REACH: 4.5,
    xyz: (p: any) => p,
    sameCell: () => true,
    walkNear: async () => ({ ok: false }),
    walkToward: async () => ({ ok: false })
  })
  vm.runInNewContext(`${threshSrc}\nthis.enThreshold = enThreshold`, ctx)

  const en: any = {
    session: { bot },
    ctl: { aborted: false },
    bot,
    read: () => ({ name: 'air', boundingBox: 'empty' }),
    deadline: gameClock.now() + 60000,
    base: {},
    door: { origin: portalCell, axis: 'x', bottom: [portalCell], cells: [portalCell], keys: new Set(['-11,47,-41']) },
    spot: null
  }
  const ret = await ctx.enThreshold(en)
  assert.equal(ret, undefined, 'when already inside lit portal, enThreshold must proceed to enHold instead of returning К порталу не подойти')
  assert.ok(en.spot && en.spot.cell.equals(portalCell), 'en.spot must be populated with current portal cell')
  assert.equal(prepCalls, 1, 'should attempt best-effort doorway prep without failing')

  // enExit hanging portal bridge fallback
  const exitSrc = declSource(require.resolve('../src/nether/enter'), 'enExit')
  const blocks = new Map<string, string>([
    ['-11,46,-41', 'obsidian'],
    ['-11,47,-41', 'nether_portal'],
    ['-11,48,-41', 'nether_portal'],
    ['-11,46,-40', 'air'], // hanging doorway floor!
    ['-11,47,-40', 'air'],
    ['-11,48,-40', 'air']
  ])
  const kOf = (p: any) => `${p.x},${p.y},${p.z}`
  const readBlk = (p: any) => {
    const nm = blocks.get(kOf(p)) || 'air'
    return { name: nm, boundingBox: nm === 'air' || nm === 'nether_portal' ? 'empty' : 'block', diggable: true }
  }
  const bot2: any = { entity: { position: new Vec3(-10.5, 47, -40.5) }, blockAt: readBlk }
  const placed: string[] = []
  const exitCtx: any = cjsContext({
    gameClock,
    Vec3,
    findLitPortal: () => ({ origin: portalCell, axis: 'x', bottom: [portalCell], cells: [portalCell], keys: new Set(['-11,47,-41']) }),
    describePortal: () => ({ origin: portalCell, axis: 'x', bottom: [portalCell], cells: [portalCell], keys: new Set(['-11,47,-41']) }),
    doorways: () => [{ pos: new Vec3(-11, 47, -40), cell: portalCell, side: 1 }],
    clearStand: (rd: any, p: any) => rd(p.offset(0, -1, 0)).boundingBox === 'block' && rd(p).boundingBox === 'empty' && rd(p.offset(0, 1, 0)).boundingBox === 'empty',
    insidePortal: (b: any) => Math.floor(b.entity.position.z) === -41,
    portalThreatList: () => [],
    prepareDoorway: async () => ({ ok: false }),
    reader: () => readBlk,
    pickFiller: () => ({ name: 'cobblestone' }),
    placeBlockAt: async (_b: any, p: any) => { blocks.set(kOf(p), 'cobblestone'); placed.push(kOf(p)); return { ok: true } },
    PROTECTED: /chest|spawner/,
    FRAME_BLOCK: 'obsidian',
    neighbours: () => [],
    isFluid: () => false,
    clearCells: async () => ({ dug: 0 }),
    stepTo: async (b: any, _c: any, tgt: any) => { b.entity.position = tgt.clone(); return true }
  })
  vm.runInNewContext(`${exitSrc}\nthis.enExit = enExit`, exitCtx)
  const en2: any = { session: { bot: bot2 }, ctl: { aborted: false }, bot: bot2, mcData: {}, read: readBlk, arrival: null, out: null, stillInside: true }
  await exitCtx.enExit(en2)
  assert.deepEqual(placed, ['-11,46,-40'], 'enExit must place bridge floor block next to hanging portal frame')
  assert.equal(en2.stillInside, false, 'bot must step out of hanging portal onto placed bridge block')
})

test('W168-4: loopSelect stops spinning on shelter(box)->refuge:CORNERED after drinking FR or on unclosable cell', async () => {
  const selectSrc = declSource(require.resolve('../campaign/loop/select'), 'loopSelect')
  const gameClock = require('../src/game-clock')
  const state: any = {
    dimension: 'the_nether',
    pos: { x: -83, y: 43, z: 45 },
    health: 15,
    food: 20,
    fireResistance: false,
    inventory: { potion: 2, netherrack: 64 },
    tactics: { threatLevel: 1, state: { fireResistance: false, contact: false } }
  }
  const sit: any = { onFire: true, inLava: false, foes: 1, inWater: false }
  const calls: string[] = []
  const ctx: any = cjsContext({
    gameClock,
    state,
    sit,
    died: false,
    only: null,
    homeWaits: 0,
    goldUpAt: -Infinity,
    setStage () {},
    dim: () => state.dimension,
    fireResNow: () => state.inventory.potion || 0,
    leaveBlazeFire: async () => false,
    log () {},
    sense: async () => {},
    act: async (method: string, params: any = {}) => {
      calls.push(method === 'shelter' ? `shelter:${params.mode}` : method)
      if (method === 'drink_buffs') {
        state.inventory.potion = 1
        return { status: 'done', detail: { drank: true } }
      }
      if (method === 'shelter') return { status: 'done', detail: { stopped: 'не удалось закрыться на месте: клетка не закрывается целыми стенами' } }
      if (method === 'refuge') return { status: 'done', code: 'CORNERED', detail: { stopped: 'CORNERED' } }
      return { status: 'done', detail: {} }
    }
  })
  vm.runInNewContext(`${selectSrc}\nthis.loopSelect = loopSelect`, ctx)

  // Case A: drank FR potion -> skips shelter(box) + refuge:CORNERED completely!
  const f1 = await ctx.loopSelect({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false })
  assert.equal(f1, 'continue')
  assert.ok(calls.includes('drink_buffs'))
  assert.ok(!calls.includes('shelter:box'), 'must not run shelter(box) right after drinking FR potion')

  // Case B: 0 FR potions, shelter(box) unclosable -> refuge:CORNERED once -> next turn falls through to escape_fire (no 4x CORNERED loop!)
  state.inventory.potion = 0
  calls.length = 0
  await ctx.loopSelect({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false })
  assert.ok(calls.includes('shelter:box') && calls.includes('refuge'))
  calls.length = 0
  await ctx.loopSelect({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false })
  assert.ok(!calls.includes('shelter:box'), '2nd turn on same unclosable CORNERED cell must not repeat shelter(box)')
  assert.ok(calls.includes('escape_fire'), 'must fall through to escape_fire instead of 4x CORNERED spin')
})

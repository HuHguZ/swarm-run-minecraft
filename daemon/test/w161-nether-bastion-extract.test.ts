import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import '../src/speedrun-defaults'
import { probeTarget } from '../src/bastion/run-loop'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'
import { campaignVm } from './campaign-source'

test('W161-1: entry-route observeSteps skips bot-dug tunnel air cells (_ndDugCells) and scans polished_blackstone facade blocks', () => {
  const Vec3 = require('vec3')
  const er = require('../src/bastion/entry-route') as any
  const world = { getColumn: () => null, raycast: () => null }
  const dugKey = '11,40,10'
  const naturalAirKey = '9,40,10'
  const blocks = new Map<string, any>([
    ['10,40,10', { name: 'polished_blackstone', position: new Vec3(10, 40, 10), boundingBox: 'block' }],
    ['10,41,10', { name: 'chiseled_polished_blackstone', position: new Vec3(10, 41, 10), boundingBox: 'block' }],
    [dugKey, { name: 'air', position: new Vec3(11, 40, 10), boundingBox: 'empty' }],
    [naturalAirKey, { name: 'air', position: new Vec3(9, 40, 10), boundingBox: 'empty' }]
  ])
  const bot: any = {
    world,
    game: { minY: 0, height: 128, dimension: 'the_nether' },
    entity: { position: new Vec3(12, 40, 10) },
    _ndDugCellsWorld: world,
    _ndDugCells: new Set([dugKey]),
    registry: {
      blocksByName: {
        polished_blackstone: { id: 1, name: 'polished_blackstone' },
        chiseled_polished_blackstone: { id: 2, name: 'chiseled_polished_blackstone' },
        polished_blackstone_bricks: { id: 3, name: 'polished_blackstone_bricks' }
      }
    },
    blockAt: (p: any) => blocks.get(`${p.x},${p.y},${p.z}`) || null
  }

  const src = declSource(require.resolve('../src/bastion/entry-route'), 'observeSteps')
  const memoryState: any = { world, dimension: 'the_nether', frames: [], visited: new Set() }
  const observedFrames: any[] = []
  const ctx = cjsContext({
    bot,
    key: (p: any) => `${p.x},${p.y},${p.z}`,
    memory: () => memoryState,
    assessSteps: function * (frames: any[]) {
      observedFrames.push(frames)
      return { type: null, hypotheses: [], start: null, entry: null }
    },
    require: (id: string) => {
      if (id === 'vec3') return Vec3
      if (id.endsWith('sight')) {
        return {
          visibleOf: (_b: any, ids: number[]) => {
            const out: any[] = []
            if (ids.includes(1)) out.push(blocks.get('10,40,10'))
            if (ids.includes(2)) out.push(blocks.get('10,41,10'))
            return out
          }
        }
      }
      if (id.endsWith('eyes')) return { seesNow: () => true }
      return require(id)
    }
  })

  const gen = vm.runInNewContext(src + '\nobserveSteps(bot)', ctx)
  let step = gen.next()
  while (!step.done) step = gen.next()

  assert.equal(observedFrames.length, 1)
  const namesByPos = new Map(memoryState.current.blocks.map((b: any) => [`${b.position.x},${b.position.y},${b.position.z}`, b.name]))
  assert.equal(namesByPos.get('10,40,10'), 'polished_blackstone', 'polished_blackstone facade must be observed')
  assert.equal(namesByPos.get('10,41,10'), 'chiseled_polished_blackstone', 'chiseled_polished_blackstone facade must be observed')
  assert.equal(namesByPos.has(dugKey), false, 'bot-dug tunnel air cell must NOT be added as template mismatch')
  assert.equal(namesByPos.get(naturalAirKey), 'air', 'natural bastion air adjacent to bricks stays observed')
  assert.ok(er)
})

test('W161-2: sealed-gold sgRoute allows tight ±1 window to a visible chest when goldless with no visible piglins, and blocks when piglin is visible', async () => {
  const Vec3 = require('vec3')
  const src = declSource(require.resolve('../src/bastion/sealed-gold/route'), 'sgRoute')

  const runCase = async (visiblePiglin: boolean) => {
    const planCalls: any[] = []
    const chestPos = new Vec3(10, 34, 36)
    const me = new Vec3(9, 33, 35)
    const S: any = {
      own: new Set(['9,33,35', '9,34,35']),
      exposed: false,
      honest: true,
      fails: [],
      plans: 0,
      planMs: 0,
      walks: 0,
      dug: 0,
      moves: 0,
      fills: 0,
      deadline: 600_000
    }
    const SL: any = {
      AIR: 0,
      HARD: 2,
      UNKNOWN: 4,
      key: (x: number, y: number, z: number) => `${x},${y},${z}`,
      keyV: (p: any) => `${p.x},${p.y},${p.z}`,
      bodyCells: () => [me],
      adjacentGoal: () => () => false,
      manhattan: () => () => 1,
      fillerCount: () => 64,
      exposure: () => [],
      localAir: () => new Set(),
      reachCells: () => [],
      plan: async (opts: any) => {
        planCalls.push(opts)
        if (opts.breachOk && opts.breachOk('10,34,36', '10,34,36')) {
          return { ok: true, start: me, path: [{ kind: 'flat', to: me, clear: [] }], cost: 6, nodes: 2 }
        }
        return { ok: false, nodes: 10, why: { foreign: 5 } }
      },
      execute: async () => ({ ok: true, done: 1 })
    }
    const st: any = {
      goldless: true,
      breach: false,
      chestsOnly: true,
      pred: new Map(),
      gold: new Map(),
      skip: new Map()
    }
    const sg: any = {
      bot: { entity: { position: me }, entities: {} },
      session: {},
      ctl: { aborted: false },
      st,
      S,
      SL,
      noPlan: 0
    }
    const tk: any = {
      minRank: 0,
      tg: [{ k: '10,34,36', pos: chestPos, chest: true, rank: 0 }]
    }
    const ctx = cjsContext({
      sg,
      tk,
      Vec3,
      planView: () => ({ cls: () => 1, dig: () => 1 }),
      lowY: () => 33,
      mobs: (_b: any, kind: string) => (visiblePiglin && kind === 'piglin' ? [{ name: 'piglin', position: new Vec3(12, 34, 36) }] : []),
      seesMob: () => visiblePiglin,
      angerSet: () => [],
      gameClock: { now: () => 1000, wall: { now: () => 1000 } },
      log () {},
      xyz: (p: any) => p,
      sleep: async () => {},
      burrow: async () => ({ ok: false, why: 'no' }),
      sealBody: async () => {},
      hunker: async () => false,
      downPillar: async () => false,
      noteRouteStop () {},
      routeRetryAt: (ms: number) => 1000 + ms,
      walkUnlessBrute: async () => ({ ok: false }),
      goals: { GoalBlock: class {} },
      require: () => ({})
    })
    await vm.runInNewContext(src + '\nsgRoute(sg, tk)', ctx)
    return planCalls
  }

  const safeCalls = await runCase(false)
  assert.equal(safeCalls.length, 2, 'when goldless & no visible piglins, sgRoute retries with tight ±1 chest window breachOk')
  assert.equal(typeof safeCalls[1].breachOk, 'function')
  assert.equal(safeCalls[1].breachOk('10,34,36', '10,34,36'), true, 'tight ±1 window around visible chest must be allowed')
  assert.equal(safeCalls[1].breachOk('20,34,36', '20,34,36'), false, 'cells away from visible chest must NOT be breached when goldless')

  const unsafeCalls = await runCase(true)
  assert.equal(unsafeCalls.length, 1, 'when a piglin is visible within 12 bl. and goldless, sgRoute must NOT breach')
})

test('W161-3: sealedSurvey keeps following F3-pie chest bearing across probes, ascends from y<=36, and does not force y=48 descent on probe 2', async () => {
  const src = declSource(require.resolve('../src/bastion/run-loop'), 'sealedSurvey')

  // Case A: probe 1 follows pieAim and moves 12 bl. -> pieAim.yaw is NOT banned yet, probe 2 keeps same yaw & uses >=20 maxSteps, no descendFirst at y=48
  const boreCallsA: Array<{ aim: any; opts: any }> = []
  const stA: any = {
    supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(),
    chestSeen: new Map(), looted: new Set(), notRecognized: false, sealedDone: false, probes: 0
  }
  const bxA: any = {
    st: stA,
    bot: { entity: { position: { x: 86, y: 48, z: 25 } }, inventory: { items: () => [{ name: 'stone_pickaxe' }] } },
    center: { x: 86, y: 47, z: 25 },
    ctl: { aborted: false },
    session: {},
    deadline: 600_000,
    vantage: 0,
    points: []
  }
  const coverA = {
    blind: () => true,
    closedBore: async (_s: any, _c: any, aim: any, opts: any) => {
      boreCallsA.push({ aim, opts })
      return { ok: false, moved: 12, down: 0, dug: 24, why: 'за 24 шагов не дошёл' }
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
    bastionChestPieAim: (_b: any, me: any, skipYaws: number[]) => skipYaws.includes(90) ? null : { x: me.x + 28, z: me.z, yaw: 90, by: 'пирог:chest' },
    probeTarget,
    require: (p: string) => p.endsWith('nether-cover') ? coverA : { lowPicks: () => 2, lowUses: () => 200, highPickUses: () => 200, pickBudget: () => ({ craftable: 0 }) }
  })
  await vm.runInNewContext(src + '\nsealedSurvey(bx)', ctxA)
  assert.equal((stA.pieYaws || []).length, 0, 'probe 1 with moved=12 must NOT immediately ban the chest pie yaw')
  assert.ok(boreCallsA[0].opts.maxSteps >= 20, `pieAim probe should get >=20 steps, got ${boreCallsA[0].opts.maxSteps}`)

  await vm.runInNewContext(src + '\nsealedSurvey(bx)', ctxA)
  assert.equal(boreCallsA.length, 2)
  assert.equal(boreCallsA[1].aim.x, 86 + 28, 'probe 2 must continue along the same chest pie bearing (x)')
  assert.equal(boreCallsA[1].aim.z, 25, 'probe 2 must continue along the same chest pie bearing (z)')
  assert.equal(boreCallsA[1].opts.descendFirst, undefined, 'probe 2 at y=48 must NOT force treasureDescend down to y=41')
  assert.equal(stA.pieYaws.length, 1, 'after 2 probes on the same pie yaw, yaw is added to skip list')
  assert.equal(stA.pieYaws[0], 90)

  // Case B: y=33 (floor level like s2) on probe 2 tries sealed digUp to climb into bastion rooms
  let digUpCalls = 0
  const stB: any = {
    supplyNeeded: false, bricks: new Map(), pred: new Map(), gold: new Map(),
    chestSeen: new Map(), looted: new Set(), notRecognized: false, sealedDone: false, probes: 1
  }
  const posB = { x: 8, y: 33, z: 35 }
  const bxB: any = {
    st: stB,
    bot: { entity: { position: posB }, inventory: { items: () => [{ name: 'stone_pickaxe' }] } },
    center: { x: 2, y: 33, z: 35 },
    ctl: { aborted: false },
    session: { mcData: {} },
    deadline: 600_000,
    vantage: 0,
    points: []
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
    walkUnlessBrute: async () => ({ ok: false }),
    bastionChestPieAim: () => null,
    probeTarget,
    require: (p: string) => {
      if (p.endsWith('nether-cover')) return { blind: () => true, closedBore: async () => ({ moved: 0, down: 0 }) }
      if (p.endsWith('build')) return { digUp: async () => { digUpCalls++; posB.y += 8; return { dug: 8 } } }
      return { lowPicks: () => 2, lowUses: () => 200, highPickUses: () => 200, pickBudget: () => ({ craftable: 0 }) }
    }
  })
  const turnB = await vm.runInNewContext(src + '\nsealedSurvey(bx)', ctxB)
  assert.equal(digUpCalls, 1, 'probe 2 at y=33 must attempt sealed digUp to reach bastion rooms')
  assert.equal(turnB, 'next')
  assert.equal(posB.y, 41)
})

test('W161-4: replenishNetherSupply allows calm unarmored stem mining at hp>=14 in crimson_forest/nether_wastes outside bastion', async () => {
  const mined: string[] = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', biome: 'nether_wastes', health: 20, food: 20,
      pos: { x: 100, y: 50, z: 100 }, armor: {}, tactics: { threatLevel: 0 },
      inventory: { crafting_table: 1 }
    };
    known.bastion = { x: 20, y: 50, z: 20 };
    known.bastions = [known.bastion];
    sit = { foes: 0, onFire: false, inLava: false, pickLeft: 0, fight: { order: [] } };
    died = false;
    refresh = async () => {};
    sense = async () => {};
    log = () => {};
    act = async (m, p) => { testMined.push(m + ':' + (p?.block || '')); return { status: 'done', detail: {} }; };
    module.exports = {
      replenishNetherSupply,
      setPos: (x, y, z) => { state.pos = { x, y, z }; },
      setVisiblePiglin: () => { sit.fight = { order: [{ name: 'piglin', dist: 12 }] }; }
    };
  `, {
    globals: { testMined: mined },
    require: (name: string) => /nether-supply/.test(name) ? {
      replenishNetherTools: async (io: any) => {
        const r = await io.act('mine', { block: 'crimson_stem,warped_stem', count: 2, radius: 32, dry: true })
        return { ready: r.status === 'done', code: r.code }
      }
    } : undefined
  })

  // Calm hp=20, foes=0, >28 bl. from bastion -> ALLOWED even without gold armor
  const okRes = await ctx.module.exports.replenishNetherSupply()
  assert.equal(okRes.ready, true)
  assert.equal(mined.length, 1)

  // Inside bastion (<=28 bl.) without gold armor -> BLOCKED
  mined.length = 0
  ctx.module.exports.setPos(25, 50, 25)
  const nearBastionRes = await ctx.module.exports.replenishNetherSupply()
  assert.equal(nearBastionRes.ready, false)
  assert.equal(nearBastionRes.code, 'UNSAFE')
  assert.equal(mined.length, 0)

  // Outside bastion, but visible piglin in fight.order -> BLOCKED
  ctx.module.exports.setPos(100, 50, 100)
  ctx.module.exports.setVisiblePiglin()
  const piglinRes = await ctx.module.exports.replenishNetherSupply()
  assert.equal(piglinRes.ready, false)
  assert.equal(piglinRes.code, 'UNSAFE')
  assert.equal(mined.length, 0)
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { Vec3 } from 'vec3'
import '../src/speedrun-defaults'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W163-1: SL.plan caches cls/dig and solves w162-l3 s1 hoglin_stable chest path within 250ms (no timeout)', async () => {
  const SL = require('../src/sealed')
  const bp = require('../src/bastion-pieces')
  const s = { type: 'hoglin_stable', r: 2, t: { x: 128, y: 32, z: 80 } }
  const pieces = bp.piecesFromStart(s)
  const lib = bp.lib()
  const chests: Array<{ pos: any, piece: string }> = []
  for (const c of pieces) {
    for (const [x, y, z] of (lib[c.piece]?.chests || [])) {
      chests.push({ pos: bp.toWorld(c, x, y, z), piece: c.piece })
    }
  }
  assert.ok(chests.length >= 10, 'hoglin_stable should expose predicted chests')
  const NAME_CLS: Record<string, number> = {
    '.': SL.AIR, L: SL.FLUID, G: SL.GUARD, C: SL.GUARD, g: SL.SOLID,
    s: SL.PARTIAL, b: SL.SOLID, M: SL.HOT, B: SL.SOLID, o: SL.SOLID
  }
  const seenCells = new Set<string>()
  let rawClsCalls = 0
  const rawCls = (x: number, y: number, z: number) => {
    rawClsCalls++
    seenCells.add(`${x},${y},${z}`)
    const p = new Vec3(x, y, z)
    for (const c of pieces) {
      const [tx, ty, tz] = bp.toTemplate(c, p)
      const sym = bp.cellOf(lib[c.piece], tx, ty, tz)
      if (sym !== ' ') return NAME_CLS[sym] ?? SL.SOLID
    }
    return SL.SOLID
  }
  const me = { x: 110, y: 45, z: 39 }
  const tgGoals = chests.map(t => ({ t, g: SL.adjacentGoal(t.pos, rawCls), h: SL.manhattan(t.pos) }))
  const xs = [me.x, ...chests.map(t => t.pos.x)]
  const ys = [me.y, ...chests.map(t => t.pos.y)]
  const zs = [me.z, ...chests.map(t => t.pos.z)]
  const box = {
    x0: Math.min(...xs) - 14, x1: Math.max(...xs) + 14,
    y0: 33, y1: Math.min(120, Math.max(...ys) + 12),
    z0: Math.min(...zs) - 14, z1: Math.max(...zs) + 14
  }
  const near = new Set<string>()
  for (const t of chests) {
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
      if (Math.abs(dx) + Math.abs(dz) <= 2) {
        for (let dy = -2; dy <= 2; dy++) near.add(SL.key(t.pos.x + dx, t.pos.y + dy, t.pos.z + dz))
      }
    }
  }
  const prevW = process.env.ND_BAST2_PLAN_W
  delete process.env.ND_BAST2_PLAN_W
  try {
    const res = await SL.plan({
      cls: rawCls,
      dig: () => 0.4,
      own: new Set(),
      starts: [{ ...me, g: 0 }],
      box,
      maxNodes: 8000,
      maxMs: 250,
      goal: (x: number, y: number, z: number) => tgGoals.some(q => q.g(x, y, z)),
      h: (x: number, y: number, z: number) => Math.min(...tgGoals.map(q => q.h(x, y, z))),
      vup: true,
      vdown: false,
      breachOk: (ck: string) => near.has(ck),
      breachCost: 8
    })
    assert.equal(res.ok, true, `expected valid path to hoglin_stable chest without timeout, got ${JSON.stringify({ ok: res.ok, timedOut: res.timedOut, nodes: res.nodes, why: res.why })}`)
    assert.ok(res.nodes < 2000, `expected <2000 expanded nodes, got ${res.nodes}`)
    assert.ok(res.path.length > 0 && res.path.length <= 60, `expected compact path, got len=${res.path.length}`)
    assert.ok(rawClsCalls <= seenCells.size + 40, `cls cache should avoid redundant calls (${rawClsCalls} vs ${seenCells.size} unique cells)`)
  } finally {
    if (prevW !== undefined) process.env.ND_BAST2_PLAN_W = prevW
  }
})

test('W163-2: sgRoute promotes to live-guarded mid-breach after 3 fresh-opening stops when safe, never when goldless or brute near', async () => {
  const src = declSource(require.resolve('../src/bastion/sealed-gold/route'), 'sgRoute')
  let brutePresent = false
  let capturedBreachOk: ((ck: string, nk: string) => boolean) | null = null
  let planCallCount = 0
  const pos = new Vec3(9, 65, 127)
  const bot: any = {
    health: 20,
    entity: { position: pos, onGround: true },
    entities: {},
    blockAt: () => ({ name: 'polished_blackstone_bricks', boundingBox: 'block' }),
    inventory: { items: () => [] }
  }
  const SL: any = {
    AIR: 0, PARTIAL: 1, SOLID: 2, HARD: 3, GUARD: 4, FLUID: 5, UNKNOWN: 6,
    key: (x: number, y: number, z: number) => `${x},${y},${z}`,
    keyV: (v: any) => `${v.x},${v.y},${v.z}`,
    bodyCells: () => [pos.floored(), pos.floored().offset(0, 1, 0)],
    adjacentGoal: (t: any) => (x: number, y: number, z: number) => Math.abs(x - t.x) + Math.abs(z - t.z) <= 1 && Math.abs(y - t.y) <= 1,
    manhattan: (t: any) => (x: number, y: number, z: number) => Math.abs(x - t.x) + Math.abs(y - t.y) + Math.abs(z - t.z),
    fillerCount: () => 32,
    reachCells: () => [],
    localAir: () => new Set(),
    exposure: () => [],
    plan: async (o: any) => {
      planCallCount++
      if (o.breachOk) capturedBreachOk = o.breachOk
      return {
        ok: true,
        start: { x: 9, y: 65, z: 127 },
        cost: 20,
        nodes: 12,
        path: [{ kind: 'flat', to: { x: 10, y: 65, z: 127 }, clear: [{ x: 10, y: 65, z: 127 }] }]
      }
    },
    execute: async (_s: any, _c: any, _p: any, S: any) => {
      if (S.breachOk) capturedBreachOk = S.breachOk
      const idx = planCallCount
      return { ok: false, done: 0, why: `новый проём после вскрытия у 8,6${idx},131; закладка да` }
    }
  }
  const ctx = cjsContext({
    process: { env: { ND_BASTION_HYP_FOCUS: '1' } },
    planView: () => ({ cls: () => SL.SOLID, dig: () => 0.4, forget () {} }),
    lowY: () => 33,
    downPillar: async () => false,
    noteRouteStop () {},
    routeRetryAt: (ms: number) => 100000 + ms,
    log () {},
    sleep: async () => {},
    xyz: (p: any) => p,
    mobs: (_b: any, name: string) => (name === 'piglin_brute' && brutePresent ? [{ position: pos.offset(6, 0, 0) }] : []),
    seesMob: () => false,
    goals: {},
    gameClock: { now: () => 100000, wall: { now: () => 100000 } },
    angerSet: () => [],
    Vec3,
    walkUnlessBrute: async () => ({ ok: true }),
    burrow: async () => ({ ok: false }),
    sealBody: async () => {},
    hunker: async () => false,
    require: (id: string) => {
      if (id.includes('nether-cover')) return { blind: () => true, closedBore: async () => ({ ok: false }) }
      if (id.includes('sealed')) return SL
      return {}
    }
  })
  const sgRoute = vm.runInNewContext(`${src}; sgRoute`, ctx)

  const makeRun = (goldless: boolean) => {
    const S: any = {
      own: new Set(['9,65,127', '9,66,127']), exposed: false, honest: true,
      dug: 0, moves: 0, fills: 0, plans: 0, fails: [], planMs: 0, walks: 0, deadline: 600000
    }
    const st: any = {
      breach: !goldless, goldless, chestsOnly: false,
      pred: new Map([['20,65,127', { pos: new Vec3(20, 65, 127), piece: 'x', rank: 1 }]]),
      gold: new Map(), skip: new Map(), sealedState: S
    }
    const tk: any = { tg: [{ k: '20,65,127', pos: new Vec3(20, 65, 127) }], minRank: 1 }
    return { sg: { bot, session: { bot }, ctl: { aborted: false }, st, S, SL, noPlan: 0 }, tk, S }
  }

  // Case A: gold armor + no brute -> 3 fresh openings trigger forceBreach + allowMidBreach
  const runA = makeRun(false)
  for (let i = 0; i < 3; i++) await sgRoute(runA.sg, runA.tk)
  assert.equal(runA.S.forceBreach, true, '3rd fresh opening in safe gold armor must trigger forceBreach')
  assert.equal(runA.S.allowMidBreach, true, '3rd fresh opening in safe gold armor must trigger allowMidBreach')
  assert.equal(runA.S.openBreachPromos, 1)

  // 4th call consumes allowMidBreach and installs a live-guarded breachOk
  capturedBreachOk = null
  await sgRoute(runA.sg, runA.tk)
  assert.equal(typeof capturedBreachOk, 'function', 'mid-breach must install live breachOk callback')
  assert.equal(capturedBreachOk!('10,65,127', '11,65,127'), true, 'live breachOk must allow when brute absent and HP>=14')
  brutePresent = true
  assert.equal(capturedBreachOk!('10,65,127', '11,65,127'), false, 'live breachOk must immediately close when brute enters 14 bl.')
  brutePresent = false

  // Case B: brute present -> must NOT promote to mid-breach
  brutePresent = true
  const runB = makeRun(false)
  for (let i = 0; i < 3; i++) await sgRoute(runB.sg, runB.tk)
  assert.notEqual(runB.S.allowMidBreach, true, 'must NEVER promote mid-breach while piglin_brute is within 16 bl.')
  brutePresent = false

  // Case C: goldless -> must NOT promote to mid-breach
  const runC = makeRun(true)
  for (let i = 0; i < 3; i++) await sgRoute(runC.sg, runC.tk)
  assert.notEqual(runC.S.allowMidBreach, true, 'must NEVER promote mid-breach without gold armor')
})

test('W163-3: run-approach refuses 89-block open lava march when 0 pickaxes or y<=46 without fireRes (w162-l3 s4)', async () => {
  const approachSrc = [
    declSource(require.resolve('../src/bastion/run-approach'), 'tunnelToGold'),
    declSource(require.resolve('../src/bastion/run-approach'), 'walkToSite')
  ].join('\n')

  function buildApproach (opts: { items: Array<{ name: string }>, y: number, fireResCount?: number }) {
    const pos = new Vec3(-2, opts.y, 37)
    const calls: any[] = []
    const bot: any = {
      entity: { position: pos },
      health: 20,
      entities: {},
      inventory: { items: () => opts.items },
      pathfinder: { setGoal () {} }
    }
    const ctx = cjsContext({
      BASTION_REACH: 48,
      process: { env: {} },
      Vec3,
      log () {},
      sleep: async () => {},
      gameClock: { now: () => 50000, setInterval: () => 1, clearInterval () {} },
      inLava: () => false,
      lavaEscape: async () => true,
      lavaEscapeDeep: async () => true,
      fireRes: () => opts.fireResCount ?? 0,
      drinkFireRes: async () => null,
      effectOn: () => false,
      goldWorn: () => true,
      lavaWatched: async (_b: any, ctl: any, fn: any) => fn(ctl),
      burrow: async () => ({ ok: false, why: 'mouth' }),
      approachFoeNear: () => null,
      report: (bx: any, why: string) => ({ stopped: why, supplyNeeded: bx.st.supplyNeeded }),
      walkLava: async (_bx: any, _a: any, _ms: number, to: any = null) => {
        calls.push({ walkLava: to ? { x: to.x, z: to.z } : 'rec' })
        return false
      },
      require: (id: string) => {
        if (id.includes('nether-cover')) {
          return {
            blind: () => true,
            coveredTo: async () => {
              calls.push('coveredTo')
              return { ok: false, stalled: true, segs: 3, moved: 0, dug: 15, why: 'нет приближения к цели' }
            }
          }
        }
        return {}
      }
    })
    const fns = vm.runInNewContext(`${approachSrc}; ({ tunnelToGold, walkToSite })`, ctx)
    return { fns, bot, calls }
  }

  // Case 1: 0 pickaxes at (-2,43,37), 89 bl. from bastion (86,45,54) -> immediate supplyNeeded, zero walks!
  const a1 = buildApproach({ items: [{ name: 'stone_sword' }], y: 43 })
  const bx1: any = {
    session: { bot: a1.bot }, ctl: { aborted: false }, p: { sealed: true }, bot: a1.bot,
    st: { goldless: false }, mode: 'auto', rec: { x: 86, y: 45, z: 54 }, memo: null, deadline: 1200000
  }
  const ap1: any = {
    nearG: null, goal: bx1.rec, me0: a1.bot.entity.position, far1: 89, routed: false, strict0: false,
    walkToward: async () => { a1.calls.push('walkToward'); return { ok: true } }
  }
  const out1 = await a1.fns.tunnelToGold(bx1, ap1)
  assert.equal(out1?.supplyNeeded, true, '0 pickaxes >48 bl. from bastion must request supplyNeeded immediately')
  assert.equal(a1.calls.length, 0, 'must NOT call coveredTo or walkToward when 0 pickaxes >48 bl. from bastion')

  // Case 2: pickaxe present, but low lava-sea band (y=43 <= 46), >48 bl., 0 fireRes -> walkToSite refuses open walk!
  const a2 = buildApproach({ items: [{ name: 'stone_pickaxe' }], y: 43, fireResCount: 0 })
  const bx2: any = {
    session: { bot: a2.bot }, ctl: { aborted: false }, p: { sealed: true }, bot: a2.bot,
    st: { goldless: false }, mode: 'auto', rec: { x: 86, y: 45, z: 54 }, memo: null, deadline: 1200000
  }
  const ap2: any = {
    nearG: null, goal: bx2.rec, me0: a2.bot.entity.position, far1: 89, routed: false, strict0: false,
    walkToward: async () => ({ ok: true })
  }
  await a2.fns.walkToSite(bx2, ap2)
  assert.equal(a2.calls.filter(c => c && c.walkLava).length, 0, 'walkToSite must NOT open-walk over lava sea at y<=46 >48 bl. without fireRes')
})

test('W163-4: stages/nether redirects seek evacuation away from bastion center, tunnels out on 0-move failure, and skips bastion call with 0 pickaxes', async () => {
  // Part A: seek evacuation when portal (-30,-46) is behind bastion (-97,24) from bot (-111,37,47)
  const evacTargets: Array<{ x: number, z: number }> = []
  const tunnelCalls: any[] = []
  let seekCount = 0
  const stA: any = {
    dimension: 'the_nether',
    pos: { x: -111, y: 37, z: 47 },
    health: 20,
    food: 20,
    armor: { feet: 'golden_boots' },
    inventory: { golden_boots: 1, gold_ingot: 19, diamond_pickaxe: 1, iron_sword: 1, cooked_mutton: 8, cobblestone: 64 }
  }
  const sitA: any = { foes: 0, pickLeft: 500 }
  const cA = campaign(
    stA,
    sitA,
    (method, params) => {
      if (method === 'pearls') {
        seekCount++
        if (seekCount === 1) return { spent: 0, pearls: 0, stopped: 'от врагов — не сдвинуться' }
        stA.inventory.ender_pearl = 12
        stA.inventory.gold_ingot = 0
        return { spent: 19, pearls: 12, stopped: 'цель достигнута' }
      }
      if (method === 'goto') {
        evacTargets.push({ x: params.x, z: params.z })
        // Simulate 0-move failure on open goto
        return { error: 'The goal was changed before it could be completed!' }
      }
      if (method === 'nether_tunnel') {
        tunnelCalls.push({ ...params })
        evacTargets.push({ x: params.x, z: params.z })
        stA.pos = { x: -127, y: 40, z: 63 }
        return { ok: true, moved: 16 }
      }
      return {}
    }
  )
  cA.known.portal = { x: -238, y: 73, z: -371 }
  cA.known.netherPortal = { x: -30, y: 64, z: -46 }
  cA.known.bastions = [{ x: -97, y: 52, z: 24, key: 'бастион (ад)' }]
  cA.known.bastion = cA.known.bastions[0]
  await cA.executeStrategy({ strategy: 'BastionBarter', skill: 'bastion' }, new AbortController().signal)
  assert.ok(evacTargets.length >= 1, 'evacuation must run when seek is blocked')
  for (const t of evacTargets) {
    const distFromBastion = Math.hypot(t.x - (-97), t.z - 24)
    assert.ok(distFromBastion >= 28, `evacuation target (${t.x},${t.z}) must stay >=28 bl. from bastion (-97,24), got ${distFromBastion.toFixed(1)}`)
  }
  assert.ok(tunnelCalls.length >= 1, 'when open goto fails with 0 movement, must dig a short sealed nether_tunnel away from bastion')

  // Part B: blindApproach breaks last pickaxe -> stages/nether must NOT call bastion from 89 bl. away!
  const callsB: string[] = []
  const stB: any = {
    dimension: 'the_nether',
    pos: { x: -7, y: 49, z: 52 },
    health: 20,
    food: 20,
    armor: { feet: 'golden_boots' },
    inventory: { golden_boots: 1, stone_pickaxe: 1, cobblestone: 64, cooked_mutton: 8 }
  }
  const sitB: any = { foes: 0, pickLeft: 100 }
  const cB = campaign(
    stB,
    sitB,
    (method) => {
      callsB.push(method)
      if (method === 'nether_tunnel') {
        delete stB.inventory.stone_pickaxe
        sitB.pickLeft = 0
        stB.pos = { x: -2, y: 43, z: 37 }
        return { ok: false, why: 'нет приближения к цели' }
      }
      return {}
    }
  )
  cB.known.portal = { x: 0, y: 64, z: 0 }
  cB.known.netherPortal = { x: 0, y: 64, z: 0 }
  cB.known.bastions = [{ x: 86, y: 45, z: 54, key: 'бастион (ад)' }]
  cB.known.bastion = cB.known.bastions[0]
  await cB.executeStrategy({ strategy: 'BastionBarter', skill: 'bastion' }, new AbortController().signal)
  assert.equal(callsB.includes('bastion'), false, `must NOT call bastion from 89 bl. away after approach tunnel broke the last pickaxe; calls=${JSON.stringify(callsB)}`)
})

test('W163-5: stepTunnelBarter raises batch target to 81 ingots when healthy with fresh pickaxe (>180 swings) and <6 pearls', async () => {
  const src = declSource(require.resolve('../src/bastion/run-trade'), 'stepTunnelBarter')
  const st: any = {
    sealed: true,
    sealedState: { own: new Set(['0,50,0']), fails: ['old'], exposed: false },
    sealedDone: true,
    pitDone: false,
    blocks: 7,
    pred: new Map([['1,50,0', {}], ['2,50,0', {}], ['3,50,0', {}]]),
    gold: new Map(),
    chestSeen: new Map(),
    looted: new Set(),
    round: 2,
    minBatchGold: 63
  }
  const bx: any = {
    session: {},
    ctl: { aborted: false },
    p: {},
    bot: { health: 20, inventory: { items: () => [] } },
    st,
    mode: 'auto',
    deadline: 500000,
    wantPearls: 12,
    minedSinceRetry: true,
    goldPhaseEnd: 0
  }
  const ctx = cjsContext({
    process: { env: {} },
    HF: { on: () => true },
    BF: { enabled: () => true },
    gameClock: { now: () => 100000 },
    spare: () => 63,
    done: () => false,
    countOf: (_b: any, name: string) => name === 'ender_pearl' ? 2 : 0,
    goldReady: async () => true,
    log () {},
    require: (id: string) => id.includes('tunnel') ? { lowUses: () => 100, highPickUses: () => 200 } : {}
  })
  const stepTunnelBarter = vm.runInNewContext(`${src}; stepTunnelBarter`, ctx)
  const turn = await stepTunnelBarter(bx)
  assert.equal(turn, 'next', 'healthy bot with 300 swings and 2 pearls must continue mining to 81 ingots')
  assert.equal(st.minBatchGold, 81)
  assert.equal(st.sealedDone, false)
  assert.equal(st.pitDone, false)
})

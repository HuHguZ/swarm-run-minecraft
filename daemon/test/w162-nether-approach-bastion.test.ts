import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import '../src/speedrun-defaults'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

test('W162-1: stages/nether descends from Nether ceiling (y>=92) before blindApproach and falls back to dig_down shaft when stairs reports solid floor', async () => {
  const digCalls: any[] = []
  const tunnelCalls: any[] = []
  const c = campaign(
    {
      dimension: 'the_nether',
      pos: { x: 70, y: 108, z: 42 },
      health: 20,
      food: 20,
      armor: {},
      inventory: { iron_pickaxe: 1, stone_pickaxe: 3, cobblestone: 64, crafting_table: 1, oak_planks: 8, stick: 8 }
    },
    { foes: 0, pickLeft: 400 },
    (method, params) => {
      if (method === 'dig_down') {
        digCalls.push({ ...params })
        if (params.mode === 'stairs' && digCalls.length === 1) {
          return { steps: 0, ledge: { other: 'east' }, stopped: 'под ступенькой пусто' }
        }
        if (params.mode === 'stairs' && digCalls.length === 2) {
          return { steps: 0, ledge: { other: 'west' }, stopped: 'под ступенькой пусто; подо мной твёрдый пол: mc_dig_down mode=shaft' }
        }
        if (params.mode === 'stairs' && digCalls.length === 3) {
          return { steps: 0, stopped: 'подо мной твёрдый пол: mc_dig_down mode=shaft' }
        }
        if (params.mode === 'shaft') {
          return { steps: 6 }
        }
      }
      if (method === 'nether_tunnel') {
        tunnelCalls.push({ ...params })
        return { ok: true }
      }
      if (method === 'bastion') {
        return { goldBlocksDug: 0, ingotsTraded: 0, stopped: 'ok' }
      }
      return {}
    }
  )
  c.known.bastion = { x: 10, y: 72, z: 91, key: 'бастион (ад)' }
  c.known.bastions = [c.known.bastion]
  await c.executeStrategy({ strategy: 'BastionBarter', skill: 'bastion' }, new AbortController().signal)

  assert.ok(digCalls.length >= 4, `expected stairs + 2 retries + shaft fallback from y=108, got ${digCalls.length}`)
  assert.equal(digCalls[0].mode, 'stairs', 'first descent attempt uses stairs')
  assert.equal(digCalls[1].direction, 'east', 'second attempt tries ledge.other=east')
  assert.equal(digCalls[2].direction, 'west', 'third attempt tries ledge.other=west')
  assert.equal(digCalls[3].mode, 'shaft', 'falls back to safe shaft when solid floor reported')
  assert.equal(digCalls[3].maxFallHp, 0)
  assert.ok(tunnelCalls.length >= 1, 'proceeds to tunnel after ceiling descent')
})

test('W162-2: bastion run-approach passes matchY:true to coveredTo in blind mode and disables xz-only walkToward when high above bastion', async () => {
  const Vec3 = require('vec3')
  const src = declSource(require.resolve('../src/bastion/run-approach'), 'tunnelToGold')

  const coveredOpts: any[] = []
  const walkCalls: Array<{ mid: any; opts: any }> = []
  const me = new Vec3(70, 108, 42)
  const rec = { x: 10, y: 72, z: 91 }
  const bx: any = {
    session: {},
    ctl: { aborted: false },
    p: { tunnel: true },
    bot: {
      health: 20,
      entity: { position: me },
      entities: {},
      pathfinder: { setGoal () {} }
    },
    st: { goldless: false },
    rec,
    deadline: 600_000
  }
  const a: any = {
    routed: false,
    nearG: null,
    goal: rec,
    me0: me,
    far1: 78,
    walkToward: async (_s: any, _c: any, mid: any, _dl: any, opts: any) => {
      walkCalls.push({ mid, opts })
      return { ok: true }
    }
  }
  const NC = {
    blind: () => true,
    coveredTo: async (_s: any, _c: any, _g: any, o: any) => {
      coveredOpts.push(o)
      return { ok: false, segs: 1, moved: 2, dug: 4, stalled: true, why: 'устье' }
    }
  }
  const ctx = cjsContext({
    bx,
    a,
    Vec3,
    BASTION_REACH: 32,
    goldWorn: () => true,
    inLava: () => false,
    lavaEscape: async () => true,
    lavaEscapeDeep: async () => true,
    lavaWatched: async (_b: any, ctl: any, fn: any) => fn(ctl),
    burrow: async () => ({ ok: false, why: 'skip' }),
    approachFoeNear: () => null,
    report: () => ({}),
    log () {},
    gameClock: {
      now: () => 1000,
      setInterval: () => 1,
      clearInterval () {}
    },
    require: (id: string) => id.endsWith('nether-cover') ? NC : {}
  })
  await vm.runInNewContext(src + '\ntunnelToGold(bx, a)', ctx)

  assert.ok(coveredOpts.length >= 1, 'coveredTo must be called in blind mode')
  assert.equal(coveredOpts[0].matchY, true, 'coveredTo must receive matchY: true to descend from ceiling to bastion height')
  assert.ok(walkCalls.length >= 1, 'shift walkToward should run when far and stalled')
  assert.equal(walkCalls[0].opts.xz, false, 'high above bastion (y=108 vs 72) must NOT use xz-only GoalNearXZ')
  assert.ok(walkCalls[0].mid.y <= 72, `shift target y should pull down toward bastion (<=72), got ${walkCalls[0].mid.y}`)
})

test('W162-3: fortress sweep advances stripe cursor when breakoutFromEnclosed fails so next call does not repeat the same dead wall', async () => {
  const Vec3 = require('vec3')
  const src = declSource(require.resolve('../src/fortress/sweep'), 'sweep')
  const saved: any[] = []
  const bot: any = {
    entity: { position: new Vec3(-11, 49, -124) },
    world: 'the_nether'
  }
  const session: any = {
    bot,
    journal: {
      state: {
        bastionSearch: {
          world: 'the_nether',
          origin: { x: 0, y: 64, z: 0 },
          region: [0, -1],
          done: [],
          wps: [{ x: -16, z: -128 }, { x: 384, z: -128 }],
          i: 0,
          rings: { wps: [], i: 0 }
        }
      },
      patch (fn: any) { fn(this.state); saved.push({ ...this.state.bastionSearch }) }
    }
  }
  const ctx = cjsContext({
    session,
    ctl: { aborted: false },
    opts: { deadline: 600_000, glance: async () => ({ seen: 0, bastion: null }), legs: [], high: false, forBastion: true, hit: () => false },
    KEY: 'bastionSearch',
    gameClock: { now: () => 1000 },
    worlds: { worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
    PLACE: 'крепость (ад)',
    placeOf: () => null,
    regionOf: () => [0, -1],
    same: (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1],
    stripesOf: () => [{ x: -16, z: -128 }, { x: 384, z: -128 }],
    bastionRegions: () => [],
    nextRegion: () => [1, 0],
    gridNextRegion: () => null,
    notePassed: (plan: any, p: any) => { (plan.passed ||= []).push(p) },
    axisScoreOf: () => 0,
    openDirections: () => [{ k: 0, clear: 0.5 }],
    legTo: async () => ({ ok: false, error: 'blocked' }),
    climbWalk: async () => ({ ok: false }),
    highLook: async () => ({ up: 0, v: null }),
    pieLead: async () => null,
    walkTo: async () => ({ v: { seen: 0, bastion: null }, stopped: 'на запад 2 отрезка в толще — из штрека не видно' }),
    xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
    log () {},
    require: () => ({ bore: async () => ({ ok: false, moved: 0, why: 'wall' }), digUp: async () => ({ dug: 0 }) })
  })
  const res = await vm.runInNewContext(src + '\nsweep(session, ctl, opts)', ctx)
  assert.equal(res.stopped, 'в толще: прорыв к открытому пространству не прошёл')
  assert.equal(res.plan.point, 1, 'stripe cursor plan.i must advance to 1 so next call tries next waypoint')
  assert.ok(Array.isArray(res.plan.passed) && res.plan.passed.length >= 1, 'blocked waypoint must be recorded in passed')
})

test('W162-4: sgGuard exits gold mining with <=48 swings at >=36 gold so bot keeps a live pickaxe for tunnel exit and barter booth', async () => {
  const { sgGuard } = require('../src/bastion/sealed-gold/steps') as typeof import('../src/bastion/sealed-gold/steps')
  const prevGuard = process.env.ND_GUARD
  process.env.ND_GUARD = '0'
  try {
    const bot: any = {
      entity: { position: { x: -109, y: 46, z: 27, floored: () => ({ x: -109, y: 46, z: 27 }) } },
      inventory: {
        items: () => [
          { name: 'gold_ingot', count: 45 },
          { name: 'stone_pickaxe', count: 1, durabilityUsed: 91, maxDurability: 131 }
        ]
      },
      blockAt: () => null
    }
    const st: any = { sealedDone: false }
    const sg: any = {
      bot,
      session: { bot, mcData: { itemsByName: { stone_pickaxe: { maxDurability: 131 } } } },
      ctl: { aborted: false },
      st,
      S: { own: new Set(), fails: [] },
      SL: { keyV: (p: any) => `${p.x},${p.y},${p.z}` }
    }
    const turn = await sgGuard(sg)
    assert.equal(turn, 'stop', 'sgGuard must stop mining while 40 swings remain at 45 gold ingots')
    assert.equal(st.sealedDone, true)
  } finally {
    if (prevGuard === undefined) delete process.env.ND_GUARD
    else process.env.ND_GUARD = prevGuard
  }
})

test('W162-5: stages/nether clears close hoglin blocking barter seek when healthy with sword and no visible brute', async () => {
  const calls: Array<{ method: string; params: any }> = []
  let seekCount = 0
  const c = campaign(
    {
      dimension: 'the_nether',
      pos: { x: -109, y: 46, z: 27 },
      health: 20,
      food: 20,
      armor: { feet: 'golden_boots' },
      inventory: { gold_ingot: 45, iron_sword: 1, cooked_mutton: 8, cobblestone: 48, crafting_table: 1 }
    },
    { foes: 0, pickLeft: 40, fight: { order: [{ name: 'hoglin', dist: 5 }] } },
    (method, params) => {
      calls.push({ method, params })
      if (method === 'pearls' && params.mode === 'seek') {
        seekCount++
        if (seekCount === 1) return { spent: 0, pearls: 0, stopped: 'hoglin вплотную — не отворачиваюсь' }
        return { spent: 20, pearls: 12, stopped: 'done' }
      }
      if (method === 'fight') return { killed: 1 }
      if (method === 'bastion') return { goldBlocksDug: 0, ingotsTraded: 0, stopped: 'торг — на открытом (seek)' }
      return {}
    }
  )
  c.known.bastion = { x: -101, y: 70, z: 12, key: 'бастион (ад)' }
  c.known.bastions = [c.known.bastion]
  await c.executeStrategy({ strategy: 'BastionBarter', skill: 'bastion' }, new AbortController().signal)

  const fightIdx = calls.findIndex(x => x.method === 'fight' && x.params?.target === 'hoglin')
  const seekIndices = calls.map((x, idx) => (x.method === 'pearls' && x.params?.mode === 'seek' ? idx : -1)).filter(i => i >= 0)
  assert.ok(fightIdx >= 0, 'expected fight(target: hoglin) to clear hoglin blocking barter seek')
  assert.ok(seekIndices.length >= 2, 'seek must retry after clearing hoglin')
  assert.ok(fightIdx > seekIndices[0] && fightIdx < seekIndices[1], 'hoglin clear must happen between blocked seek #1 and retry seek #2')
})


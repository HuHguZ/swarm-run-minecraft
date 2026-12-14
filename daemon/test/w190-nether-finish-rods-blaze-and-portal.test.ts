'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { Vec3 } from 'vec3'
import '../src/speedrun-defaults'
import { emptyWorld, fact, amount } from '../src/core/world-state'
import { speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

// Wave 190 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W190-1: speedrun.ts picks GetBlazeRods over BastionBarter & HuntEndermen at rods=3/6, pearls=4/11, gold=1, hp=20,
//    fireRes=0 when blaze_farm_hot=true (or fortress=true && rods>=2), while keeping W179 BastionBarter-first at rods=0.
// 2. W190-2: stages/nether.ts keeps finishing 3->6 rods at a live spawner (timeoutSeconds=540, no 210-bl. bastion abort
//    when FR expired with gold<8) and never spams craft(stick/bow) on string>=3 without planks/table (w189-l25 s1).
// 3. W190-3: blaze-melee.ts skips 30s shield-down boxRest and immediately bails under shield when burning without FR
//    at hp=11.5 under exposed Blaze LOS (w189-l25 s3).
// 4. W190-4: travel.ts returnFromNether skips open flee(portalTrail) when sit.onFire=true at hp=9 after TACTICAL
//    (w189-l3 s1), while preserving flee when !sit.onFire (W185-3).
// 5. W190-5: nether/enter.ts orders portal threshold spots farthest from a visible Piglin and aborts walkNear via
//    the 150ms watch as soon as HP drops by >=4 (w189-l3 s2).

function withMockedModule<T> (relFromTest: string, mocks: Record<string, any>, run: (mod: any) => Promise<T> | T): Promise<T> {
  const targetId = require.resolve(relFromTest)
  const targetDir = path.dirname(targetId)
  const saved = new Map<string, any>()
  const touched: string[] = [targetId]
  saved.set(targetId, require.cache[targetId])
  for (const [spec, exportsObj] of Object.entries(mocks)) {
    const resolved = spec.startsWith('.') ? require.resolve(path.resolve(targetDir, spec)) : require.resolve(spec)
    if (!saved.has(resolved)) {
      saved.set(resolved, require.cache[resolved])
      touched.push(resolved)
    }
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj } as any
  }
  delete require.cache[targetId]
  const loaded = require(targetId)
  return Promise.resolve().then(() => run(loaded)).finally(() => {
    for (const id of touched) {
      const prev = saved.get(id)
      if (prev) require.cache[id] = prev
      else delete require.cache[id]
    }
  })
}

describe('Wave 190 Nether: finish 3->6 blaze rods, burn-no-FR bail, fire-flee guard & portal hit-bail', () => {
  it('W190-1: speedrun.ts picks GetBlazeRods over BastionBarter & HuntEndermen at 3/6 rods when blaze_farm_hot, keeps W179 BastionBarter-first at 0 rods (w189-l25 s1)', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const base = emptyWorld()
    base.dimension = 'the_nether'
    base.position = { x: 28, y: 60, z: 175 }
    base.health = 20
    base.hunger = 18
    base.resources = { gold: 1, pearls: 4, rods: 3, food: 4, iron_pick: 1, stone_tool: 1 }
    base.facts = {
      fortress: fact(true, 'observed', 0),
      fortress_position: fact({ x: 2, y: 61, z: 139 }, 'observed', 0),
      spawner: fact(true, 'observed', 0),
      spawner_position: fact({ x: 24, y: 60, z: 175 }, 'observed', 0),
      blaze_farm_hot: fact(true, 'observed', 0),
      blaze_allowed: fact(true, 'observed', 0),
      bastion: fact(true, 'observed', 0),
      bastion_position: fact({ x: -94, y: 66, z: 4 }, 'observed', 0),
      bastion_gold_left: fact(18, 'observed', 0),
      bastion_traded: fact(30, 'observed', 0),
      nether_tools_ready: fact(true, 'observed', 0),
      nether_pick_swings: fact(500, 'observed', 0),
      fire_resistance_active: fact(false, 'observed', 0),
      fire_resistance_count: fact(0, 'observed', 0),
      nether_portal: fact(true, 'observed', 0),
      nether_portal_position: fact({ x: -30, y: 60, z: -20 }, 'observed', 0),
    }

    const goal = (x: any) => amount(x, 'rods') * 2 >= 12 && amount(x, 'pearls') >= 12

    // With blaze_farm_hot=true at 3/6 rods, GetBlazeRods MUST win first over BastionBarter (210 bl. away) & HuntEndermen!
    const pHot = plan(reg, base, goal)
    assert.equal(pHot.steps[0]?.id, 'GetBlazeRods',
      `with blaze_farm_hot at 3/6 rods & hp=20, must finish GetBlazeRods first; got ${pHot.steps.map(x => x.id).join(' -> ')}`)

    // Even when blaze_allowed is unknown (standalone speedrun state with fortress=true & rods=3), GetBlazeRods still wins!
    const sFallback = {
      ...base,
      facts: { ...base.facts }
    }
    delete (sFallback.facts as any).blaze_allowed
    delete (sFallback.facts as any).blaze_farm_hot
    const pFallback = plan(reg, sFallback, goal)
    assert.equal(pFallback.steps[0]?.id, 'GetBlazeRods',
      `with fortress=true & rods=3 & hp=20, GetBlazeRods must still win before trekking 210 bl. to bastion; got ${pFallback.steps.map(x => x.id).join(' -> ')}`)

    // Preserves W179: at 0 rods without FR and bastion unworked, BastionBarter MUST still win before GetBlazeRods!
    const sZero = {
      ...base,
      resources: { ...base.resources, rods: 0, pearls: 0 },
      facts: {
        ...base.facts,
        blaze_farm_hot: fact(false, 'observed', 0),
        blaze_allowed: fact(true, 'observed', 0),
        spawner: fact(false, 'observed', 0),
        bastion_traded: fact(0, 'observed', 0),
        bastion_gold_left: fact(72, 'observed', 0),
      }
    }
    const pZero = plan(reg, sZero, goal)
    assert.equal(pZero.steps[0]?.id, 'BastionBarter',
      `W179 contract: at 0 rods without FR, BastionBarter must come before GetBlazeRods; got ${pZero.steps.map(x => x.id).join(' -> ')}`)
  })

  it('W190-2: stages/nether.ts finishes 3->6 rods at live spawner (540s, no 210-bl. bastion abort) and skips bow craft spam without planks/table (w189-l25 s1)', async () => {
    const calls: Array<{ method: string; params: any }> = []
    const st: any = {
      dimension: 'the_nether',
      pos: { x: 28, y: 60, z: 175 },
      health: 20,
      food: 18,
      fireResistance: false,
      armor: { feet: 'golden_boots' },
      inventory: {
        blaze_rod: 2,
        string: 6,
        oak_planks: 2,
        iron_sword: 2,
        diamond_pickaxe: 1,
        iron_pickaxe: 1,
        cooked_mutton: 4,
        netherrack: 96,
        gold_ingot: 1
      },
      tactics: { threatLevel: 0, state: {} }
    }
    const sit: any = {
      foes: 0,
      inLava: false,
      onFire: false,
      pickLeft: 1400,
      surface: false,
      fight: { order: [] }
    }
    let blazeCalls = 0
    const c = campaign(st, sit, (method, params) => {
      calls.push({ method, params })
      if (method === 'recall') {
        return {
          state: {
            places: {
              'спавнер блейзов': { x: 24, y: 60, z: 175, dimension: 'the_nether' },
              'крепость (ад)': { x: 2, y: 61, z: 139, dimension: 'the_nether' },
              'бастион (ад)': { x: -94, y: 66, z: 4, dimension: 'the_nether' }
            }
          }
        }
      }
      if (method === 'blaze') {
        blazeCalls++
        if (blazeCalls === 1) {
          // 1st blaze call ends at 3/6 rods with FR expired, hp=20 -> MUST stay and run 2nd blaze call!
          st.inventory.blaze_rod = 3
          return { rpcResult: { status: 'done', detail: { kills: 1, stopped: 'огнестойкость кончилась' }, state: st, events: [] } }
        }
        // 2nd blaze call finishes all 7 rods!
        st.inventory.blaze_rod = 7
        return { rpcResult: { status: 'done', detail: { kills: 4, stopped: 'стержни собраны' }, state: st, events: [] } }
      }
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    })

    await c.readMemory()
    c.known.fortress = { x: 2, y: 61, z: 139 }
    c.known.bastions = [{ key: 'бастион (ад)', x: -94, y: 66, z: 4, gold: [[-94, 66, 4]] }]
    c.hooks({ spares: async () => {}, recoverGuard: async () => {} })

    await c.runStage('nether')

    const bzCalls = calls.filter(x => x.method === 'blaze')
    assert.equal(bzCalls.length, 2, `must stay at live spawner and finish 2->3->7 rods without aborting 210 bl. to bastion; calls=${JSON.stringify(calls.map(x => x.method))}`)
    assert.equal(bzCalls[0].params.timeoutSeconds, 540, 'spawner blaze fight timeoutSeconds must be 540s')
    assert.equal(calls.some(x => x.method === 'ne_burrow'), false, 'must not ne_burrow/abandon healthy 3/6 live spawner')
    assert.equal(calls.some(x => x.method === 'craft' && (x.params?.item === 'stick' || x.params?.item === 'bow')), false,
      `must NEVER spam craft(stick/bow) when oak_planks=2 and crafting_table=0; crafts=${JSON.stringify(calls.filter(x => x.method === 'craft'))}`)
  })

  it('W190-3: blaze-melee without FR skips boxRest on close Blaze (<3.5 bl.) and passes maxAttempts:1/threat + bails at hp<=12 on ranged Blaze (w189-l25 s3)', async () => {
    const src = declSource(require.resolve('../src/blaze-melee'), 'meleeCamp')
    const runCase = async (blazeDist: number) => {
      let fakeNow = 50000
      let boxCalls = 0
      let boxOpts: any = null
      let shieldRaised = 0
      const bot: any = {
        health: 11.5,
        food: 19,
        isOnFire: false,
        entity: {
          position: new Vec3(85, 77, 17),
          onGround: true,
          isOnFire: true,
          metadata: [0x01]
        },
        entities: {},
        inventory: {
          items: () => [
            { name: 'iron_sword', count: 1 },
            { name: 'shield', count: 1 },
            { name: 'cooked_mutton', count: 5 },
            { name: 'netherrack', count: 32 }
          ],
          slots: Object.assign(new Array(46).fill(null), { 45: { name: 'shield', count: 1 } })
        },
        pathfinder: { movements: { scafoldingBlocks: [], blocksCantBreak: new Set() }, setGoal () {}, setMovements () {}, isMoving: () => false },
        setControlState () {},
        clearControlStates () {},
        equip: async () => {},
        look: async () => {},
        lookAt: async () => {},
        activateItem () {},
        deactivateItem () {},
        on () {},
        removeListener () {},
        registry: { blocksByName: { nether_bricks: { id: 1 }, netherrack: { id: 2 } } },
        blockAt: () => ({ name: 'nether_bricks', boundingBox: 'block' })
      }
      const blazeEntity: any = { id: 91, name: 'blaze', position: new Vec3(85 + blazeDist, 77, 17), height: 1.8 }
      const BStub = {
        makeRadar: () => ({ charged: () => true, quietFor: () => 500, incoming: () => [], stop () {}, stats: { balls: 0, offMax: 0, offN: 0, offSum: 0, lagN: 0, lagSum: 0 } }),
        hasEffect: () => false,
        liveBlazes: () => [blazeEntity],
        seesMe: () => true,
        reachTo: () => blazeDist,
        blazeEye: (e: any) => e.position.offset(0, 1.5, 0),
        sweepRisk: () => false,
        frCount: () => 0,
        frSpendOk: () => false,
        drinkable: () => false,
        droppedRods: () => 0,
        fightMoves: () => ({ scafoldingBlocks: [], blocksCantBreak: new Set() }),
        boxRest: async (_s: any, _c: any, opts: any) => {
          boxCalls++
          boxOpts = opts
          return { rested: false, why: 'коробка не закрылась' }
        }
      }
      const ctx = cjsContext({
        Vec3,
        REACH: 2.95,
        OTHER_FOES: new Set(),
        gameClock: { now: () => fakeNow },
        goals: { GoalNear: class GoalNear {} },
        sleep: async (ms: number) => { fakeNow += ms },
        xyz: (p: any) => p,
        countOf: () => 0,
        knownEntities: () => [],
        isWeapon: (it: any) => !!it && /sword|axe/.test(it.name),
        flat: (a: any, b: any) => Math.hypot(a.x - b.x, a.z - b.z),
        plinthCells: () => [],
        onPlinth: () => false,
        climbCell: () => null,
        require: (id: string) => {
          if (id === './blaze') return BStub
          if (id === './blaze/wall') return { placeBlazeScreen: async () => ({ placed: 0 }) }
          if (id === './blaze/dodge') return { attachReflex: () => ({ active: () => false, dir: () => null, stop () {}, stats: {} }) }
          if (id === './pick') return { eyeOf: (b: any) => b.entity.position.offset(0, 1.62, 0), canHit: () => false }
          if (id === './combat') return { makeShield: () => ({ wear: async () => {}, raise: async (v: boolean) => { if (v) shieldRaised++ }, stats: { worn: true, raisedMs: 0 } }) }
          if (id === './items') return { bestWeapon: () => ({ name: 'iron_sword' }) }
          if (id === './actions') return { eat: async () => {} }
          return {}
        }
      })
      const meleeCamp = vm.runInNewContext(`${src}; meleeCamp`, ctx)
      const res = await meleeCamp({ bot }, { aborted: false }, {
        spawner: new Vec3(87, 77, 17),
        want: 2,
        deadline: fakeNow + 60000,
        dead: new Set()
      })
      return { bot, res, boxCalls, boxOpts, shieldRaised }
    }

    // Part A: close Blaze (<3.5 bl.) while burning without FR at hp=11.5 -> skips boxRest completely and bails under shield!
    const close = await runCase(3.0)
    assert.equal(close.boxCalls, 0, 'MUST NOT drop shield into boxRest when Blaze is <3.5 bl. away while burning without FR')
    assert.equal(close.res.bail, true, `must bail immediately under shield; res=${JSON.stringify(close.res)}`)
    assert.ok(close.shieldRaised >= 1, 'must raise shield before bailing')
    assert.match(String(close.res.stopped || ''), /огне без FR/)

    // Part B: ranged Blaze (6 bl.) while burning without FR at hp=11.5 -> 1 fast boxRest attempt with threat(-2 hp) & maxMs=12000, then immediate bail at hp<=12!
    const ranged = await runCase(6.0)
    assert.equal(ranged.boxCalls, 1, 'tries single fast boxRest at 6 bl. range')
    assert.equal(ranged.boxOpts?.maxAttempts, 1, 'burning no-FR boxRest must cap maxAttempts=1')
    assert.equal(ranged.boxOpts?.maxMs, 12000, 'burning no-FR boxRest must cap maxMs=12000')
    assert.equal(typeof ranged.boxOpts?.threat, 'function', 'burning no-FR boxRest must receive threat callback')
    ranged.bot.health = 9.5
    assert.equal(ranged.boxOpts.threat(), true, 'threat callback must fire on -2 HP drop')
    assert.equal(ranged.res.bail, true, 'must bail immediately at hp=11.5 <= 12 when fast boxRest fails')
    assert.ok(ranged.shieldRaised >= 1, 'must raise shield before bailing')
  })

  it('W190-4: travel.ts returnFromNether skips open flee(portalTrail) when sit.onFire=true at hp=9 after TACTICAL (w189-l3 s1)', async () => {
    const calls: Array<{ method: string; params: any }> = []
    const st: any = {
      dimension: 'the_nether',
      pos: { x: 56, y: 41, z: 35 },
      health: 9,
      food: 17,
      inventory: { stone_pickaxe: 4, iron_pickaxe: 1, netherrack: 200, cobbled_deepslate: 90 },
      tactics: { threatLevel: 0, state: {} }
    }
    const sit: any = { foes: 0, inLava: false, onFire: false, pickLeft: 500, surface: false }
    const c = campaign(st, sit, (method, params) => {
      calls.push({ method, params })
      if (method === 'recall') {
        return { state: { places: { 'портал (ад)': { x: 14, y: 40, z: 6, dimension: 'the_nether' } } } }
      }
      if (method === 'nether_tunnel') {
        st.pos = { x: 52, y: 41, z: 29 }
        return { rpcResult: { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' }, state: st, events: [] } }
      }
      if (method === 'flee') {
        st.pos = { x: 36, y: 41, z: 18 }
        return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
      }
      return {}
    }, { env: { ND_BLZ_RETRACE: '0', ND_NE_SEALED_APPROACH: '1', ND_EXIT_LOCAL: '0' } })

    await c.readMemory()
    // Call 1: TACTICAL tunnel moves >=4 bl. to (52,41,29)
    await c.returnFromNether()

    // Call 2 with sit.onFire=true at hp=9 -> MUST NOT launch open flee(portalTrail) while burning!
    sit.onFire = true
    calls.length = 0
    await c.returnFromNether()
    assert.equal(calls.some(x => x.method === 'flee'), false,
      `returnFromNether MUST NEVER run open flee(portalTrail) while sit.onFire=true; calls=${JSON.stringify(calls.map(x => x.method))}`)
  })

  it('W190-5: nether/enter.ts picks threshold side farthest from visible Piglin and aborts walkNear immediately on HP drop >=4 (w189-l3 s2)', async () => {
    const walkTargets: Array<{ x: number; y: number; z: number }> = []
    let nowMs = 10000
    const timers = new Map<number, () => void>()
    let nextTimerId = 1

    await withMockedModule('../src/nether/enter', {
      '../worlds': { ...require('../src/worlds'), worldOf: () => 'the_nether' },
      '../game-clock': {
        now: () => nowMs,
        setInterval: (fn: () => void) => {
          const id = nextTimerId++
          timers.set(id, fn)
          return id
        },
        clearInterval: (id: number) => { timers.delete(id) }
      },
      '../perception': { canSeePoint: () => true },
      './dig': {
        sleep: async () => {},
        inReach: () => true,
        clearCells: async () => ({ ok: true }),
        walkNear: async (session: any, ctl: any, target: any) => {
          walkTargets.push({ x: target.x, y: target.y, z: target.z })
          // Simulate Piglin hitting the unarmored bot 20 -> 15 HP mid-approach; fire the 150ms watch tick!
          session.bot.health = 15
          for (const fn of [...timers.values()]) fn()
          assert.equal(ctl.aborted, true, '150ms watch MUST abort proxyCtl immediately when HP drops by >=4')
          return { ok: false, error: 'aborted' }
        }
      },
      './walk': { walkToward: async () => ({ ok: false }) },
      './plan': {
        findFrames: () => [],
        rememberPortal: () => {},
        igniterShortfall: () => null
      },
      './frame': { portal: async () => ({ ok: false }) }
    }, async (enterMod) => {
      // Synthetic 2x3 lit nether_portal (axis='x') at x=10..11, y=64..66, z=10, floor at y=63
      const blockAt = (p: any) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
        if (y === 63) return { name: 'netherrack', boundingBox: 'block', getProperties: () => ({}) }
        if (z === 10 && x >= 10 && x <= 11 && y >= 64 && y <= 66) {
          return { name: 'nether_portal', boundingBox: 'empty', getProperties: () => ({ axis: 'x' }) }
        }
        return { name: 'air', boundingBox: 'empty', getProperties: () => ({}) }
      }
      const bot: any = {
        health: 20,
        food: 20,
        entity: { position: new Vec3(10.5, 64, 7.5) }, // closer to z=9 side!
        entities: {
          77: { id: 77, name: 'piglin', position: new Vec3(10.5, 64, 8.5), height: 1.95, isValid: true } // blocking z=9 side!
        },
        inventory: { items: () => [], slots: [] },
        pathfinder: { setGoal () {} },
        registry: { blocksByName: { nether_portal: { id: 90 } } },
        blockAt,
        findBlocks: () => [new Vec3(10, 64, 10)]
      }
      const res = await enterMod.enter({
        bot,
        mcData: { blocksByName: { nether_portal: { id: 90 } } },
        journal: { state: { places: {} } },
        log () {}
      }, { aborted: false, onAbort: [] }, { timeoutSeconds: 10 })

      assert.equal(walkTargets.length, 1, `must bail after 1st hit instead of looping all 4 spots; walkTargets=${JSON.stringify(walkTargets)}`)
      assert.equal(walkTargets[0].z, 11, `must approach z=11 side (farthest from Piglin at z=8.5), not closer z=9; got ${JSON.stringify(walkTargets[0])}`)
      assert.equal(res.went, false)
      assert.equal(res.stopped, 'удар у портала — ухожу в защиту')
    })
  })
})

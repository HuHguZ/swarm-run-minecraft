'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as gameClock from '../src/game-clock'

function patchExports (modPath: string, overrides: Record<string, any>): () => void {
  const resolved = require.resolve(modPath)
  const orig = require(modPath)
  const entry = require.cache[resolved]
  const origExports = entry?.exports
  const clone: Record<string, any> = {}
  for (const k of Object.keys(orig)) clone[k] = orig[k]
  Object.assign(clone, overrides)
  if (entry) entry.exports = clone
  return () => {
    if (entry) entry.exports = origExports
  }
}

describe('Wave 196 Nether progression & L3 fixes (behavioral)', () => {
  it('W196-1: bastion probes at 35 bl. (rejects >42) and sealedGold opens radius 18 / |dy|<=8 without Brute while keeping inTunnel with Brute', async () => {
    const runLoop = require('../src/bastion/run-loop') as typeof import('../src/bastion/run-loop')

    const runEntryProbe = async (distX: number) => {
      let boreCalls = 0
      const pos = new Vec3(0, 52, 0)
      const ctl: any = { aborted: false, onAbort: [] }
      const restoreNC = patchExports('../src/nether-cover', {
        blind: () => true,
        closedBore: async () => {
          boreCalls++
          ctl.aborted = true
          return { ok: false, moved: 0, down: 0, dug: 0, why: 'done' }
        }
      })
      const restoreTN = patchExports('../src/tunnel', {
        lowPicks: () => 1,
        lowUses: () => 120,
        highPickUses: () => 200,
        restockPicks: async () => 0,
        pickBudget: () => ({ craftable: 0 })
      })

      try {
        const bot: any = {
          entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
          game: { dimension: 'the_nether', minY: 0, height: 128 },
          world: { getColumn: () => null },
          registry: {
            blocksByName: new Proxy({}, { get: () => ({ id: 1 }) }),
            blocks: new Proxy({}, { get: () => ({ id: 1, name: 'netherrack' }) })
          },
          health: 20,
          food: 20,
          entities: {},
          inventory: {
            items: () => [{ name: 'stone_pickaxe', count: 1 }, { name: 'golden_boots', count: 1 }],
            slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots', count: 1 }]
          },
          blockAt: () => ({ name: 'netherrack', boundingBox: 'block', position: pos }),
          findBlocks: () => [],
          clearControlStates: () => {},
          pathfinder: { setGoal: () => {} }
        }
        const st: any = {
          gold: new Map(),
          chestSeen: new Map(),
          looted: new Set(),
          pred: new Map(),
          bricks: new Set(),
          skip: new Map(),
          probes: 0,
          sealed: true,
          sealedDone: false,
          notRecognized: false,
          surveyDug: 0
        }
        const bx: any = {
          session: { bot, mcData: { blocksByName: {} } },
          bot,
          ctl,
          st,
          p: { gold: 32 },
          wantPearls: 12,
          wantObs: 10,
          wantFire: 0,
          gold0: 0,
          pearls0: 0,
          obs0: 0,
          fire0: 0,
          center: new Vec3(distX, 52, 0),
          deadline: gameClock.now() + 90000,
          barter: false,
          trade: { done: false, traded: 0 },
          ret: null
        }
        await runLoop.mineLoop(bx)
        return { boreCalls, notRecognized: !!st.notRecognized, probes: st.probes }
      } finally {
        restoreNC()
        restoreTN()
      }
    }

    const at35 = await runEntryProbe(35)
    assert.equal(at35.boreCalls, 1, 'bastion at 35 bl. must run probe 1 instead of exiting at >32 bl.')
    assert.equal(at35.probes, 1, 'bastion at 35 bl. must increment st.probes to 1')

    const at46 = await runEntryProbe(46)
    assert.equal(at46.boreCalls, 0, 'bastion at 46 bl. (>42) still defers approach to stages/nether')
    assert.equal(at46.probes, 0, 'bastion at 46 bl. must not run any probe')
    assert.equal(at46.notRecognized, true, 'bastion at 46 bl. marks notRecognized')

    // Part B: sealed-gold/route openEntryRadius = 18 & |dy| <= 8 without Brute; inTunnel = true with Brute <= 24 bl.
    const routeMod = require('../src/bastion/sealed-gold/route') as typeof import('../src/bastion/sealed-gold/route')
    const runSgRoute = async (withBrute: boolean) => {
      const me = new Vec3(10, 50, 10)
      let reachRadius: number | null = null
      let plannedStarts: any[] = []
      const bot: any = {
        entity: { position: me, yaw: 0, pitch: 0, onGround: true },
        health: 20,
        food: 20,
        entities: withBrute
          ? { 7: { id: 7, name: 'piglin_brute', isValid: true, position: new Vec3(24, 50, 10) } }
          : {},
        inventory: { items: () => [], slots: [] },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        clearControlStates: () => {},
        pathfinder: { setGoal: () => {} }
      }
      const SL: any = {
        AIR: 0,
        UNKNOWN: 3,
        key: (x: number, y: number, z: number) => `${x},${y},${z}`,
        keyV: (p: any) => `${p.x},${p.y},${p.z}`,
        bodyCells: () => [me],
        classOf: () => 0,
        worldView: () => ({ cls: () => 0 }),
        reachCells: (_v: any, _p: any, opts: any) => {
          reachRadius = opts.radius
          return [
            { x: 10, y: 50, z: 10, d: 0 },
            { x: 24, y: 56, z: 10, d: 14 }, // |dy| = 6 (allowed <= 8)
            { x: 25, y: 60, z: 10, d: 16 }  // |dy| = 10 (filtered > 8)
          ]
        },
        adjacentGoal: () => () => false,
        manhattan: () => () => 5,
        fillerCount: () => 32,
        plan: (opts: any) => {
          plannedStarts = Array.isArray(opts) ? opts : (opts?.starts || [])
          return { ok: false, path: [], nodes: 0 }
        }
      }
      const S: any = {
        honest: true,
        own: new Set(),
        exposed: true,
        walkFails: 0,
        badStarts: new Set(),
        view: null
      }
      const st: any = {
        sealed: true,
        goldless: false,
        pred: new Map(),
        skip: new Map(),
        sealedState: S
      }
      const tk: any = {
        tg: [{ k: '28,56,10', pos: new Vec3(28, 56, 10), rank: 0 }],
        minRank: 0
      }
      const restoreNC2 = patchExports('../src/nether-cover', { blind: () => false })
      try {
        await routeMod.sgRoute({
          bot, session: { bot }, ctl: { aborted: false, onAbort: [] }, st, S, SL,
          deadline: gameClock.now() + 60000
        } as any, tk)
      } finally {
        restoreNC2()
      }
      return { reachRadius, plannedStarts }
    }

    const noBrute = await runSgRoute(false)
    assert.equal(noBrute.reachRadius, 18, 'without Brute, openEntryRadius must widen to 18')
    assert.ok(noBrute.plannedStarts.some(s => s.x === 24 && s.y === 56), 'cell at |dy|=6 must be accepted')
    assert.ok(!noBrute.plannedStarts.some(s => s.x === 25 && s.y === 60), 'cell at |dy|=10 must still be excluded')

    const withBrute = await runSgRoute(true)
    assert.equal(withBrute.reachRadius, null, 'with Brute <= 24 bl., inTunnel must skip open reachCells')
    assert.equal(withBrute.plannedStarts.length, 1, 'with Brute <= 24 bl., tunnel starts strictly from current cell')
    assert.equal(withBrute.plannedStarts[0].x, 10)
  })

  it('W196-2: blaze boxRest finishes healing inside sealed box despite -2 HP fire burn & external Blaze <3.5 bl., while still aborting on unsealed threat or wall breach', async () => {
    const bunker = require('../src/blaze/bunker') as typeof import('../src/blaze/bunker')
    const origSetTimeout = global.setTimeout

    const makeBot = (hp: number) => ({
      entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, velocity: new Vec3(0, 0, 0) },
      health: hp,
      food: 18,
      heldItem: { name: 'iron_sword' },
      inventory: { items: () => [{ name: 'cobblestone', count: 32 }, { name: 'bread', count: 6 }, { name: 'iron_sword', count: 1 }] },
      blockAt: (p: { y: number }) => p.y < 64
        ? { name: 'netherrack', boundingBox: 'block' }
        : { name: 'air', boundingBox: 'empty' },
      clearControlStates: () => {},
      equip: async () => {},
      pathfinder: { setGoal: () => {} }
    })

    // Case A: sealed box survives residual fire ticks (12 -> 11 -> 10, triggering threat()) + external Blaze (<3.5 bl.) and heals to 16
    const botA: any = makeBot(12)
    const hpTrace = [11, 10, 11, 13, 15, 16]
    let tickIdx = 0
    let boxBuilt = false
    const restoreBuild = patchExports('../src/build', { pickFiller: () => ({ name: 'cobblestone', count: 32 }) })
    const restoreActions = patchExports('../src/actions', {
      eat: async () => { botA.food = 20; return { ate: true } },
      collectNearbyDrops: async () => {}
    })
    const restoreEyes = patchExports('../src/perception/eyes', { knownEntities: () => [] })
    const restorePick = patchExports('../src/pick', { canHit: () => false })
    let restoreFortify = patchExports('../src/fortify', {
      boxIn: async () => { boxBuilt = true; return { sealed: true, placed: 5, cell: new Vec3(0, 64, 0), plan: [] } },
      enclosure: () => {
        if (boxBuilt && tickIdx < hpTrace.length) botA.health = hpTrace[tickIdx++]
        return { sealed: true, walls: 4, roof: true }
      },
      breakOut: async () => ({ ok: true, outside: null, steps: [] })
    })

    try {
      const resA = await bunker.boxRest(
        { bot: botA },
        { aborted: false, onAbort: [] },
        {
          toward: new Vec3(6, 64, 0),
          until: 16,
          maxMs: 12000,
          maxAttempts: 1,
          // Exact W190-3 threat predicate: false during build, then fires at -2 HP (12 -> 10) AND external Blaze (<3.5 bl.) after sealing
          threat: () => botA.health <= 10 || boxBuilt
        }
      )
      assert.equal(resA.rested, true, `sealed box must finish healing instead of aborting on threat(): ${JSON.stringify(resA)}`)
      assert.ok(botA.health >= 16, `expected healed hp >= 16, got ${botA.health}`)

      // Case B: unsealed build MUST still abort immediately on threat() (preserving W190-3)
      const botB: any = makeBot(12)
      let boxInCalled = 0
      restoreFortify()
      restoreFortify = patchExports('../src/fortify', {
        boxIn: async () => { boxInCalled++; return { sealed: true, placed: 5, cell: new Vec3(0, 64, 0), plan: [] } },
        enclosure: () => ({ sealed: true, walls: 4, roof: true }),
        breakOut: async () => ({ ok: true, outside: null, steps: [] })
      })
      const resB = await bunker.boxRest(
        { bot: botB },
        { aborted: false, onAbort: [] },
        { until: 16, maxMs: 12000, maxAttempts: 1, threat: () => true }
      )
      assert.equal(resB.rested, false)
      assert.equal(resB.threat, true, 'unsealed build must still abort immediately on threat()')
      assert.equal(boxInCalled, 0)

      // Case C: wall breach inside sealed box aborts healing
      const botC: any = makeBot(12)
      let encCalls = 0
      restoreFortify()
      restoreFortify = patchExports('../src/fortify', {
        boxIn: async () => ({ sealed: true, placed: 5, cell: new Vec3(0, 64, 0), plan: [] }),
        enclosure: () => {
          encCalls++
          return encCalls === 1 ? { sealed: true, walls: 4, roof: true } : { sealed: false, walls: 3, roof: true }
        },
        breakOut: async () => ({ ok: true, outside: null, steps: [] })
      })
      const resC = await bunker.boxRest(
        { bot: botC },
        { aborted: false, onAbort: [] },
        { until: 16, maxMs: 12000, maxAttempts: 1, threat: () => false }
      )
      assert.equal(resC.rested, false, 'wall breach inside box must abort sealed healing')
    } finally {
      restoreFortify()
      restoreBuild()
      restoreActions()
      restoreEyes()
      restorePick()
      global.setTimeout = origSetTimeout
    }
  })

  it('W196-3: fortress walkLeg rejects y<=34 lava sea level and clamps maxDropDown<=2, allowParkour=false, allowSprinting=false', async () => {
    const legs = require('../src/fortress/legs') as typeof import('../src/fortress/legs')

    // Case A: y <= 31 (lava sea) and y <= 34 with lava near feet are rejected immediately
    const lavaBot: any = {
      entity: { position: new Vec3(100, 33, 20), onGround: true },
      blockAt: (p: any) => p.x === 101 && p.y === 32 ? { name: 'lava', boundingBox: 'empty' } : { name: 'netherrack', boundingBox: 'block' },
      pathfinder: { movements: { maxDropDown: 4, allowParkour: true, allowSprinting: true }, setGoal: () => {} }
    }
    const lowRes = await legs.walkLeg(lavaBot, { aborted: false, onAbort: [] }, 116, 20, gameClock.now() + 20000)
    assert.equal(lowRes.ok, false)
    assert.match(String(lowRes.error || ''), /y=33<=34/)

    const deepBot: any = {
      entity: { position: new Vec3(100, 30, 20), onGround: true },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
      pathfinder: { movements: { maxDropDown: 4, allowParkour: true, allowSprinting: true }, setGoal: () => {} }
    }
    const deepRes = await legs.walkLeg(deepBot, { aborted: false, onAbort: [] }, 116, 20, gameClock.now() + 20000)
    assert.equal(deepRes.ok, false)
    assert.match(String(deepRes.error || ''), /y=30<=34/)

    // Case A2: dry terrain at y = 32 without lava still allows upward ascent (+12)
    const { EventEmitter } = require('node:events')
    const rawGoto = require('mineflayer-pathfinder/lib/goto')
    const dryBot: any = new EventEmitter()
    dryBot.entity = { position: new Vec3(0.5, 32, 0.5), onGround: true }
    dryBot.blockAt = () => ({ name: 'air', boundingBox: 'empty' })
    dryBot.pathfinder = {
      thinkTimeout: 5000,
      isMoving: () => false,
      goto: (g: any) => rawGoto(dryBot, g),
      setGoal: (g: any) => {
        if (!g) return
        setTimeout(() => {
          dryBot.entity.position = new Vec3(16.5, g.y ?? 32, 0.5)
          dryBot.emit('goal_reached')
        }, 10)
      }
    }
    const dryRes = await legs.walkLeg(dryBot, { aborted: false, onAbort: [] }, 16, 0, gameClock.now() + 5000)
    assert.equal(dryRes.ok, true, 'dry y=32 fortress ascent must still succeed')
    assert.equal(dryRes.up, 12, 'dry y=32 fortress ascent must climb +12')

    // Case B: y = 50 clamps movements during walk and restores them in finally
    const mv = { maxDropDown: 4, allowParkour: true, allowSprinting: true }
    let observedMv: any = null
    const ctl = { aborted: false, onAbort: [] as (() => void)[] }
    const safeBot: any = {
      entity: { position: new Vec3(100, 50, 20), onGround: true, velocity: new Vec3(0, 0, 0) },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
      clearControlStates: () => {},
      pathfinder: {
        movements: mv,
        setGoal: (g: any) => {
          if (g && !observedMv) {
            observedMv = { ...mv }
            ctl.aborted = true
            for (const fn of ctl.onAbort) { try { fn() } catch {} }
          }
        }
      },
      on: () => {},
      removeListener: () => {}
    }
    await legs.walkLeg(safeBot, ctl, 116, 20, gameClock.now() + 250).catch(() => {})
    assert.ok(observedMv, 'walkLeg must invoke pathfinder with clamped movements')
    assert.equal(observedMv.maxDropDown, 2, 'walkLeg must clamp maxDropDown <= 2')
    assert.equal(observedMv.allowParkour, false, 'walkLeg must disable allowParkour')
    assert.equal(observedMv.allowSprinting, false, 'walkLeg must disable allowSprinting')
    assert.equal(mv.maxDropDown, 4, 'walkLeg must restore maxDropDown in finally')
    assert.equal(mv.allowParkour, true, 'walkLeg must restore allowParkour in finally')
    assert.equal(mv.allowSprinting, true, 'walkLeg must restore allowSprinting in finally')
  })

  it('W196-4: ne_recover escalates observe cost exponentially so repeated observe failures yield to portal/explore instead of looping 12x', async () => {
    const ng = require('../src/nether-no-giveup') as typeof import('../src/nether-no-giveup')
    const prevEnv = process.env.ND_NE_NO_GIVEUP
    process.env.ND_NE_NO_GIVEUP = '1'
    const restoreEyes = patchExports('../src/perception/eyes', {
      entities: () => [],
      seesNow: () => true,
      knownEntities: () => [],
      recentSound: () => []
    })
    const restoreNether = patchExports('../src/nether', {
      enter: async () => ({ ok: false, error: 'portal blocked' })
    })
    const restoreActions = patchExports('../src/actions', {
      explore: async () => ({ ok: false, error: 'no path' })
    })

    try {
      const pos = new Vec3(40, 46, -17)
      const bot: any = {
        version: '1.21.11',
        entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        health: 20,
        food: 20,
        game: { dimension: 'the_nether' },
        entities: {},
        inventory: { items: () => [], slots: [] },
        blockAt: (p: any) => {
          if (p.y <= 45) return { name: 'netherrack', boundingBox: 'block', position: p }
          return { name: 'air', boundingBox: 'empty', position: p }
        },
        findBlocks: () => [],
        look: async () => {},
        waitForTicks: async () => {},
        clearControlStates: () => {},
        stopDigging: () => {},
        pathfinder: { setGoal: () => {} }
      }
      const session: any = { bot, mcData: { blocksByName: { nether_portal: { id: 90 } } } }
      const portal = { x: 40, y: 34, z: -17 }

      // Run 7 consecutive stuck cycles: observe must escalate exponentially (1 -> 106 -> 226 -> 466)
      // and NEVER dominate 5+ cycles in a row (W195 L3 s3 looped observe 11x straight to BLOCKER).
      const chosenKinds: string[] = []
      const observeCosts: number[] = []
      for (let i = 0; i < 7; i++) {
        const res: any = await ng.recoverNether(session, { aborted: false, onAbort: [] }, { portal, timeoutSeconds: 10 })
        chosenKinds.push(res.chosen?.kind || 'none')
        const obs = (res.candidates || []).find((c: any) => c.kind === 'observe')
        if (obs) observeCosts.push(obs.cost)
      }
      const uniqueObsCosts = [...new Set(observeCosts)]
      assert.ok(chosenKinds.includes('portal'), `portal candidate must be tried: ${JSON.stringify(chosenKinds)}`)
      assert.ok(chosenKinds.includes('explore'), `explore must win once observe escalates: ${JSON.stringify(chosenKinds)}`)
      assert.ok(uniqueObsCosts.includes(1), `first observe must cost 1: ${JSON.stringify(observeCosts)}`)
      assert.ok(uniqueObsCosts.some(c => c >= 100), `failed observe must escalate >=100 (exponential): ${JSON.stringify(observeCosts)}`)
      assert.ok(chosenKinds.filter(k => k === 'observe').length <= 3, `observe must not loop 5+ times in 7 cycles: ${JSON.stringify(chosenKinds)}`)
    } finally {
      if (prevEnv === undefined) delete process.env.ND_NE_NO_GIVEUP
      else process.env.ND_NE_NO_GIVEUP = prevEnv
      restoreEyes()
      restoreNether()
      restoreActions()
    }
  })

  it('W196-5: mixed planks (3 jungle + 1 oak) are NOT craftable as crafting_table and trigger stem mining instead of looping craft(crafting_table)', async () => {
    const supply = require('../src/campaign/nether-supply') as typeof import('../src/campaign/nether-supply')

    assert.equal(supply.maxSingleSpeciesPlanks({ jungle_planks: 3, oak_planks: 1 }), 3)
    assert.equal(supply.canCraftTableFromWood({ jungle_planks: 3, oak_planks: 1 }, 0), false)
    assert.equal(supply.canCraftTableFromWood({ jungle_planks: 3, oak_planks: 1, crimson_stem: 1 }, 2), true)
    assert.equal(supply.canCraftTableFromWood({ oak_planks: 4, birch_planks: 1, spruce_planks: 1 }, 2), false)

    const mixedState = {
      dimension: 'the_nether',
      health: 20,
      inventory: { jungle_planks: 3, oak_planks: 1, stick: 4, cobblestone: 10 },
      pickSwings: 0
    }
    assert.equal(supply.pickCraftable(mixedState), false, 'mixed 3 jungle + 1 oak cannot craft crafting_table in prismarine-recipe')

    const inv: Record<string, number> = { jungle_planks: 3, oak_planks: 1, stick: 4, cobblestone: 10 }
    let swings = 0
    const calls: string[] = []
    const res = await supply.replenishNetherTools({
      observe: async () => ({ dimension: 'the_nether', health: 20, inventory: { ...inv }, pickSwings: swings }),
      act: async (method, params) => {
        calls.push(`${method}:${String(params.block || '')}`)
        if (method === 'mine' && String(params.block || '').includes('crimson_stem')) {
          inv.crimson_stem = (inv.crimson_stem || 0) + 1
          return { status: 'done' }
        }
        return { status: 'done' }
      },
      craft: async (item, count) => {
        calls.push(`craft:${item}:${count}`)
        if (item === 'crimson_planks' && (inv.crimson_stem || 0) >= 1) {
          inv.crimson_stem -= 1
          inv.crimson_planks = (inv.crimson_planks || 0) + 4
          return true
        }
        if (item === 'crafting_table') {
          const sp = Object.entries(inv).find(([k, v]) => /_planks$/.test(k) && v >= 4)
          if (!sp) return false
          inv[sp[0]] -= 4
          inv.crafting_table = (inv.crafting_table || 0) + 1
          return true
        }
        if (item === 'stone_pickaxe' && (inv.crafting_table || 0) >= 1 && (inv.stick || 0) >= 2 && (inv.cobblestone || 0) >= 3) {
          inv.stick -= 2
          inv.cobblestone -= 3
          inv.stone_pickaxe = (inv.stone_pickaxe || 0) + 1
          swings += 131
          return true
        }
        return false
      },
      now: () => 1000,
      interrupted: () => false,
      log: () => {}
    })

    assert.equal(res.ready, true, `replenishNetherTools should mine 1 stem and craft pickaxe: ${JSON.stringify({ res, calls })}`)
    const mineStemIdx = calls.findIndex(c => c === 'mine:crimson_stem,warped_stem')
    const craftTableIdx = calls.findIndex(c => c.startsWith('craft:crafting_table:'))
    assert.ok(mineStemIdx >= 0, `must mine stem when planks are mixed (3+1): ${JSON.stringify(calls)}`)
    assert.ok(craftTableIdx > mineStemIdx, `must NOT attempt craft:crafting_table before mining stem: ${JSON.stringify(calls)}`)
  })
})

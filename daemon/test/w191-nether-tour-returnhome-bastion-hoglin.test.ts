'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import '../src/speedrun-defaults'
import { emptyWorld, fact } from '../src/core/world-state'
import { speedrunRegistry } from '../src/core/speedrun'
import { campaign } from './campaign-fixture'

// Wave 191 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W191-1: speedrun.ts ReturnHomeForSupply retryCondition ignores Fact.at timestamp drift on same cell
//    (fixing 41,238-line deadlock in w190-l3/s1) while reopening on >=8 bl. move or portal_position.value change.
// 2. W191-2: bastion/run.ts releases bot.dig immediately on ctl.onAbort & closeRun and delegates stale wrapper calls
//    directly to rawDig, never leaking BASTION_SEARCH_SUPPLY into later ReturnHomeForSupply tunnels.
// 3. W191-3: travel.ts returnFromNether passes ironOk:true to fallback nether_tunnel and runs a bounded walkOnly goto
//    leg when BASTION_SEARCH_SUPPLY blocks tunneling far from bastions, while still refusing open walk near bastions.
// 4. W191-4: fortress/tour.ts escapes an already-visited fortress deck (visited.length=10 along +Z, w190-l25/s1)
//    by probing unexplored cardinal branches (+X/-X/-Z) and rotating across calls via _ndTourProbed.
// 5. W191-5: nether-cover.ts coverHere pillars up 3 blocks via build.towerUp when a Hoglin prevents sealing
//    (w190-l3/s2), returning { ok: true, sealed: true, how: 'столб от хоглина' }.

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

describe('Wave 191 Nether: tour cardinal escape, ReturnHome deadlock/dig-leak & Hoglin pillar', () => {
  it('W191-1: speedrun.ts ReturnHomeForSupply retryCondition ignores Fact.at drift on same cell, reopens on move or value change (w190-l3 s1)', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const strat = reg.get('ReturnHomeForSupply')
    assert.ok(strat && typeof strat.retryCondition === 'function', 'ReturnHomeForSupply has retryCondition')

    const failed = emptyWorld()
    failed.dimension = 'the_nether'
    failed.position = { x: 30, y: 42, z: 66 }
    failed.inventory = { iron_pickaxe: 1, netherrack: 33 }
    failed.facts = {
      nether_portal: fact(true, 'observed', 1000),
      portal_position: fact({ x: 1, y: 74, z: 7 }, 'observed', 1000)
    }

    // Only Fact.at changed (every observe() bumps timestamp!) -> MUST return false so quarantine holds!
    const sameNextTick = {
      ...failed,
      facts: {
        nether_portal: fact(true, 'observed', 1025),
        portal_position: fact({ x: 1, y: 74, z: 7 }, 'observed', 1025)
      }
    }
    assert.equal(strat!.retryCondition!(failed, sameNextTick), false,
      'Fact.at timestamp change on same cell MUST NOT reopen ReturnHomeForSupply quarantine')

    // Actual portal_position.value change -> MUST return true!
    const newPortal = {
      ...failed,
      facts: {
        ...failed.facts,
        portal_position: fact({ x: 50, y: 64, z: -20 }, 'observed', 2000)
      }
    }
    assert.equal(strat!.retryCondition!(failed, newPortal), true,
      'changed portal_position.value must reopen ReturnHomeForSupply')

    // Moved >= 8 blocks -> MUST return true!
    const moved = { ...sameNextTick, position: { x: 20, y: 42, z: 66 } }
    assert.equal(strat!.retryCondition!(failed, moved), true,
      'moving >=8 bl. must reopen ReturnHomeForSupply')
  })

  it('W191-2: bastion/run.ts restores bot.dig on ctl.onAbort/closeRun and passes through stale wrapper calls to rawDig (w190-l3 s1)', async () => {
    const runMod = require('../src/bastion/run')
    let rawCalls = 0
    const rawDig = async () => { rawCalls++; return 'dug' }
    const bot: any = Object.assign(new EventEmitter(), {
      _client: new EventEmitter(),
      health: 20,
      entity: { position: new Vec3(30, 42, 66) },
      heldItem: { name: 'iron_pickaxe', maxDurability: 250, durabilityUsed: 235 },
      inventory: {
        items: () => [{ name: 'iron_pickaxe', count: 1, maxDurability: 250, durabilityUsed: 235 }]
      },
      dig: rawDig,
      setControlState () {}
    })
    const ctl: any = { aborted: false, onAbort: [] as Array<() => void> }
    const bx: any = {
      session: { bot, mcData: { blocksByName: { netherrack: { name: 'netherrack', material: 'mineable/pickaxe' } } } },
      bot,
      ctl,
      mode: 'mine',
      st: { pred: new Map(), gold: new Map(), supplyNeeded: false },
      lastHp: 20
    }

    runMod.watchDamage(bx)
    const wrappedDig = bot.dig
    assert.notEqual(wrappedDig, rawDig, 'watchDamage installs bastion dig wrapper')

    // While active, digging netherrack with low iron_pickaxe (15 uses left) throws BASTION_SEARCH_SUPPLY
    await assert.rejects(
      () => bot.dig({ name: 'netherrack', material: 'mineable/pickaxe' }),
      /BASTION_SEARCH_SUPPLY/
    )

    // Simulate TACTICAL abort: onAbort fires IMMEDIATELY before closeRun
    ctl.aborted = true
    for (const fn of ctl.onAbort) fn()
    assert.equal(bot.dig, rawDig, 'ctl.onAbort MUST restore bot.dig immediately')

    // Even if another intent captured wrappedDig before abort and calls it later, it MUST pass straight to rawDig!
    const resAfterAbort = await wrappedDig.call(bot, { name: 'netherrack', material: 'mineable/pickaxe' })
    assert.equal(resAfterAbort, 'dug')
    assert.equal(rawCalls, 1, 'stale wrappedDig after abort/closeRun MUST delegate directly to rawDig, never throw BASTION_SEARCH_SUPPLY')

    runMod.closeRun(bx)
    assert.equal(bot.dig, rawDig)
  })

  it('W191-3: travel.ts returnFromNether passes ironOk:true and walks safely when BASTION_SEARCH_SUPPLY blocks far from bastions (w190-l3 s1)', async () => {
    const calls: Array<{ method: string; params: any }> = []
    const st: any = {
      dimension: 'the_nether',
      pos: { x: 30, y: 42, z: 66 },
      health: 20,
      food: 17,
      inventory: { iron_pickaxe: 1, netherrack: 33, bread: 2 },
      tactics: { threatLevel: 0, state: {} }
    }
    const sit: any = { foes: 0, inLava: false, onFire: false, pickLeft: 15, surface: false }
    const c = campaign(st, sit, (method, params) => {
      calls.push({ method, params })
      if (method === 'recall') {
        return { state: { places: { 'портал (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' } } } }
      }
      if (method === 'nether_tunnel') {
        return {
          rpcResult: {
            status: 'done',
            detail: { ok: false, segs: 0, dug: 0, why: 'не сломал netherrack: BASTION_SEARCH_SUPPLY: preserve iron_pickaxe reserve' },
            state: st,
            events: []
          }
        }
      }
      if (method === 'goto') {
        st.pos = { x: 12, y: 55, z: 30 }
        return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
      }
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    }, { env: { ND_BLZ_RETRACE: '0', ND_NE_SEALED_APPROACH: '1', ND_EXIT_LOCAL: '0', ND_BURROW: '0' } })

    await c.readMemory()
    // Far from any bastion (known.bastions empty) -> MUST pass ironOk:true AND take a walking goto leg!
    await c.returnFromNether()
    const tunnels = calls.filter(x => x.method === 'nether_tunnel')
    assert.ok(tunnels.length >= 1, 'attempted nether_tunnel')
    assert.ok(tunnels.every(x => x.params?.ironOk === true), `all home nether_tunnel calls MUST pass ironOk:true; got ${JSON.stringify(tunnels)}`)
    const walkCall = calls.find(x => x.method === 'goto')
    assert.ok(walkCall, `must take controlled walking goto leg when BASTION_SEARCH_SUPPLY blocks home tunnel far from bastions; calls=${JSON.stringify(calls.map(x => x.method))}`)
  })

  it('W191-4: fortress/tour.ts escapes an already-visited fortress deck by probing unexplored cardinal branches via _ndTourProbed (w190-l25 s1)', async () => {
    const probedTargets: Array<{ x: number; z: number }> = []
    let nowMs = 100000

    await withMockedModule('../src/fortress/tour', {
      '../game-clock': { now: () => nowMs },
      '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether', portalKey: () => 'портал (ад)' },
      '../movement': { xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      '../sight': { seesBlock: () => true },
      '../perception/senses': { pieArcs: () => [], heard: () => [] },
      './look': {
        PLACE: 'крепость (ад)',
        log: () => {},
        rememberSpawner: () => {},
        placeOf: () => ({ x: -9, y: 58, z: 112, dimension: 'the_nether' }),
        // Only local already-visited bricks visible from (-9,58,112)
        look: () => ({
          seen: 4,
          seenList: [new Vec3(-9, 57, 112), new Vec3(-9, 57, 113), new Vec3(-9, 57, 114), new Vec3(-9, 57, 115)],
          spawners: null,
          blazes: null,
          blazeList: []
        })
      },
      './legs': {
        keepBlocks: async () => {},
        needsBurnBail: () => false,
        climbWalk: async () => ({ ok: false, error: 'blocked' }),
        climbTo: async (session: any, _ctl: any, target: any) => {
          probedTargets.push({ x: Math.round(target.x), z: Math.round(target.z) })
          // Advance 12 bl. toward the probed cardinal target
          const me = session.bot.entity.position
          const dx = target.x - me.x, dz = target.z - me.z, d = Math.hypot(dx, dz) || 1
          session.bot.entity.position = new Vec3(me.x + (dx / d) * 12, me.y, me.z + (dz / d) * 12)
          return { ok: true }
        },
        legTo: async (session: any, _ctl: any, x: number, z: number) => {
          probedTargets.push({ x, z })
          return { ok: false, error: 'blocked' }
        }
      }
    }, async (tourMod) => {
      const bot: any = {
        health: 20,
        food: 18,
        entity: { position: new Vec3(-9, 58, 112) },
        inventory: { items: () => [], slots: [] },
        findBlocks: () => [],
        blockAt: (p: any) => {
          if (Math.floor(p.y) === 57) return { name: 'nether_bricks', boundingBox: 'block' }
          return { name: 'air', boundingBox: 'empty' }
        }
      }
      // Pre-populate visited along +Z (112..192) so visited.length === 10 (> 5, exact w190-l25/s1 trap!)
      const visitedPoints = Array.from({ length: 10 }, (_, k) => new Vec3(-9, 58, 112 + k * 9))
      const session: any = {
        bot,
        mcData: {},
        journal: { state: { places: {} } },
        _ndTourVisited: { world: 'the_nether', points: visitedPoints, views: visitedPoints.map(p => p.clone()) }
      }

      const res = await tourMod.tour(session, { aborted: false }, { deadline: nowMs + 120000, hops: 4, pie: true })
      assert.ok(probedTargets.length >= 1, `must probe an unexplored cardinal branch even when visited.length=10; hops=${JSON.stringify(res.hops)}`)
      // Must NOT probe +Z (z > 120) since +Z is already thoroughly visited! Must pick +X, -X, or -Z!
      const firstProbe = probedTargets[0]
      assert.ok(firstProbe.z <= 112, `first cardinal probe MUST avoid already-visited +Z branch; got ${JSON.stringify(firstProbe)}`)
      assert.ok(bot.entity.position.distanceTo(new Vec3(-9, 58, 112)) >= 8, `bot must actually move off the stalled deck cell; pos=${JSON.stringify(bot.entity.position)} probes=${JSON.stringify(probedTargets)} hops=${JSON.stringify(res.hops)}`)
      assert.ok(session._ndTourProbed?.entries?.length >= 1, 'must record probed direction in _ndTourProbed for rotation')
    })
  })

  it('W191-5: nether-cover.ts coverHere pillars up 3 blocks when Hoglin prevents sealing (w190-l3 s2)', async () => {
    let towerHeight = 0
    await withMockedModule('../src/nether-cover', {
      './game-clock': { now: () => 50000 },
      './movement': { sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
      './lava-nav': { on: () => false, sealOpened: async () => false, rewind: () => {} },
      './fortify': { feetCell: (b: any) => b.entity.position.floored() },
      './navigation/geometry': { supportAt: () => null },
      './cast': { hearLava: () => [] },
      './endportal-descent': {
        SPIRAL: [[1, 0], [0, 1], [-1, 0], [0, -1]],
        seen: (bot: any, p: any) => bot.blockAt(p),
        waterSource: () => false,
        placeAt: async () => false // Hoglin blocks/knocks back wall placement -> left > 0!
      },
      './build': {
        towerUp: async (bot: any, _ctl: any, h: number) => {
          towerHeight = h
          bot.entity.position = bot.entity.position.offset(0, h, 0)
          return { ok: true, placed: h }
        }
      }
    }, async (coverMod) => {
      const bot: any = {
        health: 20,
        food: 20,
        entity: { position: new Vec3(50, 48, -37), isOnFire: false, effects: {} },
        entities: {
          55: { id: 55, name: 'hoglin', position: new Vec3(52, 48, -37), isValid: true }
        },
        inventory: { items: () => [{ name: 'netherrack', count: 64 }, { name: 'iron_pickaxe', count: 1 }] },
        registry: { effectsByName: {} },
        blockAt: (p: any) => {
          if (Math.floor(p.y) <= 47) return { name: 'netherrack', boundingBox: 'block' }
          return { name: 'air', boundingBox: 'empty' }
        }
      }
      const res = await coverMod.coverHere({ bot }, { aborted: false })
      assert.equal(towerHeight, 3, 'must pillar up 3 blocks to escape Hoglin reach')
      assert.equal(res.ok, true)
      assert.equal(res.sealed, true)
      assert.equal(res.how, 'столб от хоглина')
    })
  })
})

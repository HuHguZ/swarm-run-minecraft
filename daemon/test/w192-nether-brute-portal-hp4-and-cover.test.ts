'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import '../src/speedrun-defaults'
import { campaign } from './campaign-fixture'

// Wave 192 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W192-1: bastion/sealed-gold/route.ts forces inTunnel=true (strictly from me, zero walkUnlessBrute courtyard march)
//    when a Piglin Brute is within 24 bl. or remembered nearby in honest sealed mode (w191-l25/s1@21.5m).
// 2. W192-2: travel.ts returnFromNether refuses blind portal(enter) off a high cliff (y=79->74, dist=18) or at 40 bl.
//    with 0 pickaxes (w191-l3/s1 & w191-l25/s2), while keeping portal(enter) at <=20 bl. on flat ground.
// 3. W192-3: nether/walk.ts in Nether with 0 pickaxes at y>=65 clamps maxDropDown=1, canDig=false, restores movements,
//    and aborts cleanly on HP drop >=4.
// 4. W192-4: travel.ts returnFromNether at hp=4 without gold armor & 8 bl. from portal skips open flee(portalTrail),
//    and uses closed nether_tunnel (tunnelMinDist=4) instead of open goto into Piglins (w191-l3/s3@49.7m).
// 5. W192-5: nether-cover.ts coverHere sorts wall placement toward distant Blaze (18 bl.) first so line of fire
//    is blocked before back walls (w191-l25/s3).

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

describe('Wave 192 Nether: Brute sealed entry, high-cliff portal guard, hp=4 home tunnel & Blaze wall-first cover', () => {
  it('W192-1: bastion/sealed-gold/route.ts forces inTunnel from me (0 walkUnlessBrute) when Piglin Brute is within 24 bl. (w191-l25 s1)', async () => {
    let walkCalls = 0
    let reachCalls = 0
    let plannedStarts: any[] = []

    await withMockedModule('../src/bastion/sealed-gold/route', {
      '../take-gold-block': {
        log: () => {},
        sleep: async () => {},
        xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }),
        mobs: (_bot: any, name: string) => name === 'piglin_brute'
          ? [{ id: 88, name: 'piglin_brute', position: new Vec3(-104, 56, 3) }]
          : [],
        seesMob: () => true,
        goals: { GoalBlock: class GoalBlock {} },
        gameClock: { now: () => 10000, wall: { now: () => 10000 } },
        angerSet: () => new Set(),
        Vec3
      },
      '../booth-trade': {
        walkUnlessBrute: async () => { walkCalls++; return { ok: false, error: 'brute' } }
      },
      '../defense': {
        burrow: async () => ({ ok: false, why: 'mock' }),
        sealBody: async () => {},
        hunker: async () => false,
        bruteDefense: async () => false
      },
      '../../nether-cover': { blind: () => true },
      '../template-view': {
        piecesOf: () => [],
        templateView: () => ({ cls: () => 1, dig: () => 1, forget () {} })
      },
      '../../brute-memory': { riskNear: () => ({ count: 0, cost: 0 }) }
    }, async (routeMod) => {
      const me = new Vec3(-93, 40, 16)
      const SL: any = {
        AIR: 0,
        HARD: 2,
        UNKNOWN: 3,
        key: (x: number, y: number, z: number) => `${x},${y},${z}`,
        keyV: (v: any) => `${v.x},${v.y},${v.z}`,
        bodyCells: () => [me, me.offset(0, 1, 0)],
        adjacentGoal: () => () => false,
        manhattan: () => () => 10,
        fillerCount: () => 64,
        reachCells: () => { reachCalls++; return [{ x: -104, y: 56, z: 3, d: 20 }] },
        plan: async (opts: any) => {
          plannedStarts = opts.starts
          return { ok: false, nodes: 1, why: { noPath: 1 } }
        }
      }
      const sg: any = {
        bot: { entity: { position: me, onGround: true }, health: 20, inventory: { items: () => [] } },
        session: {},
        ctl: { aborted: false },
        st: { sealed: true, breach: true, goldless: false, pred: new Map(), gold: new Map(), skip: new Map() },
        S: { honest: true, own: new Set(), exposed: true, fails: [], walks: 0, deadline: 100000 },
        SL,
        noPlan: 0
      }
      const tk: any = {
        tg: [{ k: '-94,47,14', pos: new Vec3(-94, 47, 14), rank: 1 }],
        minRank: 1
      }
      await routeMod.sgRoute(sg, tk)
      assert.equal(reachCalls, 0, 'MUST NOT expand open courtyard reachCells when Piglin Brute is within 24 bl.')
      assert.equal(walkCalls, 0, 'MUST NEVER call open walkUnlessBrute toward courtyard when Brute is nearby')
      assert.deepEqual(plannedStarts, [{ x: -93, y: 40, z: 16, g: 0 }], 'must plan sealed tunnel strictly from current cell me')
    })
  })

  it('W192-2: travel.ts returnFromNether skips blind portal(enter) from y=79 high cliff or 40 bl. away with 0 pickaxes (w191-l3 s1 & l25 s2)', async () => {
    const runCliffCase = async (pos: { x: number; y: number; z: number }, portalPos: { x: number; y: number; z: number }) => {
      const calls: Array<{ method: string; params: any }> = []
      const st: any = {
        dimension: 'the_nether',
        pos: { ...pos },
        health: 20,
        food: 19,
        inventory: { netherrack: 132, bread: 5 },
        tactics: { threatLevel: 0, state: {} }
      }
      const sit: any = { foes: 0, inLava: false, onFire: false, pickLeft: 0, surface: false }
      const c = campaign(st, sit, (method, params) => {
        calls.push({ method, params })
        if (method === 'recall') {
          return { state: { places: { 'портал (ад)': { ...portalPos, dimension: 'the_nether' } } } }
        }
        if (method === 'goto') {
          return { rpcResult: { status: 'done', code: 'ROUTE_BLOCKED', detail: { stopped: 'застрял' }, state: st, events: [] } }
        }
        return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
      }, { env: { ND_BLZ_RETRACE: '0', ND_NE_SEALED_APPROACH: '1', ND_EXIT_LOCAL: '0' } })
      await c.readMemory()
      await c.returnFromNether()
      return calls
    }

    // Case A: w191-l3/s1 cliff at (19,79,10), portal at (1,74,7) (dist=18, Δy=+5, 0 picks) -> MUST NOT call portal(enter)
    const callsCliff = await runCliffCase({ x: 19, y: 79, z: 10 }, { x: 1, y: 74, z: 7 })
    assert.equal(callsCliff.some(x => x.method === 'portal'), false,
      `MUST NOT launch blind portal(enter) off y=79 cliff 18 bl. away with 0 pickaxes; calls=${JSON.stringify(callsCliff.map(x => x.method))}`)

    // Case B: w191-l25/s2 at (6,41,53), portal at (6,41,13) (dist=40 > 20, 0 picks) -> MUST NOT call portal(enter)
    const callsFar = await runCliffCase({ x: 6, y: 41, z: 53 }, { x: 6, y: 41, z: 13 })
    assert.equal(callsFar.some(x => x.method === 'portal'), false,
      `MUST NOT launch 180s open portal(enter) from 40 bl. away with 0 pickaxes; calls=${JSON.stringify(callsFar.map(x => x.method))}`)

    // Case C: flat ground 10 bl. away with 0 picks -> STILL allowed with capped 90s timeout!
    const callsClose = await runCliffCase({ x: 11, y: 74, z: 7 }, { x: 1, y: 74, z: 7 })
    const pCall = callsClose.find(x => x.method === 'portal')
    assert.ok(pCall, 'must still allow portal(enter) at <=20 bl. on flat ground')
    assert.equal(pCall?.params?.timeoutSeconds, 90, 'no-pick portal(enter) timeout must be capped at 90s')
  })

  it('W192-3: nether/walk.ts with 0 pickaxes at y=79 clamps maxDropDown=1, canDig=false and restores movements cleanly (w191-l3 s1)', async () => {
    let seenMov: any = null
    await withMockedModule('../src/nether/walk', {
      '../worlds': { worldOf: () => 'the_nether' },
      './dig': { sleep: async () => {}, bore: async () => ({ ok: false, moved: 0, dug: 0 }) },
      '../movement': {
        xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }),
        stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
        travelXZ: async () => ({ ok: false, error: 'blocked' }),
        gotoPath: (bot: any) => {
          seenMov = { ...bot.pathfinder.movements }
          const p: any = Promise.reject(new Error('No path'))
          p.cancel = () => {}
          return p
        }
      }
    }, async (walkMod) => {
      const movements = { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true, canDig: true }
      const bot: any = Object.assign(new EventEmitter(), {
        health: 20,
        entity: { position: new Vec3(19, 79, 10) },
        inventory: { items: () => [{ name: 'netherrack', count: 64 }] },
        pathfinder: { movements, setGoal () {} }
      })
      const res = await walkMod.walkToward({ bot }, { aborted: false, onAbort: [] }, new Vec3(1, 74, 7), Date.now() + 20000, { range: 2 })
      assert.equal(res.ok, false)
      assert.deepEqual(seenMov, { maxDropDown: 1, allowParkour: false, allowSprinting: false, allow1by1towers: false, canDig: false })
      assert.deepEqual(movements, { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true, canDig: true })
    })
  })

  it('W192-4: travel.ts returnFromNether at hp=4 without gold armor & 8 bl. from portal skips open flee and uses closed nether_tunnel (w191-l3 s3)', async () => {
    const calls: Array<{ method: string; params: any }> = []
    const st: any = {
      dimension: 'the_nether',
      pos: { x: 29, y: 50, z: 9 },
      health: 4,
      food: 14,
      armor: {},
      inventory: { stone_pickaxe: 2, iron_pickaxe: 1, netherrack: 85 },
      tactics: { threatLevel: 0, state: {} }
    }
    const sit: any = { foes: 0, inLava: false, onFire: false, pickLeft: 500, surface: false }
    const c = campaign(st, sit, (method, params) => {
      calls.push({ method, params })
      if (method === 'recall') {
        return { state: { places: { 'портал (ад)': { x: 23, y: 50, z: 13, dimension: 'the_nether' } } } }
      }
      if (method === 'nether_tunnel') {
        st.pos = { x: 23, y: 50, z: 13 }
        return { rpcResult: { status: 'done', detail: { ok: true, segs: 1, dug: 12 }, state: st, events: [] } }
      }
      if (method === 'portal') {
        st.dimension = 'overworld'
        return { rpcResult: { status: 'done', detail: { went: true }, state: st, events: [] } }
      }
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    }, { env: { ND_BLZ_RETRACE: '0', ND_NE_SEALED_APPROACH: '1', ND_EXIT_LOCAL: '0' } })

    await c.readMemory()
    const ok = await c.returnFromNether()
    assert.equal(ok, true, 'must safely reach portal and exit Nether')
    assert.equal(calls.some(x => x.method === 'flee'), false, 'MUST NEVER run open flee(portalTrail) at hp=4')
    assert.equal(calls.some(x => x.method === 'goto'), false, 'at hp=4 with pickaxe 8 bl. from portal, MUST NOT walk openly via goto')
    assert.ok(calls.some(x => x.method === 'nether_tunnel'), 'must tunnel closed for the final 8 bl. to portal at hp=4')
  })

  it('W192-5: nether-cover.ts coverHere places wall facing distant Blaze (18 bl.) FIRST before back walls (w191-l25 s3)', async () => {
    const placed: Array<{ x: number; y: number; z: number }> = []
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
        placeAt: async (_bot: any, p: any) => {
          placed.push({ x: p.x, y: p.y, z: p.z })
          return true
        }
      }
    }, async (coverMod) => {
      const bot: any = {
        health: 15,
        food: 20,
        entity: { position: new Vec3(91, 73, 21), onGround: true, isOnFire: true, metadata: [1], effects: {} },
        entities: {
          71: { id: 71, name: 'blaze', position: new Vec3(109, 73, 21), isValid: true } // 18 bl. in +X direction!
        },
        inventory: { items: () => [{ name: 'netherrack', count: 64 }, { name: 'iron_pickaxe', count: 1 }] },
        registry: { effectsByName: {} },
        blockAt: (p: any) => {
          if (Math.floor(p.y) <= 72) return { name: 'netherrack', boundingBox: 'block' }
          return { name: 'air', boundingBox: 'empty' }
        }
      }
      await coverMod.coverHere({ bot }, { aborted: false })
      assert.ok(placed.length >= 2, 'must place shielding blocks')
      assert.equal(placed[0].x, 92, `first shielding block MUST face distant Blaze in +X (x=92); got ${JSON.stringify(placed[0])}`)
      assert.equal(placed[1].x, 92, `second shielding block MUST finish 2-high wall facing Blaze in +X (x=92); got ${JSON.stringify(placed[1])}`)
    })
  })
})

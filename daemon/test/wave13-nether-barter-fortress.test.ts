'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distRel = relPath.replace(/\.ts$/, '.js')
  const distFull = path.join(REPO_ROOT, 'dist', distRel)
  const distLocal = fs.existsSync(distFull) ? createRequire(distFull) : null
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch (e) {
      if (distLocal) return distLocal(id)
      throw e
    }
  }, mod, full, path.dirname(full))
  return mod.exports
}

// ---------------------------------------------------------------------------
// 1. W13-1b: FindFortress ring/axis waypoint cursor MUST advance across
//    stalled/timed-out 300s searches instead of looping at точка 1 из 6 for 66m
// ---------------------------------------------------------------------------
test('W13-1b: sweep advances ring/axis waypoints on 180s/300s stalls and reports ring progress', async () => {
  let nowMs = 1_000_000
  const savedPlans: any[] = []
  const legTargets: Array<{ x: number; z: number }> = []

  const bot: any = {
    entity: { position: new Vec3(-33, 58, -22), height: 1.8, eyeHeight: 1.62 },
    inventory: { items: () => [] },
    blockAt: () => ({ name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }),
    pathfinder: { setGoal () {} }
  }

  const session: any = {
    bot,
    mcData: {},
    journal: {
      state: {
        places: { 'портал в Ад (ад)': { x: 1, y: 74, z: 7, dimension: 'the_nether' } },
        fortressSearch: {
          world: 'the_nether',
          origin: { x: 1, z: 7 },
          region: [-1, 0],
          done: [],
          wps: [
            { x: -100, z: 100 }, { x: -100, z: 300 },
            { x: -200, z: 300 }, { x: -200, z: 100 },
            { x: -300, z: 100 }, { x: -300, z: 300 }
          ],
          i: 0,
          rings: {
            axes: true,
            i: 0,
            wps: [
              { x: -95, z: -25, R: 96, ax: -1, az: 0, clear: 2.05, tries: 2 },
              { x: 97, z: 7, R: 96, ax: 1, az: 0, clear: 64 },
              { x: 1, z: 103, R: 96, ax: 0, az: 1, clear: 10.5 }
            ]
          }
        }
      },
      patch: (fn: (s: any) => void) => {
        fn(session.journal.state)
        savedPlans.push(JSON.parse(JSON.stringify(session.journal.state.fortressSearch)))
      }
    }
  }

  const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
    '../game-clock': { now: () => nowMs, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
    '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
    '../worlds': { worldOf: () => 'the_nether', portalKey: () => 'портал в Ад (ад)', worldOfRecord: () => 'the_nether' },
    '../blaze/potions': { drinkable: () => false },
    './look': {
      PLACE: 'крепость Ада',
      DIRS: { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] },
      WORDS: { north: 'на север', south: 'на юг', east: 'на восток', west: 'на запад' },
      log () {},
      placeOf: (s: any, k: string) => s.journal.state.places[k] || null,
      BASTION_PLACE: 'бастион (ад)',
      BASTION_KEYS_ALL: ['бастион (ад)'],
      bastionSpentNear: () => false,
      highLook: async () => ({ up: 0, skipped: 'test' }),
      openDirections: () => [{ clear: 12 }, { clear: 12 }, { clear: 12 }],
      rayClear: () => 0
    },
    './legs': {
      legTo: async (_s: any, _ctl: any, x: number, z: number, dl: number) => {
        legTargets.push({ x, z })
        // Simulate a 300s/180s stalled attempt that burns the slice deadline with 0 net progress.
        nowMs = Math.max(nowMs + 20_000, dl)
        return { ok: false, error: 'время вышло' }
      },
      keepBlocks: async () => {},
      goldOnTheWay: async () => false,
      woodOnTheWay: async () => false,
      stoneOnTheWay: async () => false,
      climbWalk: async () => ({ ok: false })
    }
  })

  const ctl = { aborted: false, onAbort: [] as any[] }
  const glance = async () => ({ seen: 0, rayChecked: 0 })

  // Call 1 (300s budget): first ring waypoint (-95,-25, tries:2) stalls at 180s slice -> advances to ring 1 (97,7)
  // within the SAME call, then ring 1 stalls at 300s -> shifts laterally (tries:1) or advances.
  const r1 = await mod.sweep(session, ctl, { deadline: nowMs + 300_000, glance, legs: [], v: { seen: 0 }, high: true })
  assert.ok(session.journal.state.fortressSearch.rings.i >= 1,
    `ring cursor must advance past stalled tries=2 waypoint {-95,-25}, got i=${session.journal.state.fortressSearch.rings.i}`)
  assert.equal(typeof r1.plan.rings, 'number', 'sweep plan must expose active rings cursor')
  assert.equal(r1.plan.ringsOf, 3, 'sweep plan must expose ringsOf count')

  // Call 2 (another 300s budget): must keep advancing across remaining ring waypoints, never sticking at i=0 or i=1!
  const beforeI = session.journal.state.fortressSearch.rings.i
  await mod.sweep(session, ctl, { deadline: nowMs + 300_000, glance, legs: [], v: { seen: 0 }, high: true })
  assert.ok(session.journal.state.fortressSearch.rings.i > beforeI,
    `second 300s call must advance ring cursor from ${beforeI}, got ${session.journal.state.fortressSearch.rings.i}`)
  assert.ok(savedPlans.length >= 2, 'progress must be persisted via journal.setState')
})

// ---------------------------------------------------------------------------
// 2. W13-1b: Regional stripe cursor (plan.i) advances across consecutive
//    timed-out searches and rotates to the next region instead of sticking at 1/6
// ---------------------------------------------------------------------------
test('W13-1b: regional stripe cursor advances 1->2->...->6 and rotates to next region on stalls', async () => {
  let nowMs = 2_000_000
  const bot: any = {
    entity: { position: new Vec3(-10, 64, 10), height: 1.8, eyeHeight: 1.62 },
    inventory: { items: () => [] },
    blockAt: () => ({ name: 'netherrack', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }),
    pathfinder: { setGoal () {} }
  }

  const session: any = {
    bot,
    mcData: {},
    journal: {
      state: {
        places: { 'портал в Ад (ад)': { x: 0, y: 64, z: 0, dimension: 'the_nether' } },
        fortressSearch: {
          world: 'the_nether',
          origin: { x: 0, z: 0 },
          region: [-1, 0],
          done: [],
          wps: [
            { x: -100, z: 60 }, { x: -100, z: 240 },
            { x: -220, z: 240 }, { x: -220, z: 60 },
            { x: -340, z: 60 }, { x: -340, z: 240 }
          ],
          i: 0
        }
      },
      patch: (fn: (s: any) => void) => { fn(session.journal.state) }
    }
  }

  const mod = loadModuleWithMocks('daemon/src/fortress/sweep.ts', {
    '../game-clock': { now: () => nowMs, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
    '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
    '../worlds': { worldOf: () => 'the_nether', portalKey: () => 'портал в Ад (ад)', worldOfRecord: () => 'the_nether' },
    './look': {
      PLACE: 'крепость Ада',
      DIRS: { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] },
      WORDS: { north: 'на север', south: 'на юг', east: 'на восток', west: 'на запад' },
      log () {},
      placeOf: (s: any, k: string) => s.journal.state.places[k] || null,
      BASTION_PLACE: 'бастион (ад)',
      BASTION_KEYS_ALL: ['бастион (ад)'],
      bastionSpentNear: () => false,
      highLook: async () => ({ up: 0, skipped: 'test' }),
      openDirections: () => [{ clear: 12 }, { clear: 12 }, { clear: 12 }],
      rayClear: () => 0
    },
    './legs': {
      legTo: async (_s: any, _ctl: any, _x: number, _z: number, dl: number) => {
        nowMs = Math.max(nowMs + 15_000, dl)
        return { ok: false, error: 'время вышло' }
      },
      keepBlocks: async () => {},
      goldOnTheWay: async () => false,
      woodOnTheWay: async () => false,
      stoneOnTheWay: async () => false,
      climbWalk: async () => ({ ok: false })
    }
  })

  const ctl = { aborted: false, onAbort: [] as any[] }
  const glance = async () => ({ seen: 0, rayChecked: 0 })
  const seenPoints: string[] = []
  // Call 1 preserves i=0 so lateral detours can resume (fortress-search-resume contract).
  const firstRes = await mod.sweep(session, ctl, { deadline: nowMs + 300_000, glance, legs: [], v: { seen: 0 }, high: false })
  seenPoints.push(`${firstRes.plan.region.join(',')}:${firstRes.plan.point}`)
  assert.equal(firstRes.plan.point, 0, 'first timed-out regional stripe call keeps cursor so lateral detours resume')
  // Sustained repeated stalls across calls advance through all 6 waypoints and rotate to the next region.
  for (let call = 0; call < 18; call++) {
    const res = await mod.sweep(session, ctl, { deadline: nowMs + 300_000, glance, legs: [], v: { seen: 0 }, high: false })
    seenPoints.push(`${res.plan.region.join(',')}:${res.plan.point}`)
  }
  const p = session.journal.state.fortressSearch
  assert.ok(p.done.length >= 1, `repeated stalled calls must finish region [-1,0] and move to next region; trace=${JSON.stringify(seenPoints)}`)
  assert.notDeepEqual(p.region, [-1, 0], `region must rotate away from [-1,0]; got ${JSON.stringify(p.region)}`)
})

// ---------------------------------------------------------------------------
// 3. W13-1c: prepareDoorway restores a hanging Nether portal threshold by
//    placing a 1-block support step + floor block beside the obsidian base
// ---------------------------------------------------------------------------
test('W13-1c: prepareDoorway places support step + threshold floor block for a hanging Nether portal', async () => {
  const key = (p: any) => `${p.x},${p.y},${p.z}`
  const blocks = new Map<string, string>()
  const setB = (x: number, y: number, z: number, name: string) => blocks.set(`${x},${y},${z}`, name)

  // Hanging portal bottom row at (1, 70, 7) and (2, 70, 7), axis='x', obsidian base at y=69.
  for (const x of [1, 2]) {
    setB(x, 69, 7, 'obsidian')
    setB(x, 70, 7, 'nether_portal')
    setB(x, 71, 7, 'nether_portal')
    setB(x, 72, 7, 'nether_portal')
  }
  // Bot stands on solid netherrack ledge at (1, 69, 9) — 1 block below portal doorway (1, 70, 8),
  // with air at (1, 69, 8) and air at (1, 68, 8) (and solid at (1, 68, 9)).
  setB(1, 68, 9, 'netherrack')

  const placedLog: string[] = []
  const bot: any = {
    entity: { position: new Vec3(1.5, 69, 9.5), height: 1.8, eyeHeight: 1.62 },
    inventory: { items: () => [{ name: 'blackstone', count: 32 }] },
    blockAt: (p: any) => {
      const f = p.floored()
      const name = blocks.get(key(f)) || 'air'
      return {
        name,
        position: f,
        diggable: name !== 'bedrock',
        boundingBox: /^(air|cave_air|void_air|nether_portal)$/.test(name) ? 'empty' : 'block'
      }
    }
  }

  const mod = loadModuleWithMocks('daemon/src/nether/enter.ts', {
    '../game-clock': { now: () => 1000, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
    '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
    '../items': { itemNamed: () => null, countOf: () => 0 },
    '../worlds': { worldOf: () => 'the_nether', portalKey: () => 'портал в Ад (ад)', scaleOf: () => 8, inWorld: () => 'в Аду', ofWorld: () => 'Ада' },
    '../build': {
      pickFiller: () => ({ name: 'blackstone', count: 32 }),
      placeBlockAt: async (_b: any, cell: any) => {
        const k = key(cell)
        // Direct placement at (1,69,8) fails until support block (1,68,8) is placed underneath!
        if (k === '1,69,8' && !blocks.has('1,68,8')) {
          return { ok: false, reason: 'нет видимой грани обсидиана снизу' }
        }
        blocks.set(k, 'blackstone')
        placedLog.push(k)
        return { ok: true, already: false }
      }
    },
    './dig': {
      sleep: async () => {},
      walkNear: async () => ({ ok: true }),
      inReach: async (_s: any, _c: any, cell: any) => bot.entity.position.offset(0, 1.62, 0).distanceTo(cell.offset(0.5, 0.5, 0.5)) <= 4.5,
      clearCells: async () => ({ dug: 0 })
    },
    './plan': { findFrames: () => [], rememberPortal: () => null, igniterShortfall: () => null },
    './walk': { walkToward: async () => ({ ok: false }) },
    './frame': { portal: async () => ({ ok: false }) }
  })

  const door = {
    axis: 'x',
    origin: new Vec3(1, 70, 7),
    bottom: [new Vec3(1, 70, 7), new Vec3(2, 70, 7)],
    cells: [new Vec3(1, 70, 7), new Vec3(2, 70, 7)]
  }
  const res = await mod.prepareDoorway({ bot }, { aborted: false, onAbort: [] }, door, 30_000)
  assert.equal(res.ok, true, `prepareDoorway must succeed via 2-block support+floor placement, got ${JSON.stringify(res)}`)
  assert.equal(res.placed, 2, `must place support + threshold floor, placed=${JSON.stringify(placedLog)}`)
  assert.deepEqual(placedLog, ['1,68,8', '1,69,8'])
  assert.equal(mod.clearStand((p: any) => bot.blockAt(p), new Vec3(1, 70, 8)), true, 'doorway (1,70,8) must now be standable')
})

// ---------------------------------------------------------------------------
// 4. W13-1c: enter() approaches a hanging portal from 3 blocks below, stops at
//    reach without falling off, restores missing doorway floor, and enters cleanly
// ---------------------------------------------------------------------------
test('W13-1c: enter() climbs into reach of hanging Nether portal, restores doorway floor, and enters', async () => {
  const key = (p: any) => `${p.x},${p.y},${p.z}`
  const blocks = new Map<string, string>()
  const setB = (x: number, y: number, z: number, name: string) => blocks.set(`${x},${y},${z}`, name)

  // Hanging portal at (1, 70, 7), axis='x', obsidian base at y=69; ALL doorway floors at y=69 (z=6 and z=8) are air!
  for (const x of [1, 2]) {
    setB(x, 69, 7, 'obsidian')
    setB(x, 70, 7, 'nether_portal')
    setB(x, 71, 7, 'nether_portal')
    setB(x, 72, 7, 'nether_portal')
  }
  // Bot starts at (1, 66, 9) on a netherrack floor (4 blocks below portal doorway (1,70,8)), carrying blackstone only (0 pickaxes).
  setB(1, 65, 9, 'netherrack')

  let dim = 'the_nether'
  let nowMs = 5000
  const placed: string[] = []
  const bot: any = {
    health: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(1.5, 66, 9.5), height: 1.8, eyeHeight: 1.62, onGround: true },
    inventory: { items: () => [{ name: 'blackstone', count: 32 }] },
    pathfinder: { setGoal () {} },
    setControlState () {},
    clearControlStates () {},
    look: async () => {},
    blockAt: (p: any) => {
      const f = p.floored()
      const name = blocks.get(key(f)) || 'air'
      return {
        name,
        position: f,
        diggable: name !== 'bedrock',
        getProperties: () => name === 'nether_portal' ? { axis: 'x' } : {},
        boundingBox: /^(air|cave_air|void_air|nether_portal)$/.test(name) ? 'empty' : 'block'
      }
    },
    findBlocks: () => [new Vec3(1, 70, 7)]
  }

  const mod = loadModuleWithMocks('daemon/src/nether/enter.ts', {
    '../game-clock': { now: () => nowMs, setTimeout: (fn: any) => { fn(); return 0 }, clearTimeout () {} },
    '../movement': { xyz: (p: any) => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) }) },
    '../items': { itemNamed: () => null, countOf: () => 0 },
    '../worlds': {
      worldOf: () => dim,
      portalKey: (w: string) => w === 'the_nether' ? 'портал в Ад (ад)' : 'портал в Ад',
      scaleOf: (w: string) => w === 'the_nether' ? 8 : 1,
      inWorld: (w: string) => w === 'the_nether' ? 'в Аду' : 'в Обычном мире',
      ofWorld: (w: string) => w === 'the_nether' ? 'Ада' : 'Обычного мира',
      worldName: (w: string) => w === 'the_nether' ? 'Ад' : 'Обычный мир',
      waitReady: async () => ({ ready: true, ms: 100 }),
      waitChange: async () => {
        dim = 'overworld'
        bot.game.dimension = 'overworld'
        bot.entity.position = new Vec3(10.5, 64, 56.5)
        return { changed: true, to: 'overworld', ms: 400 }
      }
    },
    '../build': {
      pickFiller: () => ({ name: 'blackstone', count: 32 }),
      placeBlockAt: async (_b: any, cell: any) => {
        const k = key(cell)
        blocks.set(k, 'blackstone')
        placed.push(k)
        // If pillaring under feet, move bot up 1 block.
        const bf = bot.entity.position.floored()
        if (cell.x === bf.x && cell.y === bf.y && cell.z === bf.z) {
          bot.entity.position = bot.entity.position.offset(0, 1, 0)
        }
        return { ok: true, already: false }
      }
    },
    './dig': {
      sleep: async () => {
        nowMs += 60
        // Once the bot has stepped into the portal cell, simulate server nether->overworld transfer.
        const bf = bot.entity.position.floored()
        if (dim === 'the_nether' && bot.blockAt(bf)?.name === 'nether_portal') {
          dim = 'overworld'
          bot.game.dimension = 'overworld'
          bot.entity.position = new Vec3(10.5, 64, 56.5)
        }
      },
      walkNear: async (_s: any, _c: any, target: any, range = 1) => {
        // Walk succeeds only if target has a solid floor (doorway restored).
        const fl = bot.blockAt(target.offset(0, -1, 0))
        if (fl.boundingBox === 'block' && bot.entity.position.distanceTo(target.offset(0.5, 0, 0.5)) <= 5) {
          bot.entity.position = target.offset(0.5, 0, 0.5)
          return { ok: true, walked: true }
        }
        return { ok: false, walked: false }
      },
      inReach: async (_s: any, _c: any, cell: any) => bot.entity.position.offset(0, 1.62, 0).distanceTo(cell.offset(0.5, 0.5, 0.5)) <= 4.5,
      clearCells: async () => ({ dug: 0 })
    },
    './plan': {
      findFrames: () => [],
      rememberPortal: (_s: any, o: any) => o,
      igniterShortfall: () => null
    },
    './walk': { walkToward: async () => ({ ok: false }) },
    './frame': { portal: async () => ({ ok: false }) },
    '../combat': { HOSTILES: new Set() }
  })

  // Step forward into portal when stepTo is called by advancing bot position toward portal cell.
  let lookCalls = 0
  bot.look = async (yaw: number) => {
    lookCalls++
    const dx = -Math.sin(yaw) * 0.6
    const dz = -Math.cos(yaw) * 0.6
    bot.entity.position = bot.entity.position.offset(dx, 0, dz)
  }

  const session: any = {
    bot,
    mcData: { blocksByName: { nether_portal: { id: 90 }, lava: { id: 10 } } },
    journal: { state: { places: {} }, setState () {} }
  }
  const res = await mod.enter(session, { aborted: false, onAbort: [] }, { timeoutSeconds: 60 })
  assert.equal(res.went, true, `enter() must restore hanging portal threshold and enter instead of failing: ${JSON.stringify(res)}`)
  assert.ok(placed.includes('1,69,8') || placed.includes('2,69,8'),
    `must place threshold floor block beside obsidian base, placed=${JSON.stringify(placed)}`)
  assert.ok(lookCalls > 0, 'bot must step into the portal after restoring threshold')
})

// ---------------------------------------------------------------------------
// 5. W13-2a: ne_gold_first immediately aborts when not in the_nether (at entry
//    AND mid-loop if dimension switches during tunnelTo)
// ---------------------------------------------------------------------------
test('W13-2a: ne_gold_first aborts immediately in Overworld at entry and mid-tunnelTo', async () => {
  let tunnelCalls = 0
  let exploreCalls = 0
  let timerCbs: Array<() => void> = []

  const makeMod = () => loadModuleWithMocks('daemon/src/ne-gold-first.ts', {
    './game-clock': {
      now: () => 0,
      setTimeout: (fn: any) => { timerCbs.push(fn); return timerCbs.length },
      clearTimeout () { timerCbs = [] }
    },
    './items': { countOf: () => 0 },
    './worlds': { worldOf: (b: any) => b.game?.dimension || 'overworld' },
    './bastion/take-gold-block': {
      goldWorn: () => false,
      makeIronPick: async () => true,
      armGold: async () => true
    },
    './tunnel': {
      tunnelTo: async (_s: any, sub: any) => {
        tunnelCalls++
        // Simulate stepping through portal to Overworld mid-tunnelTo!
        _s.bot.game.dimension = 'overworld'
        for (const fn of timerCbs.splice(0)) fn()
        assert.equal(sub.aborted, true, 'portalWatch must abort tunnelTo immediately upon leaving Nether')
        return { ok: false, why: 'прервано' }
      }
    },
    './sight': {
      visibleOf: (_b: any, ids: number[]) => ids.includes(15) ? [{ position: new Vec3(32, 52, 18) }, { position: new Vec3(35, 52, 18) }] : []
    },
    './perception/eyes': { entities: () => [], nearest: () => [] },
    './perception/senses': { heard: () => [] },
    './brute-memory': { observe () {}, spots: () => [] },
    './actions': {
      explore: async () => { exploreCalls++; return { found: false } },
      reachBlock: async () => ({ ok: true }),
      mine: async () => ({ dug: 0 })
    }
  })

  // Part A: Entry in Overworld -> immediate abort, 0 tunnel/explore calls.
  const modA = makeMod()
  const botOW: any = {
    health: 20,
    game: { dimension: 'overworld' },
    entity: { position: new Vec3(299, 7, 70) },
    registry: { blocksByName: { nether_gold_ore: { id: 15 } } },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
    blockAt: () => ({ name: 'stone', boundingBox: 'block' }),
    pathfinder: { setGoal () {} }
  }
  const rA = await modA.goldFirst({ bot: botOW }, { aborted: false, onAbort: [] }, { timeoutSeconds: 120 })
  assert.equal(rA.leftNether, true)
  assert.equal(rA.stopped, 'не в Аду')
  assert.equal(tunnelCalls, 0, 'must never tunnel in Overworld')
  assert.equal(exploreCalls, 0, 'must never explore for nether_gold_ore in Overworld')

  // Part B: Starts in Nether, teleports to Overworld mid-tunnelTo -> stops immediately, never tries 2nd ore!
  const modB = makeMod()
  const botNether: any = {
    health: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(20, 35, 20) },
    registry: { blocksByName: { nether_gold_ore: { id: 15 } } },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
    blockAt: (p: any) => p && (p.x === 32 || p.x === 35) ? { name: 'nether_gold_ore', position: p, boundingBox: 'block' } : { name: 'netherrack', position: p, boundingBox: 'block' },
    pathfinder: { setGoal () {} }
  }
  const rB = await modB.goldFirst({ bot: botNether }, { aborted: false, onAbort: [] }, { timeoutSeconds: 120 })
  assert.equal(rB.leftNether, true)
  assert.equal(rB.stopped, 'покинул Ад')
  assert.equal(tunnelCalls, 1, 'must stop immediately after leaving Nether without trying 2nd ore')
  assert.equal(exploreCalls, 0)
})

// ---------------------------------------------------------------------------
// 6. W13-2a: ne_gold_first steps 4-5 blocks away from adjacent nether_portal on
//    start, filters portal-adjacent ores, and aborts+nudges out if entering portal
// ---------------------------------------------------------------------------
test('W13-2a: ne_gold_first clears 4-5 blocks from portal on start, skips portal-adjacent ore, and nudges out of portal cell', async () => {
  const portalCell = new Vec3(37, 35, 8)
  const portalOre = new Vec3(37, 35, 7) // within 3 blocks of portal -> must be skipped!
  const safeOre = new Vec3(32, 35, 20)  // far from portal -> targeted after clearing portal
  const targetedOres: string[] = []
  let clearedBeforeTunnel = false
  let timerCbs: Array<() => void> = []
  let nudgedOut = false

  const bot: any = {
    health: 20,
    game: { dimension: 'the_nether' },
    entity: { position: new Vec3(37.5, 35, 9.5) }, // Slot 4 exact position: 1 block from nether_portal!
    registry: { blocksByName: { nether_gold_ore: { id: 15 } } },
    inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
    pathfinder: { setGoal () {} },
    setControlState (ctrl: string, on: boolean) {
      if (ctrl === 'forward' && on && bot.entity.position.distanceTo(portalCell.offset(0.5, 0, 0.5)) < 1.5) {
        // Nudge moves bot cleanly out of the portal cell!
        bot.entity.position = new Vec3(37.5, 35, 11.5)
        nudgedOut = true
      }
    },
    look: async () => {},
    blockAt: (p: any) => {
      const f = p.floored()
      if (f.x === portalCell.x && f.y >= 35 && f.y <= 37 && f.z === portalCell.z) {
        return { name: 'nether_portal', position: f, boundingBox: 'empty' }
      }
      if (f.equals(portalOre) || f.equals(safeOre)) {
        return { name: 'nether_gold_ore', position: f, boundingBox: 'block' }
      }
      if (f.y <= 34) return { name: 'netherrack', position: f, boundingBox: 'block' }
      return { name: 'air', position: f, boundingBox: 'empty' }
    }
  }

  const mod = loadModuleWithMocks('daemon/src/ne-gold-first.ts', {
    './game-clock': {
      now: () => 0,
      setTimeout: (fn: any) => { timerCbs.push(fn); return timerCbs.length },
      clearTimeout () { timerCbs = [] }
    },
    './items': { countOf: () => 0 },
    './worlds': { worldOf: () => 'the_nether' },
    './movement': {
      gotoPath: (_b: any, goal: any) => {
        bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
        return Promise.resolve()
      },
      stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} })
    },
    'mineflayer-pathfinder': {
      goals: { GoalNear: function (this: any, x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z } }
    },
    './bastion/take-gold-block': {
      goldWorn: () => false,
      makeIronPick: async () => true,
      armGold: async () => true
    },
    './tunnel': {
      tunnelTo: async (_s: any, sub: any, ore: any) => {
        targetedOres.push(`${ore.x},${ore.y},${ore.z}`)
        const distFromPortal = Math.hypot(bot.entity.position.x - (portalCell.x + 0.5), bot.entity.position.z - (portalCell.z + 0.5))
        if (distFromPortal >= 4.0) clearedBeforeTunnel = true
        // Simulate accidental step back into nether_portal during tunnelTo!
        bot.entity.position = new Vec3(portalCell.x + 0.5, portalCell.y, portalCell.z + 0.5)
        for (const fn of timerCbs.splice(0)) fn()
        assert.equal(sub.aborted, true, 'portalWatch must abort tunnelTo immediately upon entering nether_portal cell')
        return { ok: false, why: 'в клетке портала' }
      }
    },
    './sight': {
      visibleOf: (_b: any, ids: number[]) => ids.includes(15) ? [{ position: portalOre }, { position: safeOre }] : []
    },
    './perception/eyes': { entities: () => [], nearest: () => [] },
    './perception/senses': { heard: () => [] },
    './brute-memory': { observe () {}, spots: () => [] },
    './actions': {
      explore: async () => ({ found: false }),
      reachBlock: async () => ({ ok: true }),
      mine: async () => ({ dug: 0 })
    }
  })

  const res = await mod.goldFirst({ bot }, { aborted: false, onAbort: [] }, { timeoutSeconds: 120 })
  assert.ok(res.portalCleared?.moved, `must step away from portal before starting gold-first: ${JSON.stringify(res)}`)
  assert.equal(clearedBeforeTunnel, true, 'bot must be >=4 blocks clear of portal before tunnelTo starts')
  assert.deepEqual(targetedOres, ['32,35,20'], `portal-adjacent ore (37,35,7) must be skipped; targeted=${JSON.stringify(targetedOres)}`)
  assert.equal(nudgedOut, true, 'bot must immediately nudge out when tunnelTo touches nether_portal cell')
  assert.equal(mod.inPortalCell(bot), false, 'bot must not remain inside nether_portal')
})

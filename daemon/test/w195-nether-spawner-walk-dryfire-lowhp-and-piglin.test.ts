'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import * as vm from 'node:vm'
import { Vec3 } from 'vec3'
import { campaign } from './campaign-fixture'
import { cjsContext } from './cjs-context'
import { declSource } from './source-fixture'

// Wave 195 Nether behavioral tests (0 source-regex, LF, dist/-compatible):
// 1. W195-1: fortress/spawner.ts swMove allows swWalkFar without FR at flat<=80, hp>=14, y>=42
//    (unblocking w194-l25/s3 43-min spawner stall), while keeping the guard for flat>80 or y<42.
// 2. W195-2: stages/nether.ts closes an unrecognized cliff bastion (bs.spent=true) on the 2nd
//    unrecognized cycle instead of resetting totalNoGain=0 forever (w194-l25/s2).
// 3. W195-3: nether-cover.ts coverHere seals walls in DRY fire (!inFireBlock) at hp=8 without FR
//    (fixing w194-l3/s1@77.1m conflict), while still refusing when standing IN an unextinguished fire block.
// 4. W195-4: travel.ts passes maxFallHp:0/sprint:false at hp<=6 in Nether, returnFromNether eats at hp<=4
//    with carried food before goto, and nether/walk.ts clamps maxDropDown=1 at hp<=6 (w194-l3/s4 & l25/s3).
// 5. W195-5: fortress/legs.ts legTo aborts at hp<=12 when unarmored (!goldWorn) with Piglins nearby (w194-l3/s3).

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

describe('Wave 195 Nether: spawner walk without FR, bastion unrecognized cap, dry-fire burrow, hp<=6 guard & unarmored Piglin bail', () => {
  it('W195-1: fortress/spawner.ts swMove walks to known spawner without FR at flat=50, hp=20, y=77 and still guards flat=120 / y=36 (w194-l25 s3)', async () => {
    const src = declSource(require.resolve('../src/fortress/spawner'), 'swMove')
    let walkFarCalls = 0
    const ctx = cjsContext({
      require: (id: string) => id === '../blaze' ? { hasEffect: () => false } : require(id),
      xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }),
      swDigDown: async () => {},
      swTower: async () => {},
      swWalkFr: async () => {},
      swTunnel: async () => {},
      swWalkFar: async () => { walkFarCalls++ },
      swFloor: async () => {}
    })
    const swMove = vm.runInNewContext(`${src}; swMove`, ctx)

    const makeSb = (health: number) => ({
      bot: { health },
      sp: new Vec3(125, 78, 60),
      tunnel: true,
      digDowns: 0,
      towerFails: 0,
      floorFails: 0,
      tunnelTries: 2,
      legs: [],
      frWalk: () => false,
      frCount: () => 0,
      floorCells: () => []
    })

    // Exact w194-l25/s3@40m: flat=50, hp=20, y=77, FR=0, tunnelTries=2 -> MUST walk via swWalkFar!
    const rNear = await swMove(makeSb(20), { me: new Vec3(75, 77, 60), flat: 50 })
    assert.equal(rNear, undefined, `must NOT abort at flat=50, hp=20, y=77; got ${JSON.stringify(rNear)}`)
    assert.equal(walkFarCalls, 1, 'must invoke swWalkFar to reach spawner 50 bl. away without FR')

    // Control A: far across Nether (flat=120 > 80) without FR -> still guards safely
    const rFar = await swMove(makeSb(20), { me: new Vec3(5, 77, 60), flat: 120 })
    assert.ok(rFar && /ногами по Аду не иду/.test(String(rFar.stopped)), 'must still refuse bare walk >80 bl. without FR')

    // Control B: low near lava sea (y=36 < 42) without FR -> still guards safely
    const rLow = await swMove(makeSb(20), { me: new Vec3(75, 36, 60), flat: 50 })
    assert.ok(rLow && /ногами по Аду не иду/.test(String(rLow.stopped)), 'must still refuse bare walk at y<42 without FR')
  })

  it('W195-2: stages/nether.ts marks unrecognized bastion spent after 1 defer instead of looping 40+ min forever (w194-l25 s2)', async () => {
    const state: any = {
      health: 20,
      food: 18,
      dimension: 'the_nether',
      pos: { x: 10, y: 62, z: 61 },
      armor: { feet: 'golden_boots' },
      inventory: {
        iron_pickaxe: 1,
        stone_pickaxe: 3,
        iron_sword: 1,
        cooked_mutton: 6,
        netherrack: 128,
        flint_and_steel: 1
      },
      tactics: { threatLevel: 0 }
    }
    const remembers: string[] = []
    let bastionCalls = 0
    const clk = { t: 1000000 }
    const c = campaign(state, { foes: 0, inLava: false, onFire: false, pickLeft: 400 }, (method, params) => {
      if (method === 'bastion') {
        bastionCalls++
        return {
          status: 'done',
          ok: false,
          stopped: 'бастион не узнан — доступных целей после обзора нет',
          goldDug: 0,
          traded: 0,
          pearls: 0
        }
      }
      if (method === 'remember') {
        remembers.push(String(params?.place || ''))
        return { ok: true }
      }
      if (method === 'nether_tunnel' || method === 'goto' || method === 'fortress') {
        return { status: 'done', ok: false, stopped: 'устье в пещеру' }
      }
      return { ok: true }
    }, { clock: clk })
    const site = { key: 'бастион (ад)', x: 10, y: 79, z: 91, gold: [] }
    c.known.bastions = [site]
    c.known.netherPortal = { x: 0, y: 64, z: 0 }

    // Run cycle 1 (defers once on unrecognized bastion), advance clock past defer cooldown, run cycle 2 -> MUST close as spent!
    for (let i = 0; i < 10 && !remembers.some(p => /выработан/.test(p)); i++) {
      await c.runStage('bastion')
      clk.t += 15 * 60000
    }
    assert.ok(bastionCalls >= 2, `expected bastion attempts, got ${bastionCalls}`)
    assert.ok(remembers.some(p => /выработан/.test(p)),
      `must close permanently unrecognized bastion as spent after 1 defer instead of looping forever; remembers=${JSON.stringify(remembers)}`)
  })

  it('W195-3: nether-cover.ts coverHere seals walls in DRY fire (!inFireBlock) at hp=8 without FR, still refusing inside live fire block (w194-l3 s1@77.1m)', async () => {
    const src = declSource(require.resolve('../src/nether-cover'), 'coverHere')
    const runCover = async (feetBlockName: string) => {
      let sealCalls = 0
      const bot: any = {
        health: 8,
        registry: { effectsByName: { fire_resistance: { id: 12 }, wither: { id: 20 } } },
        entity: { position: new Vec3(120.5, 51, 34.5), onGround: true, isOnFire: true, metadata: [1], effects: {} },
        inventory: { items: () => [{ name: 'netherrack', count: 32 }, { name: 'stone_pickaxe', count: 2 }] },
        blockAt: (p: any) => {
          const f = p.floored()
          if (f.y < 51) return { name: 'netherrack', boundingBox: 'block', position: f }
          if (f.x === 120 && f.y === 51 && f.z === 34) return { name: feetBlockName, boundingBox: 'empty', position: f }
          return { name: 'air', boundingBox: 'empty', position: f }
        },
        dig: async () => {}
      }
      const ctx = cjsContext({
        require: (id: string) => id.includes('lava-escape') ? { inLava: () => false } : {},
        gameClock: { now: () => 200000 },
        feetCell: (b: any) => b.entity.position.floored(),
        nearestCloseMelee: () => null,
        lavaBelow: () => false,
        onNarrowLedge: () => false,
        around: () => ({ open: [], wet: [] }),
        bodyOf: (f: any) => [f, f.offset(0, 1, 0)],
        descend: async () => 0,
        digDownInPlace: async () => 0,
        seal: async () => { sealCalls++; return 4 },
        D: { seen: () => ({ name: 'netherrack', boundingBox: 'block' }), placeAt: async () => true },
        airish: () => false,
        LIQUID: /lava|water/,
        xyz: (p: any) => p
      })
      const coverHere = vm.runInNewContext(`${src}; coverHere`, ctx)
      const res = await coverHere({ bot }, { aborted: false })
      return { res, sealCalls }
    }

    // Subcase A: dry fire on clean air/netherrack (w194-l3/s1@77.1m) -> MUST seal walls!
    const dry = await runCover('air')
    assert.equal(dry.res.ok, true, `coverHere in DRY fire at hp=8 must seal walls, not refuse; got ${JSON.stringify(dry.res)}`)
    assert.ok(dry.sealCalls >= 1, 'must call sealAround to close box around burning bot')

    // Subcase B: still physically standing IN an unextinguished fire block -> still refuses to burrow in fire!
    const liveFire = await runCover('fire')
    assert.equal(liveFire.res.ok, false, 'must still refuse coverHere when standing inside an unextinguished fire block at hp=8 without FR')
    assert.equal(liveFire.sealCalls, 0)
  })

  it('W195-4: hp<=6 Nether goto enforces maxFallHp:0/sprint:false, returnFromNether eats at hp<=4, and walkToward clamps maxDropDown=1 (w194-l3 s4 & l25 s3)', async () => {
    // Part A: travel.ts goToward at hp=1 passes maxFallHp:0, sprint:false, sprintJump:false, descent:false
    const st1: any = {
      health: 1,
      food: 0,
      dimension: 'the_nether',
      pos: { x: 52, y: 74, z: -96 },
      armor: {},
      inventory: { netherrack: 98, cobblestone: 81 },
      tactics: { threatLevel: 0 }
    }
    const gotoCalls: any[] = []
    const c1 = campaign(st1, { foes: 0, inLava: false, onFire: false }, (method, params) => {
      if (method === 'goto') {
        gotoCalls.push(params)
        st1.pos = { x: 19, y: 74, z: -19 }
        return { ok: true }
      }
      return {}
    })
    await c1.goToward({ x: 19, y: 74, z: -19 }, 4, 1, null, { home: true })
    assert.ok(gotoCalls.length >= 1)
    assert.equal(gotoCalls[0].maxFallHp, 0, `hp=1 Nether goto MUST pass maxFallHp:0; got ${JSON.stringify(gotoCalls[0])}`)
    assert.equal(gotoCalls[0].sprint, false)
    assert.equal(gotoCalls[0].descent, false)

    // Part B: returnFromNether at hp=3 with carried cooked_mutton eats BEFORE bare goto
    const st2: any = {
      health: 3,
      food: 12,
      dimension: 'the_nether',
      pos: { x: 75, y: 77, z: 60 },
      armor: { feet: 'golden_boots' },
      inventory: { cooked_mutton: 4, stone_pickaxe: 2, netherrack: 64 },
      tactics: { threatLevel: 0 }
    }
    const order: string[] = []
    const c2 = campaign(st2, { foes: 0, inLava: false, onFire: false }, (method, params) => {
      order.push(method)
      if (method === 'eat') { st2.food = 20; st2.health = 10; return { ok: true } }
      if (method === 'goto') { st2.pos = { x: 0, y: 64, z: 0 }; return { ok: true } }
      if (method === 'portal' && params?.mode === 'enter') { st2.dimension = 'overworld'; return { ok: true } }
      return {}
    })
    c2.known.netherPortal = { x: 0, y: 64, z: 0 }
    await c2.returnFromNether()
    const eatIdx = order.indexOf('eat')
    const gotoIdx = order.indexOf('goto')
    assert.ok(eatIdx >= 0 && (gotoIdx === -1 || eatIdx < gotoIdx),
      `returnFromNether at hp=3 with food MUST eat before walking out; order=${JSON.stringify(order)}`)

    // Part C: nether/walk.ts walkToward clamps maxDropDown=1 at hp=4 even WITH a pickaxe & y<65
    let seenDrop: number | null = null
    const movements: any = { maxDropDown: 4, allowParkour: true, allowSprinting: true, allow1by1towers: true, canDig: true }
    await withMockedModule('../src/nether/walk', {
      '../worlds': { worldOf: () => 'the_nether' },
      '../movement': {
        xyz: (p: any) => p,
        stuckGuard: () => ({ promise: new Promise(() => {}), stop () {} }),
        travelXZ: async () => { seenDrop = movements.maxDropDown; return { ok: true } },
        gotoPath: () => { seenDrop = movements.maxDropDown; return Promise.resolve() }
      },
      './dig': { sleep: async () => {}, bore: async () => ({ ok: false, dug: 0, moved: 0 }) }
    }, async (walkMod) => {
      const bot: any = {
        health: 4,
        game: { dimension: 'the_nether' },
        entity: { position: new Vec3(0, 55, 0) },
        inventory: { items: () => [{ name: 'iron_pickaxe', count: 1 }] },
        pathfinder: { movements, setGoal () {} },
        on () {},
        removeListener () {}
      }
      await walkMod.walkToward({ bot }, { aborted: false, onAbort: [] }, new Vec3(10, 55, 0), Date.now() + 10000, { range: 2 })
    })
    assert.equal(seenDrop, 1, `walkToward at hp=4 in Nether MUST clamp maxDropDown=1; got ${seenDrop}`)
    assert.equal(movements.maxDropDown, 4, 'walkToward must restore movements.maxDropDown afterward')
  })

  it('W195-5: fortress/legs.ts needsBurnBail aborts at hp=12 when unarmored (!goldWorn) with Piglins nearby (w194-l3 s3@32.1m)', () => {
    const src = declSource(require.resolve('../src/fortress/legs'), 'needsBurnBail')
    const makeFn = (goldWornVal: boolean, piglinsVal: boolean) => {
      const ctx = cjsContext({
        require: (id: string) => id === '../bastion/take-gold-block' ? { goldWorn: () => goldWornVal } : require(id),
        isBurningNoFireRes: () => false,
        goldAngerActive: () => false,
        piglinsAround: () => piglinsVal
      })
      return vm.runInNewContext(`${src}; needsBurnBail`, ctx)
    }

    // Without gold armor + Piglins nearby at hp=12 -> MUST bail immediately (not wait until hp=4)!
    assert.equal(makeFn(false, true)({ health: 12 }), true, 'unarmored at hp=12 with Piglins nearby MUST abort fortress leg')
    // Control: with golden_boots + not burning at hp=12 -> continues normally
    assert.equal(makeFn(true, true)({ health: 12 }), false, 'gold-armored non-burning at hp=12 should NOT prematurely abort')
    // Control: unarmored at hp=18 with Piglins nearby -> still enters normally (handled by cover/bore)
    assert.equal(makeFn(false, true)({ health: 18 }), false)
  })
})

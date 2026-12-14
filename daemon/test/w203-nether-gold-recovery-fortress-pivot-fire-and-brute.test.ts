'use strict'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import '../src/speedrun-defaults'
import * as gameClock from '../src/game-clock'
import { emptyWorld, fact, amount } from '../src/core/world-state'
import { speedrunRegistry } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { campaign } from './campaign-fixture'

// Wave 203 Nether behavioral tests (0 source-regex, pure LF, dist/-compatible):
// 1. W203-1: bastion/run-loop.ts does NOT false-abort gold mining when sealed in own tunnel or Brute is >6.5 bl. / |dy|>3.5,
//    and exits sealedSurvey after 2 consecutive zero-movement probes instead of burning 6 probes x 115s on 1 cell (w200-l25/s1, w202-l25/s2).
// 2. W203-2: stages/nether.ts defers bastion after 2x 'бастион не узнан' when known.fortress exists and rods are needed (w202-l25/s2).
// 3. W203-3: core/speedrun.ts picks GetBlazeRods over blind HuntEndermen when fortress is known and bastion is paused/exhausted (w202-l25/s3).
// 4. W203-4: director/fire.ts punches waist-level dy=+1.0 fire and adjacent Nether 3x2x3 fire when entity.isOnFire=true (w202-l25/s1@9.4m).
// 5. W203-5: nether-cover.ts mouthThreat catches flanking/rear piglin_brute <=12 bl. via 360° honest seesMob and stops descend() before stepping down (w202-l25/s4@9.1m).

function withPatchedExports<T> (
  targetRel: string,
  patches: Record<string, Record<string, any>>,
  run: (mod: any) => Promise<T> | T
): Promise<T> {
  const targetId = require.resolve(targetRel)
  const targetDir = path.dirname(targetId)
  const saved = new Map<string, any>()
  const touched: string[] = [targetId]
  saved.set(targetId, require.cache[targetId])
  for (const [spec, patch] of Object.entries(patches)) {
    const resolved = spec.startsWith('.') ? require.resolve(path.resolve(targetDir, spec)) : require.resolve(spec)
    const origMod = require(resolved)
    if (!saved.has(resolved)) {
      saved.set(resolved, require.cache[resolved])
      touched.push(resolved)
    }
    const cloned = Object.assign({}, origMod, patch)
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: cloned } as any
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

describe('Wave 203 Nether: restore gold mining, fast unrecognized-bastion exit, fortress pivot, waist-fire punch & 360° brute guard', () => {
  it('W203-1: run-loop.ts keeps mining when sealed in own tunnel or Brute is >6.5 bl./off-floor, and exits sealedSurvey after 2 zero-movement probes', async () => {
    let probeCalls = 0
    let brutePos = new Vec3(9, 52, 0) // 9 bl. (>6.5) -> must NOT abort!
    await withPatchedExports(
      '../src/bastion/run-loop',
      {
        '../nether-cover': {
          blind: () => true,
          closedBore: async () => {
            probeCalls++
            await new Promise(r => setTimeout(r, 230))
            return { ok: false, moved: 0, down: 0, dug: 0, placed: 0, why: 'устье в пещеру' }
          }
        },
        './predict-gold': {
          predictGoldAsync: async () => ({ start: { all: [] }, gold: [], pieces: [] }),
          eatIfHungry: async () => {}
        },
        '../tunnel': {
          lowPicks: () => 2,
          lowUses: () => 200,
          highPickUses: () => 200,
          restockPicks: async () => 0,
          pickBudget: () => ({ craftable: 0 })
        },
        './take-gold-block': {
          mobs: (_b: any, name: string, r: number) => {
            if (name !== 'piglin_brute') return []
            const d = brutePos.distanceTo(new Vec3(0, 52, 0))
            return d <= r ? [{ id: 9, name: 'piglin_brute', position: brutePos }] : []
          },
          seesMob: () => true,
          goldWorn: () => true,
          survey: () => {},
          inLava: () => false
        },
        './defense': {
          bruteDefense: async () => false,
          hunker: async () => false,
          answerAttack: async () => false
        }
      },
      async (runLoop) => {
        const makeBx = (sealedInOwn: boolean) => {
          const pos = new Vec3(0, 52, 0)
          const bot: any = {
            entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
            game: { dimension: 'the_nether', minY: 0, height: 128 },
            world: { getColumn: () => null },
            registry: { blocksByName: {}, blocks: {} },
            health: 20,
            food: 20,
            entities: {},
            inventory: {
              items: () => [{ name: 'stone_pickaxe', count: 2 }, { name: 'iron_pickaxe', count: 1 }],
              slots: [null, null, null, null, null, null, null, null, { name: 'golden_boots', count: 1 }]
            },
            blockAt: () => ({ name: 'netherrack', boundingBox: 'block', position: pos }),
            findBlocks: () => [],
            clearControlStates () {},
            pathfinder: { setGoal () {} }
          }
          const st: any = {
            gold: new Map(), chestSeen: new Map(), looted: new Set(), pred: new Map(),
            bricks: new Map(), skip: new Map(), probes: 0, sealed: true, entryDone: true,
            sealedDone: false, notRecognized: false, surveyDug: 0, towered: 1,
            sealedState: sealedInOwn ? { own: new Set(['0,52,0']), exposed: false } : null,
            blocks: 0, bribed: 0, traded: 0, chests: [], gained: {},
            fights: [], tossed: [], hurts: [], plans: [], been: [], visited: new Set()
          }
          return {
            session: { bot, mcData: { blocksByName: {} } },
            bot,
            ctl: { aborted: false, onAbort: [] },
            st,
            p: { gold: 32 },
            mode: 'auto',
            wantPearls: 12,
            wantObs: 0,
            wantFire: 0,
            keep: 0,
            center: new Vec3(20, 52, 0),
            points: [],
            deadline: gameClock.now() + 90000,
            goldPhaseEnd: gameClock.now() + 90000,
            t0: gameClock.now(),
            ret: null as any
          }
        }

        // Case A: Brute at 9 bl. (>6.5) -> must NOT fire bruteCloseBail; exits after 3 zero-movement probes (cutting 6->3 while preserving W160/W170 3rd-angle check!)
        probeCalls = 0
        brutePos = new Vec3(9, 52, 0)
        const bxA = makeBx(false)
        await runLoop.mineLoop(bxA)
        assert.equal(bxA.ret, null, 'Brute at 9 bl. must NOT fire 200ms bruteCloseBail')
        assert.equal(bxA.st.notRecognized, true, 'must stop sealedSurvey cleanly after 3 zero-movement probes')
        assert.equal(probeCalls, 3, `must stop after 3 zero-movement probes instead of 6; got ${probeCalls}`)

        // Case B: Brute at 5 bl. BUT bot is safely sealed in own tunnel -> must NOT fire bruteCloseBail!
        probeCalls = 0
        brutePos = new Vec3(5, 52, 0)
        const bxB = makeBx(true)
        await runLoop.mineLoop(bxB)
        assert.equal(bxB.ret, null, 'sealed-in-own-tunnel bot must NOT abort on external Brute at 5 bl.')
        assert.equal(probeCalls, 3, 'completes 3 probes cleanly without bruteCloseBail')
      }
    )
  })

  it('W203-2: stages/nether.ts defers bastion after 2x unrecognized visits when known.fortress exists and rods are needed (w202-l25/s2)', async () => {
    let bastionCalls = 0
    const st: any = {
      dimension: 'the_nether',
      pos: { x: 10, y: 62, z: 61 },
      health: 20,
      food: 20,
      armor: { feet: 'golden_boots' },
      inventory: {
        stone_pickaxe: 2,
        iron_pickaxe: 1,
        iron_sword: 1,
        cooked_mutton: 8,
        oak_planks: 8,
        crafting_table: 1,
        cobblestone: 64
      },
      tactics: { threatLevel: 0, state: {} }
    }
    const sit: any = { foes: 0, inLava: false, onFire: false, pickLeft: 350, fight: { order: [] } }
    const logs: string[] = []
    const c = campaign(st, sit, (method) => {
      if (method === 'recall') {
        return {
          state: {
            places: {
              'бастион (ад)': { x: 4, y: 68, z: 91, dimension: 'the_nether' },
              'крепость (ад)': { x: -67, y: 34, z: 35, dimension: 'the_nether' }
            }
          }
        }
      }
      if (method === 'bastion') {
        bastionCalls++
        return {
          rpcResult: {
            status: 'done',
            detail: {
              goldBlocksDug: 0,
              ingotsTraded: 0,
              notRecognized: true,
              stopped: 'бастион не узнан — доступных целей после обзора нет',
              sealed: { dug: 0 },
              bag: { gold_ingot: 0, gold_block: 0 }
            },
            state: st,
            events: []
          }
        }
      }
      if (method === 'nether_tunnel') {
        return { rpcResult: { status: 'done', detail: { ok: false, moved: 0, why: 'устье в пещеру (проёмов 1)' }, state: st, events: [] } }
      }
      return { rpcResult: { status: 'done', detail: {}, state: st, events: [] } }
    }, { logs })
    await c.readMemory()
    c.known.fortress = { x: -67, y: 34, z: 35 }
    c.known.bastions = [{ key: 'бастион (ад)', x: 4, y: 68, z: 91 }]
    c.hooks({ spares: async () => {}, recoverGuard: async () => {} })
    // 1st unrecognized visit: bastion still active (facts.bastion === true)
    await c.runStage('bastion')
    assert.equal(bastionCalls, 1, '1st run executes 1 bastion visit')
    const obs1 = await c.worldObservation()
    assert.equal(obs1.facts.bastion?.value, true, 'after 1st unrecognized visit bastion is still active')
    // 2nd unrecognized visit with known.fortress + rodsWanted: MUST defer immediately (facts.bastion !== true)
    // so BastionBarter is taken off the table and the graph pivots instead of a 3rd 695s bastion visit!
    await c.runStage('bastion')
    assert.equal(bastionCalls, 2, '2nd run executes 2nd bastion visit')
    const obs2 = await c.worldObservation()
    assert.notEqual(obs2.facts.bastion?.value, true,
      `after 2x unrecognized bastion with known.fortress + rodsWanted, active bastion MUST be deferred (facts.bastion!==true); got ${JSON.stringify(obs2.facts.bastion)}`)
    assert.ok(logs.some(l => /2× «бастион не узнан» при известной крепости/.test(l)), 'must log known-fortress pivot deferral')
  })

  it('W203-3: core/speedrun.ts picks GetBlazeRods over blind HuntEndermen when fortress is known and bastion is paused/exhausted (w202-l25/s3)', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const s = emptyWorld()
    s.dimension = 'the_nether'
    s.position = { x: 6, y: 62, z: 9 }
    s.health = 20
    s.hunger = 20
    s.resources = { gold: 0, pearls: 0, rods: 0, food: 8, food_points: 48, iron_pick: 1, stone_tool: 3, shield: 1 }
    s.facts = {
      fortress: fact(true, 'observed', 0),
      fortress_position: fact({ x: 59, y: 65, z: 9 }, 'observed', 0),
      bastion: fact(false, 'observed', 0),
      bastions_exhausted: fact(true, 'observed', 0),
      blaze_allowed: fact(true, 'observed', 0),
      nether_tools_ready: fact(true, 'observed', 0),
      nether_pick_swings: fact(400, 'observed', 0),
      endermen_seconds_per_pearl: fact(900, 'observed', 0),
      fire_resistance_count: fact(0, 'observed', 0),
      fire_resistance_active: fact(false, 'observed', 0),
      nether_portal: fact(true, 'observed', 0),
      nether_portal_position: fact({ x: 6, y: 64, z: 9 }, 'observed', 0)
    }
    const goal = (x: any) => amount(x, 'rods') * 2 >= 12 && amount(x, 'pearls') >= 12
    const p = plan(reg, s, goal)
    assert.equal(p.steps[0]?.id, 'GetBlazeRods',
      `with known fortress and blind endermen (900s/pearl), GetBlazeRods must come before HuntEndermen; got ${p.steps.map(x => x.id).join(' -> ')}`)
  })

  it('W203-4: director/fire.ts punches waist-level dy=+1.0 fire and adjacent Nether 3x2x3 fire when entity.isOnFire=true (w202-l25/s1@9.4m)', async () => {
    const { escapeFire } = require('../src/director/fire') as typeof import('../src/director/fire')
    // Case A: fire block at (-33, 60, -68) = dy +1.0 while bot feet at (-33, 59, -68)!
    let waistFireLit = true
    let dugWaist = 0
    const botA: any = {
      game: { dimension: 'the_nether' },
      entity: { position: new Vec3(-32.5, 59, -67.5), onGround: true, isOnFire: true, metadata: [1], yaw: 0, pitch: 0 },
      inventory: { items: () => [{ name: 'cooked_mutton', count: 4 }] },
      blockAt: (p: any) => {
        if (waistFireLit && p.x === -33 && p.y === 60 && p.z === -68) return { name: 'fire', boundingBox: 'empty', position: new Vec3(-33, 60, -68) }
        if (p.y === 58) return { name: 'netherrack', boundingBox: 'block', position: p.clone() }
        return { name: 'air', boundingBox: 'empty', position: p.clone() }
      },
      lookAt: async () => {},
      dig: async (b: any) => { if (b.name === 'fire') { waistFireLit = false; dugWaist++ } },
      setControlState () {},
      clearControlStates () {}
    }
    const rA = await escapeFire({ bot: botA }, { aborted: false, onAbort: [] })
    assert.equal(dugWaist, 1, `must punch waist-level dy=+1.0 fire block; res=${JSON.stringify(rA)}`)
    assert.equal(rA.detail.plan, 'punch-fire', 'must use 0-tick punch-fire plan')

    // Case B: entity.isOnFire=true with fire block adjacent at (-32, 60, -68) (dx=+1, dy=+1) not touching feet!
    let adjFireLit = true
    let dugAdj = 0
    const botB: any = {
      game: { dimension: 'the_nether' },
      entity: { position: new Vec3(-32.5, 59, -67.5), onGround: true, isOnFire: true, metadata: [1], yaw: 0, pitch: 0 },
      inventory: { items: () => [] },
      blockAt: (p: any) => {
        if (adjFireLit && p.x === -32 && p.y === 60 && p.z === -68) return { name: 'fire', boundingBox: 'empty', position: new Vec3(-32, 60, -68) }
        if (p.y === 58) return { name: 'netherrack', boundingBox: 'block', position: p.clone() }
        return { name: 'air', boundingBox: 'empty', position: p.clone() }
      },
      lookAt: async () => {},
      dig: async (b: any) => { if (b.name === 'fire') { adjFireLit = false; dugAdj++ } },
      setControlState () {},
      clearControlStates () {}
    }
    const rB = await escapeFire({ bot: botB }, { aborted: false, onAbort: [] })
    assert.equal(dugAdj, 1, `must punch adjacent 3x2x3 Nether fire while entity is burning; res=${JSON.stringify(rB)}`)
  })

  it('W203-5: nether-cover.ts mouthThreat detects flanking piglin_brute <=12 bl. via 360° seesMob and stops descend() before stepping down (w202-l25/s4@9.1m)', async () => {
    let stairCalls = 0
    await withPatchedExports(
      '../src/nether-cover',
      {
        './perception/eyes': {
          // Simulates FOV-limited eyes.entities missing a flanking/rear Brute!
          entities: () => [],
          seesNow: () => true
        },
        './bastion/take-gold-block': {
          mobs: (_b: any, name: string, r: number) =>
            name === 'piglin_brute' && r >= 8 ? [{ id: 77, name: 'piglin_brute', position: new Vec3(76, 65, 29) }] : [],
          seesMob: () => true
        },
        './brute-memory': { observe () {} },
        './endportal-descent': {
          SPIRAL: [[1, 0], [0, 1], [-1, 0], [0, -1]],
          seen: () => ({ name: 'netherrack', boundingBox: 'block' }),
          placeAt: async () => true,
          stairStep: async () => { stairCalls++; return { moved: true, k: 0 } }
        },
        './fortify': { feetCell: (b: any) => b.entity.position.floored() },
        './tactics/lava-escape': { inLava: () => false },
        './cast': { hearLava: () => [] }
      },
      async (nc) => {
        const bot: any = {
          entity: { position: new Vec3(76.5, 65, 23.5), onGround: true },
          entities: { 77: { id: 77, name: 'piglin_brute', position: new Vec3(76, 65, 29) } },
          blockAt: () => ({ name: 'netherrack', boundingBox: 'block' }),
          setControlState () {}
        }
        const threat = nc.mouthThreat(bot)
        assert.ok(threat && threat.name === 'piglin_brute', `360° honest seesMob must catch flanking Brute; got ${JSON.stringify(threat)}`)

        const out: any = { dug: 0, placed: 0, down: 0, unsealed: 0 }
        const went = await nc.descend({ bot }, { aborted: false }, 3, [1, 0], out, 40)
        assert.equal(went, 0, 'descend() must NOT step down when a visible Brute is present')
        assert.equal(stairCalls, 0, 'stairStep must NOT execute when pre-step closeThreat catches a Brute')
        assert.match(String(out.danger || ''), /piglin_brute/, `descend() must report piglin_brute danger; out=${JSON.stringify(out)}`)
      }
    )
  })
})

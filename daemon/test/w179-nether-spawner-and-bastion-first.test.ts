'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import '../src/speedrun-defaults'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, fact } from '../src/core/world-state'
import { campaign } from './campaign-fixture'
import { campaignVm } from './campaign-source'

test('W179-1: speedrun planner prioritizes FindBastions -> BastionBarter over bare no-FR GetBlazeRods when fortress=true, bastion=unknown, pearls=0, FR=0', () => {
  const reg = speedrunRegistry({ eyes: 12 })
  const s = emptyWorld()
  s.dimension = 'the_nether'
  s.position = { x: 9, y: 74, z: -48 }
  s.health = 20
  s.hunger = 20
  s.facts.portal = fact(true, 'observed', 0)
  s.facts.portal_position = fact({ x: -241, y: 66, z: -384 }, 'observed', 0)
  s.facts.entered_nether = fact(true, 'observed', 0)
  s.facts.nether_portal = fact(true, 'observed', 0)
  s.facts.nether_portal_position = fact({ x: -35, y: 65, z: -55 }, 'observed', 0)
  s.facts.nether_ready = fact(true, 'observed', 0)
  s.facts.nether_tools_ready = fact(true, 'observed', 0)
  s.facts.nether_pick_swings = fact(360, 'observed', 0)
  s.facts.fortress = fact(true, 'observed', 0)
  s.facts.fortress_position = fact({ x: -19, y: 53, z: 59 }, 'observed', 0)
  s.facts.bastions_exhausted = fact(false, 'observed', 0)
  s.facts.blaze_allowed = fact(true, 'observed', 0)
  s.facts.fire_resistance_count = fact(0, 'observed', 0)
  s.facts.end_ready = fact(true, 'observed', 0)
  s.facts.dragon_dead = fact(false, 'observed', 0)
  s.resources = {
    wood: 6, stone_tool: 3, iron: 4, raw_iron: 0, iron_pick: 1, diamond_pick: 0,
    food: 8, food_points: 48, bucket: 1, water: 1, lighter: 1, obsidian: 0,
    beds: 4, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, blocks: 64, shield: 1
  }
  s.inventory = {
    iron_pickaxe: 1, stone_pickaxe: 2, iron_sword: 1, cooked_mutton: 8, cobblestone: 64, golden_boots: 1
  }

  const p = plan(reg, s, dragonGoal)
  const ids = p.steps.map(x => x.id)
  const idxFindBast = ids.indexOf('FindBastions')
  const idxBast = ids.indexOf('BastionBarter')
  const idxRods = ids.indexOf('GetBlazeRods')
  assert.equal(ids[0], 'FindBastions', `must start with FindBastions instead of bare no-FR GetBlazeRods; got ${ids.slice(0, 5).join(' -> ')}`)
  assert.ok(idxFindBast >= 0 && idxBast > idxFindBast && idxRods > idxBast,
    `must order FindBastions -> BastionBarter -> GetBlazeRods; got ${ids.join(' -> ')}`)

  // Verify GetBlazeRods retryCondition re-admits once FR is acquired
  const sWithFr = { ...s, facts: { ...s.facts, fire_resistance_count: fact(2, 'observed', 1000) } }
  const rodsStrat = reg.get('GetBlazeRods')!
  assert.equal(rodsStrat.retryCondition?.(s, sWithFr), true, 'acquiring FR must re-admit GetBlazeRods after a dry no-FR attempt')
})

test('W179-2: returnFromNether records strategyInterrupted TACTICAL cell and escapes via flee instead of 100x goto livelock (w178-l25 s1@44..75m)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const st: any = {
    dimension: 'the_nether',
    pos: { x: 41, y: 45, z: -9 },
    health: 20,
    food: 18,
    inventory: { iron_sword: 1, cooked_mutton: 2, soul_soil: 64 },
    armor: { feet: 'golden_boots' }
  }
  const c = campaign(st, { foes: 0, pickLeft: 0, inLava: false, onFire: false, food: 2 }, (method, params) => {
    calls.push({ method, params })
    if (method === 'goto') {
      return { rpcResult: { status: 'interrupted', code: 'TACTICAL', detail: {}, state: st, events: [] } }
    }
    if (method === 'flee') {
      st.pos = { x: 20, y: 45, z: -20 }
      return { ok: true }
    }
    if (method === 'portal') {
      st.dimension = 'overworld'
      return { went: true }
    }
    return {}
  }, { env: { ND_NE_RECOVER: '0', ND_NE_ROUTE: '0', ND_BLZ_RETRACE: '0' } })
  c.known.netherPortal = { x: -35, y: 65, z: -55 }

  // 2 consecutive TACTICAL interrupts on (41,45,-9) -> 3rd call MUST fire shielded flee BEFORE goto!
  await c.returnFromNether().catch(() => null)
  await c.returnFromNether().catch(() => null)
  await c.returnFromNether().catch(() => null)

  const fleeCalls = calls.filter(x => x.method === 'flee')
  assert.ok(fleeCalls.length >= 1, `after 2x TACTICAL goto on same cell, returnFromNether MUST trigger flee; calls=${JSON.stringify(calls.map(x => x.method))}`)
})

test('W179-3: callFortress near-bastion breakout rotates angle, lifts y at y<=44, and caps zero-move repeats at 2 (w178-l3 s4@88..100m)', async () => {
  const tunnels: any[] = []
  let fortCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 16, food: 16, pos: { x: 121, y: 40, z: 30 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: { cobblestone: 80, stone_pickaxe: 3 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 0, armed: false, inWater: false, inLava: false, buried: false, pickLeft: 300 };
    known.bastions = [{ x: 95, y: 46, z: 33 }];
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => {
      if (method === 'nether_tunnel') {
        testTunnels.push(params);
        // Simulate blocked opening: 0 movement
        return { status: 'done', detail: { ok: false, stopped: 'piglin_brute: stopped at a newly visible opening' } };
      }
      if (method === 'fortress') {
        testFort.n++;
        throw Object.assign(new Error('STRATEGY_INTERRUPTED: tactical'), { strategyInterrupted: true });
      }
      return { status: 'done', detail: {} };
    };
    resetFortressTacticalState();
    module.exports = { callFortress };
  `, { globals: { testTunnels: tunnels, testFort: { n: 0 } } })

  for (let i = 0; i < 4; i++) {
    await ctx.module.exports.callFortress({ high: true }).catch(() => null)
  }
  assert.equal(tunnels.length, 2, `zero-move near-bastion breakouts MUST cap at 2 instead of looping 10x; got ${tunnels.length}`)
  assert.ok(tunnels[0].y >= 46, `at y=40 (<=44), breakout tunnel must lift target y to >=46; got ${tunnels[0].y}`)
  assert.ok(tunnels[0].x !== tunnels[1].x || tunnels[0].z !== tunnels[1].z,
    `2nd breakout must rotate heading instead of hitting identical coords: ${JSON.stringify(tunnels)}`)
})

test('W179-4: fortress/sweep breakoutFromEnclosed at y=40 passes minY<=40 to bore() instead of deadlocking at minY=44 (w178-l3 s4@89..100m)', async () => {
  const { Vec3 } = require('vec3')
  const sweepPath = require.resolve('../src/fortress/sweep')
  const netherPath = require.resolve('../src/nether')
  const lookPath = require.resolve('../src/fortress/look')
  const legsPath = require.resolve('../src/fortress/legs')
  const buildPath = require.resolve('../src/build')

  const saved = new Map<string, any>()
  for (const p of [sweepPath, netherPath, lookPath, legsPath, buildPath]) saved.set(p, require.cache[p])

  const boreOpts: any[] = []
  try {
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    const ctl = { aborted: false }
    require.cache[netherPath] = fakeModule(netherPath, {
      bore: async (_s: any, _ctl: any, _to: any, opts: any) => {
        boreOpts.push(opts)
        // Move bot 10 bl. horizontally once minY permits digging at y=40!
        if ((opts?.minY ?? 44) <= 40) {
          _s.bot.entity.position = _s.bot.entity.position.offset(10, 0, 0)
          ctl.aborted = true
          return { ok: true, moved: 10 }
        }
        return { ok: false, moved: 0, why: 'ниже minY не иду' }
      }
    })
    const origLook = require(lookPath)
    require.cache[lookPath] = fakeModule(lookPath, {
      ...origLook,
      look: () => ({ seen: 0, seenList: [], bastion: null }),
      highLook: async () => ({ v: { seen: 0 }, up: 0, skipped: true, seen: 0, bastion: 0 }),
      openDirections: () => [],
      rayClear: () => 1
    })
    require.cache[legsPath] = fakeModule(legsPath, {
      legTo: async (s: any) => {
        s.bot.entity.position = s.bot.entity.position.offset(1, 0, 0)
        return { ok: true, covered: true }
      },
      keepBlocks: async () => {},
      goldOnTheWay: async () => {},
      woodOnTheWay: async () => {},
      stoneOnTheWay: async () => {},
      climbWalk: async () => ({ ok: false })
    })
    require.cache[buildPath] = fakeModule(buildPath, {
      digUp: async () => ({ dug: 0, stopped: 'blocked' })
    })
    delete require.cache[sweepPath]
    const SW = require(sweepPath)

    const bot: any = {
      health: 16,
      world: 'the_nether',
      game: { dimension: 'the_nether' },
      entity: { position: new Vec3(121, 40, 30) },
      inventory: { items: () => [{ name: 'stone_pickaxe', count: 1 }] },
      blockAt: () => ({ name: 'netherrack', boundingBox: 'block' })
    }
    const session: any = {
      bot,
      mcData: {},
      journal: { read: () => ({ places: {} }), patch () {} }
    }
    await SW.sweep(session, ctl, { deadline: Date.now() + 30000, high: false, want: 'fortress', legs: [], glance: async () => ({ seen: 0 }), hit: () => false })

    assert.ok(boreOpts.length >= 1, 'breakoutFromEnclosed at y=40 must invoke nether.bore()')
    assert.ok(boreOpts[0].minY <= 40 && boreOpts[0].minY >= 34,
      `at y=40, bore() minY must be in [34..40] (not 44!); got ${boreOpts[0].minY}`)
    assert.ok(bot.entity.position.x >= 131, `bot must actually break out horizontally at y=40; pos=${bot.entity.position}`)
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

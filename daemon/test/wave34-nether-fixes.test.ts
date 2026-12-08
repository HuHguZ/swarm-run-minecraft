'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'
const Vec3: typeof import('vec3').Vec3 = require('vec3')

test('W34-1: AcquireNetherTools blocked when starving (hp<=4, hunger<=2, food=0) with known nether_portal even under ND_GRAPH_HP_PRICE=1', () => {
  const prev = process.env.ND_GRAPH_HP_PRICE
  process.env.ND_GRAPH_HP_PRICE = '1'
  try {
    const modPath = require.resolve('../src/core/speedrun')
    delete require.cache[modPath]
    const { speedrunRegistry } = require('../src/core/speedrun') as typeof import('../src/core/speedrun')
    const reg = speedrunRegistry({})
    const strat = reg.get('AcquireNetherTools')!
    assert.ok(strat, 'AcquireNetherTools must exist')

    const baseState: any = {
      dimension: 'the_nether',
      health: 1,
      hunger: 0,
      inventory: {},
      resources: { food: 0, rods: 0, pearls: 0, eyes: 0, gold: 0, stone_tool: 0 },
      facts: {
        nether_portal: { status: 'known', value: true },
        nether_tools_ready: { status: 'known', value: false },
        nether_pick_swings: { status: 'known', value: 67 }
      }
    }
    assert.equal(strat.preconditions(baseState), false, 'starving at hp=1, hunger=0, food=0 must not select AcquireNetherTools')

    // With food or higher HP, ND_GRAPH_HP_PRICE=1 still allows AcquireNetherTools
    assert.equal(strat.preconditions({ ...baseState, health: 8, hunger: 12 }), true, 'hp=8 with hpPrice still allows AcquireNetherTools')
    assert.equal(strat.preconditions({ ...baseState, resources: { ...baseState.resources, food: 3 } }), true, 'food>0 still allows AcquireNetherTools')
  } finally {
    if (prev === undefined) delete process.env.ND_GRAPH_HP_PRICE
    else process.env.ND_GRAPH_HP_PRICE = prev
    delete require.cache[require.resolve('../src/core/speedrun')]
  }
})

test('W34-2a: droppedRods reachable allows y down to -7 and lava at dist 2 (rejecting only dist 1)', () => {
  const { droppedRods } = require('../src/blaze/targets') as typeof import('../src/blaze/targets')
  const v0 = new Vec3(0, 0, 0)
  const rodSafeNearLava2 = { id: 1, name: 'item', onGround: true, velocity: v0, position: new Vec3(10, 64, 10), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) }
  const rodBelow6 = { id: 2, name: 'item', onGround: true, velocity: v0, position: new Vec3(11, 58, 10), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) }
  const rodInLava1 = { id: 3, name: 'item', onGround: true, velocity: v0, position: new Vec3(20, 64, 20), getDroppedItem: () => ({ name: 'blaze_rod', count: 1 }) }

  const bot: any = {
    entity: { position: new Vec3(10, 64, 12), height: 1.8 },
    entities: { 1: rodSafeNearLava2, 2: rodBelow6, 3: rodInLava1 },
    registry: { blocksByName: { lava: { id: 99 } } },
    blockAt: (p: any) => {
      // Lava at x=12, y=64, z=10 (dist 2 from rodSafeNearLava2) and at x=21, y=64, z=20 (dist 1 from rodInLava1)
      if (p.x === 12 && p.y === 64 && p.z === 10) return { type: 99, name: 'lava', boundingBox: 'empty' }
      if (p.x === 21 && p.y === 64 && p.z === 20) return { type: 99, name: 'lava', boundingBox: 'empty' }
      if (p.y === 63 || p.y === 57) return { type: 1, name: 'nether_bricks', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
      return { type: 0, name: 'air', boundingBox: 'empty', shapes: [] }
    }
  }
  const count = droppedRods(bot, 20, { reachable: true })
  assert.equal(count, 2, 'should count rod at lava dist 2 and rod 6 bl below, but skip rod at lava dist 1')
})

test('W34-2b: collectRods uses fast direct sprint-dash first for close visible rods on solid floor', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'blaze', 'approach.ts'), 'utf8')
  const dashIdx = src.indexOf('flat0 <= 3.6 && Math.abs(p0.y - cur0.y) <= 1.3')
  const goIdx = src.indexOf('res = await go(left())')
  assert.ok(dashIdx > 0 && goIdx > 0 && dashIdx < goIdx, 'direct sprint-dash must execute before drops.pickOne')
  assert.match(src, /p\.y < me\.y - \(deep \? 12 : 7\) \|\| lavaNear\(bot, p, 1\)/)
})

test('W34-3: canBoxAt rejects thin bridge edge, boxRest fails fast without boxIn, and melee shares 45s boxOffUntil + digInNear radius 6', async () => {
  const bunker = require('../src/blaze/bunker') as typeof import('../src/blaze/bunker')
  const pos = new Vec3(0, 64, 0)
  const thinEdgeBot: any = {
    entity: { position: pos.offset(0.5, 0, 0.5) },
    health: 12,
    registry: { blocksByName: { lava: { id: 99 } } },
    inventory: { items: () => [{ name: 'cobblestone', count: 32 }] },
    pathfinder: { setGoal: () => {} },
    clearControlStates: () => {},
    blockAt: (p: any) => {
      // Only center floor (0,63,0) is solid; all 4 neighbors have air below and around -> unsealable edge
      if (p.x === 0 && p.y === 63 && p.z === 0) return { name: 'nether_bricks', boundingBox: 'block', type: 1 }
      return { name: 'air', boundingBox: 'empty', type: 0 }
    }
  }
  assert.equal(bunker.canBoxAt(thinEdgeBot, pos), false, 'thin edge with no neighbor floor must fail canBoxAt')

  const solidPlinthBot: any = {
    ...thinEdgeBot,
    blockAt: (p: any) => {
      if (p.y === 63) return { name: 'nether_bricks', boundingBox: 'block', type: 1 }
      return { name: 'air', boundingBox: 'empty', type: 0 }
    }
  }
  assert.equal(bunker.canBoxAt(solidPlinthBot, pos), true, 'solid 3x3 plinth must pass canBoxAt')

  const res = await bunker.boxRest({ bot: thinEdgeBot }, { aborted: false, onAbort: [] }, { toward: pos })
  assert.equal(res.rested, false)
  assert.equal(res.why, 'коробка не закрылась')
  assert.equal(res.tries.length, 0, 'boxRest must fail fast on unsealable edge without wasting fortify.boxIn tries')

  const meleeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'blaze-melee.ts'), 'utf8')
  assert.match(meleeSrc, /B\.digInNear\(bot, ctl, 6, \{ skipScreen: true \}\)/, 'digInNear radius must be raised to 6')
  assert.match(meleeSrc, /if \(!br\.rested\) out\.boxOffUntil = gameClock\.now\(\) \+ 45000/, 'bridgeFallback must set 45s boxOffUntil')
  assert.match(meleeSrc, /if \(!r\.rested\) out\.boxOffUntil = gameClock\.now\(\) \+ 45000/, 'urgentBoxHeal must set 45s boxOffUntil')
})

test('W34-4: FindBastions breaks repeated STRATEGY_INTERRUPTED loop and hands off to graph while preserving W19-1c literals', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'campaign', 'stages', 'nether.ts'), 'utf8')
  assert.match(src, /const tacShort = \(f\.status === 'interrupted' \|\| f\.code === 'TACTICAL'\) && \(Number\(fd\.seconds\) \|\| 0\) < 25/)
  assert.match(src, /if \(!tacShort\) setBastionSearchRuns\(bastionSearchRuns \+ 1\)/)
  assert.match(src, /const tacLimit = known\.fortress && rodsWanted\(\) \? 3 : 5/)
  assert.match(src, /bastionSearchPausedUntil = gameClock\.now\(\) \+ 180000/)
  assert.match(src, /throw new Error\(`поиск бастиона заблокирован тактикой/)
})

test('W34-5: sealedSurvey does gold-safe open approach when closedBore stalls on open terrain far from bastion', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'run-loop.ts'), 'utf8')
  assert.match(src, /const probeDescend = bot\.entity\.position\.y > 58 \? Math\.min\(10, Math\.floor\(bot\.entity\.position\.y - 52\)\) : 0/)
  assert.match(src, /\/на открытом: ни вниз\/\.test\(String\(r\.why \|\| ''\)\) && center && centerDist > 16 && !st\.openApproachTried/)
  assert.match(src, /walkUnlessBrute\(session, ctl, new goals\.GoalNear\(center\.x, center\.y, center\.z, 12\)/)
})

'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { REPO_ROOT } from '../src/paths'

test('W37-1: sealed-gold/route.ts blacklists lava/opening cells into S.badDigs, bad floors into S.badFloors, and skips only stuck endTargets on bubbleStalled', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'bastion', 'sealed-gold', 'route.ts'), 'utf8')
  assert.match(src, /const hazardCell = \/\(\?:жидкость\|новый проём\) после вскрытия у/)
  assert.match(src, /const badFloorCell = \/пол хода /)
  assert.match(src, /\(S\.badFloors \|\|= new Set\(\)\)\.add\(badFloorCell\[1\]\)/)
  assert.match(src, /const openCell = \/новый проём после вскрытия у /)
  assert.match(src, /const openingTargets = tk\.tgGoals\.filter\(q => q\.g\(end\.x, end\.y, end\.z\)\)\.map\(q => q\.t\.k\)/)
  // Preserve W8-1b and W29-1a budgets
  assert.match(src, /maxNodes: inTunnel \? 4000 : 8000, maxMs: 250/)
})

test('W37-2: blaze-melee enables ND_BLZ_REFLEX and ND_BLZ2_WALL by default and rodsApproach skips unguarded walk when a blaze sees us within 16 bl.', () => {
  const meleeSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'blaze-melee.ts'), 'utf8')
  const stagesSrc = fs.readFileSync(path.join(REPO_ROOT, 'daemon', 'src', 'blaze', 'farm-rods', 'stages.ts'), 'utf8')
  assert.match(meleeSrc, /const reflexOn = process\.env\.ND_BLZ_REFLEX !== '0'/)
  assert.match(meleeSrc, /const wallOn = process\.env\.ND_BLZ2_WALL !== '0'/)
  assert.match(stagesSrc, /const blazeWatchingApproach = liveBlazes\(bot, fr\.dead, 16\)\.some\(e => seesMe\(bot, e\)\)/)
  assert.match(stagesSrc, /if \(fr\.spawner && !blazeWatchingApproach && canApproachSpawner/)
})

test('W37-3: ReturnHomeForSupply does not force healthy hp=20, hunger=20 bot home for food=1 and adds realistic round-trip surcharge when healthy', () => {
  const { speedrunRegistry } = require('../src/core/speedrun') as typeof import('../src/core/speedrun')
  const { emptyWorld } = require('../src/core/world-state') as typeof import('../src/core/world-state')
  const reg = speedrunRegistry({})
  const ret = reg.get('ReturnHomeForSupply')!
  assert.ok(ret, 'ReturnHomeForSupply must exist')

  const healthyOneFood: any = {
    ...emptyWorld(),
    dimension: 'the_nether',
    position: { x: 0, y: 64, z: 0 },
    health: 20,
    hunger: 20,
    inventory: { cooked_beef: 1, stone_pickaxe: 3 },
    resources: { food: 1, rods: 0, pearls: 0, eyes: 0, gold: 0, stone_tool: 3 },
    facts: {
      nether_portal: { status: 'known', value: true, confidence: 1, source: 'observed', updatedAt: 0 },
      nether_tools_ready: { status: 'known', value: true, confidence: 1, source: 'observed', updatedAt: 0 },
      nether_pick_swings: { status: 'known', value: 300, confidence: 1, source: 'observed', updatedAt: 0 }
    }
  }
  assert.equal(ret.preconditions(healthyOneFood), false, 'healthy hp=20, hunger=20 bot with food=1 and 300 swings must not be forced home')

  const starving: any = { ...healthyOneFood, hunger: 8, resources: { ...healthyOneFood.resources, food: 0 } }
  assert.equal(ret.preconditions(starving), true, 'starving bot (food=0, hunger<=10) must still be eligible for ReturnHomeForSupply')

  const healthyToolsLow: any = {
    ...healthyOneFood,
    resources: { ...healthyOneFood.resources, food: 5 },
    facts: { ...healthyOneFood.facts, nether_tools_ready: { status: 'known', value: false }, nether_pick_swings: { status: 'known', value: 42 } }
  }
  const starvingLowTools: any = {
    ...healthyToolsLow,
    health: 8,
    hunger: 8,
    inventory: { stone_pickaxe: 1 },
    resources: { ...healthyToolsLow.resources, food: 0 }
  }
  assert.equal(ret.preconditions(healthyToolsLow), true)
  assert.ok(ret.estimateCost(healthyToolsLow) > ret.estimateCost(starvingLowTools), 'healthy non-starving ReturnHomeForSupply must carry round-trip cost surcharge')
})

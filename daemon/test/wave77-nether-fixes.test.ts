import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from '../src/paths'
import { speedrunRegistry, dragonGoal } from '../src/core/speedrun'
import { plan } from '../src/core/strategy'
import { emptyWorld, type Fact, type FactValue, type WorldState } from '../src/core/world-state'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

function knownFact (value: FactValue, source: Fact['source'] = 'observed'): Fact {
  return { status: 'known', value, source, at: 0, confidence: 1 }
}

function netherState (overrides: Partial<WorldState> = {}): WorldState {
  const base = emptyWorld()
  return {
    ...base,
    dimension: 'the_nether',
    position: { x: 40, y: 64, z: 40 },
    health: 20,
    hunger: 18,
    inventory: { stone_sword: 1, iron_pickaxe: 1, netherrack: 128, flint_and_steel: 1 },
    resources: { stone_tool: 1, iron_pick: 1, food: 0, food_points: 0, blocks: 128, pearls: 0, rods: 0, powder: 0, eyes: 0, gold: 0, beds: 0, water: 1, lighter: 1, bucket: 1 },
    facts: {
      portal: knownFact(true),
      nether_portal: knownFact(true),
      nether_portal_position: knownFact({ x: 0, y: 64, z: 0 }),
      nether_tools_ready: knownFact(true),
      nether_pick_swings: knownFact(250),
      fortress: knownFact(true),
      bastion: knownFact(true),
      bastions_exhausted: knownFact(false),
      blaze_allowed: knownFact(true)
    },
    structureSearchMs: 0,
    ...overrides
  }
}

describe('Wave 77 Nether fixes: FR drink/splash reliability, healthy active Nether pricing & immediate LeaveNether->Dragon', () => {
  it('W77-1: speedrun planner goes straight CraftEyes -> LeaveNether -> ... -> KillDragon when pearls>=12 && rods>=7', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const s = netherState({
      resources: { stone_tool: 1, iron_pick: 1, food: 0, food_points: 0, blocks: 128, pearls: 12, rods: 7, powder: 0, eyes: 0, gold: 0, beds: 0, water: 1, lighter: 1, bucket: 1 }
    })
    const res = plan(reg, s, dragonGoal)
    assert.ok(res && res.steps.length > 0, 'must find a plan to KillDragon')
    const ids = res.steps.map(st => st.id)
    assert.equal(ids[0], 'CraftEyes', `expected CraftEyes first, got ${ids.join(' -> ')}`)
    assert.equal(ids[1], 'LeaveNether', `expected LeaveNether second, got ${ids.join(' -> ')}`)
    assert.equal(ids[ids.length - 1], 'KillDragon')
    assert.ok(!ids.includes('ReturnHomeForSupply'), 'must not detour through ReturnHomeForSupply once 12 pearls + 7 rods are held')
  })

  it('W77-2: speedrun.ts prices healthy active Nether with FR/fortress or bastion above ReturnHomeForSupply while starving still retreats', () => {
    const reg = speedrunRegistry({ eyes: 12 })
    const retHome = reg.get('ReturnHomeForSupply')!
    const healthyFr = netherState({
      health: 20,
      hunger: 18,
      resources: { stone_tool: 1, iron_pick: 1, food: 0, food_points: 0, blocks: 128, pearls: 12, rods: 0, powder: 0, eyes: 0, gold: 0, beds: 0, water: 1, lighter: 1, bucket: 1 },
      facts: {
        portal: knownFact(true),
        nether_portal: knownFact(true),
        nether_portal_position: knownFact({ x: 0, y: 64, z: 0 }),
        nether_tools_ready: knownFact(true),
        nether_pick_swings: knownFact(250),
        fortress: knownFact(true),
        bastions_exhausted: knownFact(true),
        blaze_allowed: knownFact(true),
        fire_resistance_count: knownFact(1)
      }
    })
    const starving = netherState({
      health: 10,
      hunger: 8,
      resources: { stone_tool: 1, iron_pick: 1, food: 0, food_points: 0, blocks: 128, pearls: 12, rods: 0, powder: 0, eyes: 0, gold: 0, beds: 0, water: 1, lighter: 1, bucket: 1 },
      facts: {
        portal: knownFact(true),
        nether_portal: knownFact(true),
        nether_portal_position: knownFact({ x: 0, y: 64, z: 0 }),
        nether_tools_ready: knownFact(true),
        nether_pick_swings: knownFact(250),
        fortress: knownFact(true),
        bastions_exhausted: knownFact(true),
        blaze_allowed: knownFact(true)
      }
    })
    assert.ok(retHome.estimateCost(healthyFr) > retHome.estimateCost(starving) + 300 * 20,
      'healthy FR fortress bot must pay realistic OW round-trip surcharge vs starving bot')
    const pFr = plan(reg, healthyFr, dragonGoal)
    assert.equal(pFr?.steps[0]?.id, 'GetBlazeRods', `healthy FR bot at fortress should fight for rods first, got ${pFr?.steps.map(x => x.id).join(' -> ')}`)
  })

  it('W77-3: blaze-melee.ts retries busy FR drink/splash, enables initialFrClear, wires isBurningNow & defaults FR melee backoff ON', () => {
    const src = read('daemon/src/blaze-melee.ts')
    assert.match(src, /if \(\/заняты рефлексом\|взрывное не ушло\/\.test\(String\(d \|\| ''\)\) && k === 0\) \{ await sleep\(250\); continue \}/)
    assert.match(src, /const initialFrClear = !fr\(\) && !groundFoe && !blazes\.some\(e => feetDist\(e\) < 2\.2\)/)
    assert.match(src, /\(!close \|\| renewClear \|\| initialFrClear\)/)
    assert.match(src, /const earlyBurnCover = !fr\(\) && hp <= 11 && isBurningNow/)
    assert.match(src, /const fireDangerBailActive = fireDangerBail \|\| \(!fr\(\) && isBurningNow && hp <= 8\.5/)
    assert.match(src, /if \(process\.env\.ND_BLAZE_FR_PICK !== '0' && fr\(\) && hp < 8\)/)
  })

  it('W77-4: stages/nether.ts does not block FR spawner fight on foodBar 12..17 when healthy (hp>=16)', () => {
    const src = read('daemon/campaign/stages/nether.ts')
    assert.match(src, /if \(!\(await fedForBlazes\(\)\) && !\(fireResReady\(\) && \(state\.health \?\? 20\) >= 16 && \(state\.food \?\? 20\) >= 12\)\)/)
  })
})

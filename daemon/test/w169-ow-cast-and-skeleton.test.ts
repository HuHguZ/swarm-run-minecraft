'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { runDeepLava, resetDeepLavaMemory, type DeepLavaPort } from '../src/campaign/deep-lava'
import { campaignVm } from './campaign-source'

// ============================================================================
// W169-1a (w168-l3-fullrun s1@65..150m):
//   A) On y=-54 horizontal drift, "У кирки осталось ~41 удар" refills pickaxe
//      in place via p.prepare(160) and keeps advancing straight (no exit/reset).
//   B) Across consecutive runDeepLava calls on a monotonically advancing clock,
//      heading persists instead of resetting turn=0 ('north') and walking back
//      through the tunnel we just dug!
// ============================================================================

test('W169-1a: runDeepLava refills pickaxe in place on y=-54 and persists heading across consecutive calls', async () => {
  resetDeepLavaMemory()

  // Subcase A: in-place pickaxe refill keeps advancing east without exiting!
  {
    let time = 10000
    let pos = { x: 5, y: -54, z: 31 }
    let portal = false
    let prepares: number[] = []
    let tunnelDirs: string[] = []
    let refillCount = 0
    const port: DeepLavaPort = {
      now: () => time,
      stopped: () => false,
      position: () => ({ ...pos }),
      portal: () => portal,
      water: () => true,
      hear: false,
      initialTurn: 1, // east
      prepare: async (swings: number) => { prepares.push(swings); time += 1000 },
      cast: async () => { portal = true; return { status: 'done', detail: { built: true, lit: true } } },
      act: async (method: string, params: any = {}) => {
        time += 1000
        if (method === 'observe') {
          if (pos.x >= 45) return { status: 'done', detail: { blocks: [{ name: 'lava', nearest: { x: pos.x + 2, y: -55, z: pos.z } }] } }
          return { status: 'done', detail: { blocks: [] } }
        }
        if (method === 'tunnel') {
          tunnelDirs.push(String(params.direction))
          if (refillCount === 0) {
            refillCount++
            pos.x += 20
            return {
              status: 'done',
              detail: {
                walked: 20, dug: 40,
                stopped: 'У кирки осталось ~41 удар, а дальше нужно ~3 и ещё 40 на дорогу назад — останавливаюсь заранее',
                need: { what: 'кирка', count: 1, have: 0, swingsLeft: 41 }
              }
            }
          }
          pos.x += 24
          return { status: 'done', detail: { walked: 24, dug: 48 } }
        }
        return { status: 'done', detail: {} }
      }
    }
    const res = await runDeepLava(port, 120)
    assert.equal(res, 'портал подтверждён', 'must refill pickaxe in place and reach lava without exiting')
    assert.deepEqual(tunnelDirs, ['east', 'east'], 'must continue straight east after in-place pickaxe refill')
    assert.ok(prepares.includes(160), 'must invoke prepare(160) in place on low-pickaxe warning')
  }

  // Subcase B: heading persists across consecutive runDeepLava calls (south -> next call resumes south, NOT north!)
  resetDeepLavaMemory()
  {
    let time = 50000
    let pos = { x: 38, y: -54, z: 31 }
    const dirs1: string[] = []
    const dirs2: string[] = []
    const makePort = (record: string[], init?: number): DeepLavaPort => ({
      now: () => time,
      stopped: () => false,
      position: () => ({ ...pos }),
      portal: () => false,
      water: () => true,
      hear: false,
      ...(init !== undefined ? { initialTurn: init } : {}),
      prepare: async () => { time += 500 },
      cast: async () => ({ status: 'done', detail: {} }),
      act: async (method: string, params: any = {}) => {
        time += 1000
        if (method === 'observe') return { status: 'done', detail: { blocks: [] } }
        if (method === 'tunnel') {
          record.push(String(params.direction))
          if (params.direction === 'south') pos.z += 20
          else if (params.direction === 'north') pos.z -= 20
          time += 15000 // expire short budget after 1 leg
          return { status: 'done', detail: { walked: 20, dug: 40 } }
        }
        return { status: 'done', detail: {} }
      }
    })
    await runDeepLava(makePort(dirs1, 2), 10) // call 1: heads south (turn=2)
    assert.deepEqual(dirs1, ['south'])
    time += 2000 // monotonically advancing game clock
    await runDeepLava(makePort(dirs2), 10) // call 2: no initialTurn -> must resume south (NOT reset to north!)
    assert.deepEqual(dirs2, ['south'], 'consecutive runDeepLava call must resume south instead of resetting to north')
  }
})

// ============================================================================
// W169-1b (w168-l3-fullrun s1@147m): on y=-54 horizontal drift, hitting
// deepslate_redstone_ore sidesteps 2 blocks perpendicularly and resumes the
// SAME main heading instead of turning 90 degrees into a closed square.
// ============================================================================

test('W169-1b: runDeepLava sidesteps 2 blocks around deepslate_redstone_ore and keeps main heading', async () => {
  resetDeepLavaMemory()
  let time = 1000
  let pos = { x: 29, y: -54, z: 31 }
  let portal = false
  let oreHits = 0
  const legs: Array<{ dir: string; len: number }> = []
  const port: DeepLavaPort = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...pos }),
    portal: () => portal,
    water: () => true,
    hear: false,
    initialTurn: 1, // east
    prepare: async () => { time += 500 },
    cast: async () => { portal = true; return { status: 'done', detail: { built: true, lit: true } } },
    act: async (method: string, params: any = {}) => {
      time += 1000
      if (method === 'observe') {
        if (pos.x >= 55) return { status: 'done', detail: { blocks: [{ name: 'lava', nearest: { x: pos.x + 2, y: -55, z: pos.z } }] } }
        return { status: 'done', detail: { blocks: [] } }
      }
      if (method === 'tunnel') {
        const dir = String(params.direction)
        const len = Number(params.length)
        legs.push({ dir, len })
        if (dir === 'east' && oreHits === 0) {
          oreHits++
          pos.x += 9
          return {
            status: 'done',
            detail: { walked: 9, dug: 18, stopped: 'для deepslate_redstone_ore нужна кирка получше (iron_pickaxe)' }
          }
        }
        if (dir === 'south') pos.z += len
        else if (dir === 'east') pos.x += len
        return { status: 'done', detail: { walked: len, dug: len * 2 } }
      }
      return { status: 'done', detail: {} }
    }
  }
  const res = await runDeepLava(port, 120)
  assert.equal(res, 'портал подтверждён')
  assert.deepEqual(legs, [
    { dir: 'east', len: 24 },
    { dir: 'south', len: 2 },
    { dir: 'east', len: 24 }
  ], 'must sidestep 2 bl. south around deepslate_redstone_ore and continue straight east')
})

// ============================================================================
// W169-2 (w168-l3-fullrun s4@31.8m): never stand still calling open eat {} at
// low HP under an active Skeleton / night surface (in answerThreat, afterRefuge,
// or rest()) — shelter/refuge first!
// ============================================================================

test('W169-2: answerThreat, afterRefuge, and rest do NOT call open eat at low HP under night Skeleton', async () => {
  // Subcase A: answerThreat at hp=9, food=17 under Skeleton -> must refuge directly, 0 pre-refuge eatTo!
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 9, food: 17, armor: {}, offHand: {},
        pos: { x: 181, y: 67, z: 15 }, inventory: { melon_slice: 25, stone_sword: 1, cobblestone: 120 } };
      sit = { surface: true, night: true, foes: 1, armed: true, verdict: 'уходить', inWater: false,
        fight: { first: { name: 'skeleton', dist: 10, ranged: true }, order: [{ name: 'skeleton', dist: 10, ranged: true }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      eatTo = async () => { onCall('eatTo'); };
      refugeRun = async () => { onCall('refuge'); return { status: 'done', detail: { how: 'box' } }; };
      act = async (method) => { onCall(method); return { status: 'done', detail: {} }; };
      module.exports = { answerThreat };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.answerThreat()
    assert.ok(!calls.includes('eatTo'), `must NOT call open eatTo before refuge under Skeleton at hp=9, got: ${calls.join(',')}`)
    assert.ok(calls.includes('refuge'), 'must go directly to refuge')
  }

  // Subcase B: afterRefuge at hp=4 on night surface after flee -> must NOT call open eat!
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', health: 4, food: 16, armor: {}, offHand: {},
        pos: { x: 197, y: 68, z: 12 }, inventory: { melon_slice: 25, stone_sword: 1 } };
      sit = { surface: true, night: true, foes: 1, armed: true, verdict: 'уходить', inWater: false,
        fight: { first: { name: 'skeleton', dist: 12, ranged: true }, order: [{ name: 'skeleton', dist: 12, ranged: true }] } };
      died = false;
      sense = async () => {};
      log = () => {};
      act = async (method) => { onCall(method); return { status: 'done', detail: {} }; };
      module.exports = { afterRefuge };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.afterRefuge(true, false)
    assert.ok(calls.includes('flee'), 'afterRefuge must flee')
    assert.ok(!calls.includes('eat'), `afterRefuge must NOT stand still calling open eat at hp=4 on night surface, got: ${calls.join(',')}`)
  }

  // Subcase C: rest() at hp=4, food=18 on open night surface -> must NOT call open eat before shelter/refuge!
  {
    const calls: string[] = []
    const ctx = campaignVm(`
      state = { dimension: 'overworld', playPolicy: { mode: 'speedrun' }, health: 4, food: 18, armor: {},
        pos: { x: 200, y: 68, z: 8 }, inventory: { melon_slice: 25, stone_sword: 1, cobblestone: 120 } };
      sit = { surface: true, night: true, foes: 0, inWater: false, buried: false, inLava: false };
      died = false;
      sense = async () => {};
      refresh = async () => {};
      log = () => {};
      refugeRun = async () => { onCall('refuge'); return { status: 'done', detail: { how: 'box' } }; };
      act = async (method) => { onCall(method); return { status: 'done', detail: {} }; };
      module.exports = { rest };
    `, { globals: { onCall: (m: string) => calls.push(m) } })

    await ctx.module.exports.rest(16)
    assert.ok(!calls.includes('eat'), `rest() must NOT call open eat at hp=4 on night surface before refuge, got: ${calls.join(',')}`)
    assert.ok(calls.includes('refuge'), 'rest() must shelter via refugeRun first')
  }
})

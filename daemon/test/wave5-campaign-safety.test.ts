'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import { campaignVm } from './campaign-source'

test('W5-1b: leaveWater in underground flooded cave (y=43) never loops goto surface:strict and skips repeat shore refuge after IN_WATER', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 20, food: 19, pos: { x: 234, y: 43, z: -246 },
      inventory: { cobblestone: 64, stone_pickaxe: 1 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: true, foes: 0, inWater: true, buried: false };
    sense = refresh = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'refuge' && params?.shore) return { status: 'done', detail: { code: 'IN_WATER', how: 'shore' } };
      return { status: 'done', detail: {} };
    };
    module.exports = {
      leaveWater,
      setDry: () => { sit.inWater = false },
      setWet: () => { sit.inWater = true }
    };
  `, { globals: { testCalls: calls } })

  // 1st call at (234,43,-246): tries refuge shore once, gets IN_WATER -> climbs via surface(preferPillar:true) + tunnel(up), NEVER goto surface:strict.
  const ok1 = await ctx.module.exports.leaveWater()
  assert.equal(ok1, false)
  assert.equal(calls.some(c => c.method === 'goto'), false, `must never call goto surface:strict underground in water: ${JSON.stringify(calls)}`)
  assert.deepEqual(calls.map(c => c.method), ['refuge', 'surface', 'tunnel'])
  assert.equal(calls[1].params.preferPillar, true)
  assert.equal(calls[2].params.direction, 'up')

  // 2nd consecutive call at the same flooded pocket: skips doomed 37s refuge shore and goes straight to surface(preferPillar:true) + tunnel(up).
  calls.length = 0
  const ok2 = await ctx.module.exports.leaveWater()
  assert.equal(ok2, false)
  assert.equal(calls.some(c => c.method === 'refuge'), false, `must skip repeat shore refuge at same flooded pocket: ${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.method === 'goto'), false)
  assert.deepEqual(calls.map(c => c.method), ['surface', 'tunnel'])

  // Once dry, cooldown clears cleanly.
  calls.length = 0
  ctx.module.exports.setDry()
  assert.equal(await ctx.module.exports.leaveWater(), true)
  assert.deepEqual(calls, [])
})

test('W5-1b: walkAway and guards.rest never call goto surface:strict while underground in water', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 10, food: 18, pos: { x: 234, y: 43, z: -246 },
      inventory: { cobblestone: 64 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: false, night: false, foes: 0, inWater: true, buried: false };
    sense = refresh = readMemory = async () => {};
    shelterFailed = async () => { testCalls.push({ method: 'shelterFailed', params: {} }) };
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      return { status: 'done', detail: {} };
    };
    module.exports = { walkAway, rest };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.walkAway(12)
  assert.equal(calls.some(c => c.method === 'goto'), false, `walkAway must not call goto underground in water: ${JSON.stringify(calls)}`)
  assert.equal(calls[0]?.method, 'surface')
  assert.equal(calls[0]?.params?.preferPillar, true)

  calls.length = 0
  await ctx.module.exports.rest(16)
  assert.equal(calls.some(c => c.method === 'goto'), false, `rest must not call goto underground in water: ${JSON.stringify(calls)}`)
  assert.equal(calls[0]?.method, 'surface')
  assert.equal(calls[0]?.params?.preferPillar, true)
  assert.equal(calls[1]?.method, 'tunnel')
  assert.equal(calls[1]?.params?.direction, 'up')
})

test('W5-3c: loopNight shelters critical HP (<=4) at night without food (Slot 2 hp=1), while preserving healthy night & daytime', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 1, food: 9, pos: { x: 42, y: 63, z: -12 },
      inventory: { red_sand: 6, sand: 9 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: true, night: true, foes: 0, inWater: false, buried: false };
    sense = refresh = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'shelter') { sit.surface = false; return { status: 'done', detail: { sealed: true, depth: 3 } } }
      return { status: 'done', detail: { stayed: true } };
    };
    module.exports = {
      loopNight,
      setCase: (patch) => {
        if (patch.health !== undefined) state.health = patch.health;
        if (patch.night !== undefined) sit.night = patch.night;
        if (patch.surface !== undefined) sit.surface = patch.surface;
        if (patch.food !== undefined) state.food = patch.food;
      }
    };
  `, { globals: { testCalls: calls } })

  // Slot 2 case: hp=1, night, surface, 0 food, no pickaxe -> shelters & waits instead of returning undefined to launch FindFood.
  const res = await ctx.module.exports.loopNight({} as any)
  assert.equal(res, 'continue')
  assert.ok(calls.some(c => c.method === 'shelter'), `expected shelter enter, got ${JSON.stringify(calls)}`)
  assert.ok(calls.some(c => c.method === 'wait'), `expected wait inside shelter, got ${JSON.stringify(calls)}`)

  // Healthy speedrun night (hp=14, no pickaxe, foes=0) -> normal speedrun policy preserved (does not shelter).
  calls.length = 0
  ctx.module.exports.setCase({ health: 14, night: true, surface: true })
  const resHealthy = await ctx.module.exports.loopNight({} as any)
  assert.equal(resHealthy, undefined)
  assert.deepEqual(calls, [])

  // Daytime at hp=1 -> does not shelter in loopNight (daytime hunting allowed).
  calls.length = 0
  ctx.module.exports.setCase({ health: 1, night: false, surface: true })
  const resDay = await ctx.module.exports.loopNight({} as any)
  assert.equal(resDay, undefined)
  assert.deepEqual(calls, [])
})

test('W5-3c: guards.rest at night with critical HP (<=4) and 0 food shelters instead of walking out to hunt, while hp>=6 keeps speedrun policy', async () => {
  const calls: string[] = []
  const logs: string[] = []
  const ctx = campaignVm(`
    state = { dimension: 'overworld', health: 1, food: 9, pos: { x: 42, y: 63, z: -12 },
      inventory: { red_sand: 6, sand: 9 }, playPolicy: { mode: 'speedrun' } };
    sit = { surface: true, night: true, foes: 0, inWater: false, buried: false };
    sense = refresh = readMemory = async () => {};
    log = msg => testLogs.push(String(msg));
    ensurePick = async () => {};
    act = async (method, params) => {
      testCalls.push(method);
      if (method === 'shelter' && params?.mode === 'enter') return { status: 'done', detail: { sealed: true } };
      if (method === 'wait') sit.night = false;
      return { status: 'done', detail: { stayed: true } };
    };
    module.exports = {
      rest,
      setCase: (hp, night) => { state.health = hp; sit.night = night; sit.surface = true; }
    };
  `, { globals: { testCalls: calls, testLogs: logs } })

  await ctx.module.exports.rest(16)
  assert.equal(logs.some(l => l.includes('лечит только охота')), false, `must not send hp=1 out to hunt at night: ${JSON.stringify(logs)}`)
  assert.ok(calls.includes('shelter') || calls.includes('refuge'), `expected shelter/refuge at hp=1 night, got ${JSON.stringify(calls)}`)

  // Normal speedrun night at hp=8 (>6) preserves existing behavior.
  calls.length = 0
  logs.length = 0
  ctx.module.exports.setCase(8, true)
  await ctx.module.exports.rest(16)
  assert.ok(logs.some(l => l.includes('ночь спидрана — лечит только охота')), `expected speedrun night hunt log at hp=8, got ${JSON.stringify(logs)}`)
})

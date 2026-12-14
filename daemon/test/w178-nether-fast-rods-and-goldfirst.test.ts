'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import '../src/speedrun-defaults'
import { campaign } from './campaign-fixture'
import { campaignVm } from './campaign-source'

test('W178-1: FindFortress breaks out via sealed nether_tunnel away from known bastion after 1st TACTICAL (w177-l25 s1@46..55m)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  let fortCalls = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: -109, y: 50, z: 45 },
      armor: { feet: 'golden_boots' },
      tactics: { threatLevel: 0 },
      inventory: { netherrack: 64, diamond_pickaxe: 1, iron_pickaxe: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 0, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 500 };
    known.bastions = [{ x: -94, y: 68, z: 4 }];
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'fortress') {
        testFort.n++;
        if (testFort.n === 1) {
          throw Object.assign(new Error('STRATEGY_INTERRUPTED: tactical'), { strategyInterrupted: true });
        }
        return { status: 'done', detail: { found: true, fortress: { x: -19, y: 53, z: 59 } } };
      }
      if (method === 'nether_tunnel') {
        state.pos.x = params.x;
        state.pos.z = params.z;
        return { status: 'done', detail: { ok: true } };
      }
      return { status: 'done', detail: {} };
    };
    resetFortressTacticalState();
    module.exports = { callFortress, getPos: () => state.pos };
  `, { globals: { testCalls: calls, testFort: { n: 0 } } })

  // 1st FindFortress call interrupted by TACTICAL at (-109, 50, 45) (44 bl. from bastion (-94, 68, 4))
  await assert.rejects(() => ctx.module.exports.callFortress({ high: true }), /STRATEGY_INTERRUPTED/)
  // 2nd call MUST immediately dig sealed nether_tunnel AWAY from the bastion BEFORE calling fortress again!
  const res = await ctx.module.exports.callFortress({ high: true })
  assert.equal(res.status, 'done')
  assert.deepEqual(calls.map(c => c.method), ['fortress', 'nether_tunnel', 'fortress'])
  const tun = calls[1].params
  const distBefore = Math.hypot(-109 - (-94), 45 - 4)
  const distAfter = Math.hypot(tun.x - (-94), tun.z - 4)
  assert.ok(distAfter > distBefore + 25, `nether_tunnel must head AWAY from bastion (${distBefore.toFixed(1)} -> ${distAfter.toFixed(1)})`)
})

test('W178-2: stageNether with FR held immediately engages visible Blaze at 29 bl. for full remaining rods (w177-l25 s1@60m)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const st: any = {
    dimension: 'the_nether',
    pos: { x: -20, y: 58, z: 116 },
    health: 20,
    food: 18,
    fireResistance: false,
    potions: { fire_resistance: 3, long_fire_resistance: 2 },
    inventory: {
      diamond_pickaxe: 1,
      iron_sword: 1,
      cooked_mutton: 5,
      blackstone: 64,
      potion: 3,
      splash_potion: 2,
      ender_pearl: 9,
      bow: 1,
      spectral_arrow: 60
    },
    armor: { feet: 'golden_boots' }
  }
  const sitRef: any = {
    foes: 1,
    pickLeft: 593,
    inLava: false,
    onFire: false,
    food: 5,
    fireRes: 3,
    fight: { order: [{ name: 'blaze', dist: 29, ranged: true }] }
  }
  const c = campaign(st, sitRef, (method, params) => {
    calls.push({ method, params })
    if (method === 'blaze') {
      st.inventory.blaze_rod = 7
      return { ok: true, kills: 12, rods: 7 }
    }
    return {}
  }, { env: { ND_BLZ_SEEN_FIGHT: '1', ND_NE_RECOVER: '0' } })
  c.known.fortress = { x: -19, y: 53, z: 59 }
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })

  await c.runStage('nether')
  const fortCalls = calls.filter(x => x.method === 'fortress')
  const blazeCall = calls.find(x => x.method === 'blaze')
  assert.equal(fortCalls.length, 0, `with FR held and Blaze visible at 29 bl., must skip redundant fortress(spawner) tour; got ${JSON.stringify(calls.map(x => x.method))}`)
  assert.ok(blazeCall, 'must call blaze immediately')
  assert.ok(blazeCall!.params.rods >= 6, `with FR held, must target all remaining rods (>=6) in one call instead of 1; got ${JSON.stringify(blazeCall!.params)}`)
  assert.ok(blazeCall!.params.timeoutSeconds >= 400, `with FR held, timeoutSeconds must be >=400s (W190: 540s); got ${blazeCall!.params.timeoutSeconds}`)
})

test('W178-3: stageNether WITHOUT FR refuses to start blaze at hp=14 (<16) and burrows to heal instead (w177-l3 s1@88.2m)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const st: any = {
    dimension: 'the_nether',
    pos: { x: -83, y: 76, z: 84 },
    health: 14,
    food: 20,
    fireResistance: false,
    inventory: {
      iron_pickaxe: 1,
      stone_pickaxe: 1,
      stone_sword: 1,
      bread: 12,
      cobblestone: 64
    }
  }
  const sitRef: any = {
    foes: 1,
    pickLeft: 250,
    inLava: false,
    onFire: false,
    food: 12,
    fireRes: 0,
    fight: { order: [{ name: 'blaze', dist: 3, ranged: true }] }
  }
  const c = campaign(st, sitRef, (method, params) => {
    calls.push({ method, params })
    if (method === 'ne_burrow') return { sealed: true }
    return {}
  }, { env: { ND_BLZ_SEEN_FIGHT: '1', ND_NE_RECOVER: '0' } })
  c.known.fortress = { x: -85, y: 77, z: 91 }
  c.hooks({ recoverGuard: async () => {}, spares: async () => {} })

  await c.runStage('nether')
  assert.equal(calls.some(x => x.method === 'blaze'), false, `without FR at hp=14 (<16), must NOT enter blaze fight; calls=${JSON.stringify(calls.map(x => x.method))}`)
  assert.equal(calls.some(x => x.method === 'ne_burrow'), true, `without FR at hp=14 (<16), must ne_burrow to heal first; calls=${JSON.stringify(calls.map(x => x.method))}`)
})

test('W178-4: ne_gold_first without gold armor aborts openOre/tunnelTo at hp<=12 instead of bleeding to hp=4 (w177-l3 s4@38.2m)', async () => {
  const { Vec3 } = require('vec3')
  const goldFirstPath = require.resolve('../src/ne-gold-first')
  const eyesPath = require.resolve('../src/perception/eyes')
  const sensesPath = require.resolve('../src/perception/senses')
  const actionsPath = require.resolve('../src/actions')
  const tgbPath = require.resolve('../src/bastion/take-gold-block')
  const bmPath = require.resolve('../src/brute-memory')
  const sightPath = require.resolve('../src/sight')
  const tunnelPath = require.resolve('../src/tunnel')

  const saved = new Map<string, any>()
  for (const p of [goldFirstPath, eyesPath, sensesPath, actionsPath, tgbPath, bmPath, sightPath, tunnelPath]) {
    saved.set(p, require.cache[p])
  }

  try {
    const orePos = new Vec3(4, 50, -15)
    let mineAborted = false
    const fakeModule = (id: string, exports: any) => ({ id, filename: id, loaded: true, exports } as any)
    const bot: any = {
      health: 20,
      food: 19,
      world: 'nether-test',
      game: { dimension: 'the_nether' },
      entity: { position: new Vec3(1, 50, -15), eyeHeight: 1.62 },
      registry: { blocksByName: { nether_gold_ore: { id: 999 } } },
      inventory: {
        items: () => [
          { name: 'iron_pickaxe', count: 1 },
          { name: 'gold_nugget', count: 20 },
          { name: 'cobblestone', count: 64 }
        ],
        slots: []
      },
      blockAt: (p: any) => (p && p.x === 4 && p.y === 50 && p.z === -15)
        ? { name: 'nether_gold_ore', position: orePos, boundingBox: 'block' }
        : { name: 'netherrack', position: p, boundingBox: 'block' },
      pathfinder: { setGoal () {}, movements: { maxDropDown: 3 } }
    }

    require.cache[tgbPath] = fakeModule(tgbPath, { goldWorn: () => false, armGold: async () => false, makeIronPick: async () => false })
    require.cache[sightPath] = fakeModule(sightPath, { visibleOf: (_b: any, ids: number[]) => (ids && ids.includes(999) ? [{ position: orePos }] : []) })
    require.cache[eyesPath] = fakeModule(eyesPath, { nearest: () => [], entities: () => [] })
    require.cache[sensesPath] = fakeModule(sensesPath, { heard: () => [] })
    require.cache[bmPath] = fakeModule(bmPath, { observe () {}, spots: () => [] })
    require.cache[actionsPath] = fakeModule(actionsPath, {
      reachBlock: async () => ({ ok: true }),
      mine: async (_s: any, subCtl: any) => {
        // Simulate Piglin hitting unarmored bot from hp=20 -> hp=11 while mining open ore!
        bot.health = 11
        await new Promise(r => setTimeout(r, 260))
        mineAborted = !!subCtl.aborted
        return { dug: 0, stopped: mineAborted ? 'aborted' : 'done' }
      }
    })
    require.cache[tunnelPath] = fakeModule(tunnelPath, {
      tunnelTo: async () => {
        throw new Error('should not fall through to tunnelTo after unarmored hp dropped to <=12!')
      }
    })
    delete require.cache[goldFirstPath]
    const GF = require(goldFirstPath)

    const res = await GF.goldFirst({ bot }, { aborted: false }, { timeoutSeconds: 60 })
    assert.equal(mineAborted, true, 'openOre A.mine MUST be watched() and abort subCtl when unarmored hp drops to <=12!')
    assert.match(String(res.stopped || ''), /сперва лечение/, `goldFirst must exit for healing at hp<=12; got ${JSON.stringify(res)}`)
  } finally {
    for (const [p, m] of saved) {
      if (m) require.cache[p] = m
      else delete require.cache[p]
    }
  }
})

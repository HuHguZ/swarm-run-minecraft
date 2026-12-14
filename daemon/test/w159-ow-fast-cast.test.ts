'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformSync } from 'esbuild'
import { runDeepLava } from '../src/campaign/deep-lava'
import { campaignVm, campaignSocket, daemonReply } from './campaign-source'
import { cjsContext } from './cjs-context'

// W159-1: deep-lava.ts aquifer tight shore widens along bank instead of immediately blacklisting y=-55 lava lake
test('W159-1: runDeepLava steps down & widens 4 bl. on y=-55 aquifer tight shore instead of blacklisting lake on try 1', async () => {
  let time = 0
  let at = { x: 299, y: -53, z: 16 }
  let portal = false
  let casts = 0
  const calls: Array<{ method: string; params: any }> = []
  const lava = { x: 296, y: -55, z: 16 }
  const port = {
    now: () => time,
    stopped: () => false,
    position: () => ({ ...at }),
    portal: () => portal,
    water: () => true,
    prepare: async () => {},
    hear: false,
    act: async (method: string, params: any) => {
      calls.push({ method, params })
      time += 1000
      if (method === 'observe') {
        return { status: 'done', detail: { blocks: [{ name: 'lava', nearest: lava, remembered: false }] } }
      }
      if (method === 'tunnel') {
        if (params.direction === 'down') at = { ...at, y: at.y - params.length }
        if (params.direction === 'north') at = { ...at, z: at.z - params.length }
        if (params.direction === 'south') at = { ...at, z: at.z + params.length }
        return { status: 'done', detail: { walked: params.length, dug: params.length } }
      }
      return { status: 'done', detail: {} }
    },
    cast: async (params: any) => {
      calls.push({ method: 'cast', params })
      casts++
      time += 1000
      if (casts === 1) {
        return {
          status: 'done',
          detail: { stopped: 'места на берегу нет: лавы в досягаемости: с земли 9, со столба 6, всего 9 (6)' }
        }
      }
      portal = true
      return { status: 'done', detail: { built: true } }
    }
  }
  const res = await runDeepLava(port, 120)
  assert.equal(res, 'портал подтверждён', 'must widen shore and cast portal on retry instead of abandoning aquifer lake')
  assert.equal(casts, 2, 'should cast twice: once tight, once after stepping down & widening')
  assert.ok(calls.some(c => c.method === 'tunnel' && c.params.direction === 'down' && c.params.length === 1),
    'must step down 1 block from y=-53 to y=-54')
  assert.ok(calls.some(c => c.method === 'tunnel' && (c.params.direction === 'north' || c.params.direction === 'south') && c.params.length === 4),
    'must widen 4 blocks perpendicular to lava direction')
})

// W159-2: flint-grind retries transient Digging aborted instead of aborting on try 1
test('W159-2: flintGrind retries transient Digging aborted and succeeds without failing stage', async () => {
  const Vec3: typeof import('vec3').Vec3 = require('vec3')
  const inventory: Record<string, number> = { gravel: 2, flint: 0 }
  const cells = new Map<string, string>()
  let now = 0
  let digCalls = 0
  const items = () => Object.entries(inventory).filter(([, n]) => n).map(([name, count]) => ({ name, count, type: name }))
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 30, 0.5) },
    entities: {},
    game: { minY: -64 },
    inventory: { items },
    pathfinder: { setGoal () {} },
    blockAt (p: any) {
      p = p.floored()
      const name = cells.get(p.toString()) ?? (p.y < 30 ? 'stone' : 'air')
      return { name, position: p, boundingBox: /stone|gravel/.test(name) ? 'block' : 'empty' }
    },
    async equip (item: any) { bot.heldItem = item },
    async lookAt () {},
    async placeBlock (ref: any, face: any) {
      const at = ref.position.plus(face)
      cells.set(at.toString(), 'gravel')
      inventory.gravel--
    }
  }
  const clock = { now: () => now, sleep: async (ms: number) => { now += ms }, setTimeout, clearTimeout }
  const itemTools = {
    itemNamed: (_b: any, name: string) => items().find(i => i.name === name),
    itemMatching: (_b: any, re: RegExp) => items().find(i => re.test(i.name)),
    equipBestTool: async () => {}
  }
  let build: any
  const dependencies = (name: string) => {
    if (name === 'vec3') return Vec3
    if (name === './game-clock') return clock
    if (name === './movement') return { sleep: clock.sleep, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }) }
    if (name === './items') return itemTools
    if (name === './build') return build
    if (name === './pick') return { faceAim: (_b: any, at: any) => at.offset(0.5, 1, 0.5) }
    if (name === './cast') return {
      _in: {
        digVisible: async (_b: any, block: any) => {
          digCalls++
          if (digCalls === 1) throw new Error('Digging aborted')
          cells.set(block.position.toString(), 'air')
          inventory.flint++
        }
      }
    }
    if (name === './actions') return { collectNearbyDrops: async () => {} }
    throw new Error(name)
  }
  const load = (file: string) => {
    const context: any = { module: { exports: {} }, process: { env: { ND_GRIND_NICHE: '0', ND_CAST_SAFE: '0' } }, require: dependencies }
    vm.runInNewContext(transformSync(fs.readFileSync(path.resolve(__dirname, '../src', file), 'utf8'), { loader: 'ts', format: 'cjs' }).code, cjsContext(context))
    return context.module.exports
  }
  build = load('build.ts')
  const { flintGrind } = load('flint-grind.ts')
  const r = await flintGrind({ bot }, { aborted: false }, { max: 5, timeoutSeconds: 10 })
  assert.equal(r.ok, true, `flintGrind must recover from transient Digging aborted, got ${JSON.stringify(r)}`)
  assert.equal(r.flint, 1)
  assert.equal(digCalls, 2, 'must retry digVisible after first Digging aborted')
})

// W159-3: loopNight dawn at y=-55 standing in own water scoops bucket & stays down instead of 125-block surface climb
test('W159-3: loopNight at dawn underground scoops own water and stays down at y=-55 instead of climbing to surface', async () => {
  const state: any = {
    health: 20, food: 20, dimension: 'overworld',
    pos: { x: 232, y: -55, z: -162 },
    inventory: { stone_pickaxe: 1, bucket: 1, flint_and_steel: 1, cobblestone: 64 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: false, night: false, dusk: false, foes: 0, inWater: true, work: { sealed: false } }
  const methods: string[] = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    known.lava = { x: 227, y: -55, z: -159 };
    setNightHeld(true);
    module.exports = { loopNight };
  `, {
    env: { ND_OW_DAWN_STAY_DOWN: '1', ND_OW_DEEP_LAVA: '1' },
    socket: campaignSocket(daemonReply(state, sit, (method) => {
      methods.push(method)
      if (method === 'bucket') {
        delete state.inventory.bucket
        state.inventory.water_bucket = 1
        sit.inWater = false
        return {}
      }
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.loopNight({ lastProgressAt: 0 })
  assert.ok(methods.includes('bucket'), `must scoop water back at dawn, methods=${JSON.stringify(methods)}`)
  assert.ok(!methods.includes('surface'), `must stay down at y=-55 instead of climbing 125 blocks to surface, methods=${JSON.stringify(methods)}`)
  assert.ok(!methods.includes('goto'), `must not climb stairs out at dawn, methods=${JSON.stringify(methods)}`)
})

// W159-4a: cast stage at y=-54 with far underground known.lava (>32 bl.) skips 2D goToward climb and runs deepCast
test('W159-4a: cast at y=-54 with distant deep known.lava (>32 bl.) pivots to deepCast instead of 2D goToward climb', async () => {
  const state: any = {
    health: 20, food: 20, dimension: 'overworld',
    pos: { x: 265, y: -54, z: 80 },
    inventory: { stone_pickaxe: 2, water_bucket: 1, flint_and_steel: 1, cobblestone: 100, stick: 4, crafting_table: 1 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = { surface: false, night: false, dusk: false, foes: 0, inWater: false, pickLeft: 260 }
  let gotoCalls = 0
  let deepCastCalls = 0
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    known.lava = { x: 296, y: -55, z: 16 };
    deepCast = async () => { onDeepCast(); };
    module.exports = { runCast: () => stageRun('cast')() };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method) => {
      if (method === 'goto') gotoCalls++
      return {}
    })),
    globals: { testState: state, testSit: sit, onDeepCast: () => { deepCastCalls++ } }
  })
  await ctx.module.exports.runCast()
  assert.equal(deepCastCalls, 1, 'must pivot directly to deepCast when far underground lava > 32 bl. away')
  assert.equal(gotoCalls, 0, 'must NOT call 2D goToward/goto that climbs out of y=-54')
})

// W159-5a: s1@115m — answerThreat does NOT stay in wait(6) claiming sealed burrow when zombies are adjacent / direct mob_attack
test('W159-5a: inSealedBurrow and answerThreat refuse wait(6) when mob_attack hits or visible zombies are <= 4.5 bl.', async () => {
  const state: any = {
    health: 3, food: 16, dimension: 'overworld',
    pos: { x: 127, y: 63, z: 47 },
    inventory: { stone_pickaxe: 1, cobblestone: 64 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = {
    surface: false, night: true, foes: 2, inWater: false, armed: true,
    work: { sealed: true, walls: 4, roof: true },
    first: { name: 'zombie', dist: 2.4, ranged: false },
    fight: { first: { name: 'zombie', dist: 2.4, ranged: false }, order: [{ name: 'zombie', dist: 2.4, ranged: false }] }
  }
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    markSealedBurrow();
    module.exports = { inSealedBurrow, answerThreat };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      calls.push({ m: method, p: params })
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  assert.equal(ctx.module.exports.inSealedBurrow(), false, 'inSealedBurrow must be false when visible zombie is <= 4.5 bl.')
  await ctx.module.exports.answerThreat('mob_attack', 'zombie')
  assert.ok(!calls.some(c => c.m === 'wait' && c.p?.seconds === 6),
    `must NOT stand still in wait(6) under zombie attack at hp=3, calls=${JSON.stringify(calls)}`)
})

// W159-5b (#685): afterRefuge in the_nether NEVER enters ordinary melee fight() against Blaze / Brute / Hoglin
test('W159-5b: afterRefuge in the_nether does not run melee fight against blaze after refuge heal', async () => {
  const state: any = {
    health: 17, food: 20, dimension: 'the_nether',
    pos: { x: -20, y: 60, z: 40 },
    inventory: { stone_sword: 1, iron_pickaxe: 1, netherrack: 64 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = {
    surface: false, night: false, foes: 1, inWater: false, armed: true, verdict: 'драться',
    first: { name: 'blaze', dist: 6, ranged: true },
    fight: { first: { name: 'blaze', dist: 6, ranged: true }, order: [{ name: 'blaze', dist: 6, ranged: true }] }
  }
  const calls: string[] = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { afterRefuge };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method) => {
      calls.push(method)
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.afterRefuge()
  assert.ok(!calls.includes('fight'), `afterRefuge must NOT call melee fight against blaze in Nether, calls=${JSON.stringify(calls)}`)
})

// W159-6: s2@17.6m — rest() at hp=5 underground under Skeleton without shield digs sealed shelter pit BEFORE open refuge
test('W159-6: rest() at hp=5 underground near Skeleton without shield digs shelter enter depth:2 before refugeRun', async () => {
  const state: any = {
    health: 5, food: 20, dimension: 'overworld',
    pos: { x: 76, y: 2, z: 20 },
    inventory: { stone_pickaxe: 1, cobblestone: 64 },
    playPolicy: { mode: 'speedrun' }
  }
  const sit: any = {
    surface: false, night: true, foes: 1, inWater: false, armed: true, pickLeft: 100,
    first: { name: 'skeleton', dist: 9, ranged: true },
    fight: { first: { name: 'skeleton', dist: 9, ranged: true }, order: [{ name: 'skeleton', dist: 9, ranged: true }] }
  }
  const calls: Array<{ m: string; p: any }> = []
  const ctx = campaignVm(`
    state = testState; sit = testSit;
    module.exports = { rest };
  `, {
    socket: campaignSocket(daemonReply(state, sit, (method, params) => {
      calls.push({ m: method, p: params })
      if (method === 'shelter' && params?.mode === 'enter') {
        state.health = 18
        return { sealed: true, depth: 2 }
      }
      return {}
    })),
    globals: { testState: state, testSit: sit }
  })
  await ctx.module.exports.rest(16)
  assert.ok(calls.some(c => c.m === 'shelter' && c.p?.mode === 'enter' && c.p?.depth === 2),
    `rest() must dig 2-deep shelter pit under skeleton arrows at hp=5, calls=${JSON.stringify(calls)}`)
  assert.ok(!calls.some(c => c.m === 'refuge'),
    `when shelter pit seals cleanly, must not fall back to open-cave refuge flee, calls=${JSON.stringify(calls)}`)
})

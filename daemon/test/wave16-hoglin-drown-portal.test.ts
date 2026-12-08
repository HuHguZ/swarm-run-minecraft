'use strict'
import test = require('node:test')
import assert = require('node:assert/strict')
import path = require('node:path')
import vm = require('node:vm')
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { cjsContext } from './cjs-context'
import { bodySource } from './source-fixture'
import { declarationsOf } from './source-fixture'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'

const holdOut = require('../src/survival/hold-out') as typeof import('../src/survival/hold-out')
const { digAirPocket } = require('../src/tactics/minecraft/system') as typeof import('../src/tactics/minecraft/system')

function mkSimpleBlock (name: string, p: any) {
  const solid = name !== 'air' && name !== 'water' && name !== 'lava'
  return {
    name,
    position: p.floored(),
    boundingBox: solid ? 'block' : 'empty',
    hardness: solid ? 1.5 : 0,
    diggable: solid,
    shapes: solid ? [[0, 0, 0, 1, 1, 1]] : []
  }
}

// ---------- W16-1b: Close Hoglin/Zoglin pillar & low-ceiling wall ----------

test('W105: a full-health stayIn refuge leaves its rider on a defended pillar, but exits an exposed one', async t => {
  const file = path.resolve(__dirname, '../src/survival/refuge-body.ts')
  const bot: any = { entity: { position: new Vec3(5.5, 78, 22.5), onGround: true }, health: 20, food: 20,
    blockAt: p => mkSimpleBlock(p.floored().y === 77 ? 'cobblestone' : 'air', p) }
  const hoglin = { e: { name: 'hoglin', isValid: true, height: 1.4, position: new Vec3(5.5, 75, 23.5) },
    doc: { radius: 2, range: 0 }, d: 3.2 }
  const ghast = { e: { name: 'ghast', isValid: true, position: new Vec3(5.5, 83, 47.5) },
    doc: { radius: 0, range: 64 }, d: 26 }
  let exposed = false, exits = 0
  t.mock.method(require('../src/flee'), 'hostilesAround', () => exposed ? [hoglin, ghast] : [hoglin])
  t.mock.method(require('../src/assess'), 'inSight', () => true)
  const context: any = { takePillar: async () => ({ height: 3 }), holdOut: holdOut.holdOut,
    leavePillar: async () => { exits++; return { ok: true } } }
  vm.runInNewContext(transformSync(declarationsOf(readFileSync(file, 'utf8'), 'pillarRefuge'), { loader: 'ts' }).code, cjsContext(context))
  const run = async stayIn => {
    const rf: any = { a: {}, session: { bot }, ctl: { aborted: false }, bot, minHp: 20, deadline: 10000, out: { stayIn }, step() {} }
    await context.pillarRefuge(rf)
    return rf
  }
  const safe = await run(true)
  assert.equal(safe.out.stayed, true); assert.equal(safe.exitRes, undefined); assert.equal(exits, 0)
  exposed = true
  const shot = await run(true)
  assert.equal(shot.out.stayed, undefined); assert.equal(shot.exitRes.ok, true)
  exposed = false
  assert.equal((await run(false)).exitRes.ok, true)
})

test('W16-1b: closeHoglinPillar returns 3-block pillar when >=3 air above, null on low ceiling or fire', () => {
  const openBot: any = {
    entity: { position: new Vec3(29.5, 35, 37.5), onFire: false },
    blockAt: (p: any) => mkSimpleBlock(p.y <= 34 ? 'netherrack' : 'air', p)
  }
  const p = holdOut.closeHoglinPillar(openBot, 3)
  assert.ok(p && p.height === 3 && p.hoglin === true, '3 blocks + 3 air overhead yields 3-block hoglin pillar')
  assert.equal(holdOut.closeHoglinPillar(openBot, 2), null, 'needs >= 3 blocks')
  assert.equal(holdOut.closeHoglinPillar(openBot, 10, { onFire: true }), null, 'never pillar while burning')

  const lowCeilingBot: any = {
    entity: { position: new Vec3(29.5, 35, 37.5), onFire: false },
    blockAt: (p: any) => mkSimpleBlock(p.y <= 34 || p.y >= 38 ? 'netherrack' : 'air', p)
  }
  assert.equal(holdOut.closeHoglinPillar(lowCeilingBot, 16), null, 'solid block at y+3 blocks 3-block pillar')
})

test('W16-1b: chooseRefuge & outrun immediately pick 3-block pillar for close Hoglin without breakAway flee', () => {
  const a: any = {
    dim: 'the_nether',
    nether: true,
    stayIn: true,
    water: false,
    lava: false,
    onFire: false,
    hotFloor: false,
    ghastThreat: false,
    foes: 10,
    walkers: 2,
    shooters: 0,
    nearest: { name: 'hoglin', d: 1.8, etaMs: 100 },
    creeper: null,
    foeClose: true,
    blocks: 166,
    filler: 'cobbled_deepslate',
    canBreakOut: true,
    cell: { cell: new Vec3(29, 35, 37), blocks: 10, walls: 1, dist: 0 },
    hole: null,
    pocket: 0,
    niche: null,
    closeHoglin: { name: 'hoglin', d: 1.8, id: 77 },
    hoglinPillar: { height: 3, lift: 0, ms: 1650, hoglin: true },
    pillar: { height: 3, lift: 0, ms: 1650, hoglin: true }
  }
  const choice = holdOut.chooseRefuge(a)
  assert.equal(choice.how, 'pillar', 'must prefer 3-block pillar over box/flee against close Hoglin')
  assert.equal(holdOut.outrun(a, 'pillar'), false, 'must NOT breakAway flee before pillaring against Hoglin')
})

test('W16-1b: refugeBody places 2-block emergencyCoverWall against close Hoglin when ceiling is too low for pillar', async () => {
  const file = path.join(__dirname, '../src/survival/refuge-body.ts')
  const realRequire = createRequire(file)
  let coverCalls = 0
  let fleeCalls = 0
  const hoglin = { id: 42, name: 'hoglin', position: new Vec3(31.5, 35, 37.5), isValid: true }
  const bot: any = {
    entity: { id: 1, position: new Vec3(29.5, 35, 37.5), onGround: true, yaw: 0 },
    health: 13,
    food: 20,
    game: { dimension: 'the_nether' },
    inventory: { items: () => [{ name: 'cobbled_deepslate', count: 64, slot: 36 }], slots: [] },
    entities: { 42: hoglin },
    blockAt: (p: any) => mkSimpleBlock(p.y <= 34 || p.y >= 37 ? 'netherrack' : 'air', p),
    pathfinder: { setGoal () {} },
    clearControlStates () {},
    _client: { on () {}, removeListener () {} }
  }
  const makeLook = () => ({
    dim: 'the_nether', nether: true, stayIn: true, water: false, lava: false, onFire: false, hotFloor: false,
    ghastThreat: false, foes: coverCalls ? 0 : 1, walkers: coverCalls ? 0 : 1, shooters: 0,
    nearest: coverCalls ? null : { name: 'hoglin', d: 2.0, etaMs: 100 },
    creeper: null, foeClose: !coverCalls, blocks: 64, filler: 'cobbled_deepslate', canBreakOut: true,
    cell: { cell: new Vec3(29, 35, 37), blocks: 8, walls: 1, dist: 0 },
    hole: null, pocket: coverCalls ? 2 : 0, niche: null, pillar: null, hoglinPillar: null,
    closeHoglin: coverCalls ? null : { name: 'hoglin', d: 2.0, id: 42 }
  })
  const context: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === './hold-out') return {
        ...realRequire(name),
        refugeLook: () => makeLook(),
        chooseRefuge: (a: any) => a.pocket ? { how: 'pocket', why: 'ok' } : { how: 'box', why: 'box' },
        emergencyCoverWall: async (_s: any, _ctl: any, foe: any) => {
          coverCalls++
          assert.equal(foe.e.name, 'hoglin')
          return { placed: 2, blocked: true, sealed: true }
        },
        holdOut: async () => ({ why: 'healed' }),
        sitTight: async () => ({ sat: 0 }),
        waitClear: async () => true
      }
      if (name === '.././flee') return {
        ...realRequire(name),
        hostilesAround: () => [{ e: hoglin, d: 2.0, doc: { radius: 1.4, range: 0 } }],
        smartFlee: async () => { fleeCalls++; return { mode: 'оторвался', ran: 5 } }
      }
      return realRequire(name)
    }
  }
  vm.runInNewContext(bodySource(file), cjsContext(context))
  const res = await context.module.exports.refuge(
    { bot, mcData: {}, journal: { append () {} } },
    { aborted: false, onAbort: [] },
    { minHp: 16, maxSeconds: 30, stayIn: true }
  )
  assert.equal(coverCalls, 1, 'hoglinFirst must immediately build emergencyCoverWall under low ceiling')
  assert.equal(fleeCalls, 0, 'must NOT breakAway flee into CORNERED when cover wall works')
  assert.notEqual(res.code, 'CORNERED')
})

// ---------- W16-3a: Underwater air pocket at y=56 & never wait while inWater ----------

test('W16-3a: digAirPocket digs overhead cave ceiling at y=56 even with 5x underwater digTime (>3500ms)', async () => {
  const dugCells = new Set<string>()
  let swimmingUp = false
  const bot: any = {
    entity: { position: new Vec3(16.5, 56, -36.5), onGround: false, isInWater: true, effects: {} },
    health: 10,
    oxygenLevel: 0,
    heldItem: null,
    inventory: { items: () => [{ name: 'stone_pickaxe', count: 1, type: 1, slot: 36 }] },
    entities: {},
    pathfinder: { setGoal () {} },
    clearControlStates () {},
    setControlState (k: string, v: boolean) {
      if (k === 'jump') swimmingUp = v
      if (k === 'jump' && v && dugCells.has('16,58,-37')) {
        bot.entity.position = new Vec3(16.5, 57.1, -36.5)
        bot.oxygenLevel = 20
      }
    },
    look: async () => {},
    lookAt: async () => {},
    equip: async (it: any) => { bot.heldItem = it },
    blockAt (p: any) {
      const f = p.floored()
      const k = `${f.x},${f.y},${f.z}`
      if (dugCells.has(k)) return mkSimpleBlock('air', f)
      if (f.y >= 58) {
        const b: any = mkSimpleBlock('stone', f)
        // Underwater floating digTime = 9000ms (> old 3500ms cap), dry onGround digTime = 600ms
        b.digTime = (_tool: any, _c: any, inWaterFlag: any, notOnGround: any) =>
          (inWaterFlag || notOnGround) ? 9000 : 600
        return b
      }
      if (f.y >= 56 && f.y <= 57) return mkSimpleBlock('water', f)
      return mkSimpleBlock('stone', f)
    },
    async dig (block: any) {
      // W87/s12: without the swim stroke a floating miner sank four blocks during the dig.
      if (!swimmingUp) bot.entity.position.y -= 4
      if (bot.entity.position.distanceTo(block.position) > 4.5) throw Error('roof out of reach')
      const f = block.position.floored()
      dugCells.add(`${f.x},${f.y},${f.z}`)
    }
  }
  const r = await digAirPocket(bot, { aborted: false } as any)
  assert.equal(r.ok, true, 'must dig ceiling air pocket at y=56 despite underwater dig penalty')
  assert.equal(r.how, 'ceiling_pocket')
  assert.ok(r.dug >= 1)
  assert.equal(swimmingUp, false)
})

test('W16-3a: refuge({shore:true}) at y=56 submerged under ceiling immediately digs air pocket instead of IN_WATER', async () => {
  const file = path.join(__dirname, '../src/survival/refuge-body.ts')
  const realRequire = createRequire(file)
  let pocketCalls = 0
  let shoreCalls = 0
  const bot: any = {
    entity: { id: 1, position: new Vec3(16.5, 56, -36.5), onGround: true, isInWater: true },
    health: 10,
    oxygenLevel: 0,
    game: { dimension: 'overworld' },
    inventory: { items: () => [], slots: [] },
    entities: {},
    blockAt: (p: any) => mkSimpleBlock(p.floored().y >= 58 ? 'stone' : (p.floored().y >= 56 ? 'water' : 'stone'), p),
    pathfinder: { setGoal () {} },
    clearControlStates () {},
    _client: { on () {}, removeListener () {} }
  }
  const context: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === '../tactics/minecraft/system') return {
        digAirPocket: async () => { pocketCalls++; bot.entity.isInWater = false; return { ok: true, how: 'ceiling_pocket', dug: 1 } }
      }
      if (name === './hold-out') return {
        ...realRequire(name),
        openSkyOver: () => false,
        toShore: async () => { shoreCalls++; return { ok: false, seconds: 1 } }
      }
      return realRequire(name)
    }
  }
  vm.runInNewContext(bodySource(file), cjsContext(context))
  const res = await context.module.exports.refuge(
    { bot, mcData: {}, journal: { append () {} } },
    { aborted: false, onAbort: [] },
    { shore: true, minHp: 16, maxSeconds: 25 }
  )
  assert.equal(pocketCalls, 1, 'must dig air pocket immediately when head is submerged under ceiling')
  assert.equal(shoreCalls, 0, 'must not waste time in toShore before air pocket succeeds')
  assert.equal(res.code, 'OK')
})

test('W16-3a & W16-3b: loopIdle never calls wait while inWater; leaveWater treats y=56 !surface as underground; answerThreat boxes at hp<=8 with foes', async () => {
  const calls: Array<{ skill: string; params: any }> = []
  const st: any = { pos: { x: 16, y: 56, z: -37 }, health: 10, food: 12, dimension: 'overworld', inventory: [], tactics: { threatLevel: 2 } }
  const sitObj: any = { inWater: true, inLava: false, surface: false, foes: 0, armed: true, first: null, fight: null, night: false, dusk: false, buried: false, onFire: false }

  const dangerFile = path.join(__dirname, '../campaign/danger.ts')
  const dangerReq = createRequire(dangerFile)
  const dangerCtx: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === './state') return {
        state: st, sit: sitObj, refugeSeenAt: 0, lastRefuge: null, died: false, fighting: false, dangerZone: null,
        setDangerZone () {}, setFighting () {}, setLastRefuge () {}, setRefugeSeenAt () {}, strategyInterrupted: false
      }
      if (name === './log') return { log () {} }
      if (name === './queries') return { have: () => 0, y: () => st.pos.y, dim: () => st.dimension, RAW: /raw/, FOOD: /cooked/ }
      if (name === './observe') return { acceptResult () {}, sense: async () => {}, nearWalkers: async () => 0 }
      if (name === './act') return {
        act: async (skill: string, params: any = {}) => {
          calls.push({ skill, params })
          if (skill === 'surface') { sitObj.inWater = false; return { status: 'done', detail: {} } }
          if (skill === 'refuge') return { status: 'done', detail: { code: params.shore ? 'IN_WATER' : 'OK', how: params.shore ? 'shore' : 'box' } }
          return { status: 'done', detail: {} }
        }
      }
      if (name === './travel') return {
        walkAway: async () => { calls.push({ skill: 'walkAway', params: {} }); return { status: 'done' } },
        awayFrom: async () => {}
      }
      if (name === './guards') return { closedShelter: () => false }
      if (name === './kit') return { eatTo: async () => {}, ensurePick: async () => {} }
      if (name === './underground') return { toSurface: async () => true }
      if (name === './rpc') return { call: async () => ({}), sleep: async () => {} }
      return dangerReq(name)
    }
  }
  vm.runInNewContext(bodySource(dangerFile), cjsContext(dangerCtx))
  const danger = dangerCtx.module.exports

  // 1) W16-3a: leaveWater at y=56 with sit.surface=false MUST use underground surface climb, NOT walkAway (goto strict)
  const left = await danger.leaveWater()
  assert.equal(left, true)
  assert.ok(calls.some(c => c.skill === 'surface' && c.params?.preferPillar === true), 'y=56 !surface must climb out via underground surface')
  assert.equal(calls.some(c => c.skill === 'walkAway'), false, 'must NOT call walkAway/goto strict under a cave ceiling')

  // 2) W16-3a: loopIdle with sit.inWater=true MUST call leaveWater and NEVER act('wait')
  calls.length = 0
  sitObj.inWater = true
  let leaveWaterCalled = 0
  const idleFile = path.join(__dirname, '../campaign/loop/idle.ts')
  const idleReq = createRequire(idleFile)
  const idleCtx: any = {
    module: { exports: {} },
    process: { env: {} },
    require (name: string) {
      if (name === '../state') return { state: st, sit: sitObj, died: false, known: {}, setStage () {} }
      if (name === '../log') return { log () {} }
      if (name === '../queries') return { dim: () => st.dimension, have: () => 0 }
      if (name === '../observe') return { refresh: async () => {}, sense: async () => {}, readMemory: async () => {} }
      if (name === '../act') return { act: async (skill: string, params: any) => { calls.push({ skill, params }); return { status: 'done', detail: {} } } }
      if (name === '../danger') return { leaveWater: async () => { leaveWaterCalled++; return false }, answerThreat: async () => {} }
      if (name === '../flags') return { only: null, NIGHT_DOWN2: () => false }
      if (name === '../stages/table') return { STAGES: [], OTHER_WORLD: new Set() }
      if (name === '../nether-plan') return { rodsWanted: () => false, netherRetryState: () => '' }
      if (name === '../guards') return { nightGuard: async () => {} }
      if (name === '../travel') return { walkAway: async () => {}, returnFromNether: async () => {} }
      if (name === '../underground') return { toSurface: async () => false }
      if (name === '../nether-trip') return { continueFortressChoice: async () => false, changeNetherCause: async () => false, shouldBurrowInNether: () => ({ allow: false }) }
      return idleReq(name)
    }
  }
  vm.runInNewContext(bodySource(idleFile), cjsContext(idleCtx))
  const flow = await idleCtx.module.exports.loopIdle({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false, resetPauses () {} }, [], 0)
  assert.equal(flow, 'continue')
  assert.equal(leaveWaterCalled, 1, 'loopIdle must immediately call leaveWater when submerged')
  assert.equal(calls.some(c => c.skill === 'wait'), false, 'loopIdle must NEVER call wait while submerged in water')

  // 3) W16-3b: answerThreat at hp=5 with portal-exit Piglin (sit.foes=1, even with ranged/shield) MUST refuge immediately, NOT fight!
  calls.length = 0
  sitObj.inWater = false
  sitObj.surface = true
  sitObj.foes = 1
  sitObj.armed = true
  sitObj.first = { name: 'piglin', dist: 3, ranged: true }
  st.health = 5
  st.offHand = [{ name: 'shield' }]
  await danger.answerThreat('mob_attack', 'piglin')
  assert.equal(calls[0]?.skill, 'refuge', 'at hp<=8 with foes>0, answerThreat must immediately refuge/box instead of fighting or leaving to goto')
  assert.equal(calls.some(c => c.skill === 'fight'), false, 'must NOT engage in melee/shield fight at hp=5')
})

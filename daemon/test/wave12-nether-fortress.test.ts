'use strict'
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'
import { campaignVm } from './campaign-source'
import { withClockFixture } from './clock-fixture'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distLocal = createRequire(path.join(REPO_ROOT, 'dist', relPath.replace(/\.ts$/, '.js')))
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch { return distLocal(id) }
  }, mod, full, path.dirname(full))
  return mod.exports
}

// ---------------------------------------------------------------------------
// 1. W12-1a: fortress/legs.ts inside a sealed 4/4 box under Ghast fire uses
//    closedBore({ descendFirst: 3 }) instead of breaking out via walkLeg!
// ---------------------------------------------------------------------------
test('W12-1a: legTo inside a sealed box with heard Ghast uses closedBore(descendFirst:3) even when wearing gold armor', async () => {
  const calls: Array<any> = []
  const mod = loadModuleWithMocks('daemon/src/fortress/legs.ts', {
    '../game-clock': { now: () => 0, setTimeout: (fn: any) => fn() },
    '../movement': { travelXZ: async () => { calls.push('walk'); return { ok: true } }, gotoPath: async () => ({ ok: true }) },
    '../worlds': { worldOf: () => 'the_nether', worldOfRecord: () => 'the_nether' },
    './look': {
      log () {},
      bastionNear: () => false,
      openDirections: () => Array.from({ length: 8 }, (_, k) => ({ k, clear: 0 }))
    },
    '../nether': {
      guarded: async () => { calls.push('walk'); return { ok: true } },
      bore: async () => { calls.push('bore'); return { ok: true, moved: 16, dug: 32 } }
    },
    '../nether-cover': {
      mouthThreat: () => null,
      closedBore: async (_s: any, _c: any, _t: any, opts: any) => {
        calls.push({ cover: true, descendFirst: opts?.descendFirst || 0 })
        return { ok: true, moved: 12, dug: 24, down: 3 }
      }
    },
    '../bastion/take-gold-block': { goldWorn: () => true, armGold: async () => true },
    '../perception/eyes': { entities: () => [] },
    '../perception/senses': { heard: () => [{ who: 'ghast', band: 'рядом' }] },
    '../perception': { biomeName: () => 'nether_wastes' },
    '../tunnel': { lowUses: () => 400, pickBudget: () => ({ total: 400 }), makeToolFilter: () => () => true, restockPicks: async () => 0 }
  })

  // Sealed 1x2 cobblestone box at (43,65,16): 4 walls at head level + roof at y+2
  const bot: any = {
    entity: { position: new Vec3(43.5, 65, 16.5) },
    inventory: { items: () => [] },
    blockAt: (p: any) => {
      const dx = Math.floor(p.x) - 43, dy = Math.floor(p.y) - 65, dz = Math.floor(p.z) - 16
      if (dx === 0 && dz === 0 && (dy === 0 || dy === 1)) return { name: 'air', boundingBox: 'empty' }
      return { name: 'cobblestone', boundingBox: 'block' }
    }
  }
  await mod.legTo({ bot, journal: { state: {} } }, { aborted: false }, 59, 16, 60000)
  assert.equal(calls.includes('walk'), false, `must NEVER break out of sealed box via walkLeg under Ghast fire: ${JSON.stringify(calls)}`)
  assert.deepEqual(calls, [{ cover: true, descendFirst: 3 }], `must call closedBore with descendFirst=3 from inside sealed box under Ghast: ${JSON.stringify(calls)}`)
})

// ---------------------------------------------------------------------------
// 2. W12-1a: nether-cover.closedBore({ descendFirst: 3 }) digs down inside
//    footprint before boring horizontally
// ---------------------------------------------------------------------------
test('W12-1a: closedBore with descendFirst=3 descends inside sealed box before horizontal tunneling', async () => {
  const pos = new Vec3(43.5, 65, 16.5)
  let blindFloor = false
  const dugY: number[] = []
  const opened = new Set<string>()
  const NC = loadModuleWithMocks('daemon/src/nether-cover.ts', {
    './game-clock': { now: () => 1000 },
    './movement': { sleep: async () => {}, xyz: (p: any) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }) },
    './lava-nav': { on: () => false },
    './fortify': { feetCell: (b: any) => b.entity.position.floored() },
    './navigation/geometry': { supportAt: () => null },
    './perception/eyes': { entities: () => [] },
    './perception/senses': { heard: () => [] },
    './tactics/lava-escape': { inLava: () => false },
    './cast': { hearLava: () => [] },
    './sealed': { fillerCount: () => 64 },
    './endportal-descent': {
      SPIRAL: [[1, 0], [0, 1], [-1, 0], [0, -1]],
      seen: (_b: any, p: any) => {
        const k = `${p.x},${p.y},${p.z}`
        if (blindFloor && p.y < 65 && (p.y < 64 || p.x !== 43 || p.z !== 16)) return null
        if (opened.has(k)) return { name: 'air', boundingBox: 'empty', position: p }
        if (p.x === 43 && p.z === 16 && (p.y === 65 || p.y === 66)) return { name: 'air', boundingBox: 'empty', position: p }
        return { name: 'netherrack', boundingBox: 'block', position: p }
      },
      waterSource: () => false,
      digCell: async (b: any, _mc: any, p: any) => {
        opened.add(`${p.x},${p.y},${p.z}`)
        dugY.push(p.y)
        // Digging directly below feet drops the bot 1 block
        if (p.x === Math.floor(b.entity.position.x) && p.z === Math.floor(b.entity.position.z) && p.y === Math.floor(b.entity.position.y) - 1) {
          b.entity.position.y -= 1
        }
        return { ok: true }
      },
      placeAt: async (_b: any, p: any) => { opened.delete(`${p.x},${p.y},${p.z}`); return true },
      walkInto: async (b: any, _c: any, N: any) => { b.entity.position.x = N.x + 0.5; b.entity.position.y = N.y; b.entity.position.z = N.z + 0.5; return true },
      stairStep: async () => ({ moved: false, why: 'box' })
    }
  })

  const bot: any = { entity: { position: pos, onGround: true }, health: 20 }
  const res = await NC.closedBore({ bot, mcData: {} }, { aborted: false }, { x: 46, y: 62, z: 16 }, { deadline: 600000, maxSteps: 6, descendFirst: 3 })
  assert.equal(res.down, 3, `must descend 3 blocks before horizontal bore; got down=${res.down}, dugY=${JSON.stringify(dugY)}`)
  assert.equal(Math.floor(pos.y), 62, `bot must drop from y=65 to y=62 under Ghast LOS; got y=${pos.y}`)
  assert.equal(res.ok, true, `must reach horizontal target at lower Y cleanly`)
  // W128/s29: the floor we stand on can be the last block above a lava sea.
  pos.set(43.5, 65, 16.5)
  opened.clear()
  dugY.length = 0
  blindFloor = true
  const ledge = await NC.closedBore({ bot, mcData: {} }, { aborted: false }, { x: 46, z: 16 },
    { deadline: 600000, maxSteps: 1, descendFirst: 3 })
  assert.ok(!dugY.includes(64), 'do not dig the only support above an unobserved landing')
  assert.equal(ledge.moved, 0, 'a blind floor cannot be counted as a level step')
  assert.deepEqual(pos, new Vec3(43.5, 65, 16.5))
})

// ---------------------------------------------------------------------------
// 3. W12-1a: stages/nether.ts callFortress breaks 2× tactical BlockOff livelock
//    at the same spot by descending (shelter/dig_down) + tunneling away!
// ---------------------------------------------------------------------------
test('W88: interrupted bastion search accounts for elapsed game time even without a skill report', async () => {
  const clock = { ms: 100000, duration: 302100 }
  const ctx = campaignVm(`
    state = { dimension: 'the_nether', pos: { x: 3, y: 83, z: 0 }, health: 20, inventory: { stone_pickaxe: 1 }, armor: { feet: 'golden_boots' } };
    sit = { pickLeft: 130 };
    spares = netherFillers = ensureEmergencyNetherBlocks = async () => {};
    callFortress = async () => { testClock.ms += testClock.duration; throw Object.assign(new Error('interrupted'), { strategyInterrupted: true }) };
    log = () => {};
    module.exports = { run: () => STAGES.find(s => s.name === 'bastion').run(true), budget: () => [bastionSearchRuns, bastionSearchSeconds] }
  `, { wrap: withClockFixture, globals: { testClock: clock, Date: class extends Date { static now() { return clock.ms } } } })
  await ctx.module.exports.run()
  assert.deepEqual(Array.from(ctx.module.exports.budget()), [1, 302])
  clock.duration = 3000
  await ctx.module.exports.run()
  assert.deepEqual(Array.from(ctx.module.exports.budget()), [1, 312])
})

test('W12-1a: callFortress breaks repeated tactical BlockOff interrupts at (44,65,16) by descending & tunneling away before 3rd call', async () => {
  const calls: Array<{ method: string; params: any }> = []
  let fortressRuns = 0
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 44, y: 65, z: 16 },
      armor: { head: 'golden_helmet' },
      tactics: { threatLevel: 0 },
      inventory: { netherrack: 100, cobblestone: 90, stone_pickaxe: 4 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 0, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 300 };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'fortress') {
        testFortressRuns.n++;
        if (testFortressRuns.n <= 2) {
          throw Object.assign(new Error('STRATEGY_INTERRUPTED: tactical BlockOff'), { strategyInterrupted: true });
        }
        return { status: 'done', detail: { found: false } };
      }
      if (method === 'shelter') { state.pos.y -= 3; return { status: 'done', detail: { sealed: true } }; }
      if (method === 'tunnel') { state.pos.z -= 12; return { status: 'done', detail: { walked: 12 } }; }
      return { status: 'done', detail: {} };
    };
    resetFortressTacticalState();
    module.exports = { callFortress, getPos: () => state.pos };
  `, { globals: { testCalls: calls, testFortressRuns: { n: 0 } } })

  // 1st and 2nd fortress calls interrupted at (44,65,16) by tactical BlockOff
  await assert.rejects(() => ctx.module.exports.callFortress({ high: true }), /STRATEGY_INTERRUPTED/)
  await assert.rejects(() => ctx.module.exports.callFortress({ high: true }), /STRATEGY_INTERRUPTED/)
  // 3rd call MUST descend via shelter + tunnel away BEFORE calling fortress again!
  const res = await ctx.module.exports.callFortress({ high: true })
  assert.equal(res.status, 'done')
  const methods = calls.map(c => c.method)
  assert.deepEqual(methods, ['fortress', 'fortress', 'shelter', 'tunnel', 'fortress'], `expected descent+tunnel livelock escape before 3rd fortress call, got: ${JSON.stringify(methods)}`)
  assert.equal(ctx.module.exports.getPos().y, 62, 'must have descended 3 blocks below Ghast LOS')
  fortressRuns = methods.filter(m => m === 'fortress').length
  assert.equal(fortressRuns, 3)
})

// ---------------------------------------------------------------------------
// 4. W12-1b: loopNetherThreat NEVER digs out of a sealed burrow to fight Piglins
//    (reproduces Slot 3 L772-778!) and tries boxAndDown against 3 crossbow Piglins
// ---------------------------------------------------------------------------
test('W12-1b: loopNetherThreat never calls fight after boxAndDown/shelter seals burrow during ne_burrow (Slot 3 L772-778)', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 8, food: 20, pos: { x: 43, y: 40, z: -13 },
      armor: {},
      tactics: { threatLevel: 2, active: true, action: 'CreateDistance' },
      inventory: { netherrack: 117, stone_pickaxe: 2, stone_sword: 1, cooked_porkchop: 5 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 3, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 200,
      fight: { order: [
        { name: 'piglin', dist: 5, ranged: true },
        { name: 'piglin', dist: 6, ranged: true },
        { name: 'piglin', dist: 7, ranged: true }
      ] } };
    refresh = readMemory = async () => {};
    log = () => {};
    sense = async () => {
      // After boxAndDown sealed us at y=30, fresh sense sees 0 foes inside the sealed burrow
      if (state.pos.y <= 31) {
        sit.foes = 0;
        sit.fight = { order: [] };
        sit.work = { sealed: true };
      }
    };
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'ne_burrow') {
        // Simulates act() running answerThreat() -> boxAndDown() -> refuge + shelter(depth:3) during tactical interrupt
        state.pos = { x: 32, y: 30, z: -12 };
        state.health = 20;
        markSealedBurrow();
        return { status: 'interrupted', code: 'TACTICAL', detail: { stopped: 'прервано (tactical)' } };
      }
      return { status: 'done', detail: {} };
    };
    resetSealedBurrow();
    module.exports = { loopNetherThreat };
  `, { globals: { testCalls: calls } })

  const loop: any = { fails: new Map(), failureKey: (k: string) => k, cooling: () => false, netherThreatWaits: 1, threatBurrowAt: 0, threatHp0: 12 }
  await ctx.module.exports.loopNetherThreat(loop)
  assert.equal(calls.some(c => c.method === 'fight'), false, `MUST NEVER call fight from inside a sealed Y=30 burrow! calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.method === 'flee'), false, `MUST NEVER flee out of a sealed burrow! calls=${JSON.stringify(calls)}`)

  // Subsequent turn while still sealed at y=30 with 0 visible foes -> waits safely, never fights
  calls.length = 0
  await ctx.module.exports.loopNetherThreat(loop)
  assert.equal(calls.some(c => c.method === 'fight'), false, `subsequent turn inside sealed burrow must NEVER fight! calls=${JSON.stringify(calls)}`)
  assert.equal(calls.some(c => c.method === 'wait'), true, `sealed burrow with 0 foes should wait briefly for threat to clear: ${JSON.stringify(calls)}`)
})

test('W12-1b: loopNetherThreat uses boxAndDown instead of charging fight unarmored against 3 crossbow Piglins when ne_burrow fails', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 45, y: 45, z: -12 },
      armor: {},
      tactics: { threatLevel: 2, active: true, action: 'Fight' },
      inventory: { netherrack: 117, stone_pickaxe: 2, stone_sword: 1 },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 3, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 200,
      fight: { order: [
        { name: 'piglin', dist: 6, ranged: true },
        { name: 'piglin', dist: 8, ranged: true },
        { name: 'piglin', dist: 9, ranged: true }
      ] } };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'ne_burrow') return { status: 'done', detail: { ok: false, sealed: false, why: 'проёмов осталось 2' } };
      if (method === 'refuge') return { status: 'done', detail: { stayed: true, how: 'box', code: 'OK' } };
      if (method === 'shelter') return { status: 'done', detail: { sealed: true, note: 'нора на 3 вниз; потолок закрыт' } };
      return { status: 'done', detail: {} };
    };
    resetSealedBurrow();
    module.exports = { loopNetherThreat };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.loopNetherThreat({ fails: new Map(), failureKey: (k: string) => k, cooling: () => false, netherThreatWaits: 0, threatBurrowAt: 0, threatHp0: 20 })
  assert.equal(calls.some(c => c.method === 'fight'), false, `must NOT charge 3 crossbow Piglins unarmored when cover can seal us: ${JSON.stringify(calls)}`)
  assert.ok(
    calls.some(c => c.method === 'shelter' && c.params?.mode === 'box') ||
    (calls.some(c => c.method === 'refuge') && calls.some(c => c.method === 'shelter')),
    `must fall back to fast shelter(box) or boxAndDown: ${JSON.stringify(calls)}`
  )
})

// ---------------------------------------------------------------------------
// 5. W12-1b: coverHere runs 2 seal passes (wall -> roof) and never falsely
//    reports sealed:true when roof stays open
// ---------------------------------------------------------------------------
test('W12-1b: coverHere seals roof on 2nd pass once walls exist, and reports sealed:false when roof cannot be placed', async () => {
  for (const allowRoof of [true, false]) {
    const placed = new Set<string>()
    const NC = loadModuleWithMocks('daemon/src/nether-cover.ts', {
      './game-clock': { now: () => 1000 },
      './movement': { sleep: async () => {}, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }) },
      './lava-nav': { on: () => false },
      './fortify': { feetCell: () => new Vec3(0, 42, 0) },
      './navigation/geometry': { supportAt: () => null },
      './perception/eyes': { entities: () => [] },
      './perception/senses': { heard: () => [] },
      './tactics/lava-escape': { inLava: () => false },
      './cast': { hearLava: () => [] },
      './endportal-descent': {
        SPIRAL: [[1, 0], [0, 1], [-1, 0], [0, -1]],
        seen: (_b: any, p: any) => {
          const k = `${p.x},${p.y},${p.z}`
          if (placed.has(k)) return { name: 'netherrack', boundingBox: 'block', position: p }
          if (p.y === 41) return { name: 'netherrack', boundingBox: 'block', position: p }
          // Only head-level side wall (1,43,0) and roof (0,44,0) are open; all other walls are already solid
          if ((p.x === 1 && p.y === 43 && p.z === 0) || (p.x === 0 && p.y === 44 && p.z === 0)) {
            return { name: 'air', boundingBox: 'empty', position: p }
          }
          if (p.x === 0 && p.z === 0 && (p.y === 42 || p.y === 43)) return { name: 'air', boundingBox: 'empty', position: p }
          return { name: 'netherrack', boundingBox: 'block', position: p }
        },
        waterSource: () => false,
        digCell: async () => ({ ok: false, why: 'blocked' }),
        placeAt: async (_b: any, p: any) => {
          const k = `${p.x},${p.y},${p.z}`
          // Roof (0,44,0) only succeeds if wall (1,43,0) was already placed AND allowRoof=true
          if (k === '0,44,0') {
            if (!allowRoof || !placed.has('1,43,0')) return false
          }
          placed.add(k)
          return true
        },
        stairStep: async () => ({ moved: false, why: 'blocked' })
      }
    })
    const bot: any = { entity: { position: new Vec3(0.5, 42, 0.5), onGround: true, isOnFire: true }, health: 20 }
    const res = await NC.coverHere({ bot, mcData: {} }, { aborted: false })
    assert.equal(res.sealed, allowRoof, `coverHere sealed must be ${allowRoof} (got ${JSON.stringify(res)})`)
    assert.equal(res.ok, allowRoof, `coverHere ok must match sealed=${allowRoof}`)
  }
})

// ---------------------------------------------------------------------------
// 6. W12-1b: stages/nether.ts tops up 25/36 gold nuggets to golden_boots
//    BEFORE calling fortress {mode:"spawner"} (Slot 3 fix!)
// ---------------------------------------------------------------------------
test('W12-1b: nether stage tops up 25/36 gold nuggets and crafts golden_boots before fortress {mode:"spawner"}', async () => {
  const calls: Array<{ method: string; params: any }> = []
  const ctx = campaignVm(`
    state = {
      dimension: 'the_nether', health: 20, food: 20, pos: { x: 50, y: 49, z: -8 },
      armor: {},
      tactics: { threatLevel: 0 },
      inventory: {
        gold_nugget: 25, stone_pickaxe: 3, stone_sword: 1, netherrack: 128,
        cobbled_deepslate: 128, cobblestone: 30, crafting_table: 1, cooked_porkchop: 6
      },
      playPolicy: { mode: 'speedrun' }
    };
    sit = { surface: false, night: false, foes: 0, armed: true, inWater: false, inLava: false, buried: false, pickLeft: 300 };
    known.portal = { x: 0, y: 64, z: 0 };
    known.netherPortal = { x: 0, y: 64, z: 0 };
    known.fortress = { x: 102, y: 75, z: -71 };
    sense = refresh = readMemory = async () => {};
    log = () => {};
    act = async (method, params) => {
      testCalls.push({ method, params });
      if (method === 'ne_gold_first') {
        return { status: 'done', detail: { stopped: 'золотой руды не видно и в памяти нет', nuggets: 25 } };
      }
      if (method === 'observe') {
        return { status: 'done', detail: { entities: [], blocks: [{ name: 'nether_gold_ore', dist: 8 }] } };
      }
      if (method === 'mine' && /nether_gold_ore/.test(String(params?.block || ''))) {
        state.inventory.gold_nugget = 38;
        return { status: 'done', detail: { dug: 2 } };
      }
      if (method === 'craft' && params.item === 'gold_ingot') {
        state.inventory.gold_nugget -= 36;
        state.inventory.gold_ingot = (state.inventory.gold_ingot || 0) + 4;
        return { status: 'done', detail: {} };
      }
      if (method === 'craft' && params.item === 'golden_boots') {
        state.inventory.gold_ingot -= 4;
        state.inventory.golden_boots = 1;
        return { status: 'done', detail: {} };
      }
      if (method === 'armor') {
        state.armor.feet = 'golden_boots';
        return { status: 'done', detail: {} };
      }
      if (method === 'fortress') {
        return { status: 'done', detail: { reached: false, stopped: 'done-test' } };
      }
      return { status: 'done', detail: {} };
    };
    module.exports = { runNether: stageRun('nether'), getArmor: () => state.armor };
  `, { globals: { testCalls: calls } })

  await ctx.module.exports.runNether()
  const idxGoldMine = calls.findIndex(c => c.method === 'mine' && /nether_gold_ore/.test(String(c.params?.block || '')))
  const idxBoots = calls.findIndex(c => c.method === 'craft' && c.params?.item === 'golden_boots')
  const idxSpawner = calls.findIndex(c => c.method === 'fortress' && c.params?.mode === 'spawner')
  assert.ok(idxGoldMine >= 0, `must fall back to safe observe+mine for nether_gold_ore when ne_gold_first finds no cached ore: ${JSON.stringify(calls)}`)
  assert.ok(idxBoots > idxGoldMine, `must craft golden_boots once >=36 nuggets: ${JSON.stringify(calls)}`)
  assert.ok(idxSpawner > idxBoots, `must wear golden_boots BEFORE calling fortress {mode:"spawner"}: ${JSON.stringify(calls)}`)
  assert.equal(ctx.module.exports.getArmor().feet, 'golden_boots')
})

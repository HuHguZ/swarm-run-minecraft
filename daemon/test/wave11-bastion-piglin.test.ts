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

function loadModuleWithMocks (relPath: string, overrides: Record<string, any>, runtime: Pick<NodeJS.Process, 'env'> = process) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distLocal = createRequire(path.join(REPO_ROOT, 'dist', relPath.replace(/\.ts$/, '.js')))
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname, process){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch { return distLocal(id) }
  }, mod, full, path.dirname(full), runtime)
  return mod.exports
}

test('W11-1a: closedBore never locks into infinite backward digging (-main) when forward and lateral hit cave mouths', async () => {
  const pos = new Vec3(10.5, 65, 45.5)
  const walked: Array<[number, number]> = []
  const placed: string[] = []
  const dug: string[] = []
  const solid = (name = 'netherrack', p: any) => ({ name, boundingBox: 'block', position: p })
  const air = (p: any) => ({ name: 'air', boundingBox: 'empty', position: p })

  // Slot 3 scenario: target is (99, 55, 32) (+X).
  // At x=10, +X (x=11) and ±Z (z=44, 46) are cave mouths (air ahead). Only -X (x=9) is solid rock.
  // Once at x=9, lateral -Z (z=44) is solid rock — closedBore must turn laterally instead of continuing -X!
  const blockAt = (p: any, lateralOpenAtX9: boolean) => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
    if (y === 64) return solid('netherrack', p)
    if (y >= 67) return solid('netherrack', p)
    if (x === 10 && z === 45) return air(p)
    // Cave air to the east (x >= 12) and around x=10's flanks (z=43, 47) so x=11 and (10,44)/(10,46) are cave mouths
    if (x >= 12) return air(p)
    if (x === 10 && (z <= 43 || z >= 47)) return air(p)
    if (!lateralOpenAtX9 && (z <= 43 || z >= 47)) return air(p)
    return solid('netherrack', p)
  }

  for (const lateralOpenAtX9 of [true, false]) {
    pos.x = 10.5; pos.y = 65; pos.z = 45.5
    walked.length = 0; placed.length = 0; dug.length = 0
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
      './sealed': { fillerCount: () => 0 },
      './endportal-descent': {
        SPIRAL: [[1, 0], [0, 1], [-1, 0], [0, -1]],
        seen: (_b: any, p: any) => {
          const k = `${p.x},${p.y},${p.z}`
          if (opened.has(k)) return air(p)
          return blockAt(p, lateralOpenAtX9)
        },
        waterSource: () => false,
        digCell: async (_b: any, _mc: any, p: any) => {
          const k = `${p.x},${p.y},${p.z}`
          opened.add(k)
          dug.push(k)
          return { ok: true }
        },
        placeAt: async (_b: any, p: any) => {
          const k = `${p.x},${p.y},${p.z}`
          opened.delete(k)
          placed.push(k)
          return true
        },
        walkInto: async (b: any, _ctl: any, N: any) => {
          b.entity.position.x = N.x + 0.5
          b.entity.position.y = N.y
          b.entity.position.z = N.z + 0.5
          walked.push([N.x, N.z])
          return true
        },
        stairStep: async () => ({ moved: false, why: 'no-stair' })
      }
    })

    const bot: any = { entity: { position: pos, onGround: true }, health: 20 }
    await NC.closedBore({ bot, mcData: {} }, { aborted: false }, { x: 99, y: 55, z: 32 }, { deadline: 600000, maxSteps: 20 })
    const minX = Math.min(10, ...walked.map(([x]) => x))
    assert.ok(minX >= 8, `closedBore must NEVER drift endlessly in -X (lateralOpenAtX9=${lateralOpenAtX9}); minX=${minX}, walked=${JSON.stringify(walked)}`)
    if (lateralOpenAtX9) {
      assert.ok(walked.some(([x, z]) => x === 9 && z !== 45), `after 1 step back to x=9, must try perpendicular ±Z instead of erasing side axes; walked=${JSON.stringify(walked)}`)
    }
  }
})

test('W11-1b: coveredTo aborts immediately on drift away from target or danger instead of digging 137 blocks backwards', async () => {
  const pos = new Vec3(10, 65, 45)
  const full = path.join(REPO_ROOT, 'daemon/src/nether-cover.ts')
  const local = createRequire(full)
  let mode: 'drift' | 'lateral' | 'danger' = 'drift'
  let step = 0
  let src = fs.readFileSync(full, 'utf8')
  src = src.replace('async function closedBore (', 'async function _origClosedBore (')
  src += `
async function closedBore (session) {
  const p = session.bot.entity.position
  if (global.__w11Mode === 'drift') { p.x -= 20; return { ok: false, moved: 20, dug: 40, placed: 0, why: 'за 48 шагов не дошёл' } }
  if (global.__w11Mode === 'lateral') { p.z += 6; return { ok: false, moved: 6, dug: 12, placed: 0, why: 'устье' } }
  return { ok: false, moved: 2, dug: 4, placed: 2, danger: 'piglin: stopped at a newly visible opening', why: 'piglin: stopped at a newly visible opening' }
}
`
  const code = transformSync(src, { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => id === './game-clock' ? { now: () => step++ * 1000 } : id === './movement' ? { sleep: async () => {}, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }) } : id === './endportal-descent' ? { SPIRAL: [[1, 0]] } : id === './lava-nav' ? {} : local(id), mod, full, path.dirname(full))

  const bot: any = { entity: { position: pos, onGround: true }, health: 20 }
  try {
    // 1) Drifting 20 blocks away from (99, 55, 32) stops on segment 1 with drifted=true
    ;(global as any).__w11Mode = 'drift'
    pos.x = 10; pos.y = 65; pos.z = 45
    const rDrift = await mod.exports.coveredTo({ bot }, { aborted: false }, { x: 99, y: 55, z: 32 }, { deadline: 600000, radius: 5 })
    assert.equal(rDrift.ok, false)
    assert.equal(rDrift.stalled, true)
    assert.equal(rDrift.drifted, true)
    assert.equal(rDrift.segs, 1, `must abort on first drifting segment instead of running 3+ segments; got segs=${rDrift.segs}`)

    // 2) 3 lateral segments with no distance progress stops with stalled=true
    ;(global as any).__w11Mode = 'lateral'
    pos.x = 10; pos.y = 65; pos.z = 45
    const rLat = await mod.exports.coveredTo({ bot }, { aborted: false }, { x: 99, y: 55, z: 32 }, { deadline: 600000, radius: 5 })
    assert.equal(rLat.ok, false)
    assert.equal(rLat.stalled, true)
    assert.ok(rLat.segs <= 3, `must stop after <=3 no-progress segments, got ${rLat.segs}`)

    // 3) Danger stop propagates danger=true immediately without digging another segment
    ;(global as any).__w11Mode = 'danger'
    pos.x = 10; pos.y = 65; pos.z = 45
    const rDanger = await mod.exports.coveredTo({ bot }, { aborted: false }, { x: 99, y: 55, z: 32 }, { deadline: 600000, radius: 5 })
    assert.equal(rDanger.ok, false)
    assert.equal(rDanger.danger, true)
    assert.equal(rDanger.segs, 1)
  } finally {
    delete (global as any).__w11Mode
  }
})

test('W11-2a: closedStep refuses to mine nether_gold_ore in face or wall when Piglins are seen/heard (even wearing golden_helmet)', async () => {
  let heardList: any[] = [{ who: 'piglin', band: 'рядом' }]
  let seenList: any[] = []
  const dug: string[] = []
  let now = 50000
  const NC = loadModuleWithMocks('daemon/src/nether-cover.ts', {
    './game-clock': { now: () => now },
    './movement': { sleep: async () => {}, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }) },
    './lava-nav': { on: () => false },
    './fortify': { feetCell: () => new Vec3(0, 64, 0) },
    './navigation/geometry': { supportAt: () => ({ top: 64 }) },
    './perception/eyes': { entities: () => seenList },
    './perception/senses': { heard: () => heardList },
    './endportal-descent': {
      SPIRAL: [[1, 0]],
      seen: (_b: any, p: any) => {
        if (p.equals(new Vec3(1, 64, 0))) return { name: 'nether_gold_ore', boundingBox: 'block', position: p }
        if (p.equals(new Vec3(1, 65, 0))) return { name: 'netherrack', boundingBox: 'block', position: p }
        if (p.equals(new Vec3(1, 64, 1))) return { name: 'nether_gold_ore', boundingBox: 'block', position: p }
        return { name: 'netherrack', boundingBox: 'block', position: p }
      },
      waterSource: () => false,
      digCell: async (_b: any, _mc: any, p: any) => { dug.push(`${p.x},${p.y},${p.z}`); return { ok: true } },
      placeAt: async () => true,
      walkInto: async () => true
    }
  })

  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true },
    inventory: { slots: { 5: { name: 'golden_helmet' } } },
    entities: {}
  }
  const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 0 }

  // 1) Piglin heard nearby -> must NOT dig nether_gold_ore in face!
  const r1 = await NC.closedStep({ bot, mcData: {} }, { aborted: false }, [1, 0], { goldOk: () => true }, out)
  assert.ok(!r1.ok, 'closedStep must refuse to break nether_gold_ore in tunnel face when piglins are heard nearby')
  assert.match(String(r1.why), /пиглины рядом/)
  assert.ok(!dug.includes('1,64,0'), 'must never break face nether_gold_ore while piglins are nearby')

  // 2) No piglins seen or heard -> may dig face ore AND records _ndGoldBreakAt
  heardList = []; seenList = []; dug.length = 0
  const r2 = await NC.closedStep({ bot, mcData: {} }, { aborted: false }, [1, 0], { goldOk: () => true }, out)
  assert.equal(r2.ok, true)
  assert.ok(dug.includes('1,64,0'), 'may dig nether_gold_ore when no piglins are seen or heard')
  assert.equal(bot._ndGoldBreakAt, now, 'must stamp _ndGoldBreakAt when breaking Piglin-guarded ore')
})

test('W11-2b: mouthThreat catches aggressive/angered Piglins even with golden_helmet, and closedStep aborts immediately on taking damage', async () => {
  let seenEnts: any[] = []
  let now = 100000
  let dropHpOnDig = false
  let placedCount = 0
  const prevGuard = process.env.ND_COVER_MOUTH_GUARD
  process.env.ND_COVER_MOUTH_GUARD = '1'
  try {
    const NC = loadModuleWithMocks('daemon/src/nether-cover.ts', {
      './game-clock': { now: () => now },
      './movement': { sleep: async () => {}, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }) },
      './lava-nav': { on: () => false },
      './fortify': { feetCell: () => new Vec3(0, 64, 0) },
      './navigation/geometry': { supportAt: () => ({ top: 64 }) },
      './perception/eyes': { entities: () => seenEnts },
      './perception/senses': { heard: () => [] },
      './bastion/take-gold-block': {
        goldWorn: (b: any) => !!b.inventory?.slots?.[5],
        aggressive: (_b: any, e: any) => !!e?._aggro
      },
      './endportal-descent': {
        SPIRAL: [[1, 0]],
        seen: (_b: any, p: any) => ({ name: 'netherrack', boundingBox: 'block', position: p }),
        waterSource: () => false,
        digCell: async (b: any) => { if (dropHpOnDig) b.health = 12.3; return { ok: true } },
        placeAt: async () => { placedCount++; return true },
        walkInto: async () => true
      }
    })

    const bot: any = {
      health: 20,
      entity: { position: new Vec3(0.5, 64, 0.5), onGround: true },
      inventory: { slots: { 5: { name: 'golden_helmet' } } },
      entities: { 7069: { id: 7069, name: 'piglin', _aggro: false } }
    }

    // Calm piglin while wearing golden_helmet -> NOT a mouthThreat
    seenEnts = [{ id: 7069, name: 'piglin', seen: true, dist: 5 }]
    assert.equal(NC.mouthThreat(bot), null, 'calm piglin while wearing golden_helmet is not a mouthThreat')

    // Aggressive piglin while wearing golden_helmet -> IS a mouthThreat
    bot.entities[7069]._aggro = true
    assert.equal(NC.mouthThreat(bot)?.name, 'piglin', 'aggressive piglin must trigger mouthThreat even with golden_helmet')

    // Recently broke gold ore (<35s) -> nearby piglin IS a mouthThreat even if metadata flag not yet set
    bot.entities[7069]._aggro = false
    bot._ndGoldBreakAt = now - 5000
    assert.equal(NC.mouthThreat(bot)?.name, 'piglin', 'piglin after recent gold break must trigger mouthThreat')

    // Damage taken mid-step -> closedStep immediately stops digging and seals opening
    seenEnts = []
    bot._ndGoldBreakAt = 0
    dropHpOnDig = true
    placedCount = 0
    const out: any = { dug: 0, placed: 0, moved: 0, mouths: 0, gold: 0, down: 0, unsealed: 0 }
    const res = await NC.closedStep({ bot, mcData: {} }, { aborted: false }, [1, 0], {}, out)
    assert.equal(res.danger, true, 'taking damage mid-dig must return danger immediately instead of continuing to dig')
    assert.equal(out.dug, 1, 'must stop after first dig when hit instead of digging second block')
    assert.ok(placedCount >= 1, 'must try to plug opening when hit in tunnel')
  } finally {
    if (prevGuard === undefined) delete process.env.ND_COVER_MOUTH_GUARD
    else process.env.ND_COVER_MOUTH_GUARD = prevGuard
  }
})

function approachFixture (supplyOnCall = 0, nav = true, retry = false) {
  const pos = new Vec3(2, 68, 50)
  const calls: Array<any> = []
  let coveredCalls = 0
  const bot: any = {
    entity: { position: pos },
    health: 20,
    entities: {},
    pathfinder: { setGoal () {} }
  }
  const mod = loadModuleWithMocks('daemon/src/bastion/run-approach.ts', {
    './take-gold-block': {
      log () {}, sleep: async () => {}, gameClock: { now: () => 50000, setInterval: () => 1, clearInterval () {} },
      inLava: () => false, lavaEscape: async () => true, lavaEscapeDeep: async () => true, Vec3,
      fireRes: () => 0, drinkFireRes: async () => null, effectOn: () => false, goldWorn: () => !retry
    },
    './booth-trade': { lavaWatched: async (_b: any, ctl: any, fn: any) => fn(ctl) },
    './predict-gold': { eatIfHungry: async () => {} },
    './mining-cycle': { needsKnownGoldApproach: () => true },
    '../perception/eyes': {
      entities: () => Object.entries(bot.entities).map(([id, e]: [string, any]) =>
        ({ id, seen: !e.hidden, name: e.name, dist: e.position.distanceTo(bot.entity.position) }))
    },
    './brute-risk': { approachGold: (xs: any[]) => xs },
    './defense': { burrow: async () => { calls.push('burrow'); return { ok: false, why: 'mouth' } } },
    './run': { report: (bx: any, why: string) => ({ stopped: why, supplyNeeded: bx.st.supplyNeeded }) },
    '.././nether': {
      walkToward: async (_s: any, _c: any, to: any, _dl: any, opts: any) => {
        calls.push({ walk: { x: to.x, z: to.z }, opts })
        if (nav && supplyOnCall && pos.distanceTo(to) > 48) return { ok: false, stopped: 'pick_reserve' }
        if (retry) pos.set(to.x, pos.y, to.z)
        if (to.x === 99 && to.z === 32) pos.set(76, 55, 36)
        if (to.x === 45 && to.z === 50) pos.set(23, 68, 50)
        return { ok: true }
      }
    },
    '.././nether-route': { enabled: () => false, gridOf: () => null, bruteSpots: () => [] },
    '.././nether-cover': {
      blind: () => true,
      coveredTo: async (_s, _c, goal) => {
        coveredCalls++
        calls.push(`coveredTo#${coveredCalls}`)
        if (retry && coveredCalls > 1) {
          pos.set(goal.x, goal.y, goal.z)
          return { ok: true, segs: 1, moved: 30, dug: 40 }
        }
        if (coveredCalls === supplyOnCall) return { ok: false, segs: 2, moved: 0, dug: supplyOnCall === 1 ? 26 : 0,
          why: 'не сломал netherrack: BASTION_SEARCH_SUPPLY: preserve iron_pickaxe reserve for bastion gold (block=netherrack)' }
        return { ok: false, stalled: true, segs: 1, moved: 0, dug: 8, why: 'устье в пещеру (проёмов 2)' }
      }
    }
  }, { env: { ND_USE_NAV: nav ? '1' : '0', ND_KNOWLEDGE: 'rsg' } })

  return { mod, bot, calls }
}

test('W132/s8: a reserved pick ends a distant approach before repeating the tunnel or walking into the open', async () => {
  for (const [supplyOnCall, nav] of [[1, true], [1, false], [2, false]] as const) {
    const { mod, bot, calls } = approachFixture(supplyOnCall, nav)
    bot.entity.position = new Vec3(36, 66, 16)
    const bx = { session: { bot }, ctl: { aborted: false }, p: { sealed: true }, bot, st: { goldless: false },
      mode: 'auto', rec: { x: 99, y: 43, z: 48 }, memo: null, deadline: 1200000 }
    const out = await mod.approachSite(bx)
    if (nav) assert.deepEqual(calls.map(c => !!c.walk), [true])
    else assert.equal(calls.at(-1), `coveredTo#${supplyOnCall}`, JSON.stringify(calls))
    assert.equal(out?.supplyNeeded, true)
    assert.equal(bot._ndLavaStrict, undefined)
  }
})

test('W132: a reserved pick still allows a walk to a nearby bastion perimeter', async () => {
  const { mod, bot, calls } = approachFixture(1)
  const bx = { session: { bot }, ctl: { aborted: false }, p: { sealed: true }, bot, st: { goldless: false },
    mode: 'auto', rec: { x: 45, y: 68, z: 50 }, memo: null, deadline: 1200000 }
  assert.equal(await mod.approachSite(bx), undefined)
  assert.ok(calls.some(c => c.walk?.x === 45))
})

test('W7-1b: Nav can reach a quiet perimeter without gold or a separate bore', async () => {
  for (const nav of [false, true]) {
    const { mod, bot, calls } = approachFixture(0, nav, true)
    bot.entity.position.set(103, 71, -27)
    const out = await mod.approachSite({
      session: { bot }, ctl: { aborted: false }, p: { sealed: true }, bot, st: { goldless: true },
      mode: 'normal', rec: { x: 39, y: 47, z: 35 }, memo: null, deadline: 600000
    })
    assert.equal(calls.includes('burrow'), !nav)
    assert.equal(calls.some(c => c.walk), true)
    assert.equal(calls.includes('coveredTo#2'), !nav)
    if (nav) assert.equal(calls.length, 1)
    assert.equal(out, undefined)
  }
})

test('W167-2: only an unrecognized bastion needs a closer survey at 37 blocks', async () => {
  for (const nav of [true, false]) {
    for (const recognized of [true, false]) {
      const { mod, bot, calls } = approachFixture(0, nav)
      bot.entity.position.set(16, 61, 59)
      const result = await mod.approachSite({
        session: { bot }, ctl: { aborted: false }, p: { sealed: true }, bot, deadline: 1200000,
        mode: 'both', memo: recognized ? { starts: [{}] } : null,
        rec: { x: 14, y: 79, z: 91 }, st: { pred: recognized ? new Map([['1,2,3', {}]]) : new Map() }
      })
      assert.equal(calls.includes('coveredTo#1'), !recognized && !nav)
      if (nav && !recognized) {
        assert.match(result.stopped, /не дошёл/, 'an immobile walk cannot report arrival')
        assert.equal(calls.filter(c => c.walk).length, 1)
      }
    }
  }
})

test('W11-3: visible danger interrupts the Nav approach even in gold armour, a clear path stops at the perimeter', async () => {
  const { mod, bot, calls } = approachFixture()
  // 1) approachFoeNear catches Brute, Hoglin, and aggressive Piglin even when goldWorn=true
  bot.entities = { 1: { name: 'piglin', position: new Vec3(5, 68, 50), aggressive: false } }
  assert.equal(mod.approachFoeNear(bot, 14), null, 'calm piglin is safe when wearing golden_helmet')
  bot.entities = { 2: { name: 'piglin_brute', position: new Vec3(10, 68, 50) } }
  assert.equal(mod.approachFoeNear(bot, 14)?.name, 'piglin_brute', 'piglin_brute must trigger even with golden_helmet')
  bot.entities = { 3: { name: 'piglin', position: new Vec3(6, 68, 50), aggressive: true } }
  assert.equal(mod.approachFoeNear(bot, 14)?.name, 'piglin', 'aggressive piglin must trigger even with golden_helmet')
  bot.entities = { 4: { name: 'hoglin', position: new Vec3(6, 68, 50), hidden: true } }
  assert.equal(mod.approachFoeNear(bot, 14), null, 'a hidden hoglin cannot change the route')

  // The hidden hoglin cannot change the path to the perimeter.
  const bx: any = {
    session: { bot }, ctl: { aborted: false }, p: { sealed: true }, bot, st: { goldless: false },
    mode: 'auto', rec: { x: 99, y: 55, z: 32 }, memo: null, deadline: 1200000
  }
  const out = await mod.approachSite(bx)
  assert.equal(out, undefined, `gold-armored bot must reach Bastion perimeter cleanly, got: ${JSON.stringify(out)}`)
  assert.equal(calls.length, 1)
  const perimeterWalk = calls.find(c => c && typeof c === 'object' && c.walk?.x === 99 && c.walk?.z === 32)
  assert.ok(perimeterWalk, `must fall back to perimeter walk when gold-armored: ${JSON.stringify(calls)}`)
  assert.equal(perimeterWalk.opts?.range, 24, `blind gold-armored walkToSite must stop at outer perimeter range=24, not courtyard range=6`)
  assert.equal(perimeterWalk.opts?.sphere, true)
  calls.length = 0
  bot.entity.position.set(2, 68, 50)
  bot.entities[4].hidden = false
  assert.match((await mod.approachSite(bx)).stopped, /не дошёл/)
  assert.deepEqual(calls, ['burrow'])
})

test('W11-4: angerSet covers full 1.21.11 16-block radius while sneaking, lootChest skips Brute-watched chests, and sgWindow seals exposed tunnels before breaking gold_block', async () => {
  // 1) angerSet & lootChest
  const T = loadModuleWithMocks('daemon/src/bastion/take-gold-block.ts', {
    '.././game-clock': { now: () => 10000 },
    '.././movement': { sleep: async () => {}, xyz: (p: any) => ({ x: p.x, y: p.y, z: p.z }) },
    '.././worlds': { worldOf: () => 'the_nether' },
    '.././barter-flow': { enabled: () => false },
    '.././sight': { visibleOf: () => [], seesBlock: () => true },
    '.././perception': { raySees: () => true, eyePos: (b: any) => b.entity.position.offset(0, 1.62, 0) },
    '.././structures': {
      piglinsWatching: () => [],
      takeWorth: async () => ({ kind: 'chest', at: { x: 1, y: 60, z: 0 }, took: { gold_ingot: 4 } })
    }
  })

  const bot: any = {
    entity: { position: new Vec3(0, 60, 0) },
    registry: { entitiesByName: { piglin: { metadataKeys: ['baby', 'mob_flags'] } } },
    entities: {
      10: { id: 10, name: 'piglin', position: new Vec3(14.5, 60, 0), metadata: [false, 0], equipment: [] },
      11: { id: 11, name: 'piglin_brute', position: new Vec3(8, 60, 0), height: 1.95 }
    }
  }
  const angered = T.angerSet(bot, null, true)
  assert.equal(angered.length, 1, 'angerSet must include adult piglin at 14.5 blocks even when sneak=true (1.21.11 inflate(16.0))')

  const st: any = { skip: new Map(), looted: new Set(), chests: [], traded: 0 }
  const lootRes = await T.lootChest({ bot }, { aborted: false }, new Vec3(1, 60, 0), st)
  assert.equal(lootRes, 'brute', 'lootChest must refuse to open a chest while a piglin_brute is watching within 14 blocks')

  // 2) sgWindow seals exposed tunnel before breaking gold_block when Piglins are in 16 blocks
  let sealedCalled = false
  let exposedNow = true
  const SG = loadModuleWithMocks('daemon/src/bastion/sealed-gold/gold.ts', {
    '../tower-scan': { foesNear: () => [] },
    '../gold-evidence': { on: () => false },
    '../hyp-focus': { judgeGold () {}, judgeChest () {} },
    '../mining-cycle': { confirmedChestLoot: () => true },
    '../brute-risk': { goldWindowOk: () => false },
    '../defense': {
      goldExposes: () => false,
      hunker: async () => true,
      sealBody: async () => { sealedCalled = true; return { n: 0, left: ['open'], risky: [] } }
    },
    '../take-gold-block': {
      log () {}, sleep: async () => {}, gameClock: { now: () => 10000 },
      mobs: (_b: any, name: string) => name === 'piglin' ? [{ position: new Vec3(8, 60, 0) }] : [],
      seesMob: () => true,
      angerSet: () => [{ position: new Vec3(8, 60, 0) }],
      countOf: () => 0, fullCover: () => true, isBaby: () => false, raySees: () => false, pickUp: async () => 0
    },
    './state': { routeRetryAt: (ms: number) => 10000 + ms }
  })

  const sgBot: any = { entity: { position: new Vec3(0, 60, 0) }, health: 20, blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }), entities: {} }
  const sgSt: any = { fastSafe: false, skip: new Map() }
  const sgS: any = { own: new Set(['0,60,0']), exposed: true }
  const tk: any = { t: { k: '1,60,0', pos: new Vec3(1, 60, 0) } }
  const turn = await SG.sgWindow({ bot: sgBot, st: sgSt, S: sgS, SL: { exposure: () => exposedNow ? ['open'] : [], keyV: (v: any) => `${v.x},${v.y},${v.z}`, fillerCount: () => 16 } }, tk)
  assert.equal(sealedCalled, true, 'sgWindow must try sealBody when tunnel is exposed and Piglins are within 16 blocks')
  assert.equal(turn, 'next', 'sgWindow must defer gold_block if exposed tunnel could not be sealed while Piglins are nearby')
  assert.ok(sgSt.skip.has('1,60,0'), 'deferred gold_block must be recorded in st.skip')
})

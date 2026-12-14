'use strict'
// W132/8: жемчуг — сырьё очей Энда (reserve 12); при keepInv=false смерть обнуляет забег, поэтому бросок
// жемчуга ниже резерва — осознанная трата: телеметрия броска, явный лог съёма и отказ броска без угрозы жизни.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { REPO_ROOT } from '../src/paths'
import { pearlReserve, mobAtLand } from '../src/pearl-hop'

function loadModuleWithMocks (relPath: string, overrides: Record<string, any> = {}) {
  const full = path.join(REPO_ROOT, relPath)
  const local = createRequire(full)
  const distRel = relPath.replace(/\.ts$/, '.js')
  const distFull = path.join(REPO_ROOT, 'dist', distRel)
  const distLocal = fs.existsSync(distFull) ? createRequire(distFull) : null
  const code = transformSync(fs.readFileSync(full, 'utf8'), { loader: 'ts', format: 'cjs', sourcefile: full }).code
  const mod = { exports: {} as any }
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){\n${code}\n})`, { filename: full })
  fn(mod.exports, (id: string) => {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
    try { return local(id) } catch (e) {
      if (distLocal) return distLocal(id)
      throw e
    }
  }, mod, full, path.dirname(full))
  return mod.exports
}

test('pearlReserve counts the eyes reserve and the after-throw remainder (W132/8)', () => {
  const rich: any = { inventory: { items: () => [{ name: 'ender_pearl', count: 13 }, { name: 'ender_eye', count: 1 }] } }
  const res = pearlReserve(rich)
  assert.equal(res.pearls, 13)
  assert.equal(res.eyes, 1)
  assert.equal(res.need, 11, '12-eye target minus one crafted eye')
  assert.equal(res.afterThrow, 1, '13 pearls − 1 thrown − 11 needed: reserve intact')
  const poor: any = { inventory: { items: () => [{ name: 'ender_pearl', count: 1 }] } }
  const broken = pearlReserve(poor)
  assert.equal(broken.need, 12)
  assert.equal(broken.afterThrow, -12, 'one pearl below the reserve — a flagged draw')
  const prev = process.env.ND_EYES_NEED
  process.env.ND_EYES_NEED = '5'
  try {
    assert.equal(pearlReserve(poor).need, 5)
    assert.equal(pearlReserve(poor).afterThrow, -5)
  } finally {
    if (prev === undefined) delete process.env.ND_EYES_NEED
    else process.env.ND_EYES_NEED = prev
  }
})

test('mobAtLand sees a visible hostile mob or player at the landing point', () => {
  const bot: any = {
    entity: { position: new Vec3(0, 10, 0) },
    entities: {
      1: { id: 1, name: 'piglin_brute', position: new Vec3(12.5, 10.5, 0.5) },
      2: { id: 2, type: 'player', username: 'Rival', position: new Vec3(30.5, 10.5, 0.5) },
      3: { id: 3, name: 'cow', position: new Vec3(12.5, 10.5, 2.5) }
    }
  }
  const near = mobAtLand(bot, new Vec3(12.5, 10, 0.5))
  assert.ok(near && near.name === 'piglin_brute' && near.d <= 1.5)
  assert.ok(near.cell.equals(new Vec3(12, 10, 0)))
  const rival = mobAtLand(bot, new Vec3(30.5, 10, 0.5))
  assert.ok(rival && rival.name === 'Rival', 'players count as enemies too')
  assert.equal(mobAtLand(bot, new Vec3(12.5, 10, 2.5)), null, 'a cow is not an enemy')
  assert.equal(mobAtLand({} as any, new Vec3(0, 10, 0)), null, 'no entity table — no enemy')
})

test('flee.pearlOut keeps the eyes reserve unless life is threatened, logging the draw (W132/8)', async () => {
  let capturedPrice: ((tp: any) => number) | null = null
  let throwOpts: any = null
  let reserve = { pearls: 1, eyes: 0, need: 12, afterThrow: -12 }
  let enemyAt: ((tp: any) => any) | null = null
  const flee = loadModuleWithMocks('daemon/src/flee.ts', {
    './throw': {
      canSurvivePearl: () => true,
      KINDS: { ender_pearl: { speed: 1.5, g: 0.03 } },
      landing: () => ({ tp: new Vec3(12, 10, 0), ticks: 5 }),
      escapePick: (_bot: any, price: any) => { capturedPrice = price; return () => ({ yaw: 0, pitch: 0, sc: 1, at: new Vec3(12, 10, 0), ticks: 5 }) },
      throwAt: async (_bot: any, _target: any, opts: any) => { throwOpts = opts; return { thrown: true, yawDeg: 0, land: null } }
    },
    './pearl-hop': {
      pearlReserve: () => reserve,
      mobAtLand: (_bot: any, tp: any) => enemyAt?.(tp) ?? null,
      pearlDamage: () => 5
    },
    './movement': { sleep: async () => {}, xyz: (p: any) => `${p.x},${p.y},${p.z}`, inWater: () => false }
  })
  const bot: any = {
    health: 20,
    entity: { position: new Vec3(0, 10, 0), isInLava: false, isOnFire: false, effects: {}, onGround: true },
    registry: { effectsByName: {} },
    inventory: { items: () => [{ name: 'ender_pearl', count: 1 }] },
    heldItem: { name: 'ender_pearl' },
    equip: async () => {},
    blockAt: (p: any) => p.y < 10 ? { name: 'stone', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p },
    entities: {}
  }
  const logs: string[] = []
  const origLog = console.log
  console.log = (l: string) => { logs.push(String(l)) }
  try {
    // Резерв сломан (1 жемчуг, 12 очков нужно), угрозы нет — не бросаем, явный лог отказа.
    const out = await flee.pearlOut(bot, [], null)
    assert.equal(out, null)
    assert.equal(throwOpts, null, 'no throw below the reserve without a life threat')
    assert.ok(logs.some(l => l.includes('[pearl-reserve]') && l.includes('не бросаем')), 'the refusal must be logged')

    // Угроза жизни (лава) — аварийный съём резерва с явным логом, инициатор в телеметрии броска.
    logs.length = 0; throwOpts = null; capturedPrice = null
    bot.entity.isInLava = true
    const went = await flee.pearlOut(bot, [], null)
    assert.ok(went, 'a direct life threat must still allow the pearl')
    assert.equal(throwOpts?.who, 'flee.pearlOut')
    assert.equal(throwOpts?.skill, 'flee')
    assert.ok(logs.some(l => l.includes('аварийный съём резерва')), 'the reserve draw must be logged explicitly')

    // Целый резерв (13 жемчуг) — бросок без лога съёма; враг в клетке посадки — цена отказывает эту клетку.
    logs.length = 0; throwOpts = null
    bot.entity.isInLava = false
    reserve = { pearls: 13, eyes: 0, need: 12, afterThrow: 0 }
    enemyAt = (tp: any) => tp.floored().equals(new Vec3(12, 10, 0))
      ? { name: 'piglin_brute', d: 0.5, cell: new Vec3(12, 10, 0) } : null
    await flee.pearlOut(bot, [], null)
    assert.equal(logs.filter(l => l.includes('[pearl-reserve]')).length, 0, 'an intact reserve draws nothing')
    assert.equal(capturedPrice?.(new Vec3(12.5, 10, .5)), -Infinity, 'enemy in the landing cell — refuse the throw')
    assert.ok(Number.isFinite(capturedPrice?.(new Vec3(20.5, 10, .5))), 'another direction stays available')
  } finally { console.log = origLog }
})

test('emergency-escape pearlReady keeps the eyes reserve unless life is threatened (W132/8)', () => {
  let reserve = { pearls: 1, eyes: 0, need: 12, afterThrow: -12 }
  const mod = loadModuleWithMocks('daemon/src/combat/emergency-escape.ts', {
    '../elytra': { kit: () => ({ elytra: false, rockets: 0 }), worldOf: () => ({}),
      landingSpot: () => ({ x: 12, y: 10, z: 0 }), lavaLaunchClear: () => false, headroom: () => 4 },
    '../pearl-hop': { pearlReserve: () => reserve, pearlDamage: () => 5 },
    '../throw': { canSurvivePearl: () => true },
    '../game-clock': { now: () => 0, sleep: async () => {} },
    '../pvp/lava-exit': { burnContact: () => null },
    '../fightkit': { hasEffect: () => false }
  })
  const makeBot = (top: any = {}, ent: any = {}) => ({
    health: 20, currentWindow: null,
    entity: { position: new Vec3(0, 10, 0), isInLava: false, isOnFire: false, effects: {}, ...ent },
    registry: { effectsByName: {} },
    inventory: { items: () => [{ name: 'ender_pearl', count: 1 }] },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    ...top
  })
  const snap = (bot: any) => mod.createEmergencyEscape(bot).snapshot()
  // 1 жемчуг при резерве на 12 очков, угрозы нет — жемчуг не готов (резерв цел).
  assert.equal(snap(makeBot()).pearlReady, false)
  // Хп 5 — жемчуг летален (щит хп важнее резерва): не готов даже при угрозе жизни.
  assert.equal(snap(makeBot({ health: 5 })).pearlReady, false)
  // Угроза жизни — горение без FR при целом хп: съём резерва разрешён.
  assert.equal(snap(makeBot({}, { isOnFire: true })).pearlReady, true)
  // Угроза жизни — лава: съём резерва разрешён.
  assert.equal(snap(makeBot({}, { isInLava: true })).pearlReady, true)
  // Резерв цел (13 жемчуг) — бросок разрешён и без угрозы.
  reserve = { pearls: 13, eyes: 0, need: 12, afterThrow: 0 }
  assert.equal(snap(makeBot()).pearlReady, true)
})
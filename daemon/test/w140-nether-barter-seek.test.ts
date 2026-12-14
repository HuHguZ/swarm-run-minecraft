'use strict'
// W140 (nether-supply отчёт, бартер-лivelock старт 6: 42 слитка, 0 жемчуга): seek не должен отсекать самих торговцев
// зоной avoid/strictAvoid бастиона — пиглины живут в бастионе, и круг r=20 отсекал бы их («пиглинов не нашёл» → 0 сделок).
// Безопасность держится дистанцией до врагов (pickTrader: брут 20 / хоглин-зоглин 12 / злый пиглин 14), а не зоной.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { transformSync } from 'esbuild'
import { Vec3 } from 'vec3'
import { REPO_ROOT } from '../src/paths'
import { tradeableTraders, pickTrader } from '../src/pearls/seek'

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

test('W140 unit: tradeableTraders keeps a bastion piglin (no zone exclusion) and cuts only by brute distance', () => {
  const piglin = { name: 'piglin', id: 1, seen: true, pos: new Vec3(-90, 53, 15), dist: 6 }
  const bruteAt = (x: number) => ({ name: 'piglin_brute', id: 2, pos: new Vec3(x, 53, 15), dist: 0 })
  // Брут в 25 бл. (>= FOE_R 20) — торговец остаётся (дистанция >= 20 от брута соблюдена).
  assert.equal(tradeableTraders([piglin], [bruteAt(-115)]).id, 1)
  // Брут в 15 бл. (< 20) — торговец отсекается (ближе FOE_R к бруту).
  assert.equal(tradeableTraders([piglin], [bruteAt(-105)]), null)
  // Без врагов — торговец есть.
  assert.equal(tradeableTraders([piglin], []).id, 1)
  // Невидимый пиглин не торгуется.
  assert.equal(tradeableTraders([{ ...piglin, seen: false }], []), null)
  // Зойливый пиглин отсекается (радиус 14).
  const angry = { name: 'piglin', id: 3, seen: true, angry: true, pos: new Vec3(-90, 53, 15), dist: 6 }
  assert.equal(tradeableTraders([angry], []), null)
  // pickTrader по-прежнему чистая функция-выбор (базовое поведение не сломано).
  assert.equal(pickTrader([piglin], [bruteAt(-115)]).id, 1)
})

test('W140 integration: seek with strictAvoid + bastion avoid r=20 trades the in-zone piglin (livelock broken, not "пиглинов не нашёл")', async () => {
  let gold = 36, pearls = 0, lureCalls = 0
  const bot: any = {
    health: 20, world: {}, game: { dimension: 'the_nether' },
    entity: { id: 1, position: new Vec3(-95.5, 53, 15.5), onGround: true },
    entities: {}, blockAt: () => ({ name: 'blackstone', boundingBox: 'block' }),
    inventory: { items: () => [], slots: [] },
    pathfinder: { movements: { canDig: true, scafoldingBlocks: [], allow1by1towers: true }, setGoal () {} },
    on () {}, removeListener () {}, clearControlStates () {}
  }
  const piglin = { id: 11, name: 'piglin', seen: true, pos: new Vec3(-90, 53, 15), dist: 6 }
  const seekMod = loadModuleWithMocks('daemon/src/pearls/seek.ts', {
    '../game-clock': { now: () => 0, sleep: async () => {} },
    '../items': { countOf: (_b: any, n: string) => (n === 'ender_pearl' ? pearls : n === 'gold_ingot' ? gold : 0), countItems: () => ({}), diffItems: () => ({}) },
    '../worlds': { worldOf: () => 'the_nether' },
    './common': { walkTo: async () => ({ ok: true }), log () {}, barterFreeSlots: () => 8, dropBarterJunk: async () => {} },
    './barter': { barter: async () => ({ spent: 0, pearls: 0, gained: {}, stopped: 'нет пиглинов' }) },
    '../bastion/take-gold-block': { goldWorn: () => true, wearGold: async () => true, unpackGold: async () => 0, inLava: () => false, isBaby: () => false, aggressive: () => false, log () {} },
    '../perception/eyes': { entities: () => [piglin] },
    '../perception/senses': { hearPoint: () => null },
    '../brute-memory': { spots: () => [], riskNear: () => ({ count: 0, cost: 0 }), observe: () => {} },
    '../nether-cover': { closedBore: async () => ({ ok: false, why: 'нет' }), coveredTo: async () => ({ ok: false }) },
    './lure': { lureTrade: async () => { lureCalls++; gold -= 18; pearls += 12; return { tossed: 1, taken: 1, accepted: 1, pearls: 12, loot: { ender_pearl: 12 } } } },
    '../sealed': { bodyCells: () => [new Vec3(-95, 53, 15)] },
    '../tunnel': { lowUses: () => 0, highPickUses: () => 0 }
  })
  const res = await seekMod.seek({ bot }, { aborted: false },
    { pearls: 12, keep: 0, timeoutSeconds: 60, strictAvoid: true, avoid: { x: -94, z: 14, r: 20 } })
  assert.equal(lureCalls, 1, 'piglin inside the bastion avoid zone must be traded, not excluded by strictAvoid')
  assert.equal(res.pearls, 12)
  assert.notEqual(res.stopped, 'пиглинов не нашёл', 'livelock: traders must not be zone-excluded into a 0-trade dead end')
})
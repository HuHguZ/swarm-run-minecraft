'use strict'
// Wave 143 (impl-grid-reasoning): рассуждение о всеобщей сетке генераций Ада
// (nether_complexes) + дальность прорисовки. Сетка сверена с 1.21.11:
//   jar server-1.21.11 → data/minecraft/worldgen/structure_set/nether_complexes.json:
//     random_spread, salt 30084232, spacing 27, separation 4; fortress weight 2 /
//     bastion_remnant weight 3 — одна постройка на регион.
//   cubiomes nd-1.21.11 finders.c: s_fortress/s_bastion = { 30084232, 27, 23 };
//     якорь = (регион·27 + nextInt(23))·16 — окно 23×23 чанков у СЗ угла;
//     постройка тянется до 112 бл. (NetherBridgePiece).
// Знание-скилл blind-спидраннера (сетка всеобщая, не координаты этого сида):
// порядок обхода регионов — по близости массы постройки к телу, а не по кольцам/центру.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { REPO_ROOT } from '../src/paths'
import { SETS } from '../src/structures/kinds'
import {
  NETHER_REGION, NETHER_ZONE, NETHER_MASS, NETHER_SALT, NETHER_SPACING, NETHER_SEPARATION,
  FORTRESS_WEIGHT, BASTION_WEIGHT, gridRegionOf, anchorWindow, massRect, massDistance,
  likelyRegions, expectedRegions
} from '../src/fortress/grid'
import { loadedRadius } from '../src/perception/chunks'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const same = (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1]

// ---------------------------------------------------------------------------
// W143/1: сетка nether_complexes = данные 1.21.11 (jar + cubiomes), а не подобранные коэффициенты.
// ---------------------------------------------------------------------------
test('W143/1: nether_complexes grid matches 1.21.11 jar data (spacing 27, separation 4, salt 30084232, weights 2/3)', () => {
  const S = SETS.nether_complexes
  assert.equal(S.spacing, 27, 'jar structure_set/nether_complexes.json: spacing 27 чанков')
  assert.equal(S.separation, 4, 'jar: separation 4 — окно якоря = spacing − separation = 23 чанков')
  assert.equal(S.salt, 30084232, 'jar placement.salt 30084232 (cubiomes s_fortress/s_bastion salt)')
  assert.equal(FORTRESS_WEIGHT, 2, 'jar structures: fortress weight 2')
  assert.equal(BASTION_WEIGHT, 3, 'jar structures: bastion_remnant weight 3')
  assert.equal(NETHER_SALT, 30084232)
  assert.equal(NETHER_SPACING, 27)
  assert.equal(NETHER_SEPARATION, 4)
  // Сеточные константы выводятся из SETS (не захардкожены), масса = 112 (NetherBridgePiece).
  assert.equal(NETHER_REGION, S.spacing * 16, 'регион = 27 чанков × 16 = 432 бл.')
  assert.equal(NETHER_ZONE, (S.spacing - S.separation) * 16, 'окно якоря = 23 чанков × 16 = 368 бл.')
  assert.equal(NETHER_MASS, 112, 'вытянутость постройки от якоря (NetherBridgePiece bipush 112)')
  assert.equal(NETHER_REGION, 432)
  assert.equal(NETHER_ZONE, 368)
  // Литералы sweep.ts и kinds.ts сохранены (контракты w141/wave140).
  const sweepSrc = read('daemon/src/fortress/sweep.ts')
  assert.match(sweepSrc, /const REGION = 432/)
  assert.match(sweepSrc, /const ZONE = 23 \* 16/)
  assert.match(sweepSrc, /const STRIPES = \[48, 176, 304\]/)
  const kindsSrc = read('daemon/src/structures/kinds.ts')
  assert.match(kindsSrc, /nether_complexes: \{ spacing: 27, separation: 4, salt: 30084232, mass: 112/)
})

// ---------------------------------------------------------------------------
// W143/2: геометрия — окно якоря у СЗ угла региона, масса тянется на 112 бл. к ЮВ;
// якорь реальной постройки (w140 diag ground truth) лежит внутри окна.
// ---------------------------------------------------------------------------
test('W143/2: anchor window at region NW corner; mass extends 112 blk SE; real ground-truth anchor inside window', () => {
  const w = anchorWindow(-1, 0)
  assert.deepEqual([w.x0, w.z0], [-432, 0], 'СЗ угол региона (-1,0)')
  assert.deepEqual([w.x1, w.z1], [-64, 368], 'окно якоря 368×368 бл.')
  const m = massRect(-1, 0)
  assert.deepEqual([m.x1, m.z1], [48, 480], 'масса = окно + 112 бл. к ЮВ')
  // Ground truth (w140 fortress-search.md, seedtool): крепость (-176, 128) → регион (-1,0),
  // смещение якоря (16,8) чанков — внутри окна 23×23. Модель держится на реальном сиде.
  assert.deepEqual(gridRegionOf(-176, 128), [-1, 0])
  const ax = -176 - (-1 * NETHER_REGION), az = 128 - 0
  assert.ok(ax >= 0 && ax < NETHER_ZONE && az >= 0 && az < NETHER_ZONE, `якорь (${ax},${az}) внутри окна 23 чанков`)
  // massDistance: точка внутри массы → 0; снаружи → дистанция до ближайшей точки массы.
  assert.equal(massDistance({ x: 0, z: 100 }, -1, 0), 0, 'точка внутри массы региона (-1,0) → 0')
  assert.equal(massDistance({ x: 400, z: 100 }, 1, 0), 32, 'до массы региона (1,0) — 32 бл.')
  assert.equal(massDistance({ x: 400, z: 100 }, 0, 1), 332, 'до массы региона (0,1) — 332 бл.')
  assert.equal(massDistance({ x: 400, z: 100 }, -1, 0), 352, 'до массы региона (-1,0) — 352 бл.')
  // Масса ≠ центр региона: порядок по массе — цена ходьбы, а не до центра.
  const centerDist = (rx: number, rz: number) => Math.hypot(rx * NETHER_REGION + 216 - 400, rz * NETHER_REGION + 216 - 100)
  assert.ok(massDistance({ x: 400, z: 100 }, 1, 0) < centerDist(1, 0), 'масса ближе центра (32 < 273) — порядок по массе')
})

// ---------------------------------------------------------------------------
// W143/3: likelyRegions — порядок по массе (не по кольцам/центру от портала),
// исключение пройденных/занятых регионов, ожидаемое число регионов до постройки.
// ---------------------------------------------------------------------------
test('W143/3: likelyRegions orders by structure-mass distance, excludes used regions; expected 5/2 и 5/3', () => {
  const ref = { x: 400, z: 100 } // тело восточнее портала (0,0) — дрейф от порта
  // Свой регион тела первый (distance 0 — идти не надо, но искать выгодно).
  const all = likelyRegions(ref, { center: [0, 0], maxRing: 2 })
  assert.deepEqual(all[0].region, [0, 0], 'регион тела (0,0) первый, dist 0')
  assert.equal(all[0].dist, 0)
  // Исключая свой регион, ring-1 регионы идут по массе от тела:
  // (1,0)=32 < (0,-1)=52 < (1,-1)=61 < (0,1)=332 < (1,1)=333.5 < (-1,0)=352 < (-1,-1)=355.8 < (-1,1)=482.9.
  // Старый обход (кольца + центр от портала) повёл бы на Запад (-1,0); grid ведёт на Восток (1,0) — к массе.
  const ex = likelyRegions(ref, { center: [0, 0], exclude: [[0, 0]], maxRing: 2 })
  const order = ex.map(r => r.region)
  assert.deepEqual(order.slice(0, 4), [[1, 0], [0, -1], [1, -1], [0, 1]], 'ring-1 по близости массы от тела (диагонали учтены)')
  const dists = ex.map(r => r.dist)
  for (let i = 1; i < dists.length; i++) assert.ok(dists[i] >= dists[i - 1], 'дистанции массы неубывающие')
  // Исключение: пройденные/занятые регионы отсутствуют; следующий — ближайшая по массе из оставшихся.
  const ex2 = likelyRegions(ref, { want: 'fortress', center: [0, 0], exclude: [[1, 0], [0, -1], [1, -1], [0, 0]], maxRing: 2 })
  assert.ok(!ex2.some(r => same(r.region, [1, 0]) || same(r.region, [0, -1]) || same(r.region, [1, -1]) || same(r.region, [0, 0])), 'исключённые регионы отсутствуют')
  assert.deepEqual(ex2[0].region, [0, 1], 'следующий — ближайшая по массе из оставшихся (0,1)=332')
  // Ожидаемое число регионов до постройки (одна постройка на регион, веса 2/3).
  assert.equal(expectedRegions('fortress'), 2.5, 'крепость: 5/2 ≈ 2.5 региона')
  assert.equal(expectedRegions('bastion'), 5 / 3, 'бастион: 5/3 ≈ 1.7 региона')
})

// ---------------------------------------------------------------------------
// W143/4: sweep использует grid-порядок следующего региона (масса от тела),
// старые кольца — фолбэк; ND_GRID_REASONING=0 выключает.
// ---------------------------------------------------------------------------
test('W143/4: sweep prioritizes next region by structure mass (grid-reasoning), old rings as fallback', () => {
  const sweepSrc = read('daemon/src/fortress/sweep.ts')
  assert.match(sweepSrc, /gridNextRegion\(plan, 'fortress', session\) \|\| nextRegion\(plan\)/, 'fresh fortress plan: grid next, ring fallback')
  assert.match(sweepSrc, /gridNextRegion\(plan, 'bastion', session\) \|\| nextRegion\(plan\)/, 'fresh bastion plan: grid next, ring fallback')
  assert.match(sweepSrc, /gridNextRegion\(plan, want, session\) \|\| nextRegion\(plan\)/, 'region-complete и timeout пути: grid порядок')
  assert.match(sweepSrc, /process\.env\.ND_GRID_REASONING === '0'/, 'ND_GRID_REASONING=0 — старые кольца')
  assert.match(sweepSrc, /likelyRegions\(ref, \{ want, exclude, center: regionOf\(plan\.origin\.x, plan\.origin\.z\)/, 'кольца вокруг портала, масса от позиции тела')
  // Старые контракты сохранены (wave30: 4-е кольцо, exhausted).
  assert.match(sweepSrc, /const maxRing = Math\.min\(4, Math\.max\(3, Number\(plan\.maxRing\) \|\| 3\)\)/)
  assert.match(sweepSrc, /plan\.maxRing = 4/)
  assert.match(sweepSrc, /exhausted = true/)
  // exclude: регион увиденного бастиона ⇒ нет крепости (S1f), регион крепости ⇒ нет бастиона.
  assert.match(sweepSrc, /bastionRegions\(places\)/, 'крепость исключает регионы бастионов')
  assert.match(sweepSrc, /regionOf\(fort\.x, fort\.z\)/, 'бастион исключает регион крепости')
})

// ---------------------------------------------------------------------------
// W143/5: прорисовка — loadedRadius прощупывает край загруженных чанков; радиус
// поиска scout следует краю; ферма выкручивает view-distance выше дефолта.
// ---------------------------------------------------------------------------
test('W143/5: loadedRadius probes the chunk-load edge; scout radius cap follows it; farm view-distance raised', () => {
  // Фиктивный бот: чанки загружены в пределах 160 бл. во всех направлениях.
  let calls = 0
  const bot: any = {
    entity: { position: { x: 0, y: 64, z: 0 } },
    blockAt: (p: any) => { calls++; return Math.abs(p.x) <= 160 && Math.abs(p.z) <= 160 ? { name: 'air' } : null }
  }
  const r = loadedRadius(bot)
  assert.ok(r >= 152 && r <= 168, `край прорисовки ~160 бл. (got ${r})`)
  assert.ok(calls > 0, 'край прощупан blockAt')
  // Кэш: повторный вызов без движения — без новых blockAt.
  const callsAfter = calls
  assert.equal(loadedRadius(bot), r, 'кэш по позиции')
  assert.equal(calls, callsAfter, 'кэш — без повторных blockAt')
  // Движение > 8 бл. — перепрощупывание.
  bot.entity.position = { x: 20, y: 64, z: 0 }
  loadedRadius(bot)
  assert.ok(calls > callsAfter, 'при смещении > 8 бл. край прощупан заново')
  // Нет blockAt — безопасный фолбэк 0 (потолки поиска не мешают).
  assert.equal(loadedRadius({ entity: { position: { x: 0, y: 64, z: 0 } } }), 0)
  // scout.ts: радиус поиска следует краю прорисовки, а не жёстким 128.
  const scoutSrc = read('daemon/src/fortress/scout.ts')
  assert.match(scoutSrc, /import \{ loadedRadius \} from '..\/perception\/chunks'/, 'scout импортирует край прорисовки')
  assert.match(scoutSrc, /loadedRadius\(bot\)/, 'радиус использует loadedRadius')
  assert.match(scoutSrc, /Math\.max\(high \? 128 : 96, loadCap\)/, 'потолок = max(базы, край прорисовки)')
  assert.match(scoutSrc, /Math\.max\(128, loadedRadius\(bot\)\)/, 'бастион: потолок ≥ 128, следует краю')
  // farm.ts: view-distance по умолчанию 12 (управляется через FARM_VIEW_DISTANCE, потолок 24); simulation 8.
  const farmSrc = read('farm/farm.ts')
  assert.match(farmSrc, /'view-distance': Math\.min\(24, Math\.max\(8, Number\(process\.env\.FARM_VIEW_DISTANCE\) \|\| 12\)\)/, 'view-distance default 12, cap 24')
  assert.match(farmSrc, /'simulation-distance': 8/, 'simulation-distance stays 8 (нагрузка тиков не растёт)')
})

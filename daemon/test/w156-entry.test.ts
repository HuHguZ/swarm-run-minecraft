'use strict'
// Wave 156 (impl-entry-strategy): фиксы входной стратегии из диагностики W155
// (farm/results/w155-bastion-timeout-diag.md, кейс r2/s3 KEY seed, TIMEOUT:bastion):
//  #4 — сетка комплексов REGION/ZONE для входа: штрек к ДОСТУПНОЙ ГРАНИ тела бастиона
//       (не к вершине y=73), по полосам региона. Знание-скилл blind-спидраннера (сетка
//       всеобщая, не координаты этого сида; AGENTS.md 12.12.2026).
//  #5 — no-surrender не повторяет один недостижимый подход: адаптация повтора (другая
//       сторона/маршрут к грани) + эскалация после N сухих повторов с 0 прогресса.
// Механика 1.21.11 (сверено): сетка nether_complexes (spacing 27 / separation 4, регион
// 432, окно якоря 368 у СЗ угла, масса 112); низ тела бастиона — начало шаблона t.y=32
// (jar JigsawStructure start_height=33 / ground delta 1; bastion-pieces.startFitsGenerator);
// бастион r=32 (kinds.ts:218) — горизонтальный радиус тела вокруг увиденного узла.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { REPO_ROOT } from '../src/paths'
import { KINDS } from '../src/structures/kinds'
import {
  BASTION_BODY_LO_Y, BASTION_BODY_R, bastionSide, bastionEntryFace, bastionSideFace, entryRoute,
  gridRegionOf, anchorWindow, NETHER_REGION, NETHER_ZONE
} from '../src/fortress/grid'

const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

// Ground truth W155 (diag): узел бастиона записан по вершине (133,73,39), бот в Аду ниже
// (97,46,15) — застревал в ~42 бл. и на 27 бл. ниже цели; штрек к вершине вскрывал лаву.
const NODE = { x: 133, y: 73, z: 39 }
const BOT = { x: 97, y: 46, z: 15 }

// ---------------------------------------------------------------------------
// W156/1: данные тела бастиона — r=32 из kinds (сохранён), низ шаблона t.y=32 (jar 1.21.11).
// ---------------------------------------------------------------------------
test('W156/1: bastion body radius r=32 (kinds preserved) and template bottom t.y=32 (1.21.11 jar)', () => {
  assert.equal(KINDS.bastion.r, 32, 'kinds.ts:218 — бастион r=32 (сохранён прежним фиксом)')
  assert.equal(KINDS.bastion.lootR, 44, 'lootR=44 сохранён')
  assert.equal(BASTION_BODY_R, KINDS.bastion.r, 'радиус тела входа = бастион r из kinds')
  assert.equal(BASTION_BODY_R, 32)
  assert.equal(BASTION_BODY_LO_Y, 32, 'низ тела — начало шаблона t.y=32 (JigsawStructure start_height 33 / ground delta 1)')
  // Контракт исходников: r=32 и W156-комментарий в kinds.ts сохранены.
  const kindsSrc = read('daemon/src/structures/kinds.ts')
  assert.match(kindsSrc, /bastion: \{[^}]*r: 32, lootR: 44/, 'бастион r=32, lootR=44 в kinds.ts')
  assert.match(kindsSrc, /W156 #4 \(вход к бастиону по сетке/, 'kinds.ts документирует вход по сетке (r=32 → грань тела)')
})

// ---------------------------------------------------------------------------
// W156/2: стороны горизонтали (Minecraft: север −Z, юг +Z, восток +X, запад −X).
// ---------------------------------------------------------------------------
test('W156/2: bastionSide maps horizontal direction to N/E/S/W (MC axes)', () => {
  assert.equal(bastionSide(0, -5), 'N', 'север = −Z')
  assert.equal(bastionSide(0, 5), 'S', 'юг = +Z')
  assert.equal(bastionSide(5, 0), 'E', 'восток = +X')
  assert.equal(bastionSide(-5, 0), 'W', 'запад = −X')
  assert.equal(bastionSide(-36, -24), 'W', 'W155: |dx|≥|dz| и dx<0 → запад (бот к ЗС от узла)')
  assert.equal(bastionSide(10, -30), 'N', '|dz|>|dx| и dz<0 → север')
})

// ---------------------------------------------------------------------------
// W156/3: доступная грань входа — тело на уровне бота, а не вершина (корень W155).
// ---------------------------------------------------------------------------
test('W156/3: bastionEntryFace targets body at bot level, not the vertex (W155 ground truth)', () => {
  const face = bastionEntryFace(NODE, BOT)
  // По Y — уровень бота (46), зажатый в тело [32..73], а НЕ вершина узла (73): «не тянуться к вершине».
  assert.equal(face.y, BOT.y, 'грань на уровне бота (y=46), а не вершина (y=73)')
  assert.ok(face.y <= NODE.y && face.y >= BASTION_BODY_LO_Y, 'y в пределах тела [32..73]')
  // По XZ — ближайшая точка тела (box ±32 вокруг узла) к боту: западная грань x=101, z=15.
  assert.equal(face.x, NODE.x - BASTION_BODY_R, 'западная грань тела (x = узел.x − r = 101)')
  assert.equal(face.z, BOT.z, 'z бота внутри box [7..71] → 15')
  assert.equal(face.side, 'W', 'сторона входа — запад (бот к ЗС от узла)')
  assert.equal(face.dist, 4, 'цена ходьбы до грани (бот уже у западной кромки тела)')
  // Clamp по Y: бот глубже низа шаблона → грань на t.y=32; бот выше вершины → грань на вершине узла.
  assert.equal(bastionEntryFace(NODE, { x: BOT.x, y: 20, z: BOT.z }).y, BASTION_BODY_LO_Y, 'бот ниже низа → грань на t.y=32')
  assert.equal(bastionEntryFace(NODE, { x: BOT.x, y: 90, z: BOT.z }).y, NODE.y, 'бот выше вершины → грань на узле (y=73)')
})

// ---------------------------------------------------------------------------
// W156/4: граница тела на заданной стороне — для вариации повтора (другая сторона/маршрут).
// ---------------------------------------------------------------------------
test('W156/4: bastionSideFace gives each side boundary at bot level (varied retry approach)', () => {
  assert.deepEqual(bastionSideFace(NODE, 'E', 46), { x: NODE.x + 32, y: 46, z: NODE.z })
  assert.deepEqual(bastionSideFace(NODE, 'W', 46), { x: NODE.x - 32, y: 46, z: NODE.z })
  assert.deepEqual(bastionSideFace(NODE, 'N', 46), { x: NODE.x, y: 46, z: NODE.z - 32 })
  assert.deepEqual(bastionSideFace(NODE, 'S', 46), { x: NODE.x, y: 46, z: NODE.z + 32 })
  // Уровень зажат в тело: бот ниже низа → t.y=32.
  assert.equal(bastionSideFace(NODE, 'S', 20).y, BASTION_BODY_LO_Y, 'сторона ниже низа шаблона → y=32')
})

// ---------------------------------------------------------------------------
// W156/5: маршрут входа по сетке — тот же регион (прямой leg к грани) / другой регион
// (через массу целевого региона). Узел W155 лежит в якорном окне своего региона (сетка).
// ---------------------------------------------------------------------------
test('W156/5: entryRoute — same region direct to face; cross-region via mass; W155 node inside anchor window', () => {
  // Узел W155 (133,39) — регион [0,0], внутри якорного окна 368×368 у СЗ угла (сетка всеобщая).
  assert.deepEqual(gridRegionOf(NODE.x, NODE.z), [0, 0])
  const w = anchorWindow(0, 0)
  assert.ok(NODE.x >= w.x0 && NODE.x < w.x1 && NODE.z >= w.z0 && NODE.z < w.z1, 'узел W155 внутри якорного окна региона [0,0]')
  // Тот же регион → прямой leg к грани (без промежуточной массы).
  const same = entryRoute(BOT, NODE)
  assert.equal(same.legs.length, 1, 'тот же регион — один leg к грани')
  assert.deepEqual({ x: same.legs[0].x, y: same.legs[0].y, z: same.legs[0].z }, { x: same.face.x, y: same.face.y, z: same.face.z }, 'leg = доступная грань')
  // Другой регион → через массу целевого региона (якорное окно + вытянутость), затем грань.
  const node2 = { x: -500, y: 73, z: 200 } // регион [-2, 0]
  const cross = entryRoute(BOT, node2)
  assert.deepEqual(gridRegionOf(node2.x, node2.z), [-2, 0])
  assert.equal(cross.legs.length, 2, 'другой регион — leg через массу + грань')
  assert.deepEqual({ x: cross.legs[1].x, y: cross.legs[1].y, z: cross.legs[1].z }, { x: cross.face.x, y: cross.face.y, z: cross.face.z }, 'последний leg — грань')
  const m = { x0: -2 * NETHER_REGION, x1: -2 * NETHER_REGION + NETHER_ZONE + 112, z0: 0, z1: NETHER_ZONE + 112 }
  assert.equal(cross.legs[0].x, Math.min(Math.max(BOT.x, m.x0), m.x1), 'промежуточный leg — к массе целевого региона (уровень бота)')
  assert.equal(cross.legs[0].y, BOT.y, 'промежуточный leg на уровне бота')
})

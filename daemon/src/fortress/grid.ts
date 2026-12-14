'use strict'
import { SETS, KINDS } from '../structures/kinds'

// ---------------------------------------------------------------------------
// W143 — рассуждение о всеобщей сетке генераций построек Ада (nether_complexes).
// Знание-скилл blind-спидраннера (AGENTS.md, правило 12.12.2026): сетка одинакова
// на всех сидах, это НЕ координаты с этого сида (никаких /locate/seedtool).
//
// Данные сверены с 1.21.11:
//   jar server-1.21.11 → data/minecraft/worldgen/structure_set/nether_complexes.json:
//     placement minecraft:random_spread, salt 30084232, spacing 27, separation 4;
//     structures: fortress weight 2, bastion_remnant weight 3 — одна постройка на регион.
//   cubiomes nd-1.21.11 (finders.c): s_fortress/s_bastion = { salt 30084232,
//     regionSize 27, chunkRange 23 }; getFeaturePos: якорь = (регион·27 + nextInt(23))·16 —
//     старт лежит в квадрате 23×23 чанков у СЕВЕРО-ЗАПАДНОГО угла региона
//     (spacing − separation), постройка тянется до 112 бл. от старта (NetherBridgePiece).
//   Биомы (jar-теги has_structure): крепость — любой биом Ада (#is_nether);
//     бастион — crimson_forest / nether_wastes / soul_sand_valley / warped_forest
//     (НЕ в basalt_deltas). Регион может остаться пустым (неудачная попытка / биом).
//
// Вывод для поиска: все непройденные регионы равновероятны (одна постройка на
// регион: крепость 2/5, бастион 3/5), поэтому порядок обхода решает близость
// массы постройки к телу (цена ходьбы), а не близость к центру региона или
// кольцам вокруг портала.
//
// Имена сетки — в grid-области (NETHER_/grid*), потому что фасад fortress.ts
// склеивает части (look/legs/sweep/tour/spawner/scout + транзитивно grid) в одну
// область верхнего уровня (test/source-fixture): верхние имена должны быть
// уникальны во всех частях. sweep.ts владеет REGION/ZONE/regionOf (литералы
// контракта w141), поэтому здесь — NETHER_REGION/NETHER_ZONE/gridRegionOf.
// ---------------------------------------------------------------------------

const NETHER_SET = SETS.nether_complexes
export const NETHER_SPACING = NETHER_SET.spacing          // 27 чанков — сторона региона
export const NETHER_SEPARATION = NETHER_SET.separation    // 4 — разделение комплексов
export const NETHER_SALT = NETHER_SET.salt                // 30084232 — соль placement (jar + cubiomes)
export const FORTRESS_WEIGHT = 2                          // вес fortress (jar structures)
export const BASTION_WEIGHT = 3                           // вес bastion_remnant (jar structures)
export const NETHER_REGION = NETHER_SPACING * 16          // 432 бл. — сторона региона
export const NETHER_ZONE = (NETHER_SPACING - NETHER_SEPARATION) * 16 // 368 бл. — окно якоря у СЗ угла
export const NETHER_MASS = NETHER_SET.mass                // 112 бл. — вытянутость постройки от якоря

/** Регион координат (floor-деление, отрицательные корректны). */
export function gridRegionOf (x: number, z: number): [number, number] {
  return [Math.floor(x / NETHER_REGION), Math.floor(z / NETHER_REGION)]
}

/** Окно якоря: квадрат 23×23 чанков (368×368 бл.) у СЗ угла региона, где лежит старт постройки. */
export function anchorWindow (rx: number, rz: number) {
  return { x0: rx * NETHER_REGION, x1: rx * NETHER_REGION + NETHER_ZONE, z0: rz * NETHER_REGION, z1: rz * NETHER_REGION + NETHER_ZONE }
}

/** Масса постройки: окно якоря + вытянутость до NETHER_MASS бл. к ЮВ от старта. */
export function massRect (rx: number, rz: number) {
  return { x0: rx * NETHER_REGION, x1: rx * NETHER_REGION + NETHER_ZONE + NETHER_MASS, z0: rz * NETHER_REGION, z1: rz * NETHER_REGION + NETHER_ZONE + NETHER_MASS }
}

/** Distance от ref до ближайшей точки массы региона — оценка цены ходьбы до постройки
 *  (масса сидит у СЗ угла, а не в центре региона — порядок по массе ≠ порядок по центру). */
export function massDistance (ref: { x: number; z: number }, rx: number, rz: number): number {
  const m = massRect(rx, rz)
  const dx = Math.max(m.x0 - ref.x, 0, ref.x - m.x1)
  const dz = Math.max(m.z0 - ref.z, 0, ref.z - m.z1)
  return Math.hypot(dx, dz)
}

/** Вероятные регионы: все регионы в кольцах ≤ maxRing вокруг центра (портал), кроме
 *  исключённых, отсортированы по близости массы постройки к телу (ближайшая масса —
 *  первой). Регион, где стоит тело, идёт первым (distance 0 — идти не надо, но искать
 *  его выгодно). exclude — регионы, где нужной постройки больше нет (увиденный бастион
 *  ⇒ нет крепости и наоборот; уже пройденные регионы). */
export function likelyRegions (ref: { x: number; z: number }, opts: {
  want?: 'fortress' | 'bastion'
  exclude?: Array<[number, number]>
  center?: [number, number]
  maxRing?: number
  limit?: number
} = {}) {
  const maxRing = Math.min(4, Math.max(3, Number(opts.maxRing) || 3))
  const limit = Number(opts.limit) || 16
  const [cx, cz] = opts.center || gridRegionOf(ref.x, ref.z)
  const ex = new Set((opts.exclude || []).map(r => `${r[0]},${r[1]}`))
  const out: Array<{ region: [number, number]; dist: number; ring: number }> = []
  for (let dx = -maxRing; dx <= maxRing; dx++) {
    for (let dz = -maxRing; dz <= maxRing; dz++) {
      const rx = cx + dx, rz = cz + dz
      if (ex.has(`${rx},${rz}`)) continue
      out.push({ region: [rx, rz], dist: massDistance(ref, rx, rz), ring: Math.max(Math.abs(dx), Math.abs(dz)) })
    }
  }
  out.sort((a, b) => a.dist - b.dist || a.ring - b.ring || a.region[0] - b.region[0] || a.region[1] - b.region[1])
  return out.slice(0, limit)
}

/** Сколько регионов пройти в среднем до постройки (одна постройка на регион):
 *  крепость 5/2 ≈ 2.5, бастион 5/3 ≈ 1.7 (веса 2/3; неудачи генерации не учтены). */
export function expectedRegions (want: 'fortress' | 'bastion'): number {
  const total = FORTRESS_WEIGHT + BASTION_WEIGHT
  return want === 'fortress' ? total / FORTRESS_WEIGHT : total / BASTION_WEIGHT
}

// ---------------------------------------------------------------------------
// W156 #4 (diag W155 r2/s3, KEY seed, TIMEOUT:bastion): вход к бастиону по сетке
// комплексов — к ДОСТУПНОЙ ГРАНИ тела, а не к вершине.
//
// Корень W155: узел бастиона записан по ВЕРШИНЕ (FindBastions: 1 видимый блок
// blackstone с 92 бл. → (133,73,39), y=73 — верх структуры), а тело бастиона стоит
// в массе региона и тянется ВНИЗ. Подход штреком к вершине (matchY:true) вскрывает
// видимую лаву и упирается — бот застревает в ~42 бл. и на 27 бл. ниже (y≈46).
//
// Механика 1.21.11 (сверено, не вслепую):
//   - сетка nether_complexes (выше): регион 432×432, якорное окно 368×368 у СЗ угла,
//     масса тянется на 112 бл. к ЮВ — постройка сидит у СЗ угла региона, а не в центре;
//   - низ тела бастиона — начало шаблона: JigsawStructure start_height=33, ground delta 1
//     → t.y=32 (jar server-1.21.11; bastion-pieces.startFitsGenerator / JIGSAW_TARGETS y 32,
//     сверено 2026-09-29 по ферме); нижние части (hoglin_stable, treasure) ~y 32–46 (diag W155);
//   - горизонтальный радиус тела вокруг увиденного узла — бастион r=32 (kinds.ts:218,
//     признание видимых блоков; lootR=44 — сундуки/лут внутри).
//
// Вывод для входа: штрек идёт к доступной грани тела на УРОВНЕ БОТА (clamp к низу шаблона
// и к узлу), со стороны бота — не тянуться к вершине y=73. Регион бастиона оценивается по
// своим координатам (сетка всеобщая, одинакова на всех сидах — НЕ координаты этого сида;
// AGENTS.md, знание-скилл blind-спидраннера 12.12.2026). Полосы региона для похода к массе
// — обход sweep (stripesOf/likelyRegions); здесь вход к УЖЕ увиденному узлу: грань тела +
// legs через массу целевого региона, если узел в другом регионе.
// ---------------------------------------------------------------------------

/** Низ тела бастиона — начало шаблона (t.y=32, jar 1.21.11; нижние части ~32–46). */
export const BASTION_BODY_LO_Y = 32
/** Горизонтальный радиус тела вокруг увиденного узла — бастион r=32 (kinds.ts:218). */
export const BASTION_BODY_R = KINDS.bastion.r

export type BastionSide = 'N' | 'E' | 'S' | 'W'

/** Сторона горизонтали (узел → точка). Minecraft: север = −Z, юг = +Z, восток = +X, запад = −X. */
export function bastionSide (dx: number, dz: number): BastionSide {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? 'E' : 'W'
  return dz >= 0 ? 'S' : 'N'
}

/** ДОСТУПНАЯ ГРАНЬ входа к бастиону — тело на уровне ref, а не вершина узла.
 *  Тело — box вокруг узла (±BASTION_BODY_R по XZ, по Y от BASTION_BODY_LO_Y до node.y);
 *  грань = ближайшая точка box к ref; по Y — уровень ref, зажатый в тело (не тянуться к вершине).
 *  Возвращает точку входа + сторону (откуда Approach идёт) + цену ходьбы до грани. */
export function bastionEntryFace (node: { x: number; y: number; z: number }, ref: { x: number; y: number; z: number }) {
  const r = BASTION_BODY_R
  const fx = Math.min(Math.max(ref.x, node.x - r), node.x + r)
  const fz = Math.min(Math.max(ref.z, node.z - r), node.z + r)
  const fy = Math.min(Math.max(ref.y, BASTION_BODY_LO_Y), node.y)
  return { x: fx, y: fy, z: fz, side: bastionSide(ref.x - node.x, ref.z - node.z), dist: Math.hypot(fx - ref.x, fz - ref.z) }
}

/** Граница тела на заданной стороне на уровне levelY — для вариации повтора (другая сторона/маршрут). */
export function bastionSideFace (node: { x: number; y: number; z: number }, side: BastionSide, levelY: number) {
  const r = BASTION_BODY_R
  const y = Math.min(Math.max(levelY, BASTION_BODY_LO_Y), node.y)
  if (side === 'E') return { x: node.x + r, y, z: node.z }
  if (side === 'W') return { x: node.x - r, y, z: node.z }
  if (side === 'N') return { x: node.x, y, z: node.z - r }
  return { x: node.x, y, z: node.z + r }
}

/** Маршрут входа по сетке: legs от ref к доступной грани. Если узел в том же регионе —
 *  прямой leg к грани; если в другом — сначала к массе целевого региона (якорное окно +
 *  вытянутость, уровень бота), затем к грани (полосы региона — обход sweep для поиска,
 *  здесь вход к известному узлу через массу). */
export function entryRoute (ref: { x: number; y: number; z: number }, node: { x: number; y: number; z: number }) {
  const face = bastionEntryFace(node, ref)
  const [rx, rz] = gridRegionOf(ref.x, ref.z)
  const [nx, nz] = gridRegionOf(node.x, node.z)
  if (rx === nx && rz === nz) return { face, legs: [face] }
  const m = massRect(nx, nz)
  const via = { x: Math.min(Math.max(ref.x, m.x0), m.x1), y: ref.y, z: Math.min(Math.max(ref.z, m.z0), m.z1) }
  return { face, legs: [via, face] }
}

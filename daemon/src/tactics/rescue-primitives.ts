// Общая геометрия спасения и оценка риска. Выбором действия и прерыванием
// навыка по-прежнему управляют TacticalArbiter и TacticalSystem.

import type { NavWorldView, SafetyInvariants, Vec3Like } from '../nav/types'
import type { Vec3i } from '../nav/astar'
import { isLavaOrFireAdjacent, isSafeFloor } from '../nav/safety'
import { WOOD_FOR_PLANKS } from '../campaign/wood'
import type { HandLease } from './hand-lock'
import { boxBuildCost, digDownCost, type Candidate, type TacticalEnemy, type TacticalState } from './state'

const NON_FLAT_FLOOR_RE = /_(stairs|slab|fence|fence_gate|wall|carpet|pressure_plate|trapdoor|door|bed|button)$|^soul_sand$|^farmland$|^dirt_path$|^cactus$|^campfire$|^soul_campfire$|^magma_block$/

const FLAT_BOX_INV: SafetyInvariants = {
  maxDrop: 1,
  avoidLava: true,
  avoidFire: true,
  checkFallingCeiling: false,
  pickReserve: 0,
  requireLOS: true
}

// Параметры тех же исполнителей, что и у симулятора и TacticalSystem.
export const FLEE_SAFE_DISTANCE = 17
export const FLEE_TIMEOUT_MS = 12000
export const MEAL_MS = 32 * 50
export const SHIELD_MS = 5 * 50
export const SPRINT_BPS = 5.6
export const WALK_BPS = 4.3

// Время до регенерации при готовке из рюкзака. Если сырые порции уже
// восстанавливают реген, либо срочно нужен спринт, выгоднее есть сейчас.
export function cookForRegenMs(items: ReadonlyArray<{ name: string; count: number }>,
  foods: Record<string, { foodPoints: number }>, food: number): number | undefined {
  if (food <= 6 || food >= 18) return
  let stone = 0, boards = 0, fuel = 0, table = false, furnace = false, raw = food, cooked = food, portions = 0
  for (const { name, count } of items) {
    if (!(count > 0)) continue
    if (name === 'crafting_table') table = true
    else if (name === 'furnace') furnace = true
    else if (/^(cobblestone|cobbled_deepslate|blackstone)$/.test(name)) stone += count
    else if (/^(coal|charcoal)$/.test(name)) fuel += 8 * count
    else if (name === 'lava_bucket') fuel += 100 * count
    else if (WOOD_FOR_PLANKS.test(name) && !/crimson|warped/.test(name)) boards += count * 4
    else if (/^(?!crimson_|warped_).*_planks$/.test(name)) boards += count
    else if (foods[name]) {
      const points = foods[name === 'potato' ? 'baked_potato' : 'cooked_' + name]?.foodPoints
      if (!points) return // Готовая еда уже доступна.
      raw += count * foods[name].foodPoints
      if (raw >= 18) return
      const batch = Math.min(count, Math.max(0, Math.ceil((18 - cooked) / points)))
      cooked += batch * points
      portions += batch
    }
  }
  if (cooked < 18 || !furnace && stone < 8) return
  if (!furnace && !table) boards -= 4
  if (boards < 0 || fuel + boards * 1.5 < portions) return
  return portions * (200 * 50 + MEAL_MS) // обычная печь, 200 тиков на порцию
}

/**
 * Finds all `fire` / `soul_fire` blocks touching the bot's 3x3x3 neighborhood (dy=-1..+1)
 * including hitbox corners (±0.35), ordered nearest-first for 0-tick punching without swapping hotbar items.
 */
export function findTouchingFireBlocks(world: NavWorldView, pos: Vec3Like): Vec3i[] {
  const hits: Array<{ cell: Vec3i; distSq: number }> = []
  const { x, y, z } = pos
  // Углы хитбокса уже лежат в соседних столбцах. На полублоке голова
  // дополнительно пересекает y+2, там проверяем только сам хитбокс.
  for (let cx = Math.floor(x) - 1; cx <= Math.floor(x) + 1; cx++) {
    for (let cz = Math.floor(z) - 1; cz <= Math.floor(z) + 1; cz++) {
      const inBody = Math.abs(cx + 0.5 - x) <= 0.85 && Math.abs(cz + 0.5 - z) <= 0.85
      const top = inBody ? Math.floor(y + 1.8 - 1e-6) : Math.floor(y) + 1
      for (let cy = Math.floor(y) - 1; cy <= top; cy++) {
        const name = world.blockAt(cx, cy, cz)?.name
        if (name !== 'fire' && name !== 'soul_fire') continue
        hits.push({ cell: { x: cx, y: cy, z: cz },
          distSq: (cx + 0.5 - x) ** 2 + (cy - y) ** 2 + (cz + 0.5 - z) ** 2 })
      }
    }
  }
  hits.sort((a, b) => a.distSq - b.distSq)
  return hits.map(h => h.cell)
}

export function isFlatBoxSpot(world: NavWorldView, cell: Vec3i): boolean {
  const floor = world.blockAt(cell.x, cell.y - 1, cell.z)
  return !!floor && !NON_FLAT_FLOOR_RE.test(floor.name) &&
    isSafeFloor(world, cell, FLAT_BOX_INV) && !isLavaOrFireAdjacent(world, cell)
}

/** Геометрия площадки. Достижимость и опоры стен проверяет исполнитель. */
export function findFlatBoxSpot(world: NavWorldView, origin: Vec3i, maxRadius = 3): Vec3i | null {
  const ox = Math.floor(origin.x)
  const oy = Math.floor(origin.y)
  const oz = Math.floor(origin.z)
  const rMax = Math.max(0, Math.min(4, Math.floor(maxRadius)))
  let best: Vec3i | null = null
  let bestDistSq = Infinity

  for (let dx = -rMax; dx <= rMax; dx++) {
    for (let dz = -rMax; dz <= rMax; dz++) {
      if (Math.hypot(dx, dz) > rMax + 0.01) continue
      for (const dy of [0, 1, -1]) {
        const cx = ox + dx
        const cy = oy + dy
        const cz = oz + dz
        const cand: Vec3i = { x: cx, y: cy, z: cz }
        if (!isFlatBoxSpot(world, cand)) continue
        const dSq = dx * dx + dy * dy * 2 + dz * dz
        if (dSq < bestDistSq) {
          bestDistSq = dSq
          best = cand
        }
      }
    }
  }
  return best
}

// Для столба берём верхнюю оценку потерь до последней установки.
// Без данных об ударе или его периоде сохраняем исходную оценку действия.
export function constructionLoss(shelter: TacticalState['shelter'], ms: number, attacks: Parameters<typeof digDownCost>[0]): number | undefined {
  if (shelter === 'BlockOff') return boxBuildCost(attacks, ms)
  return shelter === 'PillarUp' && attacks.length && attacks.every(a => Number.isFinite(a.hit) && (a.everyMs ?? 0) > 0)
    ? digDownCost(attacks, ms) : undefined
}

type Exposure = NonNullable<Candidate['exposure']>
type Attack = Pick<TacticalEnemy, 'kind' | 'distance'> & NonNullable<TacticalEnemy['attack']> & { hit: number }

// Первый удар возможен сразу при входе в досягаемость. Вне области
// модели (в т. ч. PvP, взрывы) оставляем базовую оценку действий.
function attacksOf(enemies: TacticalEnemy[]): Attack[] | undefined {
  const attacks: Attack[] = []
  for (const enemy of enemies) if (enemy.threatening) {
    const { kind, distance } = enemy
    const mob = !enemy.player && (require('../assess') as typeof import('../assess')).MOBS[kind]
    if (!mob || mob.blast) return
    const hit = enemy.hit ?? mob.dmg
    const { range, everyMs, chaseBps } = enemy.attack ?? {
      range: mob.ranged ? (require('../flee') as typeof import('../flee')).DOCTRINE[kind]?.range : 0,
      everyMs: mob.every * 1000, chaseBps: (require('../survival') as typeof import('../survival')).chaseBps(kind)
    }
    if (range === undefined || !Number.isFinite(hit) || !(everyMs > 0) || !(chaseBps > 0)) return
    attacks.push({ kind, distance, hit, everyMs, range, chaseBps })
  }
  return attacks
}

const stationaryHits = (attacks: Attack[]) => attacks.map(a => ({ ...a, distance: a.range ? 0 : a.distance }))

// Длительность выбирает тот, кто знает геометрию и скорость исполнителя.
// Стенд и Minecraft используют один и тот же расчёт потерь до готовности.
export function shelterCost(shelter: TacticalState['shelter'], ms: number | undefined, enemies: TacticalEnemy[]) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return {}
  const threats = attacksOf(enemies)
  if (!threats) return {}
  const attacks = stationaryHits(threats)
  return shelter === 'DigDown'
    ? { shelterMs: ms, digDownCostHp: digDownCost(attacks, ms) }
    : { shelterMs: ms, buildCostHp: constructionLoss(shelter, ms, attacks) }
}

// Если ещё идёт та же постройка, цена входа за весь интервал уже не
// соответствует выбору «продолжить». При просрочке доверяем свежему
// замеру площадки, а не предположению, что защита уже готова.
export function remainingShelter(state: TacticalState, current: Candidate | null): TacticalState {
  if (!current || current.id !== state.shelter) return state
  if (!current.exposure || state.shelterMs === undefined) {
    return state.buildCostHp === undefined ? state : { ...state, buildCostHp: undefined }
  }
  const ms = current.exposure.readyAt - state.at
  return ms > 0 && ms < state.shelterMs ? { ...state, ...shelterCost(state.shelter, ms, state.enemies) } : state
}

function exposure(state: TacticalState, ms: number, hits: number): Exposure {
  const burn = state.burning && !state.fireResistance ? Math.ceil(ms / 1000) : 0
  return { ms, lossHp: hits + burn, readyAt: state.at + ms }
}

// Прямой отход до дистанции smartFlee. Ходячий противник может ударить
// только пока достаёт. Стрелок теряет линию огня не позднее выхода за
// дальность выстрела на прямой. Поворот за угол заранее не гарантирован.
function retreat(state: TacticalState, attacks: Attack[]): Exposure | undefined {
  if (!attacks.length || !state.escapeRoute || state.burning && state.water || state.hotFloor ||
      state.inCloud || state.inWater || state.inWeb || state.blast || state.polarBear) return
  const speed = state.food > 6 ? SPRINT_BPS : WALK_BPS
  let ms = 0, hits = 0
  for (const a of attacks) {
    if (a.kind === 'enderman') return // телепорт не описывается скоростью погони
    const separation = a.range ? speed : speed - a.chaseBps
    const until = (distance: number) => a.distance >= distance ? 0 : separation <= 0 ? Infinity :
      Math.ceil(1000 * (distance - a.distance) / separation)
    const time = until(Math.max(FLEE_SAFE_DISTANCE, a.range))
    if (time > FLEE_TIMEOUT_MS) return // нет прогноза успешного отрыва до дедлайна
    ms = Math.max(ms, time)
    const exposedMs = a.range ? until(a.range) : a.distance <= 1.5 ? Math.max(50, until(1.5)) : 0
    hits += a.hit * Math.ceil(exposedMs / a.everyMs)
  }
  return exposure(state, ms, hits)
}

export function remainingMealMs(now: number, lease?: HandLease | null): number {
  return Math.max(0, MEAL_MS - (lease?.kind === 'consume' ? Math.max(0, now - lease.acquiredAt) : 0))
}

/** Прогноз только для доступных исполнителей. Нет данных — не считаем потерю нулевой.
 * Время до защиты пересчитывается от текущей позиции. У начатой операции
 * с известным сроком учитываем оставшееся время, пока срок не истёк. */
export function priceRescues(state: TacticalState, choices: Candidate[], current: Candidate | null, mealMs?: number): Exposure | undefined {
  if (!choices.length && mealMs === undefined) return
  if (state.lava || state.lavaAhead || state.lavaEscapePending || state.explosion || state.dangerousFall || state.emergencyController ||
      state.embedded || state.drowning || state.waterEmergency || state.criticalAir || state.polarBear) return
  const attacks = attacksOf(state.enemies)
  if (!attacks) return
  const stationary = stationaryHits(attacks)
  const exposed = (ms: number) => exposure(state, ms, state.cover ? 0 : digDownCost(stationary, ms))
  const meal = mealMs === undefined ? undefined : exposed(mealMs)
  let run: Exposure | undefined
  for (const c of choices) {
    const remaining = (ms: number) => current?.id === c.id && current.exposure && current.exposure.readyAt > state.at
      ? Math.min(ms, current.exposure.readyAt - state.at) : ms
    switch (c.id) {
      case 'Flee': case 'CreateDistance':
        run ??= retreat(state, attacks)
        if (run) c.exposure = run
        break
      case 'Eat':
        c.exposure = meal ?? exposed(remaining(MEAL_MS))
        break
      case 'Heal': case 'Hide':
        if (state.cover) c.exposure = c.id === 'Heal' && state.food < 18 ? meal ?? exposed(remaining(MEAL_MS)) : exposure(state, 0, 0)
        break
      case 'Shield':
        c.exposure = exposed(remaining(SHIELD_MS))
        break
      case 'BlockOff': case 'DigDown': case 'PillarUp': {
        if (state.shelter !== c.id || state.shelterMs === undefined || !Number.isFinite(state.shelterMs) ||
            c.id === 'PillarUp' && state.netherHide) break
        const loss = c.id === 'DigDown' ? state.digDownCostHp : state.buildCostHp
        if (loss !== undefined) c.exposure = exposure(state, state.shelterMs, loss)
        break
      }
    }
  }
  // Доступность проверена графом. Строительство и сближение уже оплачены
  // в state.candidates. Остальные получают ту же относительную цену, что и
  // сближение под обстрелом. Общий неизбежный удар не различает варианты.
  const best = Math.min(...choices.map(c => c.exposure?.lossHp ?? Infinity))
  for (const c of choices) if (c.exposure && c.exposure.lossHp > best) {
    if (c.id !== 'BlockOff' && c.id !== 'DigDown' && c.id !== 'PillarUp') {
      c.score = c.score * state.health / (state.health + c.exposure.lossHp - best)
    }
  }
  // Прицельный заряд уже наблюдается. Удар в ответ и незаконченная
  // постройка оставляют тело открытым. Учитываем только ту часть цены,
  // которую ещё не отразил расчёт стройки. Готовую стену щит не заменяет.
  const hit = state.owGuard?.preventableHp
  const block = hit && choices.find(c => c.id === 'Shield')?.exposure
  if (hit && block && !state.cover) for (const c of choices) {
    if (!/^(Fight|LastStand|BlockOff|DigDown|PillarUp|Hide)$/.test(c.id)) continue
    if (c.exposure && c.exposure.ms <= block.ms) continue
    const loss = Math.max(0, hit - (c.exposure?.lossHp ?? 0))
    c.score *= state.health / (state.health + loss)
  }
  choices.sort((a, b) => b.score - a.score || (a.exposure && b.exposure ? a.exposure.lossHp - b.exposure.lossHp : 0))
  return meal
}

import type { Vec3Like } from './types'

type Visit = { at: Vec3Like; exits: Map<Visit, boolean> }
type Target = { x: number; y?: number; z: number }

const capacity = 4096 // Как у сохранённого netherFootsteps.
const cell = (p: Vec3Like) => ({ x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) })
const key = (p: Vec3Like) => `${p.x},${p.y},${p.z}`

// На неполной опоре (песок душ, плита) фактическая высота ног дробная.
// Целочисленная сетка шага, запись следа и проверка прибытия должны совпадать.
export function navFeet ({ entity }: { readonly entity: { readonly position: Vec3Like; readonly onGround?: boolean } }): Vec3Like {
  const { x, y, z } = entity.position
  return { x: Math.floor(x), y: entity.onGround ? Math.round(y) : Math.floor(y), z: Math.floor(z) }
}

/**
 * Граф собственных приземлений за одну жизнь в одном мире. Обратный
 * переход — гипотеза для локального Nav. Даже знакомая клетка требует
 * проверки опоры, видимости и доступного способа движения.
 */
export class NavTrail {
  private readonly cells = new Map<string, Visit>()
  private last?: Visit

  constructor (points: readonly Vec3Like[] = []) {
    for (const point of points) this.record(point)
  }

  get size () { return this.cells.size }
  disconnect () { this.last = undefined }
  clear () { this.disconnect(); this.cells.clear() }

  record (point: Vec3Like): void {
    const at = cell(point)
    if (![at.x, at.y, at.z].every(Number.isFinite)) return this.disconnect()
    const id = key(at)
    const previous = this.last
    let next = this.cells.get(id)
    if (next && next === previous) return
    if (next) this.cells.delete(id) // Только что посещённую клетку вытесняем последней.
    else next = { at, exits: new Map() }
    this.cells.set(id, next)
    this.last = next

    if (previous) {
      // Для живой телепортации есть disconnect. В журнале без событий
      // ограничиваем разрыв между приземлениями, не дорисовывая путь в воздухе.
      const p = previous.at
      if (Math.hypot(at.x - p.x, at.z - p.z) <= 5 && Math.abs(at.y - p.y) <= 5) {
        previous.exits.set(next, true)
        if (!next.exits.has(previous)) next.exits.set(previous, true)
      }
    }
    if (this.cells.size > capacity) {
      const [old, visit] = this.cells.entries().next().value!
      for (const neighbor of visit.exits.keys()) neighbor.exits.delete(visit)
      this.cells.delete(old)
    }
  }

  /** Неудача одного направления не отменяет обратное. Снимаем её реальным проходом. */
  blocked (from: Vec3Like, to: Vec3Like): void {
    const a = this.cells.get(key(cell(from))), b = this.cells.get(key(cell(to)))
    if (a && b && a.exits.has(b)) a.exits.set(b, false)
  }

  /** Кратчайшая цепочка по числу пройденных переходов, без стартовой клетки. */
  plan (from: Vec3Like, target: Target, range = 1): Vec3Like[] {
    const start = this.cells.get(key(cell(from)))
    if (!start) return []
    const x = Math.floor(target.x), z = Math.floor(target.z)
    const y = target.y == null ? undefined : Math.floor(target.y)
    // Обход в ширину. Map задаёт очередь в порядке добавления, заодно
    // сохраняет предков и удаляет петли без потери запасных ответвлений.
    const parent = new Map<Visit, Visit>([[start, start]])
    for (const visit of parent.keys()) {
      const p = visit.at
      if (Math.hypot(p.x - x, p.z - z) <= range && (y === undefined || Math.abs(p.y - y) <= range)) {
        const path: Vec3Like[] = []
        for (let v = visit; v !== start; v = parent.get(v)!) path.push({ ...v.at })
        return path.reverse()
      }
      for (const [next, open] of visit.exits) {
        if (open && !parent.has(next)) parent.set(next, visit)
      }
    }
    return []
  }
}

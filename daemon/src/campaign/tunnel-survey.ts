// Разведка оплачивает уже пройденные метры повторно, но не открывает там
// новый участок. Проход к известной цели или на звук оценивается отдельно.
import type { Position as Point } from '../core/world-state'
const axes: Record<string, [number, number]> = {
  north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0]
}
const compass = Object.keys(axes)
const key = (p: Point, dx = 0, dz = 0) => `${Math.floor(p.x) + dx},${Math.floor(p.y)},${Math.floor(p.z) + dz}`

export class TunnelSurvey {
  private readonly walked = new Set<string>()
  private lastLeg?: { from: Point; end: string; start: number }

  // Только фактический прямой отрезок на той же высоте. Запрошенная длина,
  // сколотые блоки и сообщения о скрытой жидкости ничего не говорят о проходе.
  record(from: Point, to: Point | null, direction: string, start?: number): void {
    this.lastLeg = undefined
    if (!to || !axes[direction] || Math.floor(from.y) !== Math.floor(to.y)) return
    const [dx, dz] = axes[direction]
    const x = Math.floor(to.x) - Math.floor(from.x), z = Math.floor(to.z) - Math.floor(from.z)
    const steps = dx * x + dz * z
    if (!Number.isFinite(steps) || steps <= 0 || dx * steps !== x || dz * steps !== z) return
    for (let i = 0; i <= steps; i++) this.walked.add(key(from, i * dx, i * dz))
    if (start !== undefined) this.lastLeg = { from, end: key(to), start }
  }

  // Даже если лимит навыка истёк посреди проходки, следующий обзор может
  // показать, что на реальном отрезке было видно боковое окно к лаве.
  takeLastLeg(at: Point | null) {
    const leg = this.lastLeg
    this.lastLeg = undefined
    return at && leg?.end === key(at) ? leg : null
  }

  // В уже вскрытом ходе остаётся цена ходьбы (та же скорость, что в deepLavaPrice).
  retraceSeconds(from: Point, direction: string, length: number): number {
    if (!axes[direction]) return 0
    const [dx, dz] = axes[direction]
    let seen = 0
    for (let i = 1; i <= length; i++) if (this.walked.has(key(from, i * dx, i * dz))) seen++
    return seen / 2.5
  }

  heading(from: Point, preferred: string, length: number): string {
    let best = preferred, cost = this.retraceSeconds(from, best, length)
    for (let i = 1; cost && i < compass.length; i++) {
      const dir = compass[(compass.indexOf(preferred) + i) % compass.length]
      const alternative = this.retraceSeconds(from, dir, length)
      if (alternative < cost) { best = dir; cost = alternative }
    }
    return best
  }
}

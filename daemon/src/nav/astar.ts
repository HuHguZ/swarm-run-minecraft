// NeuroDown 2.0 Stage 1.1 — Mini-Baritone 3D Weighted A* Planner (strict TypeScript / tsconfig.core.json).
// Zero dependency on mineflayer-pathfinder; enforces daemon/src/nav/safety.ts invariants on every transition.

import type { NavGoal, NavPlan, NavProfile, NavStep, NavStepKind, NavWorldView, Vec3Like } from './types'
import {
  canStepTransition,
  hasFallingCeiling,
  isPassable,
  isSolidSupport,
  isWater
} from './safety'

export type Vec3i = Vec3Like

export interface PlanOptions {
  readonly maxNodes?: number
  readonly maxMs?: number
  readonly weight?: number
  readonly blocks?: number
  readonly pickSwings?: number
  /** Лучшая реально достигнутая оценка пути до цели. */
  readonly bestDistance?: number
  /** Уже пройденные клетки годятся для транзита, но не как новые точки обзора. */
  readonly visited?: ReadonlySet<string>
  /** Перед установкой ступени под ней была видна пустота. */
  readonly overhangs?: ReadonlySet<string>
}

interface SearchNode {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly key: string
  readonly g: number
  readonly h: number
  readonly f: number
  readonly blocksLeft: number
  readonly pickLeft: number
  readonly parent: SearchNode | null
  readonly step: NavStep | null
}

class MinHeap<T> {
  private readonly items: T[] = []
  constructor(private readonly cmp: (a: T, b: T) => number) {}

  get size(): number { return this.items.length }

  push(item: T): void {
    this.items.push(item)
    let i = this.items.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.cmp(this.items[i], this.items[p]) >= 0) break
      const tmp = this.items[i]
      this.items[i] = this.items[p]
      this.items[p] = tmp
      i = p
    }
  }

  pop(): T | undefined {
    const n = this.items.length
    if (n === 0) return undefined
    const top = this.items[0]
    const last = this.items.pop()!
    if (n > 1) {
      this.items[0] = last
      let i = 0
      const half = (n - 1) >> 1
      while (i < half) {
        let best = (i << 1) + 1
        const right = best + 1
        if (right < n - 1 && this.cmp(this.items[right], this.items[best]) < 0) best = right
        if (this.cmp(this.items[i], this.items[best]) <= 0) break
        const tmp = this.items[i]
        this.items[i] = this.items[best]
        this.items[best] = tmp
        i = best
      }
    }
    return top
  }
}

const CARDINAL_4: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [-1, 0], [0, 1], [0, -1]
]

const DIAGONAL_4: ReadonlyArray<readonly [number, number]> = [
  [1, 1], [1, -1], [-1, 1], [-1, -1]
]

// Один шаг A* равен блоку ходьбы без спринта (та же модель, что hopgoto).
export const WALK_BPS = 4.317

// В единицах шага по горизонтали. Теми же ценами пользуется оценка
// обратного пути по собственным приземлениям.
export const verticalCost = { stepUp: 1.5, pillar: 4, descend: (height: number) => 1.2 + 0.5 * height }
export const placeCost = 2.5

function nodeKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`
}

export function heuristic(x: number, y: number, z: number, goal: NavGoal): number {
  const gx = goal.x ?? x
  const gy = goal.y ?? y
  const gz = goal.z ?? z
  const radius = Math.max(0, goal.radius)
  if (goal.kind === 'explore') {
    // Нижняя граница пути из объединения уже осмотренных кругов.
    // Ищем доступное новое место в любом направлении за один поиск.
    let d2 = (x - gx) ** 2 + (z - gz) ** 2
    for (const p of goal.views ?? []) d2 = Math.min(d2, (x - p.x) ** 2 + (y - p.y) ** 2 + (z - p.z) ** 2)
    return Math.max(0, radius - Math.sqrt(d2))
  }
  if (goal.kind === 'sphere') return Math.max(0, Math.hypot(x - gx, y - gy, z - gz) - radius)
  const dy = Math.max(0, Math.abs(y - gy) - radius)
  if (goal.kind === 'y') return dy
  if (goal.kind === 'surface') return goal.y !== undefined ? Math.max(0, goal.y - y) : 1
  // Прибытие в near проверяется отдельно по кругу XZ и высоте. Внутри
  // круга шаг к оси уже не приближает к цели, если нужен только подъём.
  const box = goal.kind === 'block'
  const dx = Math.max(0, Math.abs(x - gx) - (box ? radius : 0))
  const dz = Math.max(0, Math.abs(z - gz) - (box ? radius : 0))
  const horiz = box ? Math.max(dx, dz) + 0.414 * Math.min(dx, dz) : Math.max(0, Math.hypot(dx, dz) - radius)
  return horiz + (box || (goal.kind === 'near' && goal.matchY) ? dy : 0)
}

// Указанная высота меняет условие прибытия, но не правила разведки и расхода блоков.
export function isTravelGoal(goal: NavGoal): boolean {
  return goal.kind === 'xz' || goal.kind === 'near' || goal.kind === 'sphere' || goal.kind === 'explore'
}

export function goalReached(world: NavWorldView, x: number, y: number, z: number, goal: NavGoal): boolean {
  const r = Math.max(0, goal.radius)
  if (goal.kind === 'y') {
    return goal.y !== undefined && Math.abs(y - goal.y) <= r
  }
  if (goal.kind === 'surface') {
    const feet = world.blockAt(x, y, z)
    const head = world.blockAt(x, y + 1, z)
    const dry = isPassable(feet) && isPassable(head) && !isWater(feet) && !isWater(head)
    return dry && (goal.y === undefined || y >= goal.y)
  }
  return heuristic(x, y, z, goal) === 0
}

function reconstructSteps(node: SearchNode): NavStep[] {
  const steps: NavStep[] = []
  let cur: SearchNode | null = node
  while (cur && cur.step) {
    steps.push(cur.step)
    cur = cur.parent
  }
  steps.reverse()
  return steps
}

function pushNeighbor(
  world: NavWorldView,
  cur: SearchNode,
  nx: number,
  ny: number,
  nz: number,
  kind: NavStepKind,
  baseCost: number,
  placeList: readonly Vec3i[],
  digList: readonly Vec3i[],
  profile: NavProfile,
  goal: NavGoal,
  weight: number,
  bestG: Map<string, number>,
  open: MinHeap<SearchNode>
): void {
  const blocksCost = placeList.length
  if (blocksCost > cur.blocksLeft) return

  const from: Vec3i = { x: cur.x, y: cur.y, z: cur.z }
  const to: Vec3i = { x: nx, y: ny, z: nz }
  const check = canStepTransition(world, from, to, kind, profile.safety, cur.pickLeft, profile.allowHandDig)
  if (!check.ok) return

  // Enforce falling ceiling on pillar as well (not only tunnel/stairs).
  if (kind === 'pillar' && profile.safety.checkFallingCeiling && hasFallingCeiling(world, to)) return

  const pickCost = check.handDigMs ? 0 : check.digCount
  const nextPick = cur.pickLeft - pickCost
  // Сколько пути приходится на единицу доступного запаса. Проверка
  // перехода уже исключила расход сверх остатка или неприкосновенного резерва.
  const remaining = isTravelGoal(goal) ? cur.h : 0
  const blocksPrice = blocksCost ? blocksCost * Math.max(0, remaining / cur.blocksLeft - 1) : 0
  const digTime = check.handDigMs ? check.handDigMs * WALK_BPS / 1000 : 1.5 * pickCost
  const swingsPrice = pickCost ? pickCost * Math.max(0, remaining / (cur.pickLeft - profile.safety.pickReserve) - 1) : 0
  const stepCost = baseCost + digTime + blocksPrice + swingsPrice + (profile.stepCost?.(world, to, from) ?? 0)
  if (!Number.isFinite(stepCost)) return
  const g = cur.g + stepCost
  const key = nodeKey(nx, ny, nz)
  const prevG = bestG.get(key)
  if (prevG !== undefined && g >= prevG) return

  bestG.set(key, g)
  const h = heuristic(nx, ny, nz, goal)
  const step: NavStep = { kind, from, to, cost: stepCost, dig: digList, place: placeList }
  open.push({
    x: nx,
    y: ny,
    z: nz,
    key,
    g,
    h,
    f: g + weight * h,
    blocksLeft: cur.blocksLeft - blocksCost,
    pickLeft: nextPick,
    parent: cur,
    step: check.handDigMs ? { ...step, handDigMs: check.handDigMs } : step
  })
}

/**
 * Pure 3D weighted A* planner built on Mini-Baritone safety invariants (`daemon/src/nav/safety.ts`).
 * Strictly bounded by `maxNodes` and `maxMs`; returns the closest partial plan if budget runs out.
 */
export function planPath(
  world: NavWorldView,
  start: Vec3i,
  goal: NavGoal,
  profile: NavProfile,
  opts: PlanOptions = {}
): NavPlan {
  const sx = Math.floor(start.x)
  const sy = Math.floor(start.y)
  const sz = Math.floor(start.z)
  const maxNodes = Math.max(1, Math.floor(opts.maxNodes ?? profile.maxNodes))
  const maxMs = Math.max(1, opts.maxMs ?? profile.timeoutMs)
  const weight = Math.max(1, opts.weight ?? 1.25)
  const startBlocks = Math.max(0, Math.floor(opts.blocks ?? (profile.allowPlace ? 64 : 0)))
  const startPick = opts.pickSwings !== undefined ? Math.max(0, Math.floor(opts.pickSwings)) : Infinity

  if (goalReached(world, sx, sy, sz, goal)) {
    return { ok: true, goal, steps: [], totalCost: 0, expanded: 0 }
  }

  const startedAt = Date.now()
  world = world.snapshot?.() ?? world
  const open = new MinHeap<SearchNode>((a, b) => (a.f - b.f) || (a.h - b.h))
  const bestG = new Map<string, number>()
  const closed = new Set<string>()

  const startH = heuristic(sx, sy, sz, goal)
  // Серия поисков — один маршрут. После бокового осмотра не считаем
  // достижением возврат на прежнюю дистанцию с другого края тупика.
  const progressH = Math.min(startH, opts.bestDistance ?? startH)
  const root: SearchNode = {
    x: sx, y: sy, z: sz,
    key: nodeKey(sx, sy, sz),
    g: 0, h: startH, f: weight * startH,
    blocksLeft: startBlocks,
    pickLeft: startPick,
    parent: null,
    step: null
  }
  bestG.set(root.key, 0)
  open.push(root)

  let bestPartial: SearchNode = root
  let lowerView: SearchNode | undefined
  let sideView: SearchNode | undefined
  const targetY = (goal.kind === 'near' && goal.matchY) || goal.kind === 'sphere' ? goal.y : undefined
  const canLower = profile.allowBridgeDown && targetY !== undefined && targetY < sy &&
    profile.safety.maxDrop > 0 && heuristic(sx, sy - 1, sz, goal) < startH
  const verticalGain = (cur: SearchNode) => targetY !== undefined && Math.abs(cur.y - targetY) < Math.abs(sy - targetY)
  const closer = (cur: SearchNode) => cur.h < progressH || (cur.h === progressH && verticalGain(cur))
  const betterProgress = (cur: SearchNode) => {
    if (bestPartial === root) return true
    // У одинаково дорогих маршрутов видимое место приземления надёжнее
    // очередной закрытой грани на той же высоте.
    if (cur.g === bestPartial.g && cur.h === bestPartial.h) return bestPartial.step?.kind === 'reveal' && cur.step?.kind !== 'reveal'
    // Вручную цена одного блока породы выше цены шага. Сравниваем
    // расход на единицу сближения: вскрыть стену понизу дешевле, чем
    // сделать ступень, но при этом теряются и высота, и сама опора.
    if (cur.step?.handDigMs && bestPartial.step?.handDigMs && cur.h < progressH && bestPartial.h < progressH) {
      return cur.g * (progressH - bestPartial.h) < bestPartial.g * (progressH - cur.h)
    }
    return cur.f < bestPartial.f || (cur.f === bestPartial.f && cur.h < bestPartial.h)
  }
  let frontier: SearchNode | undefined
  let expanded = 0
  let timedOut = false
  const maxDrop = Math.max(0, Math.floor(profile.safety.maxDrop))

  while (open.size > 0 && expanded < maxNodes) {
    if ((expanded & 63) === 0 && expanded > 0 && Date.now() - startedAt >= maxMs) {
      timedOut = true
      break
    }
    const cur = open.pop()!
    if (closed.has(cur.key)) continue
    // У боковой ступени видна пустая клетка назначения. Прислонить её
    // к стене можно только после взгляда с края. Дальнейший путь считаем
    // с новой реальной опоры, не разворачивая в воздухе цепочку ступеней.
    if (cur.step?.kind === 'bridge' && cur.step.to.y < cur.step.from.y) {
      if (!closer(cur) && cur.h >= startH) continue
      if (betterProgress(cur)) bestPartial = cur
      break
    }
    // У закрытой стены неизвестна опора. Не разворачиваем A* за ней и не
    // засчитываем достижение цели, пока не осмотрим клетку после копки.
    if (cur.step?.kind === 'reveal') {
      if (!closer(cur)) {
        // Если цель внизу под нами, для спуска первым делом нужна
        // соседняя клетка. Сначала ищем готовый спуск, затем вскрываем
        // видимую стенку, только чтобы осмотреть соседний пол.
        if (targetY !== undefined && targetY < sy && maxDrop > 0 && cur.y === sy && cur.step.from.y === sy &&
            (heuristic(cur.x, sy - 1, cur.z, goal) <= progressH || canLower && cur.parent === root) &&
            (!lowerView || cur.f < lowerView.f)) lowerView = cur
        if (canLower && cur.parent === root && cur.y === sy - 1 &&
            (!lowerView || cur.f < lowerView.f)) lowerView = cur
        // С навесной ступени видимая стенка даёт путь к следующей
        // опоре. Не разворачиваем оставшуюся очередь мостов в воздухе.
        if (lowerView === cur && cur.parent === root && opts.overhangs?.has(root.key) && bestPartial === root) {
          bestPartial = cur
          break
        }
        // Перед защищённой гранью прямой ход бывает невозможен. Цена
        // обхода — вскрытие видимой боковой стенки. За ней должен быть
        // ещё не осмотренный поворот в сторону цели, иначе обзор бесполезен.
        if (targetY !== undefined && cur.y === sy && cur.step.from.y === sy && !opts.visited?.has(cur.key) &&
            (!sideView || cur.f < sideView.f) && CARDINAL_4.some(([dx, dz]) => {
              const x = cur.x + dx, z = cur.z + dz
              return heuristic(x, sy, z, goal) < progressH &&
                (!world.blockAt(x, sy, z) || !world.blockAt(x, sy + 1, z))
            })) sideView = cur
        continue
      }
      // Вскрытие тоже даёт только следующий обзор. Из уже рассмотренных
      // вариантов подход к видимому проёму может обойтись дешевле.
      if (!isTravelGoal(goal) || betterProgress(cur)) bestPartial = cur
      if (cur.parent === root && cur.y < sy && opts.overhangs?.has(root.key)) break
      if (cur.step.handDigMs || cur.step.to.y !== cur.step.from.y) continue
      break
    }
    closed.add(cur.key)
    expanded++

    if (goalReached(world, cur.x, cur.y, cur.z, goal)) {
      return { ok: true, goal, steps: reconstructSteps(cur), totalCost: cur.g, expanded }
    }

    // У промежуточного отрезка должно быть место, где остановиться.
    // Не тратим последние блоки на мост в пустоту без видимого берега.
    const fresh = cur.parent && !opts.visited?.has(cur.key)
    if (isTravelGoal(goal)) {
      // Когда уже под самой целью, подъём в осмотренную свободную
      // клетку экономит вскрытие ещё одной стены. Вдали от цели всё
      // так же не заканчиваем частичный путь столбом посреди пустоты.
      const underGoal = targetY !== undefined && targetY > sy && cur.y > sy && heuristic(cur.x, targetY, cur.z, goal) === 0
      // В закрытой области точка посередине между двумя осмотрами
      // ничего не открывает. Разведке нужен новый обзор или вскрытие.
      if (goal.kind !== 'explore' && fresh && closer(cur) && cur.step?.kind !== 'bridge' && (cur.step?.kind !== 'pillar' || underGoal) &&
          betterProgress(cur)) bestPartial = cur
    } else if (cur.h < bestPartial.h || (cur.h === bestPartial.h && cur.g < bestPartial.g)) {
      bestPartial = cur
    }

    const inWaterNow = isWater(world.blockAt(cur.x, cur.y, cur.z)) || isWater(world.blockAt(cur.x, cur.y + 1, cur.z))
    const hand = profile.allowHandDig && cur.pickLeft === 0
    const canDig = profile.allowDig || hand

    // 1. Swim transitions (when inside or entering water and allowSwim is enabled)
    if (profile.allowSwim && inWaterNow) {
      // Ascend directly in water (surfacing)
      pushNeighbor(world, cur, cur.x, cur.y + 1, cur.z, 'swim', 1.4, [], [], profile, goal, weight, bestG, open)
      // Descend in water
      pushNeighbor(world, cur, cur.x, cur.y - 1, cur.z, 'swim', 1.8, [], [], profile, goal, weight, bestG, open)
      for (const [dx, dz] of CARDINAL_4) {
        pushNeighbor(world, cur, cur.x + dx, cur.y, cur.z + dz, 'swim', 1.6, [], [], profile, goal, weight, bestG, open)
        pushNeighbor(world, cur, cur.x + dx, cur.y + 1, cur.z + dz, 'swim', 2.0, [], [], profile, goal, weight, bestG, open)
      }
    }

    // 2. Cardinal horizontal, stepUp, descend, bridge, tunnel, and stairs transitions
    for (const [dx, dz] of CARDINAL_4) {
      const nx = cur.x + dx
      const nz = cur.z + dz
      const below = world.blockAt(nx, cur.y - 1, nz)
      const feet = world.blockAt(nx, cur.y, nz)
      const head = world.blockAt(nx, cur.y + 1, nz)

      // За углом виден только край доступной площадки. Допустим боковой
      // подход по готовому полу, но в неизвестную клетку шаг не строим.
      if (isTravelGoal(goal) && fresh && cur.blocksLeft === startBlocks && cur.pickLeft === startPick &&
          (!frontier || cur.f < frontier.f) && (!feet || !head || !below) &&
          (!feet || isPassable(feet)) && (!head || isPassable(head)) && (!below || isSolidSupport(below)) &&
          heuristic(nx, cur.y, nz, goal) < Math.min(cur.h, progressH)) frontier = cur

      // 2a. Walk (level solid floor)
      if (isSolidSupport(below) && isPassable(feet) && isPassable(head)) {
        pushNeighbor(world, cur, nx, cur.y, nz, 'walk', 1.0, [], [], profile, goal, weight, bestG, open)
      } else if (profile.allowPlace && cur.blocksLeft > 0 && isPassable(feet) && isPassable(head) && !isSolidSupport(below)) {
        // 2b. Bridge over air/lava gap
        pushNeighbor(world, cur, nx, cur.y, nz, 'bridge', 1 + placeCost, [{ x: nx, y: cur.y - 1, z: nz }], [], profile, goal, weight, bestG, open)
        // Под собственной опорой грань закрыта от глаз. Если сами
        // поставили её в воздухе, крепить следующую ступень можно
        // лишь к другой видимой грани.
        if (cur === root && canLower && isPassable(below) &&
            (!opts.overhangs?.has(root.key) || isSolidSupport(world.blockAt(nx, sy - 3, nz)) ||
             CARDINAL_4.some(([dx, dz]) => isSolidSupport(world.blockAt(nx + dx, sy - 2, nz + dz))))) {
          pushNeighbor(world, cur, nx, sy - 1, nz, 'bridge', verticalCost.descend(1) + placeCost,
            [{ x: nx, y: sy - 2, z: nz }], [], profile, goal, weight, bestG, open)
        }
      } else if (canDig && (isSolidSupport(below) || (!below && isSolidSupport(feet))) && (!isPassable(feet) || !isPassable(head))) {
        // 2c. 1x2 Tunnel through solid rock
        const digs: Vec3i[] = []
        // У самой стены верхний куб закрывает обзор нижнего после его
        // удаления. Вскрываем сверху, сохраняя обзор и опору до осмотра.
        if (!isPassable(head)) digs.push({ x: nx, y: cur.y + 1, z: nz })
        if (!isPassable(feet)) digs.push({ x: nx, y: cur.y, z: nz })
        // Если снести свою навесную ступень, для шага понадобится
        // новая. Сравниваем с выходами, где достаточно одной установки.
        const replace = !below && opts.overhangs?.has(nodeKey(nx, cur.y + 1, nz))
        pushNeighbor(world, cur, nx, cur.y, nz, below ? 'tunnel' : 'reveal', 2.5 + (replace ? placeCost : 0),
          [], digs, profile, goal, weight, bestG, open)
      }

      // 2d. StepUp (dy = +1) or ascending stairs
      const upFeet = world.blockAt(nx, cur.y + 1, nz)
      const upHead = world.blockAt(nx, cur.y + 2, nz)
      if (isSolidSupport(feet)) {
        const curTop = world.blockAt(cur.x, cur.y + 2, cur.z)
        if (isPassable(upFeet) && isPassable(upHead) && isPassable(curTop)) {
          pushNeighbor(world, cur, nx, cur.y + 1, nz, 'stepUp', verticalCost.stepUp, [], [], profile, goal, weight, bestG, open)
        } else if (canDig && !upHead && isSolidSupport(upFeet) &&
            (heuristic(cur.x, cur.y + 1, cur.z, goal) < cur.h ||
             (targetY !== undefined && heuristic(nx, cur.y + 1, nz, goal) < cur.h))) {
          // В тесном кармане верх соседней ступени скрыт. Открываем
          // видимую грань у глаз и место для прыжка, сохраняя опору.
          const upper = { x: nx, y: cur.y + 1, z: nz }
          const digs = [upper]
          if (!isPassable(curTop)) digs.push({ x: cur.x, y: cur.y + 2, z: cur.z })
          pushNeighbor(world, cur, nx, upper.y, nz, 'reveal', 3.0, [], digs, profile, goal, weight, bestG, open)
        } else if (canDig) {
          const digs: Vec3i[] = []
          if (!isPassable(curTop)) digs.push({ x: cur.x, y: cur.y + 2, z: cur.z })
          if (!isPassable(upFeet)) digs.push({ x: nx, y: cur.y + 1, z: nz })
          if (!isPassable(upHead)) digs.push({ x: nx, y: cur.y + 2, z: nz })
          pushNeighbor(world, cur, nx, cur.y + 1, nz, 'stairs', 3.0, [], digs, profile, goal, weight, bestG, open)
        }
      }

      // 2e. Descend (dy = -1..-maxDrop)
      if (maxDrop > 0 && isPassable(feet) && isPassable(head)) {
        if (canDig && isSolidSupport(below) && !opts.overhangs?.has(nodeKey(nx, cur.y, nz)) &&
            heuristic(cur.x, cur.y - 1, cur.z, goal) < cur.h) {
          // Отдельное вскрытие. Под соседним полом могут быть пустота и лава.
          const lower = { x: nx, y: cur.y - 1, z: nz }
          pushNeighbor(world, cur, nx, lower.y, nz, 'reveal', 1.7, [], [lower], profile, goal, weight, bestG, open)
        }
        for (let d = 1; d <= maxDrop; d++) {
          const ny = cur.y - d
          const landBelow = world.blockAt(nx, ny - 1, nz)
          const landFeet = world.blockAt(nx, ny, nz)
          if (!isPassable(landFeet)) break
          if (isSolidSupport(landBelow)) {
            pushNeighbor(world, cur, nx, ny, nz, 'descend', verticalCost.descend(d), [], [], profile, goal, weight, bestG, open)
            break
          }
        }
      }

      // 2f. Swim entry from dry bank into adjacent water
      if (profile.allowSwim && !inWaterNow && isWater(feet)) {
        pushNeighbor(world, cur, nx, cur.y, nz, 'swim', 2.2, [], [], profile, goal, weight, bestG, open)
      }
    }

    // 3. Diagonal walk (level floor, LOS corner-safe via canStepTransition)
    for (const [dx, dz] of DIAGONAL_4) {
      const nx = cur.x + dx
      const nz = cur.z + dz
      if (isSolidSupport(world.blockAt(nx, cur.y - 1, nz)) &&
          isPassable(world.blockAt(nx, cur.y, nz)) &&
          isPassable(world.blockAt(nx, cur.y + 1, nz))) {
        pushNeighbor(world, cur, nx, cur.y, nz, 'walk', 1.414, [], [], profile, goal, weight, bestG, open)
      }
    }

    // 4. Pillar up (dx=0, dz=0, dy=+1) — strictly rejects falling ceiling!
    if (profile.allowPlace && cur.blocksLeft > 0 && !inWaterNow) {
      pushNeighbor(world, cur, cur.x, cur.y + 1, cur.z, 'pillar', verticalCost.pillar, [{ x: cur.x, y: cur.y, z: cur.z }], [], profile, goal, weight, bestG, open)
    }
  }

  if (frontier && (bestPartial === root || frontier.f <= bestPartial.f)) {
    return { ok: false, goal, steps: reconstructSteps(frontier), totalCost: frontier.g, expanded, reason: 'frontier' }
  }
  // Сначала исчерпываем видимые варианты. Не платим за боковую
  // разведку, пока не закончился поиск готового пути.
  if (bestPartial === root && (!open.size || profile.allowBridgeDown && lowerView?.parent === root)) {
    bestPartial = lowerView ?? sideView ?? root
  }
  const partialSteps = reconstructSteps(bestPartial)
  return {
    ok: false,
    goal,
    steps: partialSteps,
    totalCost: bestPartial.g,
    expanded,
    reason: bestPartial.step?.kind === 'reveal' ? 'reveal' :
      timedOut ? 'timeout' : (expanded >= maxNodes ? 'max_nodes' : 'unreachable')
  }
}

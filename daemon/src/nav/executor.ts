// NeuroDown 2.0 Stage 1.2 — Mini-Baritone reactive step executor (strict TypeScript / tsconfig.core.json).
// Zero direct dependency on mineflayer: operates purely via injected NavDriver + NavWorldView.

import type { NavGoal, NavProfile, NavResult, NavStep, NavWorldView } from './types'
import { goalReached, heuristic, isTravelGoal, planPath, WALK_BPS, type Vec3i } from './astar'
import { canStepTransition, hasFallingCeiling, isPassable, isSafeFloor, isSolidSupport, isWater } from './safety'

export interface NavDriver {
  pos(): Vec3i
  step(step: NavStep, profile: NavProfile, deadline?: number): Promise<{ ok: boolean; reason?: string }>
  isAborted(): boolean
  onGround?(): boolean
  center?(profile: NavProfile, deadline: number): Promise<boolean>
  isBlocked?(step: NavStep): boolean
  inventory?(profile?: NavProfile): { blocks: number; pickSwings: number }
  now(): number
}

export interface ExecuteNavOptions {
  /** Бюджет повторных поисков без улучшения лучшей достигнутой позиции. */
  readonly maxReplans?: number
  readonly maxMs?: number
  readonly maxNodes?: number
  readonly weight?: number
  /** Телу уже есть что делать на месте. Проверяется между физическими шагами. */
  readonly stopIf?: () => boolean
  /** Взгляд с новой опоры или из вскрытого проёма может завершить разведку. */
  readonly afterStep?: (step: NavStep, world: NavWorldView) => boolean | Promise<boolean>
  /** Живёт в пределах одного goto, включая временную передачу управления. */
  readonly pauses?: NavPauses
}

const edge = (a: Vec3i, b: Vec3i) => `${a.x},${a.y},${a.z}>${b.x},${b.y},${b.z}`
const replanBudget = (value?: number) => Math.max(0, Math.floor(value ?? 6))

/** Учитываем только сорванный физический шаг с возвратом на ту же
 * опору. Ожидание управления до начала движения не портит маршрут. */
export class NavPauses {
  private lost?: { step: NavStep; started: number }
  private readonly delays = new Map<string, number>()
  private retries = 0

  interrupted(step: NavStep, started: number) { this.lost = { step, started } }
  progress() { this.lost = undefined; this.delays.clear(); this.retries = 0 }
  get delayed() { return this.delays.size > 0 }
  cost(from: Vec3i, to: Vec3i) { return this.delays.get(edge(from, to)) ?? 0 }

  resume(at: Vec3i, now: number, maxReplans?: number): boolean {
    if (!this.lost) return true
    const { step, started } = this.lost
    this.lost = undefined
    if (dist3(at, step.from)) {
      this.progress()
      return true
    }
    // Потраченное время выражаем в тех же шагах ходьбы, что и копку.
    // Обход выигрывает по цене, а единственный переход остаётся доступен.
    const delay = Math.max(0, now - started) * WALK_BPS / 1000
    this.delays.set(edge(at, step.to), this.cost(at, step.to) + delay)
    return ++this.retries <= replanBudget(maxReplans)
  }
}

function floorVec(p: Vec3i): Vec3i {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }
}

function stepKey(s: NavStep): string {
  return `${s.kind}:${s.from.x},${s.from.y},${s.from.z}->${s.to.x},${s.to.y},${s.to.z}`
}

function dist3(a: Vec3i, b: Vec3i): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

/**
 * Executes a Mini-Baritone navigation goal with per-step physical safety re-verification.
 * If the world changes before a step (dynamic lava, falling gravel, new wall, or driver block),
 * immediately replans without taking the unsafe step.
 */
export async function executeNav(
  world: NavWorldView,
  driver: NavDriver,
  goal: NavGoal,
  profile: NavProfile,
  opts: ExecuteNavOptions = {}
): Promise<NavResult> {
  const startPos = floorVec(driver.pos())
  const maxReplans = replanBudget(opts.maxReplans)
  const deadline = opts.maxMs !== undefined ? driver.now() + Math.max(0, opts.maxMs) : Infinity

  let stepsCompleted = 0
  let stagnant = 0
  let best = heuristic(startPos.x, startPos.y, startPos.z, goal)
  const targetY = profile.allowBridgeDown && (goal.kind === 'sphere' || goal.kind === 'near' && goal.matchY) ? goal.y : undefined
  let vertical = targetY === undefined ? 0 : Math.abs(startPos.y - targetY)
  let lastFailedKey = ''
  let sameStepFails = 0
  const visited = new Set<string>()
  const overhangs = new Set<string>()
  const blocked = new Set<string>()
  const retryProfile: NavProfile = { ...profile, stepCost: (view, to, from) =>
    blocked.has(edge(from, to)) ? Infinity : (profile.stepCost?.(view, to, from) ?? 0) + (opts.pauses?.cost(from, to) ?? 0) }

  const movedNow = (): number => dist3(startPos, floorVec(driver.pos()))
  const stopped = (): NavResult | null => {
    const reason = driver.isAborted() ? 'aborted' : driver.now() >= deadline ? 'timeout' : null
    return reason && { ok: false, status: reason, moved: movedNow(), stepsCompleted, reason }
  }
  // Координаты цели могут совпасть в прыжке или на краю ещё не построенного моста.
  const arrival = (p: Vec3i): NavResult => {
    const { x, y, z } = p
    const body = profile.allowSwim && [world.blockAt(x, y, z), world.blockAt(x, y + 1, z)]
    const swimming = body && body.every(b => isWater(b) || isPassable(b)) &&
      (body.some(isWater) || isWater(world.blockAt(x, y - 1, z)))
    const ok = swimming || (driver.onGround?.() !== false && isSafeFloor(world, p, profile.safety))
    return ok ? { ok, status: 'reached', moved: movedNow(), stepsCompleted }
      : { ok, status: 'blocked', moved: movedNow(), stepsCompleted, reason: 'unsafe_arrival' }
  }

  while (true) {
    const stop = stopped()
    if (stop) return stop
    if (!profile.allowSwim && driver.onGround?.() === false) {
      return { ok: false, status: 'blocked', reason: 'airborne', moved: movedNow(), stepsCompleted }
    }
    const now = driver.now()

    const curPos = floorVec(driver.pos())
    const key = `${curPos.x},${curPos.y},${curPos.z}`
    const firstView = isTravelGoal(goal) && !visited.has(key)
    if (firstView) visited.add(key)
    if (!profile.allowSwim && driver.onGround?.() && driver.center &&
        !isSolidSupport(world.blockAt(curPos.x, curPos.y - 1, curPos.z))) {
      // Тело ещё на кромке предыдущей опоры. План от середины пустой
      // клетки ошибочно разрешил бы следующий мост через один блок.
      if (await driver.center(profile, deadline)) {
        const p = floorVec(driver.pos())
        if (p.x !== curPos.x || p.z !== curPos.z) continue
      }
      return stopped() ?? { ok: false, status: 'blocked', reason: 'unsafe_anchor', moved: movedNow(), stepsCompleted }
    }
    const inv = driver.inventory?.(profile)
    const remainingMs = Number.isFinite(deadline) ? Math.max(1, deadline - now) : profile.timeoutMs
    const plan = planPath(world, curPos, goal, blocked.size || opts.pauses?.delayed ? retryProfile : profile, {
      maxNodes: opts.maxNodes ?? profile.maxNodes,
      maxMs: Math.min(profile.timeoutMs, remainingMs),
      weight: opts.weight,
      visited, bestDistance: best, overhangs,
      blocks: inv?.blocks,
      pickSwings: inv?.pickSwings
    })

    // У задней кромки клетки опора ступенью ниже может оказаться за
    // собственным полом. Повторяем обзор с центра один раз, не считая это шагом.
    if (firstView && ((!plan.ok && !plan.steps.length) || plan.steps[0]?.kind === 'bridge') &&
        await driver.center?.(profile, deadline)) continue
    if (plan.steps.length === 0) {
      const end = stopped()
      if (end) return end
      if (plan.ok) return arrival(curPos)
      return {
        ok: false,
        status: 'blocked',
        moved: movedNow(),
        stepsCompleted,
        reason: plan.reason === 'timeout' ? 'search_timeout' : plan.reason ?? 'unreachable'
      }
    }

    for (const step of plan.steps) {
      const before = stopped()
      if (before) return before
      if (opts.stopIf?.()) {
        return { ok: false, status: 'partial', reason: 'observed', moved: movedNow(), stepsCompleted }
      }

      // После подъёма на ступень центр тела уже в новой клетке, а край
      // хитбокса ещё под прежним потолком. Ставим столб из центра опоры.
      if (step.place.length && driver.center) {
        await driver.center(profile, deadline)
        const stop = stopped()
        if (stop) return stop
      }
      const livePos = floorVec(driver.pos())
      const liveInv = driver.inventory?.(profile)
      const pickLeft = liveInv ? liveInv.pickSwings : Infinity

      // Re-verify step safety against the LIVE world before executing!
      const drifted = livePos.x !== step.from.x || livePos.y !== step.from.y || livePos.z !== step.from.z
      const transition = drifted
        ? { ok: false, reason: 'drifted', drop: 0, digCount: 0 }
        : canStepTransition(world, livePos, step.to, step.kind, profile.safety, pickLeft, profile.allowHandDig)
      const pillarGravel = step.kind === 'pillar' && profile.safety.checkFallingCeiling && hasFallingCeiling(world, step.to)
      const driverBlocked = !!driver.isBlocked?.(step)

      if (!transition.ok || transition.handDigMs !== step.handDigMs || pillarGravel || driverBlocked ||
          (liveInv && step.place.length > liveInv.blocks)) break
      if (step.handDigMs && driver.now() + step.handDigMs >= deadline) {
        return { ok: false, status: 'timeout', moved: movedNow(), stepsCompleted, reason: 'dig_budget' }
      }

      const stepStarted = driver.now()
      // Наблюдение с предыдущего края действует только в этом движении.
      // Память воздуха не разрешает ни шага, ни копки без живого луча.
      const gap = profile.allowBridgeDown && step.kind === 'bridge' &&
        isPassable(world.blockAt(step.to.x, step.to.y - 2, step.to.z))
      const res = await driver.step(step, profile, deadline)
      const after = stopped()
      if (after) {
        if (after.status === 'aborted' && !res.ok) opts.pauses?.interrupted(step, stepStarted)
        return after
      }

      if (!res.ok) {
        const { x, y, z } = floorVec(driver.pos())
        if (res.reason === 'hand_locked' || res.reason === 'interrupted' || res.reason === 'pick_reserve' ||
            res.reason === 'lava_exposed' || res.reason === 'lava_sealed' || res.reason === 'lava_inflow' ||
            res.reason === 'dig_unconfirmed' || res.reason === 'unsafe_hand_dig' || (step.kind === 'bridge' && res.reason !== 'bridge_face') ||
            goalReached(world, x, y, z, goal)) {
          return { ok: false, status: 'blocked', moved: movedNow(), stepsCompleted, reason: res.reason ?? 'step_failed' }
        }
        // Тело упёрлось в грань на весь срок шага. Ищем другой заход к
        // тому же блоку. Запрет живёт только до конца текущего движения.
        if ((res.reason === 'step_timeout' || res.reason === 'bridge_face') &&
            x === step.from.x && y === step.from.y && z === step.from.z) {
          blocked.add(edge(step.from, step.to))
        }
        const key = stepKey(step)
        if (key === lastFailedKey) sameStepFails++
        else { lastFailedKey = key; sameStepFails = 1 }
        if (sameStepFails >= 2) {
          return {
            ok: false,
            status: 'blocked',
            moved: movedNow(),
            stepsCompleted,
            reason: 'stuck'
          }
        }
        break
      }

      // Успех драйвера без фактического перехода не оплачивает шаг. При
      // вскрытии стены исполнитель намеренно остаётся на прежней опоре.
      if (step.kind !== 'reveal' && step.kind !== 'swim') {
        const p = floorVec(driver.pos())
        if (p.x !== step.to.x || p.y !== step.to.y || p.z !== step.to.z) break
      }
      if (isTravelGoal(goal)) visited.add(`${livePos.x},${livePos.y},${livePos.z}`)
      if (gap) overhangs.add(`${step.to.x},${step.to.y},${step.to.z}`)
      opts.pauses?.progress()
      stepsCompleted++
      if (opts.afterStep && await opts.afterStep(step, world)) {
        return stopped() ?? { ok: false, status: 'partial', reason: 'observed', moved: movedNow(), stepsCompleted }
      }
      lastFailedKey = ''
      sameStepFails = 0
    }

    // Частичный план до границы видимости — нормальный ход. Считаем
    // фактическое приближение, чтобы A ↔ B и ложное ok не обнуляли лимит.
    const { x, y, z } = floorVec(driver.pos())
    if (goalReached(world, x, y, z, goal)) return arrival({ x, y, z })
    const distance = heuristic(x, y, z, goal)
    // На каждой ступени вниз иногда приходится вернуться на ось
    // столба. Зацикливание на той же высоте прогрессом не считается.
    const height = targetY === undefined ? 0 : Math.abs(y - targetY)
    if (distance < best || height < vertical) {
      best = Math.min(best, distance)
      vertical = Math.min(vertical, height)
      stagnant = 0
    } else if (++stagnant > maxReplans) {
      return {
        ok: false,
        status: movedNow() > 0 ? 'partial' : 'blocked',
        moved: movedNow(),
        stepsCompleted,
        reason: 'max_replans'
      }
    }
  }
}

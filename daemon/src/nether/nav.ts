import * as clock from '../game-clock'
import { DEFAULT_PROFILES, heuristic, moveWithNav, navFeet, NavPauses, type MoveWithNavOptions, type NavResult, type NavProfile } from '../nav'
import { terrainStepCost } from '../session/shared'
import { mobAvoidance } from '../flee'
import { penalty } from '../brute-memory'
import { netherPaths } from '../nether-no-giveup'
import type { Vec3Like } from '../nav'
import { allowed, duringOwnership } from '../reflex-lock'
import type { HandLock } from '../tactics/hand-lock'

type Options = MoveWithNavOptions & {
  range?: number
  xz?: boolean
  viaTrail?: boolean
  sphere?: boolean
  exploreFrom?: readonly Vec3Like[]
  zoneCost?: (p: Vec3Like) => number
  stepCost?: NavProfile['stepCost']
  maxDrop?: number
  maxFallHp?: number | null
  session?: { handLock?: HandLock }
  allowDig?: boolean
  allowHandDig?: boolean
  allowPlace?: boolean
}

// Единственная точка перевода настроек живой сессии в профиль Nav в Аду.
export async function walkWithMiniBaritone (
  bot: any, ctl: { readonly aborted: boolean }, target: { x: number; y?: number; z: number }, opts: Options = {}
): Promise<NavResult & { via: 'nav'; advanced?: boolean; gain?: number }> {
  const base = opts.maxFallHp === 0 ? DEFAULT_PROFILES.nether_cliff_safe : DEFAULT_PROFILES.nether_covered
  const avoid = mobAvoidance(bot, true)
  // Вход рядом с рамой разрешает работу у лавы. Дорога к ней сохраняет
  // обычную защиту от обрывов, в том числе внутри portal(mode=enter).
  const travel = opts.viaTrail || !bot._ndLavaWork
  const strict = !!bot._ndLavaStrict || (travel && process.env.ND_NETHER_LAVA_STRICT !== '0')
  const edge = process.env.ND_BLZ_EDGE_LAVA === '1' || (travel && process.env.ND_BLZ_EDGE_LAVA !== '0')
  // Запомненный проход или сам портал могут быть ниже обычной границы разведки.
  // Явное ограничение навыка и проверка каждой опоры продолжают действовать.
  const goalFloor = (opts.viaTrail || opts.sphere) && Number.isFinite(target.y) ? Math.min(40, Math.floor(target.y!)) : 40
  const profile: NavProfile = {
    ...base,
    safety: opts.maxDrop == null ? base.safety : { ...base.safety, maxDrop: Math.min(base.safety.maxDrop, opts.maxDrop) },
    allowDig: opts.allowDig ?? base.allowDig,
    allowHandDig: !!opts.allowHandDig,
    allowPlace: opts.allowPlace ?? base.allowPlace,
    allowBridgeDown: process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg',
    stepCost(world, p, from) {
      if (p.y < (bot._ndNetherFloor || Math.min(goalFloor, Math.floor(bot.entity.position.y)))) return Infinity
      return terrainStepCost(world.blockAt, p, strict, edge) + avoid({ position: p }) + (opts.zoneCost?.(p) ?? 0) +
        penalty(bot, { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }) + (opts.stepCost?.(world, p, from) ?? 0)
    }
  }
  const goal = opts.exploreFrom
    ? { kind: 'explore' as const, x: target.x, z: target.z, radius: opts.range ?? 3, views: opts.exploreFrom }
    : opts.xz || !Number.isFinite(target.y)
    ? { kind: 'xz' as const, x: Math.floor(target.x), z: Math.floor(target.z), radius: opts.range ?? 3 }
    : { kind: opts.sphere ? 'sphere' as const : 'near' as const, x: Math.floor(target.x), y: Math.floor(target.y!), z: Math.floor(target.z), radius: opts.range ?? 3, matchY: true }
  const start = process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg' && bot.entity && navFeet(bot)
  const res = await duringOwnership(opts.session, ctl, control => moveWithNav(bot, control, goal, profile, {
    ...opts, handLock: opts.handLock ?? opts.session?.handLock, maxMs: opts.maxMs ?? 15000
  }))
  if (start && bot.entity) {
    // moved измеряет смещение даже для движения от цели. Навыку нужен
    // выигрыш в той же метрике, по которой проверяется прибытие.
    const remaining = (p: Vec3Like) => heuristic(p.x, p.y, p.z, goal)
    const gain = remaining(start) - remaining(navFeet(bot))
    const limited = ['search_timeout', 'max_nodes', 'max_replans', 'unreachable', 'timeout'].includes(res.reason ?? '')
    const advanced = gain > 0 && res.stepsCompleted > 0 && !ctl.aborted && bot.entity.onGround !== false && (res.ok || limited)
    const status = advanced && res.status === 'blocked' ? 'partial' : res.status
    return { ...res, status, gain, advanced, via: 'nav' }
  }
  return { ...res, via: 'nav' }
}

// Прямой отрезок до поворота. Цель за стеной может быть ближе, чем
// следующая точка на обратном пути. Окончательный выбор шага остаётся у Nav.
function straight (from: Vec3Like, points: Vec3Like[]) {
  const first = points[0]
  const dx = first.x - from.x, dy = first.y - from.y, dz = first.z - from.z
  let end = first
  for (let i = 1; i < points.length; i++) {
    const p = points[i]
    if (p.x - end.x !== dx || p.y - end.y !== dy || p.z - end.z !== dz) break
    end = p
  }
  return end
}

// Одна попытка goto. При временном перехвате освобождаем ввод и строим
// остаток пути от фактической позиции, сохраняя исходный срок и цель.
export async function gotoNether (session, ctl, target: { x: number; y?: number; z: number }, deadline: number, opts: Options) {
  const bot = session.bot
  const start = clock.now()
  const from = bot.entity.position.clone()
  const origin = navFeet(bot)
  const paths = opts.viaTrail && netherPaths(bot)
  const pauses = new NavPauses()
  const visited = new Set<string>()
  const searchLimited = (r: NavResult) => r.reason === 'max_nodes' || r.reason === 'search_timeout'
  let legs = 0
  let steps = 0
  let resumes = 0
  for (;;) {
    const here = navFeet(bot)
    const route = { interrupted: !allowed(session) }
    const control = { get aborted() { return ctl.aborted || route.interrupted } }
    ctl.replanAfterReflex = route
    let result: NavResult
    try {
      const point = `${here.x},${here.y},${here.z}`
      const path = paths && !visited.has(point) && bot.entity.onGround && !control.aborted
        ? paths.plan(here, target, opts.range) : []
      let next = path.length ? straight(here, path) : null
      // Сначала проходим по прежнему полу без расхода материалов. Если
      // обстановка изменилась, заново оцениваем путь с обычным инвентарём.
      result = await walkWithMiniBaritone(bot, control, next ?? target, {
        ...opts, session, pauses, maxMs: deadline - clock.now(),
        ...(next ? { range: 0, allowPlace: false, allowDig: false, allowHandDig: false } : {})
      })
      steps += result.stepsCompleted
      // Осыпавшуюся ступень или разрыв можно достроить. Разрешаем расход
      // только до ближайшего известного приземления и в рамках одного goto.
      if (next && (result.reason === 'unreachable' || searchLimited(result)) && !result.moved &&
          (next !== path[0] || opts.allowPlace || opts.allowDig || opts.allowHandDig) &&
          !control.aborted && clock.now() < deadline) {
        next = path[0]
        result = await walkWithMiniBaritone(bot, control, next, {
          ...opts, session, pauses, maxMs: deadline - clock.now(), range: 0
        })
        steps += result.stepsCompleted
      }
      if (next && !control.aborted && clock.now() < deadline) {
        legs++
        visited.add(point)
        if (result.ok) {
          if (next !== path[path.length - 1]) continue
        } else if (result.reason === 'unreachable' || searchLimited(result) || result.reason === 'max_replans') {
          // Исчерпанный бюджет поиска не опровергает записанный переход.
          // В этой точке пробуем общую цель, а сам след сохраняем.
          if (result.reason === 'unreachable' && result.moved === 0 && next === path[0]) {
            paths.blocked(here, next)
            visited.delete(point)
          }
          continue
        }
      }
      if (route.interrupted && !ctl.aborted && ctl.waitReflex && clock.now() < deadline) {
        // До полного возврата управления тактика может проверить сессию ещё раз.
        await ctl.waitReflex()
        if (!ctl.aborted && allowed(session)) {
          if (pauses.resume(navFeet(bot), clock.now(), opts.maxReplans)) { resumes++; continue }
          result = { ...result, status: 'blocked', reason: 'tactical_stall' }
        }
      }
    } finally {
      delete ctl.replanAfterReflex
    }
    const to = bot.entity.position
    if (process.env.ND_NAV_TRACE === '1') console.log('[nav-goto]', JSON.stringify({
      from, to, target, range: opts.range, views: opts.exploreFrom?.length, dig: opts.allowDig, hand: opts.allowHandDig, place: opts.allowPlace,
      status: result.status, reason: result.reason, steps, resumes, legs, ms: clock.now() - start
    }))
    const end = navFeet(bot)
    return { ...result, moved: Math.hypot(end.x - origin.x, end.y - origin.y, end.z - origin.z), stepsCompleted: steps }
  }
}

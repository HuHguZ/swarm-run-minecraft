import * as clock from '../game-clock'
import { navFeet, isPassable, placeCost, type NavWorldView, type Vec3Like, type NavStep, type NavResult } from '../nav'
import { walkToward } from '../nether/walk'

// У штрека 1×2 закрытый потолок и максимум два прохода. Оцениваем
// только открытые глазу грани. Неизвестная клетка не считается воздухом.
function exposed(world: NavWorldView, { x, y, z }: Vec3Like) {
  if (isPassable(world.blockAt(x, y + 2, z))) return true
  let clear = 0
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (isPassable(world.blockAt(x + dx, y + 1, z + dz))) clear++
  }
  return clear > 2
}

interface LegOptions {
  cautious: boolean
  threatened: () => boolean
  onOpen?: (at: { at: Vec3Like }) => Promise<any>
  stop?: (value: any) => boolean
}

export async function scoutLeg(session, ctl, x: number, z: number, deadline: number,
  { cautious, threatened, onOpen, stop }: LegOptions) {
  const bot = session.bot
  const from = navFeet(bot)
  const start = clock.now()
  // Сохраняем цель идти к высоте мостов. Поиск сравнит существующие
  // ступени, вскрытие и строительство без отдельного запуска pathfinder.
  const y = from.y > 80 ? Math.max(64, from.y - 12) :
    from.y <= 48 && process.env.ND_NE_RISE !== '0' ? Math.min(56, from.y + 12) : undefined
  const target = { x, y, z }
  let view, danger = false, open: boolean | undefined, bored = 0, observed = false
  let checked = -Infinity
  const stopIf = () => {
    if (!danger && clock.now() - checked >= 200) {
      checked = clock.now()
      danger = threatened()
    }
    return danger
  }
  const onDig = () => {
    // В проёме на уровне глаз уже виден противник. Не ждём следующего
    // тика наблюдателя, иначе успеем убрать и нижний блок преграды.
    bored++
    checked = -Infinity
  }
  const afterStep = async (step: NavStep, world: NavWorldView) => {
    if (stopIf()) return true
    if (!onOpen) return false
    // reveal вскрывает стену, оставаясь на прежней опоре.
    const p = navFeet(bot)
    if (open === undefined) open = !step.dig.length && exposed(world, step.from)
    const outside = exposed(world, p) || (step.dig.length > 0 && isPassable(world.blockAt(
      2 * step.to.x - step.from.x, step.to.y + 1, 2 * step.to.z - step.from.z)))
    const first = outside && !open
    open = outside
    if (!first) return false
    view = await onOpen({ at: p })
    observed = !!(view && stop?.(view))
    return observed
  }
  const result = await walkToward(session, ctl, target, deadline, {
    range: 3, xz: y === undefined, maxFallHp: 0, stopIf, afterStep, onDig,
    // Выход из укрытия в потенциально опасной области стоит одной
    // заплатки. Повторно за каждый блок уже открытой площадки не платим.
    stepCost: cautious ? (world: NavWorldView, to: Vec3Like, prev: Vec3Like) =>
      exposed(world, to) && !exposed(world, prev) ? placeCost : 0 : undefined
  }) as Partial<NavResult> & { ok: boolean; stopped?: string; error?: string; gain?: number; advanced?: boolean }
  const interrupted = ctl.aborted || (result.status === 'aborted' && result.stopped !== 'stopIf')
  if (process.env.ND_NAV_TRACE === '1') console.log('[nav-scout]', JSON.stringify({
    from, target, to: navFeet(bot), status: result.status, reason: result.stopped, stepsCompleted: result.stepsCompleted,
    moved: result.moved, gain: result.gain, bored, danger, observed, ms: clock.now() - start
  }))
  return { ...result, via: 'nav', ok: !interrupted && !danger && (result.ok || observed),
    observed, interrupted, danger, view, bored, from, to: navFeet(bot) }
}

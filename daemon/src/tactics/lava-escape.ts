// Mineflayer geometry and consumable protocols stay outside the pure tactical graph.
type Body = Record<string, any>
interface Controller { aborted: boolean; onAbort?: Array<() => void> }
interface Result { ok: boolean; why?: string; placed?: number; climbed?: number; method?: string; target?: Body; at?: Body }
import * as clock from '../game-clock'
import * as kit from '../fightkit'
import * as unstuck from '../unstuck'
import build = require('../build')
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import pick = require('../pick')
const lavaBlock = (block: Body | null): boolean => !!block && /lava/.test(block.name)

export function splashImpact(bot: Body): Body | null {
  const eye = pick.eyeOf(bot)
  const origin = eye.floored()
  const faces = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 1, 0), new Vec3(0, -1, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
  let best: Body | null = null
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 2; dy++) for (let dz = -3; dz <= 3; dz++) {
    const position = origin.offset(dx, dy, dz)
    const block = bot.blockAt(position)
    if (block?.boundingBox !== 'block' || lavaBlock(block)) continue
    for (const face of faces) {
      const point = pick.faceAim(bot, position, face, { eye, range: 2.8 })
      if (!point) continue
      const distance = point.distanceTo(eye)
      if (!best || distance < best.distance) best = { point, distance }
    }
  }
  return best
}

export function inLava(bot: Body): boolean {
  return !!bot.entity?.isInLava || lavaBlock(bot.blockAt(bot.entity.position)) || lavaBlock(bot.blockAt(bot.entity.position.offset(0, .9, 0)))
}

const QUENCH_FACES = [
  new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, -1, 0)
]

/** Find visible solid non-lava faces around feet/head where pouring water_bucket solidifies Overworld lava (W12-3a). */
export function findQuenchFaces(bot: Body): Array<{ refPos: any; face: any; target: any; point: any; score: number }> {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return []
  const eye = pick.eyeOf(bot)
  const feet = bot.entity.position.floored()
  const out: Array<{ refPos: any; face: any; target: any; point: any; score: number }> = []
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dz = -2; dz <= 2; dz++) {
        const refPos = feet.offset(dx, dy, dz)
        const block = bot.blockAt(refPos)
        if (!block || block.boundingBox !== 'block' || lavaBlock(block)) continue
        for (const face of QUENCH_FACES) {
          const target = refPos.plus(face)
          const tb = bot.blockAt(target)
          if (tb && tb.boundingBox === 'block') continue
          const point = pick.faceAim(bot, refPos, face, { eye, range: 4.5 })
          if (!point) continue
          const distFeet = Math.hypot(target.x - feet.x, (target.y - feet.y) * 0.7, target.z - feet.z)
          const hitsLava = lavaBlock(tb) || QUENCH_FACES.some(f => lavaBlock(bot.blockAt(target.plus(f))))
          const score = distFeet - (hitsLava ? 1.5 : 0) - (target.y >= feet.y ? 0.3 : 0)
          out.push({ refPos, face, target, point, score })
        }
      }
    }
  }
  return out.sort((a, b) => a.score - b.score)
}

/** True when in non-Nether dimension with a water_bucket and a visible solid face (or solid floor) to pour water onto lava (W12-3a). */
export function canQuenchLava(bot: Body): boolean {
  if (!bot?.entity?.position || !bot.inventory?.items) return false
  if (/nether/.test(String(bot.game?.dimension || ''))) return false
  if (!bot.inventory.items().some((i: Body) => i?.name === 'water_bucket')) return false
  if (findQuenchFaces(bot).length > 0) return true
  const below = bot.blockAt?.(bot.entity.position.floored().offset(0, -1, 0))
  return !!below && below.boundingBox === 'block' && !lavaBlock(below)
}

/** Emergency Overworld lava rescue: equip water_bucket, aim at visible adjacent solid face (pillar/wall/floor) and pour to solidify lava & extinguish fire, then scoop water back once safe (W12-3a). */
export async function quenchLavaWithWater(session: Body, ctl: Controller): Promise<Result> {
  const bot = session?.bot
  if (!bot?.entity?.position) return { ok: false, why: 'no bot' }
  if (!inLava(bot)) return { ok: true, method: 'already dry' }
  if (/nether/.test(String(bot.game?.dimension || ''))) return { ok: false, why: 'nether evaporates water' }
  const bucket = bot.inventory?.items?.().find((i: Body) => i?.name === 'water_bucket')
  if (!bucket || ctl?.aborted) return { ok: false, why: 'water_bucket unavailable' }
  const feet = bot.entity.position.floored()
  const faces = findQuenchFaces(bot)
  const below = bot.blockAt?.(feet.offset(0, -1, 0))
  const fallbackDown = !faces.length && !!below && below.boundingBox === 'block' && !lavaBlock(below)
  if (!faces.length && !fallbackDown) return { ok: false, why: 'no visible solid face for water quench' }
  const fullCount = () => (bot.inventory?.items?.() || [])
    .filter((i: Body) => i?.name === 'water_bucket')
    .reduce((n: number, i: Body) => n + (i.count || 1), 0)
  const burning = () => !!(bot.entity?.metadata?.[0] & 1)
  let pouredCell: any = null
  try {
    if (!bot.heldItem || bot.heldItem.name !== 'water_bucket') await bot.equip(bucket, 'hand')
    if (ctl?.aborted || (bot.health ?? 0) <= 0 || bot.heldItem?.name !== 'water_bucket') {
      return { ok: false, why: ctl?.aborted ? 'water quench interrupted' : 'failed to equip water_bucket' }
    }
    const attempts = faces.length ? faces.slice(0, 2) : [{ target: feet, point: null }]
    for (const cand of attempts) {
      if (ctl?.aborted || (bot.health ?? 0) <= 0 || !inLava(bot)) break
      if (bot.heldItem?.name !== 'water_bucket') {
        const nextBucket = bot.inventory?.items?.().find((i: Body) => i?.name === 'water_bucket')
        if (!nextBucket) break
        await bot.equip(nextBucket, 'hand').catch(() => {})
      }
      if (cand.point) await bot.lookAt(cand.point, true)
      else await bot.look(bot.entity.yaw || 0, -Math.PI / 2, true)
      if (ctl?.aborted || (bot.health ?? 0) <= 0) break
      const before = fullCount()
      bot.activateItem()
      const until = clock.now() + 450
      while (!ctl?.aborted && (bot.health ?? 0) > 0 && clock.now() < until) {
        const poured = fullCount() < before || bot.blockAt?.(cand.target)?.name === 'water'
        if (poured) pouredCell = cand.target
        if (!inLava(bot) && !burning()) break
        if (poured && !inLava(bot)) break
        await clock.sleep(40)
      }
      if (!inLava(bot)) break
    }
    // Let water finish extinguishing fire, then scoop water back once safely out of lava on solid ground.
    if (!inLava(bot) && pouredCell && !ctl?.aborted && (bot.health ?? 0) > 0) {
      const extUntil = clock.now() + 250
      while (!ctl?.aborted && (bot.health ?? 0) > 0 && burning() && clock.now() < extUntil) await clock.sleep(40)
      if (!inLava(bot) && !burning() && !ctl?.aborted && bot.blockAt?.(pouredCell)?.name === 'water') {
        try {
          const obs = require('../obsidian') as typeof import('../obsidian')
          if (typeof obs?.scoopWater === 'function') await obs.scoopWater(bot, pouredCell, ctl)
        } catch {}
      }
    }
  } catch (e: any) {
    return { ok: !inLava(bot), method: 'water quench', why: e?.message || 'water quench error' }
  }
  const dry = !inLava(bot)
  return {
    ok: dry,
    method: 'water quench',
    ...(pouredCell ? { target: pouredCell } : {}),
    ...(dry ? {} : { why: 'still in lava after water quench' })
  }
}

function reachedShore(bot: Body, target: Body): boolean {
  const point = bot.entity.position
  return !inLava(bot) && bot.entity.onGround && point.y >= target.y - .2 &&
    Math.abs(point.x - target.x) < .25 && Math.abs(point.z - target.z) < .25
}

function staleClimbGoal(bot: Body, pending: Body): boolean {
  const point = bot?.entity?.position
  if (!point || (bot.health ?? 20) <= 0) return true
  const dim = String(bot.game?.dimension || '')
  if (pending.dimension !== undefined && pending.dimension !== dim) return true
  const target = pending.at
  if (!target || reachedShore(bot, target)) return true
  const dry = !inLava(bot) && !!bot.entity.onGround
  const horiz = Math.hypot(point.x - target.x, point.z - target.z)
  // Escaped via pearl/boat/flee/swim to dry footing well away from the old climb target.
  if (dry && horiz > 4) return true
  const expired = !!pending.failed || clock.now() >= pending.deadline
  if (expired) {
    if (pending.failedPos && point.distanceTo(pending.failedPos) > 2) return true
    if (inLava(bot) && (horiz > 6 || clock.now() >= pending.deadline + 5000)) return true
    if (dry && clock.now() >= pending.deadline + 5000) return true
  }
  return false
}

export function syncLavaClimbGoal(session: Body): Body | null {
  const pending = session._tacticalLavaClimbGoal
  if (!pending) return null
  if (staleClimbGoal(session.bot, pending)) {
    delete session._tacticalLavaClimbGoal
    return null
  }
  return pending
}

export function wallExit(bot: Body): Body | null {
  const feet = bot.entity.position.floored()
  let best: Body | null = null
  for (let dx = -8; dx <= 8; dx++) for (let dz = -8; dz <= 8; dz++) {
    if (Math.hypot(dx, dz) < 1 || Math.hypot(dx, dz) > 8) continue
    for (let dy = 1; dy <= 8; dy++) {
      const point = feet.offset(dx, dy, dz)
      const floor = bot.blockAt(point.offset(0, -1, 0))
      if (floor?.boundingBox !== 'block' || lavaBlock(floor)) continue
      if ([0, 1, 2].some(y => bot.blockAt(point.offset(0, y, 0))?.boundingBox !== 'empty' || lavaBlock(bot.blockAt(point.offset(0, y, 0))))) continue
      const distance = Math.hypot(dx, dz)
      const score = distance + dy * .5
      if (!best || score < best.score) best = { at: point.offset(.5, 0, .5), score, rise: dy }
    }
  }
  return best
}

export function lavaCapabilities(session: Body): { potion: boolean; climb: boolean; exit: string } {
  const bot = session.bot
  const potion = !!kit.findPotion(bot, 'fire_resistance', { splash: false }) ||
    !!kit.findPotion(bot, 'fire_resistance', { splash: true }) && !!splashImpact(bot)
  const pending = syncLavaClimbGoal(session)
  if (pending) {
    const target = pending.at
    return { potion, climb: !pending.failed && clock.now() < pending.deadline,
      exit: `${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}` }
  }
  if (!inLava(bot)) return { potion, climb: false, exit: '' }
  if (canQuenchLava(bot)) return { potion, climb: true, exit: 'water_quench' }
  const hasFr = kit.hasEffect(bot, 'fire_resistance')
  if (!potion && !hasFr) {
    // Без зелья и без FR не сканируем fluidRoute (экономия CPU и без ложной попытки плыть в лаве),
    // но при наличии блоков и видимого уступа стены даём ClimbOut из ямы с лавой (P0-S4).
    const wall = build.pickFiller(bot, { steady: true }) ? wallExit(bot) : null
    return { potion, climb: !!wall, exit: wall ? `${Math.floor(wall.at.x)},${Math.floor(wall.at.y)},${Math.floor(wall.at.z)}` : '' }
  }
  const route = unstuck.fluidRoute(bot, lavaBlock, { radius: 10 })
  const wall = build.pickFiller(bot, { steady: true }) ? wallExit(bot) : null
  const exit = route?.target || wall?.at
  // ND_BLZ_LAVA_FAR: под FR и без ближнего выхода — всё равно выход (farOut: всплыть и вплавь к дальнему берегу), а не ждать конца FR.
  if (!exit && farOn() && hasFr) return { potion, climb: true, exit: 'far' }
  return { potion, climb: !!exit, exit: exit ? `${Math.floor(exit.x)},${Math.floor(exit.y)},${Math.floor(exit.z)}` : '' }
}

// ND_BLZ_LAVA_FAR=1 (blz 21.10): лавовое море под FR, берега в 10 нет (bzL2-s18-2: шар гаста сбросил с y83, тело на дне y22 3 мин
// «угроза — жду», FR кончилась — смерть). Как игрок: всплыть (прыжок в лаве: +0.04/тик к скорости, ход ~0.8 бл/с), потом вплавь по
// поверхности к ближнему берегу в 32 (fluidRoute раз в секунду), до 2 мин и пока действует FR. Вышел — сухо; нет — дальше ступени стены.
const farOn = () => process.env.ND_BLZ_LAVA_FAR === '1'
async function farOut(session: Body, ctl: Controller): Promise<Result> {
  const bot = session.bot
  const t0 = clock.now()
  const headIn = () => lavaBlock(bot.blockAt(bot.entity.position.offset(0, 1.62, 0)))
  const live = () => !ctl.aborted && bot.health > 0 && kit.hasEffect(bot, 'fire_resistance')
  try {
    bot.pathfinder?.setGoal(null)
    bot.clearControlStates()
    bot.setControlState('jump', true)
    while (live() && headIn() && clock.now() - t0 < 20000) await clock.sleep(100)
    let route: Body | null = null, routeAt = -Infinity, best = Infinity, bestAt = clock.now()
    while (live() && inLava(bot) && clock.now() - t0 < 120000) {
      if (clock.now() - routeAt > 1000) { route = unstuck.fluidRoute(bot, lavaBlock, { radius: 32, rise: 4 }) || route; routeAt = clock.now() }
      if (!route) break
      const me = bot.entity.position, cells = [...route.path, route.target]
      let k = 0
      for (let i = 1; i < cells.length; i++) if (cells[i].offset(.5, 0, .5).distanceTo(me) < cells[k].offset(.5, 0, .5).distanceTo(me)) k = i
      const next = cells[Math.min(k + 1, cells.length - 1)]
      const d = me.distanceTo(route.target.offset(.5, 0, .5))
      if (d < best - .5) { best = d; bestAt = clock.now() } else if (clock.now() - bestAt > 6000) break
      await bot.lookAt(next.offset(.5, 1.6, .5), true)
      bot.setControlState('forward', Math.hypot(next.x + .5 - me.x, next.z + .5 - me.z) > .2)
      bot.setControlState('jump', true)
      await clock.sleep(150)
    }
  } finally { try { bot.clearControlStates() } catch {} }
  const dry = !inLava(bot)
  return dry ? { ok: true, method: 'far shore swim', at: bot.entity.position.clone() } : { ok: false, why: 'far: shore not reached', at: bot.entity.position.clone() }
}

export async function drinkFireResistance(session: Body, ctl: Controller): Promise<Result> {
  const bot = session.bot
  const impact = splashImpact(bot)
  const item = impact && kit.findPotion(bot, 'fire_resistance', { splash: true }) || kit.findPotion(bot, 'fire_resistance', { splash: false })
  if (!item || ctl.aborted) return { ok: false, why: 'fire resistance unavailable' }
  const splashCount = () => bot.inventory.items()
    .filter((i: Body) => i.name === 'splash_potion')
    .reduce((n: number, i: Body) => n + (i.count || 1), 0)
  const hadSplash = item.name === 'splash_potion' ? splashCount() : 0
  if (item.name === 'splash_potion') {
    await bot.equip(item, 'hand')
    if (ctl.aborted) return { ok: false, why: 'interrupted before splash' }
    await bot.lookAt(impact!.point, true)
    if (!ctl.aborted) bot.activateItem()
  } else {
    const stop = () => { try { bot.deactivateItem() } catch {} }
    ctl.onAbort?.push(stop)
    try { await kit.consume(bot, item, 'fire_resistance') } finally {
      if (ctl.onAbort) ctl.onAbort = ctl.onAbort.filter(fn => fn !== stop)
    }
  }
  // Paper 1.21.11 может не заполнять entity.effects для своего зелья: для взрывного FR
  // подтверждаем и по убытию флакона из инвентаря, ставя часы _ndFrUntil (P0-S4).
  const confirmed = () => kit.hasEffect(bot, 'fire_resistance') || (item.name === 'splash_potion' && splashCount() < hadSplash)
  const deadline = clock.now() + 1800
  while (!ctl.aborted && bot.health > 0 && !confirmed() && clock.now() < deadline) await clock.sleep(100)
  const ok = !ctl.aborted && confirmed()
  if (ok && !kit.hasEffect(bot, 'fire_resistance')) bot._ndFrUntil = clock.now() + 3600 * 50 - 2000
  session.bus.emit('drank', { potion: 'fire_resistance', ok, source: 'tactical' })
  return { ok, ...(ok ? { method: 'fire resistance' } : { why: 'fire resistance not confirmed' }) }
}

export async function climbFromLava(session: Body, ctl: Controller): Promise<Result> {
  const bot = session.bot
  const rawExisting = session._tacticalLavaClimbGoal
  if (rawExisting && reachedShore(bot, rawExisting.at)) {
    delete session._tacticalLavaClimbGoal
    return { ok: true, method: 'original shore reached', target: rawExisting.at, at: bot.entity.position.clone() }
  }
  const existing = syncLavaClimbGoal(session)
  if (existing && (existing.failed || clock.now() >= existing.deadline)) {
    existing.failed = true
    existing.failedPos ||= bot.entity?.position?.clone?.()
    return { ok: false, why: existing.why || 'original shore rescue budget exhausted', target: existing.at }
  }
  const activeGoal = existing || null
  if (!inLava(bot) && !activeGoal) return { ok: true, method: 'already dry' }
  if (inLava(bot) && canQuenchLava(bot)) {
    const quenched = await quenchLavaWithWater(session, ctl)
    if (quenched.ok && !inLava(bot)) return quenched
    if (ctl.aborted) return { ok: false, why: 'lava water quench interrupted' }
  }
  const startedWithFr = kit.hasEffect(bot, 'fire_resistance')
  const context = { bot, session, ctl, mcData: session.mcData, sleep: clock.sleep }
  const route = activeGoal || !startedWithFr ? null : unstuck.fluidRoute(bot, lavaBlock, { radius: 10 })
  const wall = activeGoal ? { at: activeGoal.at } : wallExit(bot)
  const unresistedWall = !startedWithFr && inLava(bot) && !!wall && !!build.pickFiller(bot, { steady: true })
  if (!startedWithFr && !unresistedWall) return { ok: false, why: 'lava climb requires confirmed fire resistance' }
  const target = activeGoal?.at || route?.target || wall?.at
  if (!target && startedWithFr && farOn()) return farOut(session, ctl)
  if (!target) return { ok: false, why: 'no loaded shore or usable wall with building blocks' }
  const startY = activeGoal?.startY ?? bot.entity.position.y
  // W137/s15 (вход в Ад на hp12, боковой разлив лавы на сухой ячейке галереи, «lava climb budget exceeded» —
  // смерть): при низком хп climb в лаве медленный (отброс от урона) и смерть приходит быстрее —
  // расширяю окно простоя, чтобы медленный, но продвигающийся climb не объявлялся «budget exceeded»,
  // и считаю partial подъём прогрессом.
  const lowHp = (bot.health ?? 20) <= 12
  const windowMs = lowHp ? 16000 : 12000
  const goal = activeGoal || { at: target, deadline: clock.now() + windowMs, startY, placed: 0, dimension: String(bot.game?.dimension || '') }
  session._tacticalLavaClimbGoal = goal
  let lastProgress = goal.lastProgress ?? clock.now()
  let bestY = goal.bestY ?? bot.entity.position.y
  let placed = goal.placed
  const reached = () => reachedShore(bot, target)
  const fail = (why: string): Result => {
    if (!ctl.aborted) { goal.failed = true; goal.why = why; goal.failedPos = bot.entity?.position?.clone?.() }
    return { ok: false, placed, why, target, at: bot.entity.position.clone() }
  }
  const complete = (method: string): Result => ({ ok: true, placed, climbed: bot.entity.position.y - startY, method, target, at: bot.entity.position.clone() })
  const progress = () => {
    const rise = bot.entity.position.y - bestY
    if (bot.entity.onGround && rise > .3) {
      bestY = bot.entity.position.y; lastProgress = clock.now()
      goal.bestY = bestY; goal.lastProgress = lastProgress
      goal.deadline = lastProgress + windowMs
    } else if (lowHp && rise > .15) {
      bestY = bot.entity.position.y; lastProgress = clock.now()
      goal.bestY = bestY; goal.lastProgress = lastProgress
      goal.deadline = lastProgress + windowMs
    }
  }
  try {
    bot.pathfinder?.setGoal(null)
    bot.clearControlStates()
    if (route) {
      await unstuck.RUNGS.swimOutLava(context)
      if (reached()) return complete('swam to loaded shore')
    }
    if (!wall || !build.pickFiller(bot, { steady: true })) return fail('swimming did not reach shore and no usable wall with blocks remains')
    while (!ctl.aborted && bot.health > 0 && clock.now() < goal.deadline) {
      if (reached()) return complete('visible wall steps')
      if (startedWithFr && !kit.hasEffect(bot, 'fire_resistance')) return fail('fire resistance ended')
      const point = bot.entity.position
      if (!inLava(bot) && bot.entity.onGround && point.y < target.y - .2) {
        for (const key of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) bot.setControlState(key, false)
        await clock.sleep(50)
        if (ctl.aborted) break
        const before = bot.entity.position.y
        const result = await build.towerUp(bot, ctl, 1, { sneak: true, fast: false })
        placed += result.placed || 0
        goal.placed = placed
        session.bus.emit('tactical_phase', { action: 'ClimbOut', phase: 'Tower', before, after: bot.entity.position.y, target, result })
        progress()
        continue
      }
      const dx = target.x - point.x; const dz = target.z - point.z
      const direction = Math.abs(dx) > Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz))
      await bot.lookAt(target.offset(0, 1.2, 0), true)
      if (ctl.aborted) break
      bot.setControlState('sneak', false)
      bot.setControlState('jump', inLava(bot) || point.y < target.y - .2)
      bot.setControlState('forward', Math.hypot(dx, dz) > .2)
      const feet = point.floored()
      const step = feet.plus(direction)
      if (feet.y < target.y && Math.hypot(dx, dz) < 2.5 && bot.blockAt(step)?.boundingBox === 'empty' && bot.blockAt(step.offset(0, 1, 0))?.boundingBox === 'empty') {
        bot.setControlState('forward', false)
        const result = await build.placeBlockAt(bot, step, { honest: true, steady: true, timeoutMs: 1000 })
        session.bus.emit('tactical_phase', { action: 'ClimbOut', phase: 'Step', step, position: bot.entity.position.clone(), controls: Object.fromEntries(['forward', 'jump', 'sneak'].map(key => [key, bot.getControlState?.(key)])), result })
        if (result.ok && !result.already) placed++
        goal.placed = placed
        if (!ctl.aborted) { await bot.lookAt(target.offset(0, 1.2, 0), true); bot.setControlState('forward', true) }
      }
      progress()
      await clock.sleep(100)
    }
  } finally {
    if (session._tacticalLavaClimbGoal === goal) {
      if (reached() || bot.health <= 0 || staleClimbGoal(bot, goal)) delete session._tacticalLavaClimbGoal
      else if (!ctl.aborted) { goal.failed = true; goal.why ||= 'original shore rescue stopped before reaching its goal'; goal.failedPos = bot.entity?.position?.clone?.() }
    }
    try { bot.clearControlStates() } catch {}
  }
  return fail(ctl.aborted ? 'lava climb interrupted' : 'lava climb budget exceeded')
}

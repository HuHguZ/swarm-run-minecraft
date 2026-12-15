// Hazards that are not mobs: primed TNT and a falling block over the head (stress stand, 06.10: the tactics did not see
// them at all). 1.21.11: PrimedTnt power 4, default fuse 80, synced fuse metadata (minecraft-data key "fuse"); entity
// damage of an explosion reaches 2 * power blocks (ExplosionDamageCalculator). A falling anvil/dripstone hurts, sand or
// gravel buries: step out of its column.
import * as gameClock from '../game-clock'
import movement = require('../movement')
import * as flee from '../flee'
import * as moves from '../moves'
import pick = require('../pick')
import { heard, hearPoint } from '../perception/senses'
import { instantBlasts, type InstantBlast } from './instant-blast'

type Bot = Record<string, any>
export interface Blast { id: number; kind: 'tnt' | 'falling_block' | 'charged_creeper'; distance: number; fuse: number | null; reach: number; alarm: boolean }

export const TNT_REACH = 8

// Состояние запала читается только у видимой цели. Если за стеной
// слышен запуск, 30 тиков доступен румб и полоса дальности из субтитров.
// Точка звука не является целью удара, её нельзя связать с движением моба.
export function creeperSignals(bot: Bot, radius: number) {
  const signals: Array<{ e: Bot; d: number; swelling: boolean; audible?: boolean }> = []
  for (const e of Object.values(bot.entities || {}) as Bot[]) {
    if (e?.name !== 'creeper' || !e.position || e.isValid === false) continue
    const d = e.position.distanceTo(bot.entity.position)
    if (d <= radius && pick.canHit(bot, e, { range: radius })) signals.push({ e, d, swelling: flee.creeperSwelling(bot, e) })
  }
  if (!signals.some(s => s.swelling)) {
    const hiss = heard(bot, { sinceMs: 30 * 50, match: /^(minecraft:)?entity\.creeper\.primed$/ })[0]
    const p = hiss && hearPoint(bot, hiss)
    if (p) {
      const position = Object.assign(bot.entity.position.clone(), p)
      const d = position.distanceTo(bot.entity.position)
      if (d <= radius) signals.push({ e: { id: null, name: 'creeper', position, _ndVisible: false }, d, swelling: true, audible: true })
    }
  }
  return signals
}

export function blastHostiles(bot: Bot) {
  return flee.hostilesAround(bot, 16).filter((h: Bot) => pick.canHit(bot, h.e, { range: 16 }))
}

function keyOf(bot: Bot, key: string, fallback: number): number {
  const index = bot.registry?.entitiesByName?.creeper?.metadataKeys?.indexOf(key)
  return typeof index === 'number' && index >= 0 ? index : fallback
}

function fuseOf(bot: Bot, entity: Bot): number | null {
  const keys: string[] | undefined = bot.registry?.entitiesByName?.tnt?.metadataKeys
  const value = entity.metadata?.[keys ? keys.indexOf('fuse') : 8]
  return typeof value === 'number' ? value : null
}

// Charges about to blow: every primed TNT (the fuse hiss is heard, no sight needed) and the TNT blocks its blast will light in a
// chain - TntBlock.wasExploded primes them with a 10-29 tick fuse, a power-4 blast takes a zero-resistance block ~4 blocks
// out. A block only when seen (no x-ray); its fuse is the lighter's plus the shortest chain fuse. User 22.10: "I lay TNT in
// a chain behind him - he does not turn aside from the blocks that blow next".
export interface Charge { position: Bot; fuse: number; primed: boolean; id?: number }
export function tntCharges(bot: Bot, near: Bot = bot.entity?.position, r = 12): Charge[] {
  const out: Charge[] = []
  if (!near) return out
  for (const e of Object.values(bot.entities || {}) as Bot[])
    if (e?.name === 'tnt' && e.position && e.isValid !== false && e.position.distanceTo(near) <= r + 12) out.push({ position: e.position, fuse: fuseOf(bot, e) ?? 80, primed: true, id: e.id })
  const id = bot.registry?.blocksByName?.tnt?.id
  if (!out.length || id == null || typeof bot.findBlocks !== 'function') return out
  // Блок — когда видна его грань (pick.blockSeen, как прицел клиента). Прежняя проверка лучами «как к игроку» упиралась в сам
  // динамит — цепочку не видел ни один бот (стенд 22.10: «в цепочке 0» в 232 реакциях из 232).
  const seen = (require('../pick') as typeof import('../pick')).blockSeen
  let left: Bot[] = bot.findBlocks({ point: near, matching: id, maxDistance: r, count: 64 }).filter((c: Bot) => seen(bot, c)).map((c: Bot) => c.offset(0.5, 0, 0.5))
  for (let k = 0; k < out.length && left.length; k++) {
    const from = out[k]
    left = left.filter(c => { if (c.distanceTo(from.position) > 4.5) return true; out.push({ position: c, fuse: from.fuse + 10, primed: false }); return false })
  }
  return out
}

// Where I will be when each charge blows: sprint ~0.26 b/t along the run, standing at its end past it. Against a chain laid
// along my path the run along it stays in reach of the next block - aside it leaves the line.
export function blastExposure(me: Bot, run: { dir: { x: number; z: number }; run: number }, charges: Charge[]): number {
  let cost = 0
  for (const c of charges) {
    const s = Math.min(run.run, 0.26 * Math.max(0, c.fuse - 2))
    const d = Math.hypot(me.x + run.dir.x * s - c.position.x, me.y - c.position.y, me.z + run.dir.z * s - c.position.z)
    if (d < TNT_REACH) cost += 60 * (1 - d / TNT_REACH)
  }
  return cost
}

// margin: the dodge runs 2 blocks past the alarm distance, so a flight from a mob does not re-enter it at once.
// A charged creeper (powered: blast radius 6, entity damage out to 12 blocks) is a blast too: survival.dodgeCreeper stops
// at 8-9 blocks (farm s4-stress-1, 750 TPS: Dodge selected, death); alarm when it swells or stands at the body.
export function blastNear(bot: Bot, margin = 0): Blast | null {
  const me = bot.entity?.position
  if (!me) return null
  let best: Blast | null = null
  for (const entity of Object.values(bot.entities || {}) as Bot[]) {
    if (!entity?.position || entity.isValid === false) continue
    let blast: Blast | null = null
    if (entity.name === 'tnt') {
      const distance = entity.position.distanceTo(me)
      if (distance <= TNT_REACH + 1 + margin) blast = { id: entity.id, kind: 'tnt', distance, fuse: fuseOf(bot, entity), reach: TNT_REACH + 1 + margin, alarm: distance <= TNT_REACH + 1 }
    } else if (entity.name === 'falling_block') {
      // It lands in its own column: a danger only while that column overlaps the body (half widths 0.49 + 0.3 per axis). The
      // circle of 1.2 also took the next column of a staircase dug through gravel - Dodge broke dig_down nine times in a row
      // and the iron stage paused (cl-k 14.10).
      const dx = Math.abs(entity.position.x - me.x), dz = Math.abs(entity.position.z - me.z)
      const above = entity.position.y - me.y
      const reach = 0.8 + margin / 4
      if (dx < reach && dz < reach && above > 0.5 && above < 12) blast = { id: entity.id, kind: 'falling_block', distance: Math.hypot(dx, dz), fuse: null, reach, alarm: dx < 0.8 && dz < 0.8 }
    } else if (entity.name === 'creeper' && entity.metadata?.[keyOf(bot, 'is_powered', 17)] === true &&
        pick.canHit(bot, entity, { range: 13 + margin })) {
      const distance = entity.position.distanceTo(me)
      const swelling = entity.metadata?.[keyOf(bot, 'swell_dir', 16)] === 1
      if (distance <= 13 + margin) blast = { id: entity.id, kind: 'charged_creeper', distance, fuse: null, reach: 13 + margin, alarm: swelling || distance <= 3.3 }
    }
    // An alarming source first (a primed TNT beats a calm charged creeper), then the deepest inside its reach.
    if (blast && (!best || (blast.alarm !== best.alarm ? blast.alarm : blast.reach - blast.distance > best.reach - best.distance))) best = blast
  }
  return best
}

export function actionableInstantBlasts (bot: Bot, enemies?: string[] | null) {
  const scope = enemies ?? bot._ndFoes ?? null
  return instantBlasts(bot, Array.isArray(scope) ? scope : null)
}

// The source to face: a primed TNT or charged creeper in alarm, else a creeper hissing within its 7-block swell reach
// (Creeper.SwellGoal) or standing at the body (3.3, autopilot.CREEPER.closeDist).
export function shieldableBlast(bot: Bot, enemies?: string[]): { entity: Bot; kind: string; distance: number } | null {
  const me = bot.entity?.position
  if (!me) return null
  const alarm = blastNear(bot)
  if (alarm?.alarm && alarm.kind !== 'falling_block' && bot.entities[alarm.id]) return { entity: bot.entities[alarm.id], kind: alarm.kind, distance: alarm.distance }
  const instant = actionableInstantBlasts(bot, enemies).sort((a, b) => a.at.distanceTo(me) - b.at.distanceTo(me))[0]
  if (instant) return { entity: { position: instant.at, height: 0 }, kind: instant.kind, distance: instant.at.distanceTo(me) }
  let best: { entity: Bot; kind: string; distance: number } | null = null
  for (const { e: entity, d: distance, swelling } of creeperSignals(bot, 7)) {
    if ((swelling || distance <= 3.3) && (!best || distance < best.distance)) best = { entity, kind: 'creeper', distance }
  }
  return best
}

// S4d (07.10): a raised shield facing the blast takes all of it. 1.21.11 jar: damage_type tag bypasses_shield has no
// explosion (only #bypasses_armor, cactus, fire, lava, falling anvil/stalactite...), LivingEntity.applyItemBlocking compares
// the look vector with DamageSource.getSourcePosition (the creeper/TNT itself), shield block delay 0.25 s. The run
// (dodgeCreeper) left zombies and skeletons hitting the back for 3 s per dodge and a creeper that kept up: Dodge x4-5 to
// death in live telemetry (s5c-b1-1/2, s8-f1-6, f2-11 and f3-11 "blown up" while dodging). Standing still, the creeper
// walks in and spends itself on the shield.
// The stance and the run last while the source does: the explosion removes the TNT entity. A 4 s cap lowered the shield
// 0.4 s before the blast and the bot died at full hp (arena 16.10, 15-19 TPS; user 15.10: modes end by the world, not
// by N seconds). The synced fuse (physics, 80 ticks by default) only bounds an entity that somehow stays.
function blastBound(bot: Bot, entity: Bot | undefined): number {
  return ((entity?.name === 'tnt' ? fuseOf(bot, entity) : null) ?? 80) * 50 + 1000
}

export async function shieldBlast(session: Bot, ctl: { aborted: boolean; onAbort: Array<() => void> }, enemies?: string[]) {
  const bot = session.bot
  const start = gameClock.now()
  let until = Infinity
  const seenSources = new Set<string>()
  const shield = (require('../combat') as typeof import('../combat')).makeShield(session, ctl, { shield: 'always' })
  try { bot.pathfinder?.setGoal(null) } catch {}
  try { bot.clearControlStates() } catch {}
  let kind: string | null = null
  let blocked = false
  try {
    if (!await shield.wear()) return { how: 'shield-blast', unavailable: true, reason: 'shield not worn' }
    while (!ctl.aborted && gameClock.now() < until && (bot.health ?? 0) > 0) {
      const source = shieldableBlast(bot, enemies ?? session._ndFoes)
      if (!source) break
      const now = gameClock.now()
      if (source.entity?.name === 'tnt') {
        const bound = now + blastBound(bot, source.entity)
        until = until === Infinity ? bound : Math.max(until, bound)
      } else {
        const p = source.entity?.position
        const key = source.entity?.id != null ? `${source.kind}:${source.entity.id}` : p ? `${source.kind}:${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}` : source.kind
        if (!seenSources.has(key)) {
          seenSources.add(key)
          const bound = now + blastBound(bot, source.entity)
          until = until === Infinity ? bound : Math.max(until, bound)
        }
      }
      kind = source.kind
      await bot.lookAt(source.entity.position.offset(0, (source.entity.height || 1) * .5, 0), true)
      if (!shield.blocking()) await shield.raise(true)
      const failure = shield.failure()
      if (failure) return { how: 'shield-blast', kind, failed: true, reason: failure }
      blocked ||= shield.blocking()
      await movement.sleep(50)
    }
  } finally { shield.close() }
  return { how: 'shield-blast', kind, blocked, clear: !shieldableBlast(bot, enemies ?? session._ndFoes), seconds: Math.round((gameClock.now() - start) / 100) / 10 }
}

// Run out of reach along flee.pickDirection (terrain run length, mobs on the way): the blast is one more danger source,
// so dodging TNT does not run into a creeper (stress stand: TNT + creeper, dodged into the creeper's blast).
export async function dodgeBlast(session: Bot, ctl: { aborted: boolean; onAbort: Array<() => void> }, enemies?: string[]) {
  const bot = session.bot
  const start = gameClock.now()
  let until = Infinity
  const seenSources = new Set<string>()
  const set = (key: string, value: boolean) => { try { bot.setControlState(key, value) } catch {} }
  const stop = () => { for (const key of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) set(key, false) }
  ctl.onAbort.push(stop)
  try { bot.pathfinder?.setGoal(null) } catch {}
  let last: Blast | InstantBlast | null = null
  let prevYaw: number | null = null
  let cornered = false
  let steps = 0
  try {
    while (!ctl.aborted && gameClock.now() < until && (bot.health ?? 0) > 0) {
      steps++
      const me = bot.entity.position
      const blast = blastNear(bot, 2)
      const charges = tntCharges(bot, me)
      const inReach = charges.filter(c => c.position.distanceTo(me) <= TNT_REACH + 3)
      const instant = actionableInstantBlasts(bot, enemies ?? session._ndFoes)
      // A calm charged creeper nearby is no reason to keep running once nothing alarms.
      if ((!blast || blast.kind === 'charged_creeper' && !blast.alarm && last?.kind !== 'charged_creeper') && !inReach.length && !instant.length) break
      const now = gameClock.now()
      if (inReach.length) {
        const bound = now + Math.max(...inReach.map(c => c.fuse)) * 50 + 1000
        until = until === Infinity ? bound : Math.max(until, bound)
      }
      for (const contact of instant) {
        const key = contact.id != null ? `${contact.kind}:${contact.id}` : `${contact.kind}:${Math.round(contact.at.x)},${Math.round(contact.at.y)},${Math.round(contact.at.z)}`
        if (!seenSources.has(key)) {
          seenSources.add(key)
          const bound = now + blastBound(bot, undefined)
          until = until === Infinity ? bound : Math.max(until, bound)
        }
      }
      if (blast && blast.kind !== 'tnt') {
        const key = `${blast.kind}:${blast.id}`
        if (!seenSources.has(key)) {
          seenSources.add(key)
          const bound = now + blastBound(bot, bot.entities[blast.id])
          until = until === Infinity ? bound : Math.max(until, bound)
        }
      }
      if (until === Infinity) until = now + blastBound(bot, blast && bot.entities[blast.id])
      if (instant.length) last = instant[0]
      else if (blast) last = blast
      const source = blast && blast.kind !== 'tnt' ? [{ e: bot.entities[blast.id], doc: { radius: blast.reach, weight: 10, blast: blast.reach }, d: blast.distance, swelling: true }] : []
      // Every charge steers the run, not only the deepest: the second one on the other side was run into (arena 16.10); a
      // chain block counts before it is lit.
      for (const contact of instant) source.push({ e: { position: contact.at }, doc: { radius: contact.reach + 1, weight: 10, blast: contact.reach }, d: contact.at.distanceTo(me), swelling: true })
      const others = inReach.map(c => ({ e: { position: c.position }, doc: { radius: TNT_REACH + 3, weight: 10, blast: TNT_REACH + 3 }, d: c.position.distanceTo(me), swelling: true }))
      const plan: { yaw: number; dir: { x: number; z: number } } | null = flee.pickDirection(bot, [...source, ...others, ...blastHostiles(bot)], prevYaw, [], null,
        o => blastExposure(me, o, inReach))
      if (!plan) { cornered = true; stop(); break }
      prevYaw = plan.yaw
      await bot.look(plan.yaw, 0, true)
      // A step only where it is safe (review g, S4c): the run's direction was chosen by run length, but sprint momentum at
      // the end of it slid over edges; moves.stepSafe as in smartFlee (drop > 3, lava, fire, magma under the step).
      set('forward', moves.stepSafe(bot, moves.keyDir(bot, 'forward'))); set('sprint', (bot.food ?? 20) > 6)
      const ahead = bot.blockAt(me.offset(plan.dir.x * 0.8, 0, plan.dir.z * 0.8).floored())
      set('jump', ahead?.boundingBox === 'block')
      await movement.sleep(50)
    }
  } finally { stop() }
  const immediate = actionableInstantBlasts(bot, enemies ?? session._ndFoes)[0]
  const remaining = blastNear(bot) || (immediate && { distance: immediate.at.distanceTo(bot.entity.position) })
  const ended = ctl.aborted ? 'aborted' : cornered ? 'cornered' : (bot.health ?? 0) <= 0 ? 'dead' : gameClock.now() >= until ? 'fuse-bound' : 'clear'
  return { how: 'dodge-blast', kind: last?.kind ?? null, clear: !remaining, ...(cornered ? { cornered } : {}), distance: remaining ? Math.round(remaining.distance * 10) / 10 : null,
    seconds: Math.round((gameClock.now() - start) / 100) / 10, ended, steps }
}

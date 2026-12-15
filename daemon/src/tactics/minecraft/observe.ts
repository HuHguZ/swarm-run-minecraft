import { ownsHuntCover } from '../../pearls/hunt-cover'
import { isAlly } from '../../combat/ally-safety'
import { hotSupport } from '../../pvp/lava-exit'
// Тактика: типы порта Minecraft, снимок состояния для телеметрии, наблюдение угроз и выходов (observeTactics).
import { S4D, threatLevel, sustainableFight, meleeReachable, inContactRange, visibleGuardTarget, type TacticalState, type TacticalEnemy, type Candidate, type ThreatLevel, type ControlOwner, type ActionId } from '../state'
import { cookForRegenMs, shelterCost } from '../rescue-primitives'
import { lavaCapabilities, inLava, canQuenchLava, syncLavaClimbGoal } from '../lava-escape'
import { createEmergencyEscape, lavaFallFloor } from '../../combat/emergency-escape'
import { webBoatPlan } from '../web-boat'
import { boatHopAvailable } from '../../combat/boat-hop'
import { mountedBoatDry } from '../../combat/boat-placement'
import { blastNear, actionableInstantBlasts, tntCharges, TNT_REACH } from '../blast'
import { COMMANDED_ESCAPE, surfacingIntent } from '../commanded-escape'
import { RAISE_TICKS, rangedGuard } from '../../ow-shield'
import * as clock from '../../game-clock'
import * as locks from '../../reflex-lock'
import * as survival from '../../survival'
import * as safety from '../../combat-safety'
import * as flee from '../../flee'
import * as guard from '../../ne-guard'
import * as movement from '../../movement'
import * as pick from '../../pick'
import * as polarBear from '../../polar-bear'
import * as actions from '../../actions'
import { heardEntities, hearPoint } from '../../perception/senses'
import type { Vec3 } from 'vec3'

// Mineflayer plugins extend the bot/session at runtime; this is the protocol boundary.
export type MinecraftSession = Record<string, any>
export type MinecraftEntity = Record<string, any>
export interface Controller { aborted: boolean; onAbort: Array<() => void>; abort(): void }
export interface Episode { action: Candidate; at: number; hp: number; level: ThreatLevel; candidates: Candidate[]; token: number; state: Record<string, unknown>; intent?: Controller }

// What the arbiter saw when it chose (telemetry, farm/analysis/tactics-report): enough to replay a death on the stress stand.
export function stateSnapshot(state: TacticalState, bot?: MinecraftEntity): Record<string, unknown> {
  const flags = ['lava', 'burning', 'hotFloor', 'wither', 'poison', 'hungry', 'fireResistance', 'explosion', 'dangerousFall', 'inWater', 'waterCeilingBlocked', 'drowning', 'criticalAir', 'waterEmergency', 'waterEscape', 'inWeb', 'inCloud', 'endermanExposed', 'cover', 'escapeRoute', 'contact',
    'canFight', 'heardCloseHostile', 'weapon', 'shield', 'edible', 'water', 'embedded', 'airborne', 'lavaAhead', 'lavaEscapePending', 'escapeExhausted',
    'piglinWitnesses', 'protectedEncounter', 'niche', 'netherHide', 'ghastEdge', 'pearlEscape', 'flightEscape', 'fireResistancePotion'] as const
  return { ...(bot ? { body: (require('../../gamedata') as typeof import('../../gamedata')).bodySnapshot(bot) } : {}), hp: Math.round(state.health * 10) / 10, food: state.food, armor: state.armor, blocks: state.blocks, shelter: state.shelter,
    blast: state.blast ?? undefined, digDownCostHp: state.digDownCostHp, buildCostHp: state.buildCostHp, shelterMs: state.shelterMs, polarBear: state.polarBear ?? undefined, owGuard: state.owGuard, projectiles: state.incomingProjectiles || undefined, failed: state.failedEscapes?.length ? state.failedEscapes : undefined,
    on: flags.filter(flag => state[flag]),
    enemies: state.enemies.map(enemy => ({ id: enemy.id, kind: enemy.kind, unseen: enemy.unseen || undefined, d: Math.round(enemy.distance * 10) / 10, ...(enemy.threatening ? {} : { calm: true }),
      ...(typeof enemy.hit === 'number' ? { hit: Math.round(enemy.hit * 10) / 10 } : {}) })) }
}
let autopilot: any, threats: any, itemTools: any, pack: any
export const foodActions: {
  bestFood(bot: MinecraftEntity, data: MinecraftEntity): MinecraftEntity | null
  eat(session: MinecraftSession, ctl: Controller, options: Record<string, unknown>): Promise<unknown>
} = actions

function exitsNear(bot: MinecraftEntity): { route: boolean; signature: string } {
  // A run is judged from the ground under the body: in a crit jump the floored feet are a block up for 6 of 12 ticks and
  // saw no floor - no route, "exhausted" - then a route again on landing (farm 06.10, slot 30: Fight<->LastStand every
  // sample while jumping at blazes, 11 swaps in 2 s, then death).
  let feet = bot.entity.position.floored()
  if (!bot.entity.onGround && bot.blockAt(feet.offset(0, -1, 0))?.boundingBox !== 'block' &&
      bot.blockAt(feet.offset(0, -2, 0))?.boundingBox === 'block') feet = feet.offset(0, -1, 0)
  const facts: string[] = []
  let route = false
  // A run walks terrain: a step up (with head room to jump) or a drop of 1-2 is a route, as for smartFlee's runLength. The
  // flat-only check saw no exit on natural ground at every other cell, and escapeExhausted swapped LastStand and
  // CreateDistance on every step (farm slot 18, 06.10 22:57:41-46 MSK: 4 deaths, LastStand<->CreateDistance in 1-2 game s).
  const clear = (block: MinecraftEntity | null) => block?.boundingBox === 'empty' && !/lava|fire/.test(block.name)
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    let open = true
    let y = 0
    for (let distance = 1; distance <= 3 && open; distance++) {
      const point = feet.offset(dx * distance, 0, dz * distance)
      facts.push([-1, 0, 1].map(dy => {
        const block = bot.blockAt(point.offset(0, dy, 0))
        return block ? `${block.name}:${block.boundingBox}:${JSON.stringify(block.shapes || [])}` : 'unknown'
      }).join('/'))
      const step = [0, 1, -1, -2].find(dy => {
        const at = point.offset(0, y + dy, 0)
        const room = dy === 1 ? clear(bot.blockAt(feet.offset(dx * (distance - 1), y + 2, dz * (distance - 1))))
          : dy >= 0 || clear(bot.blockAt(point.offset(0, y, 0))) && clear(bot.blockAt(point.offset(0, y + 1, 0)))
        return room && bot.blockAt(at.offset(0, -1, 0))?.boundingBox === 'block' && clear(bot.blockAt(at)) && clear(bot.blockAt(at.offset(0, 1, 0)))
      })
      if (step === undefined) open = false
      else y += step
    }
    route ||= open
  }
  return { route, signature: facts.join('|') }
}

// S4d: a blast throws the body away from its source by 1-4 blocks (creeper power 3 at the swell distances); a cell on that
// line with no floor in 4 below, or lava/fire, is a fall the shield does not stop. Unloaded cells count as floor.
export function dropBehind(bot: MinecraftEntity, from: { x: number; z: number }): boolean {
  const me = bot.entity.position
  const base = me.floored()
  const length = Math.hypot(me.x - from.x, me.z - from.z) || 1
  for (let step = 1; step <= 4; step++) {
    const ox = Math.floor(me.x + (me.x - from.x) / length * step) - base.x
    const oz = Math.floor(me.z + (me.z - from.z) / length * step) - base.z
    // W196 (w195-l25/slot-2@27m): a solid back wall stops knockback — the body cannot be thrown through a solid wall
    // into a cavern drop behind it (also avoids x-raying floor cells behind an opaque wall).
    if (bot.blockAt(base.offset(ox, 0, oz))?.boundingBox === 'block' ||
        bot.blockAt(base.offset(ox, 1, oz))?.boundingBox === 'block') return false
    let floor = false
    for (let dy = 1; dy <= 4 && !floor; dy++) {
      const block = bot.blockAt(base.offset(ox, -dy, oz))
      if (!block) { floor = true; break }
      if (/lava|fire/.test(block.name)) return true
      floor = block.boundingBox === 'block' || block.name === 'water'
    }
    if (!floor) return true
  }
  return false
}

const CANOPY_CARDINALS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]

function isEndermanCreepy(bot: MinecraftEntity, entity: MinecraftEntity): boolean {
  if (!entity || entity.name !== 'enderman' || entity.isValid === false) return false
  const keys: string[] | undefined = bot.registry?.entitiesByName?.enderman?.metadataKeys
  const idx = keys ? keys.indexOf('creepy') : -1
  return idx >= 0 && entity.metadata?.[idx] === true
}

/** Find the nearest reachable 2-high overhang cell (y+2 solid, y+0..1 clear, y-1 solid) within 3 blocks at feet level. */
export function findTwoHighOverhang(bot: MinecraftEntity, feet: Vec3): Vec3 | null {
  const clear = (b: MinecraftEntity | null) => !!b && b.boundingBox === 'empty' && !/lava|fire|cobweb|magma|cactus|sweet_berry/.test(b.name || '')
  const solid = (b: MinecraftEntity | null) => !!b && b.boundingBox === 'block' && !/magma|cactus/.test(b.name || '')
  let best: { pos: Vec3; dist: number } | null = null
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      if (dx === 0 && dz === 0) continue
      const pos = feet.offset(dx, 0, dz)
      if (!solid(bot.blockAt(pos.offset(0, -1, 0)))) continue
      if (!clear(bot.blockAt(pos)) || !clear(bot.blockAt(pos.offset(0, 1, 0)))) continue
      if (bot.blockAt(pos.offset(0, 2, 0))?.boundingBox !== 'block') continue
      const steps = Math.max(Math.abs(dx), Math.abs(dz))
      let pathOk = true
      for (let s = 1; s < steps; s++) {
        const sx = Math.round(dx * s / steps)
        const sz = Math.round(dz * s / steps)
        const mid = feet.offset(sx, 0, sz)
        if (!solid(bot.blockAt(mid.offset(0, -1, 0))) || !clear(bot.blockAt(mid)) || !clear(bot.blockAt(mid.offset(0, 1, 0)))) {
          pathOk = false
          break
        }
      }
      if (pathOk && dx !== 0 && dz !== 0) {
        const sx = Math.sign(dx), sz = Math.sign(dz)
        const sideX = clear(bot.blockAt(feet.offset(sx, 0, 0))) && clear(bot.blockAt(feet.offset(sx, 1, 0)))
        const sideZ = clear(bot.blockAt(feet.offset(0, 0, sz))) && clear(bot.blockAt(feet.offset(0, 1, sz)))
        if (!sideX && !sideZ) pathOk = false
      }
      if (!pathOk) continue
      const dist = Math.hypot(dx, dz)
      if (!best || dist < best.dist) best = { pos, dist }
    }
  }
  return best ? best.pos : null
}

/** Check whether digging a 2-block Nether refuge hole under feet finishes before the nearest fast walker arrives (W9-1b). */
export function holeFastEnough(bot: MinecraftEntity, nearestDist: number): boolean {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return false
  const feet = bot.entity.position.floored()
  let totalMs = 0
  try {
    const tools = require('../../tools') as typeof import('../../tools')
    for (let i = 1; i <= 2; i++) {
      const b = bot.blockAt(feet.offset(0, -i, 0))
      if (!b || b.boundingBox !== 'block') return false
      if (typeof b.digTime !== 'function') return true
      const ms = tools.bestFor(bot, b).ms
      if (!Number.isFinite(ms)) return false
      totalMs += ms
    }
  } catch {
    return true
  }
  const etaMs = Math.max(0, nearestDist - 1.5) / 3.5 * 1000
  return totalMs + 250 < etaMs
}

/** Minimum number of steady blocks needed to place a 2-high roof directly over `feet` (y+2). */
export function canopyNeededBlocks(bot: MinecraftEntity, feet: Vec3): number {
  const roof = feet.offset(0, 2, 0)
  const roofBlock = bot.blockAt(roof)
  if (!roofBlock) return Infinity
  if (roofBlock.boundingBox === 'block') return 0
  if (roofBlock.boundingBox !== 'empty' || /lava/.test(roofBlock.name || '')) return Infinity
  for (const [dx, dz] of CANOPY_CARDINALS) {
    if (bot.blockAt(roof.offset(dx, 0, dz))?.boundingBox === 'block') return 1
  }
  let best = Infinity
  for (const [dx, dz] of CANOPY_CARDINALS) {
    const floor = bot.blockAt(feet.offset(dx, -1, dz))
    if (floor?.boundingBox !== 'block') continue
    let missing = 0
    let ok = true
    for (let dy = 0; dy <= 2; dy++) {
      const b = bot.blockAt(feet.offset(dx, dy, dz))
      if (!b) { ok = false; break }
      if (b.boundingBox === 'block') continue
      if (b.boundingBox !== 'empty' || /lava/.test(b.name || '')) { ok = false; break }
      missing++
    }
    if (ok) best = Math.min(best, missing + 1)
  }
  return best
}

export { FLEE_SAFE_DISTANCE } from '../rescue-primitives'
export const EXHAUSTION_HOLD_MS = 400
export const FIGHT_RECOVERY_HP = 4
export const IDLE_COOLED = new Set<ActionId>(['Fight', 'LastStand', 'Hide', 'Heal', 'BlockOff', 'PillarUp', 'DigDown'])

interface UnreachableContact { entity: MinecraftEntity; dimension: string; facts: string }
function contactFacts(bot: MinecraftEntity, entity: MinecraftEntity, route = exitsNear(bot).signature): string {
  const tools = bot.inventory.items().filter((item: MinecraftEntity) => /_(sword|axe|pickaxe|spear)$|^trident$|^mace$/.test(item.name) &&
    (itemTools ??= (require('../../items') as typeof import('../../items'))).usesLeft(item) >= 4)
    .map((item: MinecraftEntity) => item.name + ':' + JSON.stringify(item.enchants || []))
  return [bot.entity.position.floored(), entity.position.floored(), route, [...new Set(tools)].sort().join(',')].join('|')
}
export function rememberUnreachable(session: MinecraftSession, entity: MinecraftEntity): void {
  if (!entity?.position || entity.isValid === false || !pick.aim(session.bot, entity, { range: 16 })?.point) return
  const entries: Map<number, UnreachableContact> = session._ndUnreachable ||= new Map()
  const bot = session.bot, dimension = String(bot.game?.dimension || '')
  for (const [id, entry] of entries) if (bot.entities[id] !== entry.entity || entry.entity.isValid === false || entry.dimension !== dimension) entries.delete(id)
  entries.set(entity.id, { entity, dimension, facts: contactFacts(bot, entity) })
}
function unreachableContact(session: MinecraftSession, entity: MinecraftEntity, visibleRoute?: string): boolean {
  const entries: Map<number, UnreachableContact> | undefined = session._ndUnreachable
  const entry = entries?.get(entity.id), bot = session.bot
  if (!entry) return false
  if (entry.entity !== entity || entity.isValid === false || entry.dimension !== String(bot.game?.dimension || '')) { entries!.delete(entity.id); return false }
  // Hidden movement is not new information about the failed contact.
  if (visibleRoute === undefined && !pick.aim(bot, entity, { range: 16 })?.point) return true
  if (pick.canHit(bot, entity) || contactFacts(bot, entity, visibleRoute) !== entry.facts) { entries!.delete(entity.id); return false }
  return true
}

// Одни и те же видимые противники для выбора укрытия, проверки высоты и спуска.
// Со столба линия взгляда меняется, поэтому не держим старый список сущностей.
export function netherWalkers(session: MinecraftSession): MinecraftEntity[] {
  const bot = session.bot
  const brutes = process.env.ND_BRUTE_GUARD === '1'
  return (guard.meleeFoes(bot, brutes ? 16 : 12) as MinecraftEntity[]).filter(entity =>
    !/^(blaze|magma_cube)$/.test(entity.name || '') &&
    (entity.position.distanceTo(bot.entity.position) <= 12 || brutes && entity.name === 'piglin_brute') &&
    !unreachableContact(session, entity) && !!pick.aim(bot, entity, { range: 16 })?.point)
}

export interface TacticalSnapshot {
  threatLevel: ThreatLevel
  action: string | null
  owner: ControlOwner
  /** Исполнитель уже получил управление и ещё не отпустил его. */
  active: boolean
  replanRevision: number
  requireObservation: boolean
  state: TacticalState | null
  error?: string
}

// S1f (проверка S1e (г), лаборатория s1f-L1: 3 из 3 вызовов охоты второй попытки прерваны рефлексом Shield — снаряд стрелка вдали):
// тело в своём окопе (pearls: bot._ndInFoxhole) — стрелков (гаст, скелет, ифрит) в 8+ бл. держит окоп с крышей, охоту не рвать.
// Ближние и прочие — как прежде. ND_FOXHOLE_HOLD=0 — выкл.
function foxholeHolds (bot: any, hostile: any[]): boolean {
  if (process.env.ND_FOXHOLE_HOLD === '0' || typeof bot._ndInFoxhole !== 'function') return false
  let inside = false
  try { inside = !!bot._ndInFoxhole() } catch {}
  return inside && hostile.every((enemy: any) => enemy.kind === 'enderman' || (/^(ghast|skeleton|stray|bogged|parched|blaze)$/.test(enemy.kind) && enemy.distance >= 8))
}

export function observeTactics(session: MinecraftSession): TacticalState | null {
  const bot = session.bot
  if (!bot?.entity) return null
  session.autopilot?.syncDamageContext?.(bot)
  const preparation = /^(creative|spectator)$/.test(bot.game?.gameMode || '')
  const dimension = String(bot.game?.dimension || '')
  if (preparation || session._tacticalInWallDimension !== undefined && session._tacticalInWallDimension !== dimension) {
    session._tacticalInWallAt = -Infinity; session._tacticalEmbedded = false
  }
  if ((bot.health ?? 0) <= 0 || preparation) return null
  const at: number = clock.now()
  const items: MinecraftEntity[] = bot.inventory.items()
  const shield = bot.inventory.slots[45]?.name === 'shield' && at >= (bot._ndShieldDisabledUntil || 0)
  const weapon = items.some(item => /_(sword|axe)$|^trident$|^mace$|_spear$/.test(item.name) && (itemTools ??= (require('../../items') as typeof import('../../items'))).usesLeft(item) >= 4)
  const targetName = session.current?.target || session.current?.params?.target
  const target = targetName ? (Object.values(bot.entities || {}) as MinecraftEntity[]).find(entity =>
    entity && !isAlly(bot, entity) && (entity.username === targetName || entity.name === targetName || '#' + entity.id === targetName)) : null
  // Whoever hit us in the last 10 s is a threat: a player (stress stand: an attacking diamond player stayed "not
  // threatening") and a neutral mob that combat-safety skips unless it is the target - an angry enderman, piglin or
  // zombified piglin (stress stand v2: 6 of 16 deaths that only the real observation had; S1: 5 deaths by zombified piglins).
  const incident = session.autopilot?.lastHurt
  const sameWorld = !!incident && (incident.dimension === undefined || incident.dimension === dimension)
  const struck = sameWorld && incident.sourceId != null && at - incident.at < 10000 ? bot.entities?.[incident.sourceId] : null
  const friendlyHit = isAlly(bot, struck)
  const attacker = struck && struck !== bot.entity && struck.isValid !== false && !isAlly(bot, struck) && (struck.username || /^(enderman|piglin|zombified_piglin)$/.test(struck.name)) ? struck : null
  const bears: any[] = polarBear.risks(bot, sameWorld ? struck?.id : null)
  const bearRoute = bears.filter(bear => !bear.attacking).map(bear => `${bear.e.id}:${bear.e.position.floored()}:${bear.avoiding}`).sort().join('|')
  if (bearRoute !== (session._ndBearRoute ?? '')) {
    session._ndBearRoute = bearRoute
    if (session.current && !locks.owner(session) && !bot._ndNoMobAvoid) session.updateMovements?.(true)
  }
  // A piglin with an attack target (mob_flags, no gold on us) is a threat on sight, not on its first strike: the shield needs
  // 5 ticks, and a fight that began at 2 blocks took the first 8 hp before it every time (try-lab-ne-piglin 14.10).
  const ground = exitsNear(bot)
  const angry: MinecraftEntity[] = /nether/.test(dimension) && process.env.ND_PIGLIN_SIGHT !== '0'
    ? (guard.meleeFoes(bot, 12) as MinecraftEntity[]).filter(entity => /^(piglin|zombified_piglin)$/.test(entity.name || '') && !!pick.aim(bot, entity, { range: 16 })?.point) : []
  const inspected = safety.inspect(bot, { target: target ?? attacker ?? angry[0] ?? null })
  const hot = guard.hot(bot)
  const seen = new Set<number>()
  const enemies: TacticalEnemy[] = []
  // S4d: the mob that struck in melee within 1.5 s is known without the eye ray - the client gets its id in damage_event
  // (the hurt tilt points at it) and hears it. A zombie the ray missed (at the body, past a block corner) left contact
  // with no foe: "unidentified attacker", CreateDistance 85 and 12 s of run with it hitting the back (s5c-g3-3: 19.5 ->
  // 8.2 -> death; live telemetry 06-07.10: 176 such runs, 8 deaths). Strikes still go only where pick.js sees it.
  const { MOBS, afterArmor, gearOf } = require('../../assess') as typeof import('../../assess')
  const struckMelee = S4D() && sameWorld && incident.sourceId != null && at - incident.at < 1500 && incident.byMob && /mob_attack/.test(String(incident.type || '')) ? incident.sourceId : null
  for (const threat of [...(inspected.threats || []), ...(hot ? [{ id: hot.e.id, distance: hot.e.position.distanceTo(bot.entity.position) }] : []),
    ...angry.map(entity => ({ id: entity.id, distance: entity.position.distanceTo(bot.entity.position) })),
    ...bears.filter(bear => bear.visible && bear.attacking && polarBear.canReach(bot, bear.e)).map(bear => ({ id: bear.e.id, distance: bear.d }))]) {
    const entity: MinecraftEntity | undefined = bot.entities[threat.id]
    if (!entity?.position || entity.isValid === false || seen.has(entity.id)) continue
    const unseen = !pick.aim(bot, entity, { range: entity.name === 'polar_bear' && polarBear.enabled() ? 32 : 16 })?.point
    if (unseen && !(entity.id === struckMelee && threat.distance <= 4.5)) continue
    seen.add(entity.id)
    // Ведьма кидает зелья вреда/яда (indirect_magic): урон игнорирует броню, поэтому не занижаем hit по afterArmor (W11, Slot 4).
    const hit = entity.name === 'witch'
      ? Math.max(typeof threat.hit === 'number' ? threat.hit : 0, MOBS.witch?.dmg ?? 6)
      : threat.hit
    // Все источники наблюдений проходят один и тот же отказ сближения.
    // Видимый стрелок остаётся доступен радару замаха и снарядов.
    const engage = unseen || entity.id === struckMelee || !unreachableContact(session, entity, ground.signature)
    enemies.push({ id: entity.id, kind: entity.name || entity.username, distance: threat.distance,
      player: !!entity.username, threatening: engage, ...(typeof hit === 'number' ? { hit } : {}), ...(unseen ? { unseen: true } : {}) })
  }
  // Субтитры дают фон риска, без чтения координат скрытого моба. Попадание
  // и видимый снаряд сохраняют свои независимые подтверждения контакта.
  let heardCloseHostile = false
  try {
    const heardMap = heardEntities(bot, { sinceMs: 3000 })
    const AUDIBLE_HOSTILE = /^(creeper|piglin_brute|hoglin|zoglin|wither_skeleton|zombie|zombie_villager|husk|spider|cave_spider|skeleton|stray|bogged|parched|blaze|ghast|vindicator|pillager|drowned|witch|phantom)$/
    const AUDIBLE_HEAVY = /^(creeper|piglin_brute|hoglin|zoglin|wither_skeleton)$/
    for (const [id, info] of heardMap.entries()) {
      if (!info || info.kind !== 'mob' || !AUDIBLE_HOSTILE.test(info.who || '')) continue
      const closeBand = info.band === 'рядом' || (info.band === 'близко' && AUDIBLE_HEAVY.test(info.who || ''))
      if (!closeBand) continue
      heardCloseHostile = true
      if (seen.has(id)) continue
      const point = hearPoint(bot, info)
      if (!point) continue
      seen.add(id)
      enemies.push({ id, kind: info.who, distance: bot.entity.position.distanceTo(point),
        player: false, threatening: false, unseen: true })
    }
  } catch {}
  // Visible aggroed (creepy) Enderman within 12 blocks is an immediate lethal threat even before its first hit (W6-3).
  for (const entity of Object.values(bot.entities || {}) as MinecraftEntity[]) {
    if (!entity?.position || entity.isValid === false || seen.has(entity.id) || !isEndermanCreepy(bot, entity)) continue
    const distance = entity.position.distanceTo(bot.entity.position)
    if (distance > 12 || !pick.aim(bot, entity, { range: 14 })?.point) continue
    seen.add(entity.id)
    enemies.push({ id: entity.id, kind: 'enderman', distance, player: false, threatening: true })
  }
  // Nearby players are observable facts; they become threats only after an attack or an explicit fight.
  for (const entity of Object.values(bot.entities || {}) as MinecraftEntity[]) {
    if (!entity?.username || entity === bot.entity || seen.has(entity.id) || !entity.position || isAlly(bot, entity)) continue
    const distance = entity.position.distanceTo(bot.entity.position)
    if (distance <= 16) enemies.push({ id: entity.id, kind: entity.username, distance, player: true, threatening: false, ...((session._ndFoes as string[] | undefined)?.includes(entity.username) ? { foe: true } : {}) })
  }
  let incoming: MinecraftEntity[] = []
  try { incoming = (threats ??= (require('../../threats') as typeof import('../../threats'))).incoming(bot).filter((p: MinecraftEntity) => p.ticks <= 10) } catch {}
  const incomingProjectiles = incoming.length
  // S4d: a shooter past the 16-block horizon that is shooting at the body (a shot in flight, or a hit by a shot in 3 s) is in
  // plain sight up to its reach (flee.DOCTRINE, jar: blaze 48, ghast 64). Blind to blazes at 17-48 on a fortress bridge, the
  // tactics read the fireballs as "an unidentified attacker" and ran (CreateDistance 85) instead of shielding them: natives
  // s4d-smoke bridge, both arms, burned to death / 5 hp.
  // The shot is remembered past the fire it lit: each burning tick (on_fire, no source) replaces autopilot.lastHurt, and
  // the blazes left the list between volleys (natives s4d-ab bridge: CreateDistance "from nobody" while burning).
  if (sameWorld && !friendlyHit && incident.byMob && !/mob_attack/.test(String(incident.type || ''))) session._tacticalShotAt = Math.max(session._tacticalShotAt ?? -Infinity, incident.at)
  const shot = at - (session._tacticalShotAt ?? -Infinity) < 3000
  if (S4D() && (incomingProjectiles > 0 || shot)) {
    for (const h of flee.hostilesAround(bot, 64) as Array<{ e: MinecraftEntity; doc: { range?: number }; d: number }>) {
      if (seen.has(h.e.id) || !h.doc.range || h.d <= 16 || h.d > h.doc.range || h.e.isValid === false || !pick.aim(bot, h.e, { range: h.d + 1 })?.point) continue
      seen.add(h.e.id)
      enemies.push({ id: h.e.id, kind: h.e.name, distance: h.d, player: false, threatening: true })
    }
  }
  // Only line-of-sight enemies already admitted above; no hidden source coordinates or PvP policy changes.
  // Зелья ведьмы (яд/замедление/вред) обходят и броню, и щит — считаем её опасным стрелком до 12 бл. даже со щитом (W11).
  const overworldNoPvp = dimension.replace(/^minecraft:/, '') === 'overworld' && !enemies.some(e => e.player)
  const rangedBows = process.env.ND_OW_DEATH_RANGED === '1' && overworldNoPvp && !shield
    ? enemies.filter(e => e.threatening && !e.unseen && /^(skeleton|stray|bogged|parched)$/.test(e.kind) &&
      !Object.hasOwn((require('../../assess') as typeof import('../../assess')).WEAPON, String(bot.entities[e.id]?.equipment?.[0]?.name || ''))) : []
  const rangedWitches = overworldNoPvp
    ? enemies.filter(e => e.threatening && !e.unseen && e.kind === 'witch' && e.distance <= 12) : []
  const rangedApproach = [...rangedBows, ...rangedWitches]
  const owRangedApproachHp = rangedApproach.length ? rangedApproach.reduce((hp, e) => hp +
    (e.hit ?? MOBS[e.kind].dmg) * Math.ceil(Math.max(0, e.distance - 3) / 4.3 / MOBS[e.kind].every), 0) : undefined
  const dryMountedBoat = mountedBoatDry(bot)
  const lava = !dryMountedBoat && inLava(bot)
  const climbGoal = syncLavaClimbGoal(session)
  const lavaEscapePending = !!(climbGoal && !climbGoal.failed && at < climbGoal.deadline)
  let refuge: MinecraftEntity | null = null
  // Geometry is cached by TacticalSystem; avoid this scan when there is no incident to solve.
  // A ghast in sight with a drop behind the body (no floor 4 down or lava within 4 blocks away from it): its blast throws the body
  // 2-3 blocks, and from a ledge over the lava sea that is the death (c2-6-1 14.10: 20 fireballs swatted at y 82, the 20th threw
  // the body into the lava at y 28; b16-5-2: the same through a floor the blast broke). A sealed box stops the shot and its throw.
  // Any ghast in sight within 64 counts, not only one already shooting (c15-7-1 14.10: the first fireball at y 71 over the lava
  // sea - the swat missed, the blast threw the body 44 blocks down into the lava).
  const ghastEdgeRaw = /nether/.test(dimension) && process.env.ND_GHAST_EDGE !== '0' && (Object.values(bot.entities || {}) as MinecraftEntity[]).some(entity =>
    entity?.name === 'ghast' && entity.position && entity.isValid !== false && entity.position.distanceTo(bot.entity.position) <= 64 &&
    dropBehind(bot, entity.position) && !!pick.aim(bot, entity, { range: 66 })?.point)
  const witchNear = enemies.some(enemy => enemy.threatening && !enemy.unseen && enemy.kind === 'witch' && enemy.distance <= 12)
  if (!lava && !lavaEscapePending && (process.env.ND_TACTICS_WATER_HURT === '1' && session._tacticalWaterEscape && bot.entity.onGround || ghastEdgeRaw || enemies.some(enemy => enemy.threatening) && (bot.health < 16 || inspected.action !== 'fight' || owRangedApproachHp !== undefined || witchNear || !weapon && enemies.some(enemy => enemy.threatening && enemy.kind === 'enderman')))) {
    try { refuge = survival.refugeLook(session, { radius: 16 }) } catch {}
  }
  // W196 (w195-l25/slot-2@27m: 3x 3..7-tick BlockOff at hp=20->20 aborting bastion on ghastEdge while already in cover):
  // when the body is already inside a covered pocket/tunnel (refuge.pocket), a ghast fireball cannot throw it off an open ledge.
  const ghastEdge = ghastEdgeRaw && !refuge?.pocket
  let fireResistance = false
  const hasMobEffect = (name: string, pascal: string): boolean => {
    const eff = bot.registry?.effectsByName?.[name] || bot.registry?.effectsByName?.[pascal]
    return !!(eff && bot.entity.effects?.[eff.id])
  }
  fireResistance = hasMobEffect('fire_resistance', 'FireResistance')
  // Выпитая телом огнестойкость по часам (blaze.ts frByClock): эффект тела клиент не всегда видит (16.10).
  if (!fireResistance && bot._ndFrUntil && clock.now() < bot._ndFrUntil) fireResistance = true
  const wither = hasMobEffect('wither', 'Wither')
  const poison = hasMobEffect('poison', 'Poison')
  const burning = !!(bot.entity.metadata?.[0] & 1)
  // Contact heat sets neither the burning bit nor isInLava. Sample the real
  // support surface: a campfire holds the feet at its fractional top (.4375).
  const floorHit = sameWorld && (incident.type === 'hot_floor' || incident.type === 'campfire') &&
    at >= incident.at && at - incident.at < 1000 && bot.entity.onGround && !dryMountedBoat && !fireResistance
  const support = floorHit ? hotSupport(bot) : null
  const hotFloor = !!support && (incident.type === 'hot_floor' ? support === 'magma_block' : support === 'campfire' || support === 'soul_campfire')
  const creeper = process.env.ND_CREEPER_DODGE === '0' ? null : (autopilot ??= (require('../../autopilot') as typeof import('../../autopilot'))).creeperNeed(bot)
  const blast = blastNear(bot, 2)
  const instant = actionableInstantBlasts(bot, session._ndFoes)
  const chainTnt = !blast?.alarm && tntCharges(bot).some(c => c.position.distanceTo(bot.entity.position) <= TNT_REACH + 1)
  const blastKind: TacticalState['blast'] = blast?.alarm ? blast.kind : instant.length ? instant[0].kind : chainTnt ? 'tnt' : blast?.kind ?? null
  // The alarm is the blast reach; the 2 blocks past it only keep a fight from walking back into it (TNT: Fight>Dodge>Fight).
  const blastAlarm = !!blast?.alarm || instant.length > 0 || chainTnt
  const babyKey = bot.registry?.entitiesByName?.piglin?.metadataKeys?.indexOf('is_baby') ?? -1
  // Only a brute fight needs witnesses: the raycasts run every 150 game ms (4 ms of wall time at 750 TPS).
  const piglinWitnesses = enemies.some(enemy => enemy.threatening && enemy.kind === 'piglin_brute') &&
    (Object.values(bot.entities || {}) as MinecraftEntity[]).some(entity => entity?.name === 'piglin' &&
    entity.position && entity.isValid !== false && entity.position.distanceTo(bot.entity.position) <= 16 &&
    !(babyKey >= 0 && entity.metadata?.[babyKey] === true) && !!pick.aim(bot, entity, { range: 16 })?.point)
  // Walkers of the Nether the shield duel does not answer (ne-guard.bigMelee) near: the guard's hole two down, or the hole or pillar
  // it is in already. A pillar is no first answer: knockback throws the body off the cell mid-climb ("did not jump up", c4: brute
  // 7 of 8 deaths); without diggable ground the box stays the refuge. Not blazes or magma cubes (they fly or jump up to it); not
  // in sight of piglins when our gold keeps them calm - a strike at a brute there turns them (S1, s1-full46/49).
  let netherHide = false
  if (/nether/.test(dimension) && process.env.ND_NETHER_HIDE !== '0') {
    try {
      const near = netherWalkers(session)
      // Capture the observed brute before the tactic seals away the eye ray.
      if (process.env.ND_BRUTE_MEMORY === '1' && near.some(entity => entity.name === 'piglin_brute')) (require('../../brute-memory') as typeof import('../../brute-memory')).observe(bot, true)
      const gold = [5, 6, 7, 8].some(slot => /^golden_/.test(bot.inventory.slots[slot]?.name || ''))
      // The hole goes down before they arrive: dug with a walker at the body it lets them into the shaft before the plug (c10:
      // three piglins at 3 blocks, the plug failed in 6 of 8 holes, 8 deaths). At the body the shield duel and the run stay.
      // A brute, a hoglin or a zoglin from 3.5 blocks; a crowd of three only from 6 (piglins run faster than the hole goes down:
      // c12, 2 swords and a crossbow from 7 blocks - 12 deaths of 12 in the hole, 4 of 8 with the duel and the run in c2).
      // A brute or a hoglin is met from 12 blocks (c15-7-2 14.10: a box against a hoglin at 11, 12 -> 0); a crowd counts in 8.
      const distance = (entity: MinecraftEntity) => entity.position.distanceTo(bot.entity.position)
      const nearest = Math.min(...near.map(distance))
      const heavy = near.some(entity => guard.hideFrom(bot, entity.name || ''))
      const crowd = near.filter(entity => distance(entity) <= 8)
      const bruteGuard = process.env.ND_BRUTE_GUARD === '1' && near.some(entity => entity.name === 'piglin_brute')
      // Когда высота уже защищает, стражу нужен только доступный с неё удар.
      // Дальний противник за пределами боя не повод снова строиться или сидеть.
      netherHide = near.length > 0 && (heavy || crowd.length > 0 && guard.bigMelee(bot, crowd, null, { lowHp: false, walkers: true })) && (!(gold && piglinWitnesses) || bruteGuard) &&
        (guard.above(bot, near) ? near.some(entity => pick.canHit(bot, entity)) : nearest > (heavy ? 3.5 : 6) && (guard.holeFits(bot) && holeFastEnough(bot, nearest) || bruteGuard &&
          (guard.pillarFits(bot) || !!refuge?.cell && refuge.canBreakOut))) ||
        !!session._ndHideCtl && !session._ndHideCtl.aborted
    } catch {}
  }
  const recentHit = sameWorld && !friendlyHit && at - incident.at < 1500 && incident.byMob && incident.at > (session._tacticalRetreatSafeAt ?? -Infinity)
  const current = session.current?.name || ''
  const owWater = movement.owDeathWaterOn(bot)
  const waterSafety = process.env.ND_TACTICS_WATER_HURT === '1' || owWater
  const wetBody = waterSafety ? !dryMountedBoat && movement.inWater(bot) : !!bot.entity.isInWater
  const breathBlock = waterSafety ? bot.blockAt(pick.eyeOf(bot)) : null
  const breathing = !!breathBlock && breathBlock.boundingBox === 'empty' && (!movement.waterCell(breathBlock) || breathBlock.name === 'bubble_column')
  const safeSupport = waterSafety && bot.entity.onGround && bot.blockAt(bot.entity.position.offset(0, -0.2, 0))?.boundingBox === 'block' && (!wetBody || breathing)
  const clearAir = breathing && (bot.oxygenLevel ?? 20) >= 18 && !hot && !recentHit && !enemies.some(enemy => enemy.threatening)
  if (!waterSafety || safeSupport || clearAir || session._tacticalWaterWorld !== dimension) session._tacticalWaterEscape = false
  session._tacticalWaterWorld = dimension
  const drownedInWater = owWater && (!weapon || (inspected.ourArmor || 0) < 6 || (bot.health ?? 20) <= 10) &&
    enemies.some(enemy => enemy.threatening && enemy.kind === 'drowned' && enemy.distance <= 12)
  if (waterSafety && wetBody && !safeSupport && (drownedInWater || recentHit && (owWater || /^(structure|mine|explore)$/.test(current)))) session._tacticalWaterEscape = true
  const hostile = enemies.filter(enemy => enemy.threatening)
  const contact = !!hot || !!recentHit || hostile.some(inContactRange)
  const fall = !lava && !dryMountedBoat && (bot._ndClutch?.lastDecision?.action === 'clutch' || bot._ndClutch?.lastDecision?.action === 'water' || !!bot._ndFallGuard?.placed)
  const control = locks.owner(session)
  const emergencyController = !lava && !!(control?.owner === 'Emergency' && control.source === 'fall-controller' && !bot.entity.onGround && !dryMountedBoat)
  const lavaAhead = !dryMountedBoat && !fall && !emergencyController && lavaFallFloor(bot) !== null
  const aerialCombat = !!(bot._ndDescend || bot._ndSmashNow || bot.entity.elytraFlying || bot._ndAerialRecovering?.())
  const boatEncounter = bot._ndEndermanBoatEncounter
  let protectedBoat = false
  if (current === 'pearls' && boatEncounter && boatEncounter.expiresAt >= at &&
      bot.entities[boatEncounter.boatId] && hostile.every(enemy => enemy.id === boatEncounter.targetId)) {
    try { protectedBoat = boatEncounter.safe() === true } catch {}
  }
  let embedded = false
  try {
    const buried = session.autopilot?.buriedBy(bot)
    const confirmed = at - (session._tacticalInWallAt ?? -Infinity) < 2000 || at - (session._tacticalTeleportAt ?? -Infinity) < 1500
    // Lava deals 4 HP / 0.5s (4x faster than in_wall) and Overworld water_bucket quenches it immediately (W13-3a, Slot 2):
    // once the head block is dug (buried.block == null, stale 2s in_wall receipt) or water quench is ready in lava, yield to lava escape.
    const lavaOverridesBurial = lava && !fireResistance && (!buried?.block || canQuenchLava(bot))
    // Teleport/damage proves the cause; geometry ends the incident, including slow server-confirmed digs.
    embedded = !!buried && !lavaOverridesBurial && (session._tacticalEmbedded === true || confirmed)
    session._tacticalEmbedded = embedded
  } catch {}
  const portalId = bot.registry?.blocksByName?.nether_portal?.id
  let portal = false
  if (portalId !== undefined && !fall && bot.health >= 10 && bot.health < 12) {
    try { portal = !!bot.findBlock({ matching: portalId, maxDistance: 4 }) } catch {}
  }
  const choice = refuge ? survival.chooseRefuge(refuge) : null
  const shelter = choice?.how === 'box' || choice?.how === 'niche' ? 'BlockOff' : choice?.how === 'pillar' ? 'PillarUp' : choice?.how === 'hole' ? 'DigDown' : choice?.how === 'pocket' ? 'Hide' : null
  // Every dig/sink is priced by the hits of the walkers that reach the body meanwhile (state.digDownCost). The open
  // three-block shaft admits an Enderman until its roof closes: with one near, the supported roof is part of the dig.
  const enderman = enemies.some(enemy => enemy.threatening && enemy.kind === 'enderman')
  const digDownMs = shelter === 'DigDown' && refuge?.hole ? refuge.hole.ms + (enderman ? (require('../../fortify') as typeof import('../../fortify')).refugeBuildMs({ blocks: 1, roofSolid: false, leans: true }) : 0) : undefined
  // У netherHide отдельный исполнитель, который может уйти в нору вместо подъёма.
  const buildMs = shelter === 'PillarUp' && !netherHide ? (refuge?.hoglinPillar ?? refuge?.pillar)?.ms
    : shelter === 'BlockOff' && /overworld/.test(dimension) ? survival.buildMsOf(refuge, choice!.how) : undefined
  const { buildCostHp, shelterMs, digDownCostHp } = shelterCost(shelter, digDownMs ?? buildMs, hostile)
  const rescue = lava || lavaEscapePending || hotFloor || burning && !fireResistance ? lavaCapabilities(session) : { potion: false, climb: false, exit: '' }
  const air = lava || lavaAhead ? createEmergencyEscape(bot, { away: () => bot.entities[hostile[0]?.id]?.position }).snapshot() : { flightReady: false, pearlReady: false, landing: null }
  const webBoat = lava && !!webBoatPlan(session)
  const boatLavaHop = lava && boatHopAvailable(bot)
  const repel = fireResistance && (lava || lavaEscapePending) && weapon && hostile.some(enemy =>
    enemy.distance <= 3 && !!pick.aim(bot, bot.entities[enemy.id], { range: 3.2 })?.point)
  session._tacticalExitGeometry = ground.signature + '|' + rescue.exit + '|' + [portal, rescue.potion, rescue.climb, air.flightReady, air.pearlReady, webBoat, boatLavaHop].join(',')
  // S5e (07.10): спуск к крепости и штрек к комнате (навык stronghold под землёй, без неба) — бег из шахты/лестницы в соседнюю
  // пещеру уводил тело вниз (s5d-T-1: падение 24 бл. на капельник; T-7: бег до y −11, хп 20 → 9; R-8: бег до хп 2, скелет).
  // Здесь бег — не выход: бой у тела, заслон/коробка, щит (кандидаты без escapeRoute). Лава, падение, утопление — как прежде.
  // ND_SHAFT_STAND=0 — прежнее.
  let shaftStand = false
  if (current === 'stronghold' && process.env.ND_SHAFT_STAND !== '0' && /overworld/.test(dimension) && !lava && !burning) {
    try { const here = bot.blockAt(bot.entity.position.floored()); shaftStand = !!here && here.skyLight === 0 } catch {}
  }
  const oxygenLevel = typeof bot.oxygenLevel === 'number' && Number.isFinite(bot.oxygenLevel) ? bot.oxygenLevel : 20
  const submerged = !dryMountedBoat && movement.inWater(bot)
  const eyeAt = typeof pick.eyeOf === 'function' ? pick.eyeOf(bot) : bot.entity.position.offset(0, 1.62, 0)
  const headInWater = submerged && movement.waterCell(bot.blockAt(eyeAt))
  let waterCeilingBlocked = false
  if (headInWater) {
    const eyeCell = eyeAt.floored()
    for (let dy = 1; dy <= 3; dy++) {
      const above = bot.blockAt(eyeCell.offset(0, dy, 0))
      if (!above) break
      if (above.boundingBox === 'block' && !movement.waterCell(above)) { waterCeilingBlocked = true; break }
      if (above.boundingBox === 'empty' && !movement.waterCell(above)) break
    }
  }
  const drowning = submerged && (oxygenLevel <= (session._airManaged ? 4 : 8) || !session._airManaged && oxygenLevel <= 10 && waterCeilingBlocked)
  const criticalAir = submerged && (bot.health ?? 20) > 0 && (
    oxygenLevel <= (session._airManaged ? 2 : 4) ||
    !session._airManaged && oxygenLevel <= 6 && waterCeilingBlocked
  )
  let inWeb = false
  try { inWeb = (require('../../hazards') as typeof import('../../hazards')).webCells(bot).length > 0 } catch {}
  const cloudRadius = (e: MinecraftEntity): number => {
    const keys: string[] = bot.registry?.entitiesByName?.area_effect_cloud?.metadataKeys || []
    const idx = keys.indexOf('radius')
    const raw = idx >= 0 ? e.metadata?.[idx] : e.metadata?.[8]
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.min(8, raw) : 3
  }
  const inCloud = !dryMountedBoat && (Object.values(bot.entities || {}) as MinecraftEntity[]).some(e => {
    if (e?.name !== 'area_effect_cloud' || !e.position || e.isValid === false) return false
    const me = bot.entity.position
    const dy = me.y - e.position.y
    if (dy < -1.8 || dy > 1.5) return false
    const r = cloudRadius(e)
    const horiz = Math.hypot(me.x - e.position.x, me.z - e.position.z)
    if (horiz > r + 0.5) return false
    return horiz <= 1.5 || !!pick.aim(bot, e, { range: r + 2 })?.point
  })
  const blocksCount = refuge?.blocks ?? (pack ??= (require('../../pack') as typeof import('../../pack'))).buildCount(bot, /nether/.test(dimension) ? 'the_nether' : 'overworld')
  const pearlsOwn = current === 'pearls' &&
    (process.env.ND_HUNT_OPEN_GROUND === '1' && (!session.current?.params?.style || ['foxhole', 'tunnel'].includes(session.current.params.style)) ? ownsHuntCover(session) : !!session.current?.params?.style) &&
    process.env.ND_PEARLS_OWN !== '0' && hostile.length > 0 && (hostile.every(enemy => enemy.kind === 'enderman') || foxholeHolds(bot, hostile))
  const feetCell = bot.entity.position.floored()
  const bruteOnPortalApproach = current === 'portal' && session.current?.params?.mode === 'enter' && dimension === 'the_nether' &&
    hostile.some(enemy => enemy.kind === 'piglin_brute' && enemy.distance <= 10 && !enemy.unseen && meleeReachable(enemy)) &&
    ![feetCell, feetCell.offset(0, 1, 0)].some(p => bot.blockAt(p)?.name === 'nether_portal')
  const underTwoHigh = bot.blockAt(feetCell.offset(0, 2, 0))?.boundingBox === 'block'
  const hostileEndermanNear = !/end/i.test(dimension) &&
    hostile.some(enemy => enemy.kind === 'enderman' && enemy.distance <= 12)
  const endermanExposed = hostileEndermanNear && !underTwoHigh && !dryMountedBoat && !lava && !fall && !emergencyController && !wetBody && !pearlsOwn && !protectedBoat &&
    (!!findTwoHighOverhang(bot, feetCell) || blocksCount >= canopyNeededBlocks(bot, feetCell))
  // Уворот тела ведёт обычный обстрел параллельно делу; в спидране не глушим уровень 2 тактики,
  // если уворот сам не смог действовать (active === false), есть netherHide/ghastEdge, услышан ближний враг
  // или подходит ближний не-стрелок в 12 бл. (P0-S1).
  const pe = bot._ndProjectileEvasion
  const peGuard = pe?.guard
  const arenaOrPvp = !!session.current?.params?.arena || !!session.tempo || enemies.some(enemy => enemy.player)
  let owGuard: TacticalState['owGuard'] = peGuard !== undefined ? peGuard : rangedGuard(bot, enemies, incoming, { allDimensions: true })
  // На ближней дистанции пяти тиков до блока щита может уже не остаться
  // к моменту второго замера шара. Видимый заряд даёт направление заранее.
  if (shield && !fireResistance && !arenaOrPvp && !hotFloor && !drowning && !lava && !inCloud && !wetBody) {
    const ball = incoming.find(p => p.name === 'small_fireball' && p.entity?.position)
    if (ball || enemies.some(e => e.kind === 'blaze' && !e.unseen)) {
      const radar = require('../../blaze/radar') as typeof import('../../blaze/radar')
      const from = enemies.filter(e => e.kind === 'blaze' && !e.unseen && e.distance <= radar.NEAR)
        .sort((a, b) => a.distance - b.distance).map(e => bot.entities[e.id])
        .find(e => e?.position && radar.chargedNow(bot, e) && radar.seesMe(bot, e))
      // Поздний замер сам по себе даёт только направление для уже
      // поднятого щита. Срывать ради него стройку бессмысленно.
      if (from && !owGuard || ball && (ball.ticks > RAISE_TICKS || locks.owner(session)?.source === 'Shield')) {
        const source = ball?.entity ?? from
        const armor = gearOf([5, 6, 7, 8].map(slot => bot.inventory.slots[slot]))
        owGuard = { id: source.id, kind: source.name, point: ball ? source.position.clone() : radar.blazeEye(source),
          preventableHp: afterArmor(MOBS.blaze.dmg, armor.armor, armor.tough) }
      }
    }
  }
  const peEngaged = pe?.active !== false
  const approachingMelee = !arenaOrPvp && hostile.some(enemy => enemy.distance <= 12 && meleeReachable(enemy) &&
    !/^(skeleton|stray|bogged|parched|ghast|blaze|pillager)$/.test(enemy.kind) &&
    Math.abs((bot.entities[enemy.id]?.position?.y ?? Infinity) - bot.entity.position.y) < 4)
  const projectileWork = !!current && !session.current?.ctl?.aborted && !!pe?.pressure && (arenaOrPvp || peEngaged && !netherHide && !ghastEdge && !approachingMelee && !heardCloseHostile) &&
    (bot.health ?? 0) > (session.cfg?.lowHealth ?? 8) &&
    !hot && !burning && !hotFloor && !lava && !inWeb && !inCloud && !endermanExposed && !drowning && !criticalAir && !bears.length && !(recentHit && /^(mob_attack|player_attack)$/.test(String(incident.type))) &&
    !hostile.some(enemy => enemy.distance <= 4.5 && meleeReachable(enemy) && Math.abs((bot.entities[enemy.id]?.position?.y ?? Infinity) - bot.entity.position.y) < 2.5)
  const edible = !!foodActions.bestFood(bot, session.mcData ?? bot.registry)
  const foodNow = bot.food ?? 20
  const healthNow = bot.health ?? 20
  const hungry = edible && !arenaOrPvp && !lava && !lavaAhead && !fall && !emergencyController && !wetBody &&
    current !== 'eat' && !session.eating && (!bot.currentWindow || healthNow <= 10 || foodNow <= 0) &&
    (foodNow <= 12 || healthNow < 16 && foodNow < 18 || foodNow <= 0)
  let cookMs: number | undefined
  if (hungry && healthNow < 16 && session.playPolicy?.mode === 'speedrun' && dimension === 'overworld' &&
      !contact && !hostile.length && !heardCloseHostile && !incomingProjectiles && !burning && !poison && !wither) {
    const duration = cookForRegenMs(items as Array<{ name: string; count: number }>, (session.mcData ?? bot.registry).foodsByName, foodNow)
    if (duration && (bot.time?.timeOfDay + duration / 50) < (require('../../bedtime') as typeof import('../../bedtime')).DUSK_FROM) cookMs = duration
  }
  // Armed melee duel against a non-swelling creeper at sword reach (<=3.3): let fight land its knockback swing
  // instead of aborting with 0 swings; the instant the creeper starts swelling, explosion=true fires Level-4 Dodge (W8-3b).
  const creeperDuel = /^(fight|retaliate|defend)$/.test(current) && !session.current?.ctl?.aborted && weapon && !!creeper && !creeper.swelling
  return { dimension, at, health: healthNow, food: foodNow, armor: inspected.ourArmor || 0, polarBear: polarBear.plan(session, bears),
    weapon, shield, owRangedApproachHp,
    enemies, incomingProjectiles, owGuard, burning, hotFloor, wither, poison, hungry, cookMs, lava, lavaAhead, fireResistance,
    explosion: !!(creeper && (creeper.swelling || !creeperDuel && creeper.d <= 3.3)) || blastAlarm, blast: blastKind, dangerousFall: !!fall, emergencyController,
    waterEmergency: movement.owAirEmergency(bot), inWater: wetBody, oxygenLevel, waterCeilingBlocked, drowning, criticalAir, waterEscape: !!session._tacticalWaterEscape, inWeb, inCloud, endermanExposed, piglinWitnesses, cover: !!refuge?.pocket, portal, escapeRoute: !fall && ground.route && !shaftStand && !(clock.now() < (session._ndCoverUntil || 0)),
    blocks: blocksCount,
    water: !/nether/.test(dimension) && items.some(item => item.name === 'water_bucket'),
    edible, canFight: hostile.length > 0 && (sustainableFight(inspected, bot.health ?? 0) || repel), contact, heardCloseHostile,
    // PvP-дуэль (pvp.duel держит session.tempo) ведёт бой сама: щит, лечение и укрытие у неё свои; Shield тактики
    // снимал ей путь и управление (s7 06.10, булава на булаву при 750: 10/10 ничьих, 0 махов). Уровень ≥3 — как прежде.
    // blaze (s1 06.10): навык у спавнера сам ведёт бой — лук, отдых за углом, коробка, огнестойкость; Fight тактики по
    // ифриту давал «взмахов 0, не достать» и рвал навык (s1-post01b/s1-post02: TACTICAL ×20, смерть). Уровень ≥3 — как прежде.
    // portal (s1 06.10): вход в портал — сам уход от угрозы (4 с в раме); Fight тактики рвал его у самого портала, и тело с 5
    // стержнями и 10 очами гибло в 1 бл. от рамы (s1-LG-10: «прервано у портала», смерть через 7 мин). Уровень ≥3 — как прежде.
    // Только mode=enter: cast/build у лавы с мобами — обычная работа, её тактика прерывает (s1c 06.10, замечание проверки).
    // bastion (s1c 06.10): навык сам ведёт угрозы бастиона — заложиться в своём ходе (hunker), брут (bruteDefense), ne-guard, бой с
    // напавшим; уровень <3 тактики рвал его 96 раз в 27 std-прогонах (s1-S*, s1c-A/B: 256 мин прерванных вызовов, каждый —
    // новый подход и укрытие), а Fight/LastStand тактики в яме злил пиглинов (COORD 19:10, 23:06). Уровень ≥3 — как прежде.
    // S4d (граница с навыком blaze, COORD 07.10): навык ведёт бой с ифритами, а ходячий не-ифрит вплотную (иссушитель, куб
    // магмы, брут) — не его бой: s1c-A-5 — «slain by Wither Skeleton» у спавнера, 40 с без единой строки тактики.
    // S5d (07.10): одни чешуйницы/эндермиты при броне ≥ 10 (спавнер портальной комнаты, заражённый кирпич; удар 1) — работа навыка
    // идёт: Fight тактики по ним сквозь решётку «acted:false, cancelled» ×100+ 25 игр. мин (s5d-p6-1), обрыв fill и еды у комнаты —
    // БЛОКЕР «hunger 6/18» при 16 стейках (s5d-p6-2). Только пока хп ≥ 16: рой (6 чешуйниц ≈ 2.8 хп/с по железу) — бой тактики
    // (s5d-p7-2: fill под роем, 20 → 0 за 8 с, «slain by Silverfish»). Уровень ≥3 — как прежде.
    // S1e (07.10): охота на эндерменов (pearls hunt) сама ведёт бой с ними — окоп под крышей, штрек, дуэль со щитом, лодка; Fight
    // тактики по эндермену рвал её («reflex: действие прервано» в каждом вызове лаборатории s1e-L0: крыша окопа не вставала, дуэль
    // без хозяина — 3 эндермена, смерть). Только пока в угрозе одни эндермены; уровень ≥3 — как прежде. ND_PEARLS_OWN=0 — выкл.
    // Осмотр бастиона не защищает от гаста: щит и укрытие должны прервать открытую вышку. И от стрелков (скелеты долины душ,
    // ифриты): ход навыка к бастиону на них не отвечает — 6 стрел за 5 с, 20 → 0 хп без щита (b2-5-1 14.10).
    // W17C-4: открытый бартер (pearls mode=seek/barter) сам ведёт уход от брутов (FOE_R=20) и торг с пиглинами:
    // не обрывать его на 20 HP по некритичным угрозам (w17b-l2-bastion-fresh s1: 8× TACTICAL с 36 слитками),
    // оставляя прерывание при hp < 12, стрелках (гаст/скелет/ифрит) или бруте/хоглине ближе 10 бл. (и L3/L4 авариях).
    // W196 (w195-l25/slot-4@38..68m: 7x Fight/LastStand TACTICAL at hp=20->20 aborting sealed bastion over 1 skeleton@4):
    // keep b2-5-1 protection (unshielded/unsealed, hit, incoming arrow, hp<16, ghast/blaze), but do not abort a healthy
    // shielded/sealed bastion skill over a non-hitting Soul Sand Valley skeleton at full HP.
    niche: /nether/.test(dimension) && !!refuge?.niche && refuge.blocks >= 2, netherHide, ghastEdge,
    buildCostHp, shelterMs,
    shelter, digDownCostHp, protectedEncounter: projectileWork || !!session._refugeBuild && (session._refugeBuild === session.current?.ctl || session._refugeBuild === locks.owner(session)?.ctl) && !session._refugeBuild.aborted || current === 'pearls' && /^(seek|barter)$/.test(String(session.current?.params?.mode || '')) && (bot.health ?? 0) >= 12 && !hostile.some(enemy => /^(ghast|skeleton|stray|bogged|parched|blaze)$/.test(enemy.kind) || (/^(piglin_brute|hoglin|zoglin)$/.test(enemy.kind) && enemy.distance <= 10)) || current === 'pearls' && (process.env.ND_HUNT_OPEN_GROUND === '1' && (!session.current?.params?.style || ['foxhole', 'tunnel'].includes(session.current.params.style)) ? ownsHuntCover(session) : !!session.current?.params?.style) && process.env.ND_PEARLS_OWN !== '0' && hostile.length > 0 && (hostile.every(enemy => enemy.kind === 'enderman') || foxholeHolds(bot, hostile)) || current === 'dragon' || current === 'blaze' && (process.env.ND_BLAZE_WORLD_STATE === '0' || !!session._blazeCombatCtl && session._blazeCombatCtl === session.current?.ctl) && !(S4D() && hostile.some(enemy => enemy.kind !== 'blaze' && !(process.env.ND_BLAZE_MELEE !== '0' && /^(wither_skeleton|magma_cube)$/.test(enemy.kind)) && !enemy.player && enemy.distance <= 4.5 && meleeReachable(enemy))) || current === 'bastion' && !hostile.some(enemy => /^(ghast|blaze)$/.test(enemy.kind) || (/^(skeleton|stray|bogged|parched)$/.test(enemy.kind) && ((bot.health ?? 0) < 16 || !(shield || !!session.current?.params?.sealed) || recentHit || incomingProjectiles > 0))) || !!current && (inspected.ourArmor || 0) >= 10 && (bot.health ?? 0) >= 16 && hostile.length > 0 && hostile.every(enemy => /^(silverfish|endermite)$/.test(enemy.kind)) || current === 'portal' && session.current?.params?.mode === 'enter' &&
      (!session.current.ctl?.portalDeparture || session.current.ctl.portalDeparture === dimension) && !bruteOnPortalApproach &&
      !(process.env.ND_WITHER_HIDE === '1' && hostile.some(enemy => enemy.kind === 'wither_skeleton' && enemy.distance <= 10)) || protectedBoat || (aerialCombat || !!session.tempo) && /^(fight|retaliate|defend)$/.test(current) ||
      // Бой на арене с игроком (fight с arena): лечение, отход, щит ведёт сам PvP — тактика тело не отбирает (колизей 10.10:
      // «прервано (tactical)» каждые 1–3 с при 20 хп — бот метался и не бил).
      current === 'fight' && !!session.current?.params?.arena && hostile.some(enemy => enemy.player), embedded, airborne: !bot.entity.onGround && !dryMountedBoat,
    aerialCombat,
    flightEscape: air.flightReady, pearlEscape: air.pearlReady, fireResistancePotion: rescue.potion, lavaClimb: rescue.climb, lavaEscapePending, webBoatEscape: webBoat, boatLavaHop }
}

// Minecraft binding of the controller; the stress stand (sim-run.ts) swaps observation, effects and telemetry.
export interface TacticalPorts {
  observe(session: MinecraftSession): TacticalState | null
  record(row: Record<string, unknown>): void
  execute?(action: Candidate, ctl: Controller, state: TacticalState): Promise<unknown>
}
// MC_PORT ties the shared daemon/skills.jsonl rows of farm daemons to their slot (farm/analysis/tactics-report).
export const minecraftPorts: TacticalPorts = { observe: observeTactics,
  record: row => (require('../../telemetry') as typeof import('../../telemetry')).record({ ...row, ...(process.env.MC_PORT ? { mcPort: Number(process.env.MC_PORT) } : {}) }) }

export function shieldCanContinue(state: TacticalState | null): state is TacticalState {
  if (state?.owGuard !== undefined) return !!state.shield && !!state.owGuard && !state.dangerousFall && !state.drowning && !state.criticalAir && !state.lava
  return !!state?.shield && !state.dangerousFall && !state.airborne &&
    (threatLevel(state) === 1 && visibleGuardTarget(state) || state.incomingProjectiles > 0 || state.enemies.some(enemy =>
      enemy.threatening && !enemy.unseen && (flee.DOCTRINE[enemy.kind]?.range || 0) >= enemy.distance))
}

// Unified COMMANDED_ESCAPE from tactics/commanded-escape.ts (matching reflex-lock and intent-runner).
export { COMMANDED_ESCAPE }
export function commandedEscape(session: any, state?: TacticalState | null): boolean {
  const c = session.current
  if (!c || c.ctl?.aborted) return false
  if (c.name === 'wing_orbit') {
    // Airborne escort keeps control under ordinary pressure, but yields to grounded threats, blasts, or dousable fire.
    const flying = session.bot?.entity?.elytraFlying === true
    const urgent = !!state && (state.explosion || state.burning && state.water || state.lava || state.drowning || state.criticalAir || state.embedded)
    return flying && !urgent
  }
  // Active fire/lava escape (`escape_fire`): let it finish climbing/swimming out of lava or stepping off fire
  // instead of preempting it mid-climb with a competing tactical action (w175-l25 s2@51m: escape_fire aborted 3x
  // by TACTICAL while climbing y=24->25->26 in lava -> DIED). Yield only to hazards escape_fire cannot self-handle
  // (suffocation in blocks, underwater air emergency, or a non-lava blast).
  if (c.name === 'escape_fire') {
    const unhandled = !!state && (state.embedded || state.criticalAir || state.waterEmergency || (!state.lava && state.explosion))
    return !unhandled
  }
  // Emergency short step off a burning/unclosable cell (`goto` with maxFallHp:0, descent:false, timeoutSeconds<=10, target<=8 bl):
  // let the bot finish stepping 3-5 blocks off fire onto closable ground instead of preempting mid-step on dry fire
  // (W203 w202-l25/s1@9.4m: goto 5 bl and goto 3 bl both aborted at 0 blocks moved -> DIED on (-33,59,-68);
  //  W205 w204-l3/s1@106.4m: after climbing out of lava, lavaAhead stayed true 1-2 bl away so 6x goto(3) aborted -> hp 1->0).
  // Yields immediately to actual immersion in lava, explosion, embedded, water air emergency, or close melee contact (<=3.5 bl).
  if (c.name === 'goto' && !!state && (state.burning || state.hotFloor) && !state.lava &&
      c.params?.maxFallHp === 0 && c.params?.descent === false &&
      Number(c.params?.timeoutSeconds) > 0 && Number(c.params?.timeoutSeconds) <= 10 &&
      Number.isFinite(c.params?.x) && Number.isFinite(c.params?.z) && session.bot?.entity?.position &&
      Math.hypot(Number(c.params.x) - session.bot.entity.position.x, Number(c.params.z) - session.bot.entity.position.z) <= 8) {
    const closeMelee = state.enemies.some(e => e.threatening && e.distance <= 3.5 && meleeReachable(e))
    const unhandled = !!(state.explosion || state.embedded || state.criticalAir || state.waterEmergency || closeMelee)
    return !unhandled
  }
  const dimName = String(state?.dimension || session.bot?.game?.dimension || '').replace(/^minecraft:/, '')
  const posY = Number(session.bot?.entity?.position?.y)
  const inOwCave = dimName === 'overworld' && Number.isFinite(posY) && posY < 55
  // W206 (w205-l3/slot-3@12.6m & slot-4@16.6m: Overworld cave y=17..22 vs Skeleton, hp=2..9):
  // protect cave refuge / shelter(enter) from instant 0.1s L2/L3 tactical preemption by ranged skeletons
  // so the bot can finish sealing or escaping; always yield to L4 hazards, burning, enderman, or close melee (<=3.5 bl).
  if (inOwCave && !!state && (c.name === 'refuge' || (c.name === 'shelter' && c.params?.mode === 'enter'))) {
    const closeMeleeCave = state.enemies.some(e => e.threatening && e.distance <= 3.5 && meleeReachable(e))
    const caveHazard = !!(state.lava || state.lavaAhead || state.explosion || state.embedded ||
      state.criticalAir || state.waterEmergency || state.dangerousFall || state.endermanExposed ||
      state.burning || (!state.cover && closeMeleeCave))
    if (!caveHazard) return true
  }
  // Active Nether bunker (`ne_burrow`) or emergency instant box (`shelter({ mode: 'box' })`, W200 l3 s4 hp=8 under blazes):
  // let it finish sealing walls/roof against blazes/ghasts/skeletons/piglins instead of aborting mid-seal on L3 dry fire
  // or low-HP ranged pressure into open Flee (W192 w191-l25 s3 / l3 s3; W200 w199-l3/s4@80.7m blaze_rod x3).
  // Yield immediately to hazards a box/burrow cannot handle (lava, explosion, embedded, water air emergency),
  // to direct close melee (<=3.5 bl.) inside an unsealed shelter at hp<=10 or under Wither (W197),
  // and (W204 w203-l25/s4 17->0 & l3/s3 13->0) to real incoming enemy damage (recentHit, incl. piglin crossbows >3.5 bl.)
  // while unsealed at hp<=12 so ne_burrow/box never sits under fire until hp=0.
  // W206: in Overworld caves (y<55), do not let an arrow that landed BEFORE shelter(box) started abort the instant box on tick 0.
  if (c.name === 'ne_burrow' || (c.name === 'shelter' && c.params?.mode === 'box')) {
    const meleeInBurrow = !!state && !state.cover && (state.wither || state.health <= 10) &&
      state.enemies.some(e => e.threatening && e.distance <= 3.5 && meleeReachable(e))
    const incident = session.autopilot?.lastHurt
    const hitAt = Number(incident?.at)
    const hitNow = Number.isFinite(state?.at) ? state!.at : clock.now()
    if (c._startedAt === undefined) c._startedAt = hitNow
    const hitSameWorld = !incident?.dimension || !state?.dimension || incident.dimension === state.dimension
    const hitByEnemy = !!incident && (incident.byMob === true || incident.sourceId != null ||
      /arrow|projectile|fireball|mob_attack|player_attack/i.test(String(incident.type || '')))
    const preStartOwBoxHit = inOwCave && c.name === 'shelter' && c.params?.mode === 'box' &&
      Number.isFinite(hitAt) && hitAt < Number(c._startedAt)
    const recentEnemyHit = !preStartOwBoxHit && hitSameWorld && hitByEnemy && Number.isFinite(hitAt) && hitNow >= hitAt && hitNow - hitAt < 2500
    const rangedHitUnsealed = !!state && !state.cover && state.health <= 12 && recentEnemyHit
    const unhandled = !!state && (state.lava || state.lavaAhead || state.explosion || state.embedded || state.criticalAir || state.waterEmergency || meleeInBurrow || rangedHitUnsealed)
    return !unhandled
  }
  // Active water surfacing / escape (`escape_water`, `clear_water`, `unstuck`/`surface`/`tunnel(up)` in water or low air,
  // or W204 short underwater emergency `goto(timeoutSeconds<=15)` at inWater && (criticalAir || waterEmergency || oxygenLevel<18)):
  // let the drowning bot reach air/dry ledge instead of preempting mid-escape (w190-l3 s4; w192-l3 s3; w203-l3 s1@12.7m).
  if (surfacingIntent(c, state)) {
    const nonWaterLethal = !!state && (state.lava || state.explosion || state.embedded)
    return !nonWaterLethal
  }
  // Active water escape (`refuge { shore: true }` or `flee` while already in water): let it finish swimming to shore
  // instead of preempting every 100ms with a conflicting tactical Surface/Flee; only lethal emergencies override (W4-3).
  const shoreActive = c.name === 'refuge' && (!!c.params?.shore || (!!session._ndShoreEscape && session._ndShoreEscape === c.ctl))
  if (state?.inWater && (shoreActive || c.name === 'flee')) {
    const lethal = !!(state.criticalAir || state.waterEmergency || state.lava || state.explosion || state.embedded)
    return !lethal
  }
  return COMMANDED_ESCAPE.test(c.name || '') || locks.protectedClimb(session) || locks.shieldHold(session)
}

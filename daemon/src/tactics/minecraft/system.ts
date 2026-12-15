// Тактика: TacticalSystem — арбитр действий, эпизод, исполнение, отпуск тела.
import { TacticalArbiter } from '../arbiter'
import { surfacingIntent } from '../commanded-escape'
import { HAND_PRIORITY, routeHand, type HandLock } from '../hand-lock'
import { FLEE_TIMEOUT_MS, remainingMealMs } from '../rescue-primitives'
import { S4D, piglinNiche, canClimbLava, threatLevel, hasObservedTarget, canRepelLavaAttacker, meleeReachable, type TacticalState, type Candidate, type ThreatLevel, type ControlOwner, type ActionId } from '../state'
import { EscapeProgress, type EscapeObservation } from '../escape-progress'
import { drinkFireResistance, climbFromLava, inLava, canQuenchLava, quenchLavaWithWater } from '../lava-escape'
import { createEmergencyEscape } from '../../combat/emergency-escape'
import { webBoatEscape } from '../web-boat'
import { runBoatHop } from '../../combat/boat-hop'
import { blastNear, creeperSignals, dodgeBlast, shieldBlast, shieldableBlast, tntCharges, TNT_REACH } from '../blast'
import { clearWeb } from '../../rpc/hazards'
import * as clock from '../../game-clock'
import * as locks from '../../reflex-lock'
import * as survival from '../../survival'
import * as flee from '../../flee'
import * as guard from '../../ne-guard'
import * as movement from '../../movement'
import { bodyClear, supportAt, type CollisionWorld } from '../../navigation/geometry'
import * as pick from '../../pick'
import { Vec3 } from 'vec3'
import * as lavaNav from '../../lava-nav'
import * as polarBear from '../../polar-bear'
import { minecraftPorts, EXHAUSTION_HOLD_MS, FIGHT_RECOVERY_HP, stateSnapshot, commandedEscape, shieldCanContinue, IDLE_COOLED, rememberUnreachable, dropBehind, FLEE_SAFE_DISTANCE, foodActions, observeTactics, findTwoHighOverhang, netherWalkers } from './observe'
import type { TacticalPorts, MinecraftEntity, Episode, Controller, MinecraftSession, TacticalSnapshot } from './observe'

const handPriority: Partial<Record<ActionId, number>> = {
  Eat: HAND_PRIORITY.CONSUME, Heal: HAND_PRIORITY.CONSUME, Shield: HAND_PRIORITY.DEFENSE,
  BlockOff: HAND_PRIORITY.BUILD, PillarUp: HAND_PRIORITY.BUILD, DigDown: HAND_PRIORITY.WORK,
  Hide: HAND_PRIORITY.WORK, Fight: HAND_PRIORITY.WORK, LastStand: HAND_PRIORITY.WORK
}

const AIR_POCKET_UNBREAKABLE = /^(bedrock|obsidian|crying_obsidian|reinforced_deepslate|barrier|end_portal_frame)$/

/** Emergency underwater air pocket: dig ceiling or 1x2 wall alcove along visible faces and rise to breathe. */
export async function digAirPocket(bot: MinecraftEntity, ctl: Controller): Promise<{ ok: boolean; how: string; dug: number }> {
  if (!bot?.entity?.position || ctl.aborted) return { ok: false, how: 'aborted', dug: 0 }
  const tools = require('../../tools') as typeof import('../../tools')
  const breathingNow = (): boolean => {
    const head = bot.blockAt(pick.eyeOf(bot))
    return !!head && head.boundingBox === 'empty' && (!movement.waterCell(head) || head.name === 'bubble_column')
  }
  let dug = 0
  const digCell = async (pos: Vec3): Promise<boolean> => {
    if (ctl.aborted) return false
    const block = bot.blockAt(pos)
    if (!block || block.boundingBox !== 'block' || AIR_POCKET_UNBREAKABLE.test(block.name || '')) return false
    const aim = pick.blockAim(bot, pos, { range: 4.5, seeThrough: null })
    if (!aim) return false
    const best = tools.bestFor(bot, block)
    // W16-3a (Slot 1): underwater mining applies a 5× (or 25× floating) digTime penalty — allow up to 12s
    // (or fast dry blocks like dirt/gravel/sand/stone with pickaxe) instead of rejecting every block at 3.5s!
    const dryMs = (() => {
      try {
        const g = Object.create(bot)
        g.entity = Object.create(bot.entity)
        g.entity.onGround = true
        g.entity.isInWater = false
        return tools.bestFor(g, block).ms
      } catch { return best.ms }
    })()
    if (!Number.isFinite(best.ms) || (best.ms > 12000 && !(Number.isFinite(dryMs) && dryMs <= 2000))) return false
    const feet = bot.entity.position.floored()
    const overhead = !bot.entity.onGround && pos.x === feet.x && pos.z === feet.z && pos.y >= feet.y + 2
    try {
      // A floating miner sinks away from the ceiling during the underwater dig.
      // Keep the swim stroke until the break. A miner standing on the bottom keeps the faster grounded dig.
      if (overhead) bot.setControlState('jump', true)
      if (best.item && bot.heldItem !== best.item) {
        try { await bot.equip(best.item, 'hand') } catch {}
        if (ctl.aborted) return false
      }
      await bot.lookAt(aim, true)
      if (ctl.aborted) return false
      await bot.dig(block, false, null, ctl)
    } catch { return false } finally {
      if (overhead) bot.setControlState('jump', false)
    }
    if (bot.blockAt(pos)?.boundingBox !== 'block') { dug++; return true }
    return false
  }
  const lifeMs = () => 50 * (movement.airTicks(bot) + Math.ceil(bot.health / 2) * 20)
  // Цена копки меняется на опоре. Видимый проход тоже может появиться
  // после любого вскрытого блока, например когда сверху хлынула вода.
  const visibleBreath = async (digMs = Infinity): Promise<boolean> => {
    if (ctl.aborted || bot.ndPlayPolicy?.mode !== 'speedrun' || !(bot.health > 0) || !movement.inWater(bot)) return false
    const route = movement.findSwimRoute(bot, { visibleOnly: true, breathOnly: true, rise: 16 })
    if (!route || route.kind === 'water') return false
    const { swimPathTicks } = require('../../movement/escape-water') as typeof import('../../movement/escape-water')
    const { swimUpTicks } = require('../../movement/water') as typeof import('../../movement/water')
    const feet = bot.entity.position.floored()
    const ticks = route.path.every(p => p.x === feet.x && p.z === feet.z)
      ? swimUpTicks(route.target.y - feet.y, bot.entity.velocity?.y)
      : swimPathTicks(bot, route.path.length)
    if (50 * ticks >= Math.min(lifeMs(), digMs)) return false
    await movement.escapeWater(bot, ctl, { timeoutMs: Math.min(lifeMs(), Math.max(4000, 50 * ticks)), visibleOnly: true, breathOnly: true })
    return !ctl.aborted && breathingNow()
  }
  const riseAndBreathe = async (dir: [number, number] | null, maxMs = 1200): Promise<boolean> => {
    const end = clock.now() + maxMs
    try {
      if (dir) {
        const yaw = Math.atan2(-dir[0], -dir[1])
        await bot.look(yaw, 0, true).catch(() => {})
        bot.setControlState('forward', true)
      }
      bot.setControlState('jump', true)
      while (!ctl.aborted && clock.now() < end) {
        if (breathingNow() || (bot.oxygenLevel ?? 0) >= 18) return true
        await movement.sleep(50)
      }
      return breathingNow() || (bot.oxygenLevel ?? 0) >= 18 || await visibleBreath()
    } finally {
      bot.setControlState('forward', false)
      bot.setControlState('jump', false)
    }
  }
  let feet = bot.entity.position.floored()
  bot.pathfinder?.setGoal?.(null)
  bot.clearControlStates?.()
  // W132/s9: на плаву даже земля над головой требует 375 тиков. Сначала сравнить
  // видимый путь ко вдоху с копкой. В закрытой шахте можно опереться на блок под ногами.
  if (bot.ndPlayPolicy?.mode === 'speedrun' && !bot.entity.onGround && movement.owDeathWaterOn(bot) &&
      bot.health > 0 && movement.inWater(bot) && !breathingNow()) {
    const roof = bot.blockAt(feet.offset(0, 2, 0))
    if (roof?.boundingBox === 'block' && pick.blockSeen(bot, roof.position)) {
      const { braceRoofDig } = require('../../movement/escape-water') as typeof import('../../movement/escape-water')
      const digMs = tools.bestFor(bot, roof).ms
      if (await visibleBreath(digMs) || ctl.aborted) return { ok: !ctl.aborted, how: 'visible_air', dug }
      if (digMs >= lifeMs() && Number.isFinite(digMs) && !bot.entity.onGround && feet.equals(bot.entity.position.floored()) && pick.blockSeen(bot, roof.position)) {
        try { await braceRoofDig(bot, ctl, roof, lifeMs()) } finally { bot.setControlState('jump', false) }
        // Угол тела на кромке 1×1 цепляется за соседний блок и после вскрытия.
        if (bot.entity.onGround && !ctl.aborted) await movement.centerOnFloor(bot, ctl, Math.min(500, lifeMs()), { water: true })
      }
      feet = bot.entity.position.floored()
    }
  }
  // 1) Dig straight into solid ceiling overhead (y+2, or y+3 if y+2 is water, or adjacent ceiling) so trapped bubbles rise into a dry pocket (W16-3a).
  if (await digCell(feet.offset(0, 2, 0))) {
    if (await riseAndBreathe(null, 800)) return { ok: true, how: 'ceiling_pocket', dug }
    if (!ctl.aborted && await digCell(feet.offset(0, 3, 0))) {
      if (await riseAndBreathe(null, 1000)) return { ok: true, how: 'ceiling_pocket', dug }
    }
  } else if (!ctl.aborted && bot.blockAt(feet.offset(0, 2, 0))?.boundingBox !== 'block' && await digCell(feet.offset(0, 3, 0))) {
    if (await riseAndBreathe(null, 1000)) return { ok: true, how: 'ceiling_pocket', dug }
  }
  // 2) Dig a 1x2 alcove into the fastest-breaking adjacent solid wall at head height (y+1, y+2).
  const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const wallCandidates = dirs.map(([dx, dz]) => {
    const b1 = bot.blockAt(feet.offset(dx, 1, dz))
    const b2 = bot.blockAt(feet.offset(dx, 2, dz))
    if (!b1 || b1.boundingBox !== 'block' || AIR_POCKET_UNBREAKABLE.test(b1.name || '')) return null
    if (b2 && b2.boundingBox === 'block' && AIR_POCKET_UNBREAKABLE.test(b2.name || '')) return null
    const ms1 = tools.bestFor(bot, b1).ms
    const ms2 = b2?.boundingBox === 'block' ? tools.bestFor(bot, b2).ms : 0
    if (!Number.isFinite(ms1 + ms2) || ms1 + ms2 > 16000) return null
    return { dx, dz, ms: ms1 + ms2, digTop: b2?.boundingBox === 'block' }
  }).filter((c): c is { dx: number; dz: number; ms: number; digTop: boolean } => !!c)
    .sort((a, b) => a.ms - b.ms)
  for (const w of wallCandidates) {
    if (ctl.aborted) break
    const lowerOk = await digCell(feet.offset(w.dx, 1, w.dz))
    if (!lowerOk) continue
    if (w.digTop && !ctl.aborted) await digCell(feet.offset(w.dx, 2, w.dz))
    if (await riseAndBreathe([w.dx, w.dz], 1200)) return { ok: true, how: 'wall_pocket', dug }
  }
  // 3) Adjacent overhead ceiling block (dx, 2, dz) when directly above (0,2,0) was water/unbreakable (W16-3a).
  for (const [dx, dz] of dirs) {
    if (ctl.aborted) break
    if (await digCell(feet.offset(dx, 2, dz))) {
      if (await riseAndBreathe([dx, dz], 1000)) return { ok: true, how: 'ceiling_side_pocket', dug }
    }
  }
  return { ok: dug > 0 && (breathingNow() || (bot.oxygenLevel ?? 0) >= 18), how: dug > 0 ? 'pocket_partial' : 'no_diggable_pocket', dug }
}

/** Fast 2-high canopy/overhang refuge against an aggroed Enderman (2.9 blocks tall cannot fit under y+2). */
export async function buildEndermanCanopy(bot: MinecraftEntity, ctl: Controller): Promise<{ ok: boolean; how: string; placed: number }> {
  if (!bot?.entity?.position || ctl.aborted) return { ok: false, how: 'aborted', placed: 0 }
  const coveredNow = (): boolean => {
    const f = bot.entity.position.floored()
    return bot.blockAt(f.offset(0, 2, 0))?.boundingBox === 'block'
  }
  if (coveredNow()) return { ok: true, how: 'already_covered', placed: 0 }
  bot.pathfinder?.setGoal?.(null)
  bot.clearControlStates?.()
  // Keep gaze below Enderman eye level (y+2.55) while moving to cover.
  try { await bot.look?.(bot.entity.yaw ?? 0, -0.35, true) } catch {}

  const feet = bot.entity.position.floored()
  // 1) Free & fastest: sprint directly under an adjacent visible 2-high overhang (within 3 blocks).
  const overhang = findTwoHighOverhang(bot, feet)
  if (overhang) {
    const target = overhang.offset(0.5, 0, 0.5)
    const end = clock.now() + 1400
    try {
      bot.setControlState?.('forward', true)
      bot.setControlState?.('sprint', true)
      while (!ctl.aborted && clock.now() < end) {
        if (coveredNow()) return { ok: true, how: 'overhang', placed: 0 }
        const p = bot.entity.position
        const yaw = Math.atan2(-(target.x - p.x), -(target.z - p.z))
        try { await bot.look?.(yaw, -0.35, true) } catch {}
        await movement.sleep(50)
      }
      if (coveredNow()) return { ok: true, how: 'overhang', placed: 0 }
    } finally {
      bot.setControlState?.('forward', false)
      bot.setControlState?.('sprint', false)
    }
    if (ctl.aborted) return { ok: false, how: 'aborted', placed: 0 }
  }

  // 2) Place a 1-block steady roof cap at feet+(0, 2, 0) against an existing solid cardinal neighbor,
  // or build the shortest cardinal support column up to y+2 and cap (0, 2, 0).
  const buildMod = require('../../build') as typeof import('../../build')
  const place = async (pos: Vec3, steady: boolean): Promise<boolean> => {
    if (ctl.aborted) return false
    if (bot.blockAt(pos)?.boundingBox === 'block') return true
    const res = await buildMod.placeBlockAt(bot, pos, { steady, honest: true, timeoutMs: 800, ctl })
    return !!res?.ok && bot.blockAt(pos)?.boundingBox === 'block'
  }
  const curFeet = bot.entity.position.floored()
  const roof = curFeet.offset(0, 2, 0)
  const cardinals: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  let placed = 0
  if (cardinals.some(([dx, dz]) => bot.blockAt(roof.offset(dx, 0, dz))?.boundingBox === 'block')) {
    if (await place(roof, true)) placed++
    if (coveredNow()) return { ok: true, how: 'roof_cap', placed }
    if (ctl.aborted) return { ok: false, how: 'aborted', placed }
  }

  const pillars = cardinals.map(([dx, dz]) => {
    if (bot.blockAt(curFeet.offset(dx, -1, dz))?.boundingBox !== 'block') return null
    const cells: Vec3[] = []
    for (let dy = 0; dy <= 2; dy++) {
      const c = curFeet.offset(dx, dy, dz)
      const b = bot.blockAt(c)
      if (!b) return null
      if (b.boundingBox === 'block') continue
      if (b.boundingBox !== 'empty' || /lava/.test(b.name || '')) return null
      cells.push(c)
    }
    return { cells }
  }).filter((p): p is { cells: Vec3[] } => !!p)
    .sort((a, b) => a.cells.length - b.cells.length)

  for (const pillar of pillars) {
    if (ctl.aborted) return { ok: false, how: 'aborted', placed }
    let pillarOk = true
    for (const cell of pillar.cells) {
      if (await place(cell, false)) placed++
      else { pillarOk = false; break }
    }
    if (pillarOk && await place(roof, true)) placed++
    if (coveredNow()) return { ok: true, how: 'pillar_canopy', placed }
  }
  return { ok: false, how: 'no_canopy', placed }
}

/** Sprint out of visible damaging area_effect_cloud entities (Dragon's Breath, witch lingering potions). */
export async function escapeCloud(bot: MinecraftEntity, ctl: Controller): Promise<{ ok: boolean; how: string }> {
  if (!bot?.entity?.position || ctl.aborted) return { ok: false, how: 'aborted' }
  const cloudRadius = (e: MinecraftEntity): number => {
    const keys: string[] = bot.registry?.entitiesByName?.area_effect_cloud?.metadataKeys || []
    const idx = keys.indexOf('radius')
    const raw = idx >= 0 ? e.metadata?.[idx] : e.metadata?.[8]
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.min(8, raw) : 3
  }
  const activeClouds = (): Array<{ e: MinecraftEntity; r: number }> => {
    const me = bot.entity.position
    return (Object.values(bot.entities || {}) as MinecraftEntity[]).filter(e =>
      e?.name === 'area_effect_cloud' && e.position && e.isValid !== false &&
      me.y - e.position.y >= -1.8 && me.y - e.position.y <= 1.5
    ).map(e => ({ e, r: cloudRadius(e) }))
      .filter(({ e, r }) => Math.hypot(me.x - e.position.x, me.z - e.position.z) <= r + 0.5)
  }
  const near = activeClouds()
  if (!near.length) return { ok: true, how: 'already_clear' }
  let ax = 0, az = 0
  const me0 = bot.entity.position
  for (const { e } of near) {
    const dx = me0.x - e.position.x, dz = me0.z - e.position.z, n = Math.hypot(dx, dz) || 1
    ax += dx / n; az += dz / n
  }
  const yaw0 = bot.entity.yaw || 0
  const base = Math.hypot(ax, az) > 1e-4 ? Math.atan2(az, ax) : Math.atan2(-Math.cos(yaw0), -Math.sin(yaw0))
  const best = [0, 1, -1, 2, -2, 3, -3, 4].map(k => {
    const a = base + k * Math.PI / 4
    const dir = { x: Math.cos(a), z: Math.sin(a) }
    const run = flee.runLength(bot, dir, 6, 3)
    return { dir, len: run.len, score: run.len * 2 - Math.abs(k) }
  }).filter(o => o.len >= 1).sort((a, b) => b.score - a.score)[0]
  if (!best) return { ok: false, how: 'no_safe_lane' }
  const yaw = Math.atan2(-best.dir.x, -best.dir.z)
  const end = clock.now() + 1500
  bot.pathfinder?.setGoal?.(null)
  try {
    await bot.look(yaw, 0, true).catch(() => {})
    bot.setControlState('forward', true)
    bot.setControlState('sprint', (bot.food ?? 20) > 6)
    while (!ctl.aborted && clock.now() < end && activeClouds().length > 0) {
      if (bot.entity.onGround && flee.runLength(bot, best.dir, 1, 3).len < 1) break
      await movement.sleep(50)
    }
  } finally {
    bot.clearControlStates?.()
  }
  return { ok: activeClouds().length === 0, how: activeClouds().length === 0 ? 'stepped_out' : 'still_in_cloud' }
}

export class TacticalSystem {
  private readonly ports: TacticalPorts
  private readonly arbiter = new TacticalArbiter()
  private readonly escapes = new EscapeProgress()
  // An action that fails at once (its precondition was a wrong observation) sits out 2 s instead of being re-selected on
  // every 150 ms sample (stress stand, real observation: Heal on a "cover" it could not confirm, x13 in 2 s).
  private readonly failedAt = new Map<ActionId, number>()
  private readonly guarded = new Set<number>()
  private exhaustion: { value: boolean; since: number | null } = { value: false, since: null }
  private unfitLow: number | null = null
  private readonly fightHp = new WeakMap<Controller, number>()
  private state: TacticalState | null = null
  private bot: MinecraftEntity | null = null
  private episode: (Episode & { lavaLandingCtl?: Controller }) | null = null
  private generation = 0
  private lastSample = -Infinity
  private substantive = false
  private needsObservation = false
  private level: ThreatLevel = 0
  private observationError: string | undefined
  private pending: Promise<unknown> | null = null
  private buoyancyActive = false
  private incident: { at: number; hp: number; threat: ThreatLevel; actions: Set<string>; chain: string[]; state: Record<string, unknown>; intent?: Controller } | null = null
  private readonly onTick = () => { this.keepAfloat(); lavaNav.sample(this.session); this.update() }
  private readonly onHealth = () => { this.update(true) }
  private readonly onDamage = (packet?: MinecraftEntity) => {
    if (!packet || !this.bot?.entity || packet.entityId !== this.bot.entity.id) return
    lavaNav.hit(this.session, packet)
    if (packet.sourceTypeId === 22) {
      this.session._tacticalInWallAt = clock.now()
      this.session._tacticalInWallDimension = String(this.bot.game?.dimension || '')
    }
    this.update(true)
  }
  private readonly onForcedMove = () => { lavaNav.reset(this.session); this.session._tacticalTeleportAt = clock.now(); this.update(true) }
  private readonly resetHand = () => { this.session.handLock?.clear() }
  private readonly onEnd = () => this.detach()

  constructor(private readonly session: MinecraftSession, ports: Partial<TacticalPorts> = {}) { this.ports = { ...minecraftPorts, ...ports } }

  attach(bot: MinecraftEntity): void {
    if (this.bot === bot) return
    this.detach()
    this.bot = bot
    locks.install(this.session)
    guard.attach(this.session)
    bot.on('physicsTick', this.onTick)
    bot.on('health', this.onHealth)
    bot.on('forcedMove', this.onForcedMove)
    bot._client?.on('damage_event', this.onDamage)
    bot.on('death', this.resetHand)
    bot.once('end', this.onEnd)
  }

  enabled(): boolean { return process.env.ND_TACTICS !== '0' && !!this.bot }

  snapshot(): TacticalSnapshot {
    const lease = locks.owner(this.session)
    const owner: ControlOwner = lease?.owner || 'Skill'
    const action = this.episode?.action.id || null
    const active = !!lease && !lease.ctl.aborted && (owner === 'Emergency' || owner === 'Tactical' && lease.source === action)
    return { threatLevel: this.level, action, owner, active,
      replanRevision: this.session.replanRevision || 0, requireObservation: this.needsObservation, state: this.state,
      ...(this.observationError ? { error: this.observationError } : {}) }
  }

  async waitForRelease(): Promise<void> {
    while (this.pending || this.session.reflex) {
      await (this.pending || this.session.reflex)
    }
  }

  observed(): void { if (!this.pending && !this.session.reflex) this.needsObservation = false }

  requestGuard(): Promise<unknown> {
    this.update(true)
    return this.pending || Promise.resolve({ acted: false })
  }

  /** Passive 1.21.11 open-water buoyancy during pathfinder moves: prevents sinking onto riverbeds (W3-2). */
  private keepAfloat(): void {
    const bot = this.bot
    if (!bot?.entity?.position || this.session.bot !== bot) return
    const stopBuoyancy = () => {
      if (!this.buoyancyActive) return
      this.buoyancyActive = false
      if (!locks.owner(this.session)) { try { bot.setControlState?.('jump', false) } catch {} }
    }
    if (locks.owner(this.session) || this.session._airManaged || bot.vehicle ||
        !bot.pathfinder?.isMoving?.() || bot.pathfinder.isMining?.() || bot.pathfinder.isBuilding?.()) {
      stopBuoyancy()
      return
    }
    const goalY = this.session.pathGoalY
    if (typeof goalY === 'number' && goalY < Math.floor(bot.entity.position.y)) {
      stopBuoyancy()
      return
    }
    const feet = bot.blockAt(bot.entity.position.floored())
    const eyePos = typeof pick.eyeOf === 'function' ? pick.eyeOf(bot) : bot.entity.position.offset(0, 1.62, 0)
    const head = bot.blockAt(eyePos)
    if (!movement.waterCell(feet) || !movement.waterCell(head)) {
      stopBuoyancy()
      return
    }
    // Never push upward into a solid non-water ceiling (bridge, cave roof, shipwreck deck).
    const eyeCell = eyePos.floored()
    for (let dy = 1; dy <= 3; dy++) {
      const above = bot.blockAt(eyeCell.offset(0, dy, 0))
      if (!above) break
      if (above.boundingBox === 'block' && !movement.waterCell(above)) { stopBuoyancy(); return }
      if (above.boundingBox === 'empty' && !movement.waterCell(above)) break
    }
    this.buoyancyActive = true
    try {
      bot.setControlState?.('jump', true)
      if ((bot.oxygenLevel ?? 20) <= 14) bot.setControlState?.('sprint', false)
    } catch {}
  }

  update(force = false): void {
    if (!this.enabled() || this.session.bot !== this.bot) return
    const now = clock.now()
    if (!force && now - this.lastSample < 150) return
    this.lastSample = now
    let state: TacticalState | null
    try { state = this.ports.observe(this.session); this.observationError = undefined }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message !== this.observationError) this.session.bus.emit('tactical_observation_failed', { error: message })
      this.observationError = message
      return
    }
    if (!state) { this.release('unavailable'); return }
    const rising = threatLevel(state)
    const escape = this.escapes.observe(this.escapeObservation(state))
    const now2 = clock.now()
    // A run that sat out for "escaping" nobody is still the swim out of lava or fire (escapeFire): the cooldown of the
    // no-op flight left the body in a pool with no action for 2 s (stand fuzz-1312: TNT, then lava, level 4 unhandled).
    const swim = state.lava || state.burning && !state.fireResistance && state.water
    const airUrgent = !!(state.drowning || state.criticalAir || state.waterEmergency)
    const quick = [...this.failedAt].filter(([id, at]) => now2 - at < 2000 &&
      !(swim && (id === 'Flee' || id === 'CreateDistance')) &&
      !(airUrgent && id === 'Surface') &&
      !(state.explosion && id === 'Dodge')).map(([id]) => id)
    // При появлении противника возможен один предупредительный блок.
    // После него тот же фон не отнимает руку снова. Замах, снаряд и
    // непосредственный контакт всегда дают новую оценку на уровне 2+.
    if (rising !== 1) this.guarded.clear()
    else if (this.guarded.size) {
      const seen = state.enemies.filter(e => e.threatening && !e.unseen)
      for (const id of this.guarded) if (!seen.some(e => e.id === id)) this.guarded.delete(id)
      if (!this.episode && seen.length && seen.every(e => this.guarded.has(e.id))) quick.push('Shield')
    }
    // W194 (w193-l3/slot-1@103.2m went up in flames): campaign/autopilot eat() sets session.eating=true while consuming.
    // Never launch a competing tactical Eat (burnRecovery score 105) on top of an active meal — it races the hand & lookAt.
    const hand: HandLock | undefined = this.session.handLock
    const lease = hand?.current(now)
    const consuming = lease?.kind === 'consume' || this.session.eating || this.session.current?.name === 'eat'
    const activeMeal = !!consuming && this.episode?.action.id !== 'Eat'
    // Уголёк и сырьё уходят из рюкзака в ходе smelt. Пока готовка в работе,
    // пустой слот не означает, что пора перехватывать руку ради сырого мяса.
    const cooking = rising <= 1 && !this.episode && !hasObservedTarget(state) && !state.heardCloseHostile &&
      (state.cookMs || this.session.current?.name === 'smelt' && /^(cooked_|baked_potato$)/.test(this.session.current.params?.item))
    const suppressed: ActionId[] = cooking ? [...quick, 'Eat', 'Heal'] : activeMeal ? [...quick, 'Eat'] : quick
    state.failedEscapes = suppressed.length ? [...new Set([...escape.failed, ...suppressed])] : escape.failed
    // A corner is a place, not a sample: inside an incident the flag turns only after the new value held EXHAUSTION_HOLD_MS.
    // It gates LastStand against Fight/Flee/refuge, and a flag that flickered with each cell walked (or jump) swapped them
    // on every 150 ms sample (farm 06.10: Fight<->LastStand 94, BlockOff<->LastStand 51 alternations within 2 s).
    // A rising threat takes the fact as it is: in lava without a dry run the swim to shore (exits now "open") waited out the
    // hold of the old dead end, 10 ticks without any action (stress stand fuzz-6159/9456: level4-unhandled, burned).
    if (this.level === 0 && !this.episode || rising === 4 || rising > this.level || escape.exhausted === this.exhaustion.value) this.exhaustion = { value: escape.exhausted, since: null }
    else if ((this.exhaustion.since ??= now2) <= now2 - EXHAUSTION_HOLD_MS) this.exhaustion = { value: escape.exhausted, since: null }
    state.escapeExhausted = this.exhaustion.value
    // A fight dropped as unsustainable comes back only after a real recovery, FIGHT_RECOVERY_HP over the low point: the
    // verdict crossed its threshold with each arrow and each regenerated point, and the body walked back to a skeleton it
    // had just fled (stress stand fuzz-274/513: Fight>CreateDistance>Fight in 1.6 s). A lava repel keeps its own verdict.
    if (this.level === 0 && !this.episode) this.unfitLow = null
    if (!(state.fireResistance && (state.lava || state.lavaEscapePending))) {
      if (!state.canFight && state.enemies.some(enemy => enemy.threatening)) this.unfitLow = Math.min(this.unfitLow ?? Infinity, state.health)
      else if (state.canFight && this.unfitLow !== null) {
        // One more exchange of margin: a single hit must not cross the threshold again (fuzz-513: skeleton 3.5 per arrow).
        const hit = Math.max(0, ...state.enemies.filter(enemy => enemy.threatening).map(enemy => enemy.hit ?? 0))
        // S4d: capped at full health - a fight dropped at 20 hp (hunger, not wounds: «сытость не позволяет лечиться») asked for
        // 24 and never came back in the incident (natives s4d-ab3: a wither skeleton run from ×13 at 20 hp, then death).
        const recovered = this.unfitLow + Math.max(FIGHT_RECOVERY_HP, 2 * hit)
        if (state.health < (S4D() ? Math.min(recovered, (this.bot?.maxHealth ?? 20) - 0.5) : recovered)) state.canFight = false
        else this.unfitLow = null
      }
    }
    this.state = state
    const arbiterBefore = this.arbiter.snapshot()
    const decision = this.arbiter.decide(state, consuming ? remainingMealMs(state.at, lease) : undefined)
    this.level = decision.level
    // An arena duel (pvp.duel with tempo, fight { arena }) is to the death by design: a retreat at level 3 only interrupted
    // the losing side's fight (S7 20:08, arms race). Lava, a fall, a blast, a wall or water stay with the tactics.
    const intent = this.session.current
    const arenaFight = state.protectedEncounter && intent?.name === 'fight' && !!intent.params?.arena && !!intent.ctl && !intent.ctl.aborted
    const hazard = state.waterEmergency || state.criticalAir || state.lava || state.lavaAhead || state.dangerousFall || state.embedded || state.explosion || state.drowning || state.waterEscape || state.inCloud
    const arena = state.protectedEncounter && !!this.session.current?.params?.arena && !hazard
    // The blaze skill under fire resistance keeps level 3 too (S1 21:01): at the spawner a crowd of 3+ blazes makes hp < 12
    // level 3, and the takeover (BlockOff/Flee off the platform) died in at least 35 of 66 such episodes in S1's farm
    // telemetry (06.10, slots 21/22/30); the skill holds the shield, eats and strikes on its own. Level 4 stays tactical.
    // Без огнестойкости — тоже (s1c 06.10, решение пользователя «FR — не допуск»): навык сам ведёт бой без неё (радар залпов, щит,
    // коробка с окном, отдых и возврат); перехват уровня 3 рвал его и кампания звала его снова — два хозяина одного боя.
    const blazeOwned = state.protectedEncounter && this.session.current?.name === 'blaze' && !hazard
    // The dragon skill in the_end runs its own void-safe guards (fallGuard water/pearl clutch, cloudReflex, fireballAlarm,
    // lookGuard, fightEnderman, hideAndHeal). Generic L3/L4 tactical interrupts (inCloud, dangerousFall, own bed blast,
    // dragon/enderman hits) aborted dragon 47-79 times per fight, breaking perch bed cycles, crystal shooting, station building,
    // and obsidian-platform bridges (w17a-l2-dragon-e2e). Keep only hazards dragon cannot self-handle (embedded/lava/drowning).
    const dragonHazard = state.embedded || state.lava || state.waterEmergency || state.criticalAir || state.drowning
    const dragonOwned = state.protectedEncounter && this.session.current?.name === 'dragon' &&
      /end/i.test(String(state.dimension || this.bot?.game?.dimension || '')) && !dragonHazard
    // Portal room search & activation (`stronghold mode=room|fill`): endportal fights silverfish, breaks the spawner,
    // eats at hp < 12, and steps out of lava natively. Never abort room/fill on silverfish into campaign flee while hp >= 10 (w17c s2, w21 s1).
    const threateningEnemies = state.enemies.filter(e => e.threatening)
    const onlySilverfishThreat = threateningEnemies.length > 0 && threateningEnemies.every(e => e.kind === 'silverfish')
    const strongholdModeEarly = String(this.session.current?.params?.mode || '')
    const strongholdFillOwned = this.session.current?.name === 'stronghold' &&
      (strongholdModeEarly === 'fill' || strongholdModeEarly === 'room') &&
      !hazard && !state.endermanExposed && state.health >= 10 && onlySilverfishThreat
    // A projected lava landing can use Flee, but its all-clear is a dry landing, not distance from the arena opponent.
    if (decision.level === 0 && !hazard && this.lavaLandingComplete(state)) {
      locks.cancel(this.session)
      this.release('safe')
      return
    }
    if ((state.protectedEncounter && (decision.level < 3 && !state.waterEscape || arena || blazeOwned || dragonOwned)) || strongholdFillOwned) {
      // Защищённый навык (blaze/дракон/дуэль/fill портала) забирает руки у начатого раньше эпизода уровня <3: иначе Fight тактики держал
      // аренду, lookAt навыка ждал её, а ифриты били в упор (s1-post05 06.10: blaze «меч» 0 взмахов, 30 урона, смерть).
      if (this.episode && (this.episode.level < 3 || arena || blazeOwned || dragonOwned || strongholdFillOwned) && locks.owner(this.session)?.owner !== 'Emergency' &&
          locks.owner(this.session)?.ctl !== this.session._refugeBuild) locks.cancel(this.session)
      else this.arbiter.restore(arbiterBefore)
      return
    }
    // Падение ведёт рефлекс (клатч/вода, clutch.ts); тактике в нём выбрать нечего (арбитр: dangerousFall не выбирает
    // действие). Обрыв навыка только снимал клавиши посреди перехода (s5c-f2-3 06.10: 49 эпизодов L4 «dangerousFall» без
    // действия за 8 игр. мин — goto к крепости рвался, стратегия ушла в паузу 5 мин; S6b 21:52 — то же у прыжка паркура).
    // Блок клатча ставится под арендой Emergency (reflex-lock fall-controller) — это тот же рефлекс падения (S6c 07.10: спуск
    // блоками вдоль стены, try-descent wall — goto «прервано» после каждого первого блока).
    // У уже начатой защиты есть свой исполнитель. Сам рост уровня угрозы
    // не доказывает, что нужно перехватывать действие.
    const lethalEmergency = !!(state.lava || state.lavaAhead || state.criticalAir || state.waterEmergency ||
      state.dangerousFall || state.explosion || state.embedded)
    const curName = this.session.current?.name || ''
    const curCtl = this.session.current?.ctl
    const curTarget = String(this.session.current?.target || this.session.current?.params?.target || '')
    const curTargetEntity = curTarget.startsWith('#') ? this.bot?.entities?.[Number(curTarget.slice(1))] : null
    const fighting = /^(fight|retaliate|defend)$/.test(curName)
    const fightingEnderman = fighting &&
      (/enderman/i.test(curTarget) || curTargetEntity?.name === 'enderman')
    const endermanBreakout = !!state.endermanExposed && !fightingEnderman
    // Сам навык выбирает момент отхода. Право сменить проигранный бой
    // возникает после реальных потерь в нём, на исчерпанном бюджете
    // навыка, когда у арбитра есть более дешёвый исполнимый выход.
    let breakFight = false
    if (fighting && curCtl && !curCtl.aborted && !state.protectedEncounter && !intent?.params?.allowPlayer) {
      const high = Math.max(this.fightHp.get(curCtl) ?? state.health, state.health)
      this.fightHp.set(curCtl, high)
      const retreatAt = intent?.params?.retreatAtHealth
      const rescue = decision.selected
      breakFight = Number.isFinite(retreatAt) && state.health <= retreatAt && !state.canFight && state.contact &&
        !!rescue?.exposure && rescue.exposure.lossHp < Math.min(state.health, high - state.health) &&
        /^(BlockOff|DigDown|PillarUp|Hide)$/.test(rescue.id)
    }
    const activeThreatResponse = !!curCtl && !curCtl.aborted && !lethalEmergency && !endermanBreakout && decision.level < 4 && (
      curName === 'flee' ||
      (fighting && !breakFight) ||
      (curName === 'refuge' && (
        this.session._refugeActive === curCtl ||
        (this.session._refugeBuild === curCtl && state.health > 5) ||
        this.session._ndShoreEscape === curCtl ||
        !!this.session.current?.params?.shore
      ))
    )
    // Отказ в перехвате не должен отменять навык или создавать эпизод.
    const action = decision.selected?.id
    const urgent = decision.level === 4 || !!state.hotFloor || state.drowning || state.inCloud || state.endermanExposed ||
      (state.burning && !state.fireResistance && state.water)
    const keepMeal = decision.continueMeal && !urgent && (!this.episode && !this.pending ||
      this.episode?.action.id === 'Eat' || this.episode?.action.id === 'Heal')
    const priority = action && handPriority[action]
    const busy = priority && !urgent && !activeMeal && (!this.episode || decision.change) &&
      hand && !hand.canEquip('tactics', priority, now) && !routeHand(curCtl?.replanAfterReflex, lease)
    if (busy || keepMeal || (activeThreatResponse && !this.episode && !this.pending)) {
      this.arbiter.restore(arbiterBefore)
      return
    }
    const fallOnly = !decision.selected && (state.dangerousFall || state.emergencyController) && threatLevel({ ...state, dangerousFall: false, emergencyController: false }) < 3
    // Peaceful open-water breath-bob during `goto` (observed open water: waterCeilingBlocked === false, no hostiles,
    // not criticalAir): pause & resume goto via Emergency lease (`_ndReflexTake`) instead of aborting with STRATEGY_INTERRUPTED (W3-2).
    const openWaterBreath = decision.selected?.id === 'Surface' && this.session.current?.name === 'goto' &&
      state.waterCeilingBlocked === false && typeof state.oxygenLevel === 'number' &&
      !state.criticalAir && !state.waterEmergency && !state.waterEscape &&
      !hasObservedTarget(state) && !state.burning && !state.lava && !state.explosion && !state.inCloud
    // Underground stronghold corridor & portal room (`stronghold mode=room|fill`): let TacticalSystem run local defense
    // via lease while healthy (hp >= 12) without marking substantive/aborting FindStronghold or EnterEnd into a stage pause (w17a/w17c s2).
    const strongholdMode = String(this.session.current?.params?.mode || '')
    const strongholdRoomResume = this.session.current?.name === 'stronghold' &&
      (strongholdMode === 'room' || strongholdMode === 'fill') &&
      !hazard && !lethalEmergency && !state.endermanExposed &&
      ((state.health >= 12 && decision.level <= 3) || (onlySilverfishThreat && state.health >= 10 && decision.level <= 4)) &&
      (!decision.selected || /^(Fight|Shield|Eat|Dodge|BlockOff|Hide|Flee|CreateDistance)$/.test(decision.selected.id))
    // Маршрут умеет пересчитать шаг при возврате управления. Защита
    // по-прежнему получает тело. Авария требует пересмотра всей цели.
    const canReplan = !!curCtl?.replanAfterReflex && !urgent && !hazard && !lethalEmergency
    const resumeAfterTactical = canReplan || openWaterBreath || strongholdRoomResume
    const commanded = !state.waterEmergency && !state.criticalAir && commandedEscape(this.session, state)
    const localEscape = commanded && ['escape_fire', 'goto', 'refuge', 'shelter'].includes(curName)
    const waterSurfacingOwned = this.waterSurfacingOwned(state)
    // Временная защита маршрута уже записана по действиям. При эскалации
    // начало инцидента и прерванная цель должны относиться к самой аварии.
    if (decision.level >= 2 && !canReplan) {
      // Чистое падение под рефлексом (и спокойный вдох на открытой воде / бой в коридоре крепости / активный escape_fire / шаг с огня / пещерное укрытие / ne_burrow / водное всплытие) не «существенно»: по его концу release() не рвёт навык.
      if (!fallOnly && !resumeAfterTactical && !activeThreatResponse && !localEscape && !(commanded && curName === 'ne_burrow') && !waterSurfacingOwned) this.substantive = true
      this.incident ||= { at: state.at, hp: state.health, threat: decision.level, actions: new Set(), chain: [], state: stateSnapshot(state, this.session.bot), intent: this.session.current?.ctl }
      this.incident.threat = Math.max(this.incident.threat, decision.level) as ThreatLevel
    }
    if (decision.level === 0 && !this.episode && !this.pending && !this.session.reflex) { this.release('safe'); return }
    // Уворот/побег по приказу (арена 12.10: рывок от зелья и булавы, джук от лука, ветер, жемчуг, элитры, укрытие) — это уже
    // ответ на угрозу: щит/бой тактики рвали его («reflex: действие прервано», mace-5: булава сверху — угроза 3-го уровня,
    // и рывок обрывался щитом). Пока он идёт — тактика не вмешивается; аварии (падение, лава) — свой рефлекс Emergency.
    // Активное всплытие (`unstuck`/`surface` в воде или при oxygen < 18, `escape_water`, `clear_water`) тоже защищено (W191 w190-l3 s4@47m).
    // W205 (w204-l3/s1@106.4m) + W206 (w205-l3/s3,s4): если до старта escape_fire / короткого шага с огня / пещерного укрытия / всплытия
    // уже висел конкурирующий тактический эпизод (Flee/CreateDistance/Eat/BlockOff), снимаем его аренду, чтобы навык не рвался на 0-м тике.
    if (waterSurfacingOwned || commanded) {
      if ((localEscape || waterSurfacingOwned) && this.episode &&
          !['FreeEmbedded', 'UseWater', 'ClimbOut'].includes(this.episode.action.id) &&
          locks.owner(this.session)?.ctl !== this.session._refugeBuild) {
        locks.cancel(this.session)
      }
      this.arbiter.restore(arbiterBefore)
      return
    }
    if (activeThreatResponse) { this.arbiter.restore(arbiterBefore); return }
    if ((decision.level >= 3 || state.waterEscape || breakFight) && !fallOnly && !resumeAfterTactical) this.interruptSkill(decision.level)
    // A fireball disappears on impact, before its later hurt sample. The observed shooter remains: cancelling the
    // started guard here dropped offhand use before the native five-tick ACK (sr1011-b ghast scene). Keep its existing
    // bounded executor unless a more valuable defence or an emergency takes over; unseen shooters do not hold it.
    if (this.pending && this.episode?.action.id === 'Shield' && decision.level < 3 && shieldCanContinue(state) &&
        (!decision.selected || decision.selected.score <= this.episode.action.score)) {
      this.arbiter.restore(arbiterBefore)
      this.arbiter.hold(this.episode.action)
      return
    }
    // The consumed bucket disappears before the water ACK. Keep this bounded action through extinguish + pickup.
    if (this.pending && this.episode?.action.id === 'UseWater' && decision.level < 3 && !hazard &&
        (!decision.selected || decision.selected.score <= this.episode.action.score)) {
      this.arbiter.restore(arbiterBefore)
      this.arbiter.hold(this.episode.action)
      return
    }
    // Losing contact while a wall is placed must not cancel bounded defence for Shield. A flight runs to its own safe
    // distance: released at the 16-block sight edge, a pursuer still inside its FOLLOW_RANGE walked back into contact.
    // A calm sample is not the server receipt of a pending bite or recovery.
    // Likewise, do not cancel an active creeper Dodge at d=3.5 when the creeper briefly steps around a cave corner (W8-3b).
    const dodge = this.episode?.action.id === 'Dodge' && this.bot?.entity?.position
    const signals = dodge ? creeperSignals(this.session.bot, 16) : []
    const creeperStillNear = dodge && (signals.some(s => s.d < 7.5) || !signals.length &&
      (this.episode!.state.enemies as MinecraftEntity[]).some(e => e.kind === 'creeper' && !e.unseen && e.d < 7.5))
    if (this.pending && (decision.level <= 1 && ['Fight', 'LastStand', 'BlockOff', 'PillarUp', 'DigDown', 'Hide', 'Heal', 'Eat'].includes(this.episode?.action.id || '') ||
      decision.level <= 2 && creeperStillNear && !hazard ||
      decision.level === 0 && ['FreeEmbedded', 'FlightEscape', 'PearlEscape', 'ClimbOut', 'WebBoatEscape', 'BoatLavaHop', 'Flee', 'CreateDistance'].includes(this.episode?.action.id || ''))) {
      this.arbiter.restore(arbiterBefore)
      if (this.episode) this.arbiter.hold(this.episode.action)
      return
    }
    if (decision.release) {
      if (locks.owner(this.session)?.source === 'lava-nav') { this.arbiter.restore(arbiterBefore); return } // a dry central cell is not the lava packet's all-clear
      if (this.episode && (decision.level === 0 || locks.owner(this.session)?.owner !== 'Emergency')) locks.cancel(this.session)
      if (decision.level === 0) this.release('safe')
      return
    }
    if (!decision.selected || !decision.change && this.episode) return
    if (decision.selected.id === 'Fight' && fighting && decision.level < 3) { this.arbiter.restore(arbiterBefore); return }
    // The fight skill is already the favourable fight: a run the arbiter picked only because Fight sat out its re-entry
    // (dropped a moment ago) must not take the hands from it — native slot 1 14.10: a lone zombie, Fight 90 > Flee 65, the
    // fight RPC interrupted by Flee four rounds out of four, the zombie left alive to follow.
    const fightBest = decision.candidates.find(candidate => candidate.id === 'Fight')
    if (fightBest && fightBest.score >= decision.selected.score && fighting && decision.level < 3) { this.arbiter.restore(arbiterBefore); return }
    const active = locks.owner(this.session)
    const repelDuringClimb = active?.source === 'ClimbOut' && decision.selected.id === 'Fight' && canRepelLavaAttacker(state)
    const fluidHandoff = (active?.source === 'fall-controller' && state.lava) ||
      (active?.source === 'FreeEmbedded' && state.lava && !state.fireResistance)
    if (active?.owner === 'Emergency' && !state.waterEmergency && !state.criticalAir && decision.selected.id !== 'FreeEmbedded' && !repelDuringClimb && !fluidHandoff) { this.arbiter.restore(arbiterBefore); return }
    this.begin(decision.selected, decision.candidates, state, decision.level, arenaFight, openWaterBreath, resumeAfterTactical)
  }

  private lavaLandingComplete(state: TacticalState): boolean {
    const ctl = this.episode?.lavaLandingCtl
    if (!this.pending || !ctl || locks.owner(this.session)?.ctl !== ctl || state.health <= (this.session.cfg?.lowHealth ?? 8) ||
        state.burning || state.hotFloor || state.lavaEscapePending || state.inWater || state.blast || state.enemies.some(enemy => enemy.threatening)) return false
    const body = this.bot?.entity, world = this.bot as CollisionWorld
    if (!body?.onGround || body.isInLava || !body.position) return false
    const p = body.position, support = supportAt(world, p, .04)
    return !!support && p.x >= support.box.minX && p.x <= support.box.maxX && p.z >= support.box.minZ && p.z <= support.box.maxZ && bodyClear(world, p)
  }

  private waterSurfacingOwned(state: TacticalState | null): boolean {
    const current = this.session.current
    if (!current?.ctl || current.ctl.aborted || !state) return false
    if (state.lava || state.explosion || state.embedded) return false
    return surfacingIntent(current, state)
  }

  private interruptSkill(level: ThreatLevel): void {
    const current = this.session.current
    if (!current?.ctl || current.ctl.aborted) return
    if (this.waterSurfacingOwned(this.state)) return
    const wingActed = current.name === 'wing_orbit' && (this.incident?.actions.size ?? 0) > 0
    if (!wingActed && commandedEscape(this.session, this.state) && !this.state?.waterEmergency && !this.state?.criticalAir) return
    current.ctl.interruptedBy = { type: 'tactical', threatLevel: level, requireObservation: true }
    current.ctl.abort()
  }

  private begin(action: Candidate, candidates: Candidate[], state: TacticalState, level: ThreatLevel, arenaFight = false, openWaterBreath = false, noInterrupt = openWaterBreath): void {
    const previous = this.episode
    if (previous) { this.finish(previous, 'preempted', { by: action.id }); locks.cancel(this.session) }
    const lavaLanding = arenaFight && level === 4 && state.lavaAhead && (action.id === 'Flee' || action.id === 'CreateDistance') &&
      !state.lava && !state.hotFloor && !state.burning && !state.lavaEscapePending && !state.inWater && !state.drowning &&
      !state.waterEscape && !state.blast && threatLevel({ ...state, lavaAhead: false }) < 4
    const episode: Episode & { lavaLandingCtl?: Controller } = { action, at: state.at, hp: state.health, level, candidates, token: ++this.generation, state: stateSnapshot(state, this.session.bot), intent: this.session.current?.ctl }
    this.episode = episode
    this.escapes.begin(action.id, this.escapeObservation(state))
    this.incident?.actions.add(action.id)
    this.incident?.chain.push(action.id)
    this.session.bus.emit('tactical_selected', { action: action.id, threatLevel: level, candidates, during: this.session.current?.name || null,
      ...(state.lavaAhead ? { lavaAhead: true, health: state.health, position: this.session.bot.entity.position.clone() } : {}) })
    let ending = 'completed'
    const pending: Promise<unknown> = locks.start(this.session, async (ctl: Controller) => {
      if (lavaLanding) episode.lavaLandingCtl = ctl
      // Просроченный eat не должен восстанавливать слот посреди аварийного действия.
      const hand: HandLock | undefined = this.session.handLock
      const previousHand = hand?.current()
      if (previousHand && (level === 4 || previousHand.kind === 'consume' || (handPriority[action.id] ?? 0) > previousHand.priority)) {
        hand?.release(previousHand)
      }
      try {
        const result = await (this.ports.execute ? this.ports.execute(action, ctl, state) : this.execute(action, ctl, state, openWaterBreath))
        if (result && typeof result === 'object' && 'failed' in result && result.failed) {
          ending = 'failed'
          this.session.bus.emit('tactical_failed', { action: action.id, reason: 'reason' in result ? result.reason : 'action not confirmed', threatLevel: level })
        }
        return result
      }
      catch (error) {
        ending = ctl.aborted ? 'interrupted' : 'failed'
        const reason = error instanceof Error ? error.message : String(error)
        if (!ctl.aborted && action.id !== 'FreeEmbedded') this.session.bus.emit('tactical_failed', { action: action.id, reason, threatLevel: level })
        return { error: reason }
      }
      finally {
        if (ctl.aborted) ending = 'interrupted'
        if (!noInterrupt && this.episode === episode && level >= 2 && this.session.current?.ctl === episode.intent) this.interruptSkill(level)
      }
    }, { source: action.id, owner: openWaterBreath || level === 4 || ['FlightEscape', 'PearlEscape', 'WebBoatEscape', 'UseFireResistance', 'ClimbOut', 'BoatLavaHop'].includes(action.id) ? 'Emergency' : 'Tactical', priority: level === 4 || ['FlightEscape', 'PearlEscape', 'WebBoatEscape', 'UseFireResistance', 'ClimbOut', 'BoatLavaHop'].includes(action.id) ? 3 : 2, preempt: true })
    this.pending = pending
    void pending.then(result => {
      if (this.episode !== episode) return
      // A flight that reported safety ends the old hit's contact (else the 1.5 s hit memory restarts the same flight).
      if ((action.id === 'Flee' || action.id === 'CreateDistance') && result && typeof result === 'object' &&
          ((result as { mode?: string }).mode === 'оторвался' || (result as { safe?: boolean }).safe === true)) this.session._tacticalRetreatSafeAt = clock.now()
      // So does a kill: the dead attacker's hit kept "contact" for 1.5 s and started a flight from nobody (stress stand
      // fuzz-513: Fight killed the spider, CreateDistance with no enemy in sight, then a new skeleton read as a flap).
      if ((action.id === 'Fight' || action.id === 'LastStand') && result && typeof result === 'object' && (result as { killed?: boolean }).killed) {
        this.session._tacticalRetreatSafeAt = clock.now()
        if (S4D()) this.arbiter.forgive('Fight')
      }
      if (result && typeof result === 'object' && 'cancelled' in result && result.cancelled) ending = 'interrupted'
      const failed = ending === 'failed' || !!(result && typeof result === 'object' && 'unavailable' in result && result.unavailable)
      if (action.id === 'Shield' && level === 1 && ending === 'completed' && !failed) {
        for (const e of state.enemies) if (e.threatening && !e.unseen) this.guarded.add(e.id)
      }
      // A strike that ends in the tick it began did nothing (farm 06.10, slot 21: Fight vs a hovering blaze "out of melee",
      // 0 swings, 447 re-selections); it sits out like a failure.
      // So does a refuge run that ended at once (already healed, nothing to hide from): re-selected on each sample otherwise
      // (stress stand fuzz-730: Hide>Heal>Hide, each "healed" in a tick at level 2 with a skeleton at 10 blocks).
      // A run that "escaped" at once had nobody in reach to run from (a shot still flying from a shooter already past its
      // range): Flee and CreateDistance - one run under two names - sit out together (stand fuzz-68: CD>Flee>CD in 6 ticks).
      // So does one that "escaped" within a second while the incident goes on (burning at low health, a zombie past 17 blocks:
      // each run safe in 3 ticks, CD>Flee>CD - stand fuzz-5085).
      const run = action.id === 'Flee' || action.id === 'CreateDistance'
      const escaped = !!result && typeof result === 'object' && ((result as { mode?: string }).mode === 'оторвался' || (result as { safe?: boolean }).safe === true)
      const idle = (IDLE_COOLED.has(action.id) || run) && clock.now() - episode.at < 100 &&
        !(result && typeof result === 'object' && 'killed' in result && result.killed) || run && escaped && clock.now() - episode.at < 1000
      const skipCooldown = action.id === 'FreeEmbedded' ||
        action.id === 'Dodge' && state.explosion ||
        action.id === 'Surface' && !!(state.waterEmergency || state.criticalAir || state.drowning)
      // W194 (w193-l3/slot-1@103.2m): escapeFire's safe-step loop runs 1200ms (>=1000ms), so a failing tactical Eat
      // ("fire contact remains before recovery bite") or dry-fire Flee/CreateDistance NEVER entered failedAt cooldown
      // and looped 7x in a row until HP=0. Put explicit Eat / dry-fire retreat failures up to 2500ms on cooldown too.
      const elapsed = clock.now() - episode.at
      const failedFireAction = failed && (action.id === 'Eat' || (run && !state.lava)) && elapsed < 2500
      if (((failed || idle) && elapsed < 1000 || failedFireAction) && !skipCooldown) {
        for (const id of run && (idle || failedFireAction) ? ['Flee', 'CreateDistance'] as const : [action.id]) this.failedAt.set(id, clock.now())
      }
      this.finish(episode, ending, result)
      this.episode = null
      this.arbiter.finished()
    }).finally(() => {
      if (this.pending !== pending) return
      this.pending = null
      if (!this.episode) {
        try { this.state = this.ports.observe(this.session) } catch {}
      }
      if (!this.episode && (!this.state || threatLevel(this.state) === 0)) this.release('safe')
    })
  }

  private async execute(action: Candidate, ctl: Controller, state: TacticalState, openWaterBreath = false): Promise<unknown> {
    const session = this.session
    const bot = session.bot
    // The strike goes to the nearest foe a sword reaches (the entity table order is arbitrary: a LastStand against a
    // circling phantom walked to a brute 13 blocks away that had not even engaged - stress stand).
    const enemy = state.enemies.filter(candidate => candidate.threatening)
      .sort((a, b) => Number(meleeReachable(b)) - Number(meleeReachable(a)) || a.distance - b.distance)
      .find(candidate => bot.entities[candidate.id]?.position &&
      bot.entities[candidate.id].isValid !== false && (candidate.unseen || pick.aim(bot, bot.entities[candidate.id], {
        range: state.polarBear?.id === candidate.id ? 32 : action.id === 'Shield' ? Math.max(16, candidate.distance + 1) : 16 })?.point))
    if ((action.id === 'Fight' || action.id === 'LastStand') && !enemy) {
      return { unavailable: true, reason: 'observed target disappeared or lost line of sight before act' }
    }
    switch (action.id) {
      case 'BoatLavaHop': {
        const result = await runBoatHop(session, ctl)
        if (!result.ok && !ctl.aborted) throw Object.assign(new Error(result.why || 'boat hop exit not confirmed'), { detail: result })
        return result
      }
      case 'WebBoatEscape': {
        const result = await webBoatEscape(session, ctl)
        if (!result.ok && !ctl.aborted) throw new Error(result.why || 'web boat rescue not confirmed')
        return result
      }
      case 'FlightEscape': case 'PearlEscape': {
        // W132/8: source and reserve of the throw must be visible in the log — who ordered the pearl and how much of the eyes reserve is being spent.
        if (action.id === 'PearlEscape') {
          const hop: typeof import('../../pearl-hop') = require('../../pearl-hop')
          const resv = hop.pearlReserve(bot)
          console.log(`[pearl-escape] PearlEscape: source — tactics, pearls ${resv.pearls}, eyes ${resv.eyes} (need ${resv.need} more toward ${resv.eyes + resv.need}), reserve draw after throw: ${resv.afterThrow < 0 ? `yes (${resv.afterThrow})` : 'no'}`)
        }
        const escape = createEmergencyEscape(bot, { away: () => enemy ? bot.entities[enemy.id]?.position : null })
        const result = await escape.run(ctl, action.id === 'FlightEscape' ? 'flight' : 'pearl')
        if (!result.ok && !ctl.aborted) throw new Error(result.why || 'emergency escape not confirmed')
        return result
      }
      case 'UseFireResistance': {
        const result = await drinkFireResistance(session, ctl)
        if (!result.ok && !ctl.aborted) throw new Error(result.why || 'fire resistance not confirmed')
        return result
      }
      case 'ClimbOut': {
        const result = await climbFromLava(session, ctl)
        if (!result.ok && !ctl.aborted) throw new Error(result.why || 'lava climb not confirmed')
        return result
      }
      case 'FreeEmbedded': {
        if (inLava(bot) && canQuenchLava(bot)) {
          const quenched = await quenchLavaWithWater(session, ctl)
          if (ctl.aborted) return { cancelled: true }
          if (quenched.ok && !inLava(bot) && !session.autopilot?.buriedBy(bot)) return { freed: true, quenched: true, dug: 0 }
        }
        const result = await session.autopilot?.freeIfBuried(bot, { ctl, force: true })
        if (ctl.aborted) return { cancelled: true }
        if (inLava(bot) && canQuenchLava(bot)) {
          const quenched = await quenchLavaWithWater(session, ctl)
          if (ctl.aborted) return { cancelled: true }
          if (quenched.ok && !inLava(bot) && !session.autopilot?.buriedBy(bot)) return { freed: true, quenched: true, dug: result?.dug || 0 }
        }
        if (result?.freed === false || session.autopilot?.buriedBy(bot)) {
          const reason = result?.reason || 'body remains embedded after visible escape dig'
          session.bus.emit('tactical_failed', { action: action.id, reason, threatLevel: 4 })
          throw Object.assign(new Error(reason), { code: 'STILL_EMBEDDED' })
        }
        return result ?? { freed: true, dug: 0 }
      }
      case 'LastStand': {
        const result = await (require('../../combat') as typeof import('../../combat')).fight(session, ctl, { target: enemy ? '#' + enemy.id : undefined,
          allowPlayer: enemy?.player, timeoutSeconds: 15, lastStand: true, retreatAtHealth: 0, purpose: 'defense' })
        // A whole stand without a swing (a crossbow piglin across a gap): retry only after contact conditions change (c15-5-1 14.10: five
        // stands of 15 s at a shooter 5 blocks off, 9 -> 0 hp).
        if (enemy && !enemy.player && /nether/.test(String(bot.game?.dimension || '')) && result && typeof result === 'object' && !ctl.aborted &&
            !(result as { swings?: number }).swings && !((result as { kills?: unknown[] }).kills || []).length) rememberUnreachable(session, bot.entities[enemy.id])
        return result
      }
      case 'Fight': {
        if (state.polarBear?.action === 'Fight') return (require('../../combat') as typeof import('../../combat')).fight(session, ctl, {
          target: '#' + state.polarBear.id, purpose: 'defense', lastStand: true, shield: 'always', timeoutSeconds: 15 })
        const attacker = state.enemies.find(candidate => candidate.threatening && candidate.distance <= 3 &&
          bot.entities[candidate.id]?.isValid !== false && bot.entities[candidate.id]?.position &&
          pick.aim(bot, bot.entities[candidate.id], { range: 3.2 })?.point)
        if (attacker && canRepelLavaAttacker(state)) {
          return (require('../../combat') as typeof import('../../combat')).fight(session, ctl, { target: '#' + attacker.id, allowPlayer: attacker.player,
            timeoutSeconds: 4, purpose: 'defense', repelLava: true })
        }
        if (/nether/.test(String(bot.game?.dimension || '')) && enemy) {
          const entity = bot.entities[enemy.id]
          const result = await guard.react(session, ctl, { force: { e: entity, why: 'tactical fight' }, _owned: true, duelMs: 15000, sitMs: 8000 })
          // Not reached in the whole duel (across a gap, a crossbow out of a sword's reach): remember the failed contact -
          // c13-5-3 14.10: a piglin at 8 blocks behind a drop, Fight "out of reach" 179 times a minute, 90 minutes of the run gone.
          if (!ctl.aborted && result?.duel?.stopped === 'не достать' && !result.duel.swings) rememberUnreachable(session, entity)
          return result
        }
        return (require('../../combat') as typeof import('../../combat')).fight(session, ctl, { target: enemy ? '#' + enemy.id : undefined, allowPlayer: enemy?.player, timeoutSeconds: 15, engaged: true })
      }
      case 'ClearWeb': {
        const hasPlayerFoe = state.enemies.some(e => e.player && e.threatening)
        const result = await clearWeb(bot, ctl, { skipThreatCheck: !hasPlayerFoe })
        return !result.ok && !ctl.aborted ? { ...result, failed: true, reason: result.why || 'cobweb not cleared' } : result
      }
      case 'Dodge':
        // Primed TNT: run - out of its 8 blocks in a 2 s sprint of the 4 s fuse. The shield faces one source, and a TNT on the
        // other side killed the shielded bot (arena 16.10, user: «не щитом надо прикрываться, а убегать»). If it is already too
        // late to outrun the fuse, raise the shield immediately unless a lethal drop waits behind the body.
        if (state.blast === 'tnt') {
          const me = bot.entity.position
          const late = tntCharges(bot, me).some(c => c.primed && c.position.distanceTo(me) + 0.26 * c.fuse < TNT_REACH)
          const source = late && state.shield ? shieldableBlast(bot, session._ndFoes) : null
          if (source && !dropBehind(bot, source.entity.position)) return { late: true, ...await shieldBlast(session, ctl, session._ndFoes) }
          const ran = await dodgeBlast(session, ctl, session._ndFoes)
          return ran.cornered && state.shield && !ctl.aborted ? shieldBlast(session, ctl, session._ndFoes) : ran
        }
        // S4d: with a shield the blast is taken on it, facing the source (tactics/blast.ts shieldBlast) - unless a fall waits
        // behind the body: the explosion knockback still applies to a blocking player (ServerExplosion.hurtEntities pushes
        // every entity whose damage was not cancelled).
        if (S4D() && state.shield && state.blast !== 'falling_block') {
          const source = shieldableBlast(bot, session._ndFoes)
          if (source && !dropBehind(bot, source.entity.position)) return shieldBlast(session, ctl)
        }
        return state.blast ? dodgeBlast(session, ctl) : survival.dodgeCreeper(session, ctl, {})
      case 'Flee': case 'CreateDistance':
        if (state.inCloud && !state.hotFloor && !state.lava) {
          const cloudRes = await escapeCloud(bot, ctl)
          if (ctl.aborted) return { cancelled: true }
          if (!hasObservedTarget(state)) return cloudRes.ok ? { ...cloudRes, safe: true } : { ...cloudRes, failed: true, reason: cloudRes.how }
        }
        // Lava: the swim out. Burning on dry ground: a water bucket puts it out (escapeFire pours it); without one a run does
        // not, and escapeFire's blind 1.2 s sprint-jump toward the nearest floor cell went over platform and bridge edges
        // (review g, S4c) - the run is smartFlee's from the shooters (edge guard, stepSafe, no fire cells).
        // No foe in sight while burning: smartFlee "escaped" nobody in a tick and the body stood in burning grass (s8-f3-15).
        if (state.lava && canQuenchLava(bot)) {
          const quenched = await quenchLavaWithWater(session, ctl)
          if (ctl.aborted) return { cancelled: true }
          if (quenched.ok && !inLava(bot)) return { ...quenched, safe: true }
        }
        if (state.hotFloor || state.lava || state.burning && !state.fireResistance && (state.water || !hasObservedTarget(state))) {
          const result = await (require('../../director') as typeof import('../../director')).escapeFire(session, ctl)
          return result.status === 'failed' ? { ...result, failed: true, reason: result.detail?.how || 'contact escape not confirmed' } : result
        }
        // Past the default FOLLOW_RANGE 16 (Mob.createMobAttributes): smartFlee's own 14 left the creeper/skeleton/spider
        // still targeting, so it walked back into contact and the same flight repeated (stress stand, charged-creeper).
        // smartFlee steers by mobs only: near a primed TNT the first leg is dodgeBlast (TNT and mobs), then the flight.
        if (blastNear(bot, 2)) await dodgeBlast(session, ctl)
        if (ctl.aborted) return { cancelled: true }
        // An attacking player is a pursuer too (smartFlee steers by mob doctrine; without him it "escaped" in a tick).
        return flee.smartFlee(session, ctl, { timeoutMs: FLEE_TIMEOUT_MS, reason: 'tactical', safeDist: state.polarBear ? polarBear.MECH.followMax + polarBear.MECH.reach : FLEE_SAFE_DISTANCE, chaseExit: true,
          foes: state.enemies.filter(foe => foe.player && foe.threatening).map(foe => foe.id) })
      case 'DigDown':
        if (state.enemies.some(foe => foe.threatening && foe.kind === 'enderman')) {
          const fortify: typeof import('../../fortify') = require('../../fortify')
          const valid = () => bot.entity.onGround && survival.holePlan(bot, session.mcData, fortify.feetCell(bot))
          if (!valid()) return { failed: true, reason: 'physical hole disappeared before descent' }
          await fortify.centerInCell(bot)
          if (ctl.aborted) return { cancelled: true }
          if (!valid()) return { failed: true, reason: 'physical hole changed while centering' }
          const previous = session._refugeBuild
          session._refugeBuild = ctl
          let entry: any
          try {
            entry = await (require('../../survival/enter-shelter') as typeof import('../../survival/enter-shelter')).enterShelter(session, ctl,
              { depth: 3, torch: false, box: false, maxSwings: 5, center: true })
          } finally { if (session._refugeBuild === ctl) session._refugeBuild = previous }
          if (ctl.aborted) return { cancelled: true, entry }
          if (!entry.sealed || !survival.refugeLook(session).pocket) return { failed: true, entry, reason: 'closed hole was not confirmed' }
          // The same recovery runs only after the existing pocket is real. Its generic outrun preface cannot help against
          // a teleporting pursuer and must not replace the selected descent before a single block is dug.
          const result = await survival.refuge(session, ctl, { minHp: 16, maxSeconds: 30, stayIn: true, why: 'tactical DigDown' })
          return result?.code && result.code !== 'OK' ? { ...result, entry, failed: true, reason: result.stopped || 'refuge was not confirmed' } : { ...result, entry }
        }
      case 'BlockOff': case 'PillarUp': case 'Hide': case 'Heal':
        {
          if (action.id === 'PillarUp' && state.polarBear) return polarBear.pillar(session, ctl, state.polarBear)
          // Nether walkers out of reach (netherHide): the guard's hole two down or its pillar, then strikes from it. The episode
          // holds its own flag while it digs, climbs and sits: airborne steps and the shrinking head room flipped the flag off
          // mid-climb, and CreateDistance took the hands 0.3 s in (try-lab-ne-piglin c3, brute: 7 of 8 died).
          if (action.id === 'PillarUp' && state.netherHide && /nether/.test(String(bot.game?.dimension || ''))) {
            const walkers = () => netherWalkers(session)
            const near = walkers()[0]
            if (!near) return { unavailable: true, reason: 'no visible walker left before taking cover' }
            session._ndHideCtl = ctl
            try { return await guard.react(session, ctl, { force: { e: near, why: 'tactical hide' }, _owned: true, hide: true, sitMs: 8000, walkers }) }
            finally { if (session._ndHideCtl === ctl) session._ndHideCtl = null }
          }
          const nightBlockOff = process.env.ND_OW_NIGHT_BLOCKOFF === '1'
          const paidRangedBox = state.owRangedApproachHp !== undefined && String(bot.game?.dimension || '').replace(/^minecraft:/, '') === 'overworld'
          const committedBox = nightBlockOff || paidRangedBox
          // The selected shelter was already priced against flight; its executor must build before generic recovery.
          if (action.id === 'BlockOff' && (piglinNiche(state) || committedBox && /overworld/.test(String(bot.game?.dimension || ''))) &&
              (!committedBox || !survival.refugeLook(session).pocket)) {
            const site = survival.refugeLook(session)
            const how = piglinNiche(state) ? 'niche' : survival.chooseRefuge(site).how
            if (how !== 'box' && how !== 'niche') return { failed: true, reason: 'selected box geometry changed before construction' }
            const previous = session._refugeBuild
            session._refugeBuild = ctl
            let entry: any
            try {
              const hold: typeof import('../../survival/hold-out') = require('../../survival/hold-out')
              entry = await (how === 'niche' ? hold.takeNiche : hold.takeBox)(session, ctl, site, () => {})
            } finally { if (session._refugeBuild === ctl) session._refugeBuild = previous }
            if (ctl.aborted) return { cancelled: true, entry }
            if (!entry || committedBox && entry.intruder || !survival.refugeLook(session).pocket) return committedBox
              ? { failed: true, entry, reason: 'selected box was not sealed or is occupied' }
              : { failed: true, reason: 'piglin niche was not sealed or is occupied' }
          }
          const result = await survival.refuge(session, ctl, { minHp: 16, maxSeconds: 30, stayIn: action.id === 'BlockOff', why: 'tactical ' + action.id })
          return result?.code && result.code !== 'OK' ? { ...result, failed: true, reason: result.stopped || 'refuge was not confirmed' } : result
        }
      case 'Eat': {
        if (state.burning && !state.fireResistance) {
          const escape = await (require('../../director') as typeof import('../../director')).escapeFire(session, ctl)
          if (ctl.aborted) return { cancelled: true }
          if (escape.status !== 'done') return { failed: true, reason: 'fire contact remains before recovery bite', detail: escape.detail }
        }
        return foodActions.eat(session, ctl, {})
      }
      case 'Shield': {
        const combat: typeof import('../../combat') = require('../../combat')
        const shield = combat.makeShield(session, ctl, { shield: 'always' })
        let abort!: () => void
        const cancelled = new Promise<void>(resolve => { abort = resolve; if (ctl.aborted) resolve(); else ctl.onAbort.push(abort) })
        try {
          if (!await shield.wear()) throw new Error('shield unavailable')
          if (state.owGuard) await bot.lookAt(new Vec3(state.owGuard.point.x, state.owGuard.point.y, state.owGuard.point.z), true)
          else if (enemy && !enemy.unseen && bot.entities[enemy.id]) await bot.lookAt(bot.entities[enemy.id].position.offset(0, 1.5, 0), true)
          if (ctl.aborted) return { cancelled: true }
          const deadline = clock.now() + combat.SHIELD_NATIVE_CONFIRM_MS
          await shield.raise(true)
          for (;;) {
            if (ctl.aborted) return { cancelled: true }
            const failure = shield.failure()
            if (failure) throw new Error(failure)
            const observed = observeTactics(session)
            const permissible = shieldCanContinue(observed)
            if (!permissible || clock.now() >= deadline && (observed?.owGuard === undefined || !shield.blocking())) {
              // The threat passing before the server confirmed the block is not a failed shield (farm telemetry 06.10:
              // 13 of 28 Shields "failed", several within 1-2 ticks of raising); only the confirmation deadline is.
              if (!shield.blocking() && permissible) throw new Error('shield blocking not confirmed')
              return { shielded: shield.blocking(), shield: shield.report() }
            }
            const facing = observed.enemies.filter(candidate => candidate.threatening).sort((a, b) => a.distance - b.distance)
              .find(candidate => bot.entities[candidate.id]?.position && bot.entities[candidate.id].isValid !== false &&
                pick.aim(bot, bot.entities[candidate.id], { range: Math.max(16, candidate.distance + 1) })?.point)
            if (observed.owGuard) {
              const p = observed.owGuard.point
              await bot.lookAt(new Vec3(p.x, p.y, p.z), true)
            } else if (facing) {
              const entity = bot.entities[facing.id]
              await bot.lookAt(entity.position.offset(0, (entity.height || 1.8) * .75, 0), true)
            }
            await Promise.race([movement.sleep(40), shield.cancelled, cancelled])
          }
        } finally {
          const i = ctl.onAbort.indexOf(abort)
          if (i >= 0) ctl.onAbort.splice(i, 1)
          shield.close()
        }
      }
      case 'UseWater': {
        const bucket = bot.inventory.items().find((item: MinecraftEntity) => item.name === 'water_bucket')
        if (!bucket || ctl.aborted) return { unavailable: true }
        if (inLava(bot) && canQuenchLava(bot)) {
          const quenched = await quenchLavaWithWater(session, ctl)
          if (ctl.aborted) return { cancelled: true }
          return { ...quenched, extinguished: quenched.ok, ...(quenched.ok ? {} : { failed: true, reason: quenched.why || 'lava water quench not confirmed' }) }
        }
        const result = await (require('../../director/fire') as typeof import('../../director/fire')).escapeFire(session, ctl)
        return { ...result, extinguished: result.status === 'done', ...(result.status === 'failed' ? { failed: true, reason: 'water extinguish not confirmed' } : {}) }
      }
      case 'Surface': {
        const headClear = () => {
          const eye = typeof pick.eyeOf === 'function' ? pick.eyeOf(bot) : bot.entity.position.offset(0, 1.62, 0)
          const head = bot.blockAt(eye)
          return !!head && head.boundingBox === 'empty' && (!movement.waterCell(head) || head.name === 'bubble_column')
        }
        if (openWaterBreath) {
          const until = clock.now() + 3500
          try {
            bot.setControlState('sprint', false)
            bot.setControlState('jump', true)
            while (!ctl.aborted && clock.now() < until) {
              if (headClear() && (bot.oxygenLevel ?? 20) >= 18) return { ok: true, how: 'open_water_breath' }
              await movement.sleep(50)
            }
            if (headClear()) return { ok: true, how: 'open_water_breath' }
          } finally { bot.setControlState('jump', false) }
          if (ctl.aborted) return { cancelled: true }
        }
        // Trapped under a solid cave/aquifer roof while drowning (even at y>=55 or oxygen<=10): dig an air pocket FIRST
        // (1-2s) instead of burning 15s inside escapeWater while suffocating from 20 -> 0 HP (W5-1b, W16-3a).
        const feetNow = bot.entity?.position?.floored?.()
        const solidRoofNear = !!(feetNow && (bot.blockAt(feetNow.offset(0, 2, 0))?.boundingBox === 'block' || bot.blockAt(feetNow.offset(0, 3, 0))?.boundingBox === 'block'))
        if ((state.waterCeilingBlocked || (!headClear() && solidRoofNear)) && (state.criticalAir || state.drowning || (state.oxygenLevel ?? 20) <= 12 || (bot.health ?? 20) <= 14)) {
          const pocket = await digAirPocket(bot, ctl)
          if (pocket.ok || ctl.aborted) return pocket
          const shortEsc = await movement.escapeWater(bot, ctl, { timeoutMs: 4000, visibleOnly: true })
          return shortEsc?.ok || ctl.aborted ? shortEsc : { ...shortEsc, ok: false, failed: true, reason: shortEsc?.error || pocket.how }
        }
        const res = await movement.escapeWater(bot, ctl, { timeoutMs: 15000, visibleOnly: true })
        if (res?.ok || ctl.aborted || !movement.inWater(bot)) return res
        // If head is ALREADY breathing at the water surface (waterEscape from Drowned, not underwater suffocation),
        // do NOT run digAirPocket (which returned ok:true in 0ms and spun 30x/s — W4-3); actively swim to shore instead!
        if (headClear() && !state.drowning && !state.criticalAir) {
          const holdOut = require('../../survival/hold-out') as typeof import('../../survival/hold-out')
          if (typeof holdOut.toShore === 'function') {
            const shore = await holdOut.toShore(session, ctl, { timeoutMs: 8000 })
            if (shore?.ok || ctl.aborted) return { ok: !!shore?.ok, how: 'to_shore', target: shore?.target }
          }
          return { ...res, ok: false, failed: true, reason: res?.error || 'surface shore escape not reached' }
        }
        const pocket = await digAirPocket(bot, ctl)
        if (pocket.ok || ctl.aborted) return pocket
        // Last resort when water column is open directly overhead: swim straight up until breathing.
        if (movement.waterCell(bot.blockAt((typeof pick.eyeOf === 'function' ? pick.eyeOf(bot) : bot.entity.position.offset(0, 1.62, 0)).offset(0, 1, 0)))) {
          const until = clock.now() + 3000
          try {
            bot.setControlState('jump', true)
            while (!ctl.aborted && clock.now() < until) {
              if (headClear()) return { ok: true, how: 'swim_up' }
              await movement.sleep(50)
            }
          } finally { bot.setControlState('jump', false) }
        }
        return { ...res, ok: false, failed: true, reason: res?.error || pocket.how }
      }
      case 'EndermanCanopy': {
        const result = await buildEndermanCanopy(bot, ctl)
        if (ctl.aborted) return { cancelled: true }
        return result.ok ? result : { ...result, failed: true, reason: result.how || 'enderman canopy not confirmed' }
      }
      case 'EnterPortal': return (require('../../nether') as typeof import('../../nether')).enter(session, ctl, { scan: 4, timeoutSeconds: 20, noIgniter: true })
    }
  }

  private finish(episode: Episode, result: string, detail?: unknown): void {
    const hp = this.session.bot?.health ?? 0
    let state = this.state
    try { state = this.ports.observe(this.session) || state } catch {}
    if (state) this.escapes.finish(episode.action.id, this.escapeObservation(state), result, result === 'completed' && (detail as { chased?: boolean } | undefined)?.chased === true)
    this.session.bus.emit('tactical_finished', { action: episode.action.id, result: hp <= 0 ? 'died' : result, hpBefore: episode.hp, hp,
      gameMs: clock.now() - episode.at, detail })
    // TODO plan, step 1: outcome died / killed / escaped / alive, next to the technical result.
    const facts = (detail && typeof detail === 'object' ? detail : {}) as { killed?: boolean; mode?: string; safe?: boolean }
    const outcome = hp <= 0 ? 'died' : facts.killed ? 'killed' : facts.mode === 'оторвался' || facts.safe ? 'escaped' : 'alive'
    this.ports.record({ level: 'tactical', skill: episode.action.id, skillVersion: 1, threat: episode.level,
      candidates: episode.candidates, selected: episode.action.id, sec: (clock.now() - episode.at) / 1000,
      hp0: episode.hp, hp, result: hp <= 0 ? 'died' : result, outcome, alive: hp > 0, detail, state: episode.state, body: (require('../../gamedata') as typeof import('../../gamedata')).bodySnapshot(this.session.bot, hp <= 0) })
  }

  private escapeObservation(state: TacticalState): EscapeObservation {
    const position = this.session.bot?.entity?.position || { x: 0, y: 0, z: 0 }
    const actions: ActionId[] = []
    const add = (id: ActionId, enabled: boolean | undefined) => { if (enabled) actions.push(id) }
    const route = state.escapeRoute || state.lava && !state.fireResistance
    add('Flee', route); add('CreateDistance', route)
    add('FlightEscape', state.flightEscape); add('PearlEscape', state.pearlEscape); add('EnterPortal', state.portal)
    add('WebBoatEscape', state.webBoatEscape)
    add('BoatLavaHop', state.boatLavaHop)
    add('UseFireResistance', state.fireResistancePotion && !state.fireResistance); add('ClimbOut', canClimbLava(state))
    add('Hide', state.cover && !state.lava)
    add('EndermanCanopy', state.endermanExposed)
    if (state.shelter) add(state.shelter, (state.blocks > 0 || state.shelter === 'DigDown' || state.shelter === 'Hide') && !state.lava)
    return { at: state.at, position: { x: position.x, y: position.y, z: position.z },
      threatDistance: state.enemies.filter(enemy => enemy.threatening).reduce<number | null>((distance, enemy) => distance === null ? enemy.distance : Math.min(distance, enemy.distance), null),
      exits: this.session._tacticalExitGeometry || '',
      available: actions.length > 0, actions, swim: state.lava || state.burning && !state.fireResistance && state.water, armed: state.weapon }
  }

  private release(reason: string): void {
    if (reason === 'unavailable' || reason === 'disconnected') {
      this.guarded.clear()
      locks.cancel(this.session)
      delete this.session._tacticalLavaClimbGoal
      this.state = null
      this.level = 0
      this.arbiter.finished()
    }
    if (reason === 'safe' && this.session._tacticalLavaClimbGoal) {
      const g = this.session._tacticalLavaClimbGoal
      if (g.failed || clock.now() >= g.deadline || (this.bot?.entity?.onGround && !inLava(this.bot))) delete this.session._tacticalLavaClimbGoal
    }
    if (this.episode) { this.finish(this.episode, reason); this.episode = null; this.arbiter.finished() }
    if (this.substantive) {
      // A worker accepted after waitForRelease belongs to the next plan.
      const current = this.session.current, incident = this.incident
      if (reason !== 'unavailable' && reason !== 'disconnected' && current?.ctl === incident?.intent) {
        // The level-two warning never took the controls. Keep the arena escort flying on all-clear.
        const escort = reason === 'safe' && this.level === 0 && incident?.threat === 2 && incident.actions.size === 0 &&
          current?.name === 'wing_orbit' && current.params?.arena && this.bot?.entity?.elytraFlying === true &&
          !this.pending && !this.session.reflex && !locks.owner(this.session)
        if (!escort) this.interruptSkill(this.level)
      }
      this.substantive = false
      this.escapes.clear()
      this.needsObservation = true
      this.session.replanRevision = (this.session.replanRevision || 0) + 1
      if (this.incident) {
        const hp = this.session.bot?.health ?? 0
        this.ports.record({ level: 'tactical_episode', threat: this.incident.threat,
          actions: [...this.incident.actions], chain: this.incident.chain, state: this.incident.state, sec: (clock.now() - this.incident.at) / 1000,
          body: (require('../../gamedata') as typeof import('../../gamedata')).bodySnapshot(this.session.bot), hp0: this.incident.hp, hp, result: hp <= 0 ? 'died' : reason, replanRevision: this.session.replanRevision })
        this.incident = null
      }
      this.session.bus.emit('tactical_released', { reason, replanRevision: this.session.replanRevision, requireObservation: true })
    }
  }

  detach(): void {
    const bot = this.bot
    if (!bot) return
    locks.cancel(this.session)
    this.release('disconnected')
    lavaNav.reset(this.session)
    bot.removeListener('physicsTick', this.onTick)
    bot.removeListener('health', this.onHealth)
    bot.removeListener('forcedMove', this.onForcedMove)
    bot.removeListener('death', this.resetHand)
    this.resetHand()
    bot.removeListener('end', this.onEnd)
    bot._client?.removeListener('damage_event', this.onDamage)
    this.bot = null
    this.buoyancyActive = false
    this.state = null
    this.level = 0
    this.observationError = undefined
    this.lastSample = -Infinity
    this.session._tacticalEmbedded = false
    this.escapes.clear()
  }
}

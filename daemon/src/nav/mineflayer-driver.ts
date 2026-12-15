import { Vec3 } from 'vec3'
import * as clock from '../game-clock'
import { HAND_PRIORITY, type HandLock } from '../tactics/hand-lock'
import { watchDigReceipt } from '../environments/dig-receipt'
import type { NavGoal, NavProfile, NavResult } from './types'
import type { Vec3i } from './astar'
import { navFeet } from './trail'
import { executeNav, type ExecuteNavOptions, type NavDriver } from './executor'
import { createMineflayerWorldView, rememberLavaPlug, type MineflayerBlockLike, type MineflayerBotLike } from './mineflayer-world'
import {
  canStepTransition, isPassable, isSolidSupport, isSafeFloor, isFallingBlock, isWater, isLava,
  isLavaOrFireAdjacent, lavaIngress, lavaInPassage
} from './safety'
import { blockAim } from '../pick'
import { steerTo } from '../blockmoves/geometry'

export interface NavControllerLike {
  readonly aborted: boolean
}

export interface MineflayerItemLike {
  readonly name: string
  readonly type?: number
  readonly count: number
  readonly maxDurability?: number
  readonly durabilityUsed?: number
}

export interface MineflayerDriverBot extends MineflayerBotLike {
  readonly entity?: {
    readonly position: Vec3
    readonly onGround?: boolean
    readonly width?: number
    readonly isInWater?: boolean
    readonly velocity?: Vec3
  } | null
  readonly inventory?: {
    items(): readonly MineflayerItemLike[]
  } | null
  readonly heldItem?: MineflayerItemLike | null
  readonly targetDigBlock?: { readonly position: Vec3 } | null
  stopDigging?(): void
  _ndToolFilter?(item: MineflayerItemLike, block: MineflayerBlockLike): boolean
  setControlState(control: string, state: boolean): void
  clearControlStates(): void
  look?(yaw: number, pitch: number, force?: boolean): Promise<void>
  lookAt(point: Vec3, force?: boolean): Promise<void>
  dig(block: MineflayerBlockLike, forceLook?: boolean, face?: unknown, ctl?: NavControllerLike): Promise<void>
  equip(item: MineflayerItemLike, destination?: string): Promise<void>
  placeBlock(referenceBlock: MineflayerBlockLike, faceVector: Vec3): Promise<void>
  _placeBlockWithOptions?(ref: MineflayerBlockLike, face: Vec3, options: unknown): Promise<void>
}

export interface MineflayerNavDriverOptions {
  readonly handLock?: HandLock
  readonly owner?: string
  readonly stepTimeoutMs?: number
  readonly tickMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
  readonly checkLOS?: (bot: MineflayerDriverBot, target: Vec3i) => boolean
  /** Новая видимая грань. Наблюдатель может остановить оставшуюся часть шага. */
  readonly onDig?: (cell: Vec3i) => void
}

const SOLID_FILLER_RE = /^(cobblestone|cobbled_deepslate|netherrack|blackstone|stone|dirt|deepslate|basalt|nether_bricks|soul_soil|andesite|diorite|granite|polished_blackstone_bricks|cracked_polished_blackstone_bricks)$|_planks$/
const PICKAXE_RE = /_pickaxe$/
const PICK_BASE_SWINGS: Readonly<Record<string, number>> = {
  wooden_pickaxe: 59,
  golden_pickaxe: 32,
  stone_pickaxe: 131,
  iron_pickaxe: 250,
  diamond_pickaxe: 1561,
  netherite_pickaxe: 2031
}
const PICK_TIER: Readonly<Record<string, number>> = {
  netherite_pickaxe: 5,
  diamond_pickaxe: 4,
  iron_pickaxe: 3,
  stone_pickaxe: 2,
  wooden_pickaxe: 1,
  golden_pickaxe: 0
}

function canBuildWith(bot: MineflayerDriverBot, item: MineflayerItemLike, profile?: NavProfile): boolean {
  if (item.count <= 0 || !SOLID_FILLER_RE.test(item.name)) return false
  // worlds.tuneMovements оставляет булыжник на кирки. Число свободных
  // блоков и предмет, который пойдёт в мост, обязаны относиться к одному запасу.
  const allowed = profile?.dimension === 'the_nether' && bot.pathfinder?.movements?.scafoldingBlocks
  return !allowed || (item.type !== undefined && allowed.includes(item.type))
}

function findFillerBlock(bot: MineflayerDriverBot, profile: NavProfile): MineflayerItemLike | null {
  const items = bot.inventory?.items() ?? []
  if (!items.length) return null
  const { pickFiller } = require('../build') as typeof import('../build')
  const best = pickFiller(bot, { steady: true })
  return best && canBuildWith(bot, best, profile) ? best : items.find(i => canBuildWith(bot, i, profile)) ?? null
}

// Фильтр инструмента и резерв могут сделать доступный баланс нулевым.
// Это не отсутствие кирки и не разрешение на ручной выход.
function noPick(bot: MineflayerDriverBot): boolean {
  return !!bot.inventory && ![bot.heldItem, ...bot.inventory.items()].some(i => i && i.count > 0 && PICKAXE_RE.test(i.name))
}

function nativeDigBot(bot: MineflayerDriverBot): bot is MineflayerDriverBot & Parameters<typeof watchDigReceipt>[0] {
  return 'version' in bot && bot.version === '1.21.11' && '_client' in bot && !!bot._client
}

function swings(bot: MineflayerDriverBot, item: MineflayerItemLike | null | undefined, block: MineflayerBlockLike): number {
  if (!item || !(item.count > 0) || !PICKAXE_RE.test(item.name) || (bot._ndToolFilter && !bot._ndToolFilter(item, block))) return 0
  return Math.max(0, (item.maxDurability ?? PICK_BASE_SWINGS[item.name] ?? 0) - (item.durabilityUsed ?? 0))
}

// Прогноз и исполнение используют одну доступную кирку. Нельзя оплатить резерв
// запрещённой киркой или вторично учесть тот же предмет в руке и в инвентаре.
function availablePick(bot: MineflayerDriverBot, block: MineflayerBlockLike = {}) {
  let pick: MineflayerItemLike | null = null
  let pickSwings = 0
  for (const item of [bot.heldItem, ...(bot.inventory?.items() ?? [])]) {
    if (!item) continue
    const remaining = swings(bot, item, block)
    if (remaining > pickSwings || (remaining === pickSwings && pick && PICK_TIER[item.name] > PICK_TIER[pick.name])) {
      pick = item
      pickSwings = remaining
    }
  }
  return { pick, pickSwings }
}

function countInventory(bot: MineflayerDriverBot, profile?: NavProfile): { blocks: number; pickSwings: number } {
  const items = bot.inventory?.items() ?? []
  let blocks = 0
  for (const item of items) {
    if (canBuildWith(bot, item, profile)) blocks += item.count
  }
  if (blocks && profile?.dimension === 'the_nether') {
    const allowed = bot.pathfinder?.movements?.countScaffoldingItems?.()
    if (allowed != null && Number.isFinite(allowed)) blocks = Math.max(0, Math.min(blocks, allowed))
  }
  return { blocks, pickSwings: availablePick(bot).pickSwings }
}

function arrivedAt(bot: MineflayerDriverBot, target: Vec3i, swim: boolean): boolean {
  const p = bot.entity?.position
  if (!p) return false
  const dx = p.x - (target.x + 0.5)
  const dz = p.z - (target.z + 0.5)
  return Math.floor(p.x) === target.x && Math.floor(p.z) === target.z &&
    Math.hypot(dx, dz) <= 0.5 && (swim ? Math.abs(p.y - target.y) <= 0.5 :
      bot.entity?.onGround === true && Math.round(p.y) === target.y)
}

/** Один владелец руки на шаг. Потеря аренды прерывает действие даже после await. */
export function createMineflayerNavDriver(
  bot: MineflayerDriverBot,
  ctl: NavControllerLike,
  opts: MineflayerNavDriverOptions = {}
): NavDriver {
  const liveWorld = createMineflayerWorldView(bot)
  const owner = opts.owner ?? 'nav'
  const stepTimeoutMs = Math.max(200, opts.stepTimeoutMs ?? 2500)
  const tickMs = Math.max(10, opts.tickMs ?? 50)
  const wait = opts.sleep ?? clock.sleep
  const now = opts.now ?? (() => clock.now())

  const pos = (): Vec3i => {
    return bot.entity ? navFeet({ entity: bot.entity }) : { x: 0, y: 0, z: 0 }
  }

  const isAborted = (): boolean => !!ctl.aborted || !bot.entity?.position

  // На приседе ось тела может уйти за кромку на половину ширины, и
  // onGround всё ещё true. Доступна только опора, которой касаемся сейчас.
  const contact = (cell: Vec3i, profile: NavProfile) => {
    const e = bot.entity
    if (!e?.onGround || pos().y !== cell.y) return false
    const radius = 0.5 + (e.width ?? 0.6) / 2
    return Math.abs(e.position.x - cell.x - 0.5) < radius && Math.abs(e.position.z - cell.z - 0.5) < radius &&
      isSafeFloor(liveWorld, cell, profile.safety)
  }

  const support = (profile: NavProfile): Vec3i | undefined => {
    const p = pos()
    if (contact(p, profile)) return p
    if (!bot.entity?.onGround) return
    const { x, z } = bot.entity.position
    const half = (bot.entity.width ?? 0.6) / 2
    for (const dx of [-half, half]) for (const dz of [-half, half]) {
      const beneath = { x: Math.floor(x + dx), y: p.y, z: Math.floor(z + dz) }
      if (contact(beneath, profile)) return beneath
    }
  }

  const center = async (profile: NavProfile, deadline: number, anchor?: Vec3i, preempted?: () => boolean) => {
    const cell = anchor ?? support(profile)
    if (!cell) return false
    const target = new Vec3(cell.x + 0.5, cell.y, cell.z + 0.5)
    const until = Math.min(deadline, now() + stepTimeoutMs)
    const safe = () => !isAborted() && !preempted?.() && now() < until && contact(cell, profile)
    // На приседе высота глаз 1.27. Дальняя кромка через два блока вниз
    // видна с отступом от центра < 1.27 / 2 - 0.5, даже без смены позы.
    const centered = () => Math.hypot(bot.entity!.position.x - target.x, bot.entity!.position.z - target.z) <= 0.1
    if (!safe() || centered()) return false
    try {
      bot.setControlState('sprint', false)
      bot.setControlState('sneak', true)
      await bot.lookAt(target, true)
      if (!safe()) return false
      bot.setControlState('forward', true)
      while (safe() && !centered()) await wait(tickMs)
      return safe() && centered()
    } catch {
      return false
    } finally {
      bot.clearControlStates()
      if (bot.entity?.onGround && !contact(pos(), profile)) bot.setControlState('sneak', true)
    }
  }

  return {
    pos, isAborted, center, inventory: profile => countInventory(bot, profile), now,
    onGround: () => bot.entity?.onGround === true,
    async step(step, profile, deadline = Infinity) {
      const hand = step.handDigMs !== undefined
      const world = hand ? createMineflayerWorldView(bot, true) : liveWorld
      const budget = stepTimeoutMs + (step.handDigMs ?? 0)
      const until = Math.min(deadline, now() + budget)
      const lock = opts.handLock
      const build = step.place.length > 0
      const downBridge = step.kind === 'bridge' && step.to.y < step.from.y
      const needsHand = build || step.dig.length > 0
      if (isAborted()) return { ok: false, reason: 'aborted' }
      if (step.kind !== 'swim' && bot.entity?.onGround === false) return { ok: false, reason: 'airborne' }
      if ((build && !profile.allowPlace) || (downBridge && !profile.allowBridgeDown) ||
          (step.dig.length && !(hand ? profile.allowHandDig : profile.allowDig))) {
        return { ok: false, reason: 'forbidden_action' }
      }
      if (hand) {
        const check = canStepTransition(world, pos(), step.to, step.kind, profile.safety, 0, true)
        if (!noPick(bot) || !check.ok || check.handDigMs !== step.handDigMs || check.digCount !== step.dig.length) {
          return { ok: false, reason: 'unsafe_hand_dig' }
        }
      }
      const lease = needsHand && lock?.claim(owner, build ? 'build' : 'work',
        build ? HAND_PRIORITY.BUILD : HAND_PRIORITY.WORK, budget, now())
      if (needsHand && lock && !lease) {
        return { ok: false, reason: 'hand_locked' }
      }
      const stopped = () => isAborted() || now() >= until || !!(lease && lease !== lock?.current(now()))
      const control = { get aborted() { return stopped() }, onAbort: [] as Array<() => void> }
      const target = new Vec3(step.to.x + 0.5, step.to.y, step.to.z + 0.5)
      const arrived = () => {
        if (!arrivedAt(bot, step.to, step.kind === 'swim')) return false
        if (step.kind === 'swim') return true
        // Центр уже пересёк грань, а край тела ещё на прежнем полном
        // блоке. На более низком полу дождёмся настоящего приземления.
        const height = world.blockAt(step.to.x, step.to.y - 1, step.to.z)?.supportHeight
        return height === undefined || bot.entity!.position.y <= step.to.y - 1 + height
      }
      let edging = false
      let inflow = false
      const place = (p: Vec3, filler: MineflayerItemLike) => {
        const { placeBlockAt } = require('../build') as typeof import('../build')
        return placeBlockAt(bot, p, {
          item: filler.name, steady: true, honest: true, exactAim: true, visibleOccupantsOnly: true,
          ctl: control, timeoutMs: until - now()
        })
      }
      const seal = async (p: Vec3) => {
        if (stopped() || !profile.allowPlace || !contact(step.from, profile) || !countInventory(bot, profile).blocks) return false
        const filler = findFillerBlock(bot, profile)
        const open = world.blockAt(p.x, p.y, p.z)
        if (!filler || !open || !/^(air|cave_air|void_air|lava|flowing_lava)$/.test(open.name)) return false
        const placed = await place(p, filler)
        if (!placed.ok || world.blockAt(p.x, p.y, p.z)?.name !== filler.name) return false
        rememberLavaPlug(bot, p, filler.name)
        return true
      }

      try {
        if (step.dig.length) {
          for (const cell of step.dig) {
            if (stopped()) return { ok: false, reason: 'interrupted' }
            const p = new Vec3(cell.x, cell.y, cell.z)
            const block = world.blockAt(p.x, p.y, p.z)
            if (isPassable(block)) continue
            if (block?.noDig) return { ok: false, reason: 'unsafe_dig' }
            const aim = block && blockAim(bot, p, { range: 4.5, seeThrough: null })
            if (!aim || opts.checkLOS?.(bot, cell) === false) return { ok: false, reason: 'no_los' }
            if (hand) {
              const targetCell = cell.x === step.to.x && cell.z === step.to.z &&
                (cell.y === step.to.y || cell.y === step.to.y + 1)
              const overhead = step.to.y > step.from.y && cell.x === step.from.x && cell.z === step.from.z && cell.y === step.from.y + 2
              if ((!targetCell && !overhead) || !block?.handDigMs || !noPick(bot)) return { ok: false, reason: 'unsafe_hand_dig' }
              const tools = require('../tools') as {
                equipFastest(bot: MineflayerDriverBot, block: MineflayerBlockLike): Promise<MineflayerItemLike | null>
              }
              if (bot.heldItem?.maxDurability) await tools.equipFastest(bot, bot.blockAt(p) ?? {})
            } else {
              const { pick, pickSwings } = availablePick(bot, bot.blockAt(p) ?? {})
              if (!pick || pickSwings <= profile.safety.pickReserve) return { ok: false, reason: 'pick_reserve' }
              if (pick !== bot.heldItem) await bot.equip(pick, 'hand')
            }
            if (stopped()) return { ok: false, reason: 'interrupted' }
            await bot.lookAt(aim, true)
            if (stopped()) return { ok: false, reason: 'interrupted' }
            const above = world.blockAt(p.x, p.y + 1, p.z)
            const live = world.blockAt(p.x, p.y, p.z)
            const raw = live && bot.blockAt(p)
            if (!raw || !live || live.noDig || raw.name !== block?.name || !isSolidSupport(live) ||
              isFallingBlock(above) || isWater(above) || isLava(above) ||
              !blockAim(bot, p, { range: 4.5, seeThrough: null })) return { ok: false, reason: 'unsafe_dig' }
            const opening = profile.dimension === 'the_nether' || hand || (step.kind === 'reveal' && step.to.y !== step.from.y)
            if (opening) {
              const at = pos()
              if (!bot.entity?.onGround || at.x !== step.from.x || at.y !== step.from.y || at.z !== step.from.z ||
                  !isSafeFloor(world, at, profile.safety) || isLavaOrFireAdjacent(world, step.to, profile.safety) ||
                  (profile.safety.avoidLava && lavaIngress(world, p))) {
                return { ok: false, reason: 'unsafe_dig' }
              }
            }
            if (hand) {
              if (!noPick(bot) || bot.heldItem?.maxDurability || !live.handDigMs || now() + live.handDigMs >= until) {
                return { ok: false, reason: 'unsafe_hand_dig' }
              }
            } else if (swings(bot, bot.heldItem, raw) <= profile.safety.pickReserve) return { ok: false, reason: 'pick_reserve' }
            const native = opening && nativeDigBot(bot) ? bot : null
            const receipt = native && watchDigReceipt(native, p, stopped)
            // Долгая ручная копка может пережить перехват управления.
            // Не отменяем действие нового владельца на другом блоке.
            const interrupt = () => {
              if (stopped() && bot.targetDigBlock?.position.equals(p)) bot.stopDigging?.()
            }
            native?.on('physicsTick', interrupt)
            let confirmed = true
            try {
              await bot.dig(raw, false, undefined, control)
              if (receipt) confirmed = await receipt.settle() === 'confirmed'
            } finally {
              native?.removeListener('physicsTick', interrupt)
              receipt?.close()
            }
            if (opening) {
              // Сначала осмотр новой грани с прежней опоры. Сервер может
              // прислать и сразу лаву вместо подтверждения пустого блока.
              const open = world.blockAt(p.x, p.y, p.z)
              if (profile.safety.avoidLava && (isPassable(open) || isLava(open)) && lavaIngress(world, p)) {
                return { ok: false, reason: await seal(p) ? 'lava_sealed' : 'lava_exposed' }
              }
              if (!confirmed) return { ok: false, reason: 'dig_unconfirmed' }
              if (!isPassable(open) || isLavaOrFireAdjacent(world, step.to, profile.safety)) {
                return { ok: false, reason: 'unsafe_dig' }
              }
            }
            if (opts.onDig) {
              opts.onDig(cell)
              if (stopped()) return { ok: false, reason: 'interrupted' }
            }
          }
          if (step.kind === 'reveal') return { ok: !stopped() }
        }
        if (build) {
          for (const cell of step.place) {
            if (stopped()) return { ok: false, reason: 'interrupted' }
            if (isSolidSupport(world.blockAt(cell.x, cell.y, cell.z))) continue
            // Смена слота может занимать несколько тиков. Готовим руку на
            // устойчивой опоре, до отрыва от земли или выхода за кромку.
            const filler = findFillerBlock(bot, profile)
            if (!filler || !countInventory(bot, profile).blocks) return { ok: false, reason: 'no_blocks' }
            if (bot.heldItem?.name !== filler.name) await bot.equip(filler, 'hand')
            if (stopped()) return { ok: false, reason: 'interrupted' }
            if (bot.heldItem?.name !== filler.name || !bot.heldItem.count) return { ok: false, reason: 'no_blocks' }
            if (!contact(step.from, profile)) return { ok: false, reason: 'unsafe_anchor' }
            if (step.kind === 'bridge' && bot.entity!.position.y < cell.y + 1) {
              // Песок душ или плита ниже нового куба. Над краем рамка тела
              // перекроет место установки. Сначала пробуем видимую грань
              // с опоры. Если её нет, нужен другой подход к этому разрыву.
              const placed = await place(new Vec3(cell.x, cell.y, cell.z), filler)
              if (!placed.ok) return { ok: false, reason: placed.noFooting || placed.selfOccupied
                ? 'bridge_face' : placed.reason ?? 'place_failed' }
              continue
            }
            // Сначала освобождаем клетку ног или выглядываем за край на приседе.
            if (step.kind === 'pillar') {
              bot.setControlState('jump', true)
              while (!stopped() && bot.entity!.position.y < cell.y + 1) await wait(tickMs)
              bot.setControlState('jump', false)
            } else {
              edging = true
              bot.setControlState('sneak', true)
              await bot.lookAt(target, true)
              if (stopped()) return { ok: false, reason: 'interrupted' }
              bot.setControlState('forward', true)
              while (!stopped() && pos().x === step.from.x && pos().z === step.from.z) await wait(tickMs)
              bot.setControlState('forward', false)
            }
            if (stopped()) return { ok: false, reason: 'interrupted' }
            if (downBridge && (!contact(step.from, profile) ||
                !canStepTransition(world, step.from, step.to, 'bridge', profile.safety).ok)) {
              return { ok: false, reason: 'unsafe_bridge_down' }
            }
            const placed = await place(new Vec3(cell.x, cell.y, cell.z), filler)
            if (!placed.ok) return { ok: false, reason: placed.noFooting ? 'bridge_face' : placed.reason ?? 'place_failed' }
          }
        }
        if (stopped()) return { ok: false, reason: 'interrupted' }
        await bot.lookAt(target, true)
        if (stopped()) return { ok: false, reason: 'interrupted' }
        // После await могла исчезнуть опора или открыться лава. Не шагаем по старому снимку.
        if (step.kind === 'descend' || downBridge) {
          if (!bot.entity?.onGround || (downBridge && !contact(step.from, profile)) ||
              !canStepTransition(world, downBridge ? step.from : pos(), step.to, 'descend', profile.safety).ok) {
            return { ok: false, reason: 'unsafe_descent' }
          }
          bot.setControlState('sprint', false)
          // Присед удерживает на верхней кромке. Снимаем его только
          // после подтверждения пола, свободного тела и высоты спуска.
          if (downBridge) {
            edging = false
            bot.setControlState('sneak', false)
          }
        } else if (step.kind !== 'swim' && !isSafeFloor(world, step.to, profile.safety)) return { ok: false, reason: 'unsafe_floor' }
        const swim = step.kind === 'swim'
        const jump = step.to.y > step.from.y || (swim && step.to.y === step.from.y)
        if (swim && jump) bot.setControlState('jump', true)
        // Один шаг заканчивается на своей опоре. При проходе по краю, на повороте
        // или в прыжке нельзя держать forward до случайного совпадения XYZ.
        if (!swim) bot.setControlState('sprint', false)
        while (!stopped()) {
          if (!swim && profile.safety.avoidLava && lavaInPassage(world, step.to, step.from.y)) {
            inflow = true
            return { ok: false, reason: 'lava_inflow' }
          }
          if (arrived()) break
          const e = bot.entity!
          const p = pos()
          if (!swim) {
            if ((p.x !== step.from.x && p.x !== step.to.x) || (p.z !== step.from.z && p.z !== step.to.z)) {
              return { ok: false, reason: 'drifted' }
            }
            const minY = Math.min(step.from.y, step.to.y)
            if (p.y < minY) {
              // При сходе на песок душ на один тик y=Y−0.0784 и onGround=false.
              // Подтверждённая поверхность ещё ниже ног. Если клетка исчезла
              // или тело уже проскочило её верх, это настоящий провал.
              const floor = world.blockAt(p.x, minY - 1, p.z)
              if (!e.onGround && floor?.supportHeight && isSolidSupport(floor) &&
                  e.position.y >= minY - 1 + floor.supportHeight) {
                bot.setControlState('forward', false)
                bot.setControlState('jump', false)
                await wait(tickMs)
                continue
              }
              return { ok: false, reason: 'drifted' }
            }
          }
          if (step.kind !== 'pillar') {
            // После короткого прыжка у дальней стенки снова есть опора
            // на нижней ступени. На целевой высоте повторять прыжок нельзя.
            if (!swim && jump) bot.setControlState('jump', e.onGround === true && p.y < step.to.y)
            if (!swim && bot.look && e.velocity) {
              const steer = steerTo(bot, e, target, edging)
              await bot.look(steer.yaw, 0, true)
              if (stopped()) return { ok: false, reason: 'interrupted' }
              bot.setControlState('forward', steer.forward)
            } else {
              bot.setControlState('forward', step.kind !== 'descend' || e.position.y >= step.from.y)
            }
          }
          await wait(tickMs)
        }
        return !stopped() && arrived() ? { ok: true } : { ok: false, reason: 'step_timeout' }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : 'step_failed' }
      } finally {
        if (process.env.ND_NAV_TRACE === '1' && bot.entity && (!bot.entity.onGround || !arrived()) && step.kind !== 'reveal') {
          console.log('[nav-step]', JSON.stringify({ kind: step.kind, from: step.from, to: step.to,
            p: bot.entity.position, v: bot.entity.velocity, ground: bot.entity.onGround, aborted: isAborted() }))
        }
        try {
          bot.clearControlStates()
          // Отказ сервера или инвентаря на кромке. Пока есть управление,
          // возвращаемся на проверенную опору до передачи следующей задаче.
          if ((edging && bot.entity && !contact(pos(), profile)) || (inflow && contact(step.from, profile))) {
            bot.setControlState('sneak', true)
            await center(profile, deadline, step.from, () => {
              const next = lock?.current(now())
              return !!next && next !== lease
            })
          }
        } finally { if (lease) lock?.release(lease) }
      }
    }
  }
}

export type MoveWithNavOptions = ExecuteNavOptions & MineflayerNavDriverOptions

/**
 * Unified Mini-Baritone live movement facade: combines honest `createMineflayerWorldView`,
 * `createMineflayerNavDriver`, and `executeNav`.
 */
export function moveWithNav(
  bot: MineflayerDriverBot,
  ctl: NavControllerLike,
  goal: NavGoal,
  profile: NavProfile,
  opts: MoveWithNavOptions = {}
): Promise<NavResult> {
  const world = createMineflayerWorldView(bot, profile.allowHandDig && noPick(bot))
  const driver = createMineflayerNavDriver(bot, ctl, opts)
  return executeNav(world, driver, goal, profile, opts)
}

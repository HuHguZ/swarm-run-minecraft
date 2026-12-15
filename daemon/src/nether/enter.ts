'use strict'
import * as gameClock from '../game-clock'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { xyz } from '../movement'
import { placeBlockAt, pickFiller } from '../build'
import { fullCube } from '../fortify'
import { itemNamed, countOf } from '../items'
import { seesBlock } from '../sight'
import * as worlds from '../worlds'
import { FRAME_BLOCK, IGNITERS, isFluid, PROTECTED, REACH, eyes, centre, reader, neighbours, sameCell } from './shape'
import { findFrames, rememberPortal, igniterShortfall } from './plan'
import { sleep, walkNear, inReach, clearCells } from './dig'
import { walkToward } from './walk'
import { portal } from './frame'

// ------------------------------------------------------------ going through

// Меньше этого в портал не шагаем: по ту сторону может ждать лава, гаст или
// толпа у портала, а назад — ещё несколько секунд стояния в портале прибытия.
const MIN_ENTER_HP = 10
// Сколько стоять в портале, прежде чем сказать «перехода нет». Задержка игрока
// в выживании — правило players_nether_portal_default_delay (80 тиков = 4с),
// плюс кулдаун портала, если только что прошли обратным ходом (см. ответ
// enter: heldSeconds). 25с — с запасом на оба.
const HOLD_LIMIT_MS = 25000
// Столько ждём «устроился» от трекера мира после смены (worlds.js READY_MS).
const SETTLE_MS = 15000
const cellKey = p => `${p.x},${p.y},${p.z}`

// В живом мире даже для собственной рамы нужно текущее наблюдение.
// В автономном симуляторе без мира reader уже задаёт доступные клетки.
function visibleCell (bot, p) {
  const b = bot.blockAt(p, false)
  return b && (!bot.world || seesBlock(bot, b)) ? b : null
}

// Видимая часть портала: заливка по nether_portal от найденной. Ось — из
// состояния блока (axis x: плоскость X-Y, тонкий по Z; axis z — наоборот), так
// что рамы не 2x3 и порталы, поставленные сервером, понимаются так же.
function portalCells (bot, start, max = 441) {
  const seen = new Set([cellKey(start)])
  const cells = [start]
  for (let i = 0; i < cells.length && cells.length < max; i++) {
    for (const n of neighbours(cells[i])) {
      const k = cellKey(n)
      if (seen.has(k)) continue
      seen.add(k)
      const b = visibleCell(bot, n)
      if (b && b.name === 'nether_portal') cells.push(n)
    }
  }
  return cells
}

function describePortal (bot, start) {
  const cells = portalCells(bot, start)
  let axis = 'x'
  try { axis = (bot.blockAt(start).getProperties().axis) || 'x' } catch {}
  const minY = Math.min(...cells.map(c => c.y))
  const bottom = cells.filter(c => c.y === minY)
  const origin = new Vec3(Math.min(...cells.map(c => c.x)), minY, Math.min(...cells.map(c => c.z)))
  return { cells, axis, bottom, origin, keys: new Set(cells.map(cellKey)) }
}

/** A lit portal is ours when one of its cells is within 8 bl. of the remembered standing spot of this world. */
function notForeign (door, recV) { return door.cells.some(c => c.distanceTo(recV) <= 8) }
const xyzOf = v => ({ x: v.x, y: v.y, z: v.z })

function findLitPortal (bot, mcData, scan, near = null) {
  const ids = [mcData.blocksByName.nether_portal.id]
  // Запись в журнале определяет приоритет дверей. Обзор всегда от тела.
  const at = near || bot.entity.position
  const found = bot.findBlocks({ matching: ids, maxDistance: scan, count: 64 })
  found.sort((a, b) => a.distanceTo(at) - b.distanceTo(at))
  const first = found.find(p => visibleCell(bot, p)?.name === 'nether_portal')
  return first ? describePortal(bot, first) : null
}

// Клетка, где можно стоять у портала и из которой шаг ведёт внутрь: пол
// твёрдый, ноги и голова свободны, и ни портала, ни огня, ни лавы.
function clearStand (read, p) {
  const g = read(p.offset(0, -1, 0))
  const f = read(p)
  const h = read(p.offset(0, 1, 0))
  if (!g || !f || !h) return false
  if (g.boundingBox !== 'block' || /lava|magma_block|campfire/.test(g.name)) return false
  for (const b of [f, h]) {
    if (b.boundingBox !== 'empty' || /lava|water|fire|portal|gateway/.test(b.name)) return false
  }
  return true
}

// A missing doorstep is one placement, not a reason to abandon a lit portal.
// Only ordinary terrain may be cleared; the frame and containers stay intact.
function doorwayPlan (read, p) {
  const floor = p.offset(0, -1, 0)
  const g = read(floor)
  if (!g || /lava|water|bubble_column|magma_block|campfire|fire/.test(g.name)) return null
  const missingFloor = /^(air|cave_air|void_air)$/.test(g.name)
  if (!missingFloor && g.boundingBox !== 'block') return null
  const dig = []
  for (const c of [p, p.offset(0, 1, 0)]) {
    const b = read(c)
    if (!b || /lava|water|bubble_column|fire|portal|gateway/.test(b.name)) return null
    if (b.boundingBox === 'empty') continue
    if (b.diggable === false || PROTECTED.test(b.name) || b.name === FRAME_BLOCK || /sand$|gravel$/.test(b.name)) return null
    // Keep the plug between the body and any neighbouring liquid.
    if (neighbours(c).some(n => isFluid(read(n)))) return null
    dig.push(c)
  }
  return { pos: p, floor: missingFloor ? floor : null, dig }
}

async function prepareDoorway (session, ctl, door, deadline) {
  const bot = session.bot
  const read = reader(bot)
  const candidates = doorways(door).map(d => ({ ...d, plan: doorwayPlan(read, d.pos) }))
    .filter(d => d.plan && (d.plan.floor || d.plan.dig.length))
    .sort((a, b) => (a.plan.dig.length + !!a.plan.floor) - (b.plan.dig.length + !!b.plan.floor) ||
      a.pos.distanceTo(bot.entity.position) - b.pos.distanceTo(bot.entity.position))
  const result: any = { placed: 0, dug: 0 }
  for (const d of candidates) {
    if (ctl.aborted || gameClock.now() > deadline) break
    const target = d.plan.floor || d.plan.dig[0]
    if (!(await inReach(session, ctl, target))) continue
    const plan = doorwayPlan(read, d.pos)
    if (!plan) continue
    if (plan.floor) {
      if (!pickFiller(bot, { steady: true })) { result.stopped = 'нет блока для пола у портала'; break }
      let put = await placeBlockAt(bot, plan.floor, { steady: true, honest: true, timeoutMs: 2000 })
      // W13-1c: висячий порог над воздухом — если прямой клик по грани обсидиана не прошёл с текущего угла,
      // пробуем сначала поставить 1 опорный блок ступеньки (под порогом или снаружи от рамы), затем сам порог.
      if (!put.ok && !ctl.aborted && gameClock.now() <= deadline && pickFiller(bot, { steady: true })) {
        const outDir = d.pos.minus(d.cell)
        const supports = [plan.floor.offset(0, -1, 0), plan.floor.plus(outDir)]
        for (const sup of supports) {
          const sb = read(sup)
          if (!sb || !/^(air|cave_air|void_air)$/.test(sb.name)) continue
          if (eyes(bot).distanceTo(centre(sup)) > REACH + 0.5) continue
          const sp = await placeBlockAt(bot, sup, { steady: true, honest: true, timeoutMs: 2000 })
          if (sp.ok) {
            if (!sp.already) result.placed++
            put = await placeBlockAt(bot, plan.floor, { steady: true, honest: true, timeoutMs: 2000 })
            if (put.ok) break
          }
        }
      }
      if (!put.ok) { result.stopped = put.reason; continue }
      if (!put.already) result.placed++
    }
    for (const c of plan.dig) {
      if (ctl.aborted || gameClock.now() > deadline || !doorwayPlan(read, d.pos)) break
      const r = await clearCells(session, ctl, [c])
      result.dug += r.dug
      if (r.stopped) { result.stopped = r.stopped; break }
    }
    if (clearStand(read, d.pos)) return { ...result, at: xyz(d.pos), ok: true }
  }
  return { ...result, ok: false }
}

// Пороги: по одной клетке с каждой стороны от нижнего ряда портала, поперёк
// его плоскости.
function doorways (portal) {
  const perp = portal.axis === 'x' ? new Vec3(0, 0, 1) : new Vec3(1, 0, 0)
  const out = []
  for (const c of portal.bottom) {
    for (const side of [1, -1]) out.push({ pos: c.plus(perp.scaled(side)), cell: c, side })
  }
  return out
}

// Последний шаг — клавишами, не pathfinder'ом: портал у него в blocksToAvoid
// (worlds.js tuneMovements), и так и должно быть для всех остальных дорог.
// Идём к центру клетки и отпускаем клавишу в 0.15 от него — инерция доносит
// ещё на десятую, а портал внутри клетки тоньше её.
async function stepTo (bot, ctl, target, { ms = 3000, sneak = false, stopOnDrop = false }: any = {}) {
  const t0 = gameClock.now()
  const y0 = bot.entity?.position?.y ?? 64
  try {
    if (sneak) try { bot.setControlState('sneak', true) } catch {}
    while (!ctl.aborted && gameClock.now() - t0 < ms) {
      const pos = bot.entity.position
      if (pos.y < y0 - 2.5) return false
      if (stopOnDrop && pos.y < y0 - 0.5) return true
      const dx = target.x - pos.x
      const dz = target.z - pos.z
      if (Math.hypot(dx, dz) < 0.15) return true
      await bot.look(Math.atan2(-dx, -dz), 0, true)
      if (ctl.aborted) return false
      bot.setControlState('forward', true)
      await sleep(50)
    }
    return false
  } finally {
    try { bot.setControlState('forward', false) } catch {}
    if (sneak) try { bot.setControlState('sneak', false) } catch {}
  }
}

const insidePortal = (bot, portal) => {
  const f = bot.entity.position.floored()
  return portal.keys.has(cellKey(f)) || portal.keys.has(cellKey(f.offset(0, 1, 0)))
}

function portalChanged (session, bot, from, seq) {
  // Stop using overworld coordinates as soon as the header changes, even if
  // the arrival witness is still loading or came from a new connection.
  const wc = session.worldChange
  return worlds.worldOf(bot) !== from || !!(wc && wc.seq > seq && wc.to && wc.to !== from)
}

// Что вокруг портала прибытия: лава в 4 блоках и враги, которых видно в 16.
function surroundings (bot, mcData) {
  const { HOSTILES }: typeof import('../combat') = require('../combat')
  const { canSeePoint }: typeof import('../perception') = require('../perception')
  const me = bot.entity.position
  let lava = []
  try {
    lava = bot.findBlocks({ matching: [mcData.blocksByName.lava.id], maxDistance: 4, count: 30 })
  } catch {}
  const hostiles = (Object.values(bot.entities) as any[])
    .filter((e : any) => e && e !== bot.entity && e.position && HOSTILES.has(e.name) && e.position.distanceTo(me) <= 16 &&
      canSeePoint(bot, e.position.offset(0, (e.height || 1) * 0.6, 0)))
    .map((e : any) => ({ name: e.name, dist: Math.round(e.position.distanceTo(me) * 10) / 10 }))
    .sort((a, b) => a.dist - b.dist)
  const nearestLava = lava.length ? Math.round(Math.min(...lava.map(p => p.distanceTo(me))) * 10) / 10 : null
  return { lava: lava.length, nearestLava, hostiles }
}

// Вход в портал (enter) — состояние вызова. Прежние let замыкания enter — поля объекта en (EnterRun). Фаза возвращает
// итог вызова (конец) или ничего (дальше по фазам); порядок — EN_PHASES.
interface EnterRun {
  session: any
  ctl: any
  p: any
  bot: any
  mcData: any
  read: any
  from: any
  scan: number
  deadline: number
  base: any
  key: string
  rec: any
  door: any
  lit: any
  spot: any
  seq0: number
  heldSeconds: number
  wc: any
  to: any
  departure: any
  arrival: any
  out: any
  stillInside: boolean
}

function enOpen (session, ctl, p: any = {}): EnterRun {
  const bot = session.bot
  const mcData = session.mcData
  const en = { session, ctl, p, bot, mcData } as EnterRun
  en.read = reader(bot)
  en.from = worlds.worldOf(bot)
  ctl.portalDeparture = en.from
  en.scan = Math.max(4, Math.min(32, p.scan ?? 16))
  en.deadline = gameClock.now() + Math.max(20, Math.min(600, p.timeoutSeconds ?? 90)) * 1000 - 3000
  en.base = { mode: 'enter', world: en.from }
  return en
}

// Хп и огниво: без них в портал не шагать.
function enGate (en: EnterRun) {
  const { bot, p } = en
  const hp = Math.round(bot.health ?? 0)
  // Домой из Ада без еды — лечиться здесь нечем, ожидание хп не прибавит (b3-5-2 14.10: хп 8 в 1 бл. от портала домой,
  // «в портал не шагаю» ×сотни ходов до конца кампании). Наверху — еда и свой портал; порог — только в Ад.
  const foodless = () => !(bot.inventory?.items?.() || []).some(i => /^(cooked_|bread$|baked_potato$|golden_carrot$|apple$|carrot$|melon_slice$|sweet_berries$|pumpkin_pie$|beef$|porkchop$|mutton$|chicken$|rabbit$|cod$|salmon$|potato$|beetroot$|dried_kelp$|cookie$|mushroom_stew$|beetroot_soup$|rabbit_stew$|golden_apple$|enchanted_golden_apple$)/.test(i.name))
  // ND_OW_ENTER_LOWHP=1: и в Ад из верхнего мира без еды при сытости < 18 — лечиться нечем и здесь, ожидание хп не прибавит, а ночная охота
  // с 9 хп дороже входа (прибытие сразу в укрытие). owN4-owC12-07: портал на 4-й мин, «на 9 хп в портал не шагаю» до конца прогона.
  const noHeal = process.env.ND_OW_ENTER_LOWHP === '1' && worlds.worldOf(bot) === 'overworld' && hp >= 6 && foodless() && (bot.food ?? 20) < 18
  // Выход из Ада домой в Верхний мир разрешён при любом живом хп (> 0): в Аду без еды лечиться нечем, а блокировка по
  // MIN_ENTER_HP при хп 1–3 запирает бота у собственного портала навечно (wave3-ab слот 4: 257 отказов «На 2 хп в портал не шагаю»).
  const leavingNether = (en.from === 'the_nether' || worlds.worldOf(bot) === 'the_nether') && (bot.health ?? 0) > 0
  if (!leavingNether && hp < MIN_ENTER_HP && !noHeal) {
    return {
      ...en.base,
      went: false,
      stopped: `На ${hp} хп в портал не шагаю: по ту сторону может быть лава, гаст или толпа у портала, а ` +
        `назад — снова стоять в портале. Поешь и подожди до ${MIN_ENTER_HP}+ (mc_eat, mc_wait), потом зови снова.`
    }
  }
  if (en.from === 'overworld' && !IGNITERS.some(n => itemNamed(bot, n)) && !p.noIgniter) {
    const s = igniterShortfall(bot)
    return {
      ...en.base,
      went: false,
      need: s.need,
      stopped: 'В Ад без огнива не пойду: гаст взрывом гасит портал, и без огнива дорога домой закрыта. ' + s.stopped
    }
  }
}

async function enFind (en: EnterRun) {
  const { bot, session, ctl, p, mcData } = en
  // --- 1. Портал своего мира: горящий рядом, иначе из памяти, иначе рама без огня.
  const places = (session.journal.state && session.journal.state.places) || {}
  en.key = worlds.portalKey(en.from)
  en.rec = places[en.key] && worlds.worldOfRecord(places[en.key]) === en.from ? places[en.key] : null
  // Горящий портал не наш (S1d: 7777… s1c-H-2/F-3/I-2 — чужой портал у маршрута к бастиону увёл тело в верхний мир к
  // −579,68,43, петля EnterNether): при записи своего портала в этом мире — сперва он, ближайший — только без записи.
  const recV = en.rec ? new Vec3(en.rec.x, en.rec.y, en.rec.z) : null
  const findDoor = (scan: number) => {
    const door = findLitPortal(bot, mcData, scan, p.anyPortal ? null : recV)
    if (!door || !recV || p.anyPortal || notForeign(door, recV)) return door
    en.base.foreignPortal = xyzOf(door.origin)
    return null
  }
  en.door = findDoor(en.scan)
  // Даже в радиусе поиска дверь за поворотом может быть не видна.
  // Доходим до запомненного порога и заново проверяем, горит ли рама.
  if (!en.door && recV && bot.entity.position.distanceTo(recV) > 1) {
    const target = recV
    const nearEnoughForClose = () => {
      const p0 = bot.entity.position
      return Math.hypot(target.x - p0.x, target.z - p0.z) <= 24 && Math.abs(target.y - p0.y) <= 28
    }
    // У рамы оставляем часть бюджета на безопасный подход в enThreshold.
    const walkBudget = nearEnoughForClose()
      ? Math.min(en.deadline, gameClock.now() + Math.min(45000, Math.max(15000, Math.floor((en.deadline - gameClock.now()) * 0.5))))
      : en.deadline
    const useTrail = en.from === 'the_nether' && p.viaTrail && process.env.ND_USE_NAV === '1'
    const walked = useTrail
      ? await approachHomePortal(en, target)
      : await walkToward(session, ctl, target, walkBudget, { range: 1 })
    if (ctl.aborted) return { ...en.base, went: false, stopped: 'прервано по дороге к порталу' }
    en.door = findDoor(nearEnoughForClose() ? 32 : en.scan)
    if (!en.door && !walked.ok && bot.entity.position.distanceTo(target) > en.scan - 2) {
      return {
        ...en.base,
        went: false,
        walked,
        awayBlocks: Math.round(bot.entity.position.distanceTo(target)),
        stopped: `до портала из памяти («${en.key}» на ${en.rec.x},${en.rec.y},${en.rec.z}) не дошёл: ${walked.error}. ` +
          'Подойди ближе mc_goto и позови снова.'
      }
    }
  }
  en.lit = null
  if (!en.door) {
    const obs = bot.findBlocks({ matching: [mcData.blocksByName[FRAME_BLOCK].id], maxDistance: en.scan, count: 64 })
    const read = p => visibleCell(bot, p)
    const frames = findFrames(read, obs.filter(p => read(p)?.name === FRAME_BLOCK))
    if (frames.some(f => !f.lit) && IGNITERS.some(n => itemNamed(bot, n))) {
      en.lit = await portal(session, ctl, { scan: en.scan, timeoutSeconds: Math.max(20, Math.round((en.deadline - gameClock.now()) / 1000)) })
      en.door = findDoor(en.scan)
    }
  }
  if (!en.door) {
    return {
      ...en.base,
      went: false,
      lit: en.lit ? { stopped: en.lit.stopped, portalBlocks: en.lit.portalBlocks } : undefined,
      stopped: `ПЕРЕХОДА НЕТ: горящего портала в ${en.scan} блоках не вижу` +
        (en.rec ? ` (в памяти «${en.key}» на ${en.rec.x},${en.rec.y},${en.rec.z})` : `, и «${en.key}» в памяти нет`) +
        (en.from === 'overworld' ? '. Построить: mc_portal mode=build.' : '. Портал прибытия мог погаснуть от гаста — зажечь огнивом: mc_portal mode=build рядом с рамой.')
    }
  }
}

// Рама за стеной: расстояние до записи не даёт права войти. Проверка
// двери повторяется в enFind после подхода, в том числе при неполном пути.
async function approachHomePortal (en: EnterRun, target) {
  const { bot, session, ctl, p } = en
  const { gotoNether } = require('./nav') as typeof import('./nav')
  const strict = session.surfaceStrict || session.gotoArena
  const restore = p.ironOk === false
    ? (require('../fortress/legs') as typeof import('../fortress/legs')).protectBastionTravelPick(bot, en.mcData, ctl)
    : null
  try {
    const path = await gotoNether(session, ctl, target, en.deadline, {
      range: 1, viaTrail: true, maxFallHp: 0,
      allowDig: !strict && bot.pathfinder.movements?.canDig !== false,
      allowHandDig: !strict && !bot.inventory.items().some(i => /_pickaxe$/.test(i.name)),
      allowPlace: !strict
    })
    en.base.walked = path
    return { ...path, error: path.reason ?? path.status }
  } finally { restore?.() }
}

async function enThreshold (en: EnterRun) {
  const { bot, session, ctl } = en
  // --- 2. На порог.
  const closeApproach = async (goalPos: any, targetSpots: any[], opts: { stopAtReach?: boolean; until?: number } = {}) => {
    const until = Math.min(en.deadline, opts.until ?? Infinity)
    if (!goalPos || !bot?.entity?.position || typeof bot.blockAt !== 'function') return null
    const floorVec = (p: any) => new Vec3(Math.floor(p.x), Math.floor(p.y + 1e-6), Math.floor(p.z))
    const f0 = floorVec(bot.entity.position)
    if (!en.read(f0.offset(0, -1, 0))) return null
    const distXZ0 = Math.hypot(goalPos.x - f0.x, goalPos.z - f0.z)
    const absDy0 = Math.abs(goalPos.y - f0.y)
    // W9-2a / W10-1b: расширено до <=24 по XZ и <=28 по Y (wave9-ab слот 1 был ровно в 21 бл. под порталом (27,47,-40) → (26,68,-41)).
    if (distXZ0 > 24 || absDy0 > 28) return null
    const hasWorld = !!(bot.registry && bot.game && bot.world?.getColumn)
    const readVisible = (p: any) => {
      const b = en.read(p)
      if (!b) return null
      if (!hasWorld) return b
      const cf = floorVec(bot.entity.position)
      if (p.x === cf.x && p.z === cf.z && p.y >= cf.y - 1 && p.y <= cf.y + 1) return b
      try { return (require('../sight') as typeof import('../sight')).seesBlock(bot, b) ? b : null } catch { return null }
    }
    const isEmpty = (b: any) => !!b && b.boundingBox === 'empty' && !/lava|water|bubble_column|fire|soul_fire|portal|gateway/.test(b.name)
    const isSolidSafe = (b: any) => !!b && b.boundingBox === 'block' && !/lava|water|bubble_column|magma_block|campfire|fire|soul_fire/.test(b.name)
    const hasSolidSupport = (c: any) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
      .some(([nx, ny, nz]) => isSolidSafe(readVisible(c.offset(nx, ny, nz))))
    const isLiquid = (b: any) => !!b && /^(lava|water|bubble_column)$/.test(b.name)
    const isHazard = (b: any) => !!b && /^(lava|water|bubble_column|fire|soul_fire|magma_block|campfire)$/.test(b.name)
    const protRe = typeof PROTECTED !== 'undefined' ? PROTECTED : /^(bedrock|spawner|chest|trapped_chest|barrel|end_portal|end_portal_frame)$/
    const diggableSafe = (c: any) => {
      if (goalPos && c.x === goalPos.x && c.y === goalPos.y - 1 && c.z === goalPos.z) return false
      const b = readVisible(c)
      if (!b) return false
      if (isEmpty(b)) return true
      if (b.diggable === false || b.name === 'obsidian' || b.name === 'bedrock' || b.name === 'nether_portal' || isHazard(b) || protRe.test(b.name)) return false
      for (const [nx, ny, nz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nb = readVisible(c.offset(nx, ny, nz))
        if (nb && isLiquid(nb)) return false
      }
      return true
    }
    const digTimeMs = (b: any) => {
      if (!b || isEmpty(b)) return 0
      try {
        const t = (require('../tools') as typeof import('../tools')).bestFor(bot, b)
        if (Number.isFinite(t.ms)) return t.ms
      } catch {}
      try {
        if (typeof bot.digTime === 'function') {
          const ms = bot.digTime(b)
          if (Number.isFinite(ms)) return ms
        }
      } catch {}
      return Math.max(250, (b.hardness ?? 2) * 5000)
    }
    const meleeThreatNear = () => {
      try {
        const { HOSTILES } = require('../combat') as typeof import('../combat')
        const { canSeePoint } = require('../perception') as typeof import('../perception')
        const meNow = bot.entity.position
        return (Object.values(bot.entities || {}) as any[]).some((e: any) =>
          e && e !== bot.entity && e.position && HOSTILES.has(e.name) &&
          /^(piglin_brute|hoglin|zoglin|wither_skeleton|blaze)$/.test(e.name) &&
          e.position.distanceTo(meNow) <= 6 &&
          (!hasWorld || canSeePoint(bot, e.position.offset(0, (e.height || 1) * 0.6, 0))))
      } catch { return false }
    }
    // W182 (w181-l3 s1@39.4м: падение y=70→46 у порога портала): в Аду допускаем шаг вниз не глубже 2 бл. (никогда в обрыв!).
    const maxDrop = en.from === 'the_nether' ? 2 : 3
    const visibleSafeDrop = (startAir: any) => {
      for (let fall = 0; fall <= maxDrop; fall++) {
        const c = startAir.offset(0, -fall, 0)
        const b = readVisible(c)
        if (!b || isHazard(b)) return null
        if (b.boundingBox === 'block') return isSolidSafe(b) ? { landY: c.y + 1, fall } : null
        if (!isEmpty(b)) return null
      }
      const under = readVisible(startAir.offset(0, -(maxDrop + 1), 0))
      return isSolidSafe(under) ? { landY: startAir.y - maxDrop, fall: maxDrop } : null
    }
    const pickSoftBlock = () => {
      const items = (bot.inventory?.items?.() || []) as any[]
      const hasPick = items.some(i => /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name) && (!i.maxDurability || i.maxDurability - (i.durabilityUsed || 0) >= 15))
      const pref = hasPick
        ? ['netherrack', 'dirt', 'coarse_dirt', 'soul_soil', 'cobblestone', 'stone', 'andesite', 'diorite', 'granite', 'tuff']
        : ['netherrack', 'dirt', 'coarse_dirt', 'soul_soil', 'gravel', 'sand', 'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'crimson_planks', 'warped_planks']
      for (const n of pref) {
        const found = items.find(i => i.name === n && i.count > 0)
        if (found) return found
      }
      return pickFiller(bot, { steady: true }) || null
    }
    const digCellDirect = async (c: any) => {
      const b = en.read(c)
      if (!b || isEmpty(b)) return true
      if (!diggableSafe(c)) return false
      const ms = digTimeMs(b)
      if (!Number.isFinite(ms) || ms > Math.min(25000, Math.max(0, until - gameClock.now()))) return false
      try { await (require('../tools') as typeof import('../tools')).equipFastest(bot, b) } catch {}
      if (ctl.aborted) return false
      try {
        if (hasWorld) {
          const aim = (require('../pick') as typeof import('../pick')).blockAim(bot, c, { range: REACH, seeThrough: null })
          if (!aim) return false
          await bot.lookAt(aim, true)
          if (ctl.aborted) return false
        }
        await Promise.race([Promise.resolve(bot.dig(b, hasWorld ? 'ignore' : true)), sleep(ms + 2500, ctl)])
      } catch { return false }
      await sleep(60, ctl)
      const after = en.read(c)
      return !!after && isEmpty(after)
    }
    const matchedSpot = () => targetSpots.find(s => sameCell(bot.entity.position, s.pos)) || null
    const visited = new Set<string>()
    const failedCells = new Set<string>()
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    for (let step = 0; step < 64 && !ctl.aborted && gameClock.now() < until; step++) {
      const hit = matchedSpot()
      if (hit) return hit
      // W13-1c: в режиме подвода на дистанцию постановки порога останавливаемся сразу в досягаемости,
      // не шагая впустую к висячей клетке без пола (wave12-goal слот 1: падения y=66→61 у портала 0,66,7).
      if (opts.stopAtReach && (eyes(bot).distanceTo(centre(goalPos.offset(0, -1, 0))) <= REACH || eyes(bot).distanceTo(centre(goalPos)) <= REACH)) {
        return null
      }
      if (meleeThreatNear() && (bot.health ?? 20) < 14) break
      const f = floorVec(bot.entity.position)
      const dx = goalPos.x - f.x
      const dz = goalPos.z - f.z
      const dy = goalPos.y - f.y
      const distBefore = Math.hypot(dx, dz) + Math.abs(dy) * 1.8
      // Close enough at same Y to restore missing doorstep floor, clear, or step straight onto the doorway.
      if (Math.abs(dy) <= 1 && Math.hypot(dx, dz) <= 1.5 && targetSpots.some(s => s.pos.equals(goalPos))) {
        const floorCell = goalPos.offset(0, -1, 0)
        const floorNow = en.read(floorCell)
        if (isEmpty(floorNow) && pickSoftBlock()) {
          await placeBlockAt(bot, floorCell, { steady: true, honest: true, timeoutMs: 2000, ctl }).catch(() => ({ ok: false }))
        }
        const directClear = [goalPos.offset(0, 1, 0), goalPos]
        if (directClear.every(diggableSafe)) {
          let okClear = true
          for (const c of directClear) if (!(await digCellDirect(c))) { okClear = false; break }
          if (okClear && clearStand(en.read, goalPos)) {
            if (dy === 1) try { bot.setControlState('jump', true) } catch {}
            try { await stepTo(bot, ctl, goalPos.offset(0.5, 0, 0.5), { ms: 2000 }) } finally { try { bot.setControlState('jump', false) } catch {} }
            const hit2 = matchedSpot()
            if (hit2) return hit2
          }
        }
      }
      const stepDys = dy < 0 ? [-1, 0] : dy > 0 ? [1, 0] : [0, -1, 1]
      const options: any[] = []
      for (const [sx, sz] of dirs) {
        for (const sdy of stepDys) {
          const next = f.offset(sx, sdy, sz)
          const nk = `${next.x},${next.y},${next.z}`
          if (visited.has(nk) || failedCells.has(nk)) continue
          const clearList = sdy < 0
            ? [f.offset(sx, 1, sz), f.offset(sx, 0, sz), f.offset(sx, -1, sz)]
            : sdy > 0
              ? [f.offset(0, 2, 0), f.offset(sx, 2, sz), f.offset(sx, 1, sz)]
              : [f.offset(sx, 1, sz), f.offset(sx, 0, sz)]
          if (!clearList.every(diggableSafe)) continue
          let landY = next.y
          let fall = 0
          let needsBridge = false
          let checkFloorAfterDig = false
          const floorB = readVisible(next.offset(0, -1, 0))
          const diggingWall = clearList.some(c => {
            const cb = readVisible(c)
            return !!cb && !isEmpty(cb)
          })
          if (isSolidSafe(floorB)) {
            landY = next.y
          } else if (isEmpty(floorB)) {
            const bridgeCell = next.offset(0, -1, 0)
            if (sdy <= 0 && dy < 0) {
              const drop = visibleSafeDrop(bridgeCell)
              if (drop && drop.landY >= goalPos.y - 1 && drop.fall <= maxDrop) {
                landY = drop.landY
                fall = drop.fall + 1
              } else if (pickSoftBlock() && hasSolidSupport(bridgeCell)) {
                needsBridge = true
              } else continue
            } else if (pickSoftBlock() && hasSolidSupport(bridgeCell)) {
              needsBridge = true
            } else continue
          } else if (!floorB && diggingWall) {
            // Честное зрение: пол за сплошной стеной не виден до вскрытия забоя — проверяем его сразу ПОСЛЕ копки, до шага.
            checkFloorAfterDig = true
          } else {
            continue
          }
          const digMs = clearList.reduce((acc, c) => acc + digTimeMs(en.read(c)), 0)
          const distAfter = Math.hypot(goalPos.x - next.x, goalPos.z - next.z) + Math.abs(goalPos.y - landY) * 1.8
          const score = (distAfter - distBefore) * 10 + (digMs / 1000) * 1.5 + (sdy === Math.sign(dy) && dy !== 0 ? -4 : 0) + fall * 0.5 + (needsBridge ? 2 : 0) + (checkFloorAfterDig ? 1 : 0)
          options.push({ next, nk, sdy, clearList, needsBridge, checkFloorAfterDig, score })
        }
      }
      // W10-1b / W13-1c: вертикальный подъём столбом под себя (включая dy === 1 к висячему порогу).
      if (dy >= 1 && Math.hypot(dx, dz) <= 6 && pickSoftBlock()) {
        const upNext = f.offset(0, 1, 0)
        const upKey = `${upNext.x},${upNext.y},${upNext.z}`
        const headUp = f.offset(0, 2, 0)
        if (!visited.has(upKey) && !failedCells.has(upKey) && diggableSafe(headUp)) {
          const digMs = digTimeMs(en.read(headUp))
          const distAfter = Math.hypot(goalPos.x - upNext.x, goalPos.z - upNext.z) + Math.abs(goalPos.y - upNext.y) * 1.8
          const score = (distAfter - distBefore) * 10 + (digMs / 1000) * 1.5 + 4
          options.push({ next: upNext, nk: upKey, sdy: 1, pillarUp: true, clearList: [headUp], needsBridge: false, checkFloorAfterDig: false, score })
        }
      }
      options.sort((a, b) => a.score - b.score)
      const pickOpt = options[0]
      if (!pickOpt) break
      let dugOk = true
      for (const c of pickOpt.clearList) {
        if (!(await digCellDirect(c))) { dugOk = false; break }
      }
      if (!dugOk) { failedCells.add(pickOpt.nk); continue }
      if (pickOpt.pillarUp) {
        const filler = pickSoftBlock()
        if (!filler) { failedCells.add(pickOpt.nk); continue }
        try { bot.setControlState('jump', true) } catch {}
        let put: any = { ok: false }
        try {
          await sleep(140, ctl)
          put = await placeBlockAt(bot, f, { item: filler.name, steady: true, honest: true, timeoutMs: 1500, ctl }).catch(() => ({ ok: false }))
          await sleep(120, ctl)
        } finally {
          try { bot.setControlState('jump', false) } catch {}
        }
        for (let t = 0; t < 12 && !ctl.aborted && !bot.entity.onGround; t++) await sleep(50, ctl)
        const fUp = floorVec(bot.entity.position)
        if (!put.ok || fUp.y <= f.y) { failedCells.add(pickOpt.nk); continue }
        // W182 + W197: перед самим шагом перепроверяем опору (или безопасный спуск <=maxDrop) под целевой клеткой
        // во ВСЕХ измерениях (включая Верхний мир — w196-l3 s2@48.2м упал на 52 бл. в portal(enter)!).
        const stepFloorUp = en.read(pickOpt.next.offset(0, -1, 0))
        const safeUp = isSolidSafe(stepFloorUp) ||
          (isEmpty(stepFloorUp) && pickOpt.sdy <= 0 && dy < 0 && !!visibleSafeDrop(pickOpt.next.offset(0, -1, 0)))
        if (!safeUp) { failedCells.add(pickOpt.nk); continue }
        visited.add(`${f.x},${f.y},${f.z}`)
        const hitUp = matchedSpot()
        if (hitUp) return hitUp
        continue
      }
      let needBridgeNow = pickOpt.needsBridge
      if (pickOpt.checkFloorAfterDig) {
        const floorAfter = readVisible(pickOpt.next.offset(0, -1, 0))
        if (isSolidSafe(floorAfter)) {
          needBridgeNow = false
        } else if (isEmpty(floorAfter)) {
          const drop = pickOpt.sdy <= 0 && dy < 0 ? visibleSafeDrop(pickOpt.next.offset(0, -1, 0)) : null
          if (drop && drop.landY >= goalPos.y - 1 && drop.fall <= maxDrop) needBridgeNow = false
          else if (pickSoftBlock()) needBridgeNow = true
          else { failedCells.add(pickOpt.nk); continue }
        } else {
          failedCells.add(pickOpt.nk)
          continue
        }
      }
      if (needBridgeNow) {
        const filler = pickSoftBlock()
        if (!filler) { failedCells.add(pickOpt.nk); continue }
        const bridgePos = pickOpt.next.offset(0, -1, 0)
        let put = await placeBlockAt(bot, bridgePos, { item: filler.name, steady: true, honest: true, timeoutMs: 1500, ctl }).catch(() => ({ ok: false }))
        // W169 (w168-l3 s2@80..150м): стоя в центре клетки f, игрок не видит боковую грань блока под ногами;
        // честный шаг вприсядку к кромке (sneak + forward 220мс) открывает боковую грань f.offset(0,-1,0) для мостика!
        if (!put.ok && !ctl.aborted && typeof bot.setControlState === 'function' && typeof bot.look === 'function') {
          const edgeDx = (pickOpt.next.x + 0.5) - bot.entity.position.x
          const edgeDz = (pickOpt.next.z + 0.5) - bot.entity.position.z
          try {
            bot.setControlState('sneak', true)
            await bot.look(Math.atan2(-edgeDx, -edgeDz), 0.75, true)
            bot.setControlState('forward', true)
            await sleep(220, ctl)
          } catch {} finally {
            try { bot.setControlState('forward', false) } catch {}
          }
          try {
            if (!ctl.aborted) {
              put = await placeBlockAt(bot, bridgePos, { item: filler.name, steady: true, honest: true, timeoutMs: 1500, ctl }).catch(() => ({ ok: false }))
            }
            // W184: если блок мостика не встал — отступаем на шаг назад вприсядку ДО снятия sneak, не зависая на кромке обрыва!
            if (!put.ok && !ctl.aborted) {
              try { bot.setControlState('back', true); await sleep(180, ctl) } finally { try { bot.setControlState('back', false) } catch {} }
            }
          } finally {
            try { bot.setControlState('sneak', false) } catch {}
          }
        }
        if (!put.ok) { failedCells.add(pickOpt.nk); continue }
      }
      // W182 + W192 + W197 (w191-l3 s1@59.7м в Аду; w196-l3 s2@48.2м падение на 52 бл. y=-2→-54 в Верхнем мире):
      // во ВСЕХ измерениях (и в Аду, и в Верхнем мире) перед шагом проверяем опору и отсутствие резкого обрыва
      // за целевой ступенькой, а при сходе вниз (sdy<0) отпускаем forward мгновенно по stopOnDrop!
      const stepFloor = en.read(pickOpt.next.offset(0, -1, 0))
      const safeNow = isSolidSafe(stepFloor) ||
        (isEmpty(stepFloor) && pickOpt.sdy <= 0 && dy < 0 && !!visibleSafeDrop(pickOpt.next.offset(0, -1, 0)))
      if (!safeNow) { failedCells.add(pickOpt.nk); continue }
      if (pickOpt.sdy < 0) {
        const sxStep = Math.sign(pickOpt.next.x - f.x), szStep = Math.sign(pickOpt.next.z - f.z)
        const pastWall = readVisible(pickOpt.next.offset(sxStep, 0, szStep))
        const pastAir = !pastWall || isEmpty(pastWall)
        if (pastAir) {
          const pastDrop = visibleSafeDrop(pickOpt.next.offset(sxStep, -1, szStep))
          if (!pastDrop && !isSolidSafe(readVisible(pickOpt.next.offset(sxStep, -1, szStep)))) {
            failedCells.add(pickOpt.nk)
            continue
          }
        }
      }
      visited.add(`${f.x},${f.y},${f.z}`)
      if (pickOpt.sdy > 0) try { bot.setControlState('jump', true) } catch {}
      try {
        await stepTo(bot, ctl, pickOpt.next.offset(0.5, 0, 0.5), {
          ms: pickOpt.sdy < 0 ? 900 : 2200,
          sneak: pickOpt.sdy === 0,
          stopOnDrop: pickOpt.sdy < 0
        })
      } finally {
        if (pickOpt.sdy > 0) try { bot.setControlState('jump', false) } catch {}
      }
      for (let t = 0; t < 12 && !ctl.aborted && !bot.entity.onGround; t++) await sleep(50, ctl)
      const fAfter = floorVec(bot.entity.position)
      if (fAfter.x === f.x && fAfter.y === f.y && fAfter.z === f.z) { failedCells.add(pickOpt.nk); continue }
      const hitNow = matchedSpot()
      if (hitNow) return hitNow
      // Once close to the portal's Y level, let walkNear finish the final few cells if possible.
      if (Math.abs(fAfter.y - goalPos.y) <= 1 && Math.hypot(fAfter.x - goalPos.x, fAfter.z - goalPos.z) <= 6 && targetSpots.length) {
        await walkNear(session, ctl, goalPos, 0, Math.min(12000, until - gameClock.now()))
        const hitWalk = matchedSpot()
        if (hitWalk) return hitWalk
      }
    }
    return matchedSpot()
  }

  const me = bot.entity.position
  // W168 (w167-l3 s2@51..55м): если тело УЖЕ стоит внутри горящего портала (dist === 0, висящий/закрытый портал),
  // не отказывать 17× с «К порталу не подойти» — пробуем расчистить порог best-effort и сразу передаём в enHold!
  if (insidePortal(bot, en.door)) {
    const meCell = me.floored()
    const doorCell = en.door.bottom.slice().sort((a, b) => a.distanceTo(meCell) - b.distanceTo(meCell))[0] || meCell
    if (!doorways(en.door).some(d => clearStand(en.read, d.pos))) {
      en.base.access = await prepareDoorway(session, ctl, en.door, Math.min(en.deadline, gameClock.now() + 12000)).catch(() => null)
    }
    en.spot = { pos: meCell, cell: doorCell, side: 0 }
    return
  }
  let spots = doorways(en.door).filter(d => clearStand(en.read, d.pos))
    .sort((a, b) => a.pos.distanceTo(me) - b.pos.distanceTo(me))
  if (!spots.length) {
    en.base.access = await prepareDoorway(session, ctl, en.door, Math.min(en.deadline, gameClock.now() + 30000))
    spots = doorways(en.door).filter(d => clearStand(en.read, d.pos))
      .sort((a, b) => a.pos.distanceTo(bot.entity.position) - b.pos.distanceTo(bot.entity.position))
  }
  // If doorway was walled off or hanging over air AND bot was vertically/laterally separated,
  // approach within reach of each candidate doorway, place 1-2 threshold blocks / clear 1x2, and enter cleanly.
  if (!spots.length && !ctl.aborted && gameClock.now() < en.deadline) {
    const rawDoors = doorways(en.door).sort((a, b) => {
      const pa = doorwayPlan(en.read, a.pos) ? 0 : 1
      const pb = doorwayPlan(en.read, b.pos) ? 0 : 1
      return pa - pb || a.pos.distanceTo(bot.entity.position) - b.pos.distanceTo(bot.entity.position)
    })
    for (const rd of rawDoors.slice(0, 4)) {
      if (ctl.aborted || gameClock.now() >= en.deadline) break
      if (eyes(bot).distanceTo(centre(rd.pos.offset(0, -1, 0))) > REACH) {
        await closeApproach(rd.pos, [], { stopAtReach: true })
      }
      en.base.access = await prepareDoorway(session, ctl, en.door, Math.min(en.deadline, gameClock.now() + 20000))
      spots = doorways(en.door).filter(d => clearStand(en.read, d.pos))
        .sort((a, b) => a.pos.distanceTo(bot.entity.position) - b.pos.distanceTo(bot.entity.position))
      if (spots.length) break
      // If prepareDoorway refused hard blocks or needed a direct floor placement + step, let closeApproach finish it.
      if (!ctl.aborted && gameClock.now() < en.deadline) {
        const directDoor = await closeApproach(rd.pos, rawDoors)
        spots = doorways(en.door).filter(d => clearStand(en.read, d.pos))
          .sort((a, b) => a.pos.distanceTo(bot.entity.position) - b.pos.distanceTo(bot.entity.position))
        if (directDoor && directDoor.pos && clearStand(en.read, directDoor.pos) && !spots.some(s => s.pos.equals(directDoor.pos))) spots.unshift(directDoor)
        if (spots.length) break
      }
    }
  }
  if (!spots.length) {
    return {
      ...en.base,
      went: false,
      portal: { inner: xyz(en.door.origin), axis: en.door.axis, blocks: en.door.cells.length },
      stopped: 'К порталу не подойти: ни с одной стороны нижнего ряда нет клетки, где встать (пол, ноги и голова свободны). ' +
        (en.base.access?.stopped || 'Безопасно восстановить порог не удалось.')
    }
  }
  // Immediately above or below the threshold, the local staircase can reach the
  // observed floor before a pathfinder detour through a different level.
  const first = spots[0].pos
  const feet = bot.entity.position
  en.spot = Math.abs(first.y - feet.y) >= 2 && Math.hypot(first.x + 0.5 - feet.x, first.z + 0.5 - feet.z) <= 6
    ? await closeApproach(first, spots, first.y < feet.y ? { until: gameClock.now() + 45000 } : {}) : null
  let climbTried = false
  // W190 (w189-l3 s2@52.4м: ReturnHome portal(enter) в 4 бл. от рамки без золотой брони потерял hp 20->3 от Piglin):
  // 1) при видимом враге у портала в Аду предпочитаем сторону порога дальше от него;
  // 2) при получении удара у портала в Аду (hp <= hp0 - 4 или hp <= 12 с угрозой) сразу обрываем подход и возвращаем управление на защиту!
  const hpAtPortalApproach = bot.health ?? 20
  let portalHitBail = false
  const portalThreats0 = en.from === 'the_nether' && typeof portalThreatList === 'function' ? portalThreatList(bot, 10) : []
  const orderedSpots = portalThreats0.length
    ? [...spots.slice(0, 4)].sort((a, b) => b.pos.distanceTo(portalThreats0[0].pos) - a.pos.distanceTo(portalThreats0[0].pos))
    : spots.slice(0, 4)
  for (const s of orderedSpots) {
    if (en.spot || ctl.aborted || portalHitBail || gameClock.now() > en.deadline) break
    let approach: any = { ok: false }
    if (en.from === 'the_nether' && typeof gameClock?.setInterval === 'function' && typeof gameClock?.clearInterval === 'function') {
      const sub: any = { aborted: false, onAbort: [] as any[] }
      const watch = gameClock.setInterval(() => {
        if (ctl.aborted || sub.aborted) return
        const hpNow = bot.health ?? 20
        const hasThreatNow = typeof portalThreatList === 'function' && portalThreatList(bot, 10).length > 0
        if (hpNow <= hpAtPortalApproach - 4 || (hpNow <= 12 && hasThreatNow)) {
          portalHitBail = true
          sub.aborted = true
          for (const fn of sub.onAbort) { try { fn() } catch {} }
          try { bot.pathfinder?.setGoal?.(null) } catch {}
        }
      }, 150)
      try {
        const proxyCtl = Object.create(ctl, {
          aborted: { get: () => !!(ctl.aborted || sub.aborted) },
          onAbort: { value: sub.onAbort }
        })
        approach = await walkNear(session, proxyCtl, s.pos, 0, Math.min(20000, en.deadline - gameClock.now()))
      } finally {
        gameClock.clearInterval(watch)
      }
    } else {
      approach = await walkNear(session, ctl, s.pos, 0, Math.min(20000, en.deadline - gameClock.now()))
    }
    if (portalHitBail) break
    if (!approach.ok && !climbTried && s.pos.y - bot.entity.position.y > 3 && !ctl.aborted) {
      climbTried = true
      en.base.approach = await walkToward(session, ctl, s.pos, en.deadline, { range: 0 })
    }
    if (sameCell(bot.entity.position, s.pos)) { en.spot = s; break }
  }
  if (portalHitBail && !en.spot) {
    return {
      ...en.base,
      went: false,
      awayBlocks: Math.round(bot.entity.position.distanceTo(spots[0].pos)),
      stopped: 'удар у портала — ухожу в защиту'
    }
  }
  if (!en.spot && !ctl.aborted && gameClock.now() < en.deadline) {
    // W169 (w168-l3 s2@80..150м): пробуем closeApproach не только к spots[0], но и к противоположной стороне рамы.
    const altSide = spots.find(s => s.side !== spots[0].side)
    const trySpots = altSide ? [spots[0], altSide] : [spots[0]]
    for (const ts of trySpots) {
      if (en.spot || ctl.aborted || gameClock.now() >= en.deadline) break
      const descended = await closeApproach(ts.pos, spots)
      if (descended) en.spot = descended
    }
    // Если в Аду с киркой всё ещё не дошли последние <=24 бл. — закрытый штрек прямо к порогу рамы!
    const hasPickNow = ((bot.inventory?.items?.() || []) as any[]).some(i => /_pickaxe$/.test(i.name))
    if (!en.spot && !ctl.aborted && en.from === 'the_nether' && hasPickNow &&
        bot.entity.position.distanceTo(spots[0].pos) <= 24 && gameClock.now() < en.deadline - 10000) {
      try {
        const NC: typeof import('../nether-cover') = require('../nether-cover')
        await NC.coveredTo(session, ctl, spots[0].pos, { radius: 2, matchY: true, minY: Math.max(40, Math.floor(spots[0].pos.y) - 4), deadline: Math.min(en.deadline - 5000, gameClock.now() + 45000) })
      } catch {}
      for (const s of spots.slice(0, 4)) {
        if (en.spot || ctl.aborted || gameClock.now() >= en.deadline) break
        if (sameCell(bot.entity.position, s.pos)) { en.spot = s; break }
        await walkNear(session, ctl, s.pos, 0, Math.min(10000, en.deadline - gameClock.now()))
        if (sameCell(bot.entity.position, s.pos)) { en.spot = s; break }
      }
    }
    // W174 (w173-l3 s1@78..96м): на одном горизонте (|dy|<=3) в 3..24 бл. от рамы walkToward раньше вообще не вызывался!
    // Если closeApproach и coveredTo не вывели на порог — даём 1 короткий walkToward(range:0) до ближайшего порога.
    const distToSpot0 = bot.entity.position.distanceTo(spots[0].pos)
    if (!en.spot && !ctl.aborted && !climbTried && distToSpot0 >= 3 && distToSpot0 <= 24 &&
        gameClock.now() < en.deadline - 8000) {
      climbTried = true
      try {
        en.base.approach = await walkToward(session, ctl, spots[0].pos, Math.min(en.deadline - 4000, gameClock.now() + 25000), { range: 0 })
      } catch {}
      for (const s of spots.slice(0, 4)) {
        if (en.spot || ctl.aborted || gameClock.now() >= en.deadline) break
        if (sameCell(bot.entity.position, s.pos)) { en.spot = s; break }
        await walkNear(session, ctl, s.pos, 0, Math.min(8000, en.deadline - gameClock.now()))
        if (sameCell(bot.entity.position, s.pos)) { en.spot = s; break }
      }
    }
  }
  if (!en.spot) {
    return {
      ...en.base,
      went: false,
      awayBlocks: Math.round(bot.entity.position.distanceTo(spots[0].pos)),
      stopped: ctl.aborted ? 'прервано у портала' : 'до порога портала не дошёл ни с одной стороны — позови ещё раз или подойди mc_goto'
    }
  }
}

// W17-2a: видимые опасные враги во время 4с-ожидания внутри портала и при выходе из портала прибытия.
function portalThreatList (bot, radius = 12): any[] {
  const me = bot?.entity?.position
  if (!me) return []
  let wornGold = false
  try {
    const slots = bot.inventory?.slots || []
    wornGold = [5, 6, 7, 8].some(i => /^golden_(helmet|chestplate|leggings|boots)$/.test(slots[i]?.name || ''))
  } catch {}
  let canSee: ((b: any, pt: any) => boolean) | null = null
  try { canSee = (require('../perception') as typeof import('../perception')).canSeePoint } catch {}
  const hasWorld = !!(bot.registry && bot.game && bot.world?.getColumn)
  const out: any[] = []
  for (const e of (Object.values(bot.entities || {}) as any[])) {
    if (!e || e === bot.entity || !e.position || e.isValid === false) continue
    const nm = String(e.name || '')
    const isHostile = /^(piglin_brute|hoglin|zoglin|blaze|wither_skeleton|skeleton|ghast|magma_cube|zombie|creeper|spider|drowned|witch)$/.test(nm) ||
      (nm === 'piglin' && (!wornGold || e.aggressive === true))
    if (!isHostile) continue
    const d = e.position.distanceTo(me)
    if (d > radius) continue
    if (hasWorld && canSee && !canSee(bot, e.position.offset(0, (e.height || 1.6) * 0.6, 0))) continue
    out.push({ e, name: nm, dist: d, pos: e.position })
  }
  return out.sort((a, b) => a.dist - b.dist)
}

async function enHold (en: EnterRun) {
  const { bot, session, ctl } = en
  // --- 3. Шаг внутрь и стояние. Переход засчитывается только по смене мира.
  // W17-2a: во время 4с-ожидания в портале защищаемся от видимых врагов (wave15-goal с3: пиглин бил в портале 13→5 hp
  // и прошёл следом в OW): поднимаем щит лицом к угрозе или ставим 1–2 блока прикрытия на пороге со стороны врага.
  en.seq0 = session.worldChange ? session.worldChange.seq : 0
  const changed = () => portalChanged(session, bot, en.from, en.seq0)
  const centre = en.spot.cell.offset(0.5, 0, 0.5)
  const t0 = gameClock.now()
  let inAt = null
  let steps = 0
  let shielding = false
  let cover: InstanceType<typeof Vec3>[] = []
  let pluggedSide = false
  const coverDeadline = Math.min(en.deadline, t0 + HOLD_LIMIT_MS)
  const coverCtl = { get aborted () { return ctl.aborted || changed() || gameClock.now() >= coverDeadline } }
  const hasShield = () => bot.inventory?.slots?.[45]?.name === 'shield' && gameClock.now() >= (bot._ndShieldDisabledUntil || 0)
  try {
    while (!changed()) {
      if (ctl.aborted || gameClock.now() > en.deadline || gameClock.now() - t0 > HOLD_LIMIT_MS) break
      if (!insidePortal(bot, en.door)) {
        if (shielding) { try { bot.deactivateItem() } catch {} ; shielding = false }
        if (steps >= 4) break
        steps++
        await stepTo(bot, ctl, centre, { ms: 2500 })
      }
      if (inAt === null && insidePortal(bot, en.door)) inAt = gameClock.now()
      if (insidePortal(bot, en.door)) {
        const threats = portalThreatList(bot, 12)
        const foe = threats[0] || null
        if (foe && en.from === 'the_nether' && (!hasShield() || foe.dist <= 6) &&
            /^(piglin|piglin_brute|hoglin|zoglin|wither_skeleton|blaze|magma_cube)$/.test(foe.name)) {
          const across = en.door.axis === 'x' ? 'z' : 'x'
          const side = Math.sign(foe.pos[across] - en.door.origin[across] - 0.5)
          if (side) cover = doorways(en.door).filter(d => d.side === side)
            .sort((a, b) => a.pos.distanceTo(foe.pos) - b.pos.distanceTo(foe.pos))
            .flatMap(d => [d.pos, d.pos.offset(0, 1, 0)])
        }
        // Keep closing the observed approach if the first column hides the pursuer.
        if (cover.length) {
          const filler = pickFiller(bot, { steady: true })
          for (const c of cover) {
            if (!filler || coverCtl.aborted) break
            const b = en.read(c)
            if (b && /^(air|cave_air|void_air)$/.test(b.name)) {
              await placeBlockAt(bot, c, { item: filler.name, steady: true, exactAim: true, visibleOccupantsOnly: true, timeoutMs: 800, ctl: coverCtl }).catch(() => null)
            }
          }
          if (!coverCtl.aborted) pluggedSide = cover.every(c => fullCube(en.read(c)))
        }
        if (foe) {
          if (hasShield() && !changed() && !ctl.aborted) {
            try {
              await bot.lookAt(foe.pos.offset(0, (foe.e.height || 1.8) * 0.75, 0), true)
              if (!shielding) { bot.activateItem(true); shielding = true }
            } catch {}
          }
        } else if (shielding) {
          try { bot.deactivateItem() } catch {}
          shielding = false
        }
      }
      await sleep(100, ctl)
    }
  } finally {
    if (shielding) { try { bot.deactivateItem() } catch {} }
  }
  en.heldSeconds = inAt ? Math.round((gameClock.now() - inAt) / 100) / 10 : 0
  if (!changed()) {
    // Обрыв или «сервер не пустил»: из портала — назад на порог.
    if (insidePortal(bot, en.door)) await stepTo(bot, { aborted: false }, en.spot.pos.offset(0.5, 0, 0.5), { ms: 1500 })
    return {
      ...en.base,
      went: false,
      heldSeconds: en.heldSeconds,
      steps,
      shielded: shielding || undefined,
      plugged: pluggedSide || undefined,
      out: !insidePortal(bot, en.door),
      stopped: ctl.aborted
        ? `прервано: простоял в портале ${en.heldSeconds}с, мир тот же — вышел обратно на порог`
        : `ПЕРЕХОДА НЕТ: простоял в портале ${en.heldSeconds}с, мир тот же — сервер не пускает или портал не рабочий. ` +
          'Проверь правило allow_entering_nether_using_portals и что внутри рамы 6 клеток портала (mc_observe).'
    }
  }
}

async function enArrive (en: EnterRun) {
  const { bot, session, ctl, mcData } = en
  // --- 4. Прибытие: ждём «устроился» от трекера.
  const t1 = gameClock.now()
  const arrivalReady = () => session.worldChange && session.worldChange.seq > en.seq0 &&
    session.worldChange.from === en.from && session.worldChange.to === worlds.worldOf(bot) && session.worldChange.ready
  while (!arrivalReady() && gameClock.now() - t1 < SETTLE_MS && !ctl.aborted) await sleep(100)
  en.wc = session.worldChange
  en.to = worlds.worldOf(bot)
  en.departure = { world: en.from, ...xyz(en.spot.pos) }
  // Портал прибытия — в память сразу, только чтением блоков: шаги ниже рвёт тактика (s1-post08 06.10: Shield прервал вход
  // сразу после смены мира, «портал (ад)» не записался, и LeaveNether с 10 очами стоял «ПЕРЕХОДА НЕТ» в 150 бл. от портала).
  if (en.to !== en.from) {
    try {
      const early = findLitPortal(bot, mcData, 4)
      if (early) rememberPortal(session, { ...xyz(bot.entity.position.floored()), dimension: en.to, axis: early.axis, inner: xyz(early.origin), lit: true, mine: false, leadsTo: en.departure })
    } catch {}
  }
  if (!arrivalReady()) {
    return {
      ...en.base,
      went: true,
      ready: false,
      from: en.departure,
      to: { world: en.to },
      heldSeconds: en.heldSeconds,
      stopped: `Мир сменился (${worlds.worldName(en.from)} → ${worlds.worldName(en.to)}), но тело не устроилось за ${SETTLE_MS / 1000}с: ` +
        'позиции от сервера нет или мир под ногами не прогружен. Подожди mc_wait 5 и посмотри mc_observe.'
    }
  }
  // Колонки вокруг приходят не разом: портал прибытия надо прочитать целиком.
  for (let i = 0; i < 20; i++) {
    const b = bot.blockAt(bot.entity.position.offset(0, 0.5, 0))
    if (b) break
    await sleep(100)
  }
  await sleep(250)
}

async function enExit (en: EnterRun) {
  const { bot, session, ctl, mcData } = en
  // --- 5. Из портала прибытия — на порог.
  en.arrival = null
  const feet = bot.entity.position.floored()
  for (const c of [feet, feet.offset(0, 1, 0)]) {
    const b = bot.blockAt(c)
    if (b && b.name === 'nether_portal') { en.arrival = describePortal(bot, c); break }
  }
  if (!en.arrival) en.arrival = findLitPortal(bot, mcData, 4)
  en.out = null
  if (en.arrival) {
    const here = bot.entity.position
    const exitThreats = portalThreatList(bot, 10)
    const minThreatDist = (pos: any) => exitThreats.length ? Math.min(...exitThreats.map(t => t.pos.distanceTo(pos))) : Infinity
    // W17-2a: при выходе из портала прибытия выбираем сторону ПОДАЛЬШЕ от видимых врагов (пиглин/зомби у рамы),
    // чтобы не шагнуть с низким HP прямо под удар.
    const exits = doorways(en.arrival).filter(d => clearStand(en.read, d.pos))
      .sort((a, b) => {
        if (exitThreats.length) {
          const da = minThreatDist(a.pos), db = minThreatDist(b.pos)
          if (Math.abs(db - da) > 0.5) return db - da
        }
        return a.pos.distanceTo(here) - b.pos.distanceTo(here)
      })
    for (const e of exits.slice(0, 4)) {
      if (ctl.aborted) break
      await stepTo(bot, ctl, e.pos.offset(0.5, 0, 0.5), { ms: 2500 })
      if (!insidePortal(bot, en.arrival)) { en.out = bot.entity.position.floored(); break }
    }
    if (!en.out && !insidePortal(bot, en.arrival)) en.out = bot.entity.position.floored()
    // Чистого порога у портала прибытия нет (камень, обрыв без пола): расчистить ближний, как у портала ухода
    // (prepareDoorway: пол заложить, камень выкопать, у жидкости не трогать) — neF-map23-2 02.10: тело осталось в
    // портале прибытия, и штрек, и ноги к бастиону и спавнеру отказали на месте 6 раз подряд.
    if (!ctl.aborted && !en.out && insidePortal(bot, en.arrival)) {
      const pd: any = await prepareDoorway(session, ctl, en.arrival, gameClock.now() + 15000).catch(e => ({ ok: false, stopped: e.message }))
      if (pd.ok && pd.at) {
        await stepTo(bot, ctl, new Vec3(pd.at.x + 0.5, pd.at.y, pd.at.z + 0.5), { ms: 2500 })
        if (!insidePortal(bot, en.arrival)) en.out = bot.entity.position.floored()
      }
      // W168 (w167-l3 s2@51м, висящий портал прибытия без площадки): если prepareDoorway не смог поставить порог
      // (например, под ногами воздух и только нижняя балка обсидиана рядом) — ставим 1 блок мостка прямо к обсидиану
      // или прокапываем 1×2 выхода с доступной стороны рамки и шагаем наружу.
      if (!ctl.aborted && !en.out && insidePortal(bot, en.arrival)) {
        const readNow = reader(bot)
        for (const d of doorways(en.arrival)) {
          if (ctl.aborted || !insidePortal(bot, en.arrival)) break
          const floorPos = d.pos.offset(0, -1, 0)
          const g = readNow(floorPos)
          const f = readNow(d.pos)
          const h = readNow(d.pos.offset(0, 1, 0))
          if ([g, f, h].some(b => b && /lava|fire/.test(b.name))) continue
          if (g && /^(air|cave_air|void_air)$/.test(g.name) && pickFiller(bot, { steady: true })) {
            await placeBlockAt(bot, floorPos, { steady: true, honest: true, timeoutMs: 2000, ctl }).catch(() => null)
          }
          const toDig: any[] = []
          for (const c of [d.pos, d.pos.offset(0, 1, 0)]) {
            const b = readNow(c)
            if (b && b.boundingBox !== 'empty' && b.diggable !== false && !PROTECTED.test(b.name) && b.name !== FRAME_BLOCK &&
                !neighbours(c).some(n => isFluid(readNow(n)))) {
              toDig.push(c)
            }
          }
          if (toDig.length) await clearCells(session, ctl, toDig).catch(() => null)
          if (clearStand(readNow, d.pos)) {
            await stepTo(bot, ctl, new Vec3(d.pos.x + 0.5, d.pos.y, d.pos.z + 0.5), { ms: 2500 })
            if (!insidePortal(bot, en.arrival)) { en.out = bot.entity.position.floored(); break }
          }
        }
      }
    }
  } else {
    en.out = bot.entity.position.floored()
  }
  en.stillInside = en.arrival ? insidePortal(bot, en.arrival) : false
}

function enReport (en: EnterRun) {
  const { bot, session, mcData } = en
  // --- 6. Осмотр и память: пара порталов, каждый в своём мире.
  const around = surroundings(bot, mcData)
  const standAt = en.out || bot.entity.position.floored()
  const arrivalPlace = en.arrival
    ? rememberPortal(session, {
      ...xyz(standAt),
      dimension: en.to,
      axis: en.arrival.axis,
      inner: xyz(en.arrival.origin),
      lit: true,
      mine: false,
      leadsTo: en.departure
    })
    : null
  const sameAsRecord = en.rec && Math.abs(en.rec.x - en.spot.pos.x) <= 4 && Math.abs(en.rec.y - en.spot.pos.y) <= 4 && Math.abs(en.rec.z - en.spot.pos.z) <= 4
  const departurePlace = rememberPortal(session, {
    ...xyz(en.spot.pos),
    dimension: en.from,
    axis: en.door.axis,
    inner: xyz(en.door.origin),
    lit: true,
    mine: sameAsRecord ? en.rec.mine : false,
    leadsTo: { world: en.to, ...xyz(standAt) }
  })
  const ratio = worlds.scaleOf(en.from) / worlds.scaleOf(en.to)
  const predicted = { x: Math.floor(en.spot.pos.x * ratio), z: Math.floor(en.spot.pos.z * ratio) }
  const toKey = worlds.portalKey(en.to)
  const home = en.arrival ? Math.round(standAt.distanceTo(en.arrival.bottom[0])) : null

  const detail: any = {
    ...en.base,
    went: true,
    ready: true,
    from: en.departure,
    to: { world: en.to, ...xyz(bot.entity.position) },
    heldSeconds: en.heldSeconds,
    settledMs: en.wc.ms,
    out: en.out ? xyz(en.out) : null,
    inPortal: en.stillInside || undefined,
    arrivalPortal: en.arrival ? { inner: xyz(en.arrival.origin), axis: en.arrival.axis, blocks: en.arrival.cells.length } : null,
    predicted,
    place: arrivalPlace ? { key: toKey, x: arrivalPlace.x, y: arrivalPlace.y, z: arrivalPlace.z, leadsTo: arrivalPlace.leadsTo } : null,
    departure: { key: en.key, leadsTo: departurePlace.leadsTo },
    around,
    lit: en.lit ? { portalBlocks: en.lit.portalBlocks, built: en.lit.built } : undefined,
    gear: { flint_and_steel: countOf(bot, 'flint_and_steel'), obsidian: countOf(bot, FRAME_BLOCK) }
  }
  const danger = []
  if (around.nearestLava !== null && around.nearestLava <= 3) danger.push(`лава в ${around.nearestLava} бл.`)
  if (around.hostiles.length) danger.push('вижу: ' + around.hostiles.slice(0, 4).map(h => `${h.name} ${h.dist}`).join(', '))
  if (en.stillInside || !en.out) {
    detail.stopped = `Я ${worlds.inWorld(en.to)}, но из портала прибытия не вышел: вокруг нет клетки, где встать. ` +
      'Постою — и портал вернёт обратно. Выйти руками: mc_goto на 2 блока в сторону.'
  }
  detail.note = `Я ${worlds.inWorld(en.to)} на ${detail.to.x},${detail.to.y},${detail.to.z}. Простоял в портале ${en.heldSeconds}с. ` +
    (en.arrival ? `Портал домой в ${home} бл., записал как «${toKey}» (ведёт к «${en.key}»). ` : 'Портала прибытия рядом не нашёл — запиши место сам. ') +
    `Координаты ${worlds.ofWorld(en.from)} здесь не действуют — обратно тем же вызовом.` +
    (danger.length ? ` Осторожно: ${danger.join('; ')}.` : '')
  return detail
}

// Фазы перехода по порядку прежнего тела enter.
const EN_PHASES: ((en: EnterRun) => any)[] = [enGate, enFind, enThreshold, enHold, enArrive, enExit, enReport]

// Один вызов — один переход: дойти до портала своего мира, шагнуть, дождаться
// смены мира (свидетель — трекер worlds.js, а не «постоял»), выйти из портала
// прибытия, осмотреться и записать пару порталов, каждый под ключом своего мира
// и со ссылкой leadsTo на другой.
async function enter (session, ctl, p: any = {}) {
  const en = enOpen(session, ctl, p)
  for (const phase of EN_PHASES) {
    const r = await phase(en)
    if (r !== undefined) return r
  }
}

export {
  describePortal, notForeign, findLitPortal, clearStand, doorwayPlan, prepareDoorway, doorways, portalChanged,
  portalThreatList, enter
}

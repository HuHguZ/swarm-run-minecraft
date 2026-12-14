'use strict'
// ND_NE_GOLD_FIRST=1 (поток ne 21.10, выкл.): первое в Аду без золота — золотые ботинки, как у спидраннера. Набор полного прохода
// (int7-s20-1): каменная кирка, ни золота, ни брони — пиглины бьют с первой секунды (10 входов: бруты/пиглины ×4). Здесь: видимая
// золотая руда Ада (луч глаз, 32 бл.) — к ней закрытым штреком (tunnel.tunnelTo с добором руды в стенах: sealed.bonusGold), руда
// злит пиглинов в ±16 без луча, но в закрытом штреке они тела не видят. 36 самородков (руда 2–6, ~9 руд) → 4 слитка → ботинки.
import * as gameClock from './game-clock'
import { countOf } from './items'

const log = (what, o) => console.log('[gold-first]', what, JSON.stringify(o))
const HOSTILE = /^(piglin|piglin_brute|hoglin|zoglin)$/
// Брут видел(ся) в r бл. от точки (последнее место или первое — его пост), по высоте ±10. c87-int2-s21: при 20 — мимо и руда 22,67,9
// в 19.6 бл. от брута на валу (в b86 с неё — ботинки без боя): 12 — пост брута (StrollAroundPoi HOME 8) + запас.
export const bruteNear = (spots: Array<{ x: number, y: number, z: number, assumedPatrolAnchor?: { x: number, y: number, z: number } }>, q, r = 20) =>
  spots.some(s => [s, s.assumedPatrolAnchor].some(p => p && Math.abs(p.y - q.y) <= 10 && Math.hypot(p.x - q.x, p.z - q.z) < r))

function normalizeDim (raw: any): string {
  if (!raw) return ''
  const s = String(raw).toLowerCase().replace(/^minecraft:/, '')
  if (s === 'nether' || s === 'the_nether') return 'the_nether'
  if (s === 'overworld' || s === 'world') return 'overworld'
  if (s === 'end' || s === 'the_end') return 'the_end'
  return s
}

// W13-2a: проверка измерения — ne_gold_first работает ТОЛЬКО в Аду (wave12-goal слот 4: дважды шагнул в свой портал
// и искал nether_gold_ore в Обычном мире).
export function inNether (bot): boolean {
  if (!bot) return false
  if (bot.game && bot.game.dimension != null) {
    try {
      return (require('./worlds') as typeof import('./worlds')).worldOf(bot) === 'the_nether'
    } catch {
      return normalizeDim(bot.game.dimension) === 'the_nether'
    }
  }
  if (typeof bot.world === 'string') return normalizeDim(bot.world) === 'the_nether'
  return true
}

export function portalCellsNear (bot, radius = 4): any[] {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return []
  const Vec3: typeof import('vec3').Vec3 = require('vec3').Vec3
  const p = bot.entity.position
  const fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z)
  const out: any[] = []
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        const c = new Vec3(fx + dx, fy + dy, fz + dz)
        const b = bot.blockAt(c)
        if (b && b.name === 'nether_portal') out.push(c)
      }
    }
  }
  return out
}

export function inPortalCell (bot): boolean {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return false
  const Vec3: typeof import('vec3').Vec3 = require('vec3').Vec3
  const p = bot.entity.position
  const fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z)
  const feet = bot.blockAt(new Vec3(fx, fy, fz))
  const head = bot.blockAt(new Vec3(fx, fy + 1, fz))
  return feet?.name === 'nether_portal' || head?.name === 'nether_portal'
}

function clearPortalStand (bot, c): boolean {
  if (typeof bot.blockAt !== 'function') return false
  const g = bot.blockAt(c.offset(0, -1, 0))
  const f = bot.blockAt(c)
  const h = bot.blockAt(c.offset(0, 1, 0))
  if (!g || !f || !h) return false
  if (g.boundingBox !== 'block' || /lava|water|fire|magma_block|campfire|nether_portal/.test(g.name)) return false
  for (const b of [f, h]) {
    if (b.boundingBox !== 'empty' || /lava|water|fire|nether_portal|portal|gateway/.test(b.name)) return false
  }
  return true
}

export async function nudgeOutOfPortal (bot, ctl, portals?: any[]) {
  if (!bot?.entity?.position || ctl.aborted || !inNether(bot)) return false
  const cells = portals && portals.length ? portals : portalCellsNear(bot, 2)
  if (!cells.length) return false
  const pos = bot.entity.position
  const cx = cells.reduce((s, c) => s + c.x + 0.5, 0) / cells.length
  const cz = cells.reduce((s, c) => s + c.z + 0.5, 0) / cells.length
  let dx = pos.x - cx, dz = pos.z - cz
  if (Math.hypot(dx, dz) < 0.05) { dx = 1; dz = 0 }
  try { bot.pathfinder?.setGoal?.(null) } catch {}
  if (typeof bot.look === 'function') await bot.look(Math.atan2(-dx, -dz), 0, true).catch(() => {})
  if (typeof bot.setControlState !== 'function') return false
  try {
    bot.setControlState('forward', true)
    bot.setControlState('sprint', true)
    const t0 = gameClock.now()
    while (!ctl.aborted && inNether(bot) && gameClock.now() - t0 < 700) {
      if (!inPortalCell(bot) && cells.every(c => Math.hypot(bot.entity.position.x - (c.x + 0.5), bot.entity.position.z - (c.z + 0.5)) >= 1.6)) break
      await new Promise(r => gameClock.setTimeout(r, 80))
    }
  } finally {
    try { bot.setControlState('forward', false); bot.setControlState('sprint', false) } catch {}
  }
  return !inPortalCell(bot)
}

// W13-2a: перед копкой/штреком отойти на 4-5 блоков от портала, чтобы штрек/pathfinder не завели тело обратно в nether_portal.
export async function stepAwayFromPortal (session, ctl, bot, deadline) {
  if (!inNether(bot) || ctl.aborted || gameClock.now() >= deadline) return { moved: false, portals: 0 }
  const portals = portalCellsNear(bot, 4)
  if (!portals.length) return { moved: false, portals: 0 }
  if (inPortalCell(bot)) await nudgeOutOfPortal(bot, ctl, portals)
  if (!inNether(bot) || ctl.aborted) return { moved: false, portals: portals.length, leftNether: !inNether(bot) }
  const Vec3: typeof import('vec3').Vec3 = require('vec3').Vec3
  const pos = bot.entity.position
  const cx = portals.reduce((s, c) => s + c.x + 0.5, 0) / portals.length
  const cz = portals.reduce((s, c) => s + c.z + 0.5, 0) / portals.length
  let ux = pos.x - cx, uz = pos.z - cz
  const ulen = Math.hypot(ux, uz)
  if (ulen < 0.05) { ux = 1; uz = 0 } else { ux /= ulen; uz /= ulen }
  const baseAng = Math.atan2(uz, ux)
  const angles = [0, 0.52, -0.52, 1.05, -1.05, 1.57, -1.57, 2.09, -2.09, 2.62, -2.62, Math.PI]
  const minPortalDist = (x: number, z: number) => Math.min(...portals.map(c => Math.hypot(x - (c.x + 0.5), z - (c.z + 0.5))))
  let best: any = null
  let bestScore = -Infinity
  const fy = Math.floor(pos.y)
  for (const r of [5, 4, 6]) {
    for (const da of angles) {
      const ang = baseAng + da
      const tx = Math.round(cx + Math.cos(ang) * r)
      const tz = Math.round(cz + Math.sin(ang) * r)
      if (minPortalDist(tx + 0.5, tz + 0.5) < 4.0) continue
      // Midpoint must not cut straight across the portal cells.
      const mx = (pos.x + tx + 0.5) / 2, mz = (pos.z + tz + 0.5) / 2
      if (minPortalDist(mx, mz) < 1.3) continue
      for (const dy of [0, 1, -1]) {
        const c = new Vec3(tx, fy + dy, tz)
        if (!clearPortalStand(bot, c)) continue
        const score = Math.cos(da) * 4 + minPortalDist(tx + 0.5, tz + 0.5) - Math.abs(dy) * 1.5 - Math.hypot(tx + 0.5 - pos.x, tz + 0.5 - pos.z) * 0.25
        if (score > bestScore) { bestScore = score; best = c }
      }
    }
  }
  if (!best) return { moved: false, portals: portals.length }
  const start = pos.clone()
  let movedOk = false
  try {
    const M: typeof import('./movement') = require('./movement')
    const { goals }: typeof import('mineflayer-pathfinder') = require('mineflayer-pathfinder')
    if (bot.pathfinder && typeof M.gotoPath === 'function' && goals?.GoalNear) {
      const w = await portalWatch(bot, ctl, async sub => {
        const pth = M.gotoPath(bot, new goals.GoalNear(best.x, best.y, best.z, 1))
        const guard = M.stuckGuard(bot, sub)
        const lim = new Promise(r => gameClock.setTimeout(r, Math.min(4500, Math.max(500, deadline - gameClock.now()))))
        try { await Promise.race([pth, guard.promise, lim]) } finally { pth.cancel?.(); guard.stop(); try { bot.pathfinder.setGoal(null) } catch {} }
      })
      if (w.alarm === 'в клетке портала') await nudgeOutOfPortal(bot, ctl, portals)
      movedOk = bot.entity.position.distanceTo(start) >= 1.5 && minPortalDist(bot.entity.position.x, bot.entity.position.z) >= 3.0
    }
  } catch {}
  if (!movedOk && inNether(bot) && !ctl.aborted && typeof bot.setControlState === 'function') {
    const t0 = gameClock.now()
    try {
      bot.setControlState('forward', true)
      while (!ctl.aborted && inNether(bot) && gameClock.now() - t0 < 1800) {
        if (inPortalCell(bot)) { await nudgeOutOfPortal(bot, ctl, portals); break }
        const cur = bot.entity.position
        const ddx = best.x + 0.5 - cur.x, ddz = best.z + 0.5 - cur.z
        if (Math.hypot(ddx, ddz) < 0.7 || minPortalDist(cur.x, cur.z) >= 4.2) break
        if (typeof bot.look === 'function') await bot.look(Math.atan2(-ddx, -ddz), 0, true).catch(() => {})
        await new Promise(r => gameClock.setTimeout(r, 80))
      }
    } finally {
      try { bot.setControlState('forward', false) } catch {}
    }
  }
  const distAfter = minPortalDist(bot.entity.position.x, bot.entity.position.z)
  log('отход от портала', { portals: portals.length, to: { x: best.x, y: best.y, z: best.z }, distAfter: Math.round(distAfter * 10) / 10 })
  return { moved: bot.entity.position.distanceTo(start) >= 1.0, portals: portals.length, distAfter }
}

// Страж измерения, клетки портала и критического урона без золотой брони для штрека (tunnelTo):
// 4 с в nether_portal телепортируют в Обычный мир; без брони (W178 w177-l3 s4@38.2м: hp 20→4 от пиглина)
// немедленно рвём ход при hp<=12 или потере >=4 хп за отрезок, чтобы не дотерпеть до hp=4!
async function portalWatch (bot, ctl, run, opts: { unarmored?: boolean } = {}) {
  const hp0 = bot.health ?? 20
  let alarm = ''
  let timer = null
  const sub = Object.create(ctl, { aborted: { get: () => ctl.aborted || !!alarm } })
  const watch = () => {
    const hpNow = bot.health ?? 20
    if (!inNether(bot)) alarm = 'покинул Ад'
    else if (inPortalCell(bot)) alarm = 'в клетке портала'
    else if (opts.unarmored && (hpNow <= 12 || hpNow <= hp0 - 4)) alarm = `удар без брони (хп ${Math.round(hpNow)})`
    if (alarm) { try { bot.pathfinder?.setGoal?.(null) } catch {} ; return }
    timer = gameClock.setTimeout(watch, 200)
  }
  watch()
  let result = null, err = ''
  try { result = await run(sub) } catch (e) { err = e.message } finally { if (timer) gameClock.clearTimeout(timer) }
  return { alarm, result, err }
}

export async function goldFirst (session, ctl, p: any = {}) {
  const bot = session.bot
  const T: typeof import('./bastion/take-gold-block') = require('./bastion/take-gold-block')
  const tunnel: typeof import('./tunnel') = require('./tunnel')
  const sight: typeof import('./sight') = require('./sight')
  const startedAt = gameClock.now()
  const totalMs = Math.max(30, Math.min(600, Number(p.timeoutSeconds) || 300)) * 1000
  const deadline = startedAt + totalMs
  const craftReserveMs = Math.min(25000, Math.floor(totalMs * 0.3))
  const nuggets = () => countOf(bot, 'gold_nugget') + 9 * countOf(bot, 'gold_ingot') + 81 * countOf(bot, 'gold_block')
  const out: any = { ores: 0, legs: 0, nuggets0: nuggets(), worn: T.goldWorn(bot), tried: [] }
  // W147-fix2 (пробел в логинге): маркеры навыка ([gold-first]/разведка руды) шли через console.log и в
  // campaign.log не попадали вовсе — демон и кампания разные процессы, campaign.log видит лишь итог RPC
  // (строки act: stopped/note). Решения проб/разведки веду через journal демона (session.journal) и итоговый
  // note, который act печатает в campaign.log, — срабатывание разведки становится видно в логах прогона.
  const probeLog: string[] = []
  const decide = (what, o) => {
    log(what, o)
    const line = `${what} ${JSON.stringify(o)}`
    probeLog.push(line)
    try { session.journal?.append('разведка', line, bot.entity && bot.entity.position) } catch {}
  }
  // W13-2a: в Обычном мире (или Энде) ne_gold_first не ищет nether_gold_ore — немедленный выход.
  if (!inNether(bot)) {
    out.leftNether = true
    out.stopped = 'не в Аду'
    out.nuggets = nuggets()
    log('итог', out)
    return { ...out, note: `Не в Аду — добыча золотой руды Ада отменена (самородков ${out.nuggets}/36)` }
  }
  const tried = new Set<string>()
  const openGold = process.env.ND_BAST2_OPEN_GOLD === '1'
  // Железной кирки нет, а сырое железо есть — расплавить сейчас, в кармане прибытия (bastion.makeIronPick: печь, плавка, кирка): блок золота
  // бастиона ломается только железной и лучше (gold_block harvestTools 1.21.11); int2-s20/int6 несли сырое железо без плавки.
  if (!bot.inventory.items().some(i => /^(iron|diamond|netherite)_pickaxe$/.test(i.name)) && countOf(bot, 'raw_iron') + countOf(bot, 'iron_ingot') >= 3) {
    out.ironPick = await T.makeIronPick(session, ctl).catch(e => 'ошибка: ' + e.message)
    log('железная кирка', { ok: out.ironPick })
  }
  const oreId = bot.registry.blocksByName.nether_gold_ore?.id
  const E: typeof import('./perception/eyes') = require('./perception/eyes')
  const bastionIds = ['polished_blackstone_bricks', 'cracked_polished_blackstone_bricks', 'chiseled_polished_blackstone', 'gold_block'].map(n => bot.registry.blocksByName[n]?.id).filter(Boolean)
  // Увиденное — на теле между вызовами (оглядеться до укрытия и копка после него — два вызова), сброс — в другом измерении/месте.
  const mem = bot._ndGoldFirst && bot._ndGoldFirst.world === bot.world && bot.entity.position.distanceTo(bot._ndGoldFirst.home) < 64 ? bot._ndGoldFirst
    : (bot._ndGoldFirst = { world: bot.world, home: bot.entity.position.clone(), foes: [], bastion: [] })
  const seenFoes: Array<{ x: number, y: number, z: number }> = mem.foes, bastionSeen: any[] = mem.bastion, home0 = mem.home
  const notice = () => {
    for (const e of E.entities(bot, { radius: 48, rememberMs: 0, hearMs: 0 })) if (e.seen && e.pos && HOSTILE.test(e.name)) seenFoes.push({ x: e.pos.x, y: e.pos.y, z: e.pos.z })
    for (const b of sight.visibleOf(bot, bastionIds, 32, { max: 24 })) if (!bastionSeen.some(q => q.equals(b.position))) bastionSeen.push(b.position)
    if (seenFoes.length > 200) seenFoes.splice(0, seenFoes.length - 200)
  }
  // look: только оглядеться (до укрытия прибытия: из кармана в толще руды не видно — n82: «руды не видно» ×4); найденное — в память глаз.
  if (p.look) { const e = bot._ndEyes; for (let i = 0; i < 6 && e; i++) e.sweep({ rays: 1500, maxMs: 40 }); notice(); return { looked: true, ores: E.nearest(bot, 'nether_gold_ore', { max: 12, maxDist: 40 }).length, foes: seenFoes.length } }
  // W13-2a + W159: отход от портала — только если не замурован в ne_burrow рядом со стражей (иначе шаг 5 бл.
  // выводит голого бота из укрытия прямо на пиглинов, w158 s3@109м). Внутри клетки портала — короткий nudge.
  const knownPortals = portalCellsNear(bot, 4)
  if (inPortalCell(bot)) {
    await nudgeOutOfPortal(bot, ctl, knownPortals)
  } else if (T.goldWorn(bot) || (openSafe(bot) && !bruteNear(seenFoes, bot.entity.position, 24))) {
    const portalClear = await stepAwayFromPortal(session, ctl, bot, deadline)
    if (portalClear.moved) out.portalCleared = portalClear
  }
  // 25 с (или 30% короткого бюджета) в конце — на слитки и ботинки (верстак): n84-int7 — 36/36 к сроку, ботинок нет.
  while (!T.goldWorn(bot) && !ctl.aborted && gameClock.now() < deadline - craftReserveMs) {
    if (!inNether(bot)) { out.leftNether = true; out.stopped = 'покинул Ад'; break }
    if (inPortalCell(bot)) {
      await nudgeOutOfPortal(bot, ctl)
      if (!inNether(bot)) { out.leftNether = true; out.stopped = 'покинул Ад'; break }
    }
    if (nuggets() >= 36) { out.armed = await T.armGold(session, ctl).catch(() => false); break }
    // W9-1a: уже >= 18 самородков (например 35/36 в wave8-ab слот 4) и стражи не видно/не слышно — разрешаем осторожный открытый добор
    // 1–2 золотых руд и до 1 короткой разведки, чтобы не идти в зону пиглинов без золотых ботинок.
    const nearBoots = nuggets() >= 18
    const openAllowed = openGold || (nearBoots && process.env.ND_BAST2_OPEN_GOLD !== '0')
    // Руда у открытого: вскрытие — на глазах у пиглинов без золота (удар 8). На хп < 12 один такой взгляд — смерть (c94-int2-s20: хп 10,
    // пиглин 8 + 2.3 на 2-й мин) — сперва лечение (кампания: Heal в толще), золото потом.
    if ((bot.health ?? 20) < 12) { out.stopped = `хп ${Math.round(bot.health ?? 0)} — сперва лечение`; break }
    // Видимая сейчас и увиденная раньше (память глаз этого измерения) — ближняя первой.
    const Vec3: typeof import('vec3').Vec3 = require('vec3').Vec3
    // Руда у дома брута — мимо: видимая руда у открытого, её вскрытие открывает штрек на пост брута (n85/b86-int2-s21: руда 48,69,16 в
    // 14 бл. от брута 36,74,22 — 13 + 10 за 2 с). Бруты держатся дома (PiglinBruteAi: StrollAroundPoi HOME 8).
    const BM: typeof import('./brute-memory') = require('./brute-memory')
    BM.observe(bot, true)
    const posts = process.env.ND_NE_BRUTE_POSTS === '1' ? (require('./bastion/hyp-focus') as typeof import('./bastion/hyp-focus')).brutePosts(bot) : []
    // Руда у пиглинов и у бастиона — тоже мимо: без золота на теле пиглин бьёт с первого взгляда, а ломка руды злит всех в ±16 без луча
    // (b86-int12-s20: руда на валу бастиона 51,71,15 в 50 бл. от прибытия — пиглин 8 + 8 + 6). Увиденные пиглины/хоглины и блоки бастиона
    // копятся за вызов; руда — не дальше 40 бл. от места прибытия (дальше — дело поиска бастиона, а не ботинок).
    notice()
    const nearPortals = [...knownPortals, ...portalCellsNear(bot, 6)]
    // W148-P1: руда, найденная пробой разведки (ex.at), — увидена глазами бота, а не «память прибытия». Отходная
    // проба уходит от руды, и найденная руда >40 бл. от home0 раньше молча пропадала по bound прибытия (:286).
    // Теперь она в cand и копка идёт закрытым штреком (:354-376), а не стоп «золотой руды не видно и в памяти нет».
    const exFound = !!(out.explored && out.explored.found && out.explored.oreAt)
    const probeOre = exFound ? new Vec3(out.explored.oreAt.x, out.explored.oreAt.y, out.explored.oreAt.z) : null
    const visibleNowList = sight.visibleOf(bot, [oreId], 32, { max: 12 }).map(b => b.position)
    const visibleNowKeys = new Set(visibleNowList.map(q => `${q.x},${q.y},${q.z}`))
    const biomeHere = (() => {
      try {
        const b = bot.blockAt?.(bot.entity.position.floored())
        return String(b?.biome?.name || '')
      } catch { return '' }
    })()
    const avoidDeepMemDrop = !T.goldWorn(bot) && (/crimson_forest/.test(biomeHere) || bruteNear(seenFoes, bot.entity.position, 24))
    const cand = [...visibleNowList,
      ...E.nearest(bot, 'nether_gold_ore', { max: 16, maxDist: 40 }).map(r => new Vec3(r.x, r.y, r.z)),
      ...(probeOre ? [probeOre] : [])]
      .filter(q => !tried.has(q.x + ',' + q.y + ',' + q.z) && bot.blockAt(q)?.name === 'nether_gold_ore' && !bruteNear(BM.spots(bot), q, 12) && !bruteNear(posts, q, 10) &&
        !bruteNear(seenFoes, q, 10) && !bastionSeen.some(b => b.distanceTo(q) < 6) && !nearPortals.some(pc => pc.distanceTo(q) < 3) &&
        !(avoidDeepMemDrop && !visibleNowKeys.has(`${q.x},${q.y},${q.z}`) && Math.floor(bot.entity.position.y) - q.y > 8) &&
        (q.distanceTo(home0) <= (openAllowed ? 64 : 40) || (probeOre && q.equals(probeOre))))
      .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
    // ND_BAST2_OPEN_GOLD или nearBoots (>=18 самородков): руды не видно — до 1–2 коротких разведок ногами за рудой,
    // только пока стражи не видно/не слышно И не помним врагов прибытия в 24 бл. (W159: не вылазить из ne_burrow
    // голым на 0 самородках в crimson_forest к 4 пиглинам — w158 s3@110.5м!).
    const maxExplores = openGold ? 2 : 1
    const minExploreMs = openGold ? 60000 : 25000
    const arrivalFoesNear = bruteNear(seenFoes, bot.entity.position, 24)
    if (!cand.length && openAllowed && (out.explores || 0) < maxExplores && openSafe(bot) && !arrivalFoesNear && deadline - gameClock.now() > minExploreMs) {
      out.explores = (out.explores || 0) + 1
      const expSec = Math.min(60, Math.max(20, Math.round((deadline - gameClock.now() - craftReserveMs) / 1000)))
      const w = await watched(bot, ctl, sub => (require('./actions') as typeof import('./actions')).explore(session, sub, { block: 'nether_gold_ore', radius: 32, stepDistance: 24, timeoutSeconds: expSec }))
      const ex: any = w.result || {}
      out.explored = { found: !!ex.found, note: w.alarm || w.err || ex.note, at: ex.now, oreAt: ex.found ? (ex.at || null) : null }
      if (!inNether(bot)) { out.leftNether = true; out.stopped = 'покинул Ад'; break }
      if (w.alarm === 'в клетке портала') { await nudgeOutOfPortal(bot, ctl); continue }
      if (w.alarm) break
      continue
    }
    if (!cand.length) {
      if (arrivalFoesNear) decide('разведка руды отложена', { safe: false, arrivalFoes: seenFoes.length })
      out.stopped = arrivalFoesNear ? 'стража рядом на прибытии — открытый поиск руды без брони отменён' : 'золотой руды не видно и в памяти нет'
      break
    }
    const ore = cand[0]
    tried.add(`${ore.x},${ore.y},${ore.z}`)
    const before = nuggets()
    // ND_BAST2_OPEN_GOLD=1 или nearBoots (>=18 самородков): пиглинов, брутов и хоглинов не видно и не слышно — к руде ногами, как спидраннер.
    // W128/s28: даже выше лавового моря переход с Y65 к Y52 вывел под удар пиглина.
    // Если после одного допустимого спуска даже верх руды ниже досягаемости
    // reachBlock (4 от глаз), перепад проходим закрытым штреком.
    const down = Math.floor(bot.entity.position.y) - ore.y
    const drop = bot.pathfinder?.movements?.maxDropDown ?? 3
    const deep = down - drop + (bot.entity.eyeHeight ?? 1.62) - 1 > 4
    const safe = openAllowed && !deep && !(ore.y <= 40 && down > 1) && openSafe(bot)
    if (openAllowed && !safe) out.guarded = (out.guarded || 0) + 1
    if (safe) {
      const op = await openOre(session, ctl, bot, ore, deadline)
      const got = nuggets() - before
      if (got > 0) {
        out.ores += op.dug || 1
        // W188 (w187-l3 s2@57.6м): ломка nether_gold_ore злит всех пиглинов в ±16 на 600 тиков (30с)
        // независимо от golden_boots — запоминаем окно агра на теле бота.
        bot._ndGoldAngerUntil = gameClock.now() + 32000
      }
      out.open = (out.open || 0) + 1
      out.tried.push({ ore: { x: ore.x, y: ore.y, z: ore.z }, open: true, ok: op.ok, why: op.why, dug: op.dug, got })
      if (!inNether(bot)) { out.leftNether = true; out.stopped = 'покинул Ад'; break }
      if (!T.goldWorn(bot) && (bot.health ?? 20) <= 12) { out.stopped = `хп ${Math.round(bot.health ?? 0)} — сперва лечение`; break }
      if (op.why === 'в клетке портала') { await nudgeOutOfPortal(bot, ctl); continue }
      if (op.ok || got > 0 || ctl.aborted) continue
    }
    // Штрек по Аду целится в круг 3 бл. (последний кусок: допуск ≥ 3) — к руде вплотную добирает короткий закрытый план.
    // W167 (w166-l3-fullrun s3@35..37м): без золотой брони строго noBreach:true (не проламывать стену норы вниз в открытый crimson_forest к хоглинам!).
    const unarmoredNow = !T.goldWorn(bot)
    const tw = await portalWatch(bot, ctl, sub => tunnel.tunnelTo(session, sub, ore, { radius: 3, bonus: true, noBreach: unarmoredNow, avoidPiglins: unarmoredNow, deadline: Math.min(deadline, gameClock.now() + 90000) }).catch(e => ({ ok: false, why: e.message })), { unarmored: unarmoredNow })
    const tr: any = tw.result || { ok: false, why: tw.alarm || tw.err }
    out.legs++
    if (!inNether(bot) || tw.alarm === 'покинул Ад') {
      out.leftNether = true
      out.stopped = 'покинул Ад'
      out.tried.push({ ore: { x: ore.x, y: ore.y, z: ore.z }, ok: false, why: 'покинул Ад', got: nuggets() - before })
      break
    }
    if (unarmoredNow && (tw.alarm?.startsWith('удар без брони') || (bot.health ?? 20) <= 12)) {
      out.stopped = `хп ${Math.round(bot.health ?? 0)} — сперва лечение`
      out.tried.push({ ore: { x: ore.x, y: ore.y, z: ore.z }, ok: false, why: tw.alarm || out.stopped, got: nuggets() - before })
      break
    }
    if (tw.alarm === 'в клетке портала') {
      await nudgeOutOfPortal(bot, ctl)
      await stepAwayFromPortal(session, ctl, bot, deadline)
      out.tried.push({ ore: { x: ore.x, y: ore.y, z: ore.z }, ok: false, why: 'в клетке портала', got: nuggets() - before })
      continue
    }
    if (tr.ok) tr.dig = await digOre(session, ctl, bot, ore, tr.own, deadline)
    const got = nuggets() - before
    if (got > 0) {
      out.ores += tr.ores || 1
      bot._ndGoldAngerUntil = gameClock.now() + 32000
    }
    out.tried.push({ ore: { x: ore.x, y: ore.y, z: ore.z }, ok: tr.ok, why: tr.why, ores: tr.ores, dig: tr.dig, got })
    if (!inNether(bot)) { out.leftNether = true; out.stopped = 'покинул Ад'; break }
    if (out.legs >= 30) { out.stopped = 'много заходов'; break }
  }
  if (!out.leftNether && inNether(bot) && !T.goldWorn(bot) && nuggets() >= 36) out.armed = await T.armGold(session, ctl).catch(() => false)
  if (out.ores > 0) bot._ndGoldAngerUntil = Math.max(bot._ndGoldAngerUntil || 0, gameClock.now() + 32000)
  out.worn = T.goldWorn(bot)
  out.nuggets = nuggets()
  out.tried = out.tried.slice(-6)
  log('итог', out)
  // W147-fix2: маркер разведки в итоговом note — act печатает note в campaign.log (канал демона→кампания),
  // чтобы срабатывание/итог разведки был виден в логах прогона, а не только в console.log демона.
  const stoppedHasProbe = /^разведка руды/.test(String(out.stopped || ''))
  const probeNote = out.probes && !stoppedHasProbe
    ? `разведка руды: ${out.probes} проб${out.explored ? ` (${out.explored.found ? 'руда найдена' : 'не найдена'})` : ''}`
    : ''
  return { ...out, probeLog, note: out.worn ? `Золото на теле (${out.ores} руд, самородков ${out.nuggets})` : `Золотой брони нет: самородков ${out.nuggets}/36; ${[probeNote, out.stopped || 'время'].filter(Boolean).join('; ')}` }
}

// ND_BAST2_OPEN_GOLD: стражи золота на виду (пиглин, хоглин в 20; брут в 24 — сенсор пиглина 16 бл. + запас) или слышны ближе 8 за
// 10 с — открыто не копать. 32 «на виду» у бастиона −2642 закрывали открытую копку на весь заход (sr27-bast2-s1: 0 открытых подходов).
export const guardsNear = (seen: Array<{ name: string, seen?: boolean, dist?: number }>, heard: Array<{ who?: string, band?: string }>) =>
  seen.some(e => e.seen && HOSTILE.test(e.name) && (e.dist ?? 0) <= (e.name === 'piglin_brute' ? 24 : 20)) ||
  heard.some(h => HOSTILE.test(h.who || '') && /рядом|близко/.test(h.band || ''))
export function openSafe (bot) {
  try {
    return !guardsNear((require('./perception/eyes') as typeof import('./perception/eyes')).entities(bot, { radius: 32 }),
      (require('./perception/senses') as typeof import('./perception/senses')).heard(bot, { sinceMs: 10000 }))
  } catch { return false }
}

// Открытый ход под присмотром (подход к руде, разведка): стража показалась или ударили (стрела пиглина из-за угла: sr27-bast2-B
// слот 14, −2642 gA — подход шёл дальше под стрелами, 20 → 5 хп) — путь бросить; дальше штрек или конец ботинок.
async function watched (bot, ctl, run) {
  const hp0 = bot.health ?? 20
  let alarm = ''
  let timer = null
  const sub = Object.create(ctl, { aborted: { get: () => ctl.aborted || !!alarm } })
  const watch = () => {
    const hpNow = bot.health ?? 20
    if (!inNether(bot)) alarm = 'покинул Ад'
    else if (inPortalCell(bot)) alarm = 'в клетке портала'
    else if (!openSafe(bot)) alarm = 'стража на виду'
    else if (hpNow <= 12 || hpNow < hp0 - 1) alarm = 'удар на открытом'
    if (alarm) { try { bot.pathfinder.setGoal(null) } catch {} ; return }
    timer = gameClock.setTimeout(watch, 200)
  }
  watch()
  let result = null, err = ''
  try { result = await run(sub) } catch (e) { err = e.message } finally { if (timer) gameClock.clearTimeout(timer) }
  return { alarm, result, err }
}

// Ногами к руде (pathfinder до точки, откуда грань видна), затем видимую руду рядом (вскрытые соседи жилы тоже) — actions.mine с
// осторожной проверкой пиглинов. Подход прервала стража — штрек к следующей.
async function openOre (session, ctl, bot, ore, deadline) {
  const A: typeof import('./actions') = require('./actions')
  const b = bot.blockAt(ore)
  if (!b || b.name !== 'nether_gold_ore') return { ok: false, why: 'на месте руды ' + (b && b.name) }
  const w = await watched(bot, ctl, sub => A.reachBlock(bot, b, sub))
  if (w.alarm || w.err) return { ok: false, why: w.alarm || w.err }
  if (ctl.aborted || gameClock.now() > deadline) return { ok: false, why: 'прервано' }
  if (!openSafe(bot)) return { ok: false, why: 'стража на виду' }
  // W178 (w177-l3 s4@38.2м): A.mine раньше шла без watched() и могла добывать до 6 руд на открытом
  // пока пиглин бил голого бота до hp=4! Оборачиваем A.mine в watched() — обрываем мгновенно при пиглине или ударе.
  const wm = await watched(bot, ctl, sub => A.mine(session, sub, { block: 'nether_gold_ore', count: 6, radius: 6, avoidPiglinAggro: true }).catch(e => ({ error: e.message })))
  const r: any = wm.result || {}
  return { ok: !!r.dug, dug: r.dug || 0, why: wm.alarm || wm.err || r.error || r.stopped }
}

// Вплотную к руде (sealed.plan к соседней клетке, свои клетки штрека), сломать её через видимую грань: видимая руда — в стене у открытого,
// после неё в стене дыра 1×1 — подобрать самородки (выпадают в клетку руды) и сразу заложить дыру.
async function digOre (session, ctl, bot, ore, own0, deadline) {
  const SL: typeof import('./sealed') = require('./sealed')
  const { digSeenAll }: typeof import('./bastion/pen-trap') = require('./bastion/pen-trap')
  const { placeBlockAt }: typeof import('./build') = require('./build')
  const D: typeof import('./drops') = require('./drops')
  const view = SL.worldView(bot)
  const me = SL.bodyCells(bot)[0]
  const S: any = { own: new Set(own0 || []), exposed: true, dug: 0, moves: 0, fills: 0, ores: 0, bonusBlocks: 0, goldPassed: 0, plans: 0, fails: [], planMs: 0, walks: 0, noBonus: true, deadline }
  for (const v of SL.bodyCells(bot)) S.own.add(SL.keyV(v))
  const goal = SL.adjacentGoal(ore, view.cls)
  if (!goal(me.x, me.y, me.z)) {
    const box = { x0: Math.min(me.x, ore.x) - 5, x1: Math.max(me.x, ore.x) + 5, y0: Math.min(me.y, ore.y) - 4, y1: Math.max(me.y, ore.y) + 4, z0: Math.min(me.z, ore.z) - 5, z1: Math.max(me.z, ore.z) + 5 }
    // Видимая руда — у открытого: соседние с ней клетки касаются воздуха; вскрывать можно только вплотную к руде (±1), иначе пути нет
    // (n83-int2-s21: «к руде вплотную пути нет» ×12).
    const near = ck => { const [x, y, z] = ck.split(',').map(Number); return Math.abs(x - ore.x) <= 1 && Math.abs(y - ore.y) <= 1 && Math.abs(z - ore.z) <= 1 }
    const base = { cls: view.cls, dig: view.dig, own: S.own, starts: [{ x: me.x, y: me.y, z: me.z, g: 0 }], goal, h: SL.manhattan(ore), box, maxNodes: 20000, vup: SL.fillerCount(bot) >= 6 }
    let r = await SL.plan(base)
    if (!r.ok) { r = await SL.plan({ ...base, breachOk: near, breachCost: 6 }); if (r.ok) S.breachOk = (ck, nk) => near(ck) || near(nk) }
    if (!r.ok) return { ok: false, why: 'к руде вплотную пути нет' }
    const ex = await SL.execute(session, ctl, r.path, S)
    if (!ex.ok) return { ok: false, why: ex.why }
  }
  const b = bot.blockAt(ore)
  if (!b || b.name !== 'nether_gold_ore') return { ok: false, why: 'на месте руды ' + (b && b.name) }
  const dr = await digSeenAll(bot, [ore])
  if (dr !== 'ok') return { ok: false, why: 'руда не копается: ' + dr }
  await new Promise(r => gameClock.setTimeout(r, 400))
  await D.collect(bot, ctl, { radius: 2.5, timeoutMs: 1500, from: ore, match: (e, st) => st?.name === 'gold_nugget' }).catch(() => null)
  const plug = await placeBlockAt(bot, ore, { honest: true, timeoutMs: 1500 }).catch(e => ({ ok: false, reason: e.message }))
  return { ok: true, plug: !!plug?.ok }
}

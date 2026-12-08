'use strict'
// Заслон от ифрита (ND_BLZ2_WALL=1, поток blaze2 27.10). Ифрит стреляет и целится только при луче своего глаза к глазу цели
// (BlazeAttackGoal 1.21.11: Sensing.hasLineOfSight — ClipContext глаз → глаз), заряд — 60 тиков до первого шара (setCharged).
// Значит, за 3 с заряда достаточно одного-двух блоков у тела на этом луче: шаров не будет вовсе, а через 3 с без луча цель
// забыта (TargetGoal.unseenMemoryTicks 60) — заряд сброшен. Уклонение (ND_BLZ_REFLEX) — для шаров, уже летящих.
// Здесь — только геометрия: какие клетки поставить. Ставит blaze-melee (build.placeBlockAt honest — грань видна из глаз).
const EYE = 1.62
const solid = (b: any) => !!b && b.boundingBox === 'block'
const free = (b: any) => !!b && b.boundingBox === 'empty' && !/lava|fire|water/.test(b.name)

// Клетка задевает коробку тела 0.6×1.8 с ногами в pos (туда сервер блок не поставит).
function hitsBody (pos: any, c: any) {
  return c.x < pos.x + 0.3 && c.x + 1 > pos.x - 0.3 && c.z < pos.z + 0.3 && c.z + 1 > pos.z - 0.3 && c.y < pos.y + 1.8 && c.y + 1 > pos.y
}

// Клетки заслона тела (ноги в pos) от глаза ифрита `from`: первая пустая клетка луча глаз → глаз за коробкой тела (до 2.5 бл.),
// и подпорка под ней, если ставить не на что (пол под подпоркой — твёрдый). [] — не встаёт: луч упёрся в блок или жидкость,
// клетка над пустотой, ифрит ближе 1.5 бл. blockAt(Vec3) — как bot.blockAt; from, pos — Vec3.
export function screenCells (blockAt: (p: any) => any, pos: any, from: any): any[] {
  const eye = pos.offset(0, EYE, 0)
  const d = from.minus(eye), L = d.norm()
  if (L < 1.5) return []
  const u = d.scaled(1 / L)
  const tried = new Set<string>()
  for (let t = 0.2; t <= Math.min(2.5, L - 0.8); t += 0.05) {
    const c = eye.plus(u.scaled(t)).floored()
    if (hitsBody(pos, c)) continue
    const k = `${c.x},${c.y},${c.z}`
    if (tried.has(k)) continue
    tried.add(k)
    const b = blockAt(c)
    if (!free(b)) return []
    const below = c.offset(0, -1, 0)
    const sides = [below, c.offset(1, 0, 0), c.offset(-1, 0, 0), c.offset(0, 0, 1), c.offset(0, 0, -1), c.offset(0, 1, 0)]
    if (sides.some(q => !hitsBody(pos, q) && solid(blockAt(q)))) return [c]
    if (!hitsBody(pos, below) && free(blockAt(below)) && solid(blockAt(below.offset(0, -1, 0)))) return [below, c]
    // W22 (w21-l2-blaze s4 open:10/11): если ифрит висит выше глаз (+1.5..+3 бл.), луч проходит через c.y = feet+2 —
    // 2-блочная подпорка от пола [below2, below, c] закрывает луч вместо пустого возврата [].
    const below2 = c.offset(0, -2, 0)
    if (!hitsBody(pos, below) && !hitsBody(pos, below2) && free(blockAt(below)) && free(blockAt(below2)) && solid(blockAt(below2.offset(0, -1, 0)))) {
      return [below2, below, c]
    }
  }
  return []
}

// Перемычка на высоте y+2 против скелета-иссушителя (рост 2.4 бл., игрок 1.8 бл. свободно проходит и бьёт под ней):
// 1–2 пустые клетки на пути к врагу с твёрдой боковой/верхней опорой. [] — перемычка уже есть или нет опоры.
export function witherLintelCells (blockAt: (p: any) => any, pos: any, foePos: any): any[] {
  const dx = foePos.x - pos.x, dz = foePos.z - pos.z
  const dh = Math.hypot(dx, dz)
  if (dh < 1.2 || dh > 5.5 || Math.abs(foePos.y - pos.y) > 1.5) return []
  const ux = dx / dh, uz = dz / dh
  const [rx, rz] = Math.abs(ux) >= Math.abs(uz) ? [0, 1] : [1, 0]
  const feet = pos.floored()
  const tried = new Set<string>()
  for (let t = 0.8; t <= Math.min(2.6, dh - 0.5); t += 0.25) {
    const cx = Math.floor(pos.x + ux * t), cz = Math.floor(pos.z + uz * t)
    const k = `${cx},${cz}`
    if (tried.has(k)) continue
    tried.add(k)
    const c = feet.offset(cx - feet.x, 2, cz - feet.z)
    if (hitsBody(pos, c)) continue
    const b = blockAt(c)
    if (solid(b)) return [] // перемычка уже стоит
    if (!free(b)) continue
    const supports = [c.offset(1, 0, 0), c.offset(-1, 0, 0), c.offset(0, 0, 1), c.offset(0, 0, -1), c.offset(0, 1, 0)]
    if (!supports.some(q => !hitsBody(pos, q) && solid(blockAt(q)))) continue
    // Коридор шириной 2: закрыть обе клетки потолка y+2, первая даст опору второй.
    for (const [sx, sz] of [[rx, rz], [-rx, -rz]]) {
      const alt = c.offset(sx, 0, sz)
      if (!hitsBody(pos, alt) && free(blockAt(alt)) && solid(blockAt(alt.offset(sx, 0, sz)))) return [c, alt]
    }
    return [c]
  }
  return []
}

const SCREEN_FILLER = /^(cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|smooth_basalt|stone|dirt|nether_bricks|soul_soil|andesite|diorite|granite|tuff)$/

// W18-4: быстрый честный заслон от 1–2 ближайших/заряженных видимых ифритов (1–2 блока на луче глаз → глаз)
// перед копкой лечебной ямы, при отказе ямы на тонком мосту и при выходе «под землю от трона».
export async function placeBlazeScreen (bot: any, ctl: any, blazes: any[], opts: { maxTargets?: number, timeoutMs?: number, placeBlockAt?: any, seesMe?: (b: any, e: any) => boolean, blazeEye?: (e: any) => any, charged?: (e: any) => boolean, onPlaced?: (c: any) => void } = {}) {
  const res = { tries: 0, placed: 0, shut: 0, placedCells: [] as any[] }
  if (!bot?.entity?.position || !Array.isArray(blazes) || !blazes.length || ctl?.aborted) return res
  const fillers = (bot.inventory?.items?.() || []).filter((i: any) => SCREEN_FILLER.test(i.name)).reduce((n: number, i: any) => n + (i.count || 0), 0)
  if (fillers < 2) return res
  const placeBlockAt = opts.placeBlockAt || (require('../build') as typeof import('../build')).placeBlockAt
  const radar: any = !opts.seesMe || !opts.blazeEye ? require('./radar') : null
  const seesMe = opts.seesMe || radar.seesMe
  const blazeEye = opts.blazeEye || radar.blazeEye
  const me = bot.entity.position
  const maxTargets = Math.max(1, opts.maxTargets ?? 2)
  const timeoutMs = opts.timeoutMs ?? 550
  const targets = blazes
    .filter(e => e && e.position && e.isValid !== false && seesMe(bot, e))
    .sort((a, b) => ((opts.charged?.(b) ? 1 : 0) - (opts.charged?.(a) ? 1 : 0)) || a.position.distanceTo(me) - b.position.distanceTo(me))
    .slice(0, maxTargets)
  for (const shooter of targets) {
    if (ctl?.aborted) break
    const cells = screenCells(p => bot.blockAt(p), bot.entity.position, blazeEye(shooter))
    if (!cells.length) continue
    res.tries++
    for (const c of cells) {
      if (ctl?.aborted) break
      const r: any = await placeBlockAt(bot, c, { honest: true, timeoutMs, ctl }).catch((e: any) => ({ ok: false, reason: e?.message }))
      if (!r?.ok) break
      if (!r.already) {
        res.placed++
        res.placedCells.push(c)
        try { opts.onPlaced?.(c) } catch {}
      }
    }
    if (!seesMe(bot, shooter)) res.shut++
  }
  return res
}

'use strict'
import * as gameClock from './game-clock'
// Жемчуг как быстрое перемещение (2026-10-01, агент дракона). Общий модуль: «добраться до точки goal
// одним-тремя бросками вместо пешего пути/моста», если это быстрее с учётом цены в хп.
//
// Физика — сверено по байткоду paper-1.21.11.jar (javap: codex-lab/pearl/javap):
//   * EnderpearlItem.use → Projectile.spawnProjectileFromRotationDelayed(…, zRot 0, сила 1.5, неточность 1.0);
//     кулдаун предмета — 20 тиков;
//   * getMovementToShoot: dir.normalize() + triangle(0, 0.0172275 × неточность) по каждой оси, × 1.5 (без
//     повторной нормировки); shootFromRotation прибавляет getKnownMovement бросающего (вертикаль — только
//     если он не на земле) — это уже учитывает throw.js;
//   * ThrowableProjectile.tick: гравитация 0.03 → трение 0.99 (в воде 0.8) → луч по отрезку движения
//     (ClipContext COLLIDER — точка, не коробка 0.25) и сущности по пути → сдвиг;
//   * ThrownEnderpearl.onHit: перенос в oldPosition() — позицию жемчуга в начале тика удара, сброс падения,
//     урон 5.0 типа ender_pearl (теги 1.21.11: is_fall и bypasses_armor — броня не режет, «Защита» и
//     «Невесомость» режут), 5 % — эндермит;
//   * onHitEntity: entity.hurt(thrown, 0) — кристалл Энда от этого ВЗРЫВАЕТСЯ (любой урон не от дракона),
//     эндермен телепортируется, дракон — жемчуг переносит в воздух у его коробки. Поэтому путь держим
//     подальше от сущностей.
//
// Что делает модуль:
//   planHop(bot, goal, opts) — выбрать бросок: кандидаты посадки у линии на goal (твёрдый верх, 2 воздуха над
//     ним, не край пустоты, не вода/лава, не opts.avoid), угол — по баллистике throw.js, проверка траектории по
//     блокам мира (жемчуг не врезается раньше), разброс ±0.7 от предельного — посадка безопасна тоже;
//   worth(…) — стоит ли бросать: время пешком против броска + цена хп в секундах, порог хп, резерв жемчуга;
//   hopTo(bot, goal, opts) — до maxHops бросков через throw.throwAt (pick — пересчёт прицела на тике броска со
//     своим движением), проверка факта (куда перенесло, сколько хп), еда между бросками, у края — шаг от пустоты.
//   Крючок opts.onEdge(bot, info) — будущее «блок под ноги у края» (сейчас не используется по умолчанию).

const Vec3: typeof import('vec3').Vec3 = require('vec3')
import * as throwMod from './throw'

const K = throwMod.KINDS.ender_pearl
const DRAG = 0.99
const DEG = Math.PI / 180
const PEARL_DMG = 5
const SPREAD = 0.0172275
const EYE = 1.62 - 0.1
const BAD = /lava|fire|magma|cactus|campfire|sweet_berry|powder_snow|water|portal|bubble_column|cobweb|scaffolding|pointed_dripstone/
const AIRISH_BAD = /lava|water|fire|portal|cobweb|powder_snow|bubble_column/

function solidB (b) { return !!b && b.boundingBox === 'block' }
function airB (b) { return !!b && b.boundingBox === 'empty' && !AIRISH_BAD.test(b.name) }

// world(x, y, z) -> блок или null (чанк не прогружен)
function worldOf (bot, minBlockY = -Infinity, observed = false) {
  if (observed) {
    const { observedCollision } = require('./pvp/search') as typeof import('./pvp/search')
    const { worldOf: cached } = require('./edges/forecast') as typeof import('./edges/forecast')
    const raw = cached(bot)
    const read = p => p.y < minBlockY ? null : raw.getBlock(p)
    const blocks = bot._ndFastBlocks
    const shape = blocks?.def ? p => blocks.def(p.x, p.y, p.z) : read
    const sight = cached(observedCollision(bot, read, true))
    const world = (x, y, z) => y < minBlockY ? null : sight.getBlock(new Vec3(x, y, z))
    // Use the packet palette only to enumerate possible surfaces. A hidden roof must neither
    // become a landing nor exclude a lower ledge visible through the side of the column.
    const surfaces = new Map<string, number | null>()
    world.surfaceAt = (x, z, yTop, yBot) => {
      const key = [x, z, yTop, yBot].join(',')
      if (surfaces.has(key)) return surfaces.get(key)
      let air = 0
      let feet: number | null = null
      const p = new Vec3(x, yTop, z)
      for (; p.y >= Math.max(yBot, minBlockY); p.y--) {
        const b = shape(p)
        if (air >= 2 && solidB(b) && solidB(world(x, p.y, z)) && airB(world(x, p.y + 1, z)) && airB(world(x, p.y + 2, z))) {
          feet = p.y + 1
          break
        }
        air = airB(b) ? air + 1 : 0
      }
      surfaces.set(key, feet)
      return feet
    }
    return world
  }
  const cache = new Map()
  return (x, y, z) => {
    if (y < minBlockY) return null
    const k = x + ',' + y + ',' + z
    if (cache.has(k)) return cache.get(k)
    let b = null
    try { b = bot.blockAt(new Vec3(x, y, z)) } catch { b = null }
    cache.set(k, b)
    return b
  }
}

// Полёт жемчуга по тикам с лучом по блокам. Возвращает { tp, at, ticks, path } (tp — куда перенесёт),
// либо { void }, { unknown } (непрогруженный блок на пути), { water }.
function simulate (world, from, v0, { maxTicks = 240, minY = -64 }: any = {}) {
  let p = { x: from.x, y: from.y, z: from.z }
  let v = { x: v0.x, y: v0.y, z: v0.z }
  const path = [p]
  for (let t = 0; t < maxTicks; t++) {
    v = { x: v.x * DRAG, y: (v.y - K.g) * DRAG, z: v.z * DRAG }
    const len = Math.hypot(v.x, v.y, v.z)
    const n = Math.max(1, Math.ceil(len / 0.2))
    let lastKey = null
    for (let i = 1; i <= n; i++) {
      const f = i / n
      const q = { x: p.x + v.x * f, y: p.y + v.y * f, z: p.z + v.z * f }
      const cx = Math.floor(q.x); const cy = Math.floor(q.y); const cz = Math.floor(q.z)
      const key = cx + ',' + cy + ',' + cz
      if (key === lastKey) continue
      lastKey = key
      if (cy < minY) return { void: true, ticks: t + 1, path }
      const b = world(cx, cy, cz)
      if (!b) return { unknown: true, ticks: t + 1, at: q, path }
      if (/water|lava/.test(b.name)) return { water: true, ticks: t + 1, at: q, path }
      if (solidB(b)) return { tp: p, at: q, cell: { x: cx, y: cy, z: cz }, ticks: t + 1, path }
    }
    p = { x: p.x + v.x, y: p.y + v.y, z: p.z + v.z }
    path.push(p)
  }
  return { void: true, ticks: maxTicks, path }
}

// Колонка под точкой: первый твёрдый блок не глубже depth. -> y верха (ноги) или null.
function groundBelow (world, x, y, z, depth = 6) {
  const cx = Math.floor(x); const cz = Math.floor(z)
  const y0 = Math.floor(y)
  for (let k = 0; k <= depth; k++) {
    const b = world(cx, y0 - k, cz)
    if (!b) return null
    if (solidB(b)) return y0 - k + 1
  }
  return null
}

// Куда встанут ноги после переноса в tp и годится ли место. -> { ok, feet, fall, edge, why }
function settle (world, tp, { floorOk = null, avoid = null }: any = {}) {
  const cx = Math.floor(tp.x); const cz = Math.floor(tp.z)
  const y0 = Math.floor(tp.y)
  for (let dy = 0; dy <= 1; dy++) {
    const b = world(cx, y0 + dy, cz)
    if (!b) return { ok: false, why: 'не прогружено' }
    if (solidB(b) || AIRISH_BAD.test(b.name)) return { ok: false, why: `в блоке (${b.name})` }
  }
  let fy = null; let floor = null
  for (let k = 0; k <= 5; k++) {
    const b = world(cx, y0 - k, cz)
    if (!b) return { ok: false, why: 'не прогружено' }
    if (AIRISH_BAD.test(b.name) && !solidB(b)) return { ok: false, why: b.name }
    if (solidB(b)) { fy = y0 - k + 1; floor = b; break }
  }
  if (fy == null) return { ok: false, why: 'под ногами пусто' }
  if (BAD.test(floor.name)) return { ok: false, why: `пол ${floor.name}` }
  if (floorOk && !floorOk(floor)) return { ok: false, why: `пол ${floor.name} не годится` }
  const feet = new Vec3(cx + 0.5, fy, cz + 0.5)
  for (let dy = 0; dy <= 1; dy++) if (!airB(world(cx, fy + dy, cz))) return { ok: false, why: 'нет 2 воздуха' }
  if (avoid && (avoid(feet) || avoid(new Vec3(tp.x, fy, tp.z)))) return { ok: false, why: 'запретная зона' }
  // Край: соседи на 1 и 2 блока — есть ли под ними земля (не глубже 4 от ног).
  let edge = 0; let edge1 = 0
  for (const r of [1, 2]) {
    for (let a = 0; a < 8; a++) {
      const x = cx + Math.round(Math.cos(a * Math.PI / 4) * r)
      const z = cz + Math.round(Math.sin(a * Math.PI / 4) * r)
      const g = groundBelow(world, x + 0.5, fy + 1, z + 0.5, 5)
      if (g == null) { edge++; if (r === 1) edge1++ }
    }
  }
  return { ok: true, feet, floor: floor.name, fall: Math.max(0, tp.y - fy), edge, edge1 }
}

// Высота над точкой: верх твёрдого с 2 воздуха над ним (первый сверху). -> y ног или null.
function surfaceAt (world, x, z, yTop, yBot) {
  if (world.surfaceAt) return world.surfaceAt(x, z, yTop, yBot)
  let airRun = 0
  for (let y = yTop; y >= yBot; y--) {
    const b = world(x, y, z)
    if (!b) return null
    if (solidB(b)) return airRun >= 2 ? y + 1 : null
    airRun = airB(b) ? airRun + 1 : 0
  }
  return null
}

// Наклоны (рад), при которых жемчуг на горизонтали dx пройдёт высоту dy: низкая и высокая дуги.
// extra = { h, vy } — своё движение в пакете броска (вдоль линии на цель; вертикаль — только в воздухе).
function pitchesFor (dx, dy, extra = null) {
  const out = []
  const eh = extra ? extra.h || 0 : 0; const ev = extra ? extra.vy || 0 : 0
  const yAt = (p) => {
    const l = throwMod.launch(p, K)
    const f = throwMod.flight(l.vh + eh, l.vy + ev, dx, K)
    return f ? f.y : -Infinity
  }
  let prevP = -40 * DEG; let prevY = yAt(prevP)
  for (let d = -39; d <= 80; d += 1) {
    const p = d * DEG
    const y = yAt(p)
    if ((prevY < dy) !== (y < dy) && isFinite(prevY) && isFinite(y)) {
      let lo = prevP; let hi = p
      const up = y >= dy
      for (let i = 0; i < 25; i++) {
        const mid = (lo + hi) / 2
        if ((yAt(mid) >= dy) === up) hi = mid; else lo = mid
      }
      out.push(hi)
      if (out.length === 2) break
    } else if (!isFinite(prevY) && isFinite(y) && y >= dy) {
      out.push(p)
    }
    prevP = p; prevY = y
  }
  return out
}

// Наибольшая дальность по горизонтали при перепаде dy (кэш по целому dy). dy — от точки вылета; jump — бросок на
// тике отрыва: 'stand' (+0.42 к вертикали) или 'run' (ещё +RUN_H вдоль броска), точку вылета берёт throw.jumpLaunch.
const REACH = new Map()
function reach (dy, jump = null) {
  const k = Math.round(dy)
  const key = jump ? k + jump : k
  if (REACH.has(key)) return REACH.get(key)
  const eh = jump === 'run' ? throwMod.RUN_H : 0; const ev = jump ? throwMod.JUMP_VY : 0
  const ok = (dx) => {
    for (let d = -30; d <= 80; d += 1) {
      const l = throwMod.launch(d * DEG, K)
      const f = throwMod.flight(l.vh + eh, l.vy + ev, dx, K)
      if (f && f.y >= k) return true
    }
    return false
  }
  let lo = 0; let hi = 120
  for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid }
  REACH.set(key, lo)
  return lo
}

function velOf (yaw, pitch, extra = null) {
  const l = throwMod.launch(pitch, K)
  const v = { x: -Math.sin(yaw) * l.vh, y: l.vy, z: -Math.cos(yaw) * l.vh }
  if (extra) { v.x += extra.x; v.y += extra.y; v.z += extra.z }
  return v
}

// Скорость с отклонением разброса: dir + e (в долях от единичного), × 1.5 — как getMovementToShoot.
function spreadVel (yaw, pitch, ex, ey, ez, extra = null) {
  const l = throwMod.launch(pitch, K)
  const d = { x: -Math.sin(yaw) * l.vh / K.speed, y: l.vy / K.speed, z: -Math.cos(yaw) * l.vh / K.speed }
  return { x: (d.x + ex) * K.speed + (extra ? extra.x : 0), y: (d.y + ey) * K.speed + (extra ? extra.y : 0), z: (d.z + ez) * K.speed + (extra ? extra.z : 0) }
}

function scatterRisk (world, from, yaw, pitch, moved, { spread = 0.7, floorOk, avoid, edgeOk }: any, obstacles = null, arcs = null) {
  const a = SPREAD * spread, px = Math.cos(yaw), pz = -Math.sin(yaw)
  for (const [ex, ey, ez] of [[a * px, 0, a * pz], [-a * px, 0, -a * pz], [0, a, 0], [0, -a, 0]]) {
    const arc = simulate(world, from, spreadVel(yaw, pitch, ex, ey, ez, moved))
    if (!arc.tp) return arc.void ? 'разброс: пустота' : 'разброс: ?'
    if (obstacles?.length) {
      const hit = pathClear(arc, obstacles)
      if (hit) return 'разброс: на пути ' + hit.name
    }
    const landing = settle(world, arc.tp, { floorOk, avoid })
    if (!landing.ok) return 'разброс: ' + landing.why
    if (landing.edge1 && !edgeOk) return 'разброс: край'
    arcs?.push(arc)
  }
  return null
}

function segDist (a, b, q) {
  const vx = b.x - a.x; const vy = b.y - a.y; const vz = b.z - a.z
  const l2 = vx * vx + vy * vy + vz * vz
  let t = l2 > 1e-9 ? ((q.x - a.x) * vx + (q.y - a.y) * vy + (q.z - a.z) * vz) / l2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(a.x + vx * t - q.x, a.y + vy * t - q.y, a.z + vz * t - q.z)
}
function pathClear (flight, obstacles) {
  const path = flight.path
  for (const o of obstacles) {
    for (let i = 1; i < path.length; i++) if (segDist(path[i - 1], path[i], o.pos) < o.r) return o
    if (flight.at && segDist(path[path.length - 1], flight.at, o.pos) < o.r) return o
  }
  return null
}

// Препятствия-сущности: кристалл (взорвётся от удара), дракон (коробка 16 × 8), эндермен.
const pearlObstacles = new Map([['end_crystal', [1, 3]], ['ender_dragon', [2, 14]], ['enderman', [1.5, 1.6]]])
function obstaclesOf (bot, observed = false) {
  const out = []
  for (const e of Object.values<any>(bot.entities || {})) {
    if (!e || !e.position || e === bot.entity) continue
    const shape = pearlObstacles.get(e.name)
    if (!shape || observed && !(require('./pvp/last-seen') as typeof import('./pvp/last-seen')).seesPlayer(bot, e)) continue
    out.push({ pos: e.position.offset(0, shape[0], 0), r: shape[1], name: e.name })
  }
  return out
}

// Урон переноса с учётом «Защиты» и «Невесомости» на броне (тип ender_pearl: is_fall, bypasses_armor).
function pearlDamage (bot) {
  let epf = 0
  const slots = (bot.inventory && bot.inventory.slots) || []
  for (let s = 5; s <= 8; s++) {
    const it = slots[s]
    if (!it) continue
    const read: typeof import('./read') = require('./read')
    let legacy = []
    try { if (Array.isArray(it.enchants)) legacy = it.enchants } catch {}
    const level = name => read.enchLevel(bot, it, name) || legacy.find(e => e.name === name)?.lvl || 0
    epf += level('protection') + 3 * level('feather_falling')
  }
  epf = Math.min(20, epf)
  let dmg = PEARL_DMG * (1 - epf / 25)
  const effect = bot.registry?.effectsByName?.resistance || bot.registry?.effectsByName?.Resistance
  const res = effect && bot.entity?.effects?.[effect.id]
  if (res) dmg *= Math.max(0, 1 - 0.2 * ((res.amplifier || 0) + 1))
  return Math.round(dmg * 100) / 100
}

// Оценка пешего пути: по прямой, пустота по пути — мост (медленно), подъём.
function walkEstimate (world, from, to, { speed = 4.3, detour = 1.2, bridgeSec = 1.1, climbSec = 0.5 }: any = {}) {
  const dx = to.x - from.x; const dz = to.z - from.z
  const d = Math.hypot(dx, dz)
  let voids = 0
  const n = Math.ceil(d)
  for (let i = 1; i < n; i++) {
    const x = from.x + dx * i / n; const z = from.z + dz * i / n
    const top = surfaceAt(world, Math.floor(x), Math.floor(z), Math.max(from.y, to.y) + 12, Math.min(from.y, to.y) - 12)
    if (top == null) voids++
  }
  const climb = Math.max(0, to.y - from.y)
  const sec = (d - voids) / speed * detour + voids * bridgeSec + climb * climbSec
  return { sec: Math.round(sec * 10) / 10, dist: Math.round(d), voids }
}

// Время броска: прицел/смена предмета, полёт, приход в себя после переноса.
function hopSeconds (ticks) { return 0.4 + ticks / 20 + 0.4 }

// Стоит ли бросать. hpSec — сколько секунд стоит 1 хп (регенерация/риск), minGain — порог выигрыша.
function worth ({ walkSec, hopSec, restSec = 0, dmg, hp, hpMin = 12, hpSec = 1.5, minGain = 3, pearls = 0, reserve = 0 }: any) {
  if (pearls - reserve <= 0) return { go: false, why: `жемчуга ${pearls}, резерв ${reserve}` }
  if (hp - dmg < hpMin) return { go: false, why: `хп ${Math.round(hp * 10) / 10} − ${dmg} < ${hpMin}`, lowHp: true }
  const cost = hopSec + restSec + dmg * hpSec
  const gain = Math.round((walkSec - cost) * 10) / 10
  if (gain < minGain) return { go: false, why: `выигрыш ${gain} с < ${minGain}`, gain }
  return { go: true, gain }
}

// Выбор броска к goal из from (точка вылета = ноги + EYE). opts:
//   maxR, minR — дальность посадки; lateral — поперёк линии; arriveR — уже у цели;
//   floorOk(block), avoid(feet) — фильтры места; obstacles — сущности [{pos, r}]; spread — доля разброса;
//   jump — можно бросать в прыжке: 'stand' (на месте) или 'run' (ещё и с разбегом к посадке); с места, если
//   долетает, иначе прыжок на месте, иначе с разбега (throw.jumpRoom: пол, потолок, не край). plan.jump — как бросать.
function planHop (world, feet, goal, { maxR = null, minR = 6, lateral = [0, -2, 2, -4, 4, -7, 7, -10, 10], floorOk = null, avoid = null, obstacles = [], spread = 0.7, yTop = 30, yBot = 16, maxTries = 80, lookOk = null, jump = null, edgeOk = false, observed = false, finishRadius = null, orIntermediate = false }: any = {}) {
  maxR = maxR ?? (jump === 'run' ? 95 : 70)
  const stand = { from: { x: feet.x, y: feet.y + EYE, z: feet.z }, moved: null }
  const kinds = [null, ...(jump ? ['stand'] : []), ...(jump === 'run' ? ['run'] : [])]
  let standRoom
  const roomFor = (kind, dir) => kind === 'stand'
    ? (standRoom === undefined ? (standRoom = throwMod.jumpRoom(world, feet)) : standRoom)
    : throwMod.jumpRoom(world, feet, dir)
  const gx = goal.x - feet.x; const gz = goal.z - feet.z
  const gd = Math.hypot(gx, gz)
  if (gd < 1) return { plan: null, why: 'уже у цели' }
  const ux = gx / gd; const uz = gz / gd
  const cands = []
  const seen = new Set()
  const add = (x, z) => {
    const key = x + ',' + z
    if (seen.has(key)) return
    seen.add(key)
    const sy = surfaceAt(world, x, z, Math.floor(feet.y) + yTop, Math.floor(feet.y) - yBot)
    if (sy == null) return
    const rem = Math.hypot(goal.x - (x + 0.5), goal.z - (z + 0.5), observed ? goal.y - sy : 0)
    cands.push({ x, z, y: sy, rem })
  }
  for (let r = Math.min(maxR, gd + 3); r >= minR; r -= 1) {
    for (const lat of lateral) {
      const x = Math.floor(feet.x + ux * r - uz * lat)
      const z = Math.floor(feet.z + uz * r + ux * lat)
      add(x, z)
    }
  }
  // The two-block lane spacing can skip the one visible rim cell with safe scatter.
  if (observed) for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      const x = Math.floor(goal.x) + dx, z = Math.floor(goal.z) + dz
      const distance = Math.hypot(x + .5 - feet.x, z + .5 - feet.z)
      if (distance >= minR && distance <= maxR) add(x, z)
    }
  }
  cands.sort((a, b) => a.rem - b.rem)
  const why = {}
  const no = (k) => { why[k] = (why[k] || 0) + 1 }
  let tries = 0, intermediate = null
  for (const c of cands) {
    if (tries >= maxTries) break
    // Sorted by 3-D distance in observed terrain. Even the allowed aiming error no longer reaches the goal.
    if (intermediate && c.rem > finishRadius + Math.hypot(2.5, 2)) break
    const pre = settle(world, { x: c.x + 0.5, y: c.y + 0.3, z: c.z + 0.5 }, { floorOk, avoid })
    if (!pre.ok) { no(pre.why); continue }
    // edgeOk — узкое место у цели годится (арена 12.10: стрелок на гребне стены Колизея — посадка рядом всегда у края).
    if (pre.edge1 && !edgeOk) { no('край пустоты'); continue }
    // Откуда бросать: первый вариант (с места → прыжок → разбег), который долетает и где есть место для прыжка.
    const fx = c.x + 0.5 - feet.x; const fz = c.z + 0.5 - feet.z; const fd = Math.hypot(fx, fz) || 1
    const dir = { x: fx / fd, z: fz / fd }
    let L = null; let roomWhy = null
    for (const kind of kinds) {
      const J = kind ? throwMod.jumpLaunch(feet, kind, dir) : stand
      if (Math.hypot(c.x + 0.5 - J.from.x, c.z + 0.5 - J.from.z) > reach(c.y + 0.05 - J.from.y, kind) - 0.3) continue
      const why = kind ? roomFor(kind, dir) : null
      if (why) { roomWhy = why; continue }
      L = { kind, from: J.from, moved: J.moved }
      break
    }
    if (!L) { no(roomWhy ? 'прыжок: ' + roomWhy : 'не долетит'); continue }
    const from = L.from
    const extra = L.moved ? { h: Math.hypot(L.moved.x, L.moved.z), vy: L.moved.y } : null
    const tx = c.x + 0.5 - from.x; const tz = c.z + 0.5 - from.z
    const dx = Math.hypot(tx, tz)
    tries++
    const yaw = Math.atan2(-tx, -tz)
    const ps = pitchesFor(dx, c.y + 0.05 - from.y, extra)
    if (!ps.length) { no('не долетит'); continue }
    for (const pitch of ps) {
      if (lookOk && !lookOk(yaw, pitch)) { no('взгляд'); continue }
      const sim = simulate(world, from, velOf(yaw, pitch, L.moved))
      if (!sim.tp) { no(sim.void ? 'в пустоту' : sim.unknown ? 'не прогружено' : 'вода'); continue }
      const st = settle(world, sim.tp, { floorOk, avoid })
      if (!st.ok) { no('посадка: ' + st.why); continue }
      if (Math.hypot(st.feet.x - (c.x + 0.5), st.feet.z - (c.z + 0.5)) > 2.5 || Math.abs(st.feet.y - c.y) > 2) { no('врезается раньше'); continue }
      const near = finishRadius == null || st.feet.distanceTo(goal) <= finishRadius
      if (!near && (!orIntermediate || intermediate)) { no('посадка не у цели'); continue }
      if (st.edge1 && !edgeOk) { no('край пустоты'); continue }
      const hit = pathClear(sim, obstacles)
      if (hit) { no('на пути ' + hit.name); continue }
      // Разброс: ±spread от предельного отклонения по поперечной и вертикальной оси.
      const bad = scatterRisk(world, from, yaw, pitch, L.moved, { spread, floorOk, avoid, edgeOk }, observed ? obstacles : undefined)
      if (bad) { no(bad); continue }
      const result = {
        plan: {
          yaw, pitch, ticks: sim.ticks, cell: { x: c.x, y: c.y, z: c.z }, tp: sim.tp, feet: st.feet, fall: st.fall, edge: st.edge,
          aim: new Vec3(c.x + 0.5, c.y + 0.05, c.z + 0.5), rem: Math.hypot(goal.x - st.feet.x, goal.z - st.feet.z), arc: pitch === ps[0] ? 'low' : 'high',
          jump: L.kind, from
        },
        tries,
        why
      }
      if (near) return result
      intermediate = result.plan
    }
  }
  return { plan: intermediate, tries, why, cands: cands.length }
}

// Предпросмотр и исполнитель проверяют один радиус посадки и столько же кандидатов.
function planAscentHop (world, feet, goal, opts) {
  return planHop(world, feet, goal, { ...opts, maxTries: opts.maxTries ?? 40, finishRadius: (opts.arriveR ?? 4) + 1 })
}

// mustArrive — цель, куда пешком не дойти (крыша, венец: оценка «пешком» по прямой там врёт): годится только цепочка, что
// кончается в arriveR от цели (поток «тайники» 21.10: с одним жемчугом выбиралась посадка на рядах «а дальше пешком»).
function planRoute (world, feet, goal, opts: any = {}) {
  const { pearls = 0, reserve = 12, hp = 20, hpMin = 12, dmg = 5, hpSec = 1, maxHops = 4, speed = 4.3, mustArrive = false, arriveR = 4 } = opts
  const limit = Math.max(0, Math.min(4, Math.floor(maxHops), pearls - reserve, Math.floor((hp - hpMin) / Math.max(0.01, dmg))))
  const arrived = (p) => Math.hypot(goal.x - p.x, goal.y - p.y, goal.z - p.z) <= arriveR + 1
  let best: any = { plans: [], seconds: mustArrive ? Infinity : walkEstimate(world, feet, goal, { speed }).sec, damage: 0 }
  let frontier: any[] = [{ feet, plans: [], cost: 0 }]
  const seen = new Map()
  const ascent = opts.observed && mustArrive
  let firstSearch
  // ponytail: four-hop beam bounds geometry work; increase only with measured navigation failures.
  for (let depth = 0; depth < limit; depth++) {
    const next = []
    for (const node of frontier) {
      const alternatives = []
      const finalStep = depth + 1 === limit
      for (let branch = 0; branch < (ascent && finalStep ? 1 : 3); branch++) {
        const avoid = p => !!opts.avoid?.(p) || alternatives.some(past => past.distanceTo(p) < 4) || node.plans.some(plan => plan.feet.distanceTo(p) < 3)
        const result = ascent && branch === 0 && (depth === 0 || finalStep)
          ? planAscentHop(world, node.feet, goal, { ...opts, avoid, orIntermediate: !finalStep })
          : planHop(world, node.feet, goal, { ...opts, maxTries: 24, avoid })
        if (ascent && !firstSearch) firstSearch = result
        if (!result.plan) break
        const plan = result.plan
        alternatives.push(plan.feet)
        const cost = node.cost + hopSeconds(plan.ticks) + dmg * hpSec
        const key = `${plan.feet.x},${plan.feet.y},${plan.feet.z}`
        if ((seen.get(key) ?? Infinity) <= cost) continue
        seen.set(key, cost)
        const plans = [...node.plans, plan]
        const seconds = cost + walkEstimate(world, plan.feet, goal, { speed }).sec
        if (seconds < best.seconds && (!mustArrive || arrived(plan.feet))) {
          best = { plans, seconds, damage: plans.length * dmg }
          if (ascent && depth === 0) return best
        }
        next.push({ feet: plan.feet, plans, cost, seconds })
      }
    }
    frontier = next.sort((a, b) => a.seconds - b.seconds).slice(0, 3)
    if (!frontier.length) break
  }
  if (ascent && !best.plans.length) {
    best.diagnostic = firstSearch?.plan ? { why: { 'нет цепочки до цели': 1 } } :
      firstSearch ?? { why: { 'не хватает жемчуга или здоровья': 1 }, cands: 0 }
  }
  return best
}

const r1 = (x) => Math.round(x * 10) / 10
const xyz = (p) => p ? `${r1(p.x)},${r1(p.y)},${r1(p.z)}` : '?'
const countPearls = (bot) => bot.inventory.items().filter(i => i.name === 'ender_pearl').reduce((n, i) => n + i.count, 0)
const sleep = (ms) => new Promise<any>(resolve => gameClock.setTimeout(resolve, ms))

// Резерв жемчуга на очки (W132/8): жемчуг — сырьё очей Энда (EYES_TARGET на забег); при keepInv=false
// смерть обнуляет забег, поэтому бросок жемчуга ниже резерва — осознанная трата, а не фон.
// pearlReserve — запас, очки, недобор до EYES_TARGET и остаток после броска (afterThrow < 0 — съём резерва).
const EYES_TARGET = () => Math.max(1, Math.min(12, Number(process.env.ND_EYES_NEED) || 12))
function pearlReserve (bot) {
  const pearls = countPearls(bot)
  const eyes = (require('./items') as typeof import('./items')).countOf(bot, 'ender_eye')
  const need = Math.max(0, EYES_TARGET() - eyes)
  return { pearls, eyes, need, afterThrow: pearls - 1 - need }
}

// Видимый враг у точки посадки (мобы по имени, игроки — любые): перенос в клетку с врагом = урон/смерть
// (W132/8: бросок без проверки; телеметрия и решения flee/emergency/hop должны видеть, кто при landing).
const HOSTILE_NAMES = /^(zombie|skeleton|stray|bogged|creeper|piglin|piglin_brute|blaze|wither_skeleton|hoglin|ghast|drowned|elder_guardian|warden|vindicator|pillager|evoker|ravager|phantom|silverfish|enderman)$/
function mobAtLand (bot, tp, radius = 1.5) {
  if (!tp || !bot?.entities) return null
  let best = null
  for (const e of Object.values(bot.entities) as any[]) {
    if (!e || !e.position || e === bot.entity) continue
    if (e.type !== 'player' && !HOSTILE_NAMES.test(e.name || '')) continue
    const d = e.position.distanceTo(tp)
    if (d <= radius && (!best || d < best.d)) best = { name: e.username || e.name || 'mob', d, cell: e.position.floored() }
  }
  return best
}

async function waitTeleport (bot, from, ms, abortIf = null) {
  const t0 = gameClock.now()
  let forced = false
  const onForced = () => {
    const p = bot.entity && bot.entity.position
    if (p && p.distanceTo(from) > 0.8) forced = true
  }
  bot.on?.('forcedMove', onForced)
  try {
    while (gameClock.now() - t0 < ms && !(abortIf && abortIf())) {
      if (forced) return true
      await sleep(50)
      if (forced) return true
      const p = bot.entity && bot.entity.position
      if (p && p.distanceTo(from) > 2.5) return true
    }
    return forced
  } finally {
    bot.removeListener?.('forcedMove', onForced)
  }
}

// Еда/регенерация между бросками: доесть до сытости и подождать хп (не дольше maxMs).
async function recover (bot, want, maxMs = 5000, stopIf = null) {
  const t0 = gameClock.now()
  if ((bot.food ?? 20) < 20) {
    const food = bot.inventory.items().find(i => /cooked_|bread|baked_potato|golden_carrot|steak|apple$/.test(i.name) && !/golden_apple|enchanted/.test(i.name))
    if (food) {
      try { await bot.equip(food, 'hand'); await bot.consume() } catch {}
    }
  }
  while ((bot.health ?? 20) < want && gameClock.now() - t0 < maxMs && (bot.food ?? 20) >= 18 && !(stopIf && stopIf())) await sleep(250)
  return bot.health
}

// Шаг от пустоты после посадки у края: в сторону, где земля (крючок onEdge — блок под ноги, на будущее).
async function stepFromEdge (bot, world, opts: any = {}) {
  const p = bot.entity.position
  let vx = 0; let vz = 0; let voids = 0
  for (let a = 0; a < 8; a++) {
    const dx = Math.cos(a * Math.PI / 4); const dz = Math.sin(a * Math.PI / 4)
    const g = groundBelow(world, p.x + dx * 1.2, p.y + 0.5, p.z + dz * 1.2, 5)
    if (g == null) { vx -= dx; vz -= dz; voids++ }
  }
  if (!voids) return { moved: false }
  if (opts.onEdge) {
    try { const r = await opts.onEdge(bot, { voids }); if (r) return { moved: false, hook: r } } catch {}
  }
  const yaw = Math.atan2(-vx, -vz)
  try { await bot.look(yaw, 0, true) } catch {}
  bot.setControlState('sneak', true)
  bot.setControlState('forward', true)
  await sleep(450)
  bot.setControlState('forward', false)
  bot.setControlState('sneak', false)
  return { moved: true, voids }
}

// Быстрая проверка «бросок отсюда к goal стоит того?» (для ходьбы: остановиться и бросить). -> { go, why, plan }
function hopWorth (bot, goal, opts: any = {}) {
  const reserve = opts.reserve ?? 1
  const pearls = countPearls(bot)
  if (pearls - reserve <= 0) return { go: false, why: 'жемчуг' }
  const world = worldOf(bot)
  const me = bot.entity.position
  const ph = planHop(world, me, goal, { floorOk: opts.floorOk, avoid: opts.avoid, lookOk: opts.lookOk, obstacles: opts.obstacles || obstaclesOf(bot), maxTries: opts.maxTries ?? 12, jump: opts.jump })
  if (!ph.plan) return { go: false, why: 'нет броска' }
  const walk = walkEstimate(world, me, goal)
  const rest = walkEstimate(world, ph.plan.feet, goal)
  const w = worth({ walkSec: walk.sec, hopSec: hopSeconds(ph.plan.ticks), restSec: rest.sec, dmg: pearlDamage(bot), hp: bot.health, hpMin: opts.hpMin ?? 12, hpSec: opts.hpSec ?? 1.5, minGain: opts.minGain ?? 3, pearls, reserve })
  return { ...w, plan: ph.plan }
}

// До maxHops бросков к goal. opts: reserve, hpMin, hpSec, minGain, maxHops, arriveR, floorOk, avoid, obstacles
// (fn или массив), lookOk, log, abortIf(), onEdge, jump ('stand' | 'run' — бросок в прыжке, см. planHop). -> сводка { hops, pearls, hpLost, ms, misses, stops, log }
async function hopTo (bot, goal, opts: any = {}) {
  const log = opts.log || ((m) => console.log('[pearl] ' + m))
  const { reserve = 1, hpMin = 12, hpSec = 1.5, minGain = 3, maxHops = 3, arriveR = 4 } = opts
  const out: any = { hops: 0, pearls: 0, hpLost: 0, ms: 0, misses: 0, saved: 0, steps: [] }
  const t0 = gameClock.now()
  for (let k = 0; k < maxHops; k++) {
    if (opts.abortIf && opts.abortIf()) { out.stop = 'прервано'; break }
    const world = worldOf(bot, opts.minBlockY, opts.observed)
    const me = bot.entity.position.clone()
    const rem = Math.hypot(goal.x - me.x, goal.y - me.y, goal.z - me.z)
    if (rem <= arriveR + (opts.observed && opts.mustArrive ? 1 : 0)) { out.stop = 'у цели'; break }
    const pearls = countPearls(bot)
    if (pearls - reserve <= 0) { out.stop = `жемчуга ${pearls} (резерв ${reserve})`; break }
    const obstacles = typeof opts.obstacles === 'function' ? opts.obstacles() : (opts.obstacles || obstaclesOf(bot, opts.observed))
    const tPlan = gameClock.wall.now()
    const dmg = pearlDamage(bot)
    const route = planRoute(world, me, goal, { ...opts, obstacles, pearls, reserve, hp: bot.health, hpMin, dmg, hpSec, maxHops: maxHops - k })
    const ph = { plan: route.plans[0], why: 'no safe worthwhile chain', tries: route.plans.length }
    const planMs = gameClock.wall.now() - tPlan
    if (!ph.plan) {
      const one = route.diagnostic ?? planHop(world, me, goal, { ...opts, obstacles })
      out.stop = 'нет броска'; out.why = one.why
      log(`нет броска к ${xyz(goal)} (${Math.round(rem)} бл.): ${JSON.stringify(one.why)}, кандидатов ${one.cands ?? '?'} за ${planMs} мс`)
      break
    }
    const pl = ph.plan
    // opts.walkSec — время пешком, посчитанное зовущим по настоящему пути (hopgoto: A* pathfinder'а), только для
    // первого броска; без него — оценка по прямой (как было).
    const walk = k === 0 && Number.isFinite(opts.walkSec) ? { sec: opts.walkSec, voids: '—' } : walkEstimate(world, me, goal)
    const rest = { sec: route.seconds - hopSeconds(pl.ticks) - dmg * hpSec }
    let w = worth({ walkSec: walk.sec, hopSec: hopSeconds(pl.ticks), restSec: rest.sec, dmg, hp: bot.health, hpMin, hpSec, minGain, pearls, reserve })
    if (!w.go && w.lowHp) {
      const hp = await recover(bot, hpMin + dmg, opts.recoverMs ?? 5000, opts.abortIf)
      w = worth({ walkSec: walk.sec, hopSec: hopSeconds(pl.ticks), restSec: rest.sec, dmg, hp, hpMin, hpSec, minGain, pearls, reserve })
    }
    if (opts.abortIf?.()) { out.stop = 'прервано'; break }
    log(`бросок ${k + 1}: до цели ${Math.round(rem)} бл., пешком ~${walk.sec} с (пустоты ${walk.voids}); жемчугом ${r1(hopSeconds(pl.ticks))} с + остаток ${rest.sec} с + хп ${dmg}×${hpSec}; ` +
      `выигрыш ${w.gain ?? '-'} с; посадка ${xyz(pl.feet)} (${pl.arc}, ${pl.ticks} т, край ${pl.edge}${pl.jump ? ', прыжок ' + pl.jump : ''}), план ${planMs} мс, проб ${ph.tries}${w.go ? '' : ' — НЕТ: ' + w.why}`)
    if (!w.go) { out.stop = w.why; break }
    // W132/8: видимый враг в клетке посадки — перенос в него урон/смерть; не бросаем (иное решение — остановиться).
    const mob = mobAtLand(bot, pl.feet, 1.5)
    if (mob && mob.cell.equals(pl.feet.floored())) {
      log(`враг в клетке посадки (${mob.name}, ${r1(mob.d)} бл.) — бросок к ${xyz(pl.feet)} отменён`)
      out.stop = 'враг в посадке'
      break
    }
    // Бросок: прицел пересчитывается на тике броска (своё движение) и проверяется по блокам.
    try { for (const c of ['forward', 'back', 'left', 'right', 'sprint', 'jump', 'sneak']) bot.setControlState(c, false) } catch {}
    for (let i = 0; i < 10 && !opts.abortIf?.() && !(bot.entity.onGround && Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) < 0.01); i++) await sleep(50)
    if (opts.abortIf?.()) { out.stop = 'прервано'; break }
    const pearl = bot.inventory.items().find(i => i.name === 'ender_pearl')
    const hp0 = bot.health
    const from0 = bot.entity.position.clone()
    let picked = null
    const releaseArcs = []
    let aimed = null, terrainChanged = false
    const dirty = () => { terrainChanged = true }
    const terrainEvents = opts.observed ? ['blockUpdate', 'chunkColumnUnload'] : []
    for (const event of terrainEvents) bot.on?.(event, dirty)
    const validate = (ctx, yaw, pitch) => {
      const extra = { x: ctx.moved.x, y: ctx.airborne ? ctx.moved.y : 0, z: ctx.moved.z }
      const launchWorld = opts.avoid || opts.observed ? worldOf(bot, opts.minBlockY, opts.observed) : world
      const sim = simulate(launchWorld, ctx.from, velOf(yaw, pitch, extra))
      const st = sim.tp ? settle(launchWorld, sim.tp, { floorOk: opts.floorOk, avoid: opts.avoid }) : null
      if (!st?.ok || (st.edge1 && !opts.edgeOk) || Math.hypot(st.feet.x - pl.feet.x, st.feet.z - pl.feet.z) > 2.5 ||
          opts.mustArrive && pl.feet.distanceTo(goal) <= arriveR + 1 && st.feet.distanceTo(goal) > arriveR + 1) return false
      if (opts.observed) { releaseArcs.length = 0; releaseArcs.push(sim) }
      if ((opts.avoid || opts.observed) && scatterRisk(launchWorld, ctx.from, yaw, pitch, extra, opts, undefined, opts.observed ? releaseArcs : null)) return false
      if (opts.lookOk && !opts.lookOk(yaw, pitch)) return false
      picked = { tp: sim.tp, feet: st.feet, ticks: sim.ticks }
      return true
    }
    const r = await throwMod.throwAt(bot, null, {
      item: pearl,
      who: 'pearl-hop/hopTo', skill: 'pearl-hop',
      onAim: () => {
        if (opts.abortIf?.()) return false
        if (!opts.observed) return true
        if (!aimed) return false
        const current = throwMod.pearlReleaseFrame(bot, aimed)
        if (!current) return false
        const shifted = current.from.distanceTo(aimed.from) >= 1e-7 || current.airborne !== aimed.airborne ||
          current.moved.x !== aimed.moved.x || current.moved.y !== aimed.moved.y || current.moved.z !== aimed.moved.z
        if ((terrainChanged || shifted || !bot.on) && !validate(current, aimed.yaw, aimed.pitch)) return false
        const visible = obstaclesOf(bot, true)
        return !visible.length || releaseArcs.every(arc => !pathClear(arc, visible))
      },
      // Прыжок по плану: на месте или с разбегом к посадке; бросок — на тике отрыва (throw.jumpChoice).
      jump: !!pl.jump, sprint: pl.jump === 'run', runYaw: pl.yaw,
      // Прицел — на тике броска из точной точки вылета, та же дуга, что в плане; своё движение — в скорость.
      pick: (ctx) => {
        if (opts.abortIf?.()) return null
        const tx = pl.aim.x - ctx.from.x; const tz = pl.aim.z - ctx.from.z
        const yaw = Math.atan2(-tx, -tz)
        const extra = { x: ctx.moved.x, y: ctx.airborne ? ctx.moved.y : 0, z: ctx.moved.z }
        const td = Math.hypot(tx, tz) || 1
        const ps = pitchesFor(td, pl.aim.y - ctx.from.y, { h: (extra.x * tx + extra.z * tz) / td, vy: extra.y })
        const pitch = pl.arc === 'high' ? ps[1] : ps[0]
        if (pitch == null) return null
        if (!validate(ctx, yaw, pitch)) return null
        aimed = { ...ctx, yaw, pitch }; terrainChanged = false
        return { yaw, pitch, ticks: picked.ticks, at: pl.aim }
      }
    }).catch(e => ({ thrown: false, why: e.message })).finally(() => {
      for (const event of terrainEvents) bot.removeListener?.(event, dirty)
    })
    if (!r || !r.thrown) { out.stop = `не бросил: ${r && r.why}`; log(out.stop); break }
    out.pearls++
    const ticks = (picked && picked.ticks) || pl.ticks
    const moved = await waitTeleport(bot, from0, ticks * 50 + 2500, opts.abortIf)
    if (!moved && opts.abortIf?.()) { out.stop = 'прервано'; break }
    if (!opts.abortIf?.()) await sleep(350)
    const p1 = bot.entity.position.clone()
    const lost = Math.max(0, r1(hp0 - bot.health))
    const want = (picked && picked.feet) || pl.feet
    const err = Math.hypot(p1.x - want.x, p1.z - want.z)
    const world2 = worldOf(bot, opts.minBlockY, opts.observed)
    const ground = groundBelow(world2, p1.x, p1.y + 0.1, p1.z, 40)
    const step = { k: k + 1, from: xyz(from0), want: xyz(want), got: xyz(p1), err: r1(err), dy: r1(p1.y - want.y), hp: `${r1(hp0)}→${r1(bot.health)}`, lost, ticks, moved }
    out.steps.push(step)
    out.hpLost = r1(out.hpLost + lost)
    if (!moved) { out.misses++; out.stop = 'не перенесло'; log(`бросок ${k + 1}: не перенесло (жемчуг в ${xyz(want)}?)`); break }
    out.hops++
    out.launchAt = { x: from0.x, y: from0.y, z: from0.z }
    out.saved = r1(out.saved + (w.gain || 0))
    const miss = err > 4 || ground == null
    log(`бросок ${k + 1}: перенесло в ${xyz(p1)} (план ${xyz(want)}, ошибка ${r1(err)} бл.), хп ${step.hp} (−${lost})${miss ? ' — ПРОМАХ' : ''}`)
    if (miss) { out.misses++; if (ground == null) { out.stop = 'в пустоту'; break } }
    if (opts.abortIf?.()) { out.stop = 'прервано'; break }
    const sf = await stepFromEdge(bot, world2, opts)
    if (sf.moved) log(`у края (пустота с ${sf.voids} сторон) — шаг от пустоты`)
  }
  out.ms = gameClock.now() - t0
  return out
}

export { recover, hopWorth, worldOf, reach, simulate, settle, surfaceAt, groundBelow, pitchesFor, planHop, planAscentHop, planRoute, worth, walkEstimate, hopSeconds, pearlDamage, obstaclesOf, hopTo, stepFromEdge, waitTeleport, velOf, PEARL_DMG, SPREAD, EYE, pearlReserve, mobAtLand, EYES_TARGET }

'use strict'
import * as gameClock from '../game-clock'
import { xyz } from '../movement'
import * as worlds from '../worlds'
import { PLACE, DIRS, WORDS, log, BASTION_KEYS_ALL, bastionSpentNear, highLook, placeOf, openDirections, rayClear } from './look'
import { legTo, keepBlocks, goldOnTheWay, woodOnTheWay, stoneOnTheWay, climbWalk, needsBurnBail } from './legs'

// ND_BLZ_OPEN_LEGS=1 (blz 21.10): отрезок луча — по открытому, а не прямо сквозь толщу. Поиск крепости съедал 600–900 взмахов за 10–25
// мин (pathfinder в сплошном незераке — 2.5 копки на блок хода: 580 сбросов пути «block_updated» в bzP2-s18-1), а спидраннер идёт пещерами
// и по берегам. Лучи от глаз в ±0/30/60° от направления прямой и на 0/±15° по высоте: самый длинный чистый (с весом cos отклонения), от 8 бл.
// — цель отрезка (до 20 бл. по нему); короче 8 везде — прямо, как прежде. Прогресс прямой — по проекции на её ось.
function openLeg (bot, dx, dz, reach = 32) {
  const Vec3: typeof import('vec3').Vec3 = require('vec3')
  const eye = (require('../pick') as typeof import('../pick')).eyeOf(bot)
  const base = Math.atan2(dz, dx)
  let best = null
  for (const off of [0, -30, 30, -60, 60]) for (const pitch of [0, -15, 15]) {
    const a = base + off * Math.PI / 180, p = pitch * Math.PI / 180
    const dir = new Vec3(Math.cos(a) * Math.cos(p), Math.sin(p), Math.sin(a) * Math.cos(p))
    const d = rayClear(bot, eye, dir, reach)
    const score = d * Math.cos(off * Math.PI / 180) - Math.abs(pitch) * 0.1
    if (!best || score > best.score) best = { score, d, off, pitch, dir }
  }
  if (!best || best.d < 8) return null
  const L = Math.min(best.d - 1.5, 20)
  return { x: Math.round(eye.x + best.dir.x * L), z: Math.round(eye.z + best.dir.z * L), clear: Math.round(best.d), off: best.off, pitch: best.pitch }
}

// Прямая по направлению отрезками по 16 блоков, взгляд после каждого, пока
// кирпич не увиден или не кончились maxWalk/время. start и along — откуда
// считать отрезки. stopWhen(v) — когда взгляд кончает прямую (по умолчанию — кирпич крепости или бастион).
async function walkLine (session, ctl, { start, dirName, along = 0, maxWalk, deadline, glance, legs, onStep = null, stopWhen = null, resume = null, onProgress = null, pie = null, blindMax = 2, deltasOk = false, openLegs = false, attempts }: any) {
  const bot = session.bot
  const [dx, dz] = DIRS[dirName]
  const nav = process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg' && worlds.worldOf(bot) === 'the_nether'
  along = resume?.along ?? along
  let side = resume?.side ?? 0
  let fails = resume?.fails ?? 0
  const detour = () => {
    if (Math.abs(side) >= 24 || ++fails > 6) return false
    // Прямо не прошёл (лавовое озеро, обрыв) — то же расстояние, но вбок.
    side = side <= 0 ? -side + 8 : -side
    return true
  }
  let v: any = { seen: 0 }
  let stopped = null
  let blocked = false
  let blindLegs = resume?.blind ?? 0
  while (!ctl.aborted && gameClock.now() < deadline && along < maxWalk) {
    if ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot)) {
      stopped = `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю разведку`
      break
    }
    // У Nav радиус подхода три блока. Последний отрезок ограничиваем
    // остатком прямой, чтобы не перелетать цель и затем идти назад.
    const step = nav ? Math.min(16, maxWalk - along + 3) : 16
    // Цель — впереди по направлению, со сдвигом вбок, если прямо не пройти.
    let tx = Math.round(start.x + dx * (along + step) + (dz !== 0 ? side : 0))
    let tz = Math.round(start.z + dz * (along + step) + (dx !== 0 ? side : 0))
    const open = openLegs && !side ? openLeg(bot, dx, dz) : null
    const me0 = bot.entity.position.clone()
    if (open) { tx = open.x; tz = open.z }
    await keepBlocks(session, ctl)
    const biomeHere = () => { try { return String((require('../perception') as typeof import('../perception')).biomeName(bot, bot.entity.position.floored()) || '') } catch { return '' } }
    const inDelta0 = bot._ndAvoidDeltas ? /basalt_deltas/.test(biomeHere()) : false
    // У разных полос и колец часто один и тот же первый отрезок.
    // Запоминаем только поиск без единого шага, изменения стены или
    // расхода. Другая опора или новое снаряжение дают новую попытку.
    const attempt = nav && attempts && [Math.floor(me0.x), Math.round(me0.y), Math.floor(me0.z), tx, tz,
      ...((bot.inventory?.items?.() ?? []).map(i => [i.name, i.count, i.durabilityUsed]))].join(':')
    if (attempt && attempts.has(attempt)) {
      if (detour()) continue
      stopped = 'с этой опоры все подходы уже проверены'
      blocked = true
      break
    }
    const w = await legTo(session, ctl, tx, tz, deadline, { onOpen: glance, stop: stopWhen || (x => !!(x && (x.seen || x.bastion))) })
    legs.push({ to: { x: tx, z: tz }, ...(open ? { open: { clear: open.clear, off: open.off, pitch: open.pitch } } : {}), ok: w.ok, down: w.down, bored: w.bored, covered: w.covered, fought: w.fought, error: w.ok ? undefined : w.error, from: xyz(me0) })
    if (attempt) {
      if (w.via === 'nav' && !w.moved && !w.bored && !w.stepsCompleted && !w.fought && !w.interrupted &&
          ['search_timeout', 'max_nodes', 'max_replans', 'unreachable', 'stuck'].includes(w.error)) attempts.add(attempt)
      else attempts.clear()
    }
    if (w.burnAbort || ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot))) {
      stopped = w.error || `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю разведку`
      break
    }
    const movingNav = nav && w.via === 'nav'
    if (ctl.aborted || (movingNav && w.interrupted && !w.fought)) {
      // Прерывание могло прийти уже на подходе к цели. Сохраняем реальное
      // продвижение вдоль прямой, не засчитывая попытку обхода как неудачную.
      const at = bot.entity.position
      const projected = Math.floor((at.x - start.x) * dx + (at.z - start.z) * dz)
      const lateral = dx ? Math.abs(at.z - tz) : Math.abs(at.x - tx)
      if (resume && projected > along && lateral <= 8) {
        along = Math.min(along + step, projected)
        resume.along = along
        onProgress?.()
      }
      stopped = 'прервано'
      break
    }
    if (movingNav && w.observed) { v = w.view; break }
    // Поиск бастиона: базальтовые дельты (биом под ногами, F3) — бастионов там не бывает (bastion_remnant: все биомы Ада, кроме
    // дельт), а магмовые кубы и гасты в базальте убивали (b0-7-1 14.10: хп 20 → 1 за 2 с) — направление закрыто. Только вход в
    // дельты: из дельт, где уже стоим, отрезки выводят (b6-6-1 14.10: стоял в дельтах — каждый вызов «не иду» за 0 с).
    // ND_NE_DELTA_PASS=1 (blz 21.10, координатор: 5730 — бастион TREASURE в 66 бл. к Ю от портала за дельтами, поиск ни разу не пошёл
    // на юг): бастиона нет в самих дельтах, но он бывает за ними — одно пересечение дельт за вызов при хп ≥ 16 (кубы теперь видны,
    // ND_SLIME_SIZE), дальше по-старому.
    const deltaPass = process.env.ND_NE_DELTA_PASS === '1' && (bot.health ?? 0) >= 16 && (bot._ndDeltaPasses || 0) < 1
    if (bot._ndAvoidDeltas && !inDelta0 && !deltasOk && process.env.ND_NE_DELTAS !== '0' && deltaPass && /basalt_deltas/.test(biomeHere())) {
      bot._ndDeltaPasses = (bot._ndDeltaPasses || 0) + 1
      log('дельты: прохожу один раз — бастион бывает за ними', { dir: dirName, at: xyz(bot.entity.position), hp: Math.round(bot.health ?? 0) })
    } else if (bot._ndAvoidDeltas && !inDelta0 && !deltasOk && process.env.ND_NE_DELTAS !== '0') {
      if (/basalt_deltas/.test(biomeHere())) {
        ;(bot._ndDeltaSeen ||= []).push(xyz(bot.entity.position))
        stopped = `на ${WORDS[dirName]} базальтовые дельты — колонны над лавой и магмовые кубы (бастиона там не бывает), не иду`
        blocked = true
        if (resume) Object.assign(resume, { along, side, fails, blocked })
        break
      }
    }
    await goldOnTheWay(session, ctl)
    if (ctl.aborted) { stopped = 'прервано'; break }
    await woodOnTheWay(session, ctl)
    await stoneOnTheWay(session, ctl)
    const at = bot.entity.position
    const projected = Math.floor((Math.floor(at.x) - start.x) * dx + (Math.floor(at.z) - start.z) * dz)
    if (w.fought) {
      // Отбился — тот же отрезок заново; не отбился и хп мало — стоп.
      if ((bot.health ?? 0) < 8) { stopped = w.error + `, хп ${Math.round(bot.health ?? 0)} — дальше не иду`; break }
    } else if (movingNav ? (w.ok || w.advanced) && projected > along :
        w.ok || (open || w.advanced) && ((at.x - me0.x) * dx + (at.z - me0.z) * dz) >= 4) {
      // По открытому отрезку — вдоль оси засчитано столько, сколько тело реально продвинулось по ней.
      along = movingNav ? projected : open || w.advanced ? Math.max(along, Math.round((at.x - start.x) * dx + (at.z - start.z) * dz)) : along + step
      side = 0
      if (onStep) onStep(along)
    } else if (!detour()) {
      stopped = `на ${WORDS[dirName]} дороги нет ни прямо, ни в стороны на 24 блока: ${w.error}`
      blocked = true
    }
    // ND_BLZ_BLIND_LEGS=1 (blz 21.10): отрезок кончился в толще (из 8 лучей обзора дальше 6 бл. — меньше трёх: свой штрек назад — один)
    // — из штрека не видно ничего, а кирки уходят: два таких подряд — прямая закрыта, обход берёт следующую точку (bzC1-s17-2: 8 отрезков
    // штреком на север от портала, 455 незерака, «кирпича не видно» — кирка съедена за 5 мин, крепость была на юге).
    if ((process.env.ND_BLZ_BLIND_LEGS === '1' || (process.env.ND_BLZ_BLIND_LEGS !== '0' && (w.covered || (movingNav && w.bored)))) && !blocked) {
      const enclosed = openDirections(bot).filter(o => o.clear >= 6).length < 3
      blindLegs = enclosed ? blindLegs + 1 : 0
      if (resume) resume.blind = blindLegs
      if (blindLegs >= blindMax) { stopped = `на ${WORDS[dirName]} ${blindMax} отрезка в толще — из штрека не видно, не копаю вслепую`; blocked = true }
    }
    if (resume) { Object.assign(resume, { along, side, fails, blocked }); onProgress?.() }
    if (blocked) break
    // Из устья закрытого штрека уже видно постройку — это и есть взгляд отрезка (из замкнутого штрека потом не видно ничего).
    v = w.view && (stopWhen ? stopWhen(w.view) : (w.view.seen || w.view.bastion)) ? w.view : await glance()
    if (pie && !(stopWhen ? stopWhen(v) : (v.seen || v.bastion))) v = (await pieLead(session, ctl, { type: pie, deadline, glance, legs, hit: stopWhen || (x => !!(x && (x.seen || x.bastion))) })) || v
    if (stopWhen ? stopWhen(v) : (v.seen || v.bastion)) break
  }
  if (!v.seen && !stopped) stopped = ctl.aborted ? 'прервано' : (along >= maxWalk ? `прошёл ${along} блоков на ${WORDS[dirName]} — кирпича не видно` : 'время вышло')
  return { v, along, stopped, blocked }
}

// «Пирог» F3 (AGENTS.md: есть ли рядом в прорисованных чанках сундуки или спавнер — без клетки, место ищется ходом): из закрытого
// штрека постройку не видно, а пирог её чует — у бастиона сундуков много (chest ≥ 2: у руин портала один), у крепости спавнер.
// Пеленг дуги — отрезок 20 бл. к нему (legTo, устья — взгляд), снова пеленг, до 5 раз или до находки (hit).
async function pieLead (session, ctl, { type, deadline, glance, legs, hit }) {
  const S: typeof import('../perception/senses') = require('../perception/senses')
  const bot = session.bot
  let v = null
  // A1: only counts and bearings from loaded chunks; no spawner coordinates.
  // «Пирог» видит спавнер только в дальности отрисовки блок-сущностей клиента (BlockEntityRenderer.getViewDistance = 64, у спавнера
  // своей нет) — 64, а не 128 (дальность прогрузки чанков фермы): дальше пирог спавнера не показывает.
  const range = 64
  for (let k = 0; k < 5 && !ctl.aborted && gameClock.now() < deadline; k++) {
    if ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot)) break
    const p = S.pie(bot, { range })
    const n = (p && p.byType && p.byType[type]) || 0
    if (n < (type === 'chest' ? 2 : 1)) break
    if (type === 'spawner' && process.env.ND_BLZ_PIE_FIRST === '1') {
      await keepBlocks(session, ctl)
      if (ctl.aborted || gameClock.now() >= deadline) break
    }
    // Сундуки уже выработанного бастиона рядом — не постройка для поиска (gb1-5-1: «пирог» 11 сундуков повёл обратно в тот же
    // бастион, к бруту).
    if (type === 'chest' && bastionSpentNear(session, bot.entity.position)) break
    if (type === 'chest' && n >= 4 && process.env.ND_BASTION_PIE_SEEK === '1') {
      // legTo can report partial progress; take short legs until the actual baseline/approach is reached.
      const move = async (x, z, until) => {
        while (!ctl.aborted && gameClock.now() < until && !hit(v)) {
          if ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot)) {
            return { ok: false, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю пирог` }
          }
          const p = bot.entity.position
          const d = Math.hypot(x - p.x, z - p.z)
          if (d <= 3) return { ok: true }
          const k = Math.min(16, d) / d
          const tx = Math.round(p.x + (x - p.x) * k), tz = Math.round(p.z + (z - p.z) * k)
          const w = await legTo(session, ctl, tx, tz, until, { onOpen: glance, stop: hit })
          legs.push({ to: { x: tx, z: tz }, at: xyz(bot.entity.position), pieSeek: true, ok: !!w.ok, covered: w.covered, error: w.error })
          if (w.view && hit(w.view)) { v = w.view; return { ok: true } }
          if (ctl.aborted || gameClock.now() >= until) return { ok: false, error: ctl.aborted ? 'прервано' : 'время вышло' }
          v = await glance()
          if (hit(v)) return { ok: true }
          if ((!w.ok && !(w.via === 'nav' && w.advanced)) || d - Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z) < 1) return { ok: false, error: w.error || 'пирог: нет продвижения' }
        }
        return { ok: hit(v), error: ctl.aborted ? 'прервано' : 'время вышло' }
      }
      const r = await S.pieSeek(session, ctl, { type, base: 24, near: 24, timeoutSeconds: 120, until: deadline, move, stop: () => hit(v) })
      log('пирог: две точки', { n, ...r, at: xyz(bot.entity.position) })
      if (!ctl.aborted && gameClock.now() < deadline && !hit(v)) {
        v = await glance()
        // Estimate is only a cue; only a visible bastion ends the search. Keep existing tower safety checks.
        if (!ctl.aborted && gameClock.now() < deadline && !hit(v) && r.found && r.dist <= 27) {
          const h = await highLook(session, ctl, glance, { up: 12 })
          log('пирог: взгляд с вышки', { ...h, v: undefined })
          if (h.v) v = h.v
        }
      }
      return v
    }
    const arc = S.pieArcs(bot, type, { range, fov: 30 })[0]
    if (!arc || arc.center === null) break
    const d = S.vecOf(arc.center)
    const me = bot.entity.position
    const w = await legTo(session, ctl, Math.round(me.x + d.x * 20), Math.round(me.z + d.z * 20), deadline, { onOpen: glance, stop: hit })
    legs.push({ ok: !!w.ok, at: xyz(bot.entity.position), pie: { type, n, yaw: arc.center }, covered: w.covered, error: w.ok ? undefined : w.error })
    log('пирог: к постройке', { type, n, yaw: arc.center, ok: !!w.ok, at: xyz(bot.entity.position) })
    v = w.view && hit(w.view) ? w.view : await glance()
    if (hit(v) || (!w.ok && !(w.via === 'nav' && w.advanced))) break
  }
  return v
}

// Поиск по регионам nether_complexes (байткод paper-1.21.11,
// RandomSpreadStructurePlacement.getPotentialStructureChunk): стартовый чанк
// постройки = floorDiv(чанк, 27)·27 + nextInt(27 − 4), то есть в каждом
// регионе 432x432 ровно одна постройка, и её старт лежит в квадрате 368x368 у
// северо-западного угла региона (23 чанка). Куски крепости — до 112 блоков от
// старта (NetherBridgePiece: bipush 112). Поэтому поиск — «газонокосилкой» по
// этому квадрату: три полосы вдоль X (совет спидраннеров — идти по X) на
// z0+48, z0+176, z0+304: взгляд в 64 блока покрывает квадрат целиком. Регион
// пройден (или в нём виден бастион — тогда крепости в нём нет) — соседний,
// ближайший к порталу Ада. План — в памяти (fortressSearch): следующий вызов
// продолжает с той же точки. Отрезок закрыт (лава во всю ширину) — следующая
// точка от того места, где тело стоит.
const REGION = 432
const ZONE = 23 * 16
const STRIPES = [48, 176, 304]
function regionOf (x, z) { return [Math.floor(x / REGION), Math.floor(z / REGION)] }
const same = (a, b) => a[0] === b[0] && a[1] === b[1]
/** S1f: регионы nether_complexes с увиденным бастионом (места памяти Ада) — без повторов; там крепости нет. */
function bastionRegions (places) {
  const out = []
  for (const k of BASTION_KEYS_ALL) {
    const r = places[k]
    if (!r || !Number.isFinite(r.x) || worlds.worldOfRecord(r) !== 'the_nether') continue
    const g = regionOf(r.x, r.z)
    if (!out.some(q => q[0] === g[0] && q[1] === g[1])) out.push(g)
  }
  return out
}
function stripesOf (rx, rz, me) {
  const x0 = rx * REGION - 16
  const x1 = rx * REGION + ZONE + 16
  let rows = STRIPES.map(o => rz * REGION + o)
  // Ближняя полоса первой, ближний край первым — змейкой.
  if (Math.abs(me.z - rows[2]) < Math.abs(me.z - rows[0])) rows = rows.reverse()
  let west = Math.abs(me.x - x0) <= Math.abs(me.x - x1)
  const wps = []
  for (const z of rows) {
    wps.push(west ? { x: x0, z } : { x: x1, z }, west ? { x: x1, z } : { x: x0, z })
    west = !west
  }
  return wps
}
// W140: пройденные точки обхода — для skipSites/reset (пишутся в план, а не позиция сбоя). Дедуп ~8 бл., предел 96.
function notePassed (plan, p) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return
  if (!Array.isArray(plan.passed)) plan.passed = []
  if (!plan.passed.some(q => Math.hypot(q.x - p.x, q.z - p.z) < 8)) plan.passed.push({ x: Math.round(p.x), z: Math.round(p.z) })
  if (plan.passed.length > 96) plan.passed.splice(0, plan.passed.length - 96)
}
// Соседи по кольцам вокруг региона портала, ближние первыми (W30: до maxRing, 3 → расширение до 4 при исчерпании).
function nextRegion (plan) {
  const [ox, oz] = regionOf(plan.origin.x, plan.origin.z)
  const done = new Set(plan.done.map(r => r.join(',')))
  const maxRing = Math.min(4, Math.max(3, Number(plan.maxRing) || 3))
  for (let ring = 1; ring <= maxRing; ring++) {
    const cand = []
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dz = -ring; dz <= ring; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue
        const r = [ox + dx, oz + dz]
        if (!done.has(r.join(','))) cand.push(r)
      }
    }
    if (cand.length) {
      const c = [(0.5) * REGION, (0.5) * REGION]
      cand.sort((a, b) => Math.hypot(a[0] * REGION + c[0] - plan.origin.x, a[1] * REGION + c[1] - plan.origin.z) -
        Math.hypot(b[0] * REGION + c[0] - plan.origin.x, b[1] * REGION + c[1] - plan.origin.z))
      return cand[0]
    }
  }
  return null
}

// W143 grid-reasoning (AGENTS.md, правило 12.12.2026): следующий регион — не ближайшее
// кольцо вокруг портала (старый nextRegion sorts по центру региона), а регион, чья масса
// постройки ближе к телу. Сетка всеобщая (nether_complexes: spacing 27 / separation 4,
// jar 1.21.11 — salt 30084232, крепость 2/5, бастион 3/5 — одна постройка на регион);
// якорь лежит в окне 23×23 чанков у СЗ угла региона и постройка тянется до 112 бл. к ЮВ.
// Все непройденные регионы равновероятны, поэтому порядок = близость массы (цена ходьбы).
// exclude — регионы, где нужной постройки больше нет (увиденный бастион ⇒ нет крепости,
// увиденная крепость ⇒ нет бастиона; уже пройденные). Кольцы — вокруг региона портала
// (стабильное покрытие), центр масс — от позиции тела. ND_GRID_REASONING=0 — старые кольца.
function gridNextRegion (plan, want, session) {
  if (process.env.ND_GRID_REASONING === '0') return null
  // Сетка-модуль грузится лениво: в тестовых загрузчиках (require .ts-исходника Node не
  // разрешает) он может быть недоступен — тогда честный фолбэк на прежнее перечисление
  // колец (nextRegion). В проде (dist) require('./grid') разрешается всегда (grid.js).
  let grid: typeof import('./grid')
  try { grid = require('./grid') as typeof import('./grid') } catch { return null }
  const { likelyRegions, expectedRegions } = grid
  const places = (session.journal.state && session.journal.state.places) || {}
  const exclude = [...(plan.done || [])]
  const addEx = (r) => { if (!exclude.some(q => same(q, r))) exclude.push(r) }
  if (want === 'fortress') {
    for (const r of bastionRegions(places)) addEx(r)
    const tl = session.journal.state && session.journal.state.thronelessRegions
    if (Array.isArray(tl)) for (const r of tl) if (Array.isArray(r) && r.length >= 2) addEx(r)
  } else {
    const fort = placeOf(session, PLACE)
    if (fort && worlds.worldOfRecord(fort) === 'the_nether') addEx(regionOf(fort.x, fort.z))
    const fs0 = session.journal.state && session.journal.state.fortressSearch
    if (fs0 && fs0.world === 'the_nether' && Array.isArray(fs0.done)) for (const r of fs0.done) addEx(r)
  }
  const me = session.bot && session.bot.entity && session.bot.entity.position
  const ref = me && Number.isFinite(me.x) ? { x: me.x, z: me.z } : plan.origin
  const cand = likelyRegions(ref, { want, exclude, center: regionOf(plan.origin.x, plan.origin.z) as [number, number], maxRing: Number(plan.maxRing) || 3 })
  if (!cand.length) return null
  log('grid: следующий регион по массе постройки', { want, region: cand[0].region, dist: Math.round(cand[0].dist), ring: cand[0].ring, of: cand.length, expected: expectedRegions(want) })
  return cand[0].region
}

// ND_BLZ_AXES: регионов у луча оси (по обе стороны его середины, ±64), где крепость ещё возможна (не регион увиденного бастиона).
function axisScoreOf (p, origin, skip) {
  const mid = { x: origin.x + p.ax * p.R / 2, z: origin.z + p.az * p.R / 2 }
  const sides = [regionOf(mid.x + p.az * 64, mid.z + p.ax * 64), regionOf(mid.x - p.az * 64, mid.z - p.ax * 64)]
  return sides.filter((r, k) => sides.findIndex(q => same(q, r)) === k && !skip.some(q => same(q, r))).length
}

// До точки по прямым: сначала по оси, где дальше, потом по другой — отрезками
// по 16 со взглядом после каждого (walkLine).
async function walkTo (session, ctl, to, { deadline, glance, legs, stopWhen = null, resume = {}, onProgress = null, pie = null, blindMax = 2, deltasOk = false, openLegs = false, attempts }: any) {
  const bot = session.bot
  const began = legs.length
  let v: any = { seen: 0 }
  let stopped = null
  // Ось закрыта (лава, обрыв) — другая ось, потом снова первая: полосу в 128
  // блоков можно пройти и на 40 блоков севернее — взгляд в 64 её покроет
  // (прогон 8: юг с z=263 закрыт, и вся последняя полоса ушла в «пройдено»).
  const target = `${to.x},${to.z}`
  if (resume.to !== target) { resume.to = target; resume.closed = []; delete resume.line }
  const closed = new Set(resume.closed || [])
  for (let turn = 0; turn < 6 && !ctl.aborted && gameClock.now() < deadline; turn++) {
    const me = bot.entity.position
    const dx = to.x - me.x
    const dz = to.z - me.z
    if (Math.abs(dx) <= 8 && Math.abs(dz) <= 8) { stopped = null; break }
    const axes = (Math.abs(dx) >= Math.abs(dz) ? ['x', 'z'] : ['z', 'x'])
      .filter(a => Math.abs(a === 'x' ? dx : dz) > 8 && !closed.has(a))
    if (!axes.length) break
    const ax = axes.includes(resume.line?.axis) ? resume.line.axis : axes[0]
    if (resume.line?.axis !== ax) delete resume.line
    // W13-1b: если между вызовами тело ушло далеко (например, к порталу и обратно), старая прямая неактуальна.
    if (resume.line?.lastPos && Math.hypot(me.x - resume.line.lastPos.x, me.z - resume.line.lastPos.z) > 28) delete resume.line
    // A failed path plus bore can use the whole call. Resume the remaining
    // detours next time; a timeout does not mean this area was explored.
    const line = resume.line ||= {
      axis: ax, dirName: ax === 'x' ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north'),
      start: { x: Math.round(me.x), z: Math.round(me.z) }, maxWalk: Math.max(16, Math.round(Math.abs(ax === 'x' ? dx : dz) / 16) * 16)
    }
    const r = await walkLine(session, ctl, {
      start: line.start,
      dirName: line.dirName,
      along: 0,
      maxWalk: line.maxWalk,
      deadline,
      glance,
      legs,
      stopWhen,
      resume: line,
      onProgress,
      pie,
      blindMax,
      deltasOk,
      openLegs, attempts
    })
    v = r.v
    if (stopWhen ? stopWhen(v) : (v.seen || v.bastion)) { stopped = null; break }
    stopped = r.stopped
    if (/огонь без огнестойкости \/ низкое хп/.test(String(stopped || '')) || ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot))) {
      onProgress?.()
      break
    }
    if (r.blocked) {
      closed.add(ax)
      delete resume.line
    } else if (r.along >= line.maxWalk) {
      // Прошёл по оси — закрытая раньше может открыться с нового места.
      closed.clear()
      delete resume.line
    } else if (resume.line) {
      resume.line.lastPos = { x: Math.round(bot.entity.position.x), z: Math.round(bot.entity.position.z) }
    }
    resume.closed = [...closed]
    onProgress?.()
    if (ctl.aborted || gameClock.now() >= deadline) break
  }
  const repeated = !!stopped && attempts?.size > 0 && began === legs.length && closed.size > 0 && !ctl.aborted && gameClock.now() < deadline
  return { v, stopped, repeated }
}

// want='bastion' — тот же обход регионов, но цель — бастион (fortress mode=bastion): свой план в памяти (bastionSearch),
// регион известной крепости и регионы, пройденные обходом крепости, пропускаются (в регионе одна постройка), стоп —
// когда взгляд увидел бастион; кирпич крепости обход не останавливает.
async function sweep (session, ctl, { deadline, glance, legs, v, want = 'fortress', high = false, rings = [128, 256], skipSites = [] }: any) {
  const bot = session.bot
  const attempts = new Set<string>()
  let blockedHere = false
  const forBastion = want === 'bastion'
  const KEY = forBastion ? 'bastionSearch' : 'fortressSearch'
  const hit = forBastion ? (x => !!(x && x.bastion)) : (x => !!(x && x.seen))
  // W139/6: already-searched empty sites (skipSites) — skip their points instead of blindly re-walking them
  // (skipSites for the fortress, not only bastions). Region-level emptiness is remembered in plan.done.
  const skipList = (Array.isArray(skipSites) ? skipSites : []).filter((s: any) => s && Number.isFinite(s.x) && Number.isFinite(s.z))
  const siteSkipped = (p: any) => !!p && skipList.some((s: any) => Math.hypot(s.x - p.x, s.z - p.z) <= 24)
  // A1: consult an available F3 cue before paying for the first regional leg.
  if (!forBastion && process.env.ND_BLZ_PIE_FIRST === '1' && !hit(v)) {
    v = await pieLead(session, ctl, { type: 'spawner', deadline, glance, legs, hit }) || v
    if (hit(v)) return { v, stopped: null, plan: null }
  }
  if (forBastion && process.env.ND_BASTION_PIE_SEEK === '1' && !hit(v)) {
    const S: typeof import('../perception/senses') = require('../perception/senses')
    if ((S.pie(bot, { range: 64 })?.byType?.chest || 0) >= 4) {
      v = await pieLead(session, ctl, { type: 'chest', deadline, glance, legs, hit }) || v
      if (hit(v)) return { v, stopped: null, plan: null }
    }
  }
  let plan = session.journal.state && session.journal.state[KEY]
  const thronelessList = !forBastion && Array.isArray(session.journal.state?.thronelessRegions)
    ? session.journal.state.thronelessRegions.filter((r: any) => Array.isArray(r) && r.length >= 2)
    : []
  if (!plan || plan.world !== 'the_nether' || !plan.origin) {
    const portal = placeOf(session, worlds.portalKey('the_nether'))
    const o = portal && worlds.worldOfRecord(portal) === 'the_nether' ? portal : xyz(bot.entity.position)
    const region = regionOf(o.x, o.z)
    plan = { world: 'the_nether', origin: { x: o.x, z: o.z }, region, done: [], wps: stripesOf(region[0], region[1], o), i: 0 }
    // S1f (механика генерации, jar 1.21.11 structure_set/nether_complexes: random_spread spacing 27, separation 4, fortress 2 /
    // bastion_remnant 3 — одна постройка на регион): регион увиденного бастиона крепости не содержит — обход крепости его пропускает.
    if (!forBastion && process.env.ND_REGION_SKIP !== '0' && process.env.ND_BLZ_REGION_HINTS !== '1') {
      plan.done = bastionRegions((session.journal.state && session.journal.state.places) || {})
      for (const r of thronelessList) if (!plan.done.some(q => same(q, r))) plan.done.push(r)
      if (plan.done.some(r => r[0] === region[0] && r[1] === region[1])) {
        const next = gridNextRegion(plan, 'fortress', session) || nextRegion(plan)
        if (next) { plan.region = next; plan.wps = stripesOf(next[0], next[1], bot.entity.position) }
      }
    } else if (!forBastion && thronelessList.length) {
      for (const r of thronelessList) if (!plan.done.some(q => same(q, r))) plan.done.push(r)
      if (plan.done.some(r => same(r, region))) {
        const next = gridNextRegion(plan, 'fortress', session) || nextRegion(plan)
        if (next) { plan.region = next; plan.wps = stripesOf(next[0], next[1], bot.entity.position) }
      }
    }
    if (forBastion) {
      const skip = []
      const fort = placeOf(session, PLACE)
      if (fort && worlds.worldOfRecord(fort) === 'the_nether') skip.push(regionOf(fort.x, fort.z))
      const fs0 = session.journal.state && session.journal.state.fortressSearch
      if (fs0 && fs0.world === 'the_nether' && Array.isArray(fs0.done)) skip.push(...fs0.done)
      plan.done = skip.filter((r, k) => skip.findIndex(q => q[0] === r[0] && q[1] === r[1]) === k)
      // W147/1 (r1/s1: слепой обход 5× — кольцо 3/16, рег. -1,-1 — ничего не нашёл): целиться по всеобщей сетке
      // nether-complex с самого начала, а не слепо в регион портала. Сетка (jar 1.21.11 structure_set/nether_complexes:
      // spacing 27 / separation 4, крепость 2/5, бастион 3/5 — одна постройка на регион) — знание blind-спидраннера
      // (AGENTS.md 12.12.2026): оценочные регионы бастиона по своим координатам, идти туда по полосам. Все
      // непройденные регионы равновероятны, поэтому порядок = близость массы постройки к телу (цена ходьбы),
      // а не ближайшее кольцо вокруг портала. gridNextRegion сам логирует «grid: следующий регион по массе».
      const aimed = gridNextRegion(plan, 'bastion', session)
      if (aimed && !same(aimed, region)) {
        plan.region = aimed
        plan.wps = stripesOf(aimed[0], aimed[1], bot.entity.position)
      } else if (plan.done.some(r => r[0] === region[0] && r[1] === region[1])) {
        const next = gridNextRegion(plan, 'bastion', session) || nextRegion(plan)
        if (next) { plan.region = next; plan.wps = stripesOf(next[0], next[1], bot.entity.position) }
      }
    }
  } else {
    plan = { ...plan, done: [...(plan.done || [])], wps: [...(plan.wps || [])] }
    // W164 (w163-l3 s4@81..150м): при продолжении плана крепости обязательно подтягиваем thronelessRegions
    // в plan.done и перескакиваем plan.region на следующий непройденный регион сетки, вместо 70 мин в пустом (0,-1)!
    if (!forBastion) {
      for (const r of thronelessList) if (!plan.done.some(q => same(q, r))) plan.done.push(r)
      if (!plan.region || plan.done.some(r => same(r, plan.region))) {
        const next = gridNextRegion(plan, 'fortress', session) || nextRegion(plan)
        if (next) {
          plan.region = next
          plan.wps = stripesOf(next[0], next[1], bot.entity.position)
          plan.i = 0
          delete plan.walk
        }
      }
    } else if (!plan.region) {
      const region = regionOf(plan.origin.x, plan.origin.z)
      const next = gridNextRegion(plan, 'bastion', session) || nextRegion(plan) || region
      plan.region = next
      plan.wps = stripesOf(next[0], next[1], bot.entity.position)
      plan.i = 0
      delete plan.walk
    }
  }
  const save = () => session.journal.patch(s => { s[KEY] = { ...plan } })
  // high: сначала кольца точек обзора вокруг портала (128 и 256 бл., 8 направлений, ближняя первой), на каждой —
  // взгляд с вышки радиусом 128; полосы региона — потом. Полосы одного региона — 1200+ бл. ходьбы (~0.85 бл/с на
  // новых мирах 02.10), а крепость часто в соседнем регионе через границу (портал у z=−2, крепость у z=288).
  // ND_BLZ_AXES=1 (blz 21.10): точки обзора — по осям X/Z от портала (128, потом 256), а не 8 по кругу: портал Ада у 0,0 стоит в углу
  // четырёх регионов nether_complexes (432, одна постройка на регион), и луч вдоль оси идёт по границе двух регионов — видит постройку
  // любого из них; диагональ — одного. Порядок — по числу регионов у луча, где крепость ещё возможна (регион увиденного бастиона —
  // нет), при равенстве — по видимому просвету. Пересчёт перед каждой точкой: бастион, увиденный по пути, снимает свои лучи
  // (5730: бастион 39,38 на юго-востоке, крепость на западе — обход шёл на восток ×3; 5955: бастион 14,31, крепость на северо-востоке).
  // W140 (fortress-search.md): крепость 200+ бл. от портала не видна с осей вокруг портала (чанки не грузятся,
  // view-distance=8) — осевые точки-обзора для крепости отключены (оси были только для крепости), крепость идёт
  // полосами ближайшего непройденного региона; точки-обзора вокруг портала остаются только для бастиона.
  const axes = !forBastion && high && process.env.ND_BLZ_AXES === '1'
  if (axes && !plan.rings) {
    let open = openDirections(bot)
    // Прибытие кладёт тело в карман (ne_burrow «в толщу»): изнутри все лучи упираются в 0.5–0.7 бл., просвет и взгляд с вышки — пустые
    // («над головой открыто 0»). Портал рядом — сперва к нему, оттуда просвет.
    const portal = placeOf(session, worlds.portalKey('the_nether'))
    if (open.filter(o => o.clear >= 6).length < 2 && portal && worlds.worldOfRecord(portal) === 'the_nether' &&
        Math.hypot(portal.x - bot.entity.position.x, portal.z - bot.entity.position.z) < 12 && !ctl.aborted) {
      const Vec3: typeof import('vec3').Vec3 = require('vec3')
      const w = await climbWalk(session, ctl, new Vec3(portal.x, portal.y - 1, portal.z), deadline)
      open = openDirections(bot)
      log('оси: из кармана к порталу', { ok: w.ok, at: xyz(bot.entity.position), open: open.filter(o => o.clear >= 6).length })
    }
    const cur = { x: bot.entity.position.x, z: bot.entity.position.z }
    const clear = p => open?.[(Math.round(Math.atan2(p.z - cur.z, p.x - cur.x) * 4 / Math.PI) + 8) % 8]?.clear || 0
    const wps = []
    // Лучи короче колец: коробки крепостей дальних сидов — в 40–92 бл. от портала по оси (правда d1-world: 5730 — 90 на З, 5955 — 84–92 на СВ,
    // 3292 — 50 на С), взгляд с вышки в конце луча 96 их покрывает; 192 — второй круг.
    for (const R of [96, 192]) for (const [ax, az] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const p = { x: Math.round(plan.origin.x + R * ax), z: Math.round(plan.origin.z + R * az), R, ax, az }
      wps.push({ ...p, clear: Math.round(clear(p) * 100) / 100 })
    }
    plan.rings = { wps, i: 0, axes: true }
    log('оси: точки обзора', { open, wps: wps.slice(0, 4) })
  }
  const axisScore = p => axisScoreOf(p, plan.origin, [...bastionRegions((session.journal.state && session.journal.state.places) || {}),
    ...((session.journal.state && session.journal.state.thronelessRegions) || [])])
  // W140 + W159 + W166: кольца точек-обзора вокруг портала — только для бастиона.
  // При высокой прорисовке (loadedRadius >= 160, FARM_VIEW_DISTANCE >= 10) 16 плотных точек на R=56/112
  // избыточны и жгут кирки в толще (w158 s4, w165 s1@18..39м: при входе чанки ещё не прогрузились →
  // 16 точек зафиксировались и кружили в <=35 бл. от портала 1036с!).
  // W166: 1) если plan.rings был создан с >8 точками до прогрузки чанков, а теперь loadedRadius >= 160,
  // обновляем его на 8 дальних точек [88, 160]; 2) сортируем ПАРАМИ наружу (R=88 → R=160 в сторону
  // ближнего региона сетки nether_complexes), чтобы бот реально уходил на 120–176 бл., а не кружил вокруг портала!
  const buildBastionRings = (wideView: boolean) => {
    const useRadii = wideView ? [88, 160] : rings
    const dirsPerRing = wideView ? 4 : 8
    const directed = !forBastion && process.env.ND_BLZ_OPEN_RING === '1'
    const open = directed ? openDirections(bot) : null
    const topGrid = (() => {
      try {
        const g = require('./grid') as typeof import('./grid')
        const reg = g.likelyRegions(plan.origin, { want: 'bastion', exclude: plan.done, center: g.gridRegionOf(plan.origin.x, plan.origin.z), maxRing: 3, limit: 1 })[0]
        return reg ? g.massRect(reg.region[0], reg.region[1]) : null
      } catch { return null }
    })()
    const gridDist = (p: { x: number; z: number }) => {
      if (!topGrid) return 0
      const dx = Math.max(topGrid.x0 - p.x, 0, p.x - topGrid.x1)
      const dz = Math.max(topGrid.z0 - p.z, 0, p.z - topGrid.z1)
      return Math.hypot(dx, dz)
    }
    if (wideView && useRadii.length === 2) {
      // Outward sector pairs: for each quadrant (ordered by closeness to likely bastion grid mass),
      // visit inner R=88 then immediately push outward to R=160 in the same sector instead of orbiting R=88.
      const [rIn, rOut] = useRadii
      const sectors = Array.from({ length: dirsPerRing }, (_, k) => {
        const aIn = k * (2 * Math.PI / dirsPerRing)
        const aOut = aIn + Math.PI / dirsPerRing
        const pIn = { x: Math.round(plan.origin.x + rIn * Math.cos(aIn)), z: Math.round(plan.origin.z + rIn * Math.sin(aIn)) }
        const pOut = { x: Math.round(plan.origin.x + rOut * Math.cos(aOut)), z: Math.round(plan.origin.z + rOut * Math.sin(aOut)) }
        const score = gridDist(pOut) * 1.2 + Math.hypot(pIn.x - bot.entity.position.x, pIn.z - bot.entity.position.z) * 0.35
        return { pIn, pOut, score }
      }).sort((a, b) => a.score - b.score)
      const order: Array<{ x: number; z: number }> = []
      for (const s of sectors) { order.push(s.pIn, s.pOut) }
      return order
    }
    const groups = directed ? [...useRadii].sort((a, b) => a - b).map(r => [r]) : [useRadii]
    const order = []
    let cur = { x: bot.entity.position.x, z: bot.entity.position.z }
    const horizon = p => open?.[(Math.round(Math.atan2(p.z - cur.z, p.x - cur.x) * 4 / Math.PI) + 8) % 8]?.clear || 0
    for (const radii of groups) {
      const pts = []
      for (const R of radii) {
        const offset = wideView && R > 120 ? Math.PI / 4 : 0
        for (let k = 0; k < dirsPerRing; k++) {
          const a = offset + k * (2 * Math.PI / dirsPerRing)
          pts.push({ x: Math.round(plan.origin.x + R * Math.cos(a)), z: Math.round(plan.origin.z + R * Math.sin(a)) })
        }
      }
      while (pts.length) {
        let bi = 0
        for (let i = 1; i < pts.length; i++) {
          const more = open && !order.length ? horizon(pts[i]) - horizon(pts[bi]) : 0
          const scoreA = Math.hypot(pts[i].x - cur.x, pts[i].z - cur.z) + (!order.length ? gridDist(pts[i]) * 0.5 : 0)
          const scoreB = Math.hypot(pts[bi].x - cur.x, pts[bi].z - cur.z) + (!order.length ? gridDist(pts[bi]) * 0.5 : 0)
          if (more > 1e-6 || (Math.abs(more) <= 1e-6 && scoreA < scoreB)) bi = i
        }
        cur = pts.splice(bi, 1)[0]
        order.push(cur)
      }
    }
    if (open) log('кольца: начало по видимому просвету', { open, first: order[0] })
    return order
  }
  if (forBastion && high && !plan.rings) {
    let viewR = 0
    try { viewR = (require('../perception/chunks') as typeof import('../perception/chunks')).loadedRadius(bot) } catch {}
    plan.rings = { wps: buildBastionRings(viewR >= 160), i: 0 }
  } else if (forBastion && high && plan.rings && !plan.rings.axes && Array.isArray(plan.rings.wps) && plan.rings.wps.length > 8 && plan.rings.i <= 2) {
    let viewR = 0
    try { viewR = (require('../perception/chunks') as typeof import('../perception/chunks')).loadedRadius(bot) } catch {}
    if (viewR >= 160) {
      log('бастион: чанки прогрузились — переключаю 16 ближних колец на 8 дальних [88,160] к сетке', { prev: plan.rings.wps.length, viewR })
      plan.rings = { wps: buildBastionRings(true), i: 0 }
      delete plan.walk
    }
  }
  save()
  let stopped = null
  let blocked = 0
  let blindStops = 0
  let blindAnchor = bot.entity.position.clone()
  let breakoutTurn = 0
  // Прорыв из сплошной толщи незерака (wave6-ab слот 1; wave8-ab слот 4: 10 отказов с (1,75,7) на одном и том же луче):
  // 1) первый ход — чистый луч (или сохранённый между вызовами поворот оси) через legTo;
  // 2) если не сдвинулся и высоко (y > 68) — безопасный лестничный спуск к открытому ярусу Ада (y=56..64);
  // 3) если всё ещё в толще — прямой 16-блочный штрек nether.bore по разным кардинальным осям.
  const breakoutFromEnclosed = async () => {
    const startPos = bot.entity.position.clone()
    const axes: Array<[number, number]> = [[1, 0], [0, 1], [-1, 0], [0, -1]]
    const anchorKey = `${Math.floor(startPos.x / 4)},${Math.floor(startPos.y / 4)},${Math.floor(startPos.z / 4)}`
    if (!bot._ndBreakoutAnchor || bot._ndBreakoutAnchor.key !== anchorKey) {
      bot._ndBreakoutAnchor = { key: anchorKey, triedRays: [] as number[] }
    }
    const triedRays: number[] = bot._ndBreakoutAnchor.triedRays
    const dirs = openDirections(bot).sort((a, b) => b.clear - a.clear)
    const best = dirs.find(d => d && d.clear >= 4 && !triedRays.includes(d.k)) || (triedRays.length === 0 ? dirs[0] : null)
    let dx = 1, dz = 0
    if (best && best.clear >= 4) {
      triedRays.push(best.k)
      const a = best.k * Math.PI / 4
      dx = Math.cos(a); dz = Math.sin(a)
    } else {
      const turn = typeof bot._ndBreakoutTurn === 'number' ? bot._ndBreakoutTurn : breakoutTurn
      bot._ndBreakoutTurn = (turn + 1) % axes.length
      breakoutTurn = bot._ndBreakoutTurn
      ;[dx, dz] = axes[turn % axes.length]
    }
    const tx = Math.round(startPos.x + dx * 24)
    const tz = Math.round(startPos.z + dz * 24)
    log('толща: прорыв к открытому пространству Ада', { from: xyz(startPos), to: { x: tx, z: tz }, clear: best ? Math.round(best.clear) : 0 })
    const w = await legTo(session, ctl, tx, tz, Math.min(deadline, gameClock.now() + 45000), { onOpen: glance, stop: hit })
    legs.push({ to: { x: tx, z: tz }, breakout: true, ok: !!w.ok, covered: w.covered, error: w.ok ? undefined : w.error, from: xyz(startPos) })
    let view = w.view && hit(w.view) ? w.view : await glance()
    const movedFromStart = () => Math.hypot(bot.entity.position.x - startPos.x, bot.entity.position.z - startPos.z) + Math.abs(bot.entity.position.y - startPos.y)
    let moved = Math.hypot(bot.entity.position.x - startPos.x, bot.entity.position.z - startPos.z)
    let openNow = openDirections(bot).filter(o => o.clear >= 6).length >= 3
    // Nav уже сравнил спуск, прокоп и обход на доступных глазу гранях.
    // Не тратим ещё две кирки на слепое повторение неудачного перехода.
    if (w.via === 'nav') return { moved: movedFromStart(), openNow, v: view }
    if (hit(view) || moved >= 6 || openNow || ctl.aborted || gameClock.now() >= deadline) {
      return { moved, openNow, v: view }
    }
    // W9-2b(1) + W43 (w42-l25-ne-run s4: 60м в толще netherrack на y=62..82): спускаемся ступенями с y > 58 к полости y=52,
    // чтобы не копать 1300 блоков по потолку, а быстро выйти в основную пещеру Ада.
    if (bot.entity.position.y > 58) {
      let D: typeof import('../endportal-descent') | null = null
      let NC: typeof import('../nether-cover') | null = null
      try { D = require('../endportal-descent') } catch { D = null }
      try { NC = require('../nether-cover') } catch { NC = null }
      if (D && typeof D.stairStep === 'function') {
        const y0 = bot.entity.position.y
        let k = (typeof bot._ndBreakoutTurn === 'number' ? bot._ndBreakoutTurn : 0) % 4
        let stepped = 0
        const hearLavaBelow = () => {
          try {
            return (require('../cast') as typeof import('../cast')).hearLava(bot, { radius: 20 }).some(h => h.below && h.flat <= 8)
          } catch { return false }
        }
        for (let s = 0; s < 14 && !ctl.aborted && gameClock.now() < deadline; s++) {
          if (bot.entity.position.y <= 52) break
          const curCell = typeof bot.entity.position.floored === 'function' ? bot.entity.position.floored() : bot.entity.position
          if (hearLavaBelow() || (NC && typeof NC.onNarrowLedge === 'function' && NC.onNarrowLedge(bot, curCell))) break
          const r = await D.stairStep(session, ctl, k, { careful: true, noDrop: true }).catch(() => ({ moved: false, k }))
          if (!r || !r.moved) break
          k = typeof r.k === 'number' ? r.k : (k + 1) % 4
          stepped++
          if (openDirections(bot).filter(o => o.clear >= 6).length >= 3) break
        }
        const dropped = Math.max(0, y0 - bot.entity.position.y)
        if (stepped > 0 || dropped > 0) {
          legs.push({ breakout: true, descent: true, ok: dropped >= 4, from: xyz(startPos), to: xyz(bot.entity.position), dropped: Math.round(dropped), stepped })
          log('толща: спуск к открытому ярусу Ада', { fromY: Math.round(y0), toY: Math.round(bot.entity.position.y), stepped })
          view = await glance()
          moved = movedFromStart()
          openNow = openDirections(bot).filter(o => o.clear >= 6).length >= 3
          if (hit(view) || moved >= 6 || openNow || ctl.aborted || gameClock.now() >= deadline) {
            return { moved, openNow, v: view }
          }
        }
      }
    }
    // W9-2b(2): прямой 16-блочный штрек (nether.bore) по до 2 разным кардинальным осям, обходя застревание closedBore.
    let boreFn: any = null
    try { boreFn = (require('../nether') as typeof import('../nether')).bore } catch { boreFn = null }
    for (let attempt = 0; attempt < 2 && !ctl.aborted && gameClock.now() < deadline; attempt++) {
      if ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot)) break
      const turn = typeof bot._ndBreakoutTurn === 'number' ? bot._ndBreakoutTurn : breakoutTurn
      bot._ndBreakoutTurn = (turn + 1) % axes.length
      breakoutTurn = bot._ndBreakoutTurn
      const [ax, az] = axes[turn % axes.length]
      const curPos = bot.entity.position.clone()
      const bx = Math.round(curPos.x + ax * 28)
      const bz = Math.round(curPos.z + az * 28)
      log('толща: запасной пробой по кардинальной оси', { attempt: attempt + 1, from: xyz(curPos), to: { x: bx, z: bz } })
      let brRes: any = null
      if (typeof boreFn === 'function') {
        // W179 (w178-l3 s4@89..100м: на y=40 minY=44 запрещал bore() копать горизонтально, 5× подряд «в толще» на (121,40,30)):
        // на низком ярусе (y<=62) допускаем пробой на текущем уровне (до y>=34, безопасно выше лавового моря y=31).
        const minY = curPos.y > 68 ? 58 : curPos.y > 62 ? 52 : Math.max(34, Math.floor(curPos.y) - 2)
        brRes = await boreFn(session, ctl, { x: bx, z: bz }, { deadline: Math.min(deadline, gameClock.now() + 35000), maxSteps: 28, minY }).catch(e => ({ ok: false, why: e.message }))
        legs.push({ to: { x: bx, z: bz }, breakout: true, bore: true, ok: !!(brRes && (brRes.ok || (brRes.moved || 0) >= 6)), moved: brRes?.moved, error: brRes?.why, from: xyz(curPos) })
      } else {
        const w2 = await legTo(session, ctl, bx, bz, Math.min(deadline, gameClock.now() + 30000), { onOpen: glance, stop: hit })
        legs.push({ to: { x: bx, z: bz }, breakout: true, alt: true, ok: !!w2.ok, covered: w2.covered, error: w2.ok ? undefined : w2.error, from: xyz(curPos) })
      }
      view = await glance()
      moved = movedFromStart()
      openNow = openDirections(bot).filter(o => o.clear >= 6).length >= 3
      if (hit(view) || moved >= 6 || openNow) break
    }
    // W47 (w46-l25-ne-run s3@54..60м: застрял в (-10,44,45) с 9 кирками — «2 раз без шага с этой клетки — не копаю» по всем 4 осям!):
    // если оба пробоя в стороны не сдвинули тело и мы низко (y < 58, карман у лавового моря), пробиваемся ВВЕРХ на 10 блоков (digUp).
    if (!hit(view) && moved < 6 && !openNow && bot.entity.position.y < 58 && !ctl.aborted && gameClock.now() < deadline - 15000 &&
        !((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot))) {
      let digUpFn: any = null
      try { digUpFn = (require('../build') as typeof import('../build')).digUp } catch { digUpFn = null }
      if (typeof digUpFn === 'function') {
        const y0 = bot.entity.position.y
        const upRes = await digUpFn(session, ctl, { blocks: 10, mcData: session.mcData }).catch(e => ({ dug: 0, stopped: e?.message }))
        const rose = Math.max(0, bot.entity.position.y - y0)
        legs.push({ breakout: true, digUp: true, ok: rose >= 4, rose: Math.round(rose), dug: upRes?.dug, error: upRes?.stopped, from: xyz(startPos) })
        log('толща: подъём вверх из нижнего кармана (digUp)', { fromY: Math.round(y0), toY: Math.round(bot.entity.position.y), dug: upRes?.dug, stopped: upRes?.stopped })
        view = await glance()
        moved = movedFromStart()
        openNow = openDirections(bot).filter(o => o.clear >= 6).length >= 3
      }
    }
    return { moved, openNow, v: view }
  }
  while (high && plan.rings && plan.rings.i < plan.rings.wps.length && !ctl.aborted && gameClock.now() < deadline) {
    if (plan.rings.axes && !plan.walk?.to) {
      // Оставшиеся точки осей: ближнее кольцо, больше возможных регионов у луча, шире просвет, ближе к телу.
      const me = bot.entity.position, rest = plan.rings.wps.slice(plan.rings.i)
      rest.sort((a, b) => a.R - b.R || axisScore(b) - axisScore(a) || b.clear - a.clear || Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))
      plan.rings.wps.splice(plan.rings.i, rest.length, ...rest)
      log('оси: следующая', { to: rest[0], score: axisScore(rest[0]), rest: rest.length })
    }
    const to = plan.rings.wps[plan.rings.i]
    // W139/6: ring point near an already-searched empty site — skip, not blindly re-walk.
    if (siteSkipped(to)) { plan.rings.i++; delete plan.walk; save(); continue }
    // Точка кольца в 48 бл. от увиденных дельт — бастиона там нет: следующая.
    if (forBastion && (bot._ndDeltaSeen || []).some(d => Math.hypot(d.x - to.x, d.z - to.z) < (process.env.ND_NE_DELTA_PASS === '1' ? 24 : 48))) { plan.rings.i++; delete plan.walk; save(); continue }
    const dist0 = Math.hypot(to.x - bot.entity.position.x, to.z - bot.entity.position.z)
    const tStart = gameClock.now()
    // W13-1b: ограничиваем долю одного захода на одну точку кольца (<=180 с, если есть ещё точки),
    // чтобы одна заблокированная ось/обход бастиона не съедала 66 мин подряд на «точке 1».
    const hasMoreRings = plan.rings.i + 1 < plan.rings.wps.length
    const wpDeadline = hasMoreRings && (deadline - tStart) > 180000 ? Math.min(deadline, tStart + 180000) : deadline
    const goldWornNow = (() => {
      try {
        const tg = require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')
        return typeof tg?.goldWorn === 'function' ? !!tg.goldWorn(bot) : false
      } catch { return false }
    })()
    const r = await walkTo(session, ctl, to, { deadline: wpDeadline, glance, legs, attempts, stopWhen: hit, resume: plan.walk ||= {}, onProgress: save, pie: forBastion ? 'chest' : 'spawner',
      // ND_BLZ_AXES + W166: в золотой броне на поиске бастиона даём 3 отрезка в толще (не обрывать за 16 бл. до пещеры) и открытый ход по пещерам (openLegs).
      blindMax: plan.rings.axes ? 4 : (forBastion && goldWornNow ? 3 : 2),
      // ND_BLZ_AXES: дельты на луче — цена (магмовые кубы, колонны над лавой), не запрет, если есть зелье FR: 5730 — крепость за дельтами
      // на западе, лучи З/Ю «базальтовые дельты — не иду» с 16–38 бл. (bzP2-s18-1, 34 мин, БЛОКЕР без кирок).
      deltasOk: !!plan.rings.axes && !!(require('../blaze/potions') as typeof import('../blaze/potions')).drinkable(bot),
      // W205 (w204-l3 s4@136..148м: после бартера с golden_boots + 2× FR FindFortress полз закрытым штреком по 1 оси за 6 мин):
      // в золотой броне на поиске крепости по осям также включаем открытый ход по пещерам (как у бастиона).
      openLegs: (!!plan.rings.axes && (process.env.ND_BLZ_OPEN_LEGS === '1' || (goldWornNow && process.env.ND_BLZ_OPEN_LEGS !== '0'))) || (forBastion && goldWornNow && process.env.ND_BLZ_OPEN_LEGS !== '0') })
    v = r.v
    if (hit(v)) { stopped = null; save(); return { v, stopped, plan: { origin: plan.origin, region: plan.region, regionsDone: plan.done.length, point: plan.i, of: plan.wps.length, rings: plan.rings.i, ringsOf: plan.rings.wps.length } } }
    if (r.repeated) {
      // Исчерпаны варианты с этой опоры, а не точки кольца и не регион.
      blockedHere = true
      stopped = r.stopped
      delete plan.walk
      save()
      break
    }
    if (/огонь без огнестойкости \/ низкое хп/.test(String(r.stopped || '')) || ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot))) {
      stopped = r.stopped || `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю разведку`
      save()
      break
    }
    const elapsed = Math.max(0, gameClock.now() - tStart)
    const dist1 = Math.hypot(to.x - bot.entity.position.x, to.z - bot.entity.position.z)
    const gained = dist0 - dist1
    to.spentMs = (to.spentMs || 0) + elapsed
    to.totalMs = (to.totalMs || 0) + elapsed
    const sliceTimedOut = !ctl.aborted && gameClock.now() >= wpDeadline
    const callTimedOut = !ctl.aborted && gameClock.now() >= deadline
    if (ctl.aborted || sliceTimedOut) {
      if (ctl.aborted && !forBastion) {
        // Тактика возвращает управление между отрезками. Считаем только время
        // самого поиска и обнуляем его при продвижении на полтора отрезка.
        to.cancelDist ??= dist0
        to.cancelMs = (to.cancelMs || 0) + elapsed
        if (to.cancelDist - dist1 >= 24) { to.cancelDist = dist1; to.cancelMs = 0 }
        if (to.cancelMs >= 180000) {
          log('точка кольца: после прерываний нет продвижения', { to, at: xyz(bot.entity.position) })
          plan.rings.i++
          delete plan.walk
        }
        save()
        break
      }
      // W13-1b: не застревать на одной и той же точке между вызовами (wave12-goal слот 1: 45 мин на {-95,-25} и 20 мин на {97,7}).
      const stalled = gained < 24 || to.spentMs >= 180000 || (to.timeouts || 0) >= 1
      if (!ctl.aborted && stalled) {
        if (plan.rings.axes && to.ax !== undefined && (to.tries || 0) < 2 && to.totalMs < 240000) {
          to.tries = (to.tries || 0) + 1
          const k = to.tries === 1 ? 1 : -2
          to.x += Math.abs(to.az) * 32 * k; to.z += Math.abs(to.ax) * 32 * k
          to.spentMs = 0; to.timeouts = 0
          delete to.cancelDist; delete to.cancelMs
          log('оси: точка по времени не пройдена — сдвиг вбок', { to, gained: Math.round(gained), totalMs: to.totalMs })
          delete plan.walk
          save()
          if (callTimedOut) break
          continue
        }
        log(forBastion ? 'бастион: точка кольца пропущена по времени' : 'оси: точка пропущена по времени', { i: plan.rings.i, to, gained: Math.round(gained), totalMs: to.totalMs })
        plan.rings.i++
        delete plan.walk
        save()
        if (callTimedOut) break
        continue
      }
      if (!ctl.aborted) to.timeouts = (to.timeouts || 0) + 1
      save()
      if (ctl.aborted || callTimedOut) break
      continue
    }
    // W16-2 + W159 (w158 s4@137м: 300 взмахов на 31 бл. из-за вечного повтора breakoutFromEnclosed на той же точке):
    // не более 1 прорыва на точку кольца; повторять ту же точку только если реально вышли в открытое пространство (br.openNow),
    // иначе переходим к следующей точке, не сжигая кирки в сплошной породе.
    if (/отрезка в толще/.test(String(r.stopped || '')) && (to.breakouts || 0) < 1) {
      to.breakouts = (to.breakouts || 0) + 1
      const br = await breakoutFromEnclosed()
      if (br.v && hit(br.v)) { v = br.v; stopped = null; save(); return { v, stopped, plan: { origin: plan.origin, region: plan.region, regionsDone: plan.done.length, point: plan.i, of: plan.wps.length, rings: plan.rings.i, ringsOf: plan.rings.wps.length } } }
      if (ctl.aborted || gameClock.now() >= deadline) break
      if (br.openNow) {
        delete plan.walk
        save()
        continue
      }
    }
    // ND_BLZ_AXES: у точки оси одна ось хода — закрытая прямая (обрыв, лава, два отрезка в толще) бросала луч через 2–5 с (bzM2-s18-1:
    // все 8 точек за 50 с, север к крепости — после 29 бл.). Не дошёл и на половину — та же ось со сдвигом вбок на 32 (сперва в одну
    // сторону, потом в другую), и только потом взгляд и следующий луч.
    if (plan.rings.axes && to.ax !== undefined) {
      const me = bot.entity.position
      const along = (me.x - plan.origin.x) * to.ax + (me.z - plan.origin.z) * to.az
      if (along < to.R - 24 && (to.tries || 0) < 2 && to.totalMs < 240000) {
        to.tries = (to.tries || 0) + 1
        const k = to.tries === 1 ? 1 : -2
        to.x += Math.abs(to.az) * 32 * k; to.z += Math.abs(to.ax) * 32 * k
        to.spentMs = 0; to.timeouts = 0
        delete to.cancelDist; delete to.cancelMs
        log('оси: прямая закрыта — сдвиг вбок', { to, along: Math.round(along), stopped: r.stopped })
        delete plan.walk
        save()
        continue
      }
    }
    if ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot)) {
      stopped = `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю разведку`
      save()
      break
    }
    const nextLook = plan.rings.wps[plan.rings.i + 1] || plan.wps[plan.i]
    const h = await highLook(session, ctl, glance, { walkBlocks: !forBastion && nextLook ? Math.hypot(nextLook.x - bot.entity.position.x, nextLook.z - bot.entity.position.z) : null })
    log(forBastion ? 'бастион: точка обзора' : 'точка обзора', { i: plan.rings.i, to, at: xyz(bot.entity.position), up: h.up, skipped: h.skipped, seen: h.seen, bastion: h.bastion })
    // W166 (w165-l3 s1@23..39м): если 3 точки кольца подряд сорвались рядом с порталом (<48 бл. от origin, не дойдя
    // ближе 48 бл. до цели), не прокручивать ещё 10 колец на месте — сразу перейти к полосам сетки nether_complexes!
    if (forBastion && !plan.rings.axes) {
      const fromOrigin = Math.hypot(bot.entity.position.x - plan.origin.x, bot.entity.position.z - plan.origin.z)
      if (fromOrigin < 48 && dist1 > 48) {
        plan.rings.nearOriginStalls = (plan.rings.nearOriginStalls || 0) + 1
      } else {
        plan.rings.nearOriginStalls = 0
      }
      if (plan.rings.nearOriginStalls >= 3) {
        log('бастион: 3 кольца подряд застряли у портала — перехожу сразу к полосам региона сетки', { fromOrigin: Math.round(fromOrigin), region: plan.region })
        plan.rings.i = plan.rings.wps.length
        delete plan.walk
        save()
        if (h.v && hit(h.v)) { v = h.v; return { v, stopped: null, plan: { origin: plan.origin, region: plan.region, regionsDone: plan.done.length, point: plan.i, of: plan.wps.length, rings: plan.rings.i, ringsOf: plan.rings.wps.length } } }
        break
      }
    }
    plan.rings.i++
    delete plan.walk
    save()
    if (h.v && hit(h.v)) { v = h.v; return { v, stopped: null, plan: { origin: plan.origin, region: plan.region, regionsDone: plan.done.length, point: plan.i, of: plan.wps.length, rings: plan.rings.i, ringsOf: plan.rings.wps.length } } }
  }
  // Бастион виден — пропустить только СВОЙ регион плана: бастион у портала (соседний регион) прежде засчитывал «пройденным» каждый
  // следующий регион за 0 с — 24 региона трёх колец за один вызов, крепость не искалась вовсе (ne01-s13 21.10).
  // A1: a visible template piece can cross a start-region boundary.
  const bastionHere = x => process.env.ND_BLZ_REGION_HINTS !== '1' && !!(x && x.bastion && x.bastion.nearest) && same(regionOf(x.bastion.nearest.x, x.bastion.nearest.z), plan.region)
  let exhausted = false
  while (!blockedHere && !ctl.aborted && gameClock.now() < deadline) {
    if (plan.i >= plan.wps.length || (!forBastion && bastionHere(v))) {
      // Регион пройден, или в нём бастион (одна постройка на регион) — дальше.
      if (!plan.done.some(r => same(r, plan.region))) plan.done.push(plan.region)
      let next = gridNextRegion(plan, want, session) || nextRegion(plan)
      if (!next && (Number(plan.maxRing) || 3) < 4) {
        plan.maxRing = 4
        next = gridNextRegion(plan, want, session) || nextRegion(plan)
        if (next) log('обход: расширяю поиск на 4-е кольцо регионов', { next, done: plan.done.length })
      }
      if (!next) {
        exhausted = true
        stopped = `обошёл регионы в ${(Number(plan.maxRing) || 3) >= 4 ? 'четырёх' : 'трёх'} кольцах вокруг портала — ${forBastion ? 'бастиона' : 'крепости'} не видел`
        save()
        break
      }
      plan.region = next
      plan.wps = stripesOf(next[0], next[1], bot.entity.position)
      plan.i = 0
      v = { seen: 0 }
      save()
      if (high) { const to = plan.wps[plan.i]; const h = await highLook(session, ctl, glance, { walkBlocks: !forBastion && to ? Math.hypot(to.x - bot.entity.position.x, to.z - bot.entity.position.z) : null }); if (h.v && hit(h.v)) { v = h.v; stopped = null; break } }
    }
    const to = plan.wps[plan.i]
    // W139/6: stripe point near an already-searched empty site — skip, not blindly re-walk.
    if (siteSkipped(to)) { plan.i++; delete plan.walk; save(); continue }
    const dist0 = Math.hypot(to.x - bot.entity.position.x, to.z - bot.entity.position.z)
    const tStart = gameClock.now()
    const r = await walkTo(session, ctl, to, { deadline, glance, legs, attempts, stopWhen: forBastion ? hit : x => hit(x) || bastionHere(x), resume: plan.walk ||= {}, onProgress: save, pie: forBastion ? 'chest' : 'spawner' })
    v = r.v
    stopped = r.stopped
    if (hit(v)) { stopped = null; break }
    if (r.repeated) {
      delete plan.walk
      save()
      break
    }
    if (/огонь без огнестойкости \/ низкое хп/.test(String(stopped || '')) || ((!worlds?.worldOf || worlds.worldOf(bot) === 'the_nether') && typeof needsBurnBail === 'function' && needsBurnBail(bot))) {
      save()
      break
    }
    const elapsed = Math.max(0, gameClock.now() - tStart)
    const dist1 = Math.hypot(to.x - bot.entity.position.x, to.z - bot.entity.position.z)
    const gained = dist0 - dist1
    if (ctl.aborted) {
      // W140: тактический срыв между отрезками — не продвижение и не тайм-аут: не копим spentMs (время боя ≠ поиск),
      // курсор и resume сохраняются — следующий вызов повторяет ту же точку, а не дрейфует и не skips.
      log('обход: тактический срыв — повторяю ту же точку', { region: plan.region, point: plan.i, to })
      break
    }
    to.spentMs = (to.spentMs || 0) + elapsed
    if (gameClock.now() >= deadline) {
      to.timeouts = (to.timeouts || 0) + 1
      // W13-1b: сохраняем до 3 полных заходов на боковые обходы полосы (fortress-search-resume),
      // но после 3+ подряд тайм-аутов без продвижения (>=24 бл.) на одной точке — сдвигаем курсор.
      if (to.timeouts >= 3 && gained < 24) {
        log('обход: точка региона пропущена после повторных тайм-аутов', { region: plan.region, point: plan.i, to, gained: Math.round(gained), timeouts: to.timeouts })
        notePassed(plan, to)
        plan.i++
        delete plan.walk
        if (plan.i >= plan.wps.length) {
          plan.done.push(plan.region)
          const next = gridNextRegion(plan, want, session) || nextRegion(plan)
          if (next) {
            plan.region = next
            plan.wps = stripesOf(next[0], next[1], bot.entity.position)
            plan.i = 0
          }
        }
      }
      save()
      break
    }
    if (/отрезка в толще/.test(String(r.stopped || ''))) {
      if (bot.entity.position.distanceTo(blindAnchor) < 6) blindStops++
      else { blindAnchor = bot.entity.position.clone(); blindStops = 1 }
      const enclosedNow = openDirections(bot).filter(o => o.clear >= 6).length < 2
      if (blindStops >= 2 || enclosedNow) {
        const br = await breakoutFromEnclosed()
        if (br.v && hit(br.v)) { v = br.v; stopped = null; save(); break }
        if (ctl.aborted || gameClock.now() >= deadline) break
        if (br.moved >= 6 || br.openNow) {
          blindStops = 0
          blocked = 0
          blindAnchor = bot.entity.position.clone()
          delete plan.walk
          save()
          continue
        }
        // W162 (w161-l25 s4@15м: 2× подряд «в толще: прорыв к открытому пространству не прошёл» на одной точке полосы):
        // сдвигаем курсор на следующую точку полосы, чтобы следующий вызов не бился в ту же глухую стену.
        notePassed(plan, to)
        plan.i++
        delete plan.walk
        save()
        stopped = 'в толще: прорыв к открытому пространству не прошёл'
        break
      }
    } else if (bot.entity.position.distanceTo(blindAnchor) >= 6) {
      blindAnchor = bot.entity.position.clone()
      blindStops = 0
    }
    if (r.stopped) blocked++
    else blocked = 0
    notePassed(plan, to)
    plan.i++
    delete plan.walk
    save()
    if (blocked >= 4) break
  }
  const inRings = !!(high && plan.rings && plan.rings.i < plan.rings.wps.length)
  return {
    v,
    stopped,
    plan: {
      origin: plan.origin,
      region: plan.region,
      regionsDone: plan.done.length,
      point: plan.i,
      of: plan.wps.length,
      ...(plan.passed && plan.passed.length ? { passed: plan.passed } : {}),
      ...(inRings ? { rings: plan.rings.i, ringsOf: plan.rings.wps.length } : {}),
      ...(exhausted ? { exhausted: true } : {}),
      next: inRings ? (plan.rings.wps[plan.rings.i] || null) : (plan.wps[plan.i] || null)
    }
  }
}

export { walkLine, regionOf, bastionRegions, sweep, axisScoreOf, openLeg, stripesOf }

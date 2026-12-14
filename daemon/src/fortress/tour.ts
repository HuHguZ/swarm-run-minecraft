'use strict'
import * as gameClock from '../game-clock'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { xyz } from '../movement'
import { seesBlock } from '../sight'
import * as worlds from '../worlds'
import { PLACE, log, look, rememberSpawner, placeOf } from './look'
import { legTo, keepBlocks, climbTo, climbWalk, needsBurnBail } from './legs'

// S1f: куда звать «пирог» и слух на обходе (вслепую): дуга спавнера в прорисовке (64 бл., F3) — пеленг; ифрит слышен (16 бл.,
// сторона по субтитру) — туда. Точка — leg бл. по направлению на высоте тела. null — подсказки нет.
function spawnerHint (bot, { leg = 20, skipYaws = [] }: any = {}) {
  const S: typeof import('../perception/senses') = require('../perception/senses')
  const me = bot.entity.position
  const range = 64 // дальность отрисовки блок-сущностей клиента: дальше «пирог» спавнера не показывает
  const arcs = S.pieArcs(bot, 'spawner', { range, fov: 30 })
  // W50: when the spawner is directly above or below the bot, pieArcs returns [{ all: true, center: null }].
  // Previously .find(a => a.center !== null) discarded this signal completely!
  if (arcs.length && arcs[0].all) {
    return { x: Math.round(me.x), z: Math.round(me.z), by: 'пирог', yaw: 0, width: 360, vertical: true }
  }
  const arc = arcs.find(a => a.center !== null && !skipYaws.some(y => Math.abs(((a.center - y + 540) % 360) - 180) < 20))
  if (arc) { const v = S.vecOf(arc.center); return { x: Math.round(me.x + v.x * leg), z: Math.round(me.z + v.z * leg), by: 'пирог', yaw: arc.center, width: arc.width } }
  const h = S.heard(bot, { sinceMs: 6000, match: /blaze/ })[0]
  if (h) { const p = S.hearPoint(bot, h); if (p) return { x: Math.round(p.x), z: Math.round(p.z), by: 'слух', dir: h.dir8, band: h.band } }
  return null
}

/** Ход вдоль моста: ось — больший разброс видимого кирпича в 16 бл. от ног, конец отрезка (24 бл.) — дальше от остановок (≥ 12). */
function axisLeg (pool, feet, visited, len = 24) {
  const near = pool.filter(p => Math.hypot(p.x - feet.x, p.z - feet.z) <= 16)
  if (near.length < 3) return null
  const spread = k => Math.max(...near.map(p => p[k])) - Math.min(...near.map(p => p[k]))
  const axis = spread('x') >= spread('z') ? 'x' : 'z'
  const far = p => visited.length ? Math.min(...visited.map(q => Math.hypot(p.x - q.x, p.z - q.z))) : Infinity
  const ends = [len, -len].map(d => axis === 'x' ? { x: feet.x + d, z: feet.z, axis } : { x: feet.x, z: feet.z + d, axis })
  const best = ends.reduce((a, b) => (far(b) > far(a) ? b : a))
  return far(best) >= 12 ? best : null
}

// Один кирпич памяти не задаёт ось моста. От закрытого взгляда сначала шаг
// на видимый пол с местом для тела, затем новый взгляд: никаких целей за стеной.
// One observed adjacent deck cell at a time; memory is committed only after actual arrival.
function deckLeg (bot, state: any, toward: any = null) {
  if (typeof bot.blockAt !== 'function') return null // макет без мира (тест прогресса обхода) — прежний подъём/обзор
  const at = bot.entity.position.floored()
  const key = p => [p.x, p.y, p.z].join(',')
  const near = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z) === 1 && Math.abs(a.y - b.y) <= 1
  state.seen ||= new Set(); state.blocked ||= new Set(); state.stack ||= []
  if (state.pending) {
    const last = state.pending
    if (at.equals(last.to)) { if (last.back) state.stack.pop(); else state.stack.push(last.from) }
    else state.blocked.add(key(last.to))
    state.pending = null
  }
  const open = b => b && seesBlock(bot, b) && b.boundingBox === 'empty' && !/lava|water|fire/.test(b.name)
  const deck = p => {
    const floor = bot.blockAt(p.offset(0, -1, 0))
    return floor && seesBlock(bot, floor) && floor.name === 'nether_bricks' && floor.boundingBox === 'block' &&
      open(bot.blockAt(p)) && open(bot.blockAt(p.offset(0, 1, 0)))
  }
  if (!deck(at)) return null
  state.seen.add(key(at))
  let to = null, back = false
  const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]]
  // The bearing only ranks equally short visible steps; deck() still checks each ray.
  if (toward) directions.sort((a, b) => (b[0] - a[0]) * (toward.x - at.x) + (b[1] - a[1]) * (toward.z - at.z))
  for (const [dx, dz] of directions) {
    for (const dy of [0, 1, -1]) {
      const q = at.offset(dx, dy, dz)
      if (state.seen.has(key(q)) || state.blocked.has(key(q)) || !deck(q)) continue
      if (dy === 1 && !open(bot.blockAt(at.offset(0, 2, 0)))) continue
      to = q; break
    }
    if (to) break
  }
  if (!to) {
    const parent = state.stack[state.stack.length - 1]
    if (!parent || !near(at, parent) || state.blocked.has(key(parent)) || !deck(parent)) return null
    to = parent; back = true
  }
  state.pending = { from: at, to, back }
  return { floor: to.offset(0, -1, 0), back }
}

// ND_BLZ_SEEK2=1 (поток blz 21.10): ход по палубе крепости длинными отрезками, как игрок бежит по мосту. deckLeg шагал по одной
// клетке (шаг + взгляд на 64), обходил в глубину каждую ветку и не выбирал направление (bz06-s19-2: 323 шага палубы, 164 клетки — спавнер
// не найден). Здесь: обход в ширину по клеткам палубы, видимым сейчас или раньше (кирпичный пол, верхняя грань в прицеле; ноги и голова —
// пусто, без лавы/огня), цель — дальняя новая клетка: ново (от прежних взглядов), ближе к подсказке (пирог F3, видимые ифриты, слух),
// край видимого (дальше палуба не видна) — плюс, длина хода — минус. Один ход — до 64 бл. обычным путём по видимому полу.
function deckLong (bot, state: any, views, hint) {
  if (typeof bot.blockAt !== 'function') return null
  const { blockSeen }: typeof import('../pick') = require('../pick')
  const key = p => `${p.x},${p.y},${p.z}`
  state.floors ||= new Set(); state.notFloor ||= new Set()
  let rays = 0
  const empty = b => !!b && b.boundingBox === 'empty' && !/lava|water|fire/.test(b.name)
  const floorOk = c => {
    const f = c.offset(0, -1, 0), k = key(f)
    if (state.notFloor.has(k)) return false
    const b = bot.blockAt(f)
    if (!b || (!/^nether_brick/.test(b.name) && b.name !== 'soul_sand') || /fence/.test(b.name) || b.boundingBox !== 'block') return false
    if (!state.floors.has(k)) {
      if (rays >= 700) return null // луч не проверен — край известного
      rays++
      if (!blockSeen(bot, f, { range: 64 })) return null
      state.floors.add(k)
    }
    return empty(bot.blockAt(c)) && empty(bot.blockAt(c.offset(0, 1, 0)))
  }
  const start = bot.entity.position.floored()
  if (floorOk(start) !== true) return null
  const me = bot.entity.position
  const seen = new Map([[key(start), { c: start, L: 0 }]])
  const queue = [start], cells = []
  while (queue.length && seen.size < 1600) {
    const c = queue.shift(), L = seen.get(key(c)).L
    let edge = false
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, 1, -1]) {
        const q = c.offset(dx, dy, dz)
        if (seen.has(key(q))) break
        if (Math.hypot(q.x - start.x, q.z - start.z) > 64) continue
        if (dy === 1 && !empty(bot.blockAt(c.offset(0, 2, 0)))) continue
        const ok = floorOk(q)
        if (ok === null) { edge = true; continue }
        if (!ok) continue
        seen.set(key(q), { c: q, L: L + 1 }); queue.push(q); break
      }
    }
    cells.push({ c, L, edge })
  }
  let best = null, bestScore = -Infinity
  for (const { c, L, edge } of cells) {
    if (L < 4) continue
    const feet = c.offset(0.5, 0, 0.5)
    const novel = Math.min(40, ...views.map(v => Math.hypot(v.x - feet.x, v.z - feet.z)))
    const openSky = empty(bot.blockAt(c.offset(0, 2, 0))) && empty(bot.blockAt(c.offset(0, 3, 0)))
    const gainRaw = hint ? Math.hypot(hint.x - me.x, hint.z - me.z) - Math.hypot(hint.x - feet.x, hint.z - feet.z) : 0
    // Allow crossing a visited intersection when moving >=8 bl. closer to an active F3 pie spawner or live blaze!
    if (novel < 5 && !(hint && gainRaw >= 8 && novel >= 2)) continue
    const gain = hint?.by === 'пирог' ? gainRaw * 1.8 : hint?.by === 'ифрит' ? gainRaw * 1.5 : gainRaw
    // W188 (w187-l25 s1@27..41м на y=53..57): поощряем подъём по лестницам на верхние палубы крепости (y<=76),
    // где стоят открытые мосты и тронный зал с ифритами.
    const deckRise = c.y > start.y && c.y <= 76 ? Math.min(8, (c.y - start.y) * 2) : 0
    const score = novel + gain + (edge ? 4 : 0) + (openSky ? 8 : 0) + deckRise - 0.15 * L
    if (score > bestScore) { bestScore = score; best = { floor: c.offset(0, -1, 0), L, novel: Math.round(novel), gain: Math.round(gain), edge, openSky } }
  }
  if (best) best.cells = cells.length
  return best
}

function continuationSupply (bot) {
  const picks: Record<string,number> = {}
  for (const i of bot.inventory?.items() || []) if (/pickaxe$/.test(i.name)) {
    const max = i.maxDurability || bot.registry?.itemsByName?.[i.name]?.maxDurability
    picks[i.name] = (picks[i.name] || 0) + (max ? Math.max(0,max-(i.durabilityUsed || 0)) : 1) * i.count
  }
  return { blocks:(require('../sealed') as typeof import('../sealed')).fillerCount(bot),picks }
}

// The local visible floor is only one route: remembered brick and a straight
// bridge row can justify opening the next section, never its hidden contents.
function continuationPlan (session, v: any = {}) {
  if (process.env.ND_FORTRESS_CONTINUE === '0') return null
  const contCause = process.env.ND_BLZ_CONT_CAUSE !== '0'
  const bot = session.bot, me = bot.entity.position, here = worlds.worldOf(bot)
  const frontier = session._ndFortressFrontier
  if (here !== 'the_nether' || frontier?.world !== here) return null
  const vec = k => new Vec3(...(String(k).replace(/[()]/g,'').split(',').map(Number) as [number, number, number]))
  const points = [...frontier.bricks].map(vec).filter(p => [p.x,p.y,p.z].every(Number.isFinite))
  const views = session._ndTourVisited?.world === here ? session._ndTourVisited.views || [me] : [me]
  const { blocks,picks } = continuationSupply(bot)
  const nearest = Math.min(v.blazes?.nearest ?? Infinity, v.routeThreat ?? Infinity)
  // ND_BLZ_CONT_CAUSE=1: своя коробка (seal после отказа штрека) — не угроза; иначе «boxed → covered → штрек → коробка» по кругу.
  const covered = (!contCause && !!v.boxed) || nearest <= (session._ndFortressContinue?.covered ? 32 : 24)
  const threat = JSON.stringify([covered, nearest <= 16])
  const routes = session._ndFortressContinue?.world === here ? session._ndFortressContinue.routes : new Map()
  const candidates = new Map()
  const add = (to, source) => {
    const feet = to.offset(.5,1,.5), distance = feet.distanceTo(me)
    const novel = Math.min(...views.map(p => p.distanceTo(feet)))
    if (distance > 48 || novel < 8 || to.y + 1 < me.y - 1) return
    const key = to.toString(), mark = routes.get(key)
    // ND_BLZ_CONT_CAUSE=1: отказ помнится по причине (место тела, снабжение, угроза), а не по числу увиденного кирпича: каждый взгляд
    // добавлял кирпич, и все отказанные цели снова считались новыми (bz08-s17-1: 565 вызовов continue за 510 с, кирки съедены).
    if (mark && (contCause || mark.revision === frontier.bricks.size) && me.distanceTo(mark.origin) < 8 &&
        blocks <= mark.blocks && Object.entries(picks).every(([name,left]) => left <= (mark.picks[name] || 0)) && threat === mark.threat) return
    // shortcut: prior ETA for two brick cuts and one floor (three cover blocks)
    // per step; replace with continuation receipts when enough native legs exist.
    const { DIG, C }: typeof import('../nether-grid') = require('../nether-grid')
    const steps = Math.abs(to.x + .5 - me.x) + Math.abs(to.z + .5 - me.z)
    const seconds = steps * (.25 + 2 * DIG[C.STONE] + (covered ? 3 : 1) * 1.4) + Math.abs(feet.y - me.y) * 1.3
    if (!candidates.has(key)) candidates.set(key, { key, to, source, covered, seconds, blocks, picks, threat })
  }
  for (const p of points) add(p, 'seen brick')
  // Only rows actually seen, or walked on, vote for an axis; no seed/structure NBT.
  const deck = session._ndDeckTour?.world === here ? [...(session._ndDeckTour.seen || [])].map(k => vec(k).offset(0,-1,0)) : []
  for (const axis of ['x','z']) {
    const cross = axis === 'x' ? 'z' : 'x', rows = new Map()
    for (const p of deck.length ? deck : points) {
      const k = `${p.y},${p[cross]}`
      if (!rows.has(k)) rows.set(k, [])
      rows.get(k).push(p)
    }
    for (const row of rows.values()) {
      row.sort((a,b) => a[axis]-b[axis])
      if (row.length < 3 || row.at(-1)[axis]-row[0][axis] < 3) continue
      if (row.some((p,i) => i && p[axis]-row[i-1][axis]>1)) continue
      for (const [p, sign] of [[row[0],-1],[row.at(-1),1]]) {
        if (p.distanceTo(me) > 24) continue
        const to = p.clone(); to[axis] += sign * 8
        add(to, 'bridge axis')
      }
    }
  }
  // ND_BLZ_CONT_CAUSE: отсюда ход того же рода (штрек/поверху) уже не сдвинул тело — другие цели того же рода ту же причину не
  // меняют (bz13-s17-3: 220 вызовов continue с одной клетки, каждый к новому кирпичу, штрек «на открытом» не начинался).
  const stuck = contCause && session._ndFortressContinue?.world === here ? session._ndFortressContinue.stuck : null
  const stuckSame = c => !!stuck && me.distanceTo(stuck.origin) < 2 && stuck.covered === c.covered && stuck.blocks >= blocks &&
    Object.entries(picks).every(([name,left]) => left <= (stuck.picks[name] || 0)) && stuck.threat === threat
  return [...candidates.values()].filter(c => !stuckSame(c)).sort((a,b) => a.seconds-b.seconds)[0] || null
}

async function continueFortress (session, ctl, { deadline, planOnly = false, planKey = null, maxCostSeconds = Infinity }: any = {}) {
  const bot = session.bot, here = worlds.worldOf(bot), start = bot.entity.position.clone()
  if (session._ndFortressFrontier?.world !== here) session._ndFortressFrontier = { world: here, bricks: new Set(), blocked: new Map() }
  if (session._ndFortressContinue?.world !== here) session._ndFortressContinue = { world: here, routes: new Map() }
  const frontier = session._ndFortressFrontier
  const observe = () => {
    const v = look(bot, session.mcData, { radius:64 })
    const foes = (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius:32 }).filter(e => /^(blaze|ghast|skeleton|wither_skeleton|piglin_brute|hoglin|zoglin)$/.test(e.name))
    const bands = { рядом:3,близко:6,средне:12,далеко:20 } // senses.BAND_MID: coarse sound, never a hidden position
    v.routeThreat = Math.min(Infinity,...foes.map(e => e.seen ? e.dist : e.lastPos ?
      bot.entity.position.distanceTo(new Vec3(e.lastPos.x,e.lastPos.y,e.lastPos.z)) : bands[e.heard?.band]).filter(Number.isFinite))
    const cover: typeof import('../nether-cover') = require('../nether-cover'), feet = bot.entity.position.floored()
    if (typeof cover.around === 'function') v.boxed = cover.around(bot,[feet,feet.offset(0,1,0)]).open.length === 0
    for (const p of v.seenList || []) frontier.bricks.add(p.toString())
    for (const sp of v.spawners || []) rememberSpawner(session,sp)
    return v
  }
  let v = observe()
  const revision = frontier.bricks.size, plan = continuationPlan(session,v)
  session._ndFortressContinue.covered = !!plan?.covered
  const out = extra => ({ frontierRevision:frontier.bricks.size, at:xyz(bot.entity.position), ...extra })
  if (planOnly) return out({ plan, spawners:v.spawners })
  if (!plan || v.spawners?.length || ctl.aborted) return out({ advanced:false, continuationTried:0, frontierExhausted:!plan })
  if ((planKey && planKey !== plan.key) || plan.seconds > maxCostSeconds) return out({ advanced:false, continuationTried:0, changed:true })
  const bore = () => (require('../nether-cover') as typeof import('../nether-cover')).closedBore(session,ctl,plan.to,{ deadline,maxSteps:24,adjacent:true,minY:Math.floor(start.y),onOpen:observe })
  // ND_BLZ_CONT_CAUSE=1: на палубе крепости (видимый кирпичный пол под ногами) — ход по мосту, угроза — цена, а не штрек: штрек с моста
  // не начинается («на открытом: ни вниз, ни в стену» → коробка на месте → откопка → снова), кирки и блоки уходят впустую.
  const floor = process.env.ND_BLZ_CONT_CAUSE !== '0' ? bot.blockAt?.(bot.entity.position.floored().offset(0,-1,0)) : null
  const onDeck = !!floor && /^nether_brick/.test(floor.name) && seesBlock(bot, floor)
  let w = await (plan.covered && !onDeck ? bore() : climbTo(session,ctl,plan.to,deadline)).catch(e => ({ ok:false,error:e.message }))
  if (!plan.covered && !onDeck && !w.ok && !w.fought && !ctl.aborted && gameClock.now()<deadline) w = await bore().catch(e=>({ok:false,error:e.message}))
  v = observe()
  // ND_BLZ_CONT_CAUSE=1: новый кирпич в глазах без шага тела — не продвижение (Codex D1).
  const advanced = bot.entity.position.distanceTo(start) >= 8 || process.env.ND_BLZ_CONT_CAUSE === '0' && frontier.bricks.size > revision
  if (!session._ndTourVisited || session._ndTourVisited.world !== here) session._ndTourVisited = { world:here,points:[],views:[] }
  const visited = session._ndTourVisited
  if (visited.points.every(p => p.distanceTo(bot.entity.position)>=8)) visited.points.push(bot.entity.position.clone())
  visited.views ||= []
  if (visited.views.every(p => p.distanceTo(bot.entity.position)>=.8)) visited.views.push(bot.entity.position.clone())
  // Record the resulting cause: our own spent blocks cannot reopen this refusal.
  if (process.env.ND_BLZ_CONT_CAUSE !== '0') session._ndFortressContinue.stuck = bot.entity.position.distanceTo(start) < 1
    ? { origin: start.clone(), covered: !!plan.covered, ...continuationSupply(bot), threat: plan.threat } : null
  session._ndFortressContinue.routes.set(plan.key,{ origin:bot.entity.position.clone(),revision:frontier.bricks.size,
    ...continuationSupply(bot),
    threat:JSON.stringify([!!v.boxed || Math.min(v.blazes?.nearest ?? Infinity,v.routeThreat ?? Infinity) <= (plan.covered ? 32 : 24),
      Math.min(v.blazes?.nearest ?? Infinity,v.routeThreat ?? Infinity)<=16]) })
  log('продолжение', { source:plan.source,to:xyz(plan.to),covered:plan.covered,seconds:plan.seconds,advanced,moved:bot.entity.position.distanceTo(start),ok:w.ok,error:w.error || w.why })
  return out({ advanced,continuationTried:1,explored:visited.points.length,spawners:v.spawners,blazes:v.blazes,receipt:w })
}

function viewLeg (bot, visited, { toward = null, blocked = null, seenBricks = [], bearingDeck = false }: any = {}) {
  const { blockSeen }: typeof import('../pick') = require('../pick')
  const me = bot.entity.position
  const open = b => b && b.boundingBox === 'empty' && !/lava|water|fire/.test(b.name)
  let best = null
  let bestPrice = -Infinity
  const near = bearingDeck || typeof bot.findBlocks !== 'function' ? [] : bot.findBlocks({ matching: b => b.boundingBox === 'block', maxDistance: 16, count: 512 })
  const range = seenBricks.length ? 32 : 16
  // В толще лимит ближайших 512 блоков выбирает почти одну породу под ногами.
  // Поверхности моста, уже видимые в выбранном направлении, тоже годятся для обхода стены.
  for (const p of [...seenBricks, ...near]) {
    if (p.distanceTo(me) > range) continue
    if (bearingDeck && Math.hypot(me.x - toward.x, me.z - toward.z) - Math.hypot(p.x + .5 - toward.x, p.z + .5 - toward.z) < 4) continue
    const b = bot.blockAt(p)
    if (!b?.shapes?.some(s => s[0] === 0 && s[2] === 0 && s[3] === 1 && s[4] === 1 && s[5] === 1)) continue
    const body = [1, 2].map(dy => bot.blockAt(p.offset(0, dy, 0)))
    if (!body.every(open) || !body.every(b => seesBlock(bot, b))) continue
    const feet = p.offset(0.5, 1, 0.5)
    if (feet.distanceTo(me) < 0.8 || !blockSeen(bot, p, { range })) continue
    const novel = Math.min(...visited.map(q => Math.hypot(feet.x - q.x, feet.z - q.z)))
    if (blocked && (novel < 0.8 || blocked.get(p.toString()) === [b, ...body].map(b => b.name).join(','))) continue
    const gain = toward ? me.distanceTo(toward) - feet.distanceTo(toward) : 0
    const price = novel + gain - feet.distanceTo(me) * 0.25 - Math.max(0, me.y - feet.y - 3) * 2
    if (price > bestPrice) { best = p; bestPrice = price }
  }
  return best
}

/** S1f: два пеленга F3-yaw развёрнуты больше чем на 110° — цель между точками взгляда (почти над/под телом). */
const hintFlipped = (a, b) => Math.abs(((b - a + 540) % 360) - 180) > 110

async function tour (session, ctl, { deadline, hops = 8, pie = false, advance = false }: any = {}) {
  const bot = session.bot
  const mcData = session.mcData
  const here = worlds.worldOf(bot)
  // Остановки обхода — между вызовами (тот же мир): следующий заход идёт дальше по мосту, а не туда же.
  if (!session._ndTourVisited || session._ndTourVisited.world !== here) session._ndTourVisited = { world: here, points: [] }
  const visited = session._ndTourVisited.points
  const path = []
  let pillars = 0
  let axes = 0
  let hinted = 0
  let lastHint = null
  let verticals = 0
  let stuckAt = null
  let deckSteps = 0
  let farHops = 0
  if (session._ndDeckTour?.world !== here) session._ndDeckTour = { world: here }
  const deck = session._ndDeckTour
  const activeFrontier = process.env.ND_FORTRESS_FRONTIER !== '0' && typeof bot.findBlocks === 'function' && typeof bot.blockAt === 'function'
  if (session._ndFortressFrontier?.world !== here) session._ndFortressFrontier = { world: here, bricks: new Set(), blocked: new Map() }
  const frontier = session._ndFortressFrontier
  const start = bot.entity.position.clone()
  let frontierTried = 0, frontierExhausted = false
  let blazePeeked = false
  let peakBlazes = 0
  let peakBlazeNearest = Infinity
  let heardBlazes = 0
  if (session._ndFortressBadPicks?.world !== here) session._ndFortressBadPicks = { world: here, set: new Set() }
  const badPicks: Set<string> = session._ndFortressBadPicks.set
  const approachFar = async far => {
    farHops++
    const from = bot.entity.position.clone()
    let w = await climbTo(session, ctl, far, deadline)
    if (!w.ok && !w.fought && !ctl.aborted && gameClock.now() < deadline && bot.entity.position.distanceTo(from) < 4) {
      w = await legTo(session, ctl, far.x, far.z, deadline, { preserveIron: false })
    }
    const at = bot.entity.position
    const moved = Math.round(at.distanceTo(from))
    // W106/s25: четыре хода на 4–6 блоков вверх и вбок, z=30–31 при цели z=94.
    // Соседние кирпичи того же пролёта требуют смены точки подхода, а не новой копки отсюда.
    const gain = from.distanceTo(far) - at.distanceTo(far)
    if (!w.fought && !ctl.aborted) {
      frontier.failedBrick = !w.ok && gain < 2 ? { at: at.clone(), to: far } : null
      if (moved < 2 && !w.ok) badPicks.add(far.toString())
    }
    const receipt = { to: xyz(far), ok: w.ok, moved, gain: Math.round(gain * 10) / 10, error: w.ok ? undefined : w.error }
    path.push({ far: true, ...receipt })
    log('обход: к дальнему кирпичу', { from: xyz(from), ...receipt })
  }
  // Short observation steps also matter on the next call, without earning the
  // separate eight-block exploration credit. Keep a bounded recent history.
  const views = (session._ndTourVisited.views ||= [])
  const lookNow = () => {
    if (views.every(p => p.distanceTo(bot.entity.position) >= 0.8)) {
      views.push(bot.entity.position.clone())
      if (views.length > 256) views.shift()
    }
    const v: any = look(bot, mcData, { radius: 64 })
    if (activeFrontier) for (const p of v.seenList || []) frontier.bricks.add(p.toString())
    for (const sp of v.spawners || []) rememberSpawner(session, sp)
    if (v.blazes && v.blazes.seen > 0) {
      peakBlazes = Math.max(peakBlazes, v.blazes.seen)
      if (typeof v.blazes.nearest === 'number') peakBlazeNearest = Math.min(peakBlazeNearest, v.blazes.nearest)
    }
    try {
      const h = (require('../perception/senses') as typeof import('../perception/senses')).heard(bot, { sinceMs: 8000, match: /blaze/ })
      if (h && h.length) heardBlazes = Math.max(heardBlazes, h.length)
    } catch {}
    console.log('[fortress] обход', JSON.stringify({ gameMs: gameClock.now(), at: xyz(bot.entity.position), seen: v.seen, spawners: (v.spawners || []).length, blazes: v.blazes }))
    return v
  }
  let v: any = lookNow()
  const revision0 = frontier.bricks.size
  let still = 0
  let lastAt = null
  for (let i = 0; i < hops && !v.spawners && !ctl.aborted && gameClock.now() < deadline; i++) {
    const me = bot.entity.position
    if (advance && (me.distanceTo(start) >= 8 || frontier.bricks.size > revision0)) break
    // S1f: три остановки подряд без сдвига (s1f-C1-1: 14 «остановок» на одном месте моста, блоков 0) — обход кончен.
    still = lastAt && me.distanceTo(lastAt) < 0.8 ? still + 1 : 0
    lastAt = me.clone()
    if (still >= 3) { path.push({ stuck: true, at: xyz(me) }); break }
    // W74 (w73-l3 s1@56..73м): не ломать последнюю кирку в обходе крепости без дерева на крафт новой —
    // при <= 18 взмахов и без материалов на новую кирку выходим заранее, сохранив кирку на путь к стеблям/порталу.
    if (!advance && i > 0) {
      try {
        const TN: typeof import('../tunnel') = require('../tunnel')
        const pickSwings = (typeof TN.lowUses === 'function' ? TN.lowUses(bot) : 0) + (typeof TN.highPickUses === 'function' ? TN.highPickUses(bot) : 0)
        const invItems = bot.inventory?.items?.() || []
        const planksN = invItems.filter((it: any) => /_planks$/.test(it?.name || '')).reduce((n: number, it: any) => n + (it.count || 0), 0)
        const stemsN = invItems.filter((it: any) => /_(log|stem|wood|hyphae)$/.test(it?.name || '')).reduce((n: number, it: any) => n + (it.count || 0), 0)
        const sticksN = invItems.filter((it: any) => it?.name === 'stick').reduce((n: number, it: any) => n + (it.count || 0), 0)
        const stoneN = invItems.filter((it: any) => /^(cobblestone|blackstone|cobbled_deepslate)$/.test(it?.name || '')).reduce((n: number, it: any) => n + (it.count || 0), 0)
        const canCraftPick = (sticksN >= 2 || planksN >= 2 || stemsN >= 1) && (stoneN >= 3 || planksN + 4 * stemsN >= 5)
        if (pickSwings > 0 && pickSwings <= 18 && !canCraftPick) {
          log('обход: берегу последнюю кирку без дерева — выхожу до поломки', { swings: pickSwings, at: xyz(me) })
          path.push({ pickReserve: true, swings: pickSwings, at: xyz(me) })
          break
        }
      } catch {}
    }
    // S1f: ифриты видны рядом (≤ 16) или хп < 14 — обход с «пирогом» кончен: дальше бой ведёт blaze (коробка с окном, щит, отдых),
    // а не шаг по пеленгу под шары (s1f-H1-2: подсказки довели к спавнеру на 4 бл., огонь ифритов — смерть на 3.7 мин). ND_TOUR_STOP=0 — прежнее.
    // W50: if hp>=16 and blaze is 11..16 bl. away while F3 pie sees the spawner right ahead, take 1 quick peek step to register the spawner!
    if (here === 'the_nether' && typeof needsBurnBail === 'function' && needsBurnBail(bot)) {
      path.push({ burnAbort: true, hp: Math.round(bot.health ?? 0), at: xyz(me) })
      break
    }
    const protectedFromStray = v.blazes && (require('../blaze/targets') as typeof import('../blaze/targets')).isolatedRangedBlaze(
      (require('../blaze/potions') as typeof import('../blaze/potions')).hasEffect(bot, 'fire_resistance'), v.blazes.seen, v.blazes.nearest)
    const closeBlazeStop = !!(v.blazes && !protectedFromStray && (v.blazes.nearest <= 10 || (v.blazes.nearest <= 16 && ((bot.health ?? 20) < 16 || blazePeeked || spawnerHint(bot)?.by !== 'пирог'))))
    if (pie && process.env.ND_TOUR_STOP !== '0' && (closeBlazeStop || (bot.health ?? 20) < 14)) { path.push({ handover: true, blazes: v.blazes, hp: Math.round(bot.health ?? 0) }); break }
    if (pie && v.blazes && v.blazes.nearest <= 16 && !closeBlazeStop) blazePeeked = true
    await keepBlocks(session, ctl)
    if (visited.every(p => p.distanceTo(me) >= 8)) visited.push(me.clone())
    const fortRec = session?.journal ? placeOf(session, PLACE) : null
    const deepFromFort = !!(fortRec && worlds.worldOfRecord(fortRec) === here && Math.hypot(me.x - fortRec.x, me.z - fortRec.z) >= 24)
    if (v.seen >= 4 && me.y >= 46 && me.y <= 78 && (me.distanceTo(start) >= 8 || deepFromFort)) {
      session._ndFortressDeepest = { world: here, pos: me.clone() }
    }
    const overhead = (v.seenList || []).filter(p => p.y >= me.y + 2 && Math.hypot(p.x - me.x, p.z - me.z) <= 2)
      .sort((a, b) => a.y - b.y)[0]
    const seek2Default = process.env.ND_BLZ_SEEK2 !== '0'
    const lead = !overhead && pie && hinted < 16 && process.env.ND_TOUR_PIE !== '0' ? spawnerHint(bot) : null
    // Прямой ход по этому пеленгу не приблизил к цели. Следующий вызов тоже
    // начинает с боковой видимой точки обзора, пока тело у того же препятствия.
    const failedBearing = frontier.failedBearing
    const failedBrick = !lead && !advance && !v.blazes && frontier.failedBrick && me.distanceTo(frontier.failedBrick.at) < 8
      ? frontier.failedBrick.to : null
    const otherApproach = p => !badPicks.has(p.toString()) && (!failedBrick || p.distanceTo(failedBrick) >= 8)
    const reroute = !!failedBrick || (lead?.by === 'пирог' && failedBearing && me.distanceTo(failedBearing.at) < 4 &&
      Math.abs(((lead.yaw - failedBearing.yaw + 540) % 360) - 180) <= 30)
    // W50: enable deckLong (fast 15–64 bl. bridge strides toward F3 pie / blazes / open-sky decks) BY DEFAULT
    // when standing on fortress deck (!advance), replacing the 1-block-at-a-time DFS deckLeg snail!
    if (seek2Default && !advance && !overhead && !reroute) {
      // Подсказка хода по палубе: пирог/слух (spawnerHint), иначе видимые ифриты (висят у спавнера ±4).
      const far = (v.blazeList || []).filter(b => b.distanceTo(me) > 6).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]
      const hint = lead || (pie ? spawnerHint(bot) : null) || (far ? { x: far.x, z: far.z, by: 'ифрит' } : null)
      const long = deckLong(bot, deck, views.length ? views : [me], hint)
      if (long) {
        const before = me.clone()
        const w = await climbWalk(session, ctl, long.floor, deadline, { exact: true })
        const moved = Math.round(bot.entity.position.distanceTo(before) * 10) / 10
        path.push({ deckLong: true, to: xyz(long.floor), L: long.L, novel: long.novel, gain: long.gain, edge: long.edge, by: hint?.by, ok: w.ok, moved, error: w.ok ? undefined : w.error })
        log('палуба: ход', { to: xyz(long.floor), L: long.L, cells: long.cells, novel: long.novel, gain: long.gain, edge: long.edge, by: hint?.by, ok: w.ok, moved, error: w.ok ? undefined : w.error })
        // Не дошёл и не сдвинулся — клетка-цель не годится до нового взгляда (иначе тот же ход по кругу).
        if (!w.ok && moved < 1) deck.notFloor.add(`${long.floor.x},${long.floor.y},${long.floor.z}`)
        if (w.ok || moved >= 1) deckSteps += long.L
        v = lookNow()
        continue
      }
    }
    // SEEK2 + W66 (w65-l3 s3@85м,97м: 306с и 300с на 9 остановок в квадрате 30×40 из-за deckLeg с i-- при ND_BLZ_SEEK2 по умолчанию!):
    // длинный ход по палубе (deckLong) уже включён по умолчанию (seek2Default) — не откатываться в 1-блочный DFS deckLeg, идти к far/viewLeg!
    const adjacent = (seek2Default && !advance) ? null : deckLeg(bot, deck, lead)
    if (adjacent) {
      const w = await climbWalk(session, ctl, adjacent.floor, deadline, { exact: true })
      path.push({ deck: true, back: adjacent.back, to: xyz(adjacent.floor), ok: w.ok, error: w.ok ? undefined : w.error })
      v = lookNow()
      if (w.ok) deckSteps++
      if (deckSteps >= hops * 64) break
      i--
      continue
    }
    // S1f (вслепую): «пирог» F3 показывает спавнер в прорисовке или ифрит слышен — сперва туда, отрезком по пеленгу (до 16 раз).
    const hint = !overhead && pie && hinted < (seek2Default ? 16 : 6) && process.env.ND_TOUR_PIE !== '0' ? lead || spawnerHint(bot) : null
    // Пеленг «пирога» развернулся (> 110°) после короткого отрезка — спавнер почти над/под нами (s1f-A2-3, сид 7777…: тело на y 50–52
    // ходило туда-сюда под тронным залом, спавнер −85,77,60 — в 3–5 бл. по горизонтали и 25 выше). Тронный зал — наверху крепости
    // (палубы 48–90): столбом вверх к палубе и взгляд, а не новый отрезок по пеленгу.
    // Ход по подсказке не сдвинул тело (sr-e-1 10.10: y 46 под крепостью, 12 подсказок подряд «ok:false» с одного места) —
    // тоже сперва к палубе (столб, копка вверх), а не тот же отрезок.
    const hintStuck = !!hint && !!stuckAt && me.distanceTo(stuckAt) < 3
    // Застрявшая подсказка — к палубе только с высоты мостов (sr-h-2 10.10: подъём с y 62 кончился падением на 28 и спуском
    // вызов за вызовом до 21, под лавовое море).
    if (hint && ((hint.by === 'пирог' && (hint.vertical || (lastHint && hintFlipped(lastHint.yaw, hint.yaw) && me.distanceTo(lastHint.at) < 30))) || (hintStuck && me.y >= 45 && me.y < 64)) && verticals < 2) {
      stuckAt = null
      verticals++
      const fy = Math.floor(me.y)
      if (fy >= 72) {
        // W50: above the fortress deck band (y>=72) with spawner directly below — descend safely instead of pillaring into Nether ceiling!
        const D: typeof import('../endportal-descent') = require('../endportal-descent')
        let downSteps = 0
        for (let ds = 0; ds < 10 && Math.floor(bot.entity.position.y) > 64 && !ctl.aborted && gameClock.now() < deadline; ds++) {
          const st = await D.stairStep(session, ctl, ds % 4, { careful: true, noDrop: true, early: true }).catch(() => ({ moved: false }))
          if (!st?.moved) break
          downSteps++
        }
        path.push({ vertical: true, down: downSteps, from: fy, y: Math.floor(bot.entity.position.y), ok: downSteps > 0 })
        log('обход: спавнер под нами — спускаюсь к палубе', { from: fy, y: Math.floor(bot.entity.position.y), downSteps })
        lastHint = null
        v = lookNow()
        continue
      }
      const up = Math.max(4, Math.min(28, (fy < 64 ? Math.max(fy + 16, 68) : fy + 12) - fy))
      const t = await (require('../build') as typeof import('../build')).towerUp(bot, ctl, up, { sneak: true }).catch(e => ({ ok: false, reason: e.message }))
      // Столб упёрся в потолок коридора (sr-d-1 10.10: «вверх 16» дал +2..3 — пеленг метался −137↔−155, спавнер не найден за
      // 30 мин): как игрок — копать потолок над головой и ставить блок под ноги до палубы.
      const left = fy + up - Math.floor(bot.entity.position.y)
      if (left > 2 && Math.floor(bot.entity.position.y) >= fy && !ctl.aborted) {
        const d = await (require('../build') as typeof import('../build')).digUp(bot, ctl, { blocks: left, mcData }).catch(e => ({ dug: 0, stopped: e.message }))
        path.push({ digUp: d.dug, stopped: d.stopped, y: Math.floor(bot.entity.position.y) })
      }
      path.push({ vertical: true, up, from: fy, y: Math.floor(bot.entity.position.y), ok: t && t.ok, error: t && t.ok ? undefined : t && t.reason })
      log('обход: спавнер над/под нами — вверх', { from: fy, up, y: Math.floor(bot.entity.position.y), yaws: [lastHint && lastHint.yaw, hint.yaw], stuck: hintStuck })
      lastHint = null
      v = lookNow()
      continue
    }
    // SEEK2: пирога нет — к дальнему от портала видимому кирпичу (новому для обхода), длинным ходом: при первом взгляде трон обычно ещё
    // в 60–160 бл. (правда d1-world по 21 прогону, медиана ~105), а точки обзора в 16 бл. кружили у первого кирпича. Дальше — снова
    // взгляд: крепость открывается по мере хода, пирог загорается в 64 бл. от спавнера.
    // W51 (w50-l25-ne-run slot-2: 40 hops in 20-bl. netherrack patch) + W60 (w59-l25-ne-run slot-1: burned 4 hops on netherrack
    // before stepping onto visible fortress): enable far-brick leap after 3 frontier steps (or after 1 step when >=6 bricks
    // are already visible >=20 bl. away), and blacklist unreachable bricks in badPicks.
    const earlyFarBrick = seek2Default && !advance && frontierTried >= 1 && (v.seen || 0) >= 6
    const farMinDist = frontierTried >= 3 || process.env.ND_BLZ_SEEK2 === '1' ? 10 : 20
    if ((process.env.ND_BLZ_SEEK2 === '1' || (seek2Default && !advance && frontierTried >= 3) || earlyFarBrick) && !overhead && !hint && !(v.blazeList || []).length) {
      const portal = placeOf(session, worlds.portalKey('the_nether'))
      const P = portal && worlds.worldOfRecord(portal) === here ? portal : start
      const fresh = (v.seenList || []).filter(p => otherApproach(p) && p.distanceTo(me) > farMinDist && visited.every(q => Math.hypot(p.x - q.x, p.z - q.z) >= 12))
      const farScore = p => Math.hypot(p.x - P.x, p.z - P.z) + (p.y >= 58 && p.y <= 76 ? 14 : 0)
      const far = fresh.sort((a, b) => farScore(b) - farScore(a))[0]
      if (far && farHops < 8) {
        await approachFar(far)
        v = lookNow()
        continue
      }
    }
    // SEEK2: пирог F3 показал спавнер (в 64 бл.) — сразу отрезком по пеленгу (ветка подсказки ниже), а не точками обзора в 16 бл.:
    // они кружили в 15×15 бл. в 35 бл. от трона (bz13-s17-1: 3 обхода по 14 остановок, спавнер так и «не виден»).
    // SEEK2: видимые ифриты дальше 12 бл. (висят у спавнера) — к ним веткой ниже, а не точками обзора (bz13-s17-1: ифрит в 52 бл.
    // при первом взгляде, обход остался у первого кирпича).
    // W41 (w40-l25-ne-run s1/s2: обход 9/4 остановок кружил в viewLeg 16 бл., не выходя на пеленг пирога/ифритов/длинный мост):
    // когда !advance — уступаем activeFrontier подтверждённому пеленгу F3-пирога («пирог»), видимым ифритам (>12 бл.)
    // и дальнему видимому кирпичу моста (>=16 бл.) после 3 микро-шагов viewLeg (контракты fortress-frontier полностью сохранены).
    // W51 (w50-l25-ne-run slot-2 seq 43/185: 40 hops stuck in 20-bl. patch with explored=5 when v.seenList had no >=16 bl. brick):
    // cap activeFrontier to 3 viewpoint steps in !advance mode so tour escalates to deckLong / climbTo / legTo / axisLeg / towerUp!
    const blazeLead = (v.blazeList || []).some(b => b.distanceTo(me) > 12)
    const pieLead = !advance && hint?.by === 'пирог'
    const farBrickLead = !advance && frontierTried >= 3 && (v.seenList || []).some(p => p.distanceTo(me) >= 16 && visited.every(q => Math.hypot(p.x - q.x, p.z - q.z) >= 12))
    if (activeFrontier && !overhead && (reroute || (!pieLead && !blazeLead && !farBrickLead))) {
      // W60 (w59-l25-ne-run slot-2: 4x "обход 4 остановок" in 7.2s with 0 movement):
      // yield activeFrontier once still >= 2 (BEFORE still >= 3 aborts the whole tour!) so climbTo/legTo breaks out!
      if (advance || ((frontierTried < 4 || failedBrick) && still < 2)) {
        // Новый вариант пути не повторяет свой noPath до изменения наблюдений, тела или снабжения.
        const supplies = (bot.inventory?.items() || []).filter(i => /pickaxe$|^(cobblestone|blackstone|netherrack|nether_bricks)$/.test(i.name))
          .map(i => [i.name, i.count, i.durabilityUsed || 0]).sort()
        const cause = JSON.stringify([frontier.bricks.size, supplies, bot.health, v.blazes?.seen || 0, (v.blazes?.nearest ?? Infinity) <= 16, hint && [hint.by, hint.yaw, hint.dir, hint.band]])
        if (frontier.cause !== cause || (frontier.origin && me.distanceTo(frontier.origin) >= 8)) {
          frontier.blocked.clear(); frontier.cause = cause; frontier.origin = me.clone()
        }
        const rec = placeOf(session, PLACE)
        const brick = hint ? new Vec3(hint.x, me.y, hint.z) : failedBrick || (v.seenList || [])[0] || (rec && worlds.worldOfRecord(rec) === here ? new Vec3(rec.x, rec.y, rec.z) : null)
        // shortcut: видимый пол в 16 блоках; расширять по натурным отказам дальнего подхода.
        const view = viewLeg(bot, views, { toward: brick, blocked: frontier.blocked, seenBricks: reroute ? v.seenList || [] : [] })
        if (view) {
          const before = me.clone()
          const fingerprint = [0, 1, 2].map(dy => bot.blockAt(view.offset(0, dy, 0))?.name).join(',')
          if (hint) { hinted++; if (hint.by === 'пирог') lastHint = { yaw: hint.yaw, at: before.clone() } }
          let w = await climbWalk(session, ctl, view, deadline, { exact: true })
          if (!w.ok && !w.fought && !ctl.aborted && gameClock.now() < deadline) w = await climbTo(session, ctl, view, deadline)
          frontierTried++
          if (!w.ok && !w.fought && !ctl.aborted) frontier.blocked.set(view.toString(), fingerprint)
          path.push({ frontier: true, view: true, by: hint?.by || 'кирпич', to: xyz(view), ok: w.ok, moved: Math.round(bot.entity.position.distanceTo(before) * 10) / 10, error: w.error })
          if (hint) stuckAt = bot.entity.position.distanceTo(before) < 3 ? bot.entity.position.clone() : null
          v = lookNow()
          continue
        }
        if (advance) { frontierExhausted = true; break }
      }
    }
    // W46 (w45-l25-ne-run s3/s4: 12 волн «у крепости спавнера в прогруженных чанках не видно (обход 2/9 остановок)»):
    // когда activeFrontier не блокирует (после 3 микро-шагов или при исчерпании viewLeg в режиме !advance),
    // включаем длинный ход по палубе моста (deckLong до 64 бл.), чтобы реально пройти крепость до 64-бл. зоны F3-пирога спавнера!
    if (!advance && !overhead && process.env.ND_BLZ_SEEK2 !== '0' && (farBrickLead || frontierTried >= 2)) {
      const farBlz = (v.blazeList || []).filter(b => b.distanceTo(me) > 6).sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]
      const deckHint = hint || (farBlz ? { x: farBlz.x, z: farBlz.z, by: 'ифрит' } : null)
      const longStep = deckLong(bot, deck, views.length ? views : [me], deckHint)
      if (longStep && longStep.L >= 6) {
        const before = me.clone()
        const w = await climbWalk(session, ctl, longStep.floor, deadline, { exact: true })
        const moved = Math.round(bot.entity.position.distanceTo(before) * 10) / 10
        path.push({ deckLong: true, to: xyz(longStep.floor), L: longStep.L, novel: longStep.novel, gain: longStep.gain, edge: longStep.edge, by: deckHint?.by, ok: w.ok, moved, error: w.ok ? undefined : w.error })
        log('палуба: длинный ход к спавнеру', { to: xyz(longStep.floor), L: longStep.L, novel: longStep.novel, moved, ok: w.ok })
        if (!w.ok && moved < 1) deck.notFloor.add(`${longStep.floor.x},${longStep.floor.y},${longStep.floor.z}`)
        if (w.ok || moved >= 1) deckSteps += longStep.L
        v = lookNow()
        continue
      }
    }
    if (hint) {
      hinted++
      if (hint.by === 'пирог') lastHint = { yaw: hint.yaw, at: me.clone() }
      const at0 = me.clone()
      const bearing = new Vec3(hint.x, me.y, hint.z)
      const landing = hint.by === 'пирог' && !hint.vertical && (v.seenList || []).length
        ? viewLeg(bot, views, { toward: bearing, seenBricks: v.seenList, bearingDeck: true, blocked: frontier.blocked }) : null
      const top = landing || new Vec3(hint.x, Math.max(Math.floor(me.y), 52), hint.z)
      let w = await climbTo(session, ctl, top, deadline)
      // «Дошёл», не сдвинувшись (s1f-S1-1: три подсказки подряд ok:true на месте 16,62,60) — тот же отрезок прямым ходом/штреком.
      if (!landing && (!w.ok || bot.entity.position.distanceTo(at0) < 3) && !w.fought && !ctl.aborted) w = await legTo(session, ctl, hint.x, hint.z, deadline, { preserveIron: false })
      const current = bot.entity.position
      const gain = Math.hypot(at0.x - hint.x, at0.z - hint.z) - Math.hypot(current.x - hint.x, current.z - hint.z)
      // F3 указывает азимут. Падение под мост не приближает к залу, даже если его азимут пройден.
      const level = Math.min(at0.y, landing ? landing.y + 1 : at0.y)
      const progressed = current.y >= level - 3 && (gain >= 3 || Math.hypot(current.x - hint.x, current.z - hint.z) <= 3)
      if (hint.by === 'пирог') frontier.failedBearing = progressed ? null : { at: current.clone(), yaw: hint.yaw }
      const ok = w.ok && progressed
      const error = ok ? undefined : w.error || 'тело не приблизилось по пеленгу'
      path.push({ to: { x: hint.x, z: hint.z }, hint: hint.by, yaw: hint.yaw, ok, gain, y: Math.floor(current.y), error })
      stuckAt = progressed ? null : current.clone()
      log('обход: подсказка', { ...hint, landing: landing ? xyz(landing) : undefined, ok, gain, error, at: xyz(current) })
      v = lookNow()
      continue
    }
    // Видны блейзы — к ним: они висят у спавнера (±4 от него), а спавнер
    // виден глазами только ближе 48 (прогон 12: блейзы в 36, спавнера нет).
    const far = (v.blazeList || []).filter(b => b.distanceTo(me) > 12)
    if (far.length) {
      const b = far.reduce((a, c) => (c.distanceTo(me) < a.distanceTo(me) ? c : a))
      const w = await climbTo(session, ctl, b.offset(0, -3, 0), deadline)
      path.push({ to: xyz(b), blaze: true, ok: w.ok, y: Math.floor(bot.entity.position.y), error: w.ok ? undefined : w.error })
      v = lookNow()
      continue
    }
    const poolAll = (overhead ? [overhead] : (v.seenList || [])).filter(p => p.distanceTo(me) <= 64)
    const poolFresh = poolAll.filter(otherApproach)
    let pool = poolFresh.length ? poolFresh : poolAll
    if (!pool.length) {
      // Кирпича не видно — к крепости из памяти.
      const rec = placeOf(session, PLACE)
      if (!rec || worlds.worldOfRecord(rec) !== here) { console.log('[fortress] обход: конец — кирпича не видно, в памяти нет'); break }
      pool = [new Vec3(rec.x, rec.y, rec.z)]
    }
    const score = p => Math.min(...visited.map(q => Math.hypot(p.x - q.x, p.z - q.z)))
    const pick = pool.reduce((a, b) => (score(b) > score(a) ? b : a))
    if (score(pick) < 8) {
      // Всё видимое рядом, а крепость над головой: разведка с полом y=40 видит
      // её снизу — опоры и днище мостов, а мосты и тронный зал на 64+. Как
      // игрок: к ближайшей опоре и столбом вверх до верхнего видимого кирпича
      // (build.towerUp, блок под себя с проверкой), оттуда — снова взгляд.
      // 2026-09-26 (22:48): крепость найдена с y=41, обход кончался за один
      // шаг («видно 6, спавнеров 0») пять вызовов подряд.
      const feet = bot.entity.position.floored()
      // Выше палубы не лезем; ниже — вверх, даже если кирпич сверху не виден:
      // снизу видны 3-4 блока днища, и «над головой ничего» — это не правда
      // (прогон 00:00: y=45, «видно 3», столба не было).
      const onDeckHere = (() => {
        try {
          const under = typeof bot.blockAt === 'function' ? bot.blockAt(feet.offset(0, -1, 0)) : null
          return !!(under && /^nether_brick/.test(under.name))
        } catch { return false }
      })()
      const above0 = pool.filter(p => Math.hypot(p.x - feet.x, p.z - feet.z) <= 16 && p.y >= feet.y + 2)
      // W191 (w190-l25 s1@40..55м на (-9,58,112)): стоя уже НА палубе крепости (y=58 < 60), без кирпича сверху
      // не жжём 2 хода впустую в towerUp к полу под ногами (y=57 → still=2 → мгновенный выход still>=3 за 0.1с!).
      const above = above0.length ? above0 : (!onDeckHere && feet.y < 60 ? pool : [])
      if (!above.length || pillars >= 2) {
        // На палубе видно только ближний кирпич (sr-1010 10.10: тело на мосту y 74, «обход 0 остановок» — 0 стержней): как
        // игрок — вдоль моста. Ось — по разбросу видимого кирпича рядом (мосты крепости идут по x или z), сторона — дальше
        // от прежних остановок.
        const rawLeg = axisLeg(pool, feet, visited)
        const axisAlreadyTried = !!(rawLeg && session._ndTourProbed?.world === here &&
          session._ndTourProbed.entries?.some((p: any) => p.dx === Math.sign(rawLeg.x - feet.x) && p.dz === Math.sign(rawLeg.z - feet.z) && Math.hypot(p.at.x - me.x, p.at.z - me.z) < 8))
        const leg = axisAlreadyTried ? null : rawLeg
        if (!leg || axes >= 4) {
          const view = viewLeg(bot, visited.concat(views))
          if (view) {
            const w = await climbWalk(session, ctl, view, deadline, { exact: true })
            path.push({ view: true, to: xyz(view), ok: w.ok, y: Math.floor(bot.entity.position.y), error: w.ok ? undefined : w.error })
            v = lookNow()
            continue
          }
          // W46 (w45-l25-ne-run s3/s4): прежде чем сдаться с «обход N остановок», попробовать длинный ход по палубе (deckLong)
          // или дальний видимый кирпич крепости, чтобы открыть зону F3-пирога (64 бл.) у тронного зала!
          if (!advance && process.env.ND_BLZ_SEEK2 !== '0') {
            const longEnd = deckLong(bot, deck, views.length ? views : [me], null)
            if (longEnd && longEnd.L >= 4) {
              const beforeEnd = me.clone()
              const w = await climbWalk(session, ctl, longEnd.floor, deadline, { exact: true })
              const movedEnd = Math.round(bot.entity.position.distanceTo(beforeEnd) * 10) / 10
              path.push({ deckLong: true, to: xyz(longEnd.floor), L: longEnd.L, novel: longEnd.novel, moved: movedEnd, ok: w.ok, error: w.ok ? undefined : w.error })
              if (!w.ok && movedEnd < 1) deck.notFloor.add(`${longEnd.floor.x},${longEnd.floor.y},${longEnd.floor.z}`)
              if (w.ok || movedEnd >= 1) { deckSteps += longEnd.L; v = lookNow(); continue }
            }
            const freshEnd = (v.seenList || []).filter(p => otherApproach(p) && p.distanceTo(me) > 10 && visited.every(q => Math.hypot(p.x - q.x, p.z - q.z) >= 12))
              .sort((a, b) => b.distanceTo(start) - a.distanceTo(start))[0]
            if (freshEnd && farHops < 6) {
              await approachFar(freshEnd)
              v = lookNow()
              continue
            }
          }
          // W63 (w62-l25-ne-run s1@(-15,87,56) / (-41,82,31): обход 20 и 0 остановок на потолке незерака y=82..87 над мостами y=48..72!)
          // + W205 (w204-l25 s1@(-17,63,40) / (-11,66,40) в 11–14 бл. ВЫШЕ крепости (-15,52,60) в незераке — 18 остановок без спуска!):
          // перед выходом «обход: конец» с высоты >76 ИЛИ стоя не на кирпиче на >=8 бл. выше известной крепости (y>=44)
          // делаем безопасный ступенчатый спуск к уровню палубы крепости.
          const aboveLowerFort = !onDeckHere && !!fortRec && worlds.worldOfRecord(fortRec) === here &&
            Number.isFinite(fortRec.y) && fortRec.y >= 44 && (me.y - fortRec.y) >= 8
          const descendTargetY = aboveLowerFort ? Math.max(48, Math.min(68, Math.round(fortRec.y) + 1)) : 68
          if (!advance && (me.y > 76 || aboveLowerFort) && verticals < 2 && !ctl.aborted && gameClock.now() < deadline - 20000) {
            verticals++
            const D: typeof import('../endportal-descent') = require('../endportal-descent')
            let downSteps = 0
            for (let ds = 0; ds < 10 && Math.floor(bot.entity.position.y) > descendTargetY && !ctl.aborted && gameClock.now() < deadline - 15000; ds++) {
              const st = await D.stairStep(session, ctl, ds % 4, { careful: true, noDrop: true, early: true }).catch(() => ({ moved: false }))
              if (!st?.moved) break
              downSteps++
            }
            path.push({ vertical: true, down: downSteps, from: Math.floor(me.y), y: Math.floor(bot.entity.position.y), ok: downSteps > 0 })
            log('обход: высоко над крепостью — спускаюсь к палубе', { from: Math.floor(me.y), y: Math.floor(bot.entity.position.y), targetY: descendTargetY, downSteps })
            if (downSteps > 0) { v = lookNow(); continue }
          }
          // W179 + W191 (w178-l25 s2@17,26,41м; w190-l25 s1@40..55м: 9× подряд «обход 0..4 остановок» на уже
          // посещённой палубе (-9,58,112..135) с 2× FR!): если обход завершается почти без сдвига от старта или
          // за <=5 остановок, выбираем наименее исследованную ось крепости (+X/-X/+Z/-Z на 28–32 бл., честный
          // blind RSG по своей памяти visited + _ndTourProbed) и пробиваемся в новую ветку/коридор!
          const tourStalledHere = visited.length <= 5 || path.length <= 5 || bot.entity.position.distanceTo(start) < 6
          if (!advance && tourStalledHere && verticals < 2 && !!bot?.inventory?.slots && !ctl.aborted && gameClock.now() < deadline - 20000) {
            if (!session._ndTourProbed || session._ndTourProbed.world !== here) session._ndTourProbed = { world: here, entries: [] }
            const probed: Array<{ at: any; dx: number; dz: number }> = session._ndTourProbed.entries
            const rec = session?.journal ? placeOf(session, PLACE) : null
            const probeChoice = (() => {
              if (visited.length <= 5 && rec && worlds.worldOfRecord(rec) === here) {
                const dx = rec.x - me.x, dz = rec.z - me.z, d = Math.hypot(dx, dz)
                if (d > 14 && verticals === 0) return { x: Math.round(me.x + (dx / d) * Math.min(28, d)), z: Math.round(me.z + (dz / d) * Math.min(28, d)), dx: Math.sign(dx), dz: Math.sign(dz) }
              }
              const stepLen = visited.length > 5 ? 32 : 28
              const cardinals = [
                { x: Math.round(me.x + stepLen), z: Math.round(me.z), dx: 1, dz: 0 },
                { x: Math.round(me.x - stepLen), z: Math.round(me.z), dx: -1, dz: 0 },
                { x: Math.round(me.x), z: Math.round(me.z + stepLen), dx: 0, dz: 1 },
                { x: Math.round(me.x), z: Math.round(me.z - stepLen), dx: 0, dz: -1 }
              ]
              const novelty = (pt: { x: number; z: number }) => visited.length
                ? Math.min(...visited.map(q => Math.hypot(pt.x - q.x, pt.z - q.z)))
                : Infinity
              const freshCardinals = cardinals
                .filter(pt => !probed.some(p => p.dx === pt.dx && p.dz === pt.dz && Math.hypot(p.at.x - me.x, p.at.z - me.z) < 8))
                .sort((a, b) => novelty(b) - novelty(a))
              if (freshCardinals.length) return freshCardinals[0]
              const ang = (verticals * Math.PI) / 2 + Math.atan2(me.z - start.z || 1, me.x - start.x || 0)
              return { x: Math.round(me.x + Math.cos(ang) * stepLen), z: Math.round(me.z + Math.sin(ang) * stepLen), dx: Math.round(Math.cos(ang)), dz: Math.round(Math.sin(ang)) }
            })()
            const probeTarget = { x: probeChoice.x, z: probeChoice.z }
            probed.push({ at: me.clone(), dx: probeChoice.dx, dz: probeChoice.dz })
            if (probed.length > 24) probed.shift()
            verticals++
            const beforeProbe = me.clone()
            let wp: any = { ok: false }
            if (onDeckHere && visited.length > 5) {
              wp = await climbTo(session, ctl, new Vec3(probeTarget.x, Math.floor(me.y), probeTarget.z), Math.min(deadline - 10000, gameClock.now() + 30000))
            }
            if ((!wp.ok || bot.entity.position.distanceTo(beforeProbe) < 4) && !wp.fought && !ctl.aborted && gameClock.now() < deadline - 12000) {
              wp = await legTo(session, ctl, probeTarget.x, probeTarget.z, Math.min(deadline - 10000, gameClock.now() + 35000), { preserveIron: false, cover: true })
            }
            const movedProbe = Math.round(bot.entity.position.distanceTo(beforeProbe) * 10) / 10
            path.push({ probe: true, to: probeTarget, ok: !!wp.ok, moved: movedProbe, y: Math.floor(bot.entity.position.y), error: wp.ok ? undefined : wp.error })
            if (movedProbe >= 4) { v = lookNow(); continue }
          }
          console.log('[fortress] обход: конец', JSON.stringify({ above: above.length, pillars, axes, pool: pool.length, near: pool.filter(p => Math.hypot(p.x - feet.x, p.z - feet.z) <= 16).length, visited: visited.length })); break
        }
        axes++
        const beforeAxis = me.clone()
        const w = await legTo(session, ctl, leg.x, leg.z, deadline, { preserveIron: false })
        if (!w.ok && bot.entity.position.distanceTo(beforeAxis) < 2) {
          if (!session._ndTourProbed || session._ndTourProbed.world !== here) session._ndTourProbed = { world: here, entries: [] }
          session._ndTourProbed.entries.push({ at: beforeAxis, dx: Math.sign(leg.x - feet.x), dz: Math.sign(leg.z - feet.z) })
        }
        path.push({ axis: leg.axis, to: { x: leg.x, z: leg.z }, ok: w.ok, y: Math.floor(bot.entity.position.y), error: w.ok ? undefined : w.error })
        v = lookNow()
        continue
      }
      const base = above.reduce((a, b) => (Math.hypot(b.x - feet.x, b.z - feet.z) < Math.hypot(a.x - feet.x, a.z - feet.z) ? b : a))
      await climbWalk(session, ctl, new Vec3(base.x, Math.max(feet.y - 1, bot.entity.position.y - 1), base.z), deadline)
      const topY = Math.max(...above.map(p => p.y))
      const from = Math.floor(bot.entity.position.y)
      const up = await (require('../build') as typeof import('../build')).towerUp(bot, ctl, Math.max(1, Math.min(28, topY + 1 - from)), { sneak: true })
      // N21: the visible bridge floor stopped the tower at y53. Open that
      // ceiling to the observed floor, then look again from the actual body.
      const at = bot.entity.position.floored()
      const head = bot.blockAt(at.offset(0, 2, 0))
      const visible = head?.boundingBox === 'block' && (require('../pick') as typeof import('../pick')).blockSeen(bot, head.position)
      const ceilingY = visible && /^nether_brick/.test(head.name) ? head.position.y : -Infinity
      const left = Math.max(topY, ceilingY) + 1 - at.y
      if (left > 0 && visible && !ctl.aborted && gameClock.now() < deadline) {
        const d = await (require('../build') as typeof import('../build')).digUp(bot, ctl, { blocks: Math.min(28, left), mcData })
        path.push({ digUp: d.dug, stopped: d.stopped, y: Math.floor(bot.entity.position.y) })
      }
      pillars++
      path.push({ pillar: up.placed, from, y: Math.floor(bot.entity.position.y), ok: up.ok, error: up.ok ? undefined : up.reason })
      v = lookNow()
      continue
    }
    // НА мост, а не под него: тронный зал и блейзы — на палубе крепости
    // (y 48..72), а GoalNearXZ высоты не спрашивает — прогон 9 обошёл крепость
    // по дну на y=34 и видел только опоры. W36 (w35-l25-ne-run slot-4 на y=88):
    // если тело выше полосы мостов (y > 76), целимся ВНИЗ на видимый кирпич палубы (y <= 72), а не на верхние блоки.
    const nearPick = pool.filter(p => Math.hypot(p.x - pick.x, p.z - pick.z) <= 4)
    const deckBand = me.y > 76 ? nearPick.filter(p => p.y <= 72) : []
    const top = deckBand.length
      ? deckBand.reduce((a, b) => (b.y > a.y ? b : a), deckBand[0])
      : nearPick.reduce((a, b) => (b.y > a.y ? b : a), pick)
    const beforePick = me.clone()
    let w = await climbTo(session, ctl, top, deadline)
    if (!w.ok && !w.fought) w = await legTo(session, ctl, pick.x, pick.z, deadline, { preserveIron: false })
    // W50 (w49-l25-ne-run slot-1 stuck 4x at -12,65,41): blacklist unreachable pick/top bricks so tour doesn't
    // slam into the same chasm brick 3x in a row until still>=3; if off-deck, also try nearest reachable deck brick!
    if (bot.entity.position.distanceTo(beforePick) < 2 && !w.fought && !ctl.aborted) {
      badPicks.add(pick.toString())
      badPicks.add(top.toString())
      const underNow = typeof bot.blockAt === 'function' ? bot.blockAt(bot.entity.position.floored().offset(0, -1, 0)) : null
      const onDeckNow = !!underNow && /^nether_brick/.test(underNow.name)
      if (!onDeckNow) {
        const nearestDeck = pool.filter(p => !badPicks.has(p.toString()) && p.y >= 46 && p.y <= 76 && p.distanceTo(beforePick) >= 3)
          .sort((a, b) => a.distanceTo(beforePick) - b.distanceTo(beforePick))[0]
        if (nearestDeck) {
          const w2 = await climbTo(session, ctl, nearestDeck, deadline)
          if (bot.entity.position.distanceTo(beforePick) < 2 && !w2.fought && !ctl.aborted) badPicks.add(nearestDeck.toString())
          else w = w2
        }
      }
    }
    path.push({ to: xyz(top), ok: w.ok, y: Math.floor(bot.entity.position.y), error: w.ok ? undefined : w.error })
    v = lookNow()
  }
  const advanced = bot.entity.position.distanceTo(start) >= 8 || frontier.bricks.size > revision0
  console.log('[fortress] обход: итог', JSON.stringify({ deckSteps, deckVisited: deck.seen?.size || 0, hops: path.length,
    explored: visited.length, spawners: (v.spawners || []).length, at: xyz(bot.entity.position), advanced, frontierRevision: frontier.bricks.size, frontierTried, frontierExhausted }))
  const blazesOut = v.blazes || (peakBlazes > 0 ? { seen: peakBlazes, nearest: Number.isFinite(peakBlazeNearest) ? peakBlazeNearest : 64 } : undefined)
  return { spawners: v.spawners, blazes: blazesOut, peakBlazes, heardBlazes, seen: v.seen, hops: path, deckSteps, deckVisited: deck.seen?.size || 0, explored: visited.length, at: xyz(bot.entity.position),
    advanced, frontierRevision: frontier.bricks.size, frontierTried, frontierExhausted }
}

export { spawnerHint, axisLeg, deckLeg, deckLong, continueFortress, hintFlipped, tour }

'use strict'
import * as gameClock from './game-clock'
// Побег от мобов, который смотрит на ВСЕХ, кто рядом, а не на одного.
//
// Старый отход (combat.retreat) считал направление «прочь от этого моба» и
// шёл туда pathfinder'ом без спринта. В живой игре это кончалось одинаково:
// прочь от зомби — значит прямо в скелета за спиной, и зомби, который быстрее
// идущего бота, догонял на полпути. Здесь:
//
//   * у каждого моба своя опасность и свой радиус (DOCTRINE), крипер, который
//     шипит, важнее всех остальных вместе;
//   * куда бежать — выбирается из 24 направлений по сумме опасностей в точке
//     прибытия, по тому, как близко путь проходит мимо каждого моба, и по тому,
//     видят ли нас там стрелки; рельеф проверяется по пути (обрыв, лава, стена);
//   * бежит клавишами и спринтом, пересчитывая направление каждые 300 мс, а не
//     один раз в начале;
//   * от стрел и огненных шаров шагает в сторону (threats.js).
//
// Спринт в pathfinder выключен из-за расхождения физики (session.js), но это
// про длинные маршруты; короткий рывок клавишами сервер принимает.

const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { sleep, xyz, inWater } from './movement'
import { raySees } from './perception'
import threats = require('./threats')
import * as throwMod from './throw'
import { dropOptions, runDrop } from './flee-drop'
import { stepSafe, keyDir } from './moves'
import { bodyClear } from './navigation/geometry'
import { gearPartVisible, seesPlayer } from './pvp/last-seen'

// Доктрина по мобам. radius — докуда моб опасен в ближнем бою (с запасом на
// его скорость), weight — насколько. range — дальность стрельбы (опасен, только
// если видит). blast — радиус взрыва. fast — бегом не оторваться. fight —
// что делать, если прижали (для мозга и для боя).
const DOCTRINE: Record<string, { radius: number; weight: number; range?: number; blast?: number; fast?: boolean; fight?: string }> = {
  zombie: { radius: 8, weight: 6, fight: 'бить, отходить в перезарядке' },
  zombie_villager: { radius: 8, weight: 6 },
  husk: { radius: 8, weight: 6 },
  drowned: { radius: 8, weight: 6, range: 14 },
  // Дальности стрелков — по jar 1.21.11 (javap, S4c 07.10): лук скелетов RangedBowAttackGoal(…, 15.0F) — стреляет до 15 при
  // видимости; арбалет разбойника заряжен и стреляет при видимости в пределах FOLLOW_RANGE 32 (RangedCrossbowAttackGoal: 8 —
  // только дистанция подхода); ифрит — BlazeAttackGoal: dist² < FOLLOW_RANGE² (48) и видимость; гаст — GhastShootFireballGoal
  // 4096 = 64²; шалкер — ShulkerAttackGoal 400 = 20². Раньше 20/40 у ифрита/гаста: бег «оторвался» под огнём с 48 бл.
  skeleton: { radius: 5, weight: 4, range: 15, fight: 'сближаться зигзагом или уйти за угол' },
  stray: { radius: 5, weight: 4, range: 15 },
  bogged: { radius: 5, weight: 4, range: 15 },
  // Скелет пустыни 1.21.11 (стрелы замедления); trap3 02.10: «arrow parched» — раньше его не видел ни отход, ни бег.
  parched: { radius: 5, weight: 4, range: 15 },
  pillager: { radius: 5, weight: 5, range: 32 },
  // Ведьма (jar 1.21.11 RangedAttackGoal attackRadius 10.0F + радиус брызг ~4): яд/замедление/вред игнорируют броню и щит (W11).
  witch: { radius: 6, weight: 8, range: 12, fight: 'рывком, пока пьёт' },
  creeper: { radius: 7, weight: 9, blast: 7, fight: 'спринт-удар и отход, не стоять рядом' },
  spider: { radius: 9, weight: 5, fast: true, fight: 'не убежать — драться' },
  cave_spider: { radius: 8, weight: 6, fast: true },
  enderman: { radius: 8, weight: 8, fast: true, fight: 'не смотреть в глаза; драться под низким потолком' },
  silverfish: { radius: 4, weight: 2 },
  endermite: { radius: 4, weight: 2 },
  slime: { radius: 5, weight: 3 },
  magma_cube: { radius: 5, weight: 4 },
  blaze: { radius: 6, weight: 6, range: 48 },
  ghast: { radius: 0, weight: 5, range: 64 },
  phantom: { radius: 10, weight: 5, fast: true },
  vindicator: { radius: 9, weight: 9 },
  evoker: { radius: 10, weight: 8, range: 12 },
  vex: { radius: 8, weight: 6, fast: true },
  ravager: { radius: 10, weight: 10 },
  piglin_brute: { radius: 9, weight: 9 },
  hoglin: { radius: 9, weight: 8 },
  zoglin: { radius: 9, weight: 8 },
  wither_skeleton: { radius: 8, weight: 8 },
  guardian: { radius: 0, weight: 5, range: 15 },
  elder_guardian: { radius: 0, weight: 7, range: 15 },
  warden: { radius: 20, weight: 20, fast: true, fight: 'никогда' },
  breeze: { radius: 6, weight: 5, range: 16 },
  creaking: { radius: 6, weight: 5 },
  shulker: { radius: 0, weight: 4, range: 20 },
  piglin: { radius: 7, weight: 5, range: 12 },
  // polar-bear.risks distinguishes a visible family and an attacker from a calm neutral; the radius is a path cost.
  polar_bear: { radius: 8, weight: 8, fight: 'нейтрален; нападение — берег, столб или меч/щит по цене' }
}

// Напавший игрок (id передаёт тактика): бегает как мы, бьёт с 3 бл. и с разгона; с луком/арбалетом/трезубцем — ещё и стрелок.
// ponytail: дальность 48 — оценка (как ифрит), у человека-лучника нет константы в jar; без неё бег от игрока «отрывался»
// за тик (smartFlee его не видел: слот 27, 18 качелей CreateDistance↔Flee).
function playerDoctrine (ranged = false) {
  return { radius: 10, weight: 8, fast: true, ...(ranged ? { range: 48 } : {}) }
}

// ND_PIGLIN_GOLD_NEUTRAL (поток ne 21.10; вкл. по умолчанию с 03:50 — открытый торг 0.4–3.5 → 14–22 сделки/мин; =0 — выкл.): в золотой броне пиглин нейтрален, пока у него нет цели атаки — флаг aggressive
// виден (PiglinAi.updateActivity: setAggressive(hasMemoryValue(ATTACK_TARGET)), jar 1.21.11). Обход торговцев как врагов
// (radius 7 у каждого) делал путь к ним копкой пола и уводил бегство/укрытие от мирной толпы бастиона.
function calmPiglin (bot, e) {
  if (e.name !== 'piglin' || process.env.ND_PIGLIN_GOLD_NEUTRAL === '0') return false
  if (![5, 6, 7, 8].some(i => /^golden_/.test(bot.inventory?.slots?.[i]?.name || ''))) return false
  try { return !((Number(e.metadata[bot.registry.entitiesByName.piglin.metadataKeys.indexOf('mob_flags')]) || 0) & 4) } catch { return false }
}

// Взвешенные враги вокруг: только те, о ком есть доктрина, и напавшие игроки из foes (id сущностей).
function hostilesAround (bot, radius = 32, foes: number[] = [], visible?: ReadonlySet<number>) {
  let seenBrutes: Set<number> | null = null
  if (process.env.ND_BRUTE_MEMORY === '1') {
    seenBrutes = new Set()
    try { for (const e of (require('./perception/eyes') as typeof import('./perception/eyes')).entities(bot, { radius, rememberMs: 4000, hearMs: 3000 })) {
      if ((e.seen || e.lastPos || e.heard) && e.name === 'piglin_brute') seenBrutes.add(e.id)
    } } catch {}
  }
  const me = bot.entity.position
  const out = []
  const bears = (require('./polar-bear') as typeof import('./polar-bear')).enabled() ? (require('./polar-bear') as typeof import('./polar-bear')).risks(bot) : null
  for (const e of ((Object.values(bot.entities) as any[]) as any)) {
    if (!e || e === bot.entity || !e.position || !e.name) continue
    if (visible && !visible.has(e.id)) continue
    if (seenBrutes && e.name === 'piglin_brute' && !seenBrutes.has(e.id)) continue
    if (calmPiglin(bot, e)) continue
    const bear = e.name === 'polar_bear' ? bears?.find(h => h.e.id === e.id) : null
    if (e.name === 'polar_bear' && bears && !bear) continue
    if (e.username && (!foes.includes(e.id) || !seesPlayer(bot, e))) continue
    if (!e.username && !DOCTRINE[e.name]) continue
    const d = (bear?.e ?? e).position.distanceTo(me)
    if (d > radius) continue
    let doc = DOCTRINE[e.name]
    if (e.name === 'drowned' && [e.equipment?.[0] ?? e.heldItem, e.equipment?.[1]].some(item => item?.name === 'trident')) {
      doc = { ...DOCTRINE.drowned, weight: 9, range: 22 }
    }
    if (bear) doc = { ...DOCTRINE.polar_bear, radius: bear.avoiding ? (require('./polar-bear') as typeof import('./polar-bear')).MECH.followMax : (require('./polar-bear') as typeof import('./polar-bear')).MECH.cubMax + (require('./polar-bear') as typeof import('./polar-bear')).MECH.reach }
    if (e.username) {
      // Both hands share one visible body layer. A head above a slab does not reveal the weapon below.
      const ranged = gearPartVisible(bot, e, 0) && [e.equipment?.[0] ?? e.heldItem, e.equipment?.[1]]
        .some(item => /^(bow|crossbow|trident)$/.test(item?.name))
      doc = playerDoctrine(ranged)
    }
    out.push({ e: bear?.e ?? e, doc, d, swelling: e.name === 'creeper' && creeperSwelling(bot, e) })
  }
  return out.sort((a, b) => a.d - b.d)
}

// Крипер шипит: metadata swell_dir = 1. Индекс читается из реестра.
function creeperSwelling (bot, e) {
  try {
    const keys = bot.registry.entitiesByName.creeper.metadataKeys
    const i = keys.indexOf('swell_dir')
    return e.metadata[i >= 0 ? i : 16] === 1
  } catch { return false }
}

// Опасность точки P от одного моба.
function dangerAt (bot, P, h) {
  const { e, doc } = h
  const d = P.distanceTo(e.position)
  let v = 0
  if (doc.radius && d < doc.radius) v += doc.weight * Math.pow((doc.radius - d) / doc.radius, 2) * 10
  if (doc.blast && d < doc.blast) v += (h.swelling ? 60 : 12) * (doc.blast - d) / doc.blast
  if (doc.range && d < doc.range) {
    // Стрелок опасен, только если из точки видно его глаза.
    // Постоянный штраф за открытую линию огня (+2.5..3.5×weight) гарантирует, что уход за склон/укрытие (!raySees)
    // перевешивает «открытую равнину» даже при food <= 6, когда спринта нет (wave7-ab Slot 2).
    const eye = P.offset(0, 1.62, 0)
    const his = e.position.offset(0, (e.height || 1.8) * 0.9, 0)
    if (raySees(bot, eye, his)) {
      const losBias = (bot.food ?? 20) <= 6 ? 4.5 : (h.d <= 6 ? 5.0 : 2.5)
      v += doc.weight * (losBias + (1 - d / doc.range) * 4)
    }
  }
  return v
}

// Ближайшее расстояние от отрезка A→B до точки M (в плоскости).
function segDist (A, B, M) {
  const ax = B.x - A.x; const az = B.z - A.z
  const len2 = ax * ax + az * az
  let t = len2 ? ((M.x - A.x) * ax + (M.z - A.z) * az) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(A.x + ax * t - M.x, A.z + az * t - M.z)
}

const HURTS = new Set(['lava', 'fire', 'soul_fire', 'magma_block', 'cactus', 'sweet_berry_bush', 'campfire', 'soul_campfire', 'powder_snow', 'wither_rose'])

// Сколько блоков можно пробежать по направлению без обрыва (>3), лавы и
// стены выше прыжка. Возвращает длину и точку прибытия.
// maxDrop — спуск за шаг (по умолчанию 3: без заметного урона; уворот от зелья/булавы — до 6, падение дешевле удара).
// Чтение клеток в расчётах бега — из кеша тела (fastblocks, S9), а не bot.blockAt (новый Block на каждый вызов): пересчёт
// бегства раз в 300 мс трогал десятки тысяч клеток — pickDirection 50 мс и escapeRoute 130 мс синхронно, физика тела стояла
// (стенд бота-противника 22.10: «flee…» и скорость 0 у человека в 5 бл.). Только чтение: вид не пишет в тело.
function cells (bot) {
  const fb = bot && bot._ndFastBlocks
  if (!fb || bot._ndCells) return bot
  const v = Object.create(bot)
  v._ndCells = true
  v.blockAt = p => fb.block(p.x, p.y, p.z)
  return v
}

// Вслепую предыдущий путь известен только по своим ногам. Расчёт нового отхода видит лишь
// открытые глазу клетки и память прежних наблюдений, в том числе для луча от воображаемой позиции.
function observedEscapeView (bot) {
  const terrain = (require('./swarm-position') as typeof import('./swarm-position')).observedWorld(bot)
  const view = Object.create(bot)
  view._ndCells = true
  view.blockAt = terrain.blockAt
  view.world = { raycast: (from, dir, len) => {
    const hit = (require('./pick') as typeof import('./pick')).blockOnRay(terrain, from, dir, len)
    return hit && { position: hit.pos }
  } }
  return view
}

// The feet cell can contain the floor itself (slab, snow layer, stair tread).
// Require the centre of the next step to rest on a real face at the current sole height.
function levelPartialFloor(bot, p) {
  if (Number.isInteger(p.y)) return false
  const cell = p.floored()
  const block = bot.blockAt(cell)
  if (!block?.shapes?.length || HURTS.has(block.name)) return false
  const x = p.x - cell.x, y = p.y - cell.y, z = p.z - cell.z
  return block.shapes.some(([x0, , z0, x1, top, z1]) =>
    Math.abs(y - top) < 1e-7 && x >= x0 && x < x1 && z >= z0 && z < z1)
}

function runLength (bot, dir, max = 10, maxDrop = 3, arena = null) {
  bot = cells(bot)
  const DYS = [0, 1]; for (let k = 1; k <= maxDrop; k++) DYS.push(-k)
  const me = bot.entity.position
  let y = bot.entity.onGround && levelPartialFloor(bot, me) ? me.y : Math.floor(me.y)
  let last = me.clone()
  let len = 0
  let wet = 0
  const path = []
  for (let s = 1; s <= max; s++) {
    const x = Math.floor(me.x + dir.x * s)
    const z = Math.floor(me.z + dir.z * s)
    let found = null
    if (!Number.isInteger(y) && levelPartialFloor(bot, new Vec3(me.x + dir.x * s, y, me.z + dir.z * s)) &&
        insideArena(new Vec3(x + .5, y, z + .5), arena)) found = y
    for (const dy of DYS) {
      if (found !== null) break
      const yy = Math.floor(y) + dy
      if (!insideArena(new Vec3(me.x + dir.x * s, yy, me.z + dir.z * s), arena) || !insideArena(new Vec3(x + .5, yy, z + .5), arena)) continue
      const feet = bot.blockAt(new Vec3(x, yy, z))
      const head = bot.blockAt(new Vec3(x, yy + 1, z))
      const ground = bot.blockAt(new Vec3(x, yy - 1, z))
      if (!feet || !head || !ground) continue
      if (HURTS.has(feet.name) || HURTS.has(ground.name) || HURTS.has(head.name)) { found = 'bad'; break }
      const open = b => b.boundingBox === 'empty' && b.name !== 'cobweb'
      if (open(feet) && open(head) && (ground.boundingBox === 'block' || ground.name === 'water')) {
        // Подъём на блок — только если над головой при прыжке свободно.
        if (dy === 1) {
          const over = bot.blockAt(new Vec3(Math.floor(last.x), y + 2, Math.floor(last.z)))
          if (over && over.boundingBox === 'block') continue
        }
        found = yy
        break
      }
    }
    if (found === null || found === 'bad') break
    // Край рамки (±0.3 поперёк хода) над лавой или огнём на уровне ног или пола — дальше не бег: срезанный угол или
    // толчок — и в яме (стенд 15×15 a8 21.10: ямы лавы на −1 у холмов Колизея, 4 смерти «tried to swim in lava»).
    if ([-0.3, 0.3].some(sd => [found, found - 1].some(yy => {
      const b = bot.blockAt(new Vec3(Math.floor(me.x + dir.x * s - dir.z * sd), yy, Math.floor(me.z + dir.z * s + dir.x * sd)))
      return !!b && /^(lava|fire|soul_fire)$/.test(b.name)
    }))) break
    // Free endpoint cells can still squeeze the body's width through touching wall corners.
    if ([.25, .5, .75, 1].some(t => {
      const p = new Vec3(me.x + dir.x * (s - 1 + t), Math.max(y, found), me.z + dir.z * (s - 1 + t))
      return !insideArena(p, arena) || !bodyClear(bot, p, { water: true })
    })) break
    y = found
    last = new Vec3(x + 0.5, y, z + 0.5)
    len = s
    path.push({ pos: last, onGround: true, ticks: 20 / SPRINT_BPS })
    const wf = bot.blockAt(new Vec3(x, y, z))
    const wg = bot.blockAt(new Vec3(x, y - 1, z))
    if ((wf && wf.name === 'water') || (wg && wg.name === 'water')) wet++
  }
  return { len, end: last, wet, path }
}

// Замкнутость точки (12.10, арена: «убегают в замкнутое пространство — там их легко забить»): заливка по клеткам, где
// можно стоять, на 5 шагов от точки (до 90 клеток) и сколько из них дальше 4 бл. по прямой (выходы наружу). Комната с одним
// проходом, ниша, тупик коридора — мало клеток и выходов; поле — много. Цена: 0 на открытом, растёт к тупику.
function enclosure (bot, E) {
  bot = cells(bot)
  const open = b => b && b.boundingBox === 'empty' && b.name !== 'cobweb' && !HURTS.has(b.name)
  const stand = (x, y, z) => { const g = bot.blockAt(new Vec3(x, y - 1, z)); return open(bot.blockAt(new Vec3(x, y, z))) && open(bot.blockAt(new Vec3(x, y + 1, z))) && !!g && !HURTS.has(g.name) && (g.boundingBox === 'block' || g.name === 'water') }
  const s0 = { x: Math.floor(E.x), y: Math.floor(E.y), z: Math.floor(E.z), d: 0 }
  const seen = new Set([`${s0.x},${s0.y},${s0.z}`]); const q = [s0]; let far = 0
  for (let i = 0; i < q.length && q.length < 90; i++) {
    const c = q[i]
    if (Math.hypot(c.x - s0.x, c.z - s0.z) >= 4) far++
    if (c.d >= 5) continue
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) {
      const x = c.x + dx; const y = c.y + dy; const z = c.z + dz; const k = `${x},${y},${z}`
      if (seen.has(k) || !stand(x, y, z)) continue
      seen.add(k); q.push({ x, y, z, d: c.d + 1 }); break
    }
  }
  return Math.max(0, 40 - q.length) * 0.5 + Math.max(0, 8 - far) * 1.5
}

// Обрыв у точки прибытия: клетки в 1–2 бл. от неё без пола на 4 вниз (или с лавой/огнём). Бег кончается там, где его
// догоняют, а удар отбрасывает на 1–2 бл.: от иссушителя на платформе бег «до 17 бл.» упирался в край, и удар сбрасывал
// тело (S4c 07.10, нативный A/B s4c-ab: 4 смерти «fell from a high place / doomed to fall» в фазе wither-skeleton из 8).
const EDGE_RING = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [1, -1], [-1, 1], [-1, -1]]
function edgeRisk (bot, E) {
  bot = cells(bot)
  const x0 = Math.floor(E.x); const y0 = Math.floor(E.y); const z0 = Math.floor(E.z)
  let risk = 0
  for (const [dx, dz] of EDGE_RING) {
    let floor = false
    for (let dy = 1; dy <= 4 && !floor; dy++) {
      const b = bot.blockAt(new Vec3(x0 + dx, y0 - dy, z0 + dz))
      if (!b) { floor = true; break } // незагруженное — не повод бояться
      if (HURTS.has(b.name)) break
      floor = b.boundingBox === 'block' || b.name === 'water'
    }
    if (!floor) risk += Math.abs(dx) + Math.abs(dz) === 1 ? 2 : 1
  }
  return risk
}

// Лучшее направление бегства сейчас. prevYaw — чтобы не дёргаться между
// почти равными вариантами.
// Можно ли мостом по оси yaw: вода сразу впереди, берег в 24 бл., блоков хватает (water-bridge.bridgeWorth).
function bridgeable (bot, yaw) {
  if (process.env.ND_WATER_BRIDGE === '0' || !bot.entity || !bot.inventory) return false
  const wb: typeof import('./water-bridge') = require('./water-bridge')
  const p = bot.entity.position
  const support = new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z))
  const ahead = wb.waterAhead(bot, support, wb.axisOf(yaw))
  const blocks = require('./edges').fillerCount(bot)
  return wb.bridgeWorth({ ...ahead, blocks })
}
function insideArena(p, arena) {
  return !arena || Math.abs(p.x - arena.x) + .3 <= arena.r && Math.abs(p.z - arena.z) + .3 <= arena.r && p.y > (arena.killY ?? -64)
}
// Человек может спрыгнуть вслед: расстояние по высоте не выдаём за бесплатный отрыв.
function descentCost(bot, hs, end, goals, hurt, ticks, states = []) {
  const hp = (bot.health ?? 0) + (require('./read') as typeof import('./read')).absorptionOf(bot, bot.entity)
  if (hurt >= hp) return Infinity
  const air = states.findIndex(st => !st.onGround)
  let cost = goalPull(end, goals) + 60 * hurt / (hp - hurt)
  for (const h of hs) {
    cost += dangerAt(bot, end, h)
    if (h.e.username && h.doc.radius && air >= 0 && h.e.position.y > end.y + 3) {
      const edge = states[air].pos
      const hisArrival = Math.max(0, Math.hypot(h.e.position.x - edge.x, h.e.position.z - edge.z) - 3) / SPRINT_BPS + (ticks - air) / 20
      const lead = Math.max(0, hisArrival - ticks / 20)
      const following = { ...h, e: { ...h.e, position: new Vec3(h.e.position.x, end.y, h.e.position.z) }, doc: { ...h.doc, range: 0, blast: 0 } }
      cost += dangerAt(bot, end, following) / (1 + lead)
    }
    // Цена времени под огнём/в досягаемости — по самой траектории, а не только по тихой конечной клетке.
    cost += states.length ? states.reduce((sum, st) => sum + dangerAt(bot, st.pos, h) * (st.ticks ?? 1), 0) / 20 : dangerAt(bot, bot.entity.position, h) * ticks / 20
  }
  return cost
}
function isDrownedWaterRisk (bot, hs, wetStart: boolean): boolean {
  if (wetStart || !hs.some(h => h.e?.name === 'drowned' && h.d <= 24)) return false
  if ((bot.health ?? 20) <= 10) return true
  const ARMOR_MAP = (require('./armor') as typeof import('./armor')).ARMOR || {}
  const wornArmor = [5, 6, 7, 8].reduce((s, slot) => s + (ARMOR_MAP[bot.inventory?.slots?.[slot]?.name]?.points || 0), 0)
  const hasWeapon = !!bot.inventory?.items?.().some(i => /_(sword|axe)$|^trident$|^mace$|_spear$/.test(i.name))
  return !hasWeapon || wornArmor < 6
}
function pickDirection (bot, hs, prevYaw: number | null = null, goals: any[] = [], arena = null, extra: ((o: { dir: { x: number, z: number }, run: number, end: any }) => number) | null = null, drops = false, allowStay = false) {
  bot = cells(bot)
  const me = bot.entity.position
  let best = null
  const options = []
  const shortOptions = []
  const wetStart = inWater(bot)
  const arenaExit = drops && arena && hs.some(h => h.e.username)
  const swellingCreeper = hs.some(h => h.swelling)
  const drownedWaterRisk = isDrownedWaterRisk(bot, hs, wetStart)
  if (allowStay && !arenaExit) return null
  for (let k = 0; k < 24; k++) {
    const yaw = (k / 24) * Math.PI * 2
    const dir = { x: -Math.sin(yaw), z: -Math.cos(yaw) }
    const run = runLength(bot, dir, 10, 3, arena)
    if (run.len < 1) continue
    const E = run.end
    if (!insideArena(E, arena)) continue
    let cost = 0
    let endDanger = 0
    for (const h of hs) {
      const ed = dangerAt(bot, E, h)
      cost += ed
      endDanger += ed
      // Пробег и падение оплачивают время под ударом одинаково; тихий конец пути не делает сам путь бесплатным.
      // В спидране — также для стрелков, быстрых преследователей и шипящего крипера.
      if ((arenaExit || h.doc.range || h.doc.fast || h.swelling) && run.path?.length) {
        cost += run.path.reduce((sum, st) => sum + dangerAt(bot, st.pos, h) * st.ticks, 0) / 20
      }
      // Пробегать мимо моба ближе его досягаемости — хуже, чем стоять.
      const pass = segDist(me, E, h.e.position)
      if (h.doc.radius && pass < 3) cost += h.doc.weight * (3 - pass) * 6
      if (h.doc.blast && pass < h.doc.blast) cost += (h.swelling ? 40 : 8) * (h.doc.blast - pass) / h.doc.blast
    }
    cost += goalPull(E, goals)
    // Своя цена вызывающего (динамит: где я буду, когда рванёт каждый заряд).
    if (extra) cost += extra({ dir, run: run.len, end: E })
    // Короткий пробег — это тупик впереди.
    cost += (10 - run.len) * 1.5
    // Бег в воду — с суши: в воде тело ~2 бл/с (втрое медленнее спринта), от шипящего крипера в воде не уйти,
    // там утопленники, нора и коробка не строятся (trap0 02.10; wave6-ab Slot 3: крипер в пещерной луже). Уже в воде — не штраф.
    if (run.wet && !wetStart) {
      cost += run.wet * (swellingCreeper ? 25 : drownedWaterRisk ? (bridgeable(bot, yaw) ? 1.5 : 18) : (bridgeable(bot, yaw) ? 0.5 : 2.5))
    }
    if (prevYaw !== null) {
      let dy = Math.abs(yaw - prevYaw) % (Math.PI * 2)
      if (dy > Math.PI) dy = Math.PI * 2 - dy
      cost += dy * 2
    }
    if (run.len >= 2) options.push({ yaw, dir, cost, run: run.len, end: E })
    else shortOptions.push({ yaw, dir, cost, run: run.len, end: E, endDanger })
  }
  // Узкий уступ/карниз (W11 Slot 2): если нет 2-блочного разбега, допускаем 1-блочный шаг, строго снижающий опасность (уход с линии огня).
  if (!options.length && shortOptions.length && !arena) {
    const hereDanger = hs.reduce((sum, h) => sum + dangerAt(bot, me, h), 0)
    for (const o of shortOptions) {
      if (o.endDanger < hereDanger - 0.5) options.push(o)
    }
  }
  // Шаг вниз — такой же вариант, как бег по ярусу; в спидране (arena=null) включаем при плохом/зажатом горизонтальном отходе.
  const speedrunDrop = drops && !arena && hs.length > 0 && (!options.length || Math.max(...options.map(o => o.run)) < 5)
  if (arenaExit || speedrunDrop) options.push(...dropOptions(bot, arena,
    (end, hurt, ticks, states) => descentCost(bot, hs, end, goals, hurt, ticks, states)))
  // Штрафы неотрицательны: останавливаемся лишь когда следующий уже дороже лучшего с краем и теснотой.
  // Сначала известные пути; осмотр пролома нужен, когда геометрии для исполнимого выхода ещё нет.
  options.sort((a, b) => Number(!!a.drop?.inspect) - Number(!!b.drop?.inspect) || a.cost - b.cost)
  for (const o of options) {
    if (best && o.drop?.inspect) break
    if (best && o.cost >= best.cost) break
    if (!o.drop?.inspect) o.cost += edgeRisk(bot, o.end) * 3 + enclosure(bot, o.end) * 2
    // Дорогой прокоп не должен скрывать оставшийся вариант бега по ярусу.
    // Осмотр до следующего плана сравниваем с трёхсекундным последним боем драйвера.
    if (o.drop && o.cost >= descentCost(bot, hs, me, [], 0, o.drop.inspect ? 60 : o.drop.plan.ticks + Math.ceil((o.drop.dig?.ms ?? 0) / 50))) continue
    if (!best || o.cost < best.cost) best = o
  }
  if (best?.drop) best.drop.worth = (plan, hurt) => {
    const end = new Vec3(plan.target.x, plan.target.y, plan.target.z)
    const hp = (bot.health ?? 0) + (require('./read') as typeof import('./read')).absorptionOf(bot, bot.entity)
    return descentCost(bot, hs, end, goals, hurt, plan.ticks, plan.states) + (best.drop.riskCost ?? 0) / hp +
      (best.drop.inspect ? 0 : edgeRisk(bot, end) * 3 + enclosure(bot, end) * 2) <
      descentCost(bot, hs, bot.entity.position, [], 0, best.drop.inspect ? 60 : plan.ticks)
  }
  if (allowStay && best && !best.drop) {
    const ticks = best.run * 20 / SPRINT_BPS
    if (best.cost >= descentCost(bot, hs, me, [], 0, ticks)) return null
  }
  return best
}

// Выход по клеткам (10.10, колизей: «в комнате зажали — не может вычислить траекторию, чтобы выбежать»): лучи
// pickDirection прямые на 10 бл., в комнате все упираются в стены, и дверь сбоку не видна. Обход в ширину по проходимым
// клеткам (как runLength: ноги и голова свободны, под ногами опора, шаг ±1, спуск до 3) на ~20 бл.; клетка годится,
// только если я там раньше любого ходячего (его путь — по прямой, скорость — доля моего спринта). Цель — клетка с
// наименьшей опасностью от всех разом и дальше всех от ближайшего; идти — на клетку пути в 3–4 шагах. null — выхода нет.
function escapeRoute (bot, hs, maxNodes = 1500, radius = 20, goals: any[] = [], arena = null) {
  bot = cells(bot)
  const me = bot.entity.position
  const wetStart = inWater(bot)
  const swellingCreeper = hs.some(h => h.swelling)
  const drownedWaterRisk = isDrownedWaterRisk(bot, hs, wetStart)
  const walkers = hs.filter(h => h.doc.radius > 0 && h.d < 32)
  const start = { x: Math.floor(me.x), y: Math.floor(me.y + 0.01), z: Math.floor(me.z) }
  const key = (c) => `${c.x},${c.y},${c.z}`
  const prev = new Map([[key(start), null]])
  const steps = new Map([[key(start), 0]])
  const open = b => b && b.boundingBox === 'empty' && b.name !== 'cobweb' && !HURTS.has(b.name)
  const stand = (x, y, z) => {
    if (!insideArena({ x: x + .5, y, z: z + .5 }, arena)) return false
    const g = bot.blockAt(new Vec3(x, y - 1, z))
    return open(bot.blockAt(new Vec3(x, y, z))) && open(bot.blockAt(new Vec3(x, y + 1, z))) && g && !HURTS.has(g.name) && (g.boundingBox === 'block' || g.name === 'water')
  }
  const q = [start]
  let best = null
  const cands = []
  for (let i = 0; i < q.length && q.length < maxNodes; i++) {
    const c = q[i]; const s = steps.get(key(c))
    if (s >= 2) {
      const P = new Vec3(c.x + 0.5, c.y, c.z + 0.5)
      let cost = 0; let near = Infinity
      for (const h of hs) cost += dangerAt(bot, P, h)
      for (const h of walkers) near = Math.min(near, P.distanceTo(h.e.position))
      const wf = bot.blockAt(new Vec3(c.x, c.y, c.z))
      const wg = bot.blockAt(new Vec3(c.x, c.y - 1, c.z))
      const wetCell = !wetStart && (wf?.name === 'water' || wg?.name === 'water')
      const wetPenalty = wetCell ? (swellingCreeper ? 50 : drownedWaterRisk ? 40 : 4) : 0
      const score = cost - Math.min(near, 16) * 2 + edgeRisk(bot, P) * 2 + goalPull(P, goals) + wetPenalty
      cands.push({ c, score, s })
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = c.x + dx; const z = c.z + dz
      if (Math.hypot(x - start.x, z - start.z) > radius) continue
      for (const dy of [0, 1, -1, -2, -3]) {
        const y = c.y + dy
        if (!stand(x, y, z)) continue
        if (dy === 1 && !open(bot.blockAt(new Vec3(c.x, c.y + 2, c.z)))) break
        if (dy < 0 && [c.y + 1, c.y, c.y - 1].some(yy => yy > y + 1 && !open(bot.blockAt(new Vec3(x, yy, z))))) break
        const n = { x, y, z }; const k = key(n)
        if (!steps.has(k)) {
          // Добегу ли раньше него: мой путь шагами, его — по прямой, запас на удар 1.5 бл. (один удар на выходе лучше угла).
          const P = new Vec3(x + 0.5, y, z + 0.5)
          const mine = (s + 1) / SPRINT_BPS
          if (!walkers.some(h => (P.distanceTo(h.e.position) - 1.5) / (h.doc.fast ? SPRINT_BPS : SPRINT_BPS * 0.65) < mine)) {
            steps.set(k, s + 1); prev.set(k, c); q.push(n)
          }
        }
        break
      }
    }
  }
  cands.sort((a, b) => a.score - b.score)
  for (const o of cands.slice(0, 5)) { o.score += enclosure(bot, new Vec3(o.c.x + 0.5, o.c.y, o.c.z + 0.5)) * 2; if (!best || o.score < best.score) best = o }
  if (!best) return null
  // Стою в лучшем месте, чем любое достижимое — выхода нет.
  const here = hs.reduce((a, h) => a + dangerAt(bot, me, h), 0) - Math.min(16, Math.min(Infinity, ...walkers.map(h => me.distanceTo(h.e.position)))) * 2 + enclosure(bot, me) * 2
  if (best.score >= here - 1) return null
  const path = []
  for (let c = best.c; c; c = prev.get(key(c))) path.unshift(c)
  const wp = path[1]
  return { yaw: Math.atan2(-(wp.x + 0.5 - me.x), -(wp.z + 0.5 - me.z)), to: best.c, steps: best.s, nodes: q.length }
}
const SPRINT_BPS = 5.6
// Куда бежать выгоднее (10.10: «просчитывал, куда убегать — где сундук, где союзники»): точки от тактики (свои, неоткрытые
// сундуки) — бег к ближней из них дешевле. 0.4 за блок до ближайшей, не больше 8: опасность от врагов весит больше.
function goalPull (P, goals) {
  if (!goals?.length) return 0
  return Math.min(8, 0.4 * Math.min(...goals.map(g => Math.hypot(g.x - P.x, Number.isFinite(g.y) ? g.y - P.y : 0, g.z - P.z))))
}

// Оторвались: ходячие дальше safeDist, а стрелки дальше дальности своего оружия или не видят глаз.
function shaken (bot, hs, safeDist) {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  return !hs.some(h => h.doc.radius && h.d < safeDist ||
    h.doc.range && h.d < h.doc.range && raySees(bot, eye, h.e.position.offset(0, (h.e.height || 1.8) * 0.9, 0)))
}

// Сам побег. Возвращает, когда вокруг безопасно, когда прижали (cornered) или
// по времени. safeDist — дальше скольких блоков от ближайшего ходячего врага
// считаем, что оторвались.
async function smartFlee (session, ctl, { timeoutMs = 12000, safeDist = 14, reason = null, foes = [], chaseExit = false, goals = [], arena = null, walkOnly = false }: any = {}) {
  const bot = session.bot
  if (arena?.avoid !== undefined && (!Array.isArray(arena.avoid) || !arena.avoid.every(e => e && [e.x, e.y, e.z, e.r].every(Number.isFinite) && e.r >= 0))) throw new Error('invalid arena avoid')
  try { bot.pathfinder.setGoal(null) } catch {}
  const deadline = gameClock.now() + timeoutMs
  const set = (k, v) => { try { bot.setControlState(k, v) } catch {} }
  const stop = () => { for (const k of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) set(k, false) }
  ctl.onAbort.push(stop)
  // Рефлекс края (edges.js) и на бегу: спринт скользит дальше шага, который
  // проверяет stepSafe, а удар в спину кидает на 2-4 блока (2026-09-25).
  const edgeGuard = (require('./edges') as typeof import('./edges')).guard(bot)
  ctl.onAbort.push(() => edgeGuard.stop())

  const start = xyz(bot.entity.position)
  const fromNames = new Set()
  let prevYaw = null
  let plan = null
  let replanAt = 0
  let dodges = 0
  let dodgeUntil = 0
  let dodgeKey = null
  let cornered = 0
  let barrierTried = false
  let rearBarrier: string | undefined
  let airborneMiss: import('vec3').Vec3 | null = null
  let jukeNext = 0; let jukeUntil = 0; let jukeYaw = 0; let jukes = 0; let lunges = 0; let bridges = 0
  // S4d (07.10; ND_S4D=0 — прежний бег до срока): бег, за которым ходячий держится в 5 бл., не отрывает — так и сказать
  // через 3 игр. с, а не бежать 12 с к краю. Спринт 5.6 бл/с против зомби ~2.3, иссушителя ~2.75 (скорость моба ~ квадрат
  // атрибута .23/.25, javap) и паука ~4: на открытом месте за 3 с отрыв 5–10 бл.; держится рядом — значит площадка
  // ограничена или бег кружит (S4c, натив s4c-ab/ab2: иссушитель снова в 4 бл. в начале каждого 12-секундного бега,
  // 7 падений с края из 16 фаз). Счёт погонь тактики (escape-progress RUN_FAILURES) после двух таких — бой на месте.
  // Только по просьбе (chaseExit — тактика): у отхода навыков свой расчёт.
  const chase = chaseExit && process.env.ND_S4D !== '0' ? { t0: gameClock.now(), d0: null as number | null } : null

  try {
    while (!ctl.aborted && gameClock.now() < deadline) {
      if (!bot.entity || (bot.health ?? 20) <= 0) return { mode: 'погиб на бегу', from: [...fromNames] }
      // Стрелки — до дальности их оружия по jar (гаст 64): «оторвался» — когда ни один не видит или все дальше своей дальности.
      const visible = walkOnly ? new Set((require('./perception/eyes') as typeof import('./perception/eyes')).entities(bot, { radius: 64 }).filter(e => e.seen).map(e => e.id)) : null
      const hs = hostilesAround(bot, 64, foes).filter(h => !visible || visible.has(h.e.id))
      // Overlapping loot exclusions are remembered risk, not physical walls or live hidden entities.
      for (const e of arena?.avoid || []) {
        const position = new Vec3(e.x, e.y, e.z)
        if (!hs.some(h => h.e.position.equals(position))) hs.push({ e: { name: 'player', position },
          doc: { ...playerDoctrine(), radius: e.r }, d: position.distanceTo(bot.entity.position), remembered: true })
      }
      for (const h of hs) if (!h.remembered && h.d < 16) fromNames.add(h.e.username || h.e.name)
      const walker = hs.find(h => !h.remembered && h.doc.radius > 0)
      if (chase && walker) {
        chase.d0 ??= walker.d
        // (S4d опыт «прижат к краю»: преследователь в 3 бл. у обрыва — конец бега как погоня. Натив s4d-ab3: без брони падений B 3 против
        // A 1 — стойка у края под ударами хаска с копьём сбрасывает так же, как бег; откатил.)
        if (gameClock.now() - chase.t0 >= 3000 && walker.d <= 5 && walker.d <= chase.d0 + 0.5) {
          stop()
          return { mode: 'не отрывается', chased: true, from: [...fromNames], pursuer: walker.e.username || walker.e.name,
            distance: Math.round(walker.d * 10) / 10, at: xyz(bot.entity.position),
            ran: Math.round(bot.entity.position.distanceTo(new Vec3(start.x, start.y, start.z))) }
        }
      }

      const pos = bot.entity.position
      const stillRetreating = walkOnly && goals.length > 0 &&
        Math.hypot(pos.x - goals[0].x, pos.z - goals[0].z) > 3 &&
        Math.hypot(pos.x - start.x, pos.z - start.z) < 6
      if (!stillRetreating && shaken(bot, hs, safeDist)) {
        stop()
        return {
          mode: 'оторвался',
          from: [...fromNames],
          at: xyz(bot.entity.position),
          ran: Math.round(bot.entity.position.distanceTo(new Vec3(start.x, start.y, start.z))),
          ...(rearBarrier && { rearBarrier }),
          dodges: dodges || undefined, jukes: jukes || undefined, lunges: lunges || undefined, bridged: bridges || undefined
        }
      }

      const now = gameClock.now()
      const swell = hs.find(h => h.swelling && h.d < 6)
      if (swell && swell.d <= 5 && !barrierTried && (!plan || inWater(bot))) {
        barrierTried = true
        stop()
        const bar = await (require('./survival/refuge-body') as typeof import('./survival/refuge-body')).placeCreeperBarrier(bot, swell.e, ctl).catch(() => ({ put: 0, cell: null }))
        if (bar.put) rearBarrier = 'creeper_barrier'
        if (ctl.aborted) break
      }
      const retryEscape = !plan && (bot.entity.onGround !== false || !airborneMiss || !airborneMiss.equals(bot.entity.position.floored()))
      if (retryEscape || now >= replanAt || swell) {
        const view = walkOnly ? observedEscapeView(bot) : bot
        plan = pickDirection(view, hs, prevYaw, goals, arena, null, !walkOnly)
        // Прямой бег короткий (стены, комната) или прижали — путь по клеткам к выходу (ND_FLEE_ROUTE=0 — только лучи).
        if (process.env.ND_FLEE_ROUTE !== '0' && hs.some(h => h.doc.radius > 0 && h.d < 16) && (!plan || plan.drop || plan.run < 8)) {
          const r = escapeRoute(view, hs, 1500, 20, goals, arena)
          if (r) {
            const end = new Vec3(r.to.x + .5, r.to.y, r.to.z + .5)
            const cost = descentCost(view, hs, end, goals, 0, Math.ceil(r.steps / SPRINT_BPS * 20)) + edgeRisk(view, end) * 3 + enclosure(view, end) * 2
            if (!plan?.drop || cost < plan.cost) plan = { yaw: r.yaw, run: r.steps, route: true }
          }
        }
        if (plan?.drop) {
          // Жемчуг сравниваем с тем же выходом до траты предмета; последний прицел пересчитается при броске.
          stop()
          const pearl = !walkOnly && await pearlOut(bot, hs, arena, plan.cost, goals)
          if (ctl.aborted) break
          if (pearl) return { mode: 'ушёл жемчугом вместо падения', pearl, at: xyz(bot.entity.position) }
          const ok = await runDrop(bot, ctl, plan, edgeGuard, arena, descent => bot.emit('nd_flee_drop', descent))
          if (ctl.aborted) break
          // Пролом только открыл обзор: пол за стеной теперь можно увидеть и оценить, а не считать воздухом заранее.
          if (ok && plan.drop.inspect) { plan = null; replanAt = 0; continue }
          if (ok) return { mode: plan.drop.exit ? 'проломил выход' : 'спрыгнул на нижний ярус', at: xyz(bot.entity.position), damage: plan.drop.hurt }
          plan = null; replanAt = 0
          // Невзведённый MLG/изменившийся блок не должны замыкать микрозадачи и останавливать физику тела.
          await sleep(50)
          continue
        }
        replanAt = now + 300
        if (!plan) {
          cornered++
          // Прижали, а в рюкзаке жемчуг — вылететь через головы (5 хп за
          // жизнь, если их больше шести).
          if (!walkOnly && cornered >= 2 && (bot.health ?? 20) > 6) {
            const out = await pearlOut(bot, hs, arena)
            if (out) return { mode: 'прижали — ушёл жемчугом', pearl: out, from: [...fromNames], at: xyz(bot.entity.position) }
          }
          // После отбрасывания на уровне ног может ещё не быть ни одной проходимой клетки.
          // Последний бой решаем с опоры, когда уже можно проверить выход пешком или вплавь.
          if (cornered >= 3) {
            if (bot.entity.onGround !== false || inWater(bot)) {
              stop()
              return { mode: 'прижали — бежать некуда', cornered: true, from: [...fromNames], at: xyz(bot.entity.position) }
            }
            // Без опоры повторяем обзор при смене клетки, приземлении или очередном пересчёте.
            airborneMiss = bot.entity.position.floored()
          }
        } else {
          airborneMiss = null
          cornered = 0
          prevYaw = plan.yaw
          const HEAVY_MELEE_MOB = /^(piglin_brute|wither_skeleton|hoglin|zombie|creeper|vindicator)$/
          const packMod: typeof import('./pack') = require('./pack')
          const dimName = /nether/.test(String(bot.game?.dimension || '')) ? 'the_nether' : 'overworld'
          const canBlockMob = !arena && !!bot.inventory && walker && !walker.e.username && HEAVY_MELEE_MOB.test(walker.e.name || '') &&
            packMod.buildCount(bot, dimName) > packMod.RESERVE.build
          if (!barrierTried && bot.entity.onGround && walker && !walker.doc.range && walker.d < walker.doc.radius &&
            ((arena && walker.e.username) || canBlockMob) &&
            !hs.some(h => h !== walker && h.d < h.doc.radius)) {
            const barrier = await (require('./combat/rear-barrier') as typeof import('./combat/rear-barrier')).blockBehind(bot, walker.e, {
              ctl, retreatYaw: plan.yaw, arena, deadline, stop() { barrierTried = true; stop() }
            })
            if (barrier.ok) rearBarrier = barrier.how
            if (ctl.aborted) break
          }
        }
      }
      if (plan) {
        // Эндермену в глаза не смотрим: взгляд чуть вниз.
        const pitch = hs.some(h => h.e.name === 'enderman' && h.d < 24) ? -0.35 : 0
        // Рывок в сторону (10.10: «догоняю и бью одним ударом — пусть стрейфит резко»): быстрый преследователь (игрок, паук)
        // в 6 бл. — раз в 0.4–0.9 с (случайно, чтобы не читался ритм) уход на 50–80° туда, где свободно и тише, на 0.25–0.4 с.
        const fastNear = hs.find(h => !h.remembered && h.doc.radius && h.doc.fast && h.d < 6)
        if (!walkOnly && fastNear && now >= jukeNext) {
          const turn = (50 + Math.random() * 30) * Math.PI / 180
          const side = [1, -1].map(sg => { const y = plan.yaw + sg * turn; const run = runLength(bot, { x: -Math.sin(y), z: -Math.cos(y) }, 4, 3, arena)
            return { y, ok: run.len >= 3 && insideArena(run.end, arena), cost: hs.reduce((a, h) => a + dangerAt(bot, run.end, h), 0) + Math.random() * 4 } })
            .filter(o => o.ok).sort((a, b) => a.cost - b.cost)[0]
          if (side) { jukeYaw = side.y; jukeUntil = now + 250 + Math.random() * 150; jukes++ }
          jukeNext = now + 400 + Math.random() * 500
        }
        if (!fastNear) jukeNext = 0
        bot.look(now < jukeUntil ? jukeYaw : plan.yaw, pitch, true).catch(() => {})
        // Копьё с «Выпадом» (pvp/lunge): укол по ходу бега — рывок 0.458·уровень бл/т, когда погоня в 8 бл. и сытости хватает.
        if (now >= jukeUntil && walker) {
          const y = plan.yaw
          const lj = await require('./pvp/lunge').lungeFlee(bot, y, { chaseD: walker.d, clear: n => runLength(bot, { x: -Math.sin(y), z: -Math.cos(y) }, n, 3, arena).len >= n })
          if (lj === 'jab') lunges++
        }
        // Вода прямо по ходу и мост выгоден — мост (water-bridge), потом бег дальше.
        if (now >= jukeUntil && !inWater(bot) && bot.entity.onGround && bridgeable(bot, plan.yaw)) {
          const wb: typeof import('./water-bridge') = require('./water-bridge')
          const p0 = bot.entity.position
          const ahead = wb.waterAhead(bot, new Vec3(Math.floor(p0.x), Math.floor(p0.y) - 1, Math.floor(p0.z)), wb.axisOf(plan.yaw))
          const br = await wb.waterBridge(bot, ctl, plan.yaw, { maxBlocks: ahead.water })
          bridges = (bridges || 0) + br.placed
        }
        const f = keyDir(bot, 'forward')
        const wet = inWater(bot)
        const p = bot.entity.position
        const next = bot.entity.onGround && levelPartialFloor(bot, p) ? runLength(bot, f, 1, 0, arena) : null
        const level = next?.len === 1 && next.end.y === p.y
        set('forward', (level || stepSafe(bot, f) || wet) && insideArena(p.offset(f.x, 0, f.z), arena))
        set('sprint', (bot.food ?? 20) > 6 && !wet)
        // Прыжок: стена по ходу или вода (всплыть).
        const ahead = bot.blockAt(bot.entity.position.offset(f.x * 0.8, 0, f.z * 0.8).floored())
        set('jump', wet || !level && !!(ahead && ahead.boundingBox === 'block'))
      }

      // Стрелы и шары — шаг в сторону поверх бега.
      const inc = threats.incoming(bot).filter(p => p.ticks <= 10)
      if (inc.length && now > dodgeUntil) {
        dodgeKey = threats.dodgeKey(bot, inc[0], k => stepSafe(bot, keyDir(bot, k)) && insideArena(bot.entity.position.offset(keyDir(bot, k).x, 0, keyDir(bot, k).z), arena))
        if (dodgeKey) { dodgeUntil = now + 300; dodges++ }
      }
      const dodging = dodgeKey && now < dodgeUntil && insideArena(bot.entity.position.offset(keyDir(bot, dodgeKey).x, 0, keyDir(bot, dodgeKey).z), arena)
      set('left', dodging && dodgeKey === 'left')
      set('right', dodging && dodgeKey === 'right')

      await sleep(50)
    }
  } finally {
    stop()
    edgeGuard.stop()
  }
  return { mode: 'бежал до конца срока', from: [...fromNames], at: xyz(bot.entity.position), ...(rearBarrier && { rearBarrier }),
    dodges: dodges || undefined, jukes: jukes || undefined, lunges: lunges || undefined, bridged: bridges || undefined, reason: reason || undefined }
}

// Жемчуг туда, где безопаснее всего. Точка переноса считается честно
// (throw.js: физика броска 1.21, своё движение, перенос в позицию жемчуга на
// тик раньше удара), и отбрасываются лава, пустота и обрывы. Раньше бросок
// шёл «под 20° в самую тихую сторону» — куда он ляжет на самом деле, никто не
// считал.
async function pearlOut (bot, hs, arena = null, cheaperThan = Infinity, goals = []) {
  const pearl = bot.inventory.items().find(i => i.name === 'ender_pearl')
  if (!pearl || !throwMod.canSurvivePearl(bot)) return null
  // W132/8: жемчуг нужен на очки Энда; при keepInv=false смерть обнуляет забег. Бросаем только при целом
  // резерве или прямой угрозе жизни (лава/огонь без FR/низкое хп) — с явным логом съёма резерва.
  const hop: typeof import('./pearl-hop') = require('./pearl-hop')
  const resv = hop.pearlReserve(bot)
  const frEffect = bot.registry?.effectsByName?.FireResistance || bot.registry?.effectsByName?.fire_resistance
  const burning = !!(bot.entity?.isOnFire || (bot as any).isOnFire) && !(frEffect && bot.entity?.effects?.[frEffect.id])
  const lifeThreat = !!bot.entity?.isInLava || burning || (bot.health ?? 20) <= 6
  if (resv.afterThrow < 0 && !lifeThreat) {
    console.log(`[pearl-reserve] flee.pearlOut: не бросаем — жемчуг ${resv.pearls}, очки ${resv.eyes} (нужно ещё ${resv.need}), остаток после броска ${resv.afterThrow}`)
    return null
  }
  if (resv.afterThrow < 0) console.log(`[pearl-reserve] flee.pearlOut: аварийный съём резерва — жемчуг ${resv.pearls}, остаток после броска ${resv.afterThrow} (резерв на очки ${resv.need}), угроза жизни`)
  const price = (tp, land) => {
    if (!insideArena(tp, arena)) return -Infinity
    // W132/8: враг в клетке посадки — перенос в него урон/смерть; другое направление, штраф за близость.
    const mob = hop.mobAtLand(bot, tp, 1.5)
    if (mob && mob.cell.equals(tp.floored())) return -Infinity
    const cost = descentCost(bot, hs, tp, goals, hop.pearlDamage(bot), land?.ticks ?? 0)
      + edgeRisk(bot, tp) * 3 + enclosure(bot, tp) * 2
      + (mob && mob.d <= 2.5 ? (2.5 - mob.d) * 4 : 0)
    return cost < cheaperThan ? -cost : -Infinity
  }
  const pick = throwMod.escapePick(bot, price)
  if (Number.isFinite(cheaperThan)) {
    const from = bot.entity.position.offset(0, (require('./pick') as typeof import('./pick')).eyeHeight(bot) - .1)
    const airborne = !bot.entity.onGround
    const moved = bot.entity.velocity
    const quote = pick({ from, moved, airborne, landing: (y, p) => throwMod.landing(bot, from, y, p, throwMod.KINDS.ender_pearl, moved, airborne) })
    if (!quote || !Number.isFinite(quote.sc)) return null
  }
  try {
    await bot.equip(pearl, 'hand')
    const r = await throwMod.throwAt(bot, null, {
      item: bot.heldItem,
      who: 'flee.pearlOut', skill: 'flee',
      // В прыжке на месте, если так перенесёт в более тихое место (06.10: +0.42 к вертикали — на 30 % дальше).
      jump: 'auto',
      pick: ctx => { const q = pick(ctx); return q && Number.isFinite(q.sc) ? q : null }
    })
    if (!r || !r.thrown) return null
    await sleep(1500)
    return { yawDeg: r.yawDeg, to: r.land || undefined }
  } catch { return null }
}

// Штраф pathfinder'у за клетки рядом с врагами — чтобы обычная ходьба
// (goto, explore, mine) не прокладывала путь сквозь толпу. Позиции врагов
// кэшируются на полсекунды: функция зовётся на каждую клетку поиска.
function mobAvoidance (bot, visibleOnly = false) {
  let cache = { at: 0, list: [] }
  return (block) => {
    // Идти К мобу нарочно (удар-вызов эндермена в pearls.js): обход мобов
    // выключен на время этого шага — иначе в искажённом лесу (20+ эндерменов в
    // 40 блоках) каждая клетка у цели стоила 50+ и тело к ней не подходило.
    if (bot._ndNoMobAvoid) return 0
    const now = gameClock.now()
    if (now - cache.at > 500) {
      const visible = visibleOnly ? new Set<number>((require('./perception/eyes') as typeof import('./perception/eyes'))
        .entities(bot, { radius: 40 }).filter(e => e.seen).map(e => e.id)) : undefined
      cache = { at: now, list: bot.entity && bot.entities ? hostilesAround(bot, 40, [], visible)
        .filter(h => process.env.ND_BRUTE_MEMORY !== '1' || h.e.name !== 'piglin_brute')
        .map(h => ({ p: visibleOnly ? h.e.position.clone() : h.e.position, doc: h.doc, swelling: h.swelling, name: h.e.name })) : [] }
    }
    if (!cache.list.length) return 0
    let cost = 0
    const P = block.position
    // Клетка из непрогруженного чанка приходит от pathfinder'а заглушкой без
    // position (movements.js getBlock), и обращение к P.x роняло весь демон:
    // исключение летит из physicsTick (замер try-blaze-rods, 2026-09-25).
    if (!P) return 0
    // _ndMobAvoidOnly (Set имён) — обходить только этих: в бастионе с золотым
    // шлемом пиглины нейтральны, а их 19 штук с радиусом 7 делали двор
    // «непроходимым» для поиска пути (ферма 29.09) — обходим брутов и хоглинов.
    const only = bot._ndMobAvoidOnly
    for (const h of cache.list) {
      if (only && !only.has(h.name)) continue
      const dx = P.x + 0.5 - h.p.x
      const dz = P.z + 0.5 - h.p.z
      const dy = P.y - h.p.y
      if (Math.abs(dy) > 6) continue
      const d = Math.hypot(dx, dz)
      const r = Math.max(h.doc.radius || 0, h.doc.blast || 0)
      if (r && d < r) cost += (r - d) * (h.swelling ? 20 : h.doc.weight)
    }
    // Цена обхода, не запрет: шаг дороже 100 pathfinder отбрасывает (movements.getMoveForward), и семья белых медведей
    // у столба закрыла все восемь клеток — 35 мин «noPath, visited 1», потом смерть от медведя (cl-l 14.10).
    return Math.min(cost, MOB_AVOID_CAP)
  }
}
const MOB_AVOID_CAP = 60

export { smartFlee, hostilesAround, shaken, pickDirection, escapeRoute, edgeRisk, enclosure, runLength, insideArena, mobAvoidance, DOCTRINE, creeperSwelling, pearlOut }

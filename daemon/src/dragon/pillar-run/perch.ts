'use strict'
// Бой с драконом (dragon/pillar-run.ts): насест: кровать в голову, уход спереди, подход к насесту, удар по голове.
// perchAttack — оркестр насеста: состояние — объект pa (PerchAttack), фазы до удара и шаги цикла удара — ниже.
import { gameClock, Vec3, overlap, playerBox, inflate, findItem, FILLER_RE, cloudsOf, DEBUG, dbg, sleep, CENTER, isSolid, yieldTick, stepTo, dragonOf, phaseOf, PHASE, items, build, EYE, SITTING, partsOf, clearControls, PHASE_RU, hpOf, fireballsOf, pvp, BREATH_R, boxDist, PART, cloudHits, HEAD_AHEAD, BREATH_AHEAD, zonesOf, pick } from '../dig-down-to'
import { hunters, doing, inClouds, pickSpot, nearPillar, r1, podiumTop, HOLE_TOP, duckPlan, duck, breathOf, standY, hasEffect, sight, takeoffBoxes, STAY_R, awayFromHead, hitBy, straightWalkable, usePotion } from '../fall-guard'
import { dangerAt, countOf, evade, noteNear, sneakPlace, lookAtSafe, segPoint2, SCAN_RANGE, bedPlan, takeoffSidestep } from '../evade-raw'
import { meleeSpot, bowlMeleeSpot } from '../pillar-plan'
import { sitRec, sightKey, sitState, blindKnown, takeoffOnHit, hazardNow, noteSitDamage } from './sight-zones'
import { walkTo, heal, canHealNow } from './walk'


async function bedBlast (session, ctl, rep, stats, track) {
  const bot = session.bot
  const d0 = dragonOf(bot)
  if (!d0) return null
  const sitting = () => { const dd = dragonOf(bot); return !!dd && SITTING.has(phaseOf(bot, dd)) }
  const blast: any = { at: Math.round(hpOf(bot, d0) ?? 0), beds: 0, dmg: 0, dist: [] }
  // Дракон ударил, пока шли к месту кровати (голова довернулась) — бросить:
  // d8-22 (30.09, 269–270 с) — два удара по 6 на пути к кровати, смерть позже.
  const tBed = gameClock.now()
  const struck = () => (hitBy.get(d0.id) || 0) > tBed
  // Взрыв кровати поджигает (fire = true): огнестойкость, если есть.
  if (bot.entity.position.distanceTo(d0.position) > HEAD_AHEAD + 4) await usePotion(bot, stats, 'fire_resistance')
  // Каждая кровать — по новому плану: взрыв выбивает пол под изножьем и
  // заслон (прогон: вторая кровать на старое место — «ответа от сервера нет»).
  for (let n = 0; n < 4 && !ctl.aborted && sitting() && countOf(bot, /_bed$/) > 0; n++) {
    await yieldTick()
    const d = dragonOf(bot)
    const parts = partsOf(bot, d, track)
    // Смелый (идёт к месту кровати сквозь облако огня, 3 за удар) — только с
    // запасом: жать кровать можно с 16 хп и выше (см. ниже).
    const brave = bot.health >= 19 || (hasEffect(bot, 'absorption') && bot.health >= 14)
    const plan = bedPlan(bot, d, parts, { brave })
    if (!plan) { if (!n) stats.bedNoSpot = (stats.bedNoSpot || 0) + 1; blast.why = blast.why || 'нет места под кровать'; break }
    if (!n) stats.beds.push(blast)
    blast.dist.push(+plan.dist.toFixed(1))
    doing(ctl, 'bed:walk')
    if (Math.hypot(bot.entity.position.x - plan.feet.x, bot.entity.position.z - plan.feet.z) > 0.5) {
      // Рядом и на одной высоте — клавишами (pathfinder с ценой облаков и зон
      // головы на 7 с не успевал: «не дошёл за 7с» три посадки подряд).
      const near = bot.entity.position.distanceTo(plan.feet) < 7 && Math.abs(bot.entity.position.y - plan.feet.y) < 1.2
      const s1 = near ? await stepTo(bot, ctl, plan.feet, { ms: 3000, sprint: false, stopAt: 0.3, stop: struck }) : { ok: false }
      if (struck()) { blast.why = 'ударил дракон'; const rs = sitRec && !sitRec.ended ? sitRec : null; if (rs) rs.hitBack = gameClock.now(); break }
      const w = s1.ok ? s1 : await walkTo(session, ctl, plan.feet, { range: 0, timeoutMs: 12000, hazards: brave ? 'noclouds' : true })
      if (struck()) { blast.why = 'ударил дракон'; const rs = sitRec && !sitRec.ended ? sitRec : null; if (rs) rs.hitBack = gameClock.now(); break }
      if (!w.ok && Math.hypot(bot.entity.position.x - plan.feet.x, bot.entity.position.z - plan.feet.z) > 0.9) { blast.why = `не дошёл до места: ${w.why}`; break }
      await stepTo(bot, ctl, plan.feet, { ms: 800, sprint: false, stopAt: 0.15 })
    }
    clearControls(bot)
    if (!sitting()) break
    const hz = hazardNow(bot, { parts: partsOf(bot, dragonOf(bot), track) })
    if (hz && !(brave && /облако/.test(hz.kind))) { blast.left = `опасность: ${hz.kind}`; break }
    const hAt = new Vec3(plan.H.x, plan.g, plan.H.z)
    const wAt = new Vec3(plan.W.x, plan.g, plan.W.z)
    // Кровать: изножье на F, изголовье — туда, куда смотрим (D).
    doing(ctl, 'bed:place')
    try {
      await bot.equip(findItem(bot, /_bed$/), 'hand')
      await build.withTimeout(bot.placeBlock(bot.blockAt(new Vec3(plan.F.x, plan.g - 1, plan.F.z)), new Vec3(0, 1, 0)), 2500)
    } catch (e) { dbg('bed place', e.message) }
    await sleep(100)
    const hb = bot.blockAt(hAt)
    if (!hb || !/_bed$/.test(hb.name)) { blast.why = `кровать не встала (${hb ? hb.name : '?'})`; break }
    // Заслон после кровати: с ним клик по полу под F уже не виден. Два блока
    for (const w of [wAt, wAt.offset(0, 1, 0)]) {
      if (isSolid(bot.blockAt(w))) continue
      const r = await sneakPlace(bot, w, { timeoutMs: 2500 })
      if (!r.ok) { blast.why = `заслон не встал: ${r.reason || r.why}`; break }
    }
    if (blast.why) break
    // Хп — с запасом на неудачный взрыв (~16 в открытую с трёх блоков).
    if (bot.health < 16 && !hasEffect(bot, 'absorption')) { blast.why = `мало хп (${Math.round(bot.health)}) для кровати`; break }
    // Щёлкать — только стоя на своём месте за заслоном: рефлекс «на блок» (облако
    {
      const pp = bot.entity.position
      if (Math.hypot(pp.x - plan.feet.x, pp.z - plan.feet.z) > 0.6 || Math.abs(pp.y - plan.feet.y) > 0.3) { blast.why = 'не за заслоном — не щёлкаю'; break }
    }
    // Щёлкнуть изголовье поверх заслона: в руке — не кровать (иначе клик
    // может уйти в установку второй), не крадучись.
    const w = items.bestWeapon(bot)
    if (w) await bot.equip(w, 'hand').catch(() => {})
    bot.setControlState('sneak', false)
    const before = hpOf(bot, dragonOf(bot))
    const myHp = bot.health
    doing(ctl, 'bed:click')
    if (ctl.trace) ctl.trace.ev('bed', { dragonHp: before, me: myHp, dist: +plan.dist.toFixed(1) })
    try { await bot.activateBlock(hb, new Vec3(0, 1, 0), new Vec3(0.5, 0.56, 0.5)) } catch (e) { dbg('bed use', e.message) }
    await sleep(300)
    const gone = !bot.blockAt(hAt) || !/_bed$/.test(bot.blockAt(hAt).name)
    if (!gone) { blast.why = 'щёлкнул — не взорвалась'; break }
    blast.beds++
    stats.bedsUsed = (stats.bedsUsed || 0) + 1
    const dd = dragonOf(bot)
    const after = dd ? hpOf(bot, dd) : 0
    if (before != null && after != null && after < before) { blast.dmg += before - after; stats.dmg += before - after; if (sitRec && !sitRec.ended) sitRec.dmg = (sitRec.dmg || 0) + before - after }
    blast.selfDmg = Math.round(((blast.selfDmg || 0) + Math.max(0, myHp - bot.health)) * 10) / 10
    dbg('bed', 'dragon', before, '->', after, 'me', myHp, '->', bot.health)
    // Взрыв перевалил сидячий урон за 50 — взлёт, а мы у головы: сразу вбок от оси.
    if (dd && phaseOf(bot, dd) === PHASE.TAKEOFF) { await takeoffSidestep(bot, ctl, dd, 'взлёт от кровати'); break }
    // Огонь под ногами — шаг назад, прочь от заслона.
    const fire = bot.blockAt(bot.entity.position.floored())
    if (fire && /fire/.test(fire.name)) await stepTo(bot, ctl, bot.entity.position.offset(-plan.D.x * 2, 0, -plan.D.z * 2), { ms: 900, stopAt: 0.4 })
    if (bot.health < 16) break
  }
  blast.dmg = Math.round(blast.dmg)
  return blast.beds || blast.why ? blast : null
}

async function leaveFront (session, ctl, stats, d, rec) {
  const bot = session.bot
  doing(ctl, 'perch:leave')
  const boxes = takeoffBoxes(d.position, d.yaw)
  const me0 = bot.entity.position
  const farOk = blindKnown(rec) || me0.distanceTo(d.position) <= STAY_R + 0.5
  if (!boxes.some(b => overlap(playerBox(me0), b)) && farOk) { doing(ctl, 'perch:away'); await lookAtSafe(bot, d.position.offset(0, 2, 0)); await sleep(150); return true }
  // Сперва — вбок от головы и шеи (awayFromHead), потом место на СВОЕЙ стороне
  const parts = partsOf(bot, d, null)
  if (Math.hypot(me0.x - parts.headC.x, me0.z - parts.headC.z) < 6.5) await stepTo(bot, ctl, awayFromHead(d, parts, me0, 3.5), { ms: 1100, stopAt: 0.4 })
  const dir = parts.dir
  const sideOf = f => Math.sign((f.x - d.position.x) * dir.z - (f.z - d.position.z) * dir.x) || 1
  const me = bot.entity.position
  const mySide = sideOf(me)
  const far = f => !blindKnown(rec) && f.distanceTo(d.position) > STAY_R
  // Путь к месту — не мимо головы: c2-4 (30.09, 227–231 с) — от морды к месту
  const hd0 = Math.hypot(me.x - parts.headC.x, me.z - parts.headC.z)
  const byHead = f => segPoint2(me, f, parts.headC) < Math.min(5.5, hd0 - 0.3)
  const spot = pickSpot(bot, { x: d.position.x, z: d.position.z }, { rMin: 10, rMax: blindKnown(rec) ? 20 : 15, prefer: me, avoid: f => sideOf(f) !== mySide || boxes.some(b => overlap(playerBox(f), inflate(b, 1))) || nearPillar(bot, f, 2) || far(f) || byHead(f) }) ||
    pickSpot(bot, { x: d.position.x, z: d.position.z }, { rMin: 10, rMax: blindKnown(rec) ? 20 : 15, prefer: me, avoid: f => boxes.some(b => overlap(playerBox(f), inflate(b, 1))) || nearPillar(bot, f, 2) || far(f) || byHead(f) })
  stats.leftFront = (stats.leftFront || 0) + 1
  if (ctl.trace) ctl.trace.ev('leaveFront', { to: spot ? [r1(spot.feet.x), spot.feet.y, r1(spot.feet.z)] : null, flames: rec.flames, dmg: Math.round(rec.dmg || 0) })
  if (!spot) { await sleep(150); return false }
  const w = await walkTo(session, ctl, spot.feet, { range: 1, timeoutMs: 8000 })
  return w.ok
}

function perchFar (bot) {
  const dd = dragonOf(bot)
  if (!dd) return null
  const ph = phaseOf(bot, dd)
  if (!(SITTING.has(ph) || ph === PHASE.LANDING)) return null
  if (sight.get(sightKey(dd.id)) === 'blind' || (SITTING.has(ph) && blindKnown(sitRec))) return null
  return Math.hypot(bot.entity.position.x - CENTER.x, bot.entity.position.z - CENTER.z) > STAY_R + 0.5 ? 'садится/сел — дальше круга, будет таран' : null
}

async function perchApproach (session, ctl, stats) {
  const bot = session.bot
  const dd = dragonOf(bot)
  if (!dd) return false
  const ph = phaseOf(bot, dd)
  if (ph !== PHASE.SCANNING) return false
  { const rc = sitState(dd, ph, gameClock.now()); if (rc) noteNear(rc, dd, bot, gameClock.now()) }
  if (!perchFar(bot)) return false
  {
    const P = podiumTop(bot)
    const Y = ph === PHASE.SCANNING || SITTING.has(ph) ? dd.position.y : (P != null ? P + 0.5 : dd.position.y)
    const F = Math.floor(Y - 0.6 - HOLE_TOP - 0.15)
    const plan = duckPlan(bot, F)
    if (plan) {
      doing(ctl, 'perch:duck')
      if (plan.dig === 0) { await sleep(250); return true }
      stats.dodges['нырок'] = (stats.dodges['нырок'] || 0) + 1
      if (ctl.trace) ctl.trace.ev('duck', { kind: 'посадка у клеток', F, dig: plan.dig })
      await duck(bot, ctl, F)
      return true
    }
  }
  if (ph === PHASE.SCANNING) { await keepInScan(session, ctl, stats, dd, partsOf(bot, dd, null)); return true }
  if (ph !== PHASE.LANDING) return false
  doing(ctl, 'perch:close')
  const spot = pickSpot(bot, CENTER, { rMin: 15, rMax: 16.5, prefer: bot.entity.position, avoid: f => nearPillar(bot, f, 2) })
  if (ctl.trace) ctl.trace.ev('keepInScan', { to: spot ? [r1(spot.feet.x), spot.feet.y, r1(spot.feet.z)] : null, landing: true })
  if (spot) await walkTo(session, ctl, spot.feet, { range: 1.5, timeoutMs: 8000 })
  else await sleep(200)
  return true
}

async function keepInScan (session, ctl, stats, d, parts) {
  const bot = session.bot
  doing(ctl, 'perch:close')
  // Дальше ~27 — за 100 тиков в круг 20 не успеть (v1, 30.09: «ближе» с 36–40
  if (bot.entity.position.distanceTo(d.position) > 27) {
    const F = Math.floor(d.position.y - 0.6 - HOLE_TOP - 0.15)
    const plan = duckPlan(bot, F)
    if (plan) {
      if (plan.dig === 0) { await sleep(200); return true }
      stats.dodges['нырок'] = (stats.dodges['нырок'] || 0) + 1
      if (ctl.trace) ctl.trace.ev('duck', { kind: 'далеко от сидящего', F, dig: plan.dig })
      return await duck(bot, ctl, F)
    }
  }
  const boxes = takeoffBoxes(d.position, d.yaw)
  const me = bot.entity.position
  const dir = parts.dir
  const sideOf = f => Math.sign((f.x - d.position.x) * dir.z - (f.z - d.position.z) * dir.x) || 1
  const mySide = sideOf(me)
  const hd0 = Math.hypot(me.x - parts.headC.x, me.z - parts.headC.z)
  const ok = f => !boxes.some(b => overlap(playerBox(f), inflate(b, 1))) && !nearPillar(bot, f, 2) && f.distanceTo(d.position) <= STAY_R && Math.abs(f.y - d.position.y) <= 8 && segPoint2(me, f, parts.headC) >= Math.min(5.5, hd0 - 0.3)
  const spot = pickSpot(bot, { x: d.position.x, z: d.position.z }, { rMin: 10, rMax: 15, prefer: me, avoid: f => !ok(f) || sideOf(f) !== mySide }) ||
    pickSpot(bot, { x: d.position.x, z: d.position.z }, { rMin: 10, rMax: 15, prefer: me, avoid: f => !ok(f) })
  stats.keptInScan = (stats.keptInScan || 0) + 1
  if (ctl.trace) ctl.trace.ev('keepInScan', { to: spot ? [r1(spot.feet.x), spot.feet.y, r1(spot.feet.z)] : null, dist: r1(me.distanceTo(d.position)) })
  if (!spot) {
    // Места нет, а мы и так в круге (с запасом) — стоять; нет — к центру фонтана
    // обычным путём (дальше 20 — таран).
    if (me.distanceTo(d.position) <= SCAN_RANGE - 2) { await sleep(250); return true }
    await sleep(150)
    return false
  }
  const w = await walkTo(session, ctl, spot.feet, { range: 1.5, timeoutMs: 6000 })
  return w.ok
}

type Turn = 'next' | 'stop' | undefined

// Насест — состояние захода (прежние let и стрелки замыкания perchAttack).
interface PerchAttack {
  session: any
  ctl: any
  rep: any
  stats: any
  track: any
  bot: any
  d: any
  parts: any
  rec: any
  bowl: any
  spot: any
  through: boolean
  perch: any
  hz: any
  me: any
  standing: () => boolean
  nearHead: () => boolean
  blindNow: () => boolean
  weapon: any
  nextReady: number
  lastSwing: number
  lastHp: number
  t0: number
}

// 1.21.11 урон по телу дракона: dmg/4 + min(dmg, 1). Меч (1.6/с) даёт значительно больший DPS по телу, чем топор (0.8-1.0/с):
// stone_sword 3.60 DPS vs stone_axe 2.60 DPS, iron_sword 4.00 DPS vs iron_axe 2.93 DPS.
const BODY_WEAPON_STATS: Record<string, [number, number]> = {
  netherite_sword: [8, 1.6], diamond_sword: [7, 1.6], iron_sword: [6, 1.6],
  stone_sword: [5, 1.6], copper_sword: [5, 1.6], golden_sword: [4, 1.6], wooden_sword: [4, 1.6],
  netherite_axe: [10, 1.0], diamond_axe: [9, 1.0], iron_axe: [9, 0.9],
  stone_axe: [9, 0.8], copper_axe: [9, 0.8], golden_axe: [7, 1.0], wooden_axe: [7, 0.8],
  trident: [9, 1.1]
}

function bestBodyWeapon (bot) {
  const carried = bot.inventory?.items?.() || []
  const off = bot.inventory?.slots?.[45]
  const all = off ? carried.concat(off) : carried
  let best = null
  let bestDps = 0
  for (const it of all) {
    if (!it || !it.name) continue
    const st = BODY_WEAPON_STATS[it.name]
    if (!st) continue
    const dps = (st[0] / 4 + Math.min(st[0], 1)) * st[1]
    if (dps > bestDps + 1e-6) { best = it; bestDps = dps }
  }
  return best || items.bestWeapon(bot)
}

function bodyCooldownMs (item) {
  if (item && /_sword$/.test(item.name)) return 575
  return Math.max(525, pvp.cooldownMs(item) - 50)
}

// Безопасное добивание сидящего видящего дракона из бедроковой чаши фонтана (y = P - 4):
// 0 урона дыханием (облако в 6.5..11 бл. впереди), 0 урона крыльями на взлёте (max.y = P - 2.2 <= Y - 2.0),
// пробиваем строго > 50 HP за одну посадку (~13-14с stone_sword), принудительно сбрасывая sittingDamageReceived = 0.
async function bowlPerchAttack (pa: PerchAttack): Promise<void> {
  const { bot, ctl, session, stats, track } = pa
  const bowl = pa.bowl
  pa.perch = { at: Math.round(hpOf(bot, pa.d) ?? 0), hits: 0, dmg: 0, head: 0, body: 0, bowl: true }
  stats.perches.push(pa.perch)
  doing(ctl, 'perch:bowl-approach')
  const standing = () => {
    const dd = dragonOf(bot)
    if (!dd) return false
    const p = phaseOf(bot, dd)
    return SITTING.has(p)
  }
  const nearHead = () => {
    const dd = dragonOf(bot)
    if (!dd) return false
    const pp = partsOf(bot, dd, track)
    const pb = playerBox(bot.entity.position)
    return overlap(pb, inflate(pp.head, 1.35)) || overlap(pb, inflate(pp.neck, 1.35))
  }
  const holdTakeoffInBowl = async () => {
    clearControls(bot)
    bot.setControlState('sneak', true)
    try {
      const tWait = gameClock.now()
      while (!ctl.aborted && gameClock.now() - tWait < 3000) {
        const dd = dragonOf(bot)
        if (!dd || phaseOf(bot, dd) !== PHASE.TAKEOFF) break
        if (dd.position.y > bowl.P + 5 || Math.hypot(dd.position.x - CENTER.x, dd.position.z - CENTER.z) > 14) break
        if (inClouds(cloudsOf(bot), bot.entity.position, 0.5) || fireballsOf(bot).some(f => f.ticks < 25)) break
        await sleep(50)
      }
    } finally {
      bot.setControlState('sneak', false)
    }
  }
  const handleAbortApproach = async (why: string) => {
    pa.perch.why = why
    const dd = dragonOf(bot)
    if (!dd) return
    const p = phaseOf(bot, dd)
    if (p === PHASE.TAKEOFF) {
      const meNow = bot.entity.position
      if (Math.hypot(meNow.x - CENTER.x, meNow.z - CENTER.z) <= 3.0 && meNow.y <= bowl.P - 3.5) {
        await holdTakeoffInBowl()
      } else if (Math.hypot(meNow.x - CENTER.x, meNow.z - CENTER.z) < 8) {
        await takeoffSidestep(bot, ctl, dd, 'взлёт на подходе к чаше')
      }
      return
    }
    if (nearHead()) {
      const pp = partsOf(bot, dd, track)
      await stepTo(bot, ctl, awayFromHead(dd, pp, bot.entity.position, 3.5), { ms: 900, stopAt: 0.4 }).catch(() => {})
    }
  }
  const stopApproach = () => !standing() ? 'уже взлетел' : nearHead() ? 'голова рядом' : null
  const me0 = bot.entity.position
  const atBowl = () => Math.hypot(bot.entity.position.x - bowl.feet.x, bot.entity.position.z - bowl.feet.z) <= 0.65 &&
    Math.abs(bot.entity.position.y - bowl.feet.y) <= 0.45
  if (!atBowl()) {
    // На 4-м огне посадка вот-вот кончится взлётом — не лезть через обод чаши под крылья.
    if (pa.rec && pa.rec.flames >= 4) { pa.perch.why = 'четвёртый огонь — не вхожу'; return }
    // Заход в чашу строго с ТЫЛА/СБОКУ от морды и облака дыхания (along <= 0), с полным HURT_PAD (hazards: true),
    // чтобы ни один диагональный шаг не срезал через шею дракона (w31 s4).
    const rx = me0.x - pa.d.position.x; const rz = me0.z - pa.d.position.z
    const dist0 = Math.hypot(rx, rz)
    const ang = dist0 > 0.1 ? Math.acos(Math.max(-1, Math.min(1, (rx * pa.parts.dir.x + rz * pa.parts.dir.z) / dist0))) : Math.PI
    if (ang < 1.35 && dist0 > 4.5) {
      const side = Math.sign(rx * pa.parts.dir.z - rz * pa.parts.dir.x) || 1
      const pickWp = (perpK: number, dirK: number) => {
        for (const s2 of [side, -side]) {
          const px = pa.parts.dir.z * s2; const pz = -pa.parts.dir.x * s2
          const tx = pa.d.position.x + px * perpK + pa.parts.dir.x * dirK
          const tz = pa.d.position.z + pz * perpK + pa.parts.dir.z * dirK
          const wy = standY(bot, tx, tz, bowl.feet.y, 4, 6)
          if (wy == null) continue
          const cand = new Vec3(tx, wy, tz)
          if (inClouds(cloudsOf(bot), cand, 1.0) || nearPillar(bot, cand, 1.5)) continue
          return cand
        }
        return null
      }
      // Если стоим прямо перед мордой (ang < 0.7) — сперва обогнуть край облака, затем выйти в тыл/бок (dir=-1.5).
      const wps = ang < 0.7 ? [pickWp(9.5, 8.5), pickWp(8.5, -1.5)] : [pickWp(8.5, -1.5)]
      for (const wp of wps) {
        if (!wp) continue
        await walkTo(session, ctl, wp, { range: 2.0, timeoutMs: 4000, sprint: true, hazards: true, stopIf: stopApproach })
        if (!standing()) { await handleAbortApproach('уже взлетел'); return }
        if (nearHead()) { await handleAbortApproach('шея рядом'); return }
      }
    }
    if (!atBowl()) {
      const w = await walkTo(session, ctl, bowl.feet, { range: 0.45, timeoutMs: 6500, sprint: true, portal: true, hazards: true, stopIf: stopApproach })
      if (!standing()) { await handleAbortApproach('уже взлетел'); return }
      if (nearHead()) { await handleAbortApproach('шея рядом'); return }
      if (!atBowl()) {
        await stepTo(bot, ctl, bowl.feet, { ms: 900, sprint: false, stopAt: 0.2, portal: true, clouds: true, stop: () => !standing() || nearHead() })
      }
      if (!atBowl() && (!w.ok || Math.hypot(bot.entity.position.x - bowl.feet.x, bot.entity.position.z - bowl.feet.z) > 1.0 || bot.entity.position.y > bowl.P - 3.5)) {
        await handleAbortApproach(w.why || 'не дошёл до чаши')
        return
      }
    }
  }
  clearControls(bot)
  pa.perch.reached = true
  doing(ctl, 'perch:bowl-melee')
  const weapon = bestBodyWeapon(bot)
  const alreadyHeld = !!(weapon && bot.heldItem && bot.heldItem.name === weapon.name)
  if (weapon && !alreadyHeld) await bot.equip(weapon, 'hand').catch(() => {})
  let nextReady = gameClock.now() + (alreadyHeld ? 0 : bodyCooldownMs(weapon))
  let lastHp = hpOf(bot, pa.d)
  const t0 = gameClock.now()
  while (!ctl.aborted && gameClock.now() - t0 < 45000) {
    await yieldTick()
    pa.d = track.tick()
    if (!pa.d) break
    const ph = phaseOf(bot, pa.d)
    const hp = hpOf(bot, pa.d)
    if (hp != null && lastHp != null && hp < lastHp) {
      const lost = lastHp - hp
      pa.perch.dmg += lost
      stats.dmg += lost
      if (sitRec && sitRec.id === pa.d.id && !sitRec.ended) sitRec.dmg = (sitRec.dmg || 0) + lost
      lastHp = hp
    }
    noteSitDamage(bot, pa.d, ph)
    if (hp != null && hp <= 0) { pa.perch.left = 'убит'; break }
    if (ph === PHASE.DYING) { pa.perch.left = 'умирает'; break }
    if (ph === PHASE.TAKEOFF) {
      // Приседаем на дне чаши (feet.y = P - 4, max.y = P - 2.50 <= wing.min.y), не вылезая на обод под крылья!
      pa.perch.left = 'взлёт — переждал в чаше'
      await holdTakeoffInBowl()
      break
    }
    if (!SITTING.has(ph)) { pa.perch.left = `фаза ${PHASE_RU[ph] ?? ph}`; break }
    const rc = sitState(pa.d, ph, gameClock.now())
    if (rc) noteNear(rc, pa.d, bot, gameClock.now())
    const feet = bot.entity.position
    const bad = dangerAt(bot, feet, { clouds: cloudsOf(bot), fireballs: fireballsOf(bot).filter(f => f.ticks < 30), parts: null, breath: null })
    if (bad) { pa.perch.left = bad.kind; break }
    const hitAt = hitBy.get(pa.d.id)
    if (hitAt && hitAt > t0) {
      pa.perch.left = 'ударил дракон'
      if (rc) rc.hitBack = gameClock.now()
      break
    }
    const minBowlHp = canHealNow(bot) ? 10 : 4
    if (bot.health <= minBowlHp) { pa.perch.left = `мало хп (${Math.round(bot.health)})`; break }
    pa.parts = partsOf(bot, pa.d, track)
    const pbNow = playerBox(feet)
    if (overlap(pbNow, inflate(pa.parts.head, 1.05)) || overlap(pbNow, inflate(pa.parts.neck, 1.05))) {
      pa.perch.left = 'голова/шея вплотную'
      break
    }
    // Возвращаться в клетку чаши при подъёме (feet.y > P - 3.4) ТОЛЬКО если стоим на земле (обод),
    // иначе собственный прыжок к высокому body (d.y >= P + 0.62) мгновенно обрывал удар (w31 s4)!
    if (Math.hypot(feet.x - bowl.feet.x, feet.z - bowl.feet.z) > 0.7 || (bot.entity.onGround && feet.y > bowl.P - 3.4)) {
      clearControls(bot)
      await stepTo(bot, ctl, bowl.feet, { ms: 700, sprint: false, stopAt: 0.2, portal: true, clouds: true, stop: () => !standing() || nearHead() })
      continue
    }
    const pest: any = hunters(bot, 3.2)[0]
    if (pest && gameClock.now() >= nextReady) {
      const axe = findItem(bot, /^(stone|iron|diamond|netherite)_axe$/)
      if (axe && (!bot.heldItem || bot.heldItem.name !== axe.name)) {
        await bot.equip(axe, 'hand').catch(() => {})
        nextReady = gameClock.now() + pvp.cooldownMs(axe)
        await sleep(25)
        continue
      }
      await bot.lookAt(pest.position.offset(0, 1.3, 0), true).catch(() => {})
      bot.attack(pest)
      pa.perch.pests = (pa.perch.pests || 0) + 1
      nextReady = gameClock.now() + pvp.cooldownMs(bot.heldItem)
      await sleep(25)
      continue
    }
    const eye = feet.offset(0, EYE, 0)
    const reach = boxDist(eye, pa.parts.body)
    const ax = Math.max(pa.parts.body.min.x + 0.25, Math.min(eye.x, pa.parts.body.max.x - 0.25))
    const ay = pa.parts.body.min.y + 0.1
    const az = Math.max(pa.parts.body.min.z + 0.25, Math.min(eye.z, pa.parts.body.max.z - 0.25))
    const aim = new Vec3(ax, ay, az)
    await lookAtSafe(bot, aim)
    const now = gameClock.now()
    const standingReach = boxDist(new Vec3(feet.x, bowl.feet.y + EYE, feet.z), pa.parts.body)
    const needJump = standingReach > 2.99 && boxDist(new Vec3(feet.x, bowl.feet.y + EYE + 1.0, feet.z), pa.parts.body) <= 2.99
    if (needJump && now >= nextReady - 250 && bot.entity.onGround && SITTING.has(ph)) bot.setControlState('jump', true)
    else bot.setControlState('jump', false)
    // При прыжке бьём ТОЛЬКО на спуске ниже коробки крыльев (feet.y + 1.8 <= d.y - 2.02),
    // чтобы даже удар, запускающий TAKEOFF (>50 HP), не поймал нас в воздухе под крыльями!
    const safeSwingHeight = !needJump || bot.entity.onGround ||
      (((bot.entity.velocity && bot.entity.velocity.y) ?? 0) <= 0 && feet.y + 1.8 <= pa.d.position.y - 2.02)
    if (now >= nextReady && reach <= 2.99 && safeSwingHeight) {
      const w = bestBodyWeapon(bot)
      if (w && (!bot.heldItem || bot.heldItem.name !== w.name)) {
        await bot.equip(w, 'hand').catch(() => {})
        nextReady = gameClock.now() + bodyCooldownMs(w)
        await sleep(20)
        continue
      }
      const dv = aim.minus(eye)
      const len = dv.norm()
      const blocked = len > 1e-4 && pick.blockOnRay(bot, eye, dv.scaled(1 / len), Math.min(len, 3.0))
      if (!blocked) {
        bot.attack({ id: pa.d.id + PART.body })
        pa.perch.hits++
        pa.perch.body++
        stats.melee++
        nextReady = now + bodyCooldownMs(bot.heldItem)
      }
    }
    await sleep(15)
  }
  clearControls(bot)
  pa.perch.hpAfter = pa.d ? Math.round(hpOf(bot, pa.d) ?? 0) : 0
}

// Значения одного оборота цикла удара (прежние const тела while, нужные нескольким шагам).
interface PerchTick {
  ph?: any
  rc?: any
  feet?: any
  reach?: number
}

// Насест (perchAttack): фазы до удара — что делает сидящий, хп и кровати, место у головы, подход, подставка.
// Фаза возвращает 'stop' (прежний return из perchAttack) или ничего (дальше по фазам).
async function perchSeen (pa: PerchAttack): Promise<Turn> {
  const { bot, ctl, session, stats, track } = pa
  doing(ctl, 'perch')
  pa.d = dragonOf(bot)
  if (!pa.d) return 'stop'
  pa.parts = partsOf(bot, pa.d, track)
  // Посадка (2026-09-30). Видящий (ревёт на 25-м тике) сидит до четырёх огней
  pa.rec = sitState(pa.d, phaseOf(bot, pa.d), gameClock.now())
  // Дракон бил нас в эту посадку (где угодно: у кровати, на подходе) — к голове
  // больше не лезть.
  const hitAt0 = hitBy.get(pa.d.id)
  if (pa.rec && hitAt0 && hitAt0 > pa.rec.t0 && !pa.rec.hitBack) pa.rec.hitBack = hitAt0
  // Подставки не было, а видящий ревёт или дышит — к голове не идти до «высматривает».
  if (pa.rec && pa.rec.noPedestal && pa.rec.roared && (phaseOf(bot, pa.d) === PHASE.ROARING || phaseOf(bot, pa.d) === PHASE.FLAMING) && countOf(bot, FILLER_RE) < 1) {
    doing(ctl, 'perch:wait-flame')
    const bad = hazardNow(bot)
    if (bad) await evade(bot, ctl, stats, bad)
    else { await lookAtSafe(bot, pa.parts.headC); await sleep(150) }
    return 'stop'
  }
  // Видящий высматривает (25 тиков каждого круга) — голова поворачивается к нам
  if (pa.rec) noteNear(pa.rec, pa.d, bot, gameClock.now())
  // Видящий (или пока не ясно) высматривает, а мы дальше STAY_R — ближе, в
  // сторону от морды: иначе через 100 тиков таран (см. SCAN_RANGE).
  if (pa.rec && phaseOf(bot, pa.d) === PHASE.SCANNING && !blindKnown(pa.rec) && bot.entity.position.distanceTo(pa.d.position) > STAY_R + 0.5) {
    await keepInScan(session, ctl, stats, pa.d, pa.parts)
    return 'stop'
  }
  pa.bowl = !(ctl.beds && countOf(bot, /_bed$/) > 0) && !blindKnown(pa.rec) ? bowlMeleeSpot(bot, pa.d, pa.parts) : null
  const inBowlNow = !!(pa.bowl && Math.hypot(bot.entity.position.x - CENTER.x, bot.entity.position.z - CENTER.z) <= 3.0 && bot.entity.position.y <= pa.bowl.P - 3.3)
  {
    const phNow = phaseOf(bot, pa.d)
    if (!inBowlNow && pa.rec && phNow === PHASE.SCANNING && (pa.rec.roared || !blindKnown(pa.rec))) {
      doing(ctl, 'perch:scan')
      const bad = hazardNow(bot, { parts: pa.parts })
      if (bad) await evade(bot, ctl, stats, bad)
      else {
        const rx = bot.entity.position.x - pa.d.position.x; const rz = bot.entity.position.z - pa.d.position.z
        const inPit = bot.entity.position.y <= pa.d.position.y - HOLE_TOP + 0.05
        if (Math.hypot(rx, rz) < HEAD_AHEAD + 3.5 && !inPit) await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, bot.entity.position, 3), { ms: 900, stopAt: 0.4 })
        else { await lookAtSafe(bot, pa.parts.headC); await sleep(100) }
      }
      return 'stop'
    }
  }
  // Нырнули до взлёта слепого — сидеть в яме до конца посадки.
  if (pa.rec && pa.rec.ducked) { doing(ctl, 'perch:ducked'); await lookAtSafe(bot, pa.parts.headC); await sleep(150); return 'stop' }
  // На добивании (hp <= 45 и хп бота >= 12) или в бедроковой чаше (pa.bowl) порог 44 урона за посадку не обрывает бой — добиваем до смерти или штатного взлёта.
  const hpSeen = hpOf(bot, pa.d)
  const lethalSeen = hpSeen != null && hpSeen <= 45 && bot.health >= 12
  if (pa.rec && (pa.rec.hitBack || (!pa.bowl && (pa.rec.flames >= 4 || (!lethalSeen && (pa.rec.dmg || 0) >= 44))))) {
    await leaveFront(session, ctl, stats, pa.d, pa.rec)
    return 'stop'
  }
}

async function perchHealBeds (pa: PerchAttack): Promise<Turn> {
  const { bot, ctl, session, rep, stats, track } = pa
  // С малым хп к голове не идти: сидячий огонь — 3 магией в секунду сквозь
  if (bot.health < 16 && findItem(bot, /golden_apple$/) && !hasEffect(bot, 'absorption') &&
      bot.entity.position.distanceTo(pa.d.position) > HEAD_AHEAD + 3) {
    await heal(session, ctl, rep, stats, { hard: true })
  }
  const canHeal = canHealNow(bot)
  if (canHeal && (bot.health < 15 || (bot.health < 18 && (bot.food ?? 20) < 18))) {
    await heal(session, ctl, rep, stats, { hard: bot.health < 13 })
    if (bot.health < 11) { stats.skippedPerch = (stats.skippedPerch || 0) + 1; await sleep(300); return 'stop' }
  } else if (!canHeal && bot.health < 4) {
    stats.skippedPerch = (stats.skippedPerch || 0) + 1; await sleep(300); return 'stop'
  }
  // Удар может поднять его на взлёт (накопленный сидячий урон у 50), а у головы
  // мы в коридоре взлёта: голова и крылья — до 11 хп. Только с запасом хп (на добивании ≤ 24 хп порог ниже: дракон умрёт раньше взлёта).
  // Без еды и при сытости < 18 ждать лечения бесполезно (w23-l2-sh-dragon s2): атакуем посадку при hp >= 5.
  const hpNowH = hpOf(bot, pa.d)
  const takeoffMinHp = !canHeal ? 5 : (hpNowH != null && hpNowH <= 24 ? 12 : 16)
  if (!pa.bowl && takeoffOnHit() && bot.health < takeoffMinHp) {
    if (canHeal) await heal(session, ctl, rep, stats, { hard: true })
    if (bot.health < takeoffMinHp) { stats.skippedPerch = (stats.skippedPerch || 0) + 1; await sleep(300); return 'stop' }
  }
  // Кровати с собой — сперва они (урон сразу, у головы не стоять). Не вышло
  // трижды подряд без единого взрыва — дальше только меч.
  const ph0 = phaseOf(bot, pa.d)
  // Слепому (посадка 5 с) — не кровать: поставить её, заслон и щёлкнуть к взлёту не
  // успеть, а стоим с ней по оси морды — в коридоре взлёта. Меч быстрее.
  if (ctl.beds && !blindKnown(pa.rec) && countOf(bot, /_bed$/) > 0 && bot.health >= 12 && !((stats.bedTried || 0) >= 3 && !stats.bedsUsed)) {
    const soonFlame = ph0 === PHASE.ROARING ? breathOf(bot, pa.d, pa.parts) : null
    const plan = bedPlan(bot, pa.d, pa.parts, { brave: bot.health >= 19 || (hasEffect(bot, 'absorption') && bot.health >= 14) })
    if (!plan) { stats.bedNoPlan = stats.bedNoPlan || {}; for (const [k, v] of (Object.entries(bedPlan.why || {}) as [string, any][])) stats.bedNoPlan[k] = (stats.bedNoPlan[k] || 0) + v; if (DEBUG && gameClock.now() - (stats.bedPlanLog || 0) > 2000) { stats.bedPlanLog = gameClock.now(); dbg('bed plan', PHASE_RU[ph0], JSON.stringify(bedPlan.why)) } }
    if (plan && !(soonFlame && cloudHits(soonFlame, plan.feet, 0.8))) {
      stats.bedTried = (stats.bedTried || 0) + 1
      const b = await bedBlast(session, ctl, rep, stats, track)
      if (b && b.beds) return 'stop'
    }
  }
}

async function perchSpot (pa: PerchAttack): Promise<Turn> {
  const { bot, ctl, stats } = pa
  // Бедроковая чаша фонтана (видящий, 0 кроватей): бьём body с y = P - 4 без урона от облака дыхания и без расхода еды/блоков.
  if (pa.bowl && !(ctl.beds && countOf(bot, /_bed$/) > 0)) {
    await bowlPerchAttack(pa)
    return 'stop'
  }
  const allClouds = cloudsOf(bot)
  // Собственное сидячее облако огня перед мордой определяем по горизонтали XZ (высота подиума P=64..65 даёт dy=4..5,
  // из-за чего 3D distanceTo > BREATH_AHEAD+3 ошибочно считало дыхание дракона фаерболом — w24-l2-sh-dragon s2).
  const isSittingFlame = (c: any) =>
    c.r >= BREATH_R - 0.5 &&
    Math.hypot(c.pos.x - pa.parts.headC.x, c.pos.z - pa.parts.headC.z) <= BREATH_AHEAD + 3.5 &&
    Math.abs(c.pos.y - pa.parts.headC.y) <= 8
  const flame = allClouds.find(isSittingFlame) || null
  const phSpot = phaseOf(bot, pa.d)
  pa.spot = meleeSpot(bot, pa.d, pa.parts, { blind: blindKnown(pa.rec), flame, wideCone: phSpot === PHASE.ROARING || phSpot === PHASE.FLAMING })
  if (!pa.spot) { stats.noSpot++; return 'stop' }
  // Облака фаерболов (не сидячий огонь): отказываем только если сама точка удара в чужом облаке фаербола.
  // НЕ проверяем straightWalkable при пустом fb или через чашу портала — perchWalk умеет обходить фонтан через viaFront/walkTo.
  {
    const fb = allClouds.filter(c => !isSittingFlame(c))
    if (fb.length > 0 && inClouds(fb, pa.spot.ground, 0.8)) {
      stats.perchCloudy = (stats.perchCloudy || 0) + 1
      doing(ctl, 'perch:cloudy')
      const bad = hazardNow(bot)
      if (bad) await evade(bot, ctl, stats, bad)
      else await sleep(200)
      return 'stop'
    }
  }
  // Огонь уже лежит — к голове идти сквозь край облака и сразу на подставку (CLOUD_SLAB=0.5):
  // пробежать 3–5 бл. стоит 0–3 хп и даёт 44–50 урона по дракону, тогда как ожидание 10с × 4 = 0 урона за всю посадку (w24 s2).
  const onSpot = Math.hypot(bot.entity.position.x - pa.spot.ground.x, bot.entity.position.z - pa.spot.ground.z) < 0.8 && bot.entity.position.y >= pa.spot.feet.y - 0.01
  pa.through = false
  const spotInBreath = (flame && Math.hypot(pa.spot.ground.x - flame.pos.x, pa.spot.ground.z - flame.pos.z) < flame.r + 1) ||
    (phSpot === PHASE.ROARING && pa.spot.breath && Math.hypot(pa.spot.ground.x - pa.spot.breath.pos.x, pa.spot.ground.z - pa.spot.breath.pos.z) < pa.spot.breath.r + 1)
  if (!onSpot && spotInBreath) {
    const hpSpot = hpOf(bot, pa.d)
    const canHeal = canHealNow(bot)
    const foodOk = (bot.food ?? 20) >= 18
    const braveMinHp = !canHeal ? 7 : (hpSpot != null && hpSpot <= 45 ? (foodOk ? 12 : 15) : (foodOk ? 14 : 16))
    const brave = (bot.health >= braveMinHp || (hasEffect(bot, 'absorption') && bot.health >= Math.min(11, braveMinHp))) && !(ctl.beds && countOf(bot, /_bed$/) > 0) &&
      bot.entity.position.distanceTo(pa.spot.ground) < 24 && countOf(bot, FILLER_RE) >= pa.spot.lift
    if (!brave) {
      if (flame) {
        stats.waitedFlame = (stats.waitedFlame || 0) + 1
        await sleep(300)
        return 'stop'
      }
    } else {
      pa.through = true
    }
  }
  pa.perch = { at: Math.round(hpOf(bot, pa.d)), hits: 0, dmg: 0, head: 0, body: 0 }
  doing(ctl, 'perch:approach')
  if (pa.through) pa.perch.throughFlame = true
  stats.perches.push(pa.perch)
  pa.hz = pa.through ? 'melee-noclouds' : 'melee'
}

async function perchWalk (pa: PerchAttack): Promise<Turn> {
  const { bot, ctl, session, track } = pa
  // Подойти к клетке у головы: по прямой, если близко и путь ровный, иначе
  // pathfinder (между ботом и головой часто чаша портала и столб).
  pa.me = bot.entity.position
  pa.standing = () => SITTING.has(phaseOf(bot, dragonOf(bot))) || phaseOf(bot, dragonOf(bot)) === PHASE.LANDING
  // Шаг к подставке — не в голову и не в шею: реальная серверная коробка урона inflate(..., 1.0),
  // meleeSpot держит meleePad=1.15 — порог 1.08 ниже meleePad, чтобы не срывать подход к своей же точке.
  pa.nearHead = () => {
    const dd = dragonOf(bot)
    if (!dd) return false
    const pp = partsOf(bot, dd, track)
    const pb = playerBox(bot.entity.position)
    return overlap(pb, inflate(pp.head, 1.08)) || overlap(pb, inflate(pp.neck, 1.08))
  }
  const cloudMinHp = canHealNow(bot) ? 12 : 6
  let inCloudSince = 0
  const cloudTooLong = () => {
    const inC = inClouds(cloudsOf(bot), bot.entity.position, 0.2)
    if (!inC) { inCloudSince = 0; return false }
    if (!inCloudSince) inCloudSince = gameClock.now()
    return gameClock.now() - inCloudSince > 1600
  }
  const stopAir = () => !pa.standing() ? 'уже взлетел' : pa.nearHead() ? 'голова рядом' : (pa.through && bot.health < cloudMinHp) ? 'мало хп в облаке' : (pa.through && cloudTooLong()) ? 'застрял в облаке' : null
  // Сбоку к голове не подходить — её дуга (см. dangerAt, sweep): сначала выйти
  // на ось морды подальше, потом шагнуть к ней спереди.
  // ВАЖНО (w29 s4: смерть от дыхания у (-9,64,8), r=12.1 — ровно HEAD_AHEAD+5!):
  // viaFront НИКОГДА не идёт с 'melee-noclouds' и заглушённым cloudReflex: если точка front в облаке,
  // пропускаем viaFront и идём с обходом облаков прямо к краю pa.spot.ground.
  {
    const rx = pa.me.x - pa.d.position.x; const rz = pa.me.z - pa.d.position.z
    const h = Math.hypot(rx, rz)
    const ang = h > 0.1 ? Math.acos(Math.max(-1, Math.min(1, (rx * pa.parts.dir.x + rz * pa.parts.dir.z) / h))) : Math.PI
    // Слепому голову не поворачивать — к месту сбоку напрямую.
    if (!blindKnown(pa.rec) && (ang > 0.45 || h < HEAD_AHEAD)) {
      const front = pa.d.position.offset(pa.parts.dir.x * (HEAD_AHEAD + 5), 0, pa.parts.dir.z * (HEAD_AHEAD + 5))
      const fy = standY(bot, front.x, front.z, pa.spot.ground.y, 4, 6)
      if (fy != null && !inClouds(cloudsOf(bot), new Vec3(front.x, fy, front.z), 1.0)) {
        pa.perch.viaFront = true
        await walkTo(session, ctl, new Vec3(front.x, fy, front.z), { range: 1.5, timeoutMs: 6000, sprint: true, hazards: 'melee', stopIf: stopAir })
        if (!pa.standing()) { pa.perch.why = 'уже взлетел'; return 'stop' }
        if (pa.nearHead()) { pa.perch.why = 'шея довернулась к нам'; await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, bot.entity.position, 3), { ms: 900, stopAt: 0.4 }); return 'stop' }
        pa.me = bot.entity.position
      }
    }
  }
  const bailCloudIfUnsafe = async (why: string) => {
    ctl.perchThrough = false
    pa.perch.why = why
    const c = inClouds(cloudsOf(bot), bot.entity.position, 0.4)
    if (c) await evade(bot, ctl, pa.stats, { kind: 'облако', c }).catch(() => {})
    return 'stop' as Turn
  }
  // Во время короткого финального рывка к подставке у головы (pa.through) глушим cloudReflex,
  // только пока хватает ХП (>= cloudMinHp) и не застряли в облаке (> 1.6 с).
  if (pa.through && bot.health >= cloudMinHp) ctl.perchThrough = true
  try {
    if (Math.hypot(pa.me.x - pa.spot.ground.x, pa.me.z - pa.spot.ground.z) > 0.6) {
      const dist0 = pa.me.distanceTo(pa.spot.ground)
      const directOk = dist0 < 5 || (dist0 < 8 && Math.abs(pa.me.y - pa.spot.ground.y) < 1.5 && straightWalkable(bot, pa.me, pa.spot.ground, pa.through ? [] : zonesOf(cloudsOf(bot))))
      let r: any = directOk ? await stepTo(bot, ctl, pa.spot.ground, { ms: 2000, stopAt: 0.25, sprint: dist0 > 2.5, clouds: !pa.through, stop: () => !pa.standing() || pa.nearHead() || (pa.through ? (bot.health < cloudMinHp || cloudTooLong()) : !!inClouds(cloudsOf(bot), bot.entity.position, 0.3)) }) : { ok: false }
      if (!pa.standing()) { pa.perch.why = 'уже взлетел'; return 'stop' }
      if (pa.nearHead()) { pa.perch.why = 'шея довернулась к нам'; await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, bot.entity.position, 3), { ms: 900, stopAt: 0.4 }); return 'stop' }
      if (pa.through && (bot.health < cloudMinHp || cloudTooLong())) return await bailCloudIfUnsafe('выход из облака на подходе')
      if (!r.ok && pa.standing()) r = await walkTo(session, ctl, pa.spot.ground, { range: 0.45, timeoutMs: 6500, sprint: true, hazards: pa.hz, stopIf: stopAir })
      if (!pa.standing()) { pa.perch.why = 'уже взлетел'; return 'stop' }
      if (pa.nearHead()) { pa.perch.why = 'шея довернулась к нам'; await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, bot.entity.position, 3), { ms: 900, stopAt: 0.4 }); return 'stop' }
      if (pa.through && (bot.health < cloudMinHp || cloudTooLong() || /облак/.test(String(r.why || '')))) return await bailCloudIfUnsafe(r.why || 'выход из облака на подходе')
      if (!r.ok && Math.hypot(bot.entity.position.x - pa.spot.ground.x, bot.entity.position.z - pa.spot.ground.z) > 0.8) { pa.perch.why = r.why; return 'stop' }
      if (Math.hypot(bot.entity.position.x - pa.spot.ground.x, bot.entity.position.z - pa.spot.ground.z) > 0.25) {
        await stepTo(bot, ctl, pa.spot.ground, { ms: 550, sprint: false, stopAt: 0.15, stop: () => !pa.standing() || pa.nearHead() || (pa.through && bot.health < cloudMinHp), clouds: !pa.through })
      }
    }
    if (!pa.standing()) { pa.perch.why = 'уже взлетел'; return 'stop' }
    if (pa.through && bot.health < cloudMinHp) return await bailCloudIfUnsafe('мало хп в облаке')
  } finally {
    ctl.perchThrough = false
  }
}

async function perchMount (pa: PerchAttack): Promise<Turn> {
  const { bot, ctl } = pa
  pa.perch.reached = true
  doing(ctl, 'perch:melee')
  // Блок (или два) под себя — стоять над облаком огня (или достать высокую голову, если meleeSpot выбрал lift > 0).
  pa.blindNow = () => blindKnown(pa.rec)
  for (let tries = 0; tries < 2 && pa.spot.lift > 0 && countOf(bot, FILLER_RE) >= pa.spot.lift && Math.floor(bot.entity.position.y + 0.01) < pa.spot.feet.y; tries++) {
    const t = await build.towerUp(bot, ctl, Math.max(1, pa.spot.feet.y - Math.floor(bot.entity.position.y + 0.01)))
    pa.perch.pedestal = (pa.perch.pedestal || 0) + t.placed
  }
  // Подставка не встала, а стоим прямо в облаке дыхания — немедленно уйти (6 урона/с магией!).
  pa.perch.low = Math.floor(bot.entity.position.y + 0.01) < pa.spot.feet.y
  if (pa.perch.low) {
    const c = inClouds(cloudsOf(bot), bot.entity.position, 0.3)
    if (c) {
      pa.perch.left = 'подставка не встала в облаке'
      await evade(bot, ctl, pa.stats, { kind: 'облако', c }).catch(() => {})
      return 'stop'
    }
  }
  pa.weapon = items.bestWeapon(bot)
  const alreadyHeld = !!(pa.weapon && bot.heldItem && bot.heldItem.name === pa.weapon.name)
  if (pa.weapon && !alreadyHeld) await bot.equip(pa.weapon, 'hand').catch(() => {})
  pa.nextReady = gameClock.now() + (alreadyHeld ? 0 : 100)
  pa.lastSwing = 0
  pa.lastHp = hpOf(bot, pa.d)
  pa.t0 = gameClock.now()
}

// Насест: шаги оборота цикла удара по голове (прежнее тело while): 'next' — прежний continue, 'stop' — break.
async function perchHitTrack (pa: PerchAttack, tk: PerchTick): Promise<Turn> {
  const { bot, ctl, track } = pa
  await yieldTick()
  pa.d = track.tick()
  if (!pa.d) return 'stop'
  tk.ph = phaseOf(bot, pa.d)
  if (!SITTING.has(tk.ph)) {
    // Взлёт от нашего удара (сидячий урон перевалил за 50 — он копится на все
    if (tk.ph === PHASE.TAKEOFF) { pa.perch.left = 'взлёт — вбок'; await takeoffSidestep(bot, ctl, pa.d, 'взлёт от удара') }
    else pa.perch.left = `фаза ${PHASE_RU[tk.ph] ?? tk.ph}`
    return 'stop'
  }
  tk.rc = sitState(pa.d, tk.ph, gameClock.now())
  // Подставки нет (кончились блоки), а видящий ревёт или дышит — облако огня
  if (pa.perch.low && !pa.blindNow() && (tk.ph === PHASE.ROARING || tk.ph === PHASE.FLAMING)) { pa.perch.left = 'огонь, подставки нет'; if (tk.rc) tk.rc.noPedestal = gameClock.now(); return 'stop' }
  // Видящий снова высматривает — голова пойдёт по дуге: отойти до рёва.
  if (tk.ph === PHASE.SCANNING && tk.rc && tk.rc.roared) { pa.perch.left = 'высматривает — отойти'; await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, bot.entity.position, 3), { ms: 900, stopAt: 0.4 }); return 'stop' }
  // Четвёртый огонь, ≥ 44 за посадку или накопленный sitAcc у взлёта (>50) при малом хп — отойти от морды ДО взлёта.
  const hpTk = hpOf(bot, pa.d)
  const lethalTk = hpTk != null && hpTk <= 45 && bot.health >= (canHealNow(bot) ? 14 : 8)
  const riskyTakeoff = pa.perch.hits > 0 && takeoffOnHit() && bot.health < (canHealNow(bot) ? 16 : 6)
  if (tk.rc && (tk.rc.flames >= 4 || (!lethalTk && ((tk.rc.dmg || 0) >= 44 || riskyTakeoff)))) {
    pa.perch.left = tk.rc.flames >= 4 ? 'четвёртый огонь' : (riskyTakeoff ? 'взлёт на следующем ударе' : 'снято 44')
    clearControls(bot)
    await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, bot.entity.position, 4), { ms: 900, stopAt: 0.4 })
    return 'stop'
  }
  // Слепой взлетит на ~4.95 с (99 тиков) — к 4.0 с нырнуть (ранний порог 3.4 с срывал удары сразу после подхода, w17c s1/s3/s4).
  if (tk.rc && !tk.rc.roared && gameClock.now() - tk.rc.t0 > 4000) {
    clearControls(bot)
    const F = Math.floor(pa.d.position.y - HOLE_TOP - 0.15)
    pa.perch.ducked = duckPlan(bot, F) ? await duck(bot, ctl, F) : false
    if (pa.perch.ducked) tk.rc.ducked = true
    else tk.rc.hitBack = gameClock.now()
    pa.perch.left = pa.perch.ducked ? 'нырнул до взлёта' : 'взлёт скоро, нырнуть нельзя'
    return 'stop'
  }
}

async function perchHitGuard (pa: PerchAttack, tk: PerchTick): Promise<Turn> {
  const { bot, ctl, track } = pa
  pa.parts = partsOf(bot, pa.d, track)
  tk.feet = bot.entity.position
  const eye = tk.feet.offset(0, EYE, 0)
  // Облако уже под ногами или фаербол — сойти. parts здесь null, т.к. dangerAt проверяет HURT_PAD=1.5 прямо на границе
  // meleeSpot и срывал посадку на 1-м тике до удара (w17c s2: 26 заходов и 15 урона); голову/шею проверяет блок ниже (1.05 + hitBy).
  const ctx = { clouds: cloudsOf(bot), fireballs: fireballsOf(bot).filter(f => f.ticks < 30), parts: null, breath: null }
  const bad = dangerAt(bot, tk.feet, ctx)
  if (bad) { pa.perch.left = bad.kind; return 'stop' }
  // Ударил сам дракон (голова, шея — наша оценка их коробок разошлась с
  const hitAt = hitBy.get(pa.d.id)
  if (hitAt && hitAt > pa.t0) {
    pa.perch.left = 'ударил дракон'
    if (tk.rc) tk.rc.hitBack = gameClock.now()
    clearControls(bot)
    await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, tk.feet, 4), { ms: 1200, stopAt: 0.4 })
    return 'stop'
  }
  const minMeleeHp = canHealNow(bot) ? 12 : 4
  if (bot.health <= minMeleeHp) {
    pa.perch.left = `мало хп (${Math.round(bot.health)})`
    clearControls(bot)
    await stepTo(bot, ctl, awayFromHead(pa.d, pa.parts, tk.feet, 4), { ms: 1200, stopAt: 0.4 })
    return 'stop'
  }
  tk.reach = boxDist(eye, pa.parts.head)
  // Дракон довернул голову — реальная серверная коробка урона inflate(..., 1.0) вплотную (1.05): отступить и переставиться.
  const pbNow = playerBox(tk.feet)
  if (overlap(pbNow, inflate(pa.parts.head, 1.05)) || overlap(pbNow, inflate(pa.parts.neck, 1.05))) {
    pa.perch.backed = (pa.perch.backed || 0) + 1
    clearControls(bot)
    const back = awayFromHead(pa.d, pa.parts, tk.feet, 3)
    await stepTo(bot, ctl, back, { ms: 900, stopAt: 0.4 })
    if (pa.perch.backed > 3) return 'stop'
    return 'next'
  }
}

async function perchHitMove (pa: PerchAttack, tk: PerchTick): Promise<Turn> {
  const { bot, ctl } = pa
  if (DEBUG && (!pa.perch.dbgAt || gameClock.now() - pa.perch.dbgAt > 1000)) {
    pa.perch.dbgAt = gameClock.now()
    dbg('perch', 'phase', PHASE_RU[tk.ph], 'head', pa.parts.headC.toString(), 'me', tk.feet.toString(), 'reach', tk.reach.toFixed(2), 'hp', hpOf(bot, pa.d), 'yaw', pa.d.yaw.toFixed(2))
  }
  // Закрыть мёртвую зону 3.0..3.4 (w17b-l2-dragon-e2e): раньше perchHitMove не двигался до 3.4, а perchHitSwing бил только <= 3.0.
  const jumpHelps = tk.reach > 3.0 && boxDist(tk.feet.offset(0, EYE + 1.0, 0), pa.parts.head) <= 2.95
  if (tk.reach > 2.95 && !jumpHelps) {
    // Дракон повернулся или мы стоим чуть дальше 3.0: переставиться.
    pa.perch.moved = (pa.perch.moved || 0) + 1
    if (pa.perch.moved > 3) return 'stop'
    const again = meleeSpot(bot, pa.d, pa.parts, { blind: pa.blindNow() })
    if (!again) return 'stop'
    // Голова ушла далеко (довернулся) — не бегать за ней вокруг дракона сквозь
    if (Math.hypot(again.ground.x - tk.feet.x, again.ground.z - tk.feet.z) > 3 || inClouds(cloudsOf(bot), again.ground, 1)) { pa.perch.left = 'голова ушла далеко'; return 'stop' }
    clearControls(bot)
    await stepTo(bot, ctl, again.ground, { ms: 2500, stopAt: 0.2, stop: () => !pa.standing() || pa.nearHead() || (hitBy.get(pa.d.id) || 0) > pa.t0 })
    if (again.lift > 0 && countOf(bot, FILLER_RE) > 0 && Math.floor(bot.entity.position.y + 0.01) < again.feet.y) await build.towerUp(bot, ctl, 1)
    return 'next'
  }
}

async function perchHitPest (pa: PerchAttack): Promise<Turn> {
  const { bot } = pa
  // Злой эндермен вплотную посреди посадки: ударить его в перезарядку головы,
  // не сходя с места (его 7 урона за удар против окна посадки).
  const pest: any = hunters(bot, 3.2)[0]
  if (pest && gameClock.now() >= pa.nextReady) {
    await bot.lookAt(pest.position.offset(0, 1.5, 0), true).catch(() => {})
    bot.attack(pest)
    pa.perch.pests = (pa.perch.pests || 0) + 1
    pa.nextReady = gameClock.now() + pvp.cooldownMs(bot.heldItem)
    await sleep(50)
    return 'next'
  }
}

async function perchHitSwing (pa: PerchAttack, tk: PerchTick): Promise<Turn> {
  const { bot, stats } = pa
  await lookAtSafe(bot, pa.parts.headC)
  // Крита по дракону НЕТ: Player.canCriticalAttack требует, чтобы цель была
  // LivingEntity, а часть дракона — EnderDragonPart (сверено по байткоду 1.21.11).
  // Лишний прыжок на 1-блоковой подставке выносит reach за 3.0 и ломает серию ударов — прыгаем только если
  // стоим низко и прыжок реально приближает глаза к голове (≤ 2.95).
  const now = gameClock.now()
  const hp = hpOf(bot, pa.d)
  if (hp != null && pa.lastHp != null && hp < pa.lastHp) {
    const lost = pa.lastHp - hp
    pa.perch.dmg += lost
    stats.dmg += lost
    if (sitRec && sitRec.id === pa.d.id && !sitRec.ended) sitRec.dmg = (sitRec.dmg || 0) + lost
    pa.lastHp = hp
  }
  const needJumpReach = tk.reach > 3.0 && boxDist(tk.feet.offset(0, EYE + 1.0, 0), pa.parts.head) <= 2.95
  if (needJumpReach && now >= pa.nextReady - 250 && bot.entity.onGround) bot.setControlState('jump', true)
  else bot.setControlState('jump', false)
  const airborne = !bot.entity.onGround
  if (now >= pa.nextReady && (!needJumpReach || airborne || now >= pa.nextReady + 250)) {
    // Столб под ноги (переставились) берёт в руку булыжник — и удар
    const w = items.bestWeapon(bot)
    if (w && (!bot.heldItem || bot.heldItem.name !== w.name)) {
      await bot.equip(w, 'hand').catch(() => {})
      pa.nextReady = gameClock.now() + pvp.cooldownMs(w)
      await sleep(50)
      return 'next'
    }
    const eye = tk.feet.offset(0, EYE, 0)
    const partId = tk.reach <= 3.0
      ? PART.head
      : (hp != null && hp <= 10 && pa.parts.neck && boxDist(eye, pa.parts.neck) <= 3.0)
          ? PART.neck
          : (hp != null && hp <= 10 && pa.parts.body && boxDist(eye, pa.parts.body) <= 3.0 ? PART.body : null)
    if (partId != null) {
      bot.attack({ id: pa.d.id + partId })
      pa.perch.hits++
      stats.melee++
      pa.nextReady = now + (bot.heldItem && /_sword$/.test(bot.heldItem.name) ? 625 : pvp.cooldownMs(bot.heldItem))
      // Урон головой или телом — по тому, на сколько упало здоровье.
      const before = hpOf(bot, pa.d)
      gameClock.setTimeout(() => {
        const dd = dragonOf(bot)
        const after = dd ? hpOf(bot, dd) : null
        if (before != null && after != null) {
          const lost = before - after
          if (lost >= 4) pa.perch.head++
          else if (lost > 0) pa.perch.body++
          if (DEBUG) dbg('hit', 'lost', lost.toFixed(2), 'air', airborne, 'reach', tk.reach.toFixed(2), 'held', bot.heldItem && bot.heldItem.name)
        }
      }, 250)
      pa.lastSwing = now
    }
  }
  await sleep(20)
}
// Порядок фаз до удара и шагов цикла удара — порядок прежнего тела perchAttack.
const PERCH_PHASES: ((pa: PerchAttack) => Promise<Turn | void>)[] = [perchSeen, perchHealBeds, perchSpot, perchWalk, perchMount]
const PERCH_STEPS: ((pa: PerchAttack, tk: PerchTick) => Promise<Turn>)[] = [perchHitTrack, perchHitGuard, perchHitMove, perchHitPest, perchHitSwing]

async function perchAttack (session, ctl, rep, stats, track) {
  const pa = { session, ctl, rep, stats, track, bot: session.bot } as PerchAttack
  const { bot } = pa
  for (const phase of PERCH_PHASES) if (await phase(pa) === 'stop') return
  turn: while (!ctl.aborted && gameClock.now() - pa.t0 < 30000) {
    const tk: PerchTick = {}
    for (const step of PERCH_STEPS) {
      const r = await step(pa, tk)
      if (r === 'stop') break turn
      if (r === 'next') continue turn
    }
  }
  clearControls(bot)
  pa.perch.hpAfter = pa.d ? Math.round(hpOf(bot, pa.d) ?? 0) : 0
}

export {
  bedBlast, leaveFront, perchFar, perchApproach, keepInScan, perchAttack, bestBodyWeapon, bodyCooldownMs
}

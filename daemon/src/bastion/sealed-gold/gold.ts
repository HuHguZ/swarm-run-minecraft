'use strict'
// Штрек к золоту бастиона (sealedGold) — у цели: что под рукой (сундук, не золото), можно ли ломать (окно 1×1, кто видит),
// ломка, подбор и заделка. Порядок — SG_STEPS в bastion/sealed-gold.ts.
import { foesNear } from '../tower-scan'
import * as goldEvidence from '../gold-evidence'
import * as HF from '../hyp-focus'
import { log, sleep, mobs, seesMob, gameClock, angerSet, countOf, fullCover, isBaby, raySees, pickUp, centerIn } from '../take-gold-block'
import * as miningCycle from '../mining-cycle'
import { goldWindowOk } from '../brute-risk'
import { goldExposes, hunker, sealBody } from '../defense'
import { type SealedRun, type SealTick, type Turn, routeRetryAt } from './state'
import { freeBastionBag } from './steps'

export async function sgArrive (sg: SealedRun, tk: SealTick): Promise<Turn> {
  const f = tk.feet()
  tk.hit = tk.tgGoals.find(q => q.g(f.x, f.y, f.z))
  if (!tk.hit) return 'next'
  tk.t = tk.hit.t
}

export async function sgChest (sg: SealedRun, tk: SealTick): Promise<Turn> {
  const { session, ctl, st } = sg
  if (tk.t.chest) {
    const guarded = process.env.ND_SEALED_FLUID_GUARD === '1'
    if (guarded) {
      const eyes: typeof import('../../perception/eyes') = require('../../perception/eyes')
      const seen = eyes.seesNow(sg.bot, tk.t.pos)
      const chest = seen ? sg.bot.blockAt(tk.t.pos, false) : null
      if (!chest || !/^(chest|trapped_chest|barrel)$/.test(chest.name)) {
        if (seen) { HF.judgeChest(sg.bot, st, st.chestSeen.get(tk.t.k), chest?.name || 'air'); st.chestSeen.delete(tk.t.k) }
        else st.skip.set(tk.t.k, routeRetryAt(60000))
        log('штрек: сундук не подтверждён — крышу не вскрываю', { at: tk.t.k, block: chest?.name || 'не виден' })
        return 'next'
      }
    }
    // Сундук из штрека: нас не видит никто — открыть не злит (ChestBlock: злит видящих).
    if (typeof freeBastionBag === 'function') await freeBastionBag(sg.bot, 4).catch(() => 0)
    let took = null
    try { took = await (require('../../structures') as typeof import('../../structures')).takeWorth(session, ctl, tk.t.pos, { kind: 'bastion', ...(guarded ? { visibleOnly: true, stay: true } : {}) }) } catch (e) { took = { error: e.message } }
    if (miningCycle.confirmedChestLoot(took, tk.t.pos, ctl.aborted)) st.looted.add(tk.t.k)
    else st.skip.set(tk.t.k, routeRetryAt(60000))
    // W44 (w43-l2-bastion s1@5.4м & w43-l25-ne-run s1@22.4м): открытие сундука бастиона злит видящих пиглинов на 30с
    // (ChestBlock -> PiglinAi.angerNearbyPiglins) — фиксируем время, чтобы sgRoute/exitTunnel/seek переждали злость в штреке.
    if (!ctl.aborted && !(took && took.error) && typeof gameClock === 'object' && typeof gameClock?.now === 'function') {
      const now = gameClock.now()
      st.lastBreak = now
      if (sg.bot) sg.bot._ndGoldBreakAt = now
    }
    st.chests.push({ at: tk.t.k, took: (took && took.took) || {}, stopped: took && (took.stopped || took.error) })
    log('штрек: сундук', { at: tk.t.k, took: took && took.took, stopped: took && (took.stopped || took.error) })
    // W43 (w42-l2-bastion s1@8.4м: лутнул сундук с diamond_pickaxe → 4 злых пиглина вломились в открытый проём!):
    // в 1.21.11 открытие сундука злит видящих пиглинов в 16 бл. даже в золотой броне — сразу заделываем проём штрека.
    if (typeof sealBody === 'function' && sg.S && sg.SL && !ctl.aborted && sg.SL.exposure(sg.bot, sg.S.own).length) {
      await sealBody(sg.bot, sg.S).catch(() => null)
      sg.S.exposed = sg.SL.exposure(sg.bot, sg.S.own).length > 0
    }
    return 'next'
  }
}

export async function sgMissing (sg: SealedRun, tk: SealTick): Promise<Turn> {
  const { bot, st, S } = sg
  // Неизвестная клетка не опровергает шаблон и не подтверждает наличие блока.
  if (S.honest && !(require('../../perception/eyes') as typeof import('../../perception/eyes')).seesNow(bot, tk.t.pos)) {
    st.skip.set(tk.t.k, routeRetryAt(45000))
    return 'next'
  }
  const b = bot.blockAt(tk.t.pos)
  if (!b) { st.skip.set(tk.t.k, routeRetryAt(45000)); return 'next' }
  if (b.name !== 'gold_block') st.gold?.delete(tk.t.k)
  // Штрек прошёл сквозь цель (золото взято по пути) — не промах.
  if (b.boundingBox === 'empty' && S.own.has(tk.t.k)) { st.pred.delete(tk.t.k); return 'next' }
  if (b.name !== 'gold_block') {
    // Стоим вплотную и видим: не золото — промах гипотезы этого ранга.
    // Both consumers need the original sources. observedGold prunes or replaces
    // them in place, while judgeGold remembers the result across skill calls.
    const prediction = st.pred.get(tk.t.k)
    const rank = prediction?.rank
    const observed = S.honest || (require('../../perception/eyes') as typeof import('../../perception/eyes')).seesNow(bot, tk.t.pos)
    if (observed && prediction) {
      const evidence = { ...prediction }
      if (goldEvidence.on() && b.boundingBox === 'block') goldEvidence.observedGold(st, tk.t.k, b.name)
      HF.judgeGold(bot, st, evidence, b.name)
    }
    st.pred.delete(tk.t.k)
    st.predWrong = (st.predWrong || 0) + 1
    if (!goldEvidence.on() && rank > 0 && b.boundingBox === 'block') {
      st.rankMiss = st.rankMiss || {}
      st.rankMiss[rank] = (st.rankMiss[rank] || 0) + 1
      if (st.rankMiss[rank] >= 2) for (const [k, v] of [...st.pred.entries()]) if (v.rank === rank || (rank >= 100 && rank % 100 === 0 && Math.floor((v.rank || 0) / 100) === rank / 100)) st.pred.delete(k)
    }
    log('штрек: не золото', { at: tk.t.k, block: b.name, rank })
    return 'next'
  }
}

export async function sgWindow (sg: SealedRun, tk: SealTick): Promise<Turn> {
  const { bot, st, S, SL } = sg
  // Ломка золота на глазах у пиглина злит всех в 16 бл. (PiglinAi.angerNearbyPiglins с проверкой луча) — штрек открыт
  tk.opens = goldExposes(bot, S, tk.t.pos)
  // W120/s24 и W106/s25: дроп за окном остался в 1.5 и 1.9 блока, вне рамки
  // подбора. Если стоим у дальнего края своей клетки, выравниваемся до
  // вскрытия, пока золото ещё служит стеной. Риск проверяем ниже заново.
  if (st.fastSafe && tk.opens && !S.exposed && bot.entity.onGround) {
    const body = SL.bodyCells(bot)
    const f = body[0], p = bot.entity.position, t = tk.t.pos
    const dx = t.x - f.x, dz = t.z - f.z
    if (Math.abs(dx) + Math.abs(dz) === 1 && (t.y === f.y || t.y === f.y + 1) &&
        dx * (p.x - f.x - 0.5) + dz * (p.z - f.z - 0.5) < -0.15 &&
        body.every(c => S.own.has(SL.keyV(c)) && SL.classOf(bot.blockAt(c)) === SL.AIR) &&
        fullCover(bot.blockAt(f.offset(0, -1, 0))) && !SL.exposure(bot, S.own).length && !foesNear(bot, 6).some(e => seesMob(bot, e))) {
      const gap = () => Math.round(Math.hypot(t.x + 0.5 - bot.entity.position.x, t.z + 0.5 - bot.entity.position.z) * 100) / 100
      const before = gap()
      const stayed = await centerIn(bot, f, 500)
      if (sg.ctl.aborted || sg.session.reflex || sg.session.bot !== bot || !bot.entity || (bot.health ?? 0) <= 0 ||
          bot.game?.dimension !== sg.dimension || bot._ndGuard?.ended) return 'stop'
      log('штрек: позиция перед вскрытием золота', { at: tk.t.k, before, after: gap(), stayed })
      if (!stayed || !bot.entity.onGround || bot.blockAt(t)?.name !== 'gold_block') return 'next'
    }
  }
  // Ломка gold_block: requireLineOfSight=false. До изоляции мобов не вскрываем двор,
  const upC = tk.t.pos.offset(0, 1, 0); const dnC = tk.t.pos.offset(0, -1, 0)
  const win1 = fullCover(bot.blockAt(upC)) && !S.own.has(SL.keyV(upC)) && fullCover(bot.blockAt(dnC)) && !S.own.has(SL.keyV(dnC))
  const strongNear = [...mobs(bot, 'piglin_brute', 12), ...mobs(bot, 'hoglin', 12), ...mobs(bot, 'zoglin', 12)]
  // S1d 07.10: дыра от ломки — всегда одна клетка золота, её заделка закрывает штрек снова. Удар пиглина/брута/хоглина через
  // клетку не достаёт (Mob.getAttackBoundingBox: вширь +0.83 — от центра 1.13…1.53, а между телами 2 бл.), злость от ломки
  // (PiglinAi.angerNearbyPiglins, без луча) копке в закрытом ходе не мешает — заделать сразу. Окно 1×1 (верх и низ закрыты)
  // больше не обязательно; нужно, чтобы слиток не выпал наружу: под золотом — своё или твёрдое (ND_GOLD_OPEN=0 — прежнее
  // правило). Данные: s1c std — 98 «небезопасное вскрытие» за прогон 7777…, ~50 % золота карты оставалось в стенах.
  const dnB = bot.blockAt(dnC)
  // Под золотом ступени/плиты тоже держат слиток (pair 2: 20 из 80 пропусков — ступени кирпича), воздух — нет.
  const dropSafe = S.own.has(SL.keyV(dnC)) || dnB?.boundingBox === 'block'
  const gC = tk.t.pos.offset(0.5, 0, 0.5)
  const strongG = [...mobs(bot, 'piglin_brute', 8, gC), ...mobs(bot, 'hoglin', 8, gC), ...mobs(bot, 'zoglin', 8, gC)].length
  const onTop = (Object.values(bot.entities) as any[]).some((e : any) => e && e !== bot.entity && e.position && /^(hostile|animal|mob|passive|water_creature|ambient)$/.test(e.type || '') &&
    Math.hypot(e.position.x - gC.x, e.position.z - gC.z) < 1.3 && e.position.y >= tk.t.pos.y + 0.5 && e.position.y <= tk.t.pos.y + 2.5)
  let windowOk = goldWindowOk({ win1, dropSafe, strong: strongNear.length, strongG, onTop, hp: bot.health ?? 20 })
  // Дыра от ломки безопасна, только если она — ЕДИНСТВЕННЫЙ выход хода во двор (S1d s1d-AB-4 A: заплатка прошлого золота не
  // встала, ход открыт; следующее золото «окном» — злые пиглины вошли в пролом, 5 ударов, смерть на 12-й мин). Ход открыт —
  // сперва заложиться (sealBody); не вышло — как прежде, пропуск.
  if (windowOk && tk.opens && SL.exposure(bot, S.own).length) {
    await sealBody(bot, S).catch(() => null)
    S.exposed = SL.exposure(bot, S.own).length > 0
    if (S.exposed) { windowOk = false; log('штрек: ход открыт — окно не ломаю', { at: tk.t.k }) }
  }
  // Пиглин, разглядывающий золото (слиток в левой руке), не «бездельник»: angerNearbyPiglins злит только PiglinAi.isIdle
  // (Brain.isActive(Activity.IDLE), javap 1.21.11 PiglinAi.angerNearbyPiglins: filter isIdle → filter canSee при ломке
  // сундука; золотой блок — без луча). Такие пиглины ломке не мешают.
  const admiring = e => /^(gold_ingot|gold_block|golden_.*)$/.test(e.equipment?.[1]?.name || '')
  const exposedFoes = st.fastSafe && tk.opens && !windowOk ? [
    ...mobs(bot, 'piglin', 18).filter(e => !isBaby(bot, e) && !admiring(e)),
    ...mobs(bot, 'piglin_brute', 18), ...mobs(bot, 'hoglin', 18), ...mobs(bot, 'zoglin', 18)
  ] : []
  if (st.fastSafe && tk.opens && windowOk) log('штрек: золото окном 1×1 — ломаю и сразу заделываю', { at: tk.t.k, piglins: mobs(bot, 'piglin', 18).length })
  if (exposedFoes.length || (st.fastSafe && tk.opens && SL.fillerCount(bot) < 3)) {
    // Пиглины бродят: отложить на 2 мин, а не на 10 (s1c-A-2 06.10: 9 из 22 блоков карты «пропустил» при 2–4 пиглинах рядом,
    // к концу захода «золото по памяти осталось (16), пути нет»). Блоков на заделку нет — по-прежнему надолго.
    st.skip.set(tk.t.k, exposedFoes.length ? gameClock.now() + (SL.fillerCount(bot) >= 3 ? 120000 : 600000) : routeRetryAt(600000))
    log('штрек: небезопасное вскрытие — пропустил', { at: tk.t.k, foes: exposedFoes.length, win1, dropSafe, strongG, onTop, up: bot.blockAt(upC)?.name, dn: bot.blockAt(dnC)?.name, strong: strongNear.length, hp: Math.round(bot.health ?? 0), filler: SL.fillerCount(bot) })
    return 'next'
  }
  // Свой ход сам открыт во двор (вход «из открытого со вскрытием», заплатка не встала), а ломка злит всех пиглинов в ±16 — сперва
  // заложиться за укрытием; если ход остался открыт и пиглин видит нас (или в 12 бл. / ND_ANGER_SAFE=1) — отложить блок.
  const angryOnBreak = SL.exposure(bot, S.own).length ? angerSet(bot, null, false) : []
  if (angryOnBreak.length) {
    await sealBody(bot, S).catch(() => null)
    S.exposed = SL.exposure(bot, S.own).length > 0
    if (S.exposed && (process.env.ND_ANGER_SAFE !== '0' || angryOnBreak.some(p => seesMob(bot, p) || p.position.distanceTo(bot.entity.position) <= 12))) {
      st.skip.set(tk.t.k, routeRetryAt(60000))
      log('штрек: ход открыт, пиглины в 16 — золото отложил', { at: tk.t.k, n: angryOnBreak.length })
      return 'next'
    }
  }
  const watchers = st.fastSafe ? [] : mobs(bot, 'piglin', 16).filter(p => seesMob(bot, p))
  if (watchers.length) { st.skip.set(tk.t.k, gameClock.now() + 20000); log('штрек: золото — видят пиглины, отложил', { at: tk.t.k, n: watchers.length, exposed: S.exposed }); await sleep(500); return 'next' }
  if (!st.fastSafe && tk.opens && SL.fillerCount(bot) < 3) {
    st.skip.set(tk.t.k, routeRetryAt(600000))
    log('штрек: нет блоков на заплатку окна золота — отложил', { at: tk.t.k, filler: SL.fillerCount(bot) })
    return 'next'
  }
  // W50 + W58 (w49/w57-l2-bastion s1@(-97,41,42): 4 злых пиглина-арбалетчика на 13..16 бл. пробивали до hp6 через 4-й блок золота!):
  // радиус проверки злых пиглинов = 16 бл. (точный радиус PiglinAi.angerNearbyPiglins в 1.21.11).
  if (!st.fastSafe && tk.opens) {
    const recentGoldAnger = !!(st.lastBreak && gameClock.now() - st.lastBreak < 31000)
    const nearPiglins = mobs(bot, 'piglin', 16).filter(e => !isBaby(bot, e) && !admiring(e))
    const nearStrong = [...mobs(bot, 'piglin_brute', 14), ...mobs(bot, 'hoglin', 14), ...mobs(bot, 'zoglin', 14)]
    if ((!windowOk && (nearPiglins.length > 0 || nearStrong.length > 0)) || (recentGoldAnger && nearPiglins.length > 0)) {
      st.skip.set(tk.t.k, gameClock.now() + 35000)
      log('штрек: вскрытие золота к пиглинам/врагам небезопасно — отложил', { at: tk.t.k, win1, windowOk, recentGoldAnger, piglins: nearPiglins.length, strong: nearStrong.length })
      return 'next'
    }
  }
  // W60 (w59-l2-bastion s1@3.8м (-97,41,42): st.fastSafe=true (BF.enabled) полностью обходил страж !st.fastSafe,
  // а через 1×1 окно (windowOk=true) 3 злых арбалетчика стреляли 3×5=15 урона за 1.5с подбора → hp5 → CORNERED DIED!):
  // при st.fastSafe && tk.opens и активной злости (<31с) откладываем вскрытие 1×1 окна к видящим пиглинам в 16 бл. (или при hp<16).
  if (st.fastSafe && tk.opens) {
    const recentGoldAngerFast = !!(st.lastBreak && gameClock.now() - st.lastBreak < 31000)
    const nearPiglinsFast = mobs(bot, 'piglin', 16).filter(e => !isBaby(bot, e) && !admiring(e))
    const crossbowRisk = recentGoldAngerFast && nearPiglinsFast.length > 0 &&
      ((bot.health ?? 20) < 16 || nearPiglinsFast.some((e: any) => raySees(bot, e.position.offset(0, (e.height || 1.95) * 0.85, 0), tk.t.pos.offset(0.5, 0.5, 0.5))))
    if (crossbowRisk) {
      st.skip.set(tk.t.k, gameClock.now() + 31000)
      log('штрек: злые пиглины в 16 бл. могут прострелить 1×1 окно золота — отложил', { at: tk.t.k, piglins: nearPiglinsFast.length, hp: Math.round(bot.health ?? 0) })
      return 'next'
    }
  }
  // W64 (w63-l25-ne-run s1@31.5м (-106,35,45): с 5 золотыми блоками и активной злостью пиглинов продолжил ломать 6-й блок при падающем хп → hp4 → DIED):
  // не ломать новый золотой блок (злит пиглинов в ±16 бл.), если хп < 12 или злой пиглин уже вплотную (<=6 бл.) при свежей злости.
  const recentGoldAngerAny = !!(st.lastBreak && gameClock.now() - st.lastBreak < 31000)
  const closeAngryPiglins = recentGoldAngerAny ? mobs(bot, 'piglin', 6).filter(e => !isBaby(bot, e) && !admiring(e)) : []
  // W176 (w175-l2-bastion s1@12.5м): если уже >=72 слитков (8+ блоков) в сумке и вскрытие окна (tk.opens)
  // выходит на пиглинов в 16 бл. при активной злости — НЕ ломаем рискованный 9–11-й блок, запечатываемся и идём в бартер!
  const baggedWindowGold = bot?.inventory && typeof countOf === 'function' ? countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block') : 0
  if (tk.opens && baggedWindowGold >= 72 && recentGoldAngerAny && mobs(bot, 'piglin', 16).filter(e => !isBaby(bot, e) && !admiring(e)).length > 0) {
    if (S.exposed && typeof sealBody === 'function' && !sg.ctl.aborted) {
      await sealBody(bot, S).catch(() => null)
      S.exposed = SL.exposure(bot, S.own).length > 0
    }
    log('штрек: >=72 сл. уже в сумке — не вскрываю новое окно к злым пиглинам, ухожу в бартер', { baggedWindowGold, hp: Math.round(bot.health ?? 0) })
    return 'stop'
  }
  if ((bot.health ?? 20) < 12 || closeAngryPiglins.length > 0) {
    st.skip.set(tk.t.k, gameClock.now() + 31000)
    log('штрек: мало хп или злой пиглин вплотную — золото отложил', { at: tk.t.k, hp: Math.round(bot.health ?? 0), closePiglins: closeAngryPiglins.length })
    return 'next'
  }
  // Ломка вскроет штрек во двор, а брут рядом (сквозь стены он не видит — но пролом увидит): отложить (neF-Pa22-1).
  const brutes = mobs(bot, 'piglin_brute', 16).filter((e : any) => raySees(bot, e.position.offset(0, (e.height || 1.95) * 0.92, 0), tk.t.pos.offset(0.5, 0.5, 0.5)))
  if (brutes.length && goldExposes(bot, S, tk.t.pos)) { st.skip.set(tk.t.k, gameClock.now() + 30000); log('штрек: золото у двора, брут рядом — отложил', { at: tk.t.k, n: brutes.length, d: Math.round(Math.min(...brutes.map((e : any) => e.position.distanceTo(tk.t.pos)))) }); await sleep(500); return 'next' }
}

export async function sgTake (sg: SealedRun, tk: SealTick): Promise<Turn> {
  const { bot, session, ctl, st, S, SL, dimension } = sg
  const Pack: typeof import('../../pack') = require('../../pack')
  if (typeof freeBastionBag === 'function') await freeBastionBag(bot, 3).catch(() => 0)
  if (ctl.aborted || session.bot !== bot || session.reflex || !bot.entity || (bot.health ?? 0) <= 0 || bot.game?.dimension !== dimension) return 'stop'
  // W129/s2: восемь добытых блоков остались на земле. Нужна свободная ячейка
  // или место в начатой стопке, иначе оставляем золото в стене до разгрузки.
  if (!Pack.fits(bot, 'gold_block', 1)) {
    S.fails.push('подбор золота: рюкзак полон')
    log('штрек: некуда взять золото', { at: tk.t.k })
    return 'stop'
  }
  const had = countOf(bot, 'gold_block')
  const observed = goldEvidence.on() && bot.blockAt(tk.t.pos)?.name === 'gold_block' &&
    (require('../../perception/eyes') as typeof import('../../perception/eyes')).seesNow(bot, tk.t.pos)
  const Drops: typeof import('../../drops') = require('../../drops')
  const pickupMark = st.fastSafe ? Drops.pickupMark(bot) : null
  bot.setControlState('sneak', true)
  let dr
  try { dr = await SL.digCell(bot, tk.t.pos, { allowGuard: true }) } finally { bot.setControlState('sneak', false) }
  if (dr !== 'ok') { st.skip.set(tk.t.k, routeRetryAt(60000)); log('штрек: золото не ломается', { at: tk.t.k, r: dr }); return 'next' }
  S.own.add(tk.t.k)
  if (observed) goldEvidence.observedGold(st, tk.t.k, 'gold_block')
  st.pred.delete(tk.t.k)
  st.gold?.delete(tk.t.k)
  st.blocks++
  st.lastBreak = bot._ndGoldBreakAt = gameClock.now()
  // Гипотеза подтверждена (3 золота на местах шаблона) — соседние гипотезы
  // других рангов (та же стена со сдвигом на блок) снять.
  const rk = tk.hit.rank ?? 0
  st.rankHit = st.rankHit || {}
  if (!goldEvidence.on()) st.rankHit[rk] = (st.rankHit[rk] || 0) + 1
  if (!goldEvidence.on() && rk > 0 && st.rankHit[rk] >= 3) {
    const mine = [...(st.predAll || [])].filter(q => q.rank === rk)
    for (const [k, v] of [...st.pred.entries()]) if (v.rank !== rk && mine.some(q => q.pos.distanceTo(v.pos) <= 2.5)) st.pred.delete(k)
  }
  // Тот же сторож — и для повторного подбора после заплатки (угроза, тело не в воздухе или без опоры — не подбирать).
  let pickupSafe = () => false
  if (st.fastSafe) {
    const safePickup = () => {
      if (ctl.aborted || session.bot !== bot || !bot.entity || (bot.health ?? 0) <= 0 ||
        bot.game?.dimension !== dimension || bot._ndGuard?.ended || session.reflex) return false
      const body = SL.bodyCells(bot)
      if (body.some(cell => SL.classOf(bot.blockAt(cell)) !== SL.AIR) ||
        !fullCover(bot.blockAt(body[0].offset(0, -1, 0)))) return false
      // Злые пиглины — не повод бросать слиток у тела: ломка золота злит всех в 16 (PiglinAi.angerNearbyPiglins), и подбор обрывался
      // сразу после ломки (c92-int10-s21: 12 «не подтверждён», 0 из 15 блоков; сцена nbp96 — окно y49 при пиглинах рядом, гнездо y35 без
      // них — 8 из 9). Подбор — без шага, дыра 1×1 под заплатку: мечник через клетку не достаёт. Злой пиглин вплотную (≤ 2.5) и бруты/
      // хоглины в 6 — по-прежнему стоп.
      const me = bot.entity.position
      return !(require('../../ne-guard') as typeof import('../../ne-guard')).hot(bot, { near: 6 }) &&
        !foesNear(bot, 6).some((e: any) => e.name !== 'piglin' || e.position.distanceTo(me) <= 2.5)
    }
    pickupSafe = safePickup
    // Автоподбор может занять последнее место, пока ломаем. У проёма сначала закрываем окно.
    if (!tk.opens && safePickup() && !Pack.fits(bot, 'gold_block', 1) && typeof freeBastionBag === 'function') {
      await freeBastionBag(bot, 1).catch(() => 0)
    }
    const match = (_entity, stack) => stack?.name === 'gold_block'
    const candidates = Drops.lying(bot, { from: tk.t.pos, radius: 3, match })
    const me0 = bot.entity.position
    const near0 = candidates.map(it => Math.round(Math.hypot(it.rest.x - me0.x, it.rest.z - me0.z) * 10) / 10)
    const receipt: any = { at: tk.t.k, picked: 0, received: 0, gained: 0, why: '', free: bot.inventory?.emptySlotCount?.(), stacks: candidates.length, d: near0.slice(0, 3),
      inFrame: candidates.filter(it => Drops.inPickup(me0, it.rest)).length }
    const inFrameNow = candidates.some(it => Drops.inPickup(bot.entity.position, it.rest))
    const canStepSealed = !tk.opens && candidates.length > 0 && !inFrameNow
    if (!safePickup()) receipt.why = 'подбор отложен: угроза или текущая клетка без подтверждённого воздуха и опоры'
    else if (!inFrameNow && !canStepSealed) receipt.why = 'подбор: нет подтверждённой стопки в рамке тела'
    else {
      // W60: при открытом окне (tk.opens) с пиглинами в 16 бл. не стоим 1500мс под арбалетами до заплатки —
      // 250мс быстрый подбор в рамке + мгновенный SL.fillCell (а вытолкнутый блок подхватит повторный подбор после заплатки).
      const prePatchTimeoutMs = canStepSealed ? 2000 : (tk.opens && typeof mobs === 'function' && mobs(bot, 'piglin', 16).length > 0 ? 250 : 1500)
      receipt.picked = await Drops.collect(bot, ctl, { from: tk.t.pos, radius: 3, match, appearMs: 0,
        timeoutMs: prePatchTimeoutMs, allowMovement: canStepSealed, canContinue: safePickup,
        onStack: async it => Pack.fits(bot, 'gold_block', 1) && (canStepSealed || Drops.inPickup(bot.entity.position, it.rest)) ? 'go' : 'skip' })
      receipt.received = Drops.pickupDelta(bot, pickupMark)?.gold_block || 0
      receipt.gained = Math.max(0, countOf(bot, 'gold_block') - had)
      if (!receipt.received || !receipt.gained) receipt.why = 'подбор золота сервером не подтверждён'
    }
    ;(S.goldPickups || (S.goldPickups = [])).push(receipt)
    if (S.goldPickups.length > 6) S.goldPickups.shift()
    if (receipt.why) S.fails.push(receipt.why)
    log('штрек: подбор золота', receipt)
    if (ctl.aborted || session.bot !== bot || !bot.entity || (bot.health ?? 0) <= 0 ||
      bot.game?.dimension !== dimension || bot._ndGuard?.ended || session.reflex) return 'stop'
  }
  if (st.fastSafe && tk.opens) {
    const closed = await SL.fillCell(bot, tk.t.pos)
    if (!closed || !fullCover(bot.blockAt(tk.t.pos))) {
      await hunker(session, ctl, st, 'золото: заплатка не встала')
      // W62 (w61-l2-bastion s1@(-97,41,43)): если заплатка и hunker не замкнули проём — дополнительно закрываем тело sealBody до выхода!
      if (typeof sealBody === 'function' && !ctl.aborted && SL.exposure(bot, S.own).length) {
        await sealBody(bot, S).catch(() => null)
        S.exposed = SL.exposure(bot, S.own).length > 0
      }
      S.fails.push('золото: заплатка не встала'); return 'stop'
    }
    S.own.delete(tk.t.k); S.fills++; (S.filled || (S.filled = new Set())).add(tk.t.k)
    S.exposed = SL.exposure(bot, S.own).length > 0
    // Слиток не взят до заплатки — заплатка выталкивает предмет из клетки в ближайшую свободную (Entity.moveTowardsClosestSpace), часто
    // в наш штрек: подобрать ещё раз (c92-int10-s21: 15 блоков сломано, 12 «подбор не подтверждён», в рюкзаке 0).
    const goldMatch = (_e, stack) => stack?.name === 'gold_block'
    if (countOf(bot, 'gold_block') <= had && !ctl.aborted && pickupSafe() && Drops.lying(bot, { from: tk.t.pos, radius: 3, match: goldMatch }).length) {
      if (!Pack.fits(bot, 'gold_block', 1) && typeof freeBastionBag === 'function') await freeBastionBag(bot, 1).catch(() => 0)
      if (!pickupSafe()) return 'stop'
      const again = await Drops.collect(bot, ctl, { from: tk.t.pos, radius: 3, match: goldMatch, appearMs: 0, timeoutMs: 1500, allowMovement: false, canContinue: pickupSafe }).catch(() => 0)
      log('штрек: подбор после заплатки', { at: tk.t.k, picked: again, gained: Math.max(0, countOf(bot, 'gold_block') - had) })
    }
  }
  if (!st.fastSafe) {
    // W48 (w43/w45/w47-l2-bastion s1@(-97,41,42): 3× смерть от Piglin при !st.fastSafe!):
    // при вскрытии двора (tk.opens) НИКОГДА не бежать в pickUp через открытый пролом до заделки:
    // ждём <= 360мс на месте, СРАЗУ ставим заплатку (выталкивает блок в наш штрек), при отказе — hunker + stop!
    if (tk.opens) {
      for (let i = 0; i < 4 && countOf(bot, 'gold_block') <= had; i++) await sleep(90)
      const closed = await SL.fillCell(bot, tk.t.pos)
      if (closed && fullCover(bot.blockAt(tk.t.pos))) {
        S.own.delete(tk.t.k); S.fills++; (S.filled || (S.filled = new Set())).add(tk.t.k)
        S.exposed = SL.exposure(bot, S.own).length > 0
      } else if (SL.exposure(bot, S.own).length) {
        await hunker(session, ctl, st, 'золото: заплатка не встала')
        // W176 (w175-l2-bastion s1@12.5м): и при !fastSafe дозакрываем тело sealBody до выхода, чтобы не отдавать
        // открытый пролом 3 злым пиглинам в refuge!
        if (typeof sealBody === 'function' && !ctl.aborted && SL.exposure(bot, S.own).length) {
          await sealBody(bot, S).catch(() => null)
          S.exposed = SL.exposure(bot, S.own).length > 0
        }
        S.fails.push('золото: заплатка не встала'); return 'stop'
      }
      for (let i = 0; i < 8 && countOf(bot, 'gold_block') <= had; i++) await sleep(100)
    } else {
      for (let i = 0; i < 15 && countOf(bot, 'gold_block') <= had; i++) await sleep(100)
      if (countOf(bot, 'gold_block') <= had) await pickUp(bot, ctl, 3, 2500)
    }
  }
  // Золото касалось чужого воздуха — закрыть его клетку.
  if (SL.exposure(bot, S.own).length) {
    if (await SL.fillCell(bot, tk.t.pos)) { S.own.delete(tk.t.k); S.fills++; (S.filled || (S.filled = new Set())).add(tk.t.k) }
    S.exposed = SL.exposure(bot, S.own).length > 0
  }
  // W43 (w42-l2-bastion s1@8.4м): если после ломки золота штрек остался открыт (злые пиглины в 16 бл.), немедленно запечатать проём.
  if (S.exposed && !ctl.aborted && typeof sealBody === 'function') {
    await sealBody(bot, S).catch(() => null)
    S.exposed = SL.exposure(bot, S.own).length > 0
  }
  log('штрек: золото', { at: tk.t.k, blocks: countOf(bot, 'gold_block'), left: st.pred.size, hp: Math.round(bot.health ?? 0), exposed: S.exposed })
}

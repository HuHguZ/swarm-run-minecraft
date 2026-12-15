// Бастион (bastion()) — закрытый путь после золота: торговое место из штрека (ловушка, яма, окно), бартер в нём, жемчуг
// мимо ямы, лечение в штреке, выход и следующий пакет золота (шаг цикла добычи, прежняя ветка «st.sealedDone && !st.pitDone»).
import {
  log, sleep, mobs, seesMob, gameClock, inLava, countOf, pickUp, BF, waitWatched, unpackGold, goldWorn
} from './take-gold-block'
import { digBooth, mergeTrades, exitTunnel } from './tower-scan'
import { boothTrade, exitReserveReady, barterRound, ownTunnelAt } from './booth-trade'
import { trade as penTrade } from './pen-trap'
import { eatIfHungry } from './predict-gold'
import { burrow } from './defense'
import { digTrap, digPit, moveBarterSite } from './barter-site'
import * as OpenSite from './open-site'
import { type BastionRun, type Turn, spare, done, goldReady, tryBarter } from './run'
import * as HF from './hyp-focus'

// Закрытый путь: после золота — торговое окно из штрека, потом штреком назад.
export async function stepTunnelBarter (bx: BastionRun): Promise<Turn> {
  const { session, ctl, p, bot, st, mode, deadline } = bx
  if (st.sealed && st.sealedState && st.sealedDone && !st.pitDone) {
    // An opening can put an adult within direct reach even on the sealed route. Price
    // this before resetting the mine or paying for an exit to search for another one.
    if (process.env.ND_BASTION_PRICE === '1' && mode !== 'gold' && !ctl.aborted && spare(bx) > 0 && !done(bx)) {
      const { visibleTraderDistance }: typeof import('../pearls/seek') = require('../pearls/seek')
      const distance = visibleTraderDistance(bot)
      if (distance != null && !BF.tradeAccess(distance).setupSeconds && await tryBarter(bx)) return 'next'
    }
    // Закрытый проход прошлого вызова кончился без добычи (sealedDone из памяти), а золота на торг ещё нет (<8 сл.,
    // напр. 2 остаточных слитка от руды на ботинки в w27-l25-ne-run/s1) — не стоп с «золота на торг мало (2 сл.)»,
    // а один новый обзор/зонд за вызов (stepSealed: вышка, зонд штреком к центру; не вышло — «не узнан», кампания отложит):
    // nbs39-5974 — 349 вызовов подряд «золото кончилось» с одного места; W28 — spare < 8 вместо <= 0.
    const noTargetsLeft = !st.pred.size && !st.gold.size && ![...st.chestSeen.keys()].some(k => !st.looted.has(k))
    const lowGoldNoBlocks = spare(bx) < 8 && !countOf(bot, 'gold_block')
    const staleMemoSealed = !(bx as any).sealedTried && st.blocks === 0 && (st.probes || 0) < 2
    if (mode !== 'barter' && !bx.rescanned && lowGoldNoBlocks && (noTargetsLeft || staleMemoSealed)) {
      bx.rescanned = true; st.sealedDone = false; return 'next'
    }
    // W48 (w47-l25-ne-run s1@51м: добыл 1 gold_block = 9 сл. и сразу вышел в seek с 204 взмахами кирки и целями шаблона!):
    // добираем до >= 36 слитков (4+ блока) до выхода в seek, пока есть цели, прогресс копки и запас кирки > 28 взмахов.
    if (HF.on() && mode !== 'barter' && mode !== 'gold' && !done(bx) && !ctl.aborted &&
        spare(bx) >= 8 && spare(bx) < 36 && (st.pred.size > 0 || st.gold.size > 0) &&
        !st.noPick && bx.minedSinceRetry && (st.round || 0) < 3 && gameClock.now() < deadline - 90000) {
      let pickSwings = 99
      try {
        const TN: typeof import('../tunnel') = require('../tunnel')
        pickSwings = (typeof TN.lowUses === 'function' ? TN.lowUses(bot) : 0) + (typeof TN.highPickUses === 'function' ? TN.highPickUses(bot) : 0)
      } catch {}
      if (pickSwings > 28) {
        bx.minedSinceRetry = false
        st.sealedDone = false
        st.minBatchGold = Math.max(Number(st.minBatchGold) || 0, 36)
        if (st.sealedState) st.sealedState.fails = []
        if (process.env.ND_BATCH_PHASE !== '0') bx.goldPhaseEnd = gameClock.now() + (deadline - gameClock.now()) * 0.6
        st.round = (st.round || 0) + 1
        log('штрек: добираю золото до >=36 слитков перед выходом в seek', { spare: spare(bx), left: st.pred.size + st.gold.size, swings: pickSwings, round: st.round })
        return 'next'
      }
    }
    // W53 (w52-l25-ne-run s1@30м: вышел в seek с 36 слитками при 48 оставшихся блоках и 150+ взмахах кирки → 0 жемчуга по RNG и 19м на возврат!):
    // при запасе кирки > 60 взмахов и нехватке жемчуга добираем до 63 слитков (7 блоков) за один заход до выхода из штрека.
    if (HF.on() && mode !== 'barter' && mode !== 'gold' && !done(bx) && !ctl.aborted &&
        spare(bx) >= 36 && spare(bx) < 63 && countOf(bot, 'ender_pearl') < Math.min(8, bx.wantPearls) &&
        (st.pred.size > 0 || st.gold.size > 0) && !st.noPick && bx.minedSinceRetry && (st.round || 0) < 5 &&
        gameClock.now() < deadline - 120000) {
      let pickSwings2 = 0
      try {
        const TN2: typeof import('../tunnel') = require('../tunnel')
        pickSwings2 = (typeof TN2.lowUses === 'function' ? TN2.lowUses(bot) : 0) + (typeof TN2.highPickUses === 'function' ? TN2.highPickUses(bot) : 0)
      } catch {}
      if (pickSwings2 > 60) {
        bx.minedSinceRetry = false
        st.sealedDone = false
        // W61 (w60-l2-bastion s1: batch(bx) возвращал 36, и st.stopMining() мгновенно рвал повторный заход на тике 0 с 4 блоками!):
        // поднимаем нижний порог st.minBatchGold до 63 (или 72 при запасе >120 взмахов и >=4 целей), чтобы забрать 7–8 блоков за 1 визит!
        st.minBatchGold = Math.max(Number(st.minBatchGold) || 0, pickSwings2 > 120 && (st.pred.size + st.gold.size) >= 4 ? 72 : 63)
        if (st.sealedState) st.sealedState.fails = []
        if (process.env.ND_BATCH_PHASE !== '0') bx.goldPhaseEnd = gameClock.now() + (deadline - gameClock.now()) * 0.6
        st.round = (st.round || 0) + 1
        log('штрек: добираю полный пакет золота до >=63 слитков за один заход', { spare: spare(bx), left: st.pred.size + st.gold.size, swings: pickSwings2, round: st.round })
        return 'next'
      }
    }
    // W163 (w162-l2 s1: с алмазной/свежей киркой (>180 взмахов) и <6 жемчуга добираем пакет до 81 слитка (9 блоков) за один заход,
    // чтобы 1.21.11 бартер реально закрывал 12+ жемчуга без лишних многоминутных выходов-возвратов).
    if (HF.on() && mode !== 'barter' && mode !== 'gold' && !done(bx) && !ctl.aborted &&
        spare(bx) >= 63 && spare(bx) < 81 && countOf(bot, 'ender_pearl') < Math.min(6, bx.wantPearls) &&
        (bot.health ?? 20) >= 16 && (st.pred.size + st.gold.size) >= 3 && !st.noPick && bx.minedSinceRetry &&
        (st.round || 0) < 6 && gameClock.now() < deadline - 150000) {
      let pickSwings3 = 0
      try {
        const TN3: typeof import('../tunnel') = require('../tunnel')
        pickSwings3 = (typeof TN3.lowUses === 'function' ? TN3.lowUses(bot) : 0) + (typeof TN3.highPickUses === 'function' ? TN3.highPickUses(bot) : 0)
      } catch {}
      if (pickSwings3 > 180) {
        bx.minedSinceRetry = false
        st.sealedDone = false
        st.minBatchGold = Math.max(Number(st.minBatchGold) || 0, 81)
        if (st.sealedState) st.sealedState.fails = []
        if (process.env.ND_BATCH_PHASE !== '0') bx.goldPhaseEnd = gameClock.now() + (deadline - gameClock.now()) * 0.6
        st.round = (st.round || 0) + 1
        log('штрек: добираю усиленный пакет золота до >=81 слитков (свежая кирка, мало жемчуга)', { spare: spare(bx), left: st.pred.size + st.gold.size, swings: pickSwings3, round: st.round })
        return 'next'
      }
    }
    st.pitDone = true
    // В режиме mode='barter' не отсылаем обратно в seek (иначе бесконечный цикл seek ↔ bastion mode=barter с 0 сделок и паузой 2700 с).
    // W44 + W158: единый порог бартера ≥8 слитков — остаточные 1–7 слитков от ботинок при 0 добытых блоков
    // не маскируют добычу под «бартер встал» и не запускают пустой выход в торг.
    if (HF.on() && mode !== 'gold' && !done(bx) && spare(bx) > 0 && spare(bx) < 8 && !countOf(bot, 'gold_block')) {
      if (mode === 'barter' || st.blocks > 0) st.lastBarter = `золота на торг мало (${spare(bx)} сл.)`
    }
    else if (HF.on() && mode !== 'gold' && mode !== 'barter' && !done(bx) && (spare(bx) >= 8 || countOf(bot, 'gold_block'))) {
      const armed = await goldReady(bx)
      let exited = false
      if (armed && process.env.ND_SEEK_OWN_EXIT !== '0' && (bot.health ?? 20) >= 12 && !ctl.aborted) {
        // W44 (w43-l25-ne-run s1@22.4м: добыл 4 gold_block, вышел из штрека сразу в злых пиглинов и погиб в seek!):
        // ждём остывания 30с злости пиглинов ВНУТРИ закрытого штрека ДО exitTunnel.
        const lastAnger = Math.max(Number(st.lastBreak) || 0, Number((bot as any)._ndGoldBreakAt) || 0)
        const waitMs = lastAnger > 0 ? 33000 - (gameClock.now() - lastAnger) : 0
        if (process.env.ND_ANGER_SAFE !== '0' && waitMs > 0 && gameClock.now() + waitMs < deadline - 20000) {
          log('выход к торговцам: пиглины злы после золота/сундука — жду остывания в штреке', { s: Math.ceil(waitMs / 1000) })
          const untilCool = gameClock.now() + waitMs
          while (!ctl.aborted && gameClock.now() < untilCool && (bot.health ?? 20) >= 12) await sleep(500)
        }
        if (!ctl.aborted && (bot.health ?? 20) >= 12) {
          st.exit = await exitTunnel(session, ctl, st, deadline).catch(e => ({ ok: false, why: e.message }))
          log('выход к торговцам', st.exit)
          exited = !!st.exit?.ok
        }
      }
      if (armed && (exited || process.env.ND_SEEK_OWN_EXIT === '0')) {
        st.lastBarter = 'торг — на открытом (seek)'
        st.barterRetry = 'сменить место у торговцев с сохранённым золотом'
      } else if (armed && !ctl.aborted) {
        // Не смогли выйти своим штреком наружу — торгуем на месте (яма/окно), а не застреваем в seek внутри стены.
        await barterAtSite(bx)
      }
    }
    else if (mode !== 'gold' && !done(bx) && (spare(bx) >= 8 || countOf(bot, 'gold_block')) && await goldReady(bx)) await barterAtSite(bx)
    if (stoppedReturn(bx)) return 'stop'
    // Лечиться — здесь, в замкнутой яме/штреке, а не снаружи: кампания после захода с хп 6 искала
    // нору в Аду, нора не закрылась — «БЛОКЕР», тело отключено (ферма 30.09, camp-10).
    if ((bot.health ?? 20) < 14 && !ctl.aborted) {
      const h0 = Math.round(bot.health ?? 0)
      const until2 = Math.min(deadline - 20000, gameClock.now() + 120000)
      while ((bot.health ?? 20) < 16 && gameClock.now() < until2 && !ctl.aborted && !inLava(bot)) {
        if ((bot.food ?? 20) < 18) await eatIfHungry(session, ctl)
        if ((bot.food ?? 20) < 18 && (bot.food ?? 20) < 20 && !bot.inventory.items().some(i => /cooked|bread|apple|carrot|potato|melon_slice|stew|porkchop|beef|mutton|chicken|rabbit|cod|salmon/.test(i.name))) break
        await sleep(2000)
      }
      st.healed = { from: h0, to: Math.round(bot.health ?? 0) }
      log('лечусь в штреке', st.healed)
    }
    // Выходить — только подлечившись (хп ≥ 14); иначе остаться в замкнутом штреке: следующий вызов
    // продолжит отсюда (ревью Codex 30.09: выход при хп 7 после неудачного лечения).
    if (p.exit !== false && (!BF.enabled() || done(bx)) && (bot.health ?? 20) >= 14 && exitReserveReady(bot, p)) { st.exit = await exitTunnel(session, ctl, st, deadline); log('выход', st.exit) } else if (p.exit !== false && (!BF.enabled() || done(bx))) { st.exit = { ok: false, why: !exitReserveReady(bot, p) ? 'набор на выход не готов (обсидиан/огонь) — остаюсь в штреке' : `лечение не завершилось (хп ${Math.round(bot.health ?? 0)}) — остаюсь в штреке` }; log('выход', st.exit) }
    if (BF.enabled() && mode !== 'gold' && !done(bx) && !ctl.aborted) {
      if (spare(bx) < 18 && st.pred.size && !st.noPick && gameClock.now() < deadline - 60000) {
        // Ход к сундукам/золоту без единого блока золота — тоже «продвижение» для miningProgress; два пакета подряд без золота —
        // стоп (s1c-A-8 06.10: 4 пакета по кругу у сундуков, которые видят пиглины, и «небезопасных» блоков; 680 с, 0 золота).
        st.dryBatches = st.blocks > (st.blocksAtBatch ?? -1) || spare(bx) > 0 ? 0 : (st.dryBatches || 0) + 1
        st.blocksAtBatch = st.blocks
        if (!bx.minedSinceRetry || mode === 'barter' || st.dryBatches >= 2) {
          st.barterRetry = 'добыча не продвинулась — нужен новый путь к оставшемуся золоту'
          return 'stop'
        }
        bx.minedSinceRetry = false
        st.pitDone = false; st.sealedDone = false
        // S1f: новый пакет — новая фаза золота. Прежний goldPhaseEnd (конец первого пакета, «сейчас») делал goldOver истинным на
        // первом же обороте: пакет 2+ не копался ни разу, заход кончался «золото кончилось» при 54 целях шаблона (s1f-B0-1).
        if (process.env.ND_BATCH_PHASE !== '0') bx.goldPhaseEnd = gameClock.now() + (deadline - gameClock.now()) * 0.6
        st.round++
        log('бартер: следующий пакет золота', { left: st.pred.size, pearls: countOf(bot, 'ender_pearl') })
        return 'next'
      }
      if (spare(bx) >= 18) st.barterRetry = 'сменить место у торговцев с сохранённым золотом'
    }
    return 'stop'
  }
}

// Яма со ртом (добыча падает к нам); не вышла — окно в стене. Бартер на месте, жемчуг мимо ямы.
async function barterAtSite (bx: BastionRun) {
  const { ctl, bot } = bx
  // W32: освободить слоты до начала бартера на точке (яма/окно/открытый торг/seek), чтобы жемчуг и FR не оставались на полу.
  try {
    const PC: typeof import('../pearls/common') = require('../pearls/common')
    if (PC.barterFreeSlots(bot) < 6) await PC.dropBarterJunk(bot, 6)
  } catch {}
  const started = gameClock.now()
  const bo = await chooseSite(bx)
  if (stoppedReturn(bx)) return
  const setupSeconds = (gameClock.now() - started) / 1000
  if (bo?.kind === 'open') {
    await OpenSite.tradeOpen(bx, bo)
    if (stoppedReturn(bx)) return
    if (bo.nextKind && !ctl.aborted) {
      const t = gameClock.now(), protectedSite = await chooseSite(bx, false)
      const protectedSetup = (gameClock.now()-t)/1000
      if (protectedSite) { await tradeAtSite(bx, protectedSite); OpenSite.rememberProtected(bx.st, protectedSite, protectedSetup) }
      else await noSite(bx)
    }
  }
  else if (bo) { await tradeAtSite(bx, bo); if (OpenSite.enabled()) OpenSite.rememberProtected(bx.st, bo, setupSeconds) }
  else {
    if (OpenSite.enabled()) OpenSite.rememberProtected(bx.st, null, setupSeconds)
    // W17B-1: каскад яма → окно → открытый безопасный бартер (seek): при 63+ слитках и золотой броне не сдаваться с «ни ямы, ни окна»
    // (w17a-l2-bastion с1: 63 слитка, 0 сделок), а сразу искать видимых взрослых пиглинов без брутов рядом.
    const { session, bot, st, deadline, keep, p } = bx
    // W18-1: честная проверка видимого брута (seesMob), а не рентген через 6 слоёв чёрного камня
    // (w17c-l2-bastion s1: невидимый брут за стеной блокировал фолбэк seek с 36 слитками).
    const brutesClose = mobs(bot, 'piglin_brute', 14).some(e => seesMob(bot, e))
    const leftSec = Math.round((deadline - gameClock.now()) / 1000) - 10
    if (process.env.ND_BARTER_SEEK !== '0' && !ctl.aborted && !brutesClose && leftSec >= 35 &&
        (spare(bx) > 0 || countOf(bot, 'gold_block') > 0) && goldWorn(bot)) {
      const { seek }: typeof import('../pearls/seek') = require('../pearls/seek')
      const avoidSite = bx.rec && Number.isFinite(bx.rec.x) && Number.isFinite(bx.rec.z) ? { x: bx.rec.x, z: bx.rec.z, r: 20 } : undefined
      const sk: any = await seek(session, ctl, {
        pearls: Math.max(1, p.pearls ?? 12),
        fromBarterCover: true,
        keep,
        timeoutSeconds: Math.min(240, leftSec),
        ...(avoidSite ? { avoid: avoidSite } : {})
      }).catch(e => ({ spent: 0, pearls: 0, gained: {}, stopped: e.message }))
      log('бартер: фолбэк seek после отказа ямы/окна', { spent: sk.spent, pearls: sk.pearls, stopped: sk.stopped })
      if ((sk.spent || 0) > 0) {
        st.traded = (st.traded || 0) + sk.spent
        st.gained ||= {}
        for (const [k, v] of Object.entries<any>(sk.gained || {})) st.gained[k] = (st.gained[k] || 0) + Number(v)
        st.pitTrade = mergeTrades(st.pitTrade, { spent: sk.spent, pearls: sk.pearls, gained: sk.gained || {},
          barterReceipts: sk.payouts || 0, barterDelivered: sk.delivered || 0, seconds: sk.seconds || 0 })
        return
      }
    }
    await noSite(bx)
  }
  // ND_PEARL_PICK=1: жемчуг, брошенный мимо ямы (D6-21 03.10: 108 слитков, брошено 4 жемчуга, доставка 0.58 — в
  // рюкзаке 0), — ходом по сетке (двор втридорога, брут в 10 — бросить) к каждому в 14 бл. и подобрать.
  if (bo && bo.kind !== 'open' && process.env.ND_PEARL_PICK === '1' && !ctl.aborted) {
    try {
      const PC: typeof import('../pearls/common') = require('../pearls/common')
      if (PC.barterFreeSlots(bot) < 6) await PC.dropBarterJunk(bot, 6)
    } catch {}
    await pickStrayPearls(bx)
  }
}

function stoppedReturn (bx: BastionRun) { return OpenSite.enabled() && bx.st.openReturn?.ok === false }

async function chooseSite (bx: BastionRun, considerOpen = true) {
  const { session, ctl, p, bot, st, deadline } = bx
  if (considerOpen && OpenSite.enabled() && process.env.ND_BARTER_TRADER_MEMORY === '1') await (require('./tower-scan') as typeof import('./tower-scan')).peekTraders(session,ctl,st,Math.min(deadline-90000,gameClock.now()+20000))
  if (considerOpen && OpenSite.enabled()) {
    const open = await OpenSite.chooseOpen(bx)
    if (open) return open
    if (stoppedReturn(bx)) return null
  }
  if (!OpenSite.enabled() && process.env.ND_BARTER_TRADER_MEMORY === '1') await (require('./tower-scan') as typeof import('./tower-scan')).peekTraders(session,ctl,st,Math.min(deadline-90000,gameClock.now()+20000))
  if (p.trade === 'booth') return digBooth(session, ctl, st, deadline - 85000)
  let bo = null
  for (let tryN = 0; tryN < (BF.enabled() ? 2 : 6) && !bo && !ctl.aborted && gameClock.now() < deadline - 90000; tryN++) {
    if (tryN && BF.enabled()) {
      if (!(await moveBarterSite(session, ctl, st, p, deadline - 60000))) break
    }
    if (tryN && !BF.enabled()) {
      // Тело стоит не в своём ходе (ход по сетке к золоту кончился у двора: план ямы — «пути нет», 9 узлов:
      // D2-21 03.10 — 19 золотых блоков в рюкзаке, бартера не было вовсе) — закопаться в толщу и искать снова.
      if (tryN <= 2 && process.env.ND_GOLD_ROUTE === '1' && !ownTunnelAt(bot, st.sealedState)) {
        const bw = await burrow(session, ctl, st, 'бартер: места нет').catch(e => ({ ok: false, why: e.message }))
        log('бартер: закопался', { ok: bw && bw.ok, why: bw && bw.why })
        if (bw && bw.ok) continue
      }
      st.doing = 'жду место'; log('бартер: места нет — жду', { try: tryN, pigs: mobs(bot, 'piglin', 40).length })
      const w = await waitWatched(session, ctl, 15000)
      if (w) log('бартер: ждать не вышло', { why: w, hp: Math.round(bot.health ?? 0) })
    }
    bo = p.trade === 'trap' ? await digTrap(session, ctl, st, deadline - 85000) : null
    if (!bo) bo = await digPit(session, ctl, st, deadline - 85000)
    // Окно в стене — резерв, если яма/ловушка не встали (W17B-1: включено по умолчанию, ND_BARTER_WALL_BOOTH=0 — выкл.).
    if (!bo && process.env.ND_BARTER_WALL_BOOTH !== '0' && p.boothFallback !== false) {
      bo = await digBooth(session, ctl, st, deadline - 85000)
    }
  }
  return bo
}

// Бартер в найденном месте: яма — penTrade (не работает — другая яма, до двух раз), окно и ловушка — boothTrade.
export async function tradeAtSite (bx: BastionRun, bo) {
  const { session, ctl, p, bot, st, deadline, keep } = bx
  const doneNow = () => done(bx)
  st.pit = { kind: bo.kind || 'booth', at: bo.F, window: bo.W, dump: !!bo.dump, catch: bo.catch, pigs: bo.pigs, brutes: bo.brutes, sealed: bo.sealed, baited: bo.baited }
  st.pitTrade = await (bo.kind === 'pit' ? penTrade : boothTrade)(session, ctl, st, bo, deadline - 5000, { keep, done: doneNow })
  log(bo.kind === 'trap' ? 'ловушка: бартер' : bo.kind === 'pit' ? 'яма: бартер' : 'окно: бартер', st.pitTrade)
  // Яма не работает (приманки не берут, нет бросков) — другая яма, до двух раз.
  const notWorking = t => t && (t.stopped === 'яма не работает' || t.stopped === 'яма не доносит' || /не подходят|страж изменил место|ушёл из места/.test(t.stopped || ''))
  for (let k = 0; k < 2 && bo.kind === 'pit' && notWorking(st.pitTrade) && countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block') >= 18 && !ctl.aborted && gameClock.now() < deadline - 150000; k++) {
    const S2 = st.sealedState
    ;(S2.badPits || (S2.badPits = new Set())).add((require('.././sealed') as typeof import('.././sealed')).key(bo.M.x, bo.M.y, bo.M.z))
    log('яма не работает — другая', { at: bo.P, tossed: st.pitTrade.tossed, seconds: st.pitTrade.seconds })
    if (BF.enabled() && !(await moveBarterSite(session, ctl, st, p, deadline - 60000))) break
    const bo2 = await digPit(session, ctl, st, deadline - 85000)
    if (!bo2) break
    bo = bo2
    st.pits = [...(st.pits || [st.pit]), { kind: bo.kind, at: bo.F, catch: bo.catch, pigs: bo.pigs, sealed: bo.sealed }]
    const r2 = await penTrade(session, ctl, st, bo, deadline - 5000, { keep, done: doneNow })
    log('яма: бартер', r2)
    st.pitTrade = mergeTrades(st.pitTrade, r2)
  }
}

async function noSite (bx: BastionRun) {
  const { session, ctl, bot, st, deadline } = bx
  st.lastBarter = 'ни ямы, ни окна'
  if (BF.enabled()) st.barterRetry = 'нет защищённого места у торговцев'
  // ND_OPEN_BARTER=1: ни ямы, ни окна, а золото есть — бартер на открытом, как у спидраннеров (золотая броня, брутов и
  // хоглинов в 24 нет): D7b-32 03.10 — 15 золотых блоков, 0 сделок, бастион «выработан».
  // W141 fix 3: брут/хоглин рядом — раньше отказ; при огнестойкости отойти на дистанцию и торговать, а не отказ.
  let foesOpen: any[] = [...mobs(bot, 'piglin_brute', 24), ...mobs(bot, 'hoglin', 24)]
  if (foesOpen.length && process.env.ND_OPEN_BARTER === '1') {
    const TGB: typeof import('./take-gold-block') = require('./take-gold-block')
    const frReady = TGB.fireRes(bot) >= 1 || TGB.effectOn(bot, 'fire_resistance')
    if (frReady) {
      const BS: typeof import('./barter-site') = require('./barter-site')
      const ok = await BS.retreatFromBrute(session, ctl, bot).catch(() => false)
      if (ok) foesOpen = []
    }
  }
  if (!OpenSite.enabled() && !BF.enabled() && process.env.ND_OPEN_BARTER === '1' && !ctl.aborted && goldWorn(bot) && countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block') >= 9 &&
    !foesOpen.length && gameClock.now() < deadline - 60000) {
    await unpackGold(session, ctl, 9 * countOf(bot, 'gold_block') + countOf(bot, 'gold_ingot'))
    const n = countOf(bot, 'gold_ingot')
    const ob = await barterRound(session, ctl, st, n, deadline - 40000).catch(e => ({ error: e.message }))
    st.lastBarter = 'на открытом'
    log('бартер на открытом', { ingots: n, spent: ob && ob.spent, pearls: ob && ob.pearls, stopped: ob && (ob.stopped || ob.error) })
  }
}

async function pickStrayPearls (bx: BastionRun) {
  const { session, ctl, bot, st, deadline } = bx
  const NR: typeof import('.././nether-route') = require('.././nether-route')
  const isPearl = e => { try { const d = e.getDroppedItem && e.getDroppedItem(); return !!d && d.name === 'ender_pearl' } catch { return false } }
  const pk = { seen: 0, went: 0, got: 0 }
  const p0 = countOf(bot, 'ender_pearl')
  for (let k = 0; k < 5 && NR.enabled() && NR.gridOf(session) && !ctl.aborted && gameClock.now() < deadline - 60000; k++) {
    const me = bot.entity.position
    const its: any = (Object.values(bot.entities) as any[]).filter((e : any) => e && e.name === 'item' && e.position && isPearl(e) && e.position.distanceTo(me) < 14 && e.position.distanceTo(me) > 1.3).sort((a: any, b: any) => a.position.distanceTo(me) - b.position.distanceTo(me))
    if (!k) pk.seen = its.length
    if (!its.length || mobs(bot, 'piglin_brute', 16).length) break
    const g = its[0].position.floored()
    pk.went++
    const rr: Partial<import('.././nether-route').NetherRouteResult> = await NR.routeTo(session, ctl, { x: g.x, y: g.y, z: g.z, r: 1, dy: 1, zones: undefined, zoneExpo: 14, abortNear: { re: '^(piglin_brute|hoglin)$', r: 10 }, timeoutSeconds: 45 }).catch(e => ({ ok: false, why: e.message }))
    for (const c of (rr.own || [])) { if (st.sealedState && st.sealedState.own) st.sealedState.own.add(c) }
    await pickUp(bot, ctl, 3, 2500)
    if (!rr.ok) break
  }
  pk.got = countOf(bot, 'ender_pearl') - p0
  if (pk.seen || pk.went) log('жемчуг мимо ямы', pk)
}

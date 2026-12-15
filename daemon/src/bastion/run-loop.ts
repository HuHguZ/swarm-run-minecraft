// Бастион (bastion()) — цикл добычи и торга (прежний while в bastion()): каждый оборот — шаги по порядку; шаг возвращает
// 'next' (следующий оборот), 'stop' (конец цикла; с bx.ret — возврат этого итога из bastion()) или ничего (дальше).
import {
  log, sleep, xyz, mobs, seesMob, goals, gameClock, reachSet, threatens, takeGoldBlock, inLava, lavaEscape,
  lavaEscapeDeep, makeIronPick, countOf, Vec3, unpackGold, keyOf, goldWorn, nearestTrader, survey, nextTarget, lootChest
} from './take-gold-block'
import { towerScan, routeGold } from './tower-scan'
import { walkUnlessBrute } from './booth-trade'
import { eatIfHungry, predictGoldAsync } from './predict-gold'
import * as miningCycle from './mining-cycle'
import { bruteWalkRisk } from './brute-risk'
import { bruteDefense, hunker, answerAttack } from './defense'
import { rememberStarts, sealedGold, digToPredicted } from './sealed-gold'
import { type BastionRun, type Turn, report, spare, done, goldTarget, goldReady, tryBarter, miningSnapshot } from './run'
import { stepTunnelBarter } from './run-trade'
import * as HF from './hyp-focus'

const MINE_STEPS: ((bx: BastionRun) => Turn | Promise<Turn>)[] = [
  stepSafe, stepEntry, stepTunnelBarter, stepBarterBetween, stepGoldOver, stepSealed,
  stepYard, stepTower, stepPredicted, stepDeferred, stepVantage
]

export async function mineLoop (bx: BastionRun) {
  const { ctl, deadline, bot } = bx
  // W198 (w197-l3 s4@134.7м: без золотой брони bastion просел с hp=20 до hp=1 до тактического срыва → flee: DIED):
  // без золотой брони держим 200мс сторож хп <= 12, чтобы немедленно прерывать внутренний closedBore/entry/sealedGold и выходить лечиться!
  const sub: any = { aborted: !!ctl.aborted, onAbort: [] as (() => void)[] }
  const forwardAbort = () => {
    if (sub.aborted) return
    sub.aborted = true
    for (const cb of sub.onAbort) { try { cb() } catch {} }
  }
  ctl.onAbort?.push(forwardAbort)
  let unarmoredLowHp = false
  let bruteCloseBail = false
  const setInt = typeof gameClock?.setInterval === 'function' ? gameClock.setInterval : (typeof setInterval === 'function' ? setInterval : null)
  const clrInt = typeof gameClock?.clearInterval === 'function' ? gameClock.clearInterval : (typeof clearInterval === 'function' ? clearInterval : null)
  const watch = setInt ? setInt(() => {
    if (sub.aborted || ctl.aborted) return
    const hasGold = typeof goldWorn === 'function' ? goldWorn(bot) : true
    // W200 + W203 (w199-l3 s1@44.7м; w200-l25 s1 / w201-l25 s4: порог 10 бл. рвал bastion() через щель/из закрытого штрека с 0 зол.бл.!):
    // экстренный обрыв срабатывает ТОЛЬКО если тело НЕ запечатано в своём закрытом штреке, а брут в <=6.5 бл. по прямому лучу и на нашем этаже (|dy|<=3.5)!
    const mePosW = bot?.entity?.position
    const ownSetW = bx.st?.sealedState?.own
    const inSealedOwnW = !!(mePosW && ownSetW && typeof ownSetW.has === 'function' && !bx.st?.sealedState?.exposed &&
      ownSetW.has(`${Math.floor(mePosW.x)},${Math.floor(mePosW.y)},${Math.floor(mePosW.z)}`))
    const bruteInLosClose = !inSealedOwnW && typeof mobs === 'function' && typeof seesMob === 'function' &&
      mobs(bot, 'piglin_brute', 6.5).some(e =>
        (!mePosW || !e?.position || Math.abs(e.position.y - mePosW.y) <= 3.5) && seesMob(bot, e)
      )
    if (bruteInLosClose) {
      bruteCloseBail = true
      forwardAbort()
      try { bot.pathfinder?.setGoal?.(null) } catch {}
      return
    }
    if (!hasGold && (bot.health ?? 20) <= 12) {
      unarmoredLowHp = true
      forwardAbort()
      try { bot.pathfinder?.setGoal?.(null) } catch {}
    }
  }, 200) : null
  const prevCtl = bx.ctl
  bx.ctl = sub
  try {
    turn: while (!sub.aborted && !ctl.aborted && gameClock.now() < deadline - 12000) {
      await new Promise<void>(resolve => setImmediate(resolve)) // оборот без ввода-вывода не держит пакеты (см. sealedGold)
      for (const step of MINE_STEPS) {
        let r: Turn
        try {
          r = await step(bx)
        } catch (err) {
          if (unarmoredLowHp || bruteCloseBail) break turn
          throw err
        }
        if (r === 'stop' || unarmoredLowHp || bruteCloseBail) break turn
        if (r === 'next') continue turn
      }
    }
    if (bruteCloseBail && !bx.ret) {
      bx.ret = report(bx, 'брут рядом (<=6.5 бл. по лучу) — немедленный выход')
    } else if (unarmoredLowHp && !bx.ret) {
      bx.ret = report(bx, `без золотой брони хп ${Math.round(bot.health ?? 0)} <= 12 — выхожу лечиться`)
    }
  } finally {
    bx.ctl = prevCtl
    if (watch != null && clrInt) clrInt(watch)
    const idx = ctl.onAbort?.indexOf(forwardAbort) ?? -1
    if (idx >= 0) ctl.onAbort.splice(idx, 1)
  }
}

// Лава, малое хп, еда, ответ на удар, бруты, цель набрана.
async function stepSafe (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st, mode } = bx
  if (inLava(bot)) { if (!(await lavaEscape(bot))) await lavaEscapeDeep(bot); return 'next' }
  const hasGold = typeof goldWorn === 'function' ? goldWorn(bot) : true
  const minHp = hasGold ? 8 : 13
  if ((bot.health ?? 20) < minHp) {
    bx.ret = report(bx, `${hasGold ? '' : 'без золотой брони '}хп ${Math.round(bot.health)} — ухожу лечиться`)
    return 'stop'
  }
  await eatIfHungry(session, ctl)
  if (await answerAttack(session, ctl, st)) return 'next'
  if (await bruteDefense(session, ctl, st)) return 'next'
  if (mode !== 'gold' && done(bx)) return 'stop'
}

// Вслепую — вход по второму виду и закрытому пути к стене (entry-route).
async function stepEntry (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st, mode, deadline } = bx
  if (st.sealed && mode !== 'barter' && (require('.././nether-cover') as typeof import('.././nether-cover')).blind() && !st.entryDone) {
    // ND_BASTION_HYP_FOCUS: старт подтверждён двумя видами — сразу цели этой гипотезы планом штрека (без хода к метке E нижней
    // стены: nbs41-5408 — 40 вызовов «пол забоя не встал»/«устье в пещеру» на шве стен при верном старте).
    const confirmed = HF.on() && (require('./entry-route') as typeof import('./entry-route')).memory(bot).confirmed
    if (confirmed && !HF.refutedOf(bot).hyps.has(HF.hypKey(confirmed))) {
      st.entryDone = true
      st.pred.clear(); st.pieces = []
      for (const [k, c] of st.chestSeen) if (c.pred) st.chestSeen.delete(k)
      rememberStarts(bot, st, [confirmed])
      st.entryRoute = { ok: false, start: confirmed, why: 'старт подтверждён — к целям гипотезы' }
      st.sealedDone = false
      return
    }
    st.entryTries = (st.entryTries || 0) + 1
    if (st.entryTries > 10) {
      st.entryDone = true
      log('вход по второму виду: лимит попыток (10) — к штреку и зонду', { tries: st.entryTries })
      return
    }
    const entry = await (require('./entry-route') as typeof import('./entry-route')).approach(session, ctl, st, deadline)
    if (entry.handled) {
      st.entryRoute = { ok: entry.ok, start: entry.start, entry: entry.entry, why: entry.why }
      if ('recognized' in entry && entry.recognized) {
        st.entryDone = true
        st.pred.clear(); st.pieces = []
        for (const [k,c] of st.chestSeen) if (c.pred) st.chestSeen.delete(k)
        rememberStarts(bot, st, [entry.recognized])
        st.entryRoute = { ok: false, start: entry.recognized, why: entry.why }
        st.sealedDone = false
      } else if (entry.ok && entry.start) {
        st.entryDone = true
        st.pred.clear(); st.pieces = []
        for (const [k,c] of st.chestSeen) if (c.pred) st.chestSeen.delete(k)
        rememberStarts(bot, st, [entry.start])
        st.sealedDone = false
      } else if (entry.progress) return 'next'
      // ND_BASTION_ENTRY_ON=1: вход по второму виду не вышел без продвижения («на открытом: ни вниз, ни в стену» — 6 вызовов 16.10,
      // ne01-s13 21.10: весь заход кончался за 0 с, граф уходил к эндерменам) — не конец захода, а дальше по шагам: закрытый
      // штрек к гипотезам, двор в золоте, вышка-обзор, точки обзора.
      else if (process.env.ND_BASTION_ENTRY_ON === '1') { st.entryDone = true; log('вход по второму виду не вышел — дальше другими шагами', { why: entry.why }) }
      else { bx.ret = report(bx, entry.why || 'housing: второго вида или закрытого пути к стене пока нет'); return 'stop' }
    }
  }
}

// Бартер между делом: слитков много и пиглины рядом — сделки идут, пока
// копаем (и разглядывающие золото не злятся от следующего блока).
async function stepBarterBetween (bx: BastionRun): Promise<Turn> {
  const { st } = bx
  if (!st.sealed || !st.sealedState) { if (await tryBarter(bx)) return 'next' }
}

// Золото набрано или его фаза кончилась — к торговцам (остывшие пиглины, бруты — цена хода, ближайший торговец).
async function stepGoldOver (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st, mode } = bx
  // S1f: >= — «фаза кончилась сейчас» (goldPhaseEnd = now) под пошаговой фермой не ждёт сдвига часов: с > цикл без единого await
  // на таймере крутился вечно (мир ждёт тело) — s1f-D1-1: «игровые часы стоят 90 с» после 16 точек обзора.
  const goldOver = mode === 'barter' || spare(bx) >= goldTarget(bx) || gameClock.now() >= bx.goldPhaseEnd
  if (goldOver) {
    if (mode === 'gold') return 'stop'
    if (!(await goldReady(bx))) { st.lastBarter = st.lastBarter || 'без золотой брони к торговцам не иду'; return 'stop' }
    // Злость пиглинов от сломанного золота — 600 тиков (30 с): торговать,
    // когда остынут, а до того сидеть там, где копал (они до нас не доходят).
    if (gameClock.now() - (st.lastBreak || 0) < 33000) { await sleep(2000); return 'next' }
    if (spare(bx) <= 0) return 'stop'
    if (await tryBarter(bx, true)) return 'next'
    // Брут в 16 — к торговцам не идти: выход из ямы под его удары (S1d s1d-F21-1: «бартер: рядом брут в 10 — отойти», ход к пиглинам
    // через двор — 2 удара, смерть). Заложиться на месте и кончить заход.
    // Пиглинов в 16 не видно — к ближайшему известному (до 48 блоков).
    const tr = nearestTrader(bot, 48)
    const brutesNear = mobs(bot, 'piglin_brute', 48)
    const bm: typeof import('.././brute-memory') = require('.././brute-memory')
    const memBruteAtTrader = !!tr && bm.enabled() && bm.riskNear(bot, tr.e.position).count > 0
    if (brutesNear.length || memBruteAtTrader) {
      const reach = reachSet(bot)
      const A: typeof import('.././assess') = require('.././assess')
      const g = A.gearOf([5, 6, 7, 8].map(i => bot.inventory.slots[i]))
      const wr = bruteWalkRisk(brutesNear, { threatens: b => threatens(bot, b, reach), nearTrader: b => !!tr && b.position.distanceTo(tr.e.position) < 14,
        hit: A.afterArmor(13, g.armor, g.tough), hp: bot.health ?? 20 })
      if (!wr.go || memBruteAtTrader) {
        log('бартер: к торговцам — брут', { ...wr, brutes: brutesNear.length, memBruteAtTrader })
        await hunker(session, ctl, st, 'брут рядом — к торговцам не иду').catch(() => null)
        st.lastBarter = 'брут рядом'
        return 'stop'
      }
    }
    if (!tr || bx.barterWalks >= 8) { st.lastBarter = st.lastBarter || 'пиглинов рядом нет'; return 'stop' }
    bx.barterWalks++
    const pg: any = tr.e
    await walkUnlessBrute(session, ctl, new goals.GoalNear(pg.position.x, pg.position.y, pg.position.z, 3), 15000, { dig: !tr.walk })
    bx.barterNext = 0
    return 'next'
  }
}

// Закрытый штрек (sealed): вышка-обзор → золото по шаблону сквозь твёрдое.
async function stepSealed (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st, mode, deadline } = bx
  if (st.sealed && mode !== 'barter' && !st.sealedDone) {
    survey(bot, st, 56)
    const blind = (require('.././nether-cover') as typeof import('.././nether-cover')).blind()
    // W40 (w39-l25-ne-run slot-3 seq 31/56: restoreMemo загружал st.pred без wall/hyp → HF.focus=null → sgTargets выходил на тике 0 с blocks:0!):
    // при HF.on() и пустом фокусе всегда сначала восстанавливаем гипотезы из памяти бота (rememberStarts), а если фокуса всё ещё нет — сканируем predictGoldAsync.
    if (blind && HF.on() && !HF.focus(st)) rememberStarts(bot, st, [])
    if (blind && ((!st.pred.size && !st.chestSeen.size) || (HF.on() && !HF.focus(st) && !st.gold.size))) {
      const pg = await predictGoldAsync(bot, 56, ctl)
      rememberStarts(bot, st, pg.start?.all)
      if (!HF.on()) for (const g of pg.gold) { const k = keyOf(g.pos); if (!st.pred.has(k)) st.pred.set(k, { pos: g.pos, piece: g.piece, rank: g.rank, wall: g.wall }) }
    }
    // W35 (w34-l3-fullrun slot-4@73m, slot-2@101m): при st.chestsOnly (нет iron_pickaxe) и уже узнанных кусках шаблона
    // (st.pieces, напр. units score:17) — добавить сундуки этих кусков в st.chestSeen, чтобы штрек шёл лутать железо/золото
    // из сундуков бастиона вместо мгновенного выхода с chests:0 и need:iron_pickaxe!
    if (st.chestsOnly && st.lootChests && !([...st.chestSeen.keys()].some(k => !st.looted.has(k))) && Array.isArray(st.pieces) && st.pieces.length) {
      const bp: typeof import('.././bastion-pieces') = require('.././bastion-pieces')
      const lib = bp.lib()
      for (const c of st.pieces) {
        const P = lib[c.piece]
        for (const [cx, cy, cz] of (P?.chests || [])) {
          const v = bp.toWorld(c, cx, cy, cz)
          const k = keyOf(v)
          if (!st.chestSeen.has(k) && !st.looted.has(k)) st.chestSeen.set(k, { pos: v, seen: gameClock.now(), pred: true, wall: c, hyp: c.hyp })
        }
      }
    }
    const chestsLeft = st.lootChests && [...st.chestSeen.keys()].some(k => !st.looted.has(k))
    const goldLeft = !st.chestsOnly && (st.pred.size > 0 || st.gold.size > 0)
    // ND_BASTION_BLIND_TOWER (W30: вкл. по умолчанию до 1 вышки, =0 — выкл.): вслепую в золоте без видимого брута в 20 бл.
    // одна короткая вышка-обзор показывает 100+ кирпичей/базальт/золото бастиона (убирает «бастион не узнан» в s2/s4).
    const blindTower = blind && process.env.ND_BASTION_BLIND_TOWER !== '0' && st.towered < 1 && goldWorn(bot) && !mobs(bot, 'piglin_brute', 20).some(e => seesMob(bot, e))
    if ((!blind || (blindTower && bot.entity.position.y < 72)) && !goldLeft && !chestsLeft && st.towered < 3 &&
        (!st.lastTower || st.lastTower.distanceTo(bot.entity.position) >= 4)) {
      st.towered++
      await towerScan(session, ctl, st)
      st.lastTower = bot.entity.position.clone()
      return 'next'
    }
    if (st.chestsOnly && chestsLeft) {
      await sealedGold(session, ctl, st, Math.max(gameClock.now() + 60000, deadline - 300000))
      await goldReady(bx)
      const made = await makeIronPick(session, ctl)
      log('железная кирка из сундуков', { made, ingots: countOf(bot, 'iron_ingot'), raw: countOf(bot, 'raw_iron'), nuggets: countOf(bot, 'iron_nugget'), blocks: countOf(bot, 'iron_block') })
      if (made) { st.chestsOnly = false; return 'next' }
      // W73 (w72-l3 s1@35м, s2@70м): если штрек за сундуками прервался из-за нехватки каменных кирок при 0 открытых сундуков,
      // возвращаем supplyNeeded без st.ironNeed=true, чтобы кампания скрафтила каменные кирки на месте и дошла до сундуков.
      const openedChests = Array.isArray(st.chests) ? st.chests.filter((c: any) => c && !c.error && !c.stopped).length : 0
      if (st.supplyNeeded && openedChests === 0) {
        log('сундуки бастиона: кончились каменные кирки до открытия сундуков — пополнение кирок без отказа от бастиона', { openedChests, probes: st.probes || 0 })
        return 'stop'
      }
      if (openedChests === 0 && !ctl.aborted && (st.probes || 0) < 2 && gameClock.now() < deadline - 90000 && bx.center) {
        const probeRes = await sealedSurvey(bx)
        if (probeRes === 'next' || probeRes === 'stop') return probeRes
      }
      st.chestsOnly = false
      st.ironNeed = true
      return 'stop'
    }
    // Сундуки, увиденные с вышки (survey), — тоже цели закрытого штрека: в сундуках бастиона золото и золотая броня
    // (loot_table chests/bastion_other: ботинки ×2, шлем, нагрудник, поножи, блок и слитки — 9 из 20 на бросок, бросков 2).
    // Вслепую стены по шаблону часто не узнаются (b2-6-1 14.10), а сундук двора виден — без него заход кончался пустым.
    if (goldLeft || chestsLeft) {
      const beforeMining = miningSnapshot(bx)
      await sealedGold(session, ctl, st, mode === 'gold' ? deadline : Math.max(gameClock.now() + 60000, deadline - 240000))
      await goldReady(bx)
      // Золото карты осталось — ходом по сетке к каждому (ND_GOLD_ROUTE=1).
      if (!(require('.././nether-cover') as typeof import('.././nether-cover')).blind() && process.env.ND_GOLD_ROUTE === '1' && st.pred.size && !ctl.aborted) st.routeGold = await routeGold(session, ctl, st, mode === 'gold' ? deadline : Math.max(gameClock.now() + 60000, deadline - 200000))
      bx.minedSinceRetry = miningCycle.miningProgress(beforeMining, miningSnapshot(bx))
      // ND_BASTION_HYP_FOCUS: штрек встал (стопы, кирки), а гнездо золота гипотезы в 16 бл. — ещё заход штрека (до 3 за вызов),
      // а не конец фазы золота и бартер с первыми блоками.
      // W47: если в сумке уже >= 36 слитков и кирок <= 28 взмахов (st.sealedDone уже выставлен), не тратим остаток кирки на повторный заход — выходим в бартер!
      const TN2: typeof import('.././tunnel') = require('.././tunnel')
      const pickReserveLow = (countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block')) >= 36 &&
        ((TN2.lowUses?.(bot) || 0) + (TN2.highPickUses?.(bot) || 0)) <= 28
      // W59 (w58-l2-bastion s2@13..25м): если sealedGold уже выставил st.supplyNeeded (каменные кирки кончились, железная в резерве),
      // сразу выходим из фазы золота, а не гоняем 3 повторных захода и слепые зонды до 12-минутного TIMEOUT!
      if (st.supplyNeeded) {
        ;(bx as any).sealedTried = true
        st.sealedDone = true
        return 'stop'
      }
      if (!st.sealedDone && !pickReserveLow && HF.on() && !ctl.aborted && HF.clusterLeft(bot, st, 16) > 0 && (st.reentered = (st.reentered || 0) + 1) <= 3) {
        if (st.sealedState) st.sealedState.fails = []
        log('штрек: гнездо золота рядом — ещё заход', { left: HF.clusterLeft(bot, st, 16), n: st.reentered, mined: bx.minedSinceRetry })
        return 'next'
      }
      // W17-1b + W28 (w27-l25-ne-run s1: 0 золота с 1 гипотезой и probes:0 → «золота на торг мало (2 сл.)»):
      // вслепую (RSG) если sealedGold не добыл ни одного блока и ни одного сундука, сделать зонд штреком к центру
      // для реального обзора золота/сундуков (даже при 1 гипотезе), прежде чем закрывать фазу золота.
      if (blind && bx.center && !ctl.aborted && !bx.minedSinceRetry && st.blocks === 0 && (!st.chests || !st.chests.length) &&
          (st.probes || 0) < 2 && gameClock.now() < deadline - 60000) {
        log('штрек: 0 добычи по гипотезам — делаю зонд обзора бастиона', { probes: st.probes || 0, pred: st.pred.size, hyps: st.hypotheses?.length || 0 })
        const probeRes = await sealedSurvey(bx)
        if (probeRes === 'next' || probeRes === 'stop') return probeRes
      }
      // W41 + W44 (w43-l2-bastion s4@3м): если 1-я гипотеза опровергнута (st.pred.size === 0, blocks === 0),
      // добираем зонды 3..4 (F3-пирог chest + спуск на этажи y=46) и не глотаем 'stop' из sealedSurvey.
      const hasChestLoot = Array.isArray(st.chests) && st.chests.some((c: any) => c && Object.values(c.took || {}).some((n: any) => Number(n) > 0))
      if (blind && bx.center && !ctl.aborted && !bx.minedSinceRetry && st.blocks === 0 && !hasChestLoot &&
          !st.pred.size && !st.gold.size && (st.probes || 0) < 4 && gameClock.now() < deadline - 60000) {
        const probeRes = await sealedSurvey(bx)
        if (probeRes === 'next' || probeRes === 'stop') return probeRes
      }
      ;(bx as any).sealedTried = true
      st.sealedDone = true
      bx.goldPhaseEnd = gameClock.now()
      return 'next'
    }
    // W149-P2: «копать по шаблону зол.ячейки, а не горизонтальные зонды». Если бастион узнан кусками
    // (st.pieces), но pred пуст (фокус стёр цели без стены / goldEvidence неclaimed), севаем зол.ячейки
    // шаблона (bastion-pieces.goldDigest по jar 1.21.11) в pred — штрек/stepPredicted копат известное золото
    // в ячейках структуры, а не слепые горизонтальные зонды в центр (W149 r3/s1: зонды «по шаблону ничего не дал»).
    if (blind && st.pred.size === 0 && st.gold.size === 0 && Array.isArray(st.pieces) && st.pieces.length && !st.tplSeeded) {
      st.tplSeeded = true
      const bp: typeof import('.././bastion-pieces') = require('.././bastion-pieces')
      const refuted = HF.refutedOf(bot)
      const cells = bp.goldDigest(st.pieces.filter((c: any) => !refuted.pieces.has(HF.pieceKey(c))))
      let n = 0
      for (const { pos, piece, wall } of cells) {
        const k = keyOf(pos)
        if (!st.pred.has(k) && !st.gold.has(k)) { st.pred.set(k, { pos, piece, rank: (wall && wall.slot != null ? 100 + wall.slot : 1), wall }); n++ }
      }
      if (n) { log('бастион: зол.ячейки шаблона → pred (копать по шаблону, не зонды)', { pieces: st.pieces.length, pred: st.pred.size }); return 'next' }
    }
    return sealedSurvey(bx)
  }
}

// W36 (w35-l25-ne-run s2/s3/s4): честный пеленг F3-пирога по сундукам бастиона (range 64, без рентгена).
export function bastionChestPieAim (
  bot: any,
  me: { x: number, z: number },
  skipYaws: number[] = [],
  leg = 28
): { x: number, z: number, yaw: number, by: string } | null {
  try {
    const S: typeof import('.././perception/senses') = require('.././perception/senses')
    const arcs = S.pieArcs(bot, 'chest', { range: 64, fov: 30 }) || []
    const arc = arcs.find((a: any) => a && a.center !== null && !skipYaws.some(y => Math.abs(((a.center - y + 540) % 360) - 180) < 25))
    if (!arc) return null
    const v = S.vecOf(arc.center)
    return { x: Math.round(me.x + v.x * leg), z: Math.round(me.z + v.z * leg), yaw: arc.center, by: 'пирог:chest' }
  } catch {
    return null
  }
}

// W21: вычисление цели зонда вглубь бастиона — не останавливаться на ближайшем внешнем кирпиче (2–5 бл. от тела,
// как в w20-l2-bastion s2/s3/s4 на treasure), а пробивать стену на 26 бл. вглубь двора (зонд 1) и фланги ±55°/+110° (зонды 2..4).
export function probeTarget (
  me: { x: number, z: number },
  center: { x: number, z: number },
  bricks: Map<any, { x: number, z: number }> | Iterable<{ x: number, z: number }> | null | undefined,
  probeNum: number
): { x: number, z: number } {
  const list = bricks ? (bricks instanceof Map ? [...bricks.values()] : [...bricks]) : []
  let dx = 0, dz = 0
  if (list.length) {
    let sx = 0, sz = 0
    for (const b of list) { sx += b.x; sz += b.z }
    dx = sx / list.length - me.x
    dz = sz / list.length - me.z
  }
  if (Math.hypot(dx, dz) < 1.5 && center) {
    dx = center.x - me.x
    dz = center.z - me.z
  }
  const len = Math.hypot(dx, dz)
  const ux = len >= 1.5 ? dx / len : 1
  const uz = len >= 1.5 ? dz / len : 0
  const deg = probeNum <= 1 ? 0 : probeNum === 2 ? 55 : probeNum === 3 ? -55 : 110
  const rad = (deg * Math.PI) / 180
  const rx = ux * Math.cos(rad) - uz * Math.sin(rad)
  const rz = ux * Math.sin(rad) + uz * Math.cos(rad)
  const centerDist = center ? Math.hypot(center.x - me.x, center.z - me.z) : 0
  const dist = probeNum <= 1 ? Math.max(26, Math.min(36, centerDist + 22)) : 24
  return { x: Math.round(me.x + rx * dist), z: Math.round(me.z + rz * dist) }
}

// Закрытый штрек без целей: обзор с золотом на теле по видимому полу, вслепую — штреком к центру; нет — бастион не узнан.
async function sealedSurvey (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st, deadline, center, points } = bx
  // shortcut: три перехода только по видимому полу; если не хватит, добавить поиск по пеленгам.
  // Вслепую — и с золотом не ходить по бастиону открыто: бруты бьют при любом золоте (g4-9-1: обзор по двору на ботинках —
  // брут, смерть на 3-й мин); обзор — зондом закрытого штрека ниже.
  if (bx.vantage < 3 && !(require('.././nether-cover') as typeof import('.././nether-cover')).blind() && goldWorn(bot)) {
    const eyes: typeof import('.././perception/eyes') = require('.././perception/eyes')
    const view = { blockAt: pos => eyes.seesNow(bot, pos) ? bot.blockAt(pos) : null }
    const me = bot.entity.position.clone()
    st.been.push(me)
    const aims = points.map(q => new Vec3(q.x, q.y, q.z)).filter(q => !st.been.some(v => v.distanceTo(q) < 4))
    if (!aims.length) aims.push(new Vec3(center.x, center.y, center.z))
    const A: typeof import('.././assess') = require('.././assess')
    const gear = A.gearOf([5, 6, 7, 8].map(i => bot.inventory.slots[i]))
    const brutes = mobs(bot, 'piglin_brute', 40).filter(e => seesMob(bot, e))
    const score = n => Math.min(...aims.map(q => q.distanceTo(n.pos))) + n.d * 0.3
    const next = (require('.././walkable') as typeof import('.././walkable')).walkable(view, me, { radius: 20, maxNodes: 3000 })
      .filter(n => !st.visited.has(keyOf(n.pos)) && !st.been.some(v => v.distanceTo(n.pos) < 4))
      .filter(n => bruteWalkRisk(brutes, { threatens: () => false, nearTrader: e => e.position.distanceTo(n.pos) < 10,
        hit: A.afterArmor(13, gear.armor, gear.tough), hp: bot.health ?? 20 }).go)
      .sort((a, b) => score(a) - score(b))[0]
    if (next) {
      st.visited.add(keyOf(next.pos))
      bx.vantage++
      const strict = bot._ndLavaStrict
      bot._ndLavaStrict = true
      let w
      try {
        w = await walkUnlessBrute(session, ctl, new goals.GoalBlock(next.pos.x, next.pos.y, next.pos.z),
          Math.min(20000, deadline - gameClock.now() - 12000), { dig: false })
      } finally { bot._ndLavaStrict = strict }
      if (!ctl.aborted && session.bot === bot) survey(bot, st, 56)
      log('закрытый заход: обзор', { to: xyz(next.pos), ok: w && w.ok, moved: me.distanceTo(bot.entity.position),
        gold: st.gold.size, chests: st.chestSeen.size })
      return 'next'
    }
  }
  // Вслепую без золотой вещи — к центру бастиона закрытым штреком (nether-cover), устья — окна обзора (survey): вскрытый двор
  // показывает золото и сундуки, дальше — к ним (sealedGold). golden-v1 g1-5-1: бастион в 15 бл., «не узнан» за 2 с, брошен.
  // W21 (w20-l2-bastion s2/s3/s4 — все treasure «не узнан»): fortress записывает в center ближайший внешний кирпич в 2–5 бл.,
  // поэтому closedBore({x: center.x, z: center.z}) упирался во внешнюю стену treasure и никогда не пробивал её внутрь двора!
  // Проецируем цель зонда на 24–28 бл. ВГЛУБЬ массива кирпичей (probe 1 — прямо через стену, probe 2..4 — фланги ±55°/+110°).
  const NC: typeof import('.././nether-cover') = require('.././nether-cover')
  const centerDist0 = center ? Math.hypot(center.x - bot.entity.position.x, center.z - bot.entity.position.z) : 999
  // W158 + W160 + W196 (w195-l25 s2@33.8..34.9, s4@41.7): на входе (probes === 0) принимаем бастион до 42 бл.
  // (раньше жёсткий порог >32 бл. за 4с отбрасывал бастион как «не узнан» без единого зонда!);
  // уже начатый внутри зонд не обрываем (w159-l25 s4@19м) — следующий зонд направляем обратно к center.
  if (NC.blind() && center && (st.probes || 0) === 0 && centerDist0 > 42 && !st.bricks.size && !st.gold.size && !st.pred.size) {
    log('бастион: слишком далеко для зонда (>42 бл.) — подход выполняет stages/nether', { dist: Math.round(centerDist0) })
    st.sealedDone = true
    st.notRecognized = true
    return 'stop'
  }
  // W36 + W196: если тело уже у/внутри чернитных стен бастиона (st.bricks.size > 0 или <= 44 бл.),
  // даём до 6 закрытых зондов (включая честный пеленг F3-пирога chest и спуск на этажи y=44..56), чтобы найти видимые
  // gold_block / chest даже без совпадения шаблона pieces!
  const maxProbes = (st.bricks.size > 0 || centerDist0 <= 44) ? 6 : 3
  if (NC.blind() && (st.probes || 0) < maxProbes && gameClock.now() < deadline - 30000) {
    // W22 (w21-l2-bastion s3/s4): докрафтить каменные кирки из blackstone/cobblestone перед зондом;
    // если каменных нет и у единственной железной осталось <= 40 взмахов — не тратить её на слепой зонд, беречь под золото!
    const TN: typeof import('.././tunnel') = require('.././tunnel')
    if (TN.lowPicks(bot) === 0) { try { await TN.restockPicks(session, ctl, 2) } catch {} }
    if (TN.lowPicks(bot) === 0 && TN.highPickUses(bot) <= 40) {
      st.supplyNeeded = true
      log('бастион: слепой зонд отменён — берегу резерв железной кирки под золото', { highUses: TN.highPickUses(bot) })
      st.sealedDone = true
      return 'stop'
    }
    // W43 + W161: перед отменой обзора при lowUses < 40 сначала пробуем докрафтить каменную кирку из чернита в рюкзаке.
    if ((st.surveyDug || 0) >= 90 && TN.lowUses(bot) < 40 && !st.gold.size && !st.pred.size) {
      if (TN.pickBudget?.(bot, session.mcData)?.craftable > 0 && typeof TN.restockPicks === 'function') {
        try { await TN.restockPicks(session, ctl, 2) } catch {}
      }
      if (TN.lowUses(bot) < 40) {
        log('бастион: бюджет слепого обзора исчерпан (90 копок) — берегу кирки под добычу и торг', { surveyDug: st.surveyDug, probes: st.probes || 0, lowUses: TN.lowUses(bot) })
        st.sealedDone = true
        st.notRecognized = true
        return 'stop'
      }
    }
    // W17C-5: перед зондом к центру бастиона — проверить видимого брута, и рвать зонд на устье с брутом в ≤14 бл.
    if (await bruteDefense(session, ctl, st)) return 'next'
    st.probes = (st.probes || 0) + 1
    // W161 (w160-l3 s2@y=33): на уровне моря лавы/пола бастиона (y<=36) без подъёма зонд копает под полом бастиона;
    // на зонде >=2 без целей делаем безопасный закрытый подъём на 8 бл. вверх к комнатам/сундукам (y=41..46).
    const centerDistPre = center ? Math.hypot(center.x - bot.entity.position.x, center.z - bot.entity.position.z) : 0
    if (bot.entity.position.y <= 36 && st.probes >= 2 && !(st.lowAscended) && (st.bricks.size > 0 || centerDistPre <= 36) &&
        !st.gold.size && !st.pred.size && !ctl.aborted && mobs(bot, 'piglin_brute', 14).length === 0 &&
        gameClock.now() < deadline - 30000) {
      st.lowAscended = true
      try {
        const buildMod: any = require('.././build')
        if (typeof buildMod.digUp === 'function') {
          const y0 = bot.entity.position.y
          const upRes = await buildMod.digUp(session, ctl, { blocks: 8, mcData: session.mcData }).catch(() => ({ dug: 0 }))
          const rose = Math.max(0, bot.entity.position.y - y0)
          log('бастион: подъём из нижнего уровня (y<=36) к этажам бастиона', { fromY: Math.round(y0), toY: Math.round(bot.entity.position.y), rose: Math.round(rose), dug: upRes?.dug || 0 })
          if (rose >= 3) { survey(bot, st, 56); st.probes = Math.max(0, st.probes - 1); return 'next' }
        }
      } catch {}
    }
    // W149-P1 + W196: pie-детект сундуков (F3-пирог «рядом сундуки») с probes>=1 при <= 44 бл. и кирке в руках.
    const pieCenterDist = center ? Math.hypot(center.x - bot.entity.position.x, center.z - bot.entity.position.z) : 999
    const hasPick = ((bot.inventory && bot.inventory.items && bot.inventory.items()) || []).some((i: any) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name))
    const pieAim = (st.probes >= 1 && pieCenterDist <= 44 && hasPick) ? bastionChestPieAim(bot, bot.entity.position, st.pieYaws || [], 28) : null
    // W161 (w160-l3 s4): НЕ баним pieAim.yaw до выполнения зонда — иначе после короткого зонда в 12 шагов
    // следующий зонд отворачивает ОТ сундука! Фиксируем yaw в st.pieYaws после зонда (при застревании или >=2 проходах).
    // W160 (w159-l25 s4@19м): если предыдущий зонд увёл тело >24 бл. от центра, следующий зонд возвращаем к центру бастиона.
    const aim = (st.probes >= 2 && center && pieCenterDist > 24 && !st.bricks.size)
      ? probeTarget(bot.entity.position, center, null, 1)
      : (pieAim || probeTarget(bot.entity.position, center, st.bricks, st.probes))
    const targets = () => st.gold.size + [...st.chestSeen.keys()].filter(k => !st.looted.has(k)).length
    // W29 + W33 + W35 + W36 + W45 (w44-l2-bastion s3@y65, s4@y54 Treasure: золото на y=33..45 не было видно с y=54!):
    // с зонда >= 2 при y > 44 спускаемся до y=40 и даём запас шагов floorDescend + 8, чтобы пробить стену в ядро Treasure.
    const centerDist = center ? Math.hypot(center.x - bot.entity.position.x, center.z - bot.entity.position.z) : 0
    const probeDescend = bot.entity.position.y > 58 ? Math.min(10, Math.floor(bot.entity.position.y - 52)) : 0
    const effectiveDescend = centerDist <= 18 ? probeDescend : 0
    const roofDescend = bot.entity.position.y >= 70 && centerDist <= 24 ? Math.min(20, Math.floor(bot.entity.position.y - 50)) : effectiveDescend
    const floorDescend = roofDescend > 0 ? roofDescend : (st.probes >= 3 && bot.entity.position.y > 54 && (st.bricks.size > 0 || centerDist <= 36) ? Math.min(16, Math.floor(bot.entity.position.y - 46)) : 0)
    // W45 + W46 (w45-l2-bastion s4@4.9м: minY=34 привёл на y=33 в лавовый бассейн Treasure; w45-l25-ne-run s2: 50м на потолке y=90):
    // 1) безопасный пол спуска — minY=38 (цель y=42, над лавовым бассейном y=31..32);
    // 2) с потолка y>=72 в пределах 40 бл. спускаемся уже с 1-го зонда до 24 блоков, не копая горизонтально на y=90!
    const highCeilingDescend = bot.entity.position.y >= 72 && centerDist <= 40 ? Math.min(24, Math.floor(bot.entity.position.y - 42)) : 0
    // W49 (w48-l25-ne-run s3: 36 мин на y=68..70 над бастионом (-75,71,10), т.к. highCeilingDescend требовал y>=72!):
    // спускаемся до y=42 уже с y>=62 в пределах 40 бл. от бастиона.
    const midCeilingDescend = highCeilingDescend > 0 ? highCeilingDescend : (bot.entity.position.y >= 62 && centerDist <= 40 ? Math.min(20, Math.floor(bot.entity.position.y - 42)) : 0)
    // W148-P3 + W161: на y<=48 не стаскивать зонд 2 вниз к y=41 (w160-l3 s4@y=48) — сначала даём зондам 1..3 пройти по уровню/пирогу, спуск на зонде >=4.
    const treasureDescend = bot.entity.position.y <= 48 && (st.bricks.size > 0 || centerDist <= 36) &&
      st.probes >= 4 && !targets() && !st.pred.size
      ? Math.min(10, Math.max(2, Math.floor(bot.entity.position.y - 38)))
      : 0
    const deepFloorDescend = highCeilingDescend > 0
      ? highCeilingDescend
      : midCeilingDescend > 0
        ? midCeilingDescend
        : floorDescend > 0
          ? Math.max(floorDescend, Math.min(16, Math.floor(bot.entity.position.y - 42)))
          : treasureDescend > 0
            ? treasureDescend
            : (st.probes >= 3 && bot.entity.position.y > 50 && (st.bricks.size > 0 || centerDist <= 36) ? Math.min(16, Math.floor(bot.entity.position.y - 42)) : 0)
    const probeSteps = Math.min(36, Math.max(st.probes <= 1 ? 22 : 16, Math.ceil(centerDist) + 10))
    const cappedProbeSteps = pieAim ? Math.min(24, probeSteps) : Math.min(probeSteps, st.probes <= 1 ? 16 : 12)
    const effectiveProbeSteps = deepFloorDescend > 0 ? Math.max(cappedProbeSteps, Math.min(24, deepFloorDescend + 8)) : cappedProbeSteps
    // W50 (treasure 0/30: на y=62..71 на 1-м зонде не тратить все шаги на вертикальный спуск до y=42 мимо базальтовых
    // колонн mid_wall на y=53..85 — спускаемся до 10 бл. и оставляем >=14 горизонтальных шагов вглубь стены бастиона!):
    const probeDescendNow = st.probes <= 1 && bot.entity.position.y < 72 && deepFloorDescend > 0 ? Math.min(10, deepFloorDescend) : deepFloorDescend
    // W60 + W61 (w59/w60-l2-bastion s2@(9,69,91): на y=64..78 1-й зонд копал ВНИЗ до y=56..61, сжигая кирки до подъёма на y=86!):
    // на y=64..78 (уже на уровне валов бастиона) 1-й зонд сначала идёт горизонтально в стену без спуска вниз.
    const effectiveDescendNow = st.probes <= 1 && bot.entity.position.y >= 72 && bot.entity.position.y <= 78 ? 0 : probeDescendNow
    // W130/s5: после закрытия последнего проёма негде поставить верстак.
    // До зонда оценим два блока на шаг и тот же запас на выход и бартер, что в sgGuard.
    const uses = TN.lowUses(bot)
    if (uses > 0 && uses < 2 * effectiveProbeSteps + 28 && TN.pickBudget(bot, session.mcData).craftable > 0) {
      const made = await TN.restockPicks(session, ctl, 1, {
        onCraftError: (item, why) => log('бастион: не пополнил кирку перед зондом', { item, why, uses })
      })
      if (made) log('бастион: запас кирок перед зондом', { uses, made, left: TN.lowUses(bot) })
      if (ctl.aborted) return 'stop'
    }
    // W207 (w206-l25 s2@21..41м: 18 мин на одной клетке (13,63,62) с «устье в пещеру»):
    // после первого нулевого зонда режем бюджет каждого повторного зонда до 30 с (вместо 50 с).
    const probeMs = (st.zeroProbes || 0) >= 1 ? 30000 : 50000
    let r: any = await NC.closedBore(session, ctl, { x: aim.x, z: aim.z }, {
      approachWall: true,
      deadline: Math.min(deadline - 20000, gameClock.now() + probeMs), maxSteps: effectiveProbeSteps,
      minY: deepFloorDescend > 0 ? 38 : 36,
      ...(effectiveDescendNow > 0 ? { descendFirst: effectiveDescendNow } : {}),
      ...(st.probes <= 1 && bot.entity.position.y >= 64 && bot.entity.position.y <= 78 ? { descendFirst: 0 } : {}),
      onOpen: async () => {
        if (mobs(bot, 'piglin_brute', 14).some(e => seesMob(bot, e))) return { seen: 0, brute: true }
        survey(bot, st, 56); const pg = await predictGoldAsync(bot, 56, ctl); rememberStarts(bot, st, pg.start?.all); return { seen: targets() + st.pred.size }
      }, stop: v => !!(v && (v.seen > 0 || v.brute))
    })
    st.surveyDug = (st.surveyDug || 0) + (r?.dug || 0)
    if (pieAim && aim === pieAim) {
      const bucket = Math.round(((pieAim.yaw % 360) + 360) % 360 / 25)
      st.pieYawRuns = st.pieYawRuns || {}
      st.pieYawRuns[bucket] = (st.pieYawRuns[bucket] || 0) + 1
      if ((r?.moved || 0) < 4 || r?.danger || st.pieYawRuns[bucket] >= 2) {
        ;(st.pieYaws ||= []).push(pieAim.yaw)
      }
    }
    if (st.supplyNeeded) return 'stop'
    // W30 (w29-l25-ne-run s2: на Y=81 digDownInPlace встал на lavaBelow/под полом air с down=0, moved=0 → «не узнан»)
    // + W207 (w206-l25 s2@21..41м): если проход упёрся в открытое «устье в пещеру» без единого шага (moved=0, down=0),
    // НЕ сжигаем ещё 2× closedBore (40с + 35с) с той же клетки устья!
    const mouthStuck = !r.moved && !r.down && /устье в пещеру|проёмов/.test(String(r.why || ''))
    if (probeDescend > 0 && !r.moved && !r.down && !r.danger && !ctl.aborted && !targets() && !st.pred.size && !mouthStuck && gameClock.now() < deadline - 25000) {
      r = await NC.closedBore(session, ctl, { x: aim.x, z: aim.z }, {
        approachWall: true,
        deadline: Math.min(deadline - 20000, gameClock.now() + 40000), maxSteps: 12, minY: 38,
        onOpen: async () => {
          if (mobs(bot, 'piglin_brute', 14).some(e => seesMob(bot, e))) return { seen: 0, brute: true }
          survey(bot, st, 56); const pg = await predictGoldAsync(bot, 56, ctl); rememberStarts(bot, st, pg.start?.all); return { seen: targets() + st.pred.size }
        }, stop: v => !!(v && (v.seen > 0 || v.brute))
      })
      st.surveyDug = (st.surveyDug || 0) + (r?.dug || 0)
      if (st.supplyNeeded) return 'stop'
    }
    // W49 (w48-l25-ne-run s3@y68..70): если спуск на y>=62 не прошёл прямо к aim (down===0), пробуем спуск в перпендикулярную сторону.
    if (deepFloorDescend > 0 && !r.down && !r.danger && !ctl.aborted && !targets() && !st.pred.size && bot.entity.position.y >= 62 && !mouthStuck && !r.shelfSteps && gameClock.now() < deadline - 25000) {
      const dxA = aim.x - bot.entity.position.x, dzA = aim.z - bot.entity.position.z
      const perpAim = { x: Math.round(bot.entity.position.x - dzA), z: Math.round(bot.entity.position.z + dxA) }
      const rPerp: any = await NC.closedBore(session, ctl, perpAim, {
        deadline: Math.min(deadline - 20000, gameClock.now() + 35000), maxSteps: 16, minY: 38, descendFirst: Math.min(16, deepFloorDescend),
        onOpen: async () => {
          if (mobs(bot, 'piglin_brute', 14).some(e => seesMob(bot, e))) return { seen: 0, brute: true }
          survey(bot, st, 56); const pg = await predictGoldAsync(bot, 56, ctl); rememberStarts(bot, st, pg.start?.all); return { seen: targets() + st.pred.size }
        }, stop: v => !!(v && (v.seen > 0 || v.brute))
      })
      st.surveyDug = (st.surveyDug || 0) + (rPerp?.dug || 0)
      if (st.supplyNeeded) return 'stop'
      if ((rPerp?.down || 0) > 0 || (rPerp?.moved || 0) > (r?.moved || 0)) r = rPerp
    }
    survey(bot, st, 56)
    log('бастион: штреком к центру', { n: st.probes, aim: `${aim.x},${aim.z}`, ok: r.ok, moved: r.moved, down: r.down, mouths: r.mouths, corridor: r.corridor, gold: st.gold.size, chests: st.chestSeen.size, pred: st.pred.size, why: r.why, at: r.at })
    // W203 (w202-l25 s2@9..36м: 3× по 450–695с на одной клетке (10,62,61) с moved=0, down=0 → сжёг 30 мин и все кирки!):
    // считаем подряд нулевые зонды (0 сдвига, 0 спуска, 0 целей); после 3 нулевых подряд (сохраняя пробу 3-го угла W160/W170)
    // выходим сразу вместо ещё 3 пустых зондов × 115с!
    const probeProgressed = (r?.moved || 0) > 0 || (r?.down || 0) > 0 || targets() > 0 || st.pred.size > 0
    st.zeroProbes = probeProgressed ? 0 : (st.zeroProbes || 0) + 1
    // W34 + W158 + W196: открытый подход к стене ТОЛЬКО в золотой броне и без видимого брута/хоглина (внутри <= 42 бл.).
    if (!r.moved && !r.down && !r.danger && !ctl.aborted && !targets() && !st.pred.size &&
        /на открытом: ни вниз/.test(String(r.why || '')) && center && centerDist > 16 && !st.openApproachTried &&
        centerDist <= 42 && goldWorn(bot) && !mobs(bot, 'piglin_brute', 20).some(e => seesMob(bot, e)) &&
        !mobs(bot, 'hoglin', 16).some(e => seesMob(bot, e)) && gameClock.now() < deadline - 25000) {
      st.openApproachTried = true
      const beforeOpen = bot.entity.position.clone()
      const strict = bot._ndLavaStrict
      bot._ndLavaStrict = true
      let wOpen: any = null
      try {
        wOpen = await walkUnlessBrute(session, ctl, new goals.GoalNear(center.x, center.y, center.z, 12),
          Math.min(25000, deadline - gameClock.now() - 20000), { dig: false })
      } finally { bot._ndLavaStrict = strict }
      if (!ctl.aborted && session.bot === bot) survey(bot, st, 56)
      const movedOpen = beforeOpen.distanceTo(bot.entity.position)
      log('бастион: открытый подход к стене (штрек на открытом не пошёл)', { ok: !!(wOpen && wOpen.ok), moved: Math.round(movedOpen * 10) / 10, gold: st.gold.size, chests: st.chestSeen.size })
      if (movedOpen >= 4 || targets() || st.pred.size) {
        st.zeroProbes = 0
        st.probes = Math.max(0, (st.probes || 1) - 1)
        return 'next'
      }
    }
    if ((st.zeroProbes || 0) >= 3 && !targets() && !st.pred.size) {
      log('бастион: 3 зонда подряд без сдвига и целей — завершаю слепой обзор раньше, чтобы не сжигать кирки на одной клетке', { probes: st.probes, zeroProbes: st.zeroProbes, centerDist: Math.round(centerDist) })
      st.sealedDone = true
      st.notRecognized = true
      return 'stop'
    }
    // W47 + W158: сдвиг с уступа крыши вдоль стены — ТОЛЬКО в золотой броне и без видимого брута/хоглина.
    if (!r.moved && !r.down && !r.danger && !ctl.aborted && !targets() && !st.pred.size &&
        /на открытом: ни вниз/.test(String(r.why || '')) && center && centerDist <= 16 && !st.ledgeShiftTried &&
        goldWorn(bot) && !mobs(bot, 'piglin_brute', 20).some(e => seesMob(bot, e)) &&
        !mobs(bot, 'hoglin', 16).some(e => seesMob(bot, e)) && gameClock.now() < deadline - 25000) {
      st.ledgeShiftTried = true
      const beforeShift = bot.entity.position.clone()
      const strict2 = bot._ndLavaStrict
      bot._ndLavaStrict = true
      try {
        await walkUnlessBrute(session, ctl, new goals.GoalNear(aim.x, Math.max(44, Math.floor(beforeShift.y) - 8), aim.z, 6),
          Math.min(20000, deadline - gameClock.now() - 20000), { dig: false })
      } finally { bot._ndLavaStrict = strict2 }
      if (!ctl.aborted && session.bot === bot) survey(bot, st, 56)
      const movedShift = beforeShift.distanceTo(bot.entity.position)
      log('бастион: открытый сдвиг с уступа крыши к стене', { moved: Math.round(movedShift * 10) / 10, gold: st.gold.size, chests: st.chestSeen.size })
      if (movedShift >= 3 || targets() || st.pred.size) {
        st.probes = Math.max(0, (st.probes || 1) - 1)
        return 'next'
      }
    }
    if (r.moved || r.down || targets() || st.pred.size) return 'next'
    // W160 + W170 (w159-l25 s4@7м, w169-l25 s4@26..27м 4× «бастион не узнан» за 2с в 17 бл. от видимых кирпичей):
    // когда кирпичи бастиона уже видны (st.bricks.size > 0), не обрываться после 1-го зонда даже на «на открытом: ни вниз»,
    // пока не опробованы минимум 3 угла зонда (±55° в соседнюю стену); на голом открытом без кирпичей (W158-5) — стоп сразу.
    const openLedgeExhausted = /на открытом: ни вниз/.test(String(r.why || '')) &&
      (st.bricks.size === 0 || (st.probes || 0) >= 3)
    if ((st.probes || 0) < maxProbes && !ctl.aborted && !st.supplyNeeded && !r.danger &&
        !openLedgeExhausted && gameClock.now() < deadline - 30000) return 'next'
    // W18-2: в открытый двор (yardFallback) переходить ТОЛЬКО при реально видимых золотых блоках/сундуках (targets() > 0),
    // НИКОГДА по одному лишь st.bricks.size > 0 — иначе stepVantage уводит тело на 11 бл. вниз к бруту (w17c-l2-bastion s3).
    const brutesNear = mobs(bot, 'piglin_brute', 16).some(e => seesMob(bot, e))
    if (!st.yardFallback && goldWorn(bot) && !brutesNear && targets() > 0) {
      st.yardFallback = true
      st.sealed = false
      st.sealedDone = false
      log('бастион: зонд не узнал шаблон — проверяю видимое золото/сундуки в золотой броне', { gold: st.gold.size, chests: st.chestSeen.size, bricks: st.bricks.size })
      return 'next'
    }
  }
  st.sealedDone = true
  // W31 (w30-l25-ne-run s4: 4× «бастион не узнан» при chestsOnly=true и 0 iron_pickaxe, хотя золото по шаблону известно!):
  // если зашли без железной кирки (chestsOnly) и сундуки с железом не нашлись — просим iron_pickaxe (st.ironNeed=true),
  // а не затираем узнанный бастион флагом notRecognized!
  if (st.chestsOnly) {
    st.ironNeed = true
    if (!st.pred.size && !st.gold.size) st.notRecognized = true
    return 'stop'
  }
  st.notRecognized = true
  return 'stop'
}

// Открытый двор: видимые цели (золото, сундуки); целей нет, а слитков хватает — к пиглинам.
async function stepYard (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st, mode } = bx
  if (!(await goldReady(bx))) { st.lastBarter = st.lastBarter || 'без золотой брони по двору не хожу'; return 'stop' }
  survey(bot, st)
  const t = nextTarget(bot, st)
  // Целей не видно, а слитков на бартер хватает — к пиглинам (они в 32
  // блоках слышны), а не бродить по точкам обзора.
  if (!t && mode !== 'gold' && spare(bx) >= 24 && bx.barterWalks < 6) {
    const tr0 = nearestTrader(bot, 32)
    if (tr0) {
      const brutesYard = mobs(bot, 'piglin_brute', 40)
      const bm: typeof import('.././brute-memory') = require('.././brute-memory')
      const unsafeTrader = (bm.enabled() && bm.riskNear(bot, tr0.e.position).count > 0) ||
        brutesYard.some(b => b.position.distanceTo(tr0.e.position) < 14 || (seesMob(bot, b) && b.position.distanceTo(bot.entity.position) < 12))
      if (!unsafeTrader) {
        bx.barterWalks++
        const pg0: any = tr0.e
        await walkUnlessBrute(session, ctl, new goals.GoalNear(pg0.position.x, pg0.position.y, pg0.position.z, 3), 15000, { dig: !tr0.walk })
        bx.barterNext = 0
        if (await tryBarter(bx, true)) return 'next'
      }
    }
  }
  if (t) {
    bx.idle = 0
    const r = t.kind === 'gold' ? await takeGoldBlock(session, ctl, t.pos, st) : await lootChest(session, ctl, t.pos, st)
    log(t.kind, { at: t.k, r, hp: Math.round(bot.health ?? 0), ingots: countOf(bot, 'gold_ingot'), blocks: countOf(bot, 'gold_block') })
    // Слитки на подкуп — из первого же блока.
    if (r === 'piglins' && !countOf(bot, 'gold_ingot') && countOf(bot, 'gold_block')) await unpackGold(session, ctl, 9)
    return 'next'
  }
}

// Видимых целей нет — узнать бастион сверху (вышка) и идти к золоту по
// шаблону: предсказанные блоки в стенах (жилой: 17 золотых в двух стенах).
async function stepTower (bx: BastionRun): Promise<Turn> {
  const { session, ctl, st, mode } = bx
  if (!st.pred.size && st.towered < 2 && mode !== 'barter') {
    st.towered++
    await towerScan(session, ctl, st)
    return 'next'
  }
}

async function stepPredicted (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st } = bx
  if (HF.on()) HF.focus(st)
  const pt = [...st.pred.entries()].filter(([k, v]) => (st.skip.get(k) || 0) < gameClock.now() && HF.predAllowed(st, v))
    .map(([k, v]) => ({ k, pos: v.pos, rank: v.rank || 0, d: v.pos.distanceTo(bot.entity.position) })).sort((a, c) => (a.rank - c.rank) || (a.d - c.d))[0]
  if (pt) {
    bx.idle = 0
    const r = await digToPredicted(session, ctl, st, pt)
    log('к золоту по шаблону', { at: pt.k, ...r, left: st.pred.size, hp: Math.round(bot.health ?? 0), blocks: countOf(bot, 'gold_block') })
    return 'next'
  }
}

// Отложенные есть — подождать, пока пиглины разойдутся (или раздать слитки).
export async function stepDeferred (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st } = bx
  const waiting = [...st.gold.keys()].some(k => (st.skip.get(k) || 0) >= gameClock.now())
  if (waiting && bx.idle < 3 && (process.env.ND_NE_RECOVER !== '1' || (require('.././ne-guard') as typeof import('.././ne-guard')).hot(bot))) {
    bx.idle++
    if (!countOf(bot, 'gold_ingot') && countOf(bot, 'gold_block')) await unpackGold(session, ctl, 9)
    await sleep(3000)
    return 'next'
  }
}

// Точка обзора: ближайшая непосещённая; восемь — и хватит искать.
async function stepVantage (bx: BastionRun): Promise<Turn> {
  const { session, ctl, bot, st, mode, points } = bx
  // W18-2: yardFallback вслепую — только уже видимое золото/сундуки, не слепой спуск по кирпичам в глубь бастиона с брутами.
  if (st.yardFallback) { bx.goldPhaseEnd = gameClock.now(); return 'stop' }
  // W149-P5: не открывать открытый обзор при видимом бруте <= 14 бл. (r3/s1 погиб Piglin Brute при открытом
  // обзоре) и при видимом гасте (r2/s3 погиб от огненного шара при блукании). Брут/гаст — отход/hunker/щит
  // (bruteDefense в stepSafe), а не открытый обход; ждём оборот, пока они не видны.
  const bruteOpen = mobs(bot, 'piglin_brute', 14).some(e => seesMob(bot, e))
  const ghastOpen = mobs(bot, 'ghast', 24).some(e => seesMob(bot, e))
  if (bruteOpen || ghastOpen) {
    bx.idle = (bx.idle || 0) + 1
    if (bx.idle >= 3) { bx.goldPhaseEnd = gameClock.now(); return 'stop' }
    await sleep(1000)
    return 'next'
  }
  const me = bot.entity.position
  // Граница обхода: видимый кирпич бастиона вдали от того, где уже стоял
  st.been.push(me.clone())
  const bricks = [...st.bricks.values()]
  const minY = bricks.length ? Math.min(...bricks.map(b => b.y)) : me.y
  let next = null
  let best = Infinity
  const bm: typeof import('.././brute-memory') = require('.././brute-memory')
  const brutesSeen = mobs(bot, 'piglin_brute', 40).filter(e => seesMob(bot, e))
  const bruteHazard = q => (bm.enabled() && bm.riskNear(bot, q).count > 0) || brutesSeen.some(b => b.position.distanceTo(q) < 14)
  for (const b of bricks) {
    if (st.been.some(v => v.distanceTo(b) < 12)) continue
    if (st.visited.has(keyOf(b))) continue
    const score = b.distanceTo(me) + 1.5 * (b.y - minY) + (bruteHazard(b) ? 80 : 0)
    if (score < best) { best = score; next = b }
  }
  if (!next) next = points.filter(q => !st.visited.has(keyOf(q))).sort((a, c) => ((bruteHazard(a) ? 1 : 0) - (bruteHazard(c) ? 1 : 0)) || (Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(c.x - me.x, c.z - me.z)))[0] || null
  if (!next || bx.vantage >= 16) { bx.goldPhaseEnd = gameClock.now(); if (mode === 'gold') return 'stop'; return 'next' }
  st.visited.add(keyOf(next))
  bx.vantage++
  bx.idle = 0
  // Обзор с охраной от брутов (walkUnlessBrute), без слепого пролома в комнату брутов.
  const w = await walkUnlessBrute(session, ctl, new goals.GoalNear(next.x, next.y + 1, next.z, 3), 20000, { dig: !bruteHazard(next) })
  log('обзор', { to: xyz(next), ok: w && w.ok, at: xyz(bot.entity.position.floored()), gold: st.gold.size, chests: st.chestSeen.size, bricks: st.bricks.size })
  // S1f: не дошёл — соседние кирпичи той же стены (8 бл.) тоже недоступны отсюда: не тратить на них точки обзора (s1f-D1-1:
  // 13 точек подряд у x 82–86 «ok:false» с одного места, бюджет обзора ушёл). ND_VANTAGE_SKIP=0 — прежнее.
  if (!(w && w.ok) && process.env.ND_VANTAGE_SKIP !== '0') for (const b of st.bricks.values()) if (b.distanceTo(next) <= 8) st.visited.add(keyOf(b))
}

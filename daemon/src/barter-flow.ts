'use strict'
import * as gameClock from './game-clock'
import * as BM from './core/barter-model'
const enabled = () => process.env.ND_BARTER_FLOW !== '0'
const ADMIRE_MS = 119 * 50
const TRADE_SPOT_MS = 300000
const deliveryEstimate = BM.deliveryEstimate
function awaitingLure (lastConfirmedToss: number | undefined, now: number): boolean {
  return lastConfirmedToss !== undefined && now >= lastConfirmedToss && now - lastConfirmedToss < ADMIRE_MS + 2500
}
const cache = new Map<string, number>()
// The same Java 1.21.11 loot table drives the batch forecast and the campaign decision.
function pearlChance (ingots: number, need: number, delivery = 1) {
  return BM.chanceAll(ingots, { ender_pearl: need }, delivery)
}
function pearlBudget (need: number, confidence = 0.85, delivery = 0.95) {
  need = Math.max(0, Math.ceil(need)); if (!need) return 0
  const key = `${need}/${confidence}/${delivery}`
  if (!cache.has(key)) cache.set(key, BM.ingotsFor({ ender_pearl: need }, confidence, delivery, 480))
  return cache.get(key)!
}
function stock (bag) { return (Number(bag.gold_ingot) || 0) + 9 * (Number(bag.gold_block) || 0) }
// Successful clicks are reserved locally before delayed equipment packets arrive.
function ready (bot, pg, busy, now = gameClock.now()) {
  if (!pg || pg.isValid === false || !pg.position || (busy.get(pg.id) || 0) > now) return false
  const keys = bot.registry.entitiesByName.piglin.metadataKeys
  if (pg.metadata && (pg.metadata[keys.indexOf('baby')] || ((Number(pg.metadata[keys.indexOf('mob_flags')]) || 0) & 4))) return false
  const offhand = pg.equipment && pg.equipment[1]
  return !offhand || !/^(gold_ingot|gold_block|golden_.*)$/.test(offhand.name || '')
}
function retry (detail, bag) {
  // The ordinary trader-search branch can stop before it creates a booth;
  // it has no barterRetry field even though the gold is still in the bag.
  const searchGap = process.env.ND_BARTER_RETRY_GAP !== '0' &&
    /^бартер встал: (?:пиглинов рядом нет|пиглины рядом есть, но ни до одного не дойти)/.test(detail.stopped || '')
  return stock(bag) >= 18 && !(detail.ingotsTraded > 0) && (!!detail.barterRetry || searchGap)
}
// W140 (barter-livelock графа PiglinBarter↔BastionBarter↔HuntEndermen, старт 6): K подряд пустых бартер-раундов —
// золото в рюкзаке (stock>=18), но ingotsTraded==0 каждый раз. Крутить тот же бастион бесполезно: пора сменить
// место/цену. emptyRounds = число подряд пустых раундов (семантика barterZero в strategy-bridge). Чистый примитив:
// true → граф меняет площадь/цену (move/repiece), false → продолжить текущий бастион. ND_BARTER_STALL_K — порог.
function stallGate (emptyRounds: number, bag, k?: number) {
  const need = Number(k ?? process.env.ND_BARTER_STALL_K ?? 3)
  return stock(bag) >= 18 && Number(emptyRounds) >= need
}
// The last seek is a measured cost of searching this site. A visible trader replaces that
// estimate with the approach to seek's direct interaction zone at campaign walking speed.
function tradeAccess (distance?: number | null, searchSeconds?: number) {
  return { setupSeconds: Number.isFinite(distance) ? Math.max(0, distance! - 3.5) / 2.5
    : Math.max(BM.DEFAULT_TIMING.switchSeconds, searchSeconds || 0) }
}
// Campaign adapter for core/barter-model (S3, 06.10): bastion.ts numbers in, one decision and its log line out.
// action: trade (carried gold) | mine (next batch, ingots) | move (to next[site]) | endermen | stop; why/eSeconds/pReach go to the log.
function plan (s: { pearls: number; required: number; gold: number; siteIngots: number | null;
  bastionKnown?: boolean; siteTravelSeconds?: number; surveySeconds?: number; siteReach?: number; next?: Array<{ ingots: number; blocks: number }>;
  trader?: BM.BarterState['trader'];
  delivered?: number; thrown?: number; mined?: { ingots: number; seconds: number }; traded?: { ingots: number; seconds: number };
  endermen?: boolean; endermenSecondsPerPearl?: number; fireRes?: { have: number; want: number; valueSeconds?: number } }) {
  const timing = BM.learnTiming(BM.DEFAULT_TIMING, { minedIngots: s.mined?.ingots, mineSeconds: s.mined?.seconds, tradedIngots: s.traded?.ingots, tradeSeconds: s.traded?.seconds })
  const delivery = BM.deliveryEstimate(s.delivered ?? 0, s.thrown ?? 0)
  const fire = s.fireRes && s.fireRes.have < s.fireRes.want ? { fire_resistance: { have: s.fireRes.have, want: s.fireRes.want, valueSeconds: s.fireRes.valueSeconds ?? 300 } } : undefined
  // W147/2: бастион найден (позиция известна), но золото/сундук не разведаны (siteIngots null) — не «целей нет».
  // W149/3: ценить бастион как ИЗВЕСТНЫЙ САЙТ, а не «руду всеобщу». Жилой бастион держит ~17 зол.блоков
  // (BM.KNOWN_SITE_GOLD=153 слитков: зол.блок = 9 слитков сразу, БЕЗ плавки, c_g блочный) — это быстрый путь.
  // Дисконт P(reach) по факту обзора (siteReach ≤ 1): сколько золота бот честно добывает. 1 бастион (153 сл)
  // даёт ≥10 жемчуга лишь ~41% → нужен 2-й источник; итог на 10–12 жемчуга ≈192–228 слитков (jar 1.21.11).
  // Всеобщая зол. руда — медленный фолбэк (руда → raw_gold → 1 слиток/плавку ~10 с, не 9). Иначе here=null и
  // абсурдный эндермен-фолбэк (r1/s4: E 9853 с), из-за которого бартер проигрывает отступлению домой.
  const unsurveyed = s.siteIngots === null && s.bastionKnown
    ? { travelSeconds: s.siteTravelSeconds ?? 0, surveySeconds: s.surveySeconds ?? BM.SITE_SURVEY_SECONDS,
        siteGold: BM.KNOWN_SITE_GOLD, reach: s.siteReach ?? 1 } : undefined
  const d = BM.barterPlan({ pearls: s.pearls, required: s.required, gold: s.gold,
    here: s.siteIngots === null ? null : { gold: s.siteIngots, travelSeconds: s.siteTravelSeconds ?? 0 },
    next: (s.next || []).map(b => ({ gold: b.ingots, travelSeconds: b.blocks / 2.5 })), delivery, timing, unsurveyed,
    endermenSecondsPerPearl: s.endermenSecondsPerPearl ?? (s.endermen ? 240 : undefined),
    trader: s.trader, wants: fire })
  const variants = d.options.map(o => {
    const pct = (p: number) => p > 0 && p < 0.0001 ? '<0.01%' : `${(p * 100).toFixed(2)}%`
    const chance = o.pBatch == null ? '' :
      ` (сейчас ${Math.round(o.firstSeconds!)} с, P(+жемчуг) ${pct(o.pProgress!)}, P(цель) ${pct(o.pBatch)})`
    return `${o.action} ${Math.round(o.eSeconds)} с${chance}`
  }).join(', ')
  return { ...d, delivery, timing,
    line: `бартер-модель: ${d.action}${d.batch ? ` ${d.batch} сл.` : ''}, E ${Math.round(d.eSeconds)} с, P(весь план) ${d.pReach.toFixed(2)}, q̂ ${delivery.toFixed(2)} — ${variants || d.why}` }
}
export { enabled, ADMIRE_MS, TRADE_SPOT_MS, deliveryEstimate, awaitingLure, pearlChance, pearlBudget, stock, ready, retry, stallGate, tradeAccess, plan }
export { siteTravelSeconds } from './core/barter-model'

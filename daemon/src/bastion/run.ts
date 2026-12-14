// Бастион (bastion()) — состояние вызова и общие мелочи над ним. Прежние const/let замыкания bastion() — поля объекта bx
// (BastionRun), прежние внутренние стрелки — функции с bx первым аргументом. Фазы вызова — run-setup (отладка, броня и
// кирка, память, бартер по памяти), run-approach (подход), run-trade (торговое место из штрека), run-loop (цикл добычи);
// оркестр — bastion/bastion.ts.
import { log, mobs, seesMob, gameClock, countOf, Vec3, isBaby, BF, clamp, fireRes, worlds, unpackGold, armGold, aggressive, meltNuggets } from './take-gold-block'
import { MEMO, exitReserveReady, barterRound, DAMAGE_TYPES } from './booth-trade'
import { goldMode } from './gold-mode'
import * as HF from './hyp-focus'

export interface BastionRun {
  session: any
  ctl: any
  p: any
  bot: any
  t0: number
  deadline: number
  mode: string
  wantPearls: number
  wantFire: number
  wantObs: number
  keep: number
  st: any
  rec?: any
  memoKey?: string | null
  memo?: any
  batchRound?: number
  goldPhaseEnd?: number
  barterNext?: number
  lastHp?: number
  onDmg?: (pk: any) => void
  onHp?: () => void
  toolFilter0?: any
  rawDig0?: any
  digWrap?: any
  digActive?: boolean
  reserve0?: any
  center?: any
  points?: any[]
  idle?: number
  vantage?: number
  barterWalks?: number
  minedSinceRetry?: boolean
  rescanned?: boolean
  // Итог вызова, найденный внутри цикла добычи (прежний return out(…) из while).
  ret?: any
}

// Итог шага цикла: 'next' — следующий оборот (прежний continue), 'stop' — конец цикла (прежний break; с bx.ret — возврат
// этого итога), undefined — дальше по шагам этого оборота.
export type Turn = 'next' | 'stop' | undefined

export function openRun (session, ctl, p: any): BastionRun {
  const bot = session.bot
  try { (require('.././ne-guard') as typeof import('.././ne-guard')).swatInstall(bot) } catch {}
  try { (require('.././ne-guard') as typeof import('.././ne-guard')).attach(session) } catch {}
  goldMode.fastSafe = p.fastSafe === true || process.env.ND_GOLD_FAST_SAFE === '1'
  const t0 = gameClock.now()
  // ND_BASTION_HYP_FOCUS: откуда тело пришло к бастиону (первый вызов в этом мире) — выход к торговцам вне бастиона для seek
  // (nbf54-5408: выход штрека — комната стены у брутов, seek «прочь от врагов» и 127 «не сдвинуться»; nbk34-5408 — seek снаружи: 13 жемчуга).
  if (process.env.ND_BASTION_HYP_FOCUS !== '0' && bot.entity && (bot._ndBastionOrigin?.world !== bot.world)) bot._ndBastionOrigin = { world: bot.world, at: bot.entity.position.floored() }
  const deadline = t0 + clamp(p.timeoutSeconds ?? 400, 30, 1800) * 1000 - 5000
  const mode = p.mode || 'auto'
  const wantPearls = p.pearls ?? 12
  const wantFire = p.fireRes ?? 3
  // Обсидиан на раму выхода у крепости Края (кампания ND_SH_NETHER: 10 на раму) — тоже цель бартера (вес 40/469, по 1).
  const wantObs = p.obsidian ?? 0
  // Слитки про запас не держим: без золотой брони на теле bastion не идёт (wearGold ниже), а
  // 8 оставленных — это 8 сделок, ~0.5 жемчуга (ревью Codex 29.09: 153 → 145 обменов).
  const keep = p.keep ?? 0
  const st: any = {
    gold: new Map(), chestSeen: new Map(), skip: new Map(), looted: new Set(),
    blocks: 0, bribed: 0, traded: 0, chests: [], fights: [], barters: [], gained: {}, tossed: [], brutes: 0,
    visited: new Set(), lastBlocked: null, bruteSeen: new Map(), bricks: new Map(), been: [],
    pred: new Map(), towered: 0, predWrong: 0, predMiss: 0,
    // outside — подход к стене снаружи (внешние грани шаблона): на ферме пока
    // не лучше подхода через двор, поэтому по параметру (route-10/11 против 6).
    outside: !!p.outside || !!p.high,
    high: !!p.high,
    // sealed — золото закрытым штреком (sealedGold), без обхода двора.
    sealed: p.sealed !== false,
    fastSafe: goldMode.fastSafe,
    // breach — второй план закрытого штрека со вскрытием у входа и у целей (ND_SEALED_BREACH=1 у кампании; явный breach:false уважаем).
    breach: p.breach !== undefined ? !!p.breach : process.env.ND_SEALED_BREACH === '1',
    lootChests: p.chests !== false,
    hitBrutes: !!p.hitBrutes
  }
  return { session, ctl, p, bot, t0, deadline, mode, wantPearls, wantFire, wantObs, keep, st }
}

// Итог вызова (прежний out замыкания bastion()).
export function report (bx: BastionRun, stopped = null) {
  const { bot, p, st, mode, t0 } = bx
  const d: any = {
    mode,
    seconds: Math.round((gameClock.now() - t0) / 1000),
    goldBlocksDug: st.blocks,
    bribed: st.bribed,
    ingotsTraded: st.traded,
    chests: st.chests,
    gained: st.gained,
    bag: { gold_ingot: countOf(bot, 'gold_ingot'), gold_block: countOf(bot, 'gold_block'), ender_pearl: countOf(bot, 'ender_pearl'), fire_res: fireRes(bot), obsidian: countOf(bot, 'obsidian'), string: countOf(bot, 'string'), fire_charge: countOf(bot, 'fire_charge') },
    goldSeenLeft: [...st.gold.keys()].length,
    predLeft: st.pred.size,
    ...(st.fastSafe ? { knownGoldLeft: (p.knownGold || []).filter(a => {
      const b = bot.blockAt(new Vec3(...(a as [number, number, number]))); return !b || b.name === 'gold_block'
    }).length } : {}),
    predWrong: st.predWrong || undefined,
    predMiss: st.predMiss || undefined,
    towered: st.towered || undefined,
    sealed: st.sealedState ? { dug: st.sealedState.dug, moves: st.sealedState.moves, fills: st.sealedState.fills, ores: st.sealedState.ores, plans: st.sealedState.plans, planMs: st.sealedState.planMs, walks: st.sealedState.walks, exposed: st.sealedState.exposed, fails: st.sealedState.fails.slice(-6), goldPickups: st.sealedState.goldPickups } : undefined,
    goldNuggets: countOf(bot, 'gold_nugget') || undefined,
    pit: st.pit || undefined,
    pitTrade: st.pitTrade || undefined,
    ...(process.env.ND_BARTER_OPEN_SITE === '1' ? {openReturn:st.openReturn,openTiming:st.openTiming,siteChoices:st.siteChoices?.slice(-8),sitePrices:st.sitePrices} : {}),
    barterRetry: BF.enabled() && st.barterRetry ? st.barterRetry : undefined,
    barterPlans: st.plans && st.plans.length ? st.plans.slice(-6) : undefined,
    hurts: st.hurts && st.hurts.length ? st.hurts : undefined,
    exit: st.exit || undefined,
    fights: st.fights.length ? st.fights : undefined,
    brutesAvoided: st.brutes || undefined,
    tossed: st.tossed.length ? st.tossed : undefined,
    lastBlocked: st.lastBlocked || undefined,
    entryRoute: st.entryRoute || undefined,
    goldless: st.goldless || undefined
  }
  if (st.supplyNeeded) d.supplyNeeded = st.supplyNeeded
  if (stopped) d.stopped = stopped
  d.note = `Золотых блоков ${st.blocks}, сундуков ${st.chests.filter(c => !c.error && !c.stopped).length}, слитков пиглинам ${st.traded}. ` +
    `В рюкзаке: жемчуг ${d.bag.ender_pearl}, огнестойкость ${d.bag.fire_res}, слитков ${d.bag.gold_ingot} (+${d.bag.gold_block} блоков), обсидиан ${d.bag.obsidian}, нить ${d.bag.string}.`
  if (st.ironNeed) d.need = { what: 'iron_pickaxe', count: 1, have: 0 }
  return d
}

// Память между вызовами (MEMO и журнал: укрытие бартера) — записать.
export function memoSave (bx: BastionRun) {
  const { session, bot, st, memoKey, memo } = bx
  if (!memoKey || !st.sealed || !st.sealedState) return
  const old = memo || { pred: new Map(), mined: new Set() }
  for (const [k, v] of st.pred) old.pred.set(k, { rank: v.rank, piece: v.piece, pos: { x: v.pos.x, y: v.pos.y, z: v.pos.z }, ...(v.wall ? { wall: v.wall } : {}), ...(v.sources ? { sources: v.sources } : {}) })
  for (const [k] of old.pred) if (!st.pred.has(k)) { const b = bot.blockAt(new Vec3(...(k.split(',').map(Number) as [number, number, number]))); if (b && b.name !== 'gold_block') old.mined.add(k) }
  const S = st.sealedState
  const openingMemory = process.env.ND_SEALED_OPENING_MEMORY === '1' ? {
    openings: S.openings, openingFacts: S.openingFacts, openingRetry: S.openingRetry, openingSkips: S.openingSkips
  } : {}
  MEMO.set(memoKey, { pred: old.pred, mined: old.mined, looted: new Set(st.looted), owner: bot, dimension: worlds.worldOf(bot), own: S.own, filled: S.filled, exposed: S.exposed, entry: S.entry, badFloors: S.badFloors, badDigs: S.badDigs, pieces: st.pieces?.length ? st.pieces : old.pieces, hypOrder: st.hypOrder?.size ? st.hypOrder : old.hypOrder, ...openingMemory, t: gameClock.now() })
  const CM: typeof import('./cover-memory') = require('./cover-memory')
  const feet = bot.entity.position.floored()
  const current = st.sealedState.own.has(`${feet.x},${feet.y},${feet.z}`) &&
    st.sealedState.own.has(`${feet.x},${feet.y + 1},${feet.z}`) ? feet : st.sealedState.entry
  const record = CM.coverRecord(memoKey, worlds.worldOf(bot), gameClock.wall.now(), st.sealedState.own, current)
  if (record && session.journal.patch) session.journal.patch(state => { state.bastionCovers = CM.storeCover(state.bastionCovers, record) })
}

export function spare (bx: BastionRun) { return countOf(bx.bot, 'gold_ingot') + 9 * countOf(bx.bot, 'gold_block') - bx.keep }
// W152-P1: сколько зол.ячеек шаблона ещё не добыто (не «память»/«видно» и не в своих клетках штрека) —
// для стопа finalReport («заход кончился» при 0 добытого) и продления фазы золота (stepGoldOver):
// остаток шаблона — не «золото кончилось»; бот должен добрать золото до стопа, а не кончать шагом/бюджетом на 0.
export function tplGoldLeft (bx: BastionRun) {
  const st = bx.st
  return [...st.pred.entries()].filter(([k, v]) => v.piece !== 'память' && v.piece !== 'видно' && !(st.sealedState && st.sealedState.own && st.sealedState.own.has(k))).length
}
// Огнестойкость — плюс, не цель копки (решение пользователя 06.10 22:33): за неё отдаётся уже добытое золото (оно оплачено),
// но ни копки, ни ожидания ради неё (барьер-модель: слиток стоит 2.4 с торга + 2.5 с копки, FR даёт 0.034 на слиток).
export function done (bx: BastionRun) {
  const { bot, p, st } = bx
  if (countOf(bot, 'ender_pearl') < bx.wantPearls || countOf(bot, 'obsidian') < bx.wantObs || !exitReserveReady(bot, p)) return false
  if (fireRes(bot) >= bx.wantFire || spare(bx) <= 0) return true
  if (process.env.ND_BARTER_FR_PRICE !== '1') return false
  const tr = st.pitTrade || {}
  // FR is a priced bonus; neither mine nor move just to fill its target.
  return BF.plan({ pearls: countOf(bot, 'ender_pearl'), required: bx.wantPearls,
    gold: Math.max(0, spare(bx)), siteIngots: null,
    delivered: tr.barterDelivered, thrown: tr.barterReceipts,
    ...(process.env.ND_BARTER_OPEN_SITE === '1' && st.tradeTiming?.ingots > 0 ? { traded: st.tradeTiming } : tr.barterReceipts > 0 && tr.seconds > 0 ? { traded: { ingots: tr.barterReceipts, seconds: tr.seconds } } : {}),
    fireRes: { have: fireRes(bot), want: bx.wantFire, valueSeconds: 120 } }).action !== 'trade'
}
// Сколько слитков нужно на цели (таблица бартера 1.21.11): жемчуг 0.064 на
export function goldTarget (bx: BastionRun) {
  const { bot, p, wantPearls, wantObs } = bx
  return p.gold ?? Math.min(BF.enabled() ? 480 : 240, Math.max(
    BF.enabled() ? BF.pearlBudget(wantPearls - countOf(bot, 'ender_pearl')) : Math.ceil(Math.max(0, wantPearls - countOf(bot, 'ender_pearl')) / 0.064),
    Math.ceil(Math.max(0, wantObs - countOf(bot, 'obsidian')) / (40 / 469)),
    // Нет огня: 34 сделки дают >=95% хотя бы одного fire_charge (40/469).
    !exitReserveReady(bot, p) && !(require('.././nether') as typeof import('.././nether')).exitKit(bot).lighter ? 34 : 0))
}

// Пакет копки — от модели бартера S3 (core/barter-model.barterPlan через barter-flow.plan): при известном золоте бастиона
// (st.pred — карта копии или узнанные стены) копать пакет B* = √(2·S·E[копки]/c) и торговать, а не всё «на 85 % жемчуга» сразу.
// Модель считается на начало пакета (gold 0: добытое ещё не в рюкзаке), её строка — в лог и в итог (detail.plans).
export function batch (bx: BastionRun) {
  const { bot, st, wantPearls, wantFire } = bx
  if (bx.batchRound === st.round) return st.batch
  bx.batchRound = st.round
  const tr = st.pitTrade || {}
  const d = BF.plan({ pearls: countOf(bot, 'ender_pearl'), required: wantPearls, gold: 0, siteIngots: st.pred.size * 9,
    delivered: tr.barterDelivered, thrown: tr.barterReceipts,
    ...(process.env.ND_BARTER_OPEN_SITE === '1' && st.tradeTiming?.ingots > 0 ? { traded: st.tradeTiming } : st.traded ? { traded: { ingots: st.traded, seconds: tr.seconds || 0 } } : {}),
    fireRes: { have: fireRes(bot), want: wantFire, valueSeconds: 120 } })
  st.batch = d.action === 'mine' ? Math.max(9, d.batch) : 9
  ;(st.plans ||= []).push({ round: st.round, action: d.action, batch: d.batch, eSeconds: Math.round(d.eSeconds), pReach: Math.round(d.pReach * 100) / 100, why: d.why })
  log(d.line, { round: st.round, site: st.pred.size * 9, pearls: countOf(bot, 'ender_pearl'), want: wantPearls, spare: spare(bx), batch: st.batch })
  return st.batch
}

// Пакет копки, конец фазы золота и счётчик бартера — перед заходом (прежние let batchRound/goldPhaseEnd/barterNext).
export function planGold (bx: BastionRun) {
  const { p, st, mode, deadline, t0, bot } = bx
  st.round = 0
  bx.batchRound = -1
  st.stopMining = () => {
    if (mode === 'gold') return false
    // ND_BASTION_HYP_FOCUS + W62 (w61-l2-bastion s1: добрал 11 блоков = 99 сл., и на 11-м «заплатка не встала» → hp5 → DIED!):
    // добираем соседний кластер в 16 бл., пока золота < 72 слитков (8 блоков); при >=72 слитках выходим торговать целыми!
    if (HF.on() && spare(bx) < 72 && HF.clusterLeft(bot, st, 16) > 0) return false
    const target = BF.enabled() && st.pred.size && p.gold == null ? batch(bx) : BF.enabled() ? Math.min(144, goldTarget(bx)) : goldTarget(bx)
    // Experiment: buy the first trader/delivery observation with two blocks.
    // При фокусе гипотезы первого пакета (2 блока) нет: торг из штрека встаёт, а ход за торговцами уводит от золота (nbf48-5974).
    const first = process.env.ND_BARTER_FIRST_BATCH === '1' && !HF.on() && st.sealed && !st.pitTrade && p.gold == null
    // W61 (w60-l2-bastion s1): уважаем st.minBatchGold из run-trade.ts (63–72 сл.), чтобы повторный пакет не рвался на тике 0 при spare===36!
    const effectiveBatchTarget = Math.max(first ? Math.min(18, target) : target, Number(st.minBatchGold) || 0)
    return spare(bx) >= effectiveBatchTarget
  }
  if (BF.enabled()) st.fastSafe = true
  // Золоту — не больше 60% вызова: остальное — бартер (прогон 2 лаборатории
  // ходил по точкам обзора все 500 с, и на обмен не осталось ни секунды).
  bx.goldPhaseEnd = mode === 'gold' ? deadline : t0 + (deadline - t0) * 0.6
  bx.barterNext = 0
}

// Без брони: после каждой добычи — броня из неё; пока её нет, ни торга, ни хода по двору.
export async function goldReady (bx: BastionRun) {
  const { session, ctl, bot, st } = bx
  if (!st.goldless) return true
  if (!(await armGold(session, ctl))) return false
  st.goldless = false
  log('золотая броня из добычи бастиона — дальше как обычно', { ingots: countOf(bot, 'gold_ingot'), blocks: countOf(bot, 'gold_block') })
  return true
}

export function piglinsAround (bx: BastionRun) { return mobs(bx.bot, 'piglin', 16).filter(e => !isBaby(bx.bot, e) && seesMob(bx.bot, e)) }

export async function tryBarter (bx: BastionRun, force = false) {
  const { session, ctl, bot, st, mode, keep, deadline } = bx
  if (mode === 'gold' || done(bx) || gameClock.now() < bx.barterNext) return false
  if (!(await goldReady(bx))) return false
  // W154-P1: переплавить самородки (≥9 → слиток) до оценки запаса золота на торг.
  await meltNuggets(session, ctl)
  const traders = piglinsAround(bx).filter(t => !aggressive(bot, t))
  if (!traders.length) return false
  // W158: единый порог бартера ≥8 слитков (согласован с speedrun.ts и strategy-bridge.ts);
  // между копкой (!force) ждём ≥24 (или ≥8 при живых пиглинах, если золота в стенах не осталось).
  if (!force && spare(bx) < 24) return false
  if (!st.traded && spare(bx) < 8) return false
  if (countOf(bot, 'gold_ingot') - keep < 8 && countOf(bot, 'gold_block')) await unpackGold(session, ctl, keep + 27)
  const can = countOf(bot, 'gold_ingot') - keep
  if (can <= 0) return false
  const r = await barterRound(session, ctl, st, Math.min(can, 24), deadline)
  log('бартер', { spent: r.spent, handed: r.handed, thrown: r.thrown, stopped: r.stopped, gained: r.gained, s: r.seconds, traders: traders.length, can })
  bx.barterNext = gameClock.now() + (r.spent > 0 ? 1500 : 20000)
  if (!(r.spent > 0)) st.lastBarter = r.stopped || 'пиглины не берут'
  return r.spent > 0
}

export function miningSnapshot (bx: BastionRun) {
  const { st } = bx
  return { goldBlocks: st.blocks, chests: st.chests.length,
    dug: st.sealedState?.dug || 0, ownCells: st.sealedState?.own.size || 0, gold: spare(bx) }
}

// Кто и чем бьёт (damage_event: тип урона из реестра 1.21.11, причина) — с позицией, хп и
// блоками вокруг: урон 20→5 за секунды у свалки ямы (pit-dump 30.09) остался без объяснения.
export function watchDamage (bx: BastionRun) {
  const { bot, st, t0 } = bx
  st.hurts = []
  bx.lastHp = bot.health ?? 20
  bx.onDmg = pk => {
    if (!pk || pk.entityId !== bot.entity.id || st.hurts.length >= 40) return
    const f = bot.entity.position
    const nm = v => { const b = bot.blockAt(v); return b ? b.name : '?' }
    const cause = id => { const e = bot.entities[id]; return e ? (e.name || e.username || e.type) : (id >= 0 ? '#' + id : null) }
    const src = bot.entities[(pk.sourceCauseId ?? 0) - 1]
    const rel = src && src.position ? [+(src.position.x - f.x).toFixed(2), +(src.position.y - f.y).toFixed(2), +(src.position.z - f.z).toFixed(2)] : null
    const rec = { t: Math.round((gameClock.now() - t0) / 1000), type: DAMAGE_TYPES[pk.sourceTypeId] || pk.sourceTypeId, by: cause((pk.sourceCauseId ?? 0) - 1), rel, hpBefore: Math.round(bx.lastHp), at: [+f.x.toFixed(2), +f.y.toFixed(2), +f.z.toFixed(2)], feet: nm(f), under: nm(f.offset(0, -0.5, 0)), head: nm(f.offset(0, 1.6, 0)), doing: st.doing || null }
    st.hurts.push(rec)
    log('урон', rec)
  }
  bx.onHp = () => { bx.lastHp = bot.health ?? bx.lastHp }
  bot._client.on('damage_event', bx.onDmg)
  bx.toolFilter0 = bot._ndToolFilter
  bx.reserve0 = bot._ndBastionSearchReserve
  bx.rawDig0 = typeof bot.dig === 'function' ? bot.dig : null
  // W22 + W30 (w29-l25-ne-run s1: D.digCell → items.equipBestTool сунул iron_pickaxe в руку, а tools.ts:116 без
  // _ndBastionSearchReserve пропустил её на 250 взмахов netherrack/blackstone до поломки в 0 при 3 целых stone_pickaxe!):
  // резервируем последние 36/16 взмахов iron_pickaxe и принудительно переключаем руку с запрещённой железной кирки
  // на stone/wooden_pickaxe (и держим _ndBastionSearchReserve=true во время rawDig для кирочных блоков).
  const tunnelMod: typeof import('.././tunnel') = require('.././tunnel')
  const isNearGold12 = () => st.pred?.size > 0 && !!bot.entity?.position &&
    [...st.pred.values()].some((v: any) => v?.pos && Math.hypot(v.pos.x - bot.entity.position.x, v.pos.y - bot.entity.position.y, v.pos.z - bot.entity.position.z) <= 12)
  const toolFilter = tunnelMod.makeToolFilter(bot, false, {
    reserve: () => (st.pred.size > 0 || st.gold.size > 0) ? 16 : 36
  })
  // W62: сохраняя контракт W22-1c (reserve 16/36), в <=12 бл. от золота шаблона разрешаем пробить 1-блочную пробку cobblestone/netherrack до 12 взмахов.
  const effectiveToolFilter = (it: any, block: any) =>
    toolFilter(it, block) || (isNearGold12() && tunnelMod.lowPicks(bot) === 0 && tunnelMod.highPickUses(bot) > 12 && /^(cobblestone|netherrack)$/.test(block?.name || ''))
  bot._ndToolFilter = effectiveToolFilter
  if (bx.rawDig0) {
    const rawDig = bx.rawDig0
    bx.digActive = true
    const digWrap = async function (this: any, block: any, ...rest: any[]) {
      // W191 (w190-l3 s1@69..128м): если bastion уже завершён или прерван TACTICAL,
      // обёртка никогда не должна перехватывать dig чужого навыка (ReturnHomeForSupply nether_tunnel)!
      if (!bx.digActive || bx.ctl?.aborted) return rawDig.call(this, block, ...rest)
      const held = bot.heldItem
      const nonPick = tunnelMod.isNonPickaxeBlock(block, bx.session?.mcData)
      if (!nonPick && held && /^(iron|diamond|netherite)_pickaxe$/.test(held.name) && !toolFilter(held, block)) {
        const low = (bot.inventory?.items?.() || []).find((i: any) => i.name === 'stone_pickaxe') ||
          (bot.inventory?.items?.() || []).find((i: any) => /^(stone|wooden|golden)_pickaxe$/.test(i.name))
        if (low) { try { await bot.equip(low, 'hand') } catch {} }
        else {
          st.supplyNeeded = true
          throw new Error(`BASTION_SEARCH_SUPPLY: preserve ${held.name} reserve for bastion gold (block=${block?.name})`)
        }
      }
      const prevRes = bot._ndBastionSearchReserve
      const hasHigh = (bot.inventory?.items?.() || []).some((i: any) => /^(iron|diamond|netherite)_pickaxe$/.test(i.name))
      const needsHigh = !!(tunnelMod.NEEDS_HIGH && block?.name && tunnelMod.NEEDS_HIGH.test(block.name))
      // W52 (откат копки чернита железной киркой из W51: железная кирка сгорала в 0 в s4 и 3/4 l25-ne-run!):
      // всегда держим _ndBastionSearchReserve=true на не-золотых блоках, чтобы iron_pickaxe береглась под золото.
      if (!nonPick && hasHigh && !needsHigh) {
        bot._ndBastionSearchReserve = true
      } else {
        bot._ndBastionSearchReserve = false
      }
      // W53 (w52-l2-bastion s1: 72 слитка в рюкзаке и mode='barter', но 0 stone_pickaxe + целая iron_pickaxe=242 →
      // «нужно пополнить каменные кирки» вместо 2 взмахов на будку/выход бартера!):
      // при mode='barter' или >=36 слитков и запасе iron_pickaxe > 36 разрешаем докопать выход/окно бартера.
      const barterIronOk = (bx.mode === 'barter' || (countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block')) >= 36) &&
        !nonPick && hasHigh && !needsHigh && tunnelMod.lowPicks(bot) === 0 && tunnelMod.highPickUses(bot) > 36
      // W55 + W56 + W58 (w57-l2-bastion s2@(-5,82,107): в углу 48×48 Treasure до top_wall на дальней стене 45 бл. > 40 → no-pick:basalt
      // при целой iron_pickaxe=250!): при узнанном предсказанном золоте в пределах диагонали бастиона (<= 72 бл.), 0 каменных кирок
      // и запасе iron_pickaxe > 120 (неприкосновенный резерв 120 взмахов!) разрешаем докопать до золота!
      const nearPredGold = st.pred?.size > 0 && bot.entity?.position &&
        [...st.pred.values()].some((v: any) => v?.pos && Math.hypot(v.pos.x - bot.entity.position.x, v.pos.y - bot.entity.position.y, v.pos.z - bot.entity.position.z) <= 72)
      const finishToGoldIronOk = nearPredGold && !nonPick && hasHigh && !needsHigh &&
        tunnelMod.lowPicks(bot) === 0 && tunnelMod.highPickUses(bot) > 120
      // W62 (w61-l2-bastion s2@(3,90,153) внутри top_wall): в активном закрытом штреке в <=12 бл. от золота шаблона
      // при запасе iron_pickaxe > 60 разрешаем докопать последние метры до золотых блоков (не тратя на слепой поиск!).
      const closeGoldIronOk = !!st.sealedState && isNearGold12() && !nonPick && hasHigh && !needsHigh &&
        tunnelMod.lowPicks(bot) === 0 && tunnelMod.highPickUses(bot) > 60
      if (barterIronOk || finishToGoldIronOk || closeGoldIronOk) bot._ndBastionSearchReserve = false
      try {
        return await rawDig.call(this, block, ...rest)
      } catch (err: any) {
        if (/BASTION_SEARCH_SUPPLY/.test(String(err?.message || ''))) st.supplyNeeded = true
        throw err
      } finally {
        bot._ndBastionSearchReserve = prevRes
      }
    }
    bx.digWrap = digWrap
    bot.dig = digWrap
    bx.ctl?.onAbort?.push(() => {
      bx.digActive = false
      if (bot.dig === digWrap) bot.dig = rawDig
      if (bot._ndToolFilter === effectiveToolFilter) {
        bot._ndToolFilter = bx.toolFilter0
        bot._ndBastionSearchReserve = bx.reserve0
      }
    })
  }
  bot.on('health', bx.onHp)
}

// Конец вызова (прежний finally): слушатели, фильтр инструмента, строгий обход лавы, свои клетки и память.
export function closeRun (bx: BastionRun) {
  const { session, bot, st } = bx
  bx.digActive = false
  try { bot.setControlState('sneak', false) } catch {}
  bot._client.removeListener('damage_event', bx.onDmg)
  bot.removeListener('health', bx.onHp)
  if (bx.rawDig0 && (!bx.digWrap || bot.dig === bx.digWrap)) bot.dig = bx.rawDig0
  bot._ndToolFilter = bx.toolFilter0
  bot._ndBastionSearchReserve = bx.reserve0
  if (st.lavaStrict0 !== undefined) bot._ndLavaStrict = st.lavaStrict0
  // Свои клетки бастиона (штрек к золоту и сундукам, яма) — в общую память штреков (и на диск): обратный путь
  // к порталу идёт по ним, а не вскрытием двора (разбор Codex 30.09: 2 смерти на обратном штреке у бастиона).
  try { if (st.sealedState && st.sealedState.own) (require('.././tunnel') as typeof import('.././tunnel')).rememberOwn(session, st.sealedState.own) } catch {}
  // ND_BASTION_HYP_FOCUS: вход своего штрека (клетка из открытого) — выход к торговцам для pearls seek (nbf50-5408: 108 слитков в
  // гнезде стены на y35, seek «не сдвинуться с места» ×200 — из закрытого штрека pathfinder наружу не выводил).
  if (HF.on() && st.sealedState?.entry) bot._ndBastionExit = { world: bot.world, at: { ...st.sealedState.entry } }
  if (HF.on()) log('выход штрека', { entry: st.sealedState?.entry || null, kept: bot._ndBastionExit?.at || null })
  try { memoSave(bx) } catch {}
}

// Слово итога: почему вызов кончился (прерван, не узнан, золото по памяти/шаблону осталось, кончилось, время, бартер встал).
export function finalReport (bx: BastionRun) {
  const { ctl, st, deadline } = bx
  const leftGold = [...st.gold.keys()].length
  // Золото по памяти (карта копии мира), до которого не нашлось пути, — не «кончилось»: neF-Pa25-1 02.10 — 4 блока,
  // «штрек: пути нет» к 26 целям, и кампания пометила бастион выработанным при 24 известных.
  const memLeft = [...st.pred.values()].filter(v => v.piece === 'память').length
  const tplLeft = tplGoldLeft(bx)
  const noTradeGold = spare(bx) < 8 && !countOf(bx.bot, 'gold_block')
  const hasChestLoot = Array.isArray(st.chests) && st.chests.some((c: any) => c && Object.values(c.took || {}).some((n: any) => Number(n) > 0))
  let isBlind = false
  try { isBlind = !!(require('.././nether-cover') as typeof import('.././nether-cover')).blind() } catch {}
  let stopped = null
  if (ctl.aborted) stopped = 'прервано'
  else if (done(bx)) stopped = null
  // W41 (w40-l2-bastion s2/s3/s4): при st.supplyNeeded (каменные кирки кончились, железная в резерве) не врать
  // «золото кончилось: видимых блоков больше нет» — иначе кампания помечает 27-золотой бастион выработанным!
  else if (st.supplyNeeded) stopped = 'нужно пополнить каменные кирки (берегу железную под золото)'
  else if (st.notRecognized) stopped = 'бастион не узнан — доступных целей после обзора нет'
  else if (noTradeGold && leftGold === 0 && memLeft > 0) stopped = `золото по памяти осталось (${memLeft}), пути к нему нет${st.lastBarter ? `; бартер: ${st.lastBarter}` : ''}`
  // S1f + W44 (w43-l25-ne-run s4: 1 остаточный слиток маскировал tplLeft под «бартер встал: золота на торг мало (1 сл.)» ×7!):
  else if (noTradeGold && leftGold === 0 && tplLeft > 0 && process.env.ND_BATCH_PHASE !== '0') stopped = `золото по шаблону осталось (${tplLeft}), заход кончился${st.lastBarter ? `; бартер: ${st.lastBarter}` : ''}`
  // W44 (w43-l2-bastion s4@3м 30-зол. Treasure & w43-l25-ne-run s3 ×6): вслепую при 0 добытых блоков и 0 лута из сундуков
  // золото НЕ «кончилось» — бастион просто не был узнан с этой точки (иначе кампания считает сокровищницу пустой).
  else if (noTradeGold && leftGold === 0 && st.sealed && isBlind && (st.blocks || 0) === 0 && !hasChestLoot) stopped = 'бастион не узнан — доступных целей после обзора нет'
  else if (spare(bx) <= 0 && leftGold === 0) stopped = `золото кончилось: видимых блоков больше нет${st.lastBarter ? `; бартер: ${st.lastBarter}` : ''}`
  else if (gameClock.now() >= deadline - 20000) stopped = 'время вышло — позови ещё раз, продолжу'
  else if (st.lastBarter) stopped = `бартер встал: ${st.lastBarter}`
  return report(bx, stopped)
}

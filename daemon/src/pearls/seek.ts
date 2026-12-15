'use strict'
// ND_BARTER_SEEK (поток ne 21.10; по умолчанию вкл., =0 — выкл.): золото в рюкзаке → жемчуг у любых видимых пиглинов на открытом, как у спидраннера в золотой
// броне. Бастион из своего штрека торговцев не видит (nbs32-5974: 27 слитков, «ни ямы, ни окна» → бартер исчерпан; nbt29a/b: 144
// слитка, 0 сделок за 20 мин), а открытый торг (barter) с видимыми взрослыми — 14–22 сделки/мин (obr24a/b). Здесь только поиск
// торговца и место без брутов: видимые взрослые не злые пиглины, брутов/хоглинов в 20 бл. нет (видимых и запомненных), иначе —
// прочь от них; никого не видно — на звук пиглина, потом по румбам обход. Знание — глаза (луч) и слух, без карты и рентгена.
import * as gameClock from '../game-clock'
import { countOf, countItems, diffItems } from '../items'
import * as worlds from '../worlds'
import { walkTo, log } from './common'
import { barter } from './barter'
import { TRADE_SPOT_MS } from '../barter-flow'

const DIRS = [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071], [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071]]
const FOES = /^(piglin_brute|hoglin|zoglin)$/
const FOE_R = 20 // barter.bastionThreats: брут в 20 по лучу — сделки не начинаются
// W42 (w41-l2-bastion s1: 63 слитка в hoglin_stable, 0 сделок): согласовываем радиус врага с barter.bastionThreats
// (piglin_brute <= 20, hoglin/zoglin <= 12), чтобы хоглины за 13–20 бл. в конюшнях не блокировали всех пиглинов!
const foeRadius = (f: { name?: string }) => f?.name === 'piglin_brute' ? FOE_R : 12
// W44 (w43-l25-ne-run s1@22.4м: погиб от злого пиглина в seek с 36 слитками):
// видимые злые пиглины (e.angry) — тоже угроза (радиус 14), не идти на них, а отходить/обрывать seek до укрытия!
export const isSeekFoe = (e: { name?: string, angry?: boolean } | null | undefined): boolean =>
  !!e && (FOES.test(String(e.name || '')) || (e.name === 'piglin' && !!e.angry))
export const seekFoeRadius = (f: { name?: string }) => f?.name === 'piglin' ? 14 : foeRadius(f)
const pickSwingsLeft = (bot: any): number => {
  try {
    const TN: typeof import('../tunnel') = require('../tunnel')
    return (TN.lowUses?.(bot) || 0) + (TN.highPickUses?.(bot) || 0)
  } catch { return 0 }
}

export const enabled = () => process.env.ND_BARTER_SEEK !== '0'
// Неудачные торговцы — между вызовами (кампания зовёт seek снова и снова: nbk34-3818 — те же 5 пиглинов за мостом в каждом вызове).
const skipUntil = new Map<number, number>()
// Ходьба без мостов и столбов: над провалом свой мост вставал на узле (nbk34-3818: 269 «stuck» на одном узле-мосте за 30 мин),
// а мост над лавовым морем Ада — риск смерти; копать pathfinder может.
// Зоны бастиона/домов брутов — дороже на ходу (не запрет: выйти из зоны можно): nbk40-5408 — путь к торговцу прошёл в 16 бл. от
// записи бастиона, брут вплотную, смерть.
async function walk (bot, ctl, target, range, ms, stopIf = null, xz = false, zoneCost: ((p: any) => number) | null = null, allowClimb = false, navSession = null, viaTrail = false) {
  const canDigSeek = pickSwingsLeft(bot) > 15
  if (navSession) {
    const { gotoNether } = require('../nether/nav') as typeof import('../nether/nav')
    const strict = navSession.surfaceStrict || navSession.gotoArena
    const r = await gotoNether(navSession, ctl, target, gameClock.now() + ms, {
      range, xz, sphere: !xz && !viaTrail, viaTrail, maxFallHp: 0, zoneCost, stopIf,
      allowDig: !strict && canDigSeek && bot.pathfinder?.movements?.canDig !== false,
      allowHandDig: !strict && (viaTrail || allowClimb) && !bot.inventory.items().some(i => /_pickaxe$/.test(i.name)),
      allowPlace: !strict && allowClimb
    })
    return { ...r, error: r.reason === 'observed' ? 'опасность рядом' : r.reason || r.status }
  }
  const mv = bot.pathfinder?.movements, keep = mv && { s: mv.scafoldingBlocks, t: mv.allow1by1towers, dig: mv.canDig, drop: mv.maxDropDown }
  if (mv) {
    if (!allowClimb) mv.scafoldingBlocks = []
    mv.allow1by1towers = !!allowClimb
    if (!canDigSeek) mv.canDig = false
    if (allowClimb && typeof mv.maxDropDown === 'number') mv.maxDropDown = Math.min(mv.maxDropDown, 2)
  }
  const area = zoneCost && Array.isArray(mv?.exclusionAreasStep) ? (block => block?.position ? zoneCost(block.position) : 0) : null
  if (area) mv.exclusionAreasStep.push(area)
  bot._ndNoBruteHold = true
  try {
    const result = await walkTo(bot, ctl, target, range, ms, stopIf, xz)
    if (!result.ok) return result
    // A cancelled or replaced pathfinder goal can resolve without reaching its end.
    const at = bot.entity.position.floored()
    const remaining = Math.hypot(at.x - target.x, xz ? 0 : at.y - target.y, at.z - target.z)
    return remaining <= range ? result : { ok: false, error: 'цель пути не достигнута' }
  } finally {
    bot._ndNoBruteHold = false
    if (mv) { mv.scafoldingBlocks = keep.s; mv.allow1by1towers = keep.t; mv.canDig = keep.dig; mv.maxDropDown = keep.drop; if (area) { const i = mv.exclusionAreasStep.indexOf(area); if (i >= 0) mv.exclusionAreasStep.splice(i, 1) } }
  }
}
const gold = bot => countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block')

// W164 (w163-l2-bastion s1@9.6м: golden_boots сломались прямо во время seek с 17 слитками → мгновенная смерть от пиглинов):
// проверяем не только наличие золотой брони, но и критический износ единственной золотой вещи (<=10 прочности)
// — при запасе >=4 слитков заранее обновляем golden_boots через wearGold/armGold, прежде чем пиглины станут враждебны.
export async function ensureSafeGoldArmor (session, ctl, bot, C, keep = 0): Promise<boolean> {
  const slots = bot?.inventory?.slots || []
  const wornGold = [5, 6, 7, 8].map(i => slots[i]).filter(it => it && /^golden_(helmet|chestplate|leggings|boots)$/.test(it.name || ''))
  const wornNow = C.goldWorn(bot)
  const lowOnlyPiece = wornNow && wornGold.length === 1 && (() => {
    const it = wornGold[0]
    const maxD = Number(it.maxDurability) || (it.name === 'golden_boots' ? 91 : it.name === 'golden_helmet' ? 77 : it.name === 'golden_chestplate' ? 112 : 105)
    const used = Number(it.durabilityUsed ?? 0)
    return Number.isFinite(used) && maxD - used <= 10
  })()
  if (wornNow && !lowOnlyPiece) return true
  if (lowOnlyPiece) {
    // Если уже есть запасная золотая вещь в инвентаре или >=4 слитков — скрафтим/наденем свежие ботинки.
    const spareInBag = (bot.inventory?.items?.() || []).some((it: any) => /^golden_(helmet|chestplate|leggings|boots)$/.test(it.name || ''))
    if (spareInBag && typeof C.wearGold === 'function') {
      await C.wearGold(bot).catch(() => false)
    } else if (gold(bot) - keep >= 4 && typeof C.armGold === 'function' && !ctl.aborted) {
      // armGold сам проверяет goldWorn и вернёт true без крафта — крафтим напрямую golden_boots при <=10 прочности.
      try {
        const actions: typeof import('../actions') = require('../actions')
        if (countOf(bot, 'gold_ingot') < 4 && countOf(bot, 'gold_block') > 0 && typeof C.unpackGold === 'function') {
          await C.unpackGold(session, ctl, 9).catch(() => 0)
        }
        if (countOf(bot, 'gold_ingot') >= 4 && typeof actions?.craft === 'function') {
          const cr = await actions.craft(session, ctl, { item: 'golden_boots', count: 1 }).catch(() => null)
          if (cr && !cr.error) {
            const boots = (bot.inventory?.items?.() || []).find((i: any) => i.name === 'golden_boots')
            if (boots && typeof bot.equip === 'function') await bot.equip(boots, 'feet').catch(() => null)
            log('seek: заменил изношенную золотую броню до поломки', { prev: wornGold[0]?.name })
          }
        }
      } catch {}
    }
    return C.goldWorn(bot)
  }
  if (typeof C.wearGold === 'function' && await C.wearGold(bot)) return true
  if (gold(bot) - keep >= 4 && typeof C.armGold === 'function' && !ctl.aborted) {
    if (await C.armGold(session, ctl).catch(() => false)) {
      log('seek: скрафтил и надел golden_boots из носимого золота', { left: gold(bot) })
      return true
    }
  }
  return C.goldWorn(bot)
}

// W132/s8: короткая сделка этажом ниже затирала место предыдущей партии.
// Помним только собственные позиции при подтверждённых сделках, без данных о мобах.
function rememberTradeSpot (bot, receipt?: { x: number, y: number, z: number, at: number }) {
  const prev = bot._ndLastTradeSpot
  const pos = bot.entity.position.clone()
  if (receipt) pos.set(receipt.x, receipt.y, receipt.z)
  bot._ndLastTradeSpot = { world: bot.world, pos, at: receipt?.at ?? gameClock.now() }
  if (process.env.ND_BARTER_TRADER_MEMORY !== '1' || prev?.world !== bot.world || !prev?.pos) return
  bot._ndLastTradeSpot.earlier = [prev.pos, ...(prev.earlier || [])]
    .filter(earlier => earlier.distanceTo(pos) > 12).slice(0, 3)
}

export function tradingTunnelExit(bot, at, risk) {
  const exits = [bot._ndBastionOrigin, bot._ndBastionExit].filter(e => e?.at && e.world === bot.world)
  // When the previous round ran out of time, its trader can still be on
  // this very floor. Include the same recent trading point used by search.
  const spot = bot._ndLastTradeSpot
  if (spot?.pos && spot.world === bot.world && gameClock.now() - spot.at < TRADE_SPOT_MS) exits.push({ world: spot.world, at: spot.pos })
  // Both points were physically visited. Price a recently seen brute at a
  // doorway like a detour around its patrol radius before walking back.
  const cost = e => Math.hypot(e.at.x - at.x, e.at.z - at.z) + Math.abs(e.at.y - at.y) + risk(e.at)
  return exits.sort((a, b) => cost(a) - cost(b))[0]
}

// Peek through the visible face at eye level, then inspect the newly visible
// floor and lava before breaking the lower block. No probing behind the wall.
export async function openTradingPocketWall(bot, ctl, dx: number, dz: number, hasPick: boolean, sees, danger = () => false) {
  const feet = bot.entity.position.floored()
  const read = (x, y, z) => {
    const p = feet.offset(x, y, z)
    return sees(bot, p) ? bot.blockAt(p) : null
  }
  const dig = async block => {
    if (ctl.aborted || !block || block.boundingBox !== 'block' || danger() || /obsidian|bedrock|lava|water/.test(block.name) || (block.hardness ?? 99) > (hasPick ? 4 : 2.5)) return false
    // A tactical interruption can leave a bare dig waiting for the entire seek. Use the same
    // tool budget, deadline and server block confirmation as a regular tunnel step.
    const SL: typeof import('../sealed') = require('../sealed')
    const result = await SL.digCell(bot, block.position, { interrupted: () => !!ctl.aborted || danger() })
    return (result === 'ok' || result === 'air') && sees(bot, block.position) && bot.blockAt(block.position)?.boundingBox === 'empty'
  }
  const visibleFire = () => [read(dx, 1, dz), read(dx * 2, 0, dz * 2), read(dx * 2, 1, dz * 2), read(dx, 2, dz)].some(b => b && /lava|fire/.test(b.name))
  if (visibleFire()) return false
  const head = read(dx, 1, dz)
  let opened = await dig(head)
  if (!opened && head?.boundingBox !== 'empty') return false
  if (ctl.aborted || visibleFire()) return opened
  const landing = read(dx, -1, dz)
  if (landing ? landing.boundingBox === 'block' && !/lava|fire/.test(landing.name) : bot.entity.onGround) {
    opened = await dig(read(dx, 0, dz)) || opened
  }
  return opened
}

// ND_BASTION_HYP_FOCUS: тело в своём закрытом штреке бастиона (золото стены) — сперва к его входу (клетка, с которой штрек начался из
// открытого: bot._ndBastionExit, пишет bastion в конце вызова), по своим клеткам; оттуда — поиск торговцев как обычно.
async function leaveTunnel (session, ctl, bot, deadline: number, avoid?: { x: number, z: number, r?: number } | null) {
  if (process.env.ND_BASTION_HYP_FOCUS === '0') return
  if (deadline - gameClock.now() < 45000) return
  const BM: typeof import('../brute-memory') = require('../brute-memory')
  const ex = tradingTunnelExit(bot, bot.entity.position, p => BM.riskNear(bot, p).cost)
  if (!ex) return
  const SL: typeof import('../sealed') = require('../sealed')
  const own = (require('../tunnel') as typeof import('../tunnel')).ownSet(session)
  const f = SL.bodyCells(bot)[0]
  // W185 (w184-l3 s1@62м): не тянуть тело обратно в подвал бастиона / к брутам после relocateForBarter!
  if (BM.riskNear(bot, ex.at).cost > 2) {
    log('seek: выход из штрека ведёт к бруту — пропускаю', { to: ex.at })
    return
  }
  if (avoid && Number.isFinite(avoid.x) && Number.isFinite(avoid.z)) {
    const curD = Math.hypot(f.x - avoid.x, f.z - avoid.z)
    const exD = Math.hypot(ex.at.x - avoid.x, ex.at.z - avoid.z)
    if (exD < curD - 2 && exD < (avoid.r ?? 20) + 8) {
      log('seek: выход из штрека ближе к зоне бастиона — пропускаю', { curD: Math.round(curD), exD: Math.round(exD) })
      return
    }
  }
  const d = Math.hypot(f.x - ex.at.x, f.y - ex.at.y, f.z - ex.at.z)
  // Своя клетка — по памяти штреков; память могла не записаться (закладки, новый вызов) — тогда признак штрека: над головой твёрдое
  // И хотя бы 2 из 4 боковых стен закрыты (W59: не путать с обычным козырьком/пещерой Ада, иначе seek копает 150 бл. чернита обратно в бастион!).
  const head = bot.blockAt(f.offset(0, 2, 0), false)
  const walledSides = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => bot.blockAt(f.offset(dx, 0, dz), false)?.boundingBox === 'block' && bot.blockAt(f.offset(dx, 1, dz), false)?.boundingBox === 'block').length
  if (d < 2 || d > 96 || !(own.has(SL.key(f.x, f.y, f.z)) || (head?.boundingBox === 'block' && walledSides >= 2))) { log('seek: выход из штрека не нужен', { d: Math.round(d), own: own.has(SL.key(f.x, f.y, f.z)), head: head?.name, walledSides }); return }
  const mv = bot.pathfinder?.movements
  const keep = mv && { s: mv.scafoldingBlocks, t: mv.allow1by1towers }
  if (mv) { mv.scafoldingBlocks = []; mv.allow1by1towers = false }
  const floor0 = bot._ndNetherFloor
  bot._ndNetherFloor = Math.min(floor0 ?? 40, f.y - 1, ex.at.y - 1)
  try {
    // W17B-1: по умолчанию вкл. (ND_SEEK_OWN_EXIT !== '0'): брут/хоглин в виду в 16 — ходьбу оборвать;
    // выход из закрытого штрека бастиона — через tunnelTo, а не «No path» и livelock seek↔bastion.
    const ownExit = process.env.ND_SEEK_OWN_EXIT !== '0'
    const E: typeof import('../perception/eyes') = require('../perception/eyes')
    const foe = ownExit ? () => E.entities(bot, { radius: 16, rememberMs: 0, hearMs: 0 }).some(e => e.seen && FOES.test(e.name)) : null
    const stepCap = Math.min(deadline - 25000, gameClock.now() + 30000)
    const nav = process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg'
    if (nav) {
      const r = await walk(bot, ctl, ex.at, 2, stepCap - gameClock.now(), foe, false, null, false, session, true)
      log('seek: к знакомому выходу', { from: f, to: ex.at, ok: r.ok, why: r.error, at: SL.bodyCells(bot)[0] })
      return
    }
    if (ownExit && d <= 48 && pickSwingsLeft(bot) > 12 && stepCap > gameClock.now() + 5000) {
      const T: typeof import('../tunnel') = require('../tunnel')
      const tr: any = await T.tunnelTo(session, ctl, ex.at, { radius: 3, deadline: stepCap }).catch(e => ({ ok: false, why: e.message }))
      log('seek: из стены закрытым штреком', { from: f, to: ex.at, ok: tr.ok, why: tr.why, dug: tr.dug, at: tr.at })
      if (tr.ok) return
    }
    const leftMs = Math.min(25000, Math.max(3000, deadline - gameClock.now() - 25000))
    if (leftMs >= 5000) {
      const r = await walk(bot, ctl, ex.at, 2, leftMs, foe)
      log('seek: из штрека к его входу', { from: f, to: ex.at, ok: r.ok, why: r.error, at: SL.bodyCells(bot)[0] })
    }
  } finally { bot._ndNetherFloor = floor0; if (mv) { mv.scafoldingBlocks = keep.s; mv.allow1by1towers = keep.t } }
}

// Выбор торговца — чистая функция (тест): ближайший видимый взрослый не злой пиглин, вокруг которого нет врага в FOE_R.
export function pickTrader (seen, foes, skip: { has: (id: any) => boolean } = new Set()) {
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
  return seen.filter(e => e.name === 'piglin' && !e.baby && !e.angry && !skip.has(e.id) && !foes.some(f => d(f.pos, e.pos) < seekFoeRadius(f)))
    .sort((a, b) => a.dist - b.dist)[0] || null
}
// W140 (barter-livelock старт 6: 42 слитка, 0 сделок): торговцы НЕ отсекаются зоной avoid/strictAvoid. Пиглины живут
// в бастионе, и круг avoid r=20 вокруг бастиона (фолбэк barterOnly, strictAvoid:true) отсекал бы самих торговцев →
// «пиглинов не нашёл» → 0 сделок. Зона остаётся для блуждания/цены пути; выбор торговца держит дистанцию до врагов:
// pickTrader отсекает торговца ближе FOE_R к бруту (20) / хоглину-зоглину (12) / злому пиглину (14) — ≥20 от брута.
export function tradeableTraders (seen, foes, skip: { has: (id: any) => boolean } = new Set()) {
  return pickTrader(seen.filter(e => e.seen && e.pos), foes, skip)
}

// W18-1: проверка попадания точки в зону брута с учётом разницы этажей (|Δy| <= 6):
// брут, запомненный на верхнем ярусе бастиона (y=63), не должен навечно запрещать пиглинов на нижнем (y=41).
export function inZone3d (q: { x: number, y?: number, z: number }, zs: Array<{ x: number, y?: number, z: number, r: number }>, fallbackY?: number) {
  const qy = q.y ?? fallbackY
  return zs.some(z => {
    if (Math.hypot(q.x - z.x, q.z - z.z) >= z.r) return false
    if (z.y != null && qy != null && Math.abs(qy - z.y) > 6) return false
    return true
  })
}

// W18-1: фильтрация запомненных (невидимых) брутов из BM.spots:
// без луча они актуальны только 45с, на том же этаже (|Δy| <= 6) и в радиусе 16 бл.,
// иначе старая память брута за стеной 120с подряд держит seek в бесконечном бегстве «прочь от врагов».
export function recentMemoryFoes (spots: any[], me: { x: number, y: number, z: number }, now: number) {
  return (spots || [])
    .filter(s => s && now - s.seenAt < 45000 && Math.abs((s.y ?? me.y) - me.y) <= 6)
    .map(s => ({ id: s.id, name: 'piglin_brute', pos: s, dist: Math.hypot(me.x - s.x, me.y - (s.y ?? me.y), me.z - s.z) }))
    .filter(f => f.dist <= 16)
}

// The campaign sees the same candidate as seek. Hearing and stale sightings never qualify a trader.
function traderView (bot, C, E, BM) {
  const skip = { has: (id: number) => (skipUntil.get(id) || 0) > gameClock.now(), add: (id: number) => skipUntil.set(id, gameClock.now() + 35000) }
  const look = () => E.entities(bot, { radius: 48, rememberMs: 0, hearMs: 6000 }).map(e => {
    const ent = e.seen && bot.entities[e.id]
    return { ...e, baby: !!ent && C.isBaby(bot, ent), angry: !!ent && e.name === 'piglin' && C.aggressive(bot, ent) }
  })
  const foesOf = all => [...all.filter(e => e.seen && e.pos && isSeekFoe(e)).map(e => ({ id: e.id, name: e.name, pos: e.pos, dist: e.dist, seen: true })),
    ...recentMemoryFoes(BM.spots(bot), bot.entity.position, gameClock.now()).map(f => ({ ...f, seen: false }))]
  const underThreat = foes => foes.some(f => f.dist <= seekFoeRadius(f))
  return { look, foesOf, underThreat, skip }
}

export function visibleTraderDistance (bot): number | null {
  const C: typeof import('../bastion/take-gold-block') = require('../bastion/take-gold-block')
  if (!enabled() || !C.goldWorn(bot)) return null
  const { look, foesOf, underThreat, skip } = traderView(bot, C, require('../perception/eyes'), require('../brute-memory'))
  const seen = look(), foes = foesOf(seen)
  if (underThreat(foes)) return null
  return tradeableTraders(seen, foes, skip)?.dist ?? null
}

export async function seek (session, ctl, p: any = {}) {
  const bot = session.bot
  const C: typeof import('../bastion/take-gold-block') = require('../bastion/take-gold-block')
  const E: typeof import('../perception/eyes') = require('../perception/eyes')
  const S: typeof import('../perception/senses') = require('../perception/senses')
  const BM: typeof import('../brute-memory') = require('../brute-memory')
  const t0 = gameClock.now()
  const deadline = t0 + Math.max(30, Math.min(600, p.timeoutSeconds ?? 360)) * 1000
  const want = Math.max(1, p.pearls ?? 12), keep = Math.max(0, p.keep ?? 0)
  const nav = process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg' ? session : null
  const gold0 = gold(bot)
  const bag0 = typeof countItems === 'function' ? countItems(bot) : {}
  const out: any = { mode: 'seek', spent: 0, pearls0: countOf(bot, 'ender_pearl'), rounds: 0, walks: 0, wander: 0, retreats: 0, gained: {} }
  const recordPayouts = result => {
    out.payouts = (out.payouts || 0) + (result.payouts || 0)
    out.delivered = (out.delivered || 0) + (result.delivered || 0)
  }
  const recordLure = (result, spent: number) => {
    recordPayouts(result)
    const accepted = Math.min(spent, Number(result.taken) || 0)
    out.lures = (out.lures || 0) + 1
    out.spent += accepted
    out.lureTaken = (out.lureTaken || 0) + accepted
    out.unconfirmedGold = (out.unconfirmedGold || 0) + spent - accepted
    out.lureTossed = (out.lureTossed || 0) + (result.tossed || 0)
    out.lurePayouts = (out.lurePayouts || 0) + (result.payouts || 0)
    out.lureDelivered = (out.lureDelivered || 0) + (result.delivered || 0)
    out.lureMissing = (out.lureMissing || 0) + (result.missing || 0)
    out.lureLoot ||= {}
    for (const [name, count] of Object.entries(result.loot || {})) out.lureLoot[name] = (out.lureLoot[name] || 0) + Number(count)
    log('seek: учёт бартера приманкой', { tossed: result.tossed, accepted, payouts: result.payouts,
      delivered: result.delivered, loot: result.loot, floorAfter: result.floorAfter, missing: result.missing,
      unconfirmed: spent - accepted, bagSpent: spent })
    return accepted
  }
  if (worlds.worldOf(bot) !== 'the_nether') return { ...out, stopped: 'пиглины — в Аду' }
  if (!(await ensureSafeGoldArmor(session, ctl, bot, C, keep))) return { ...out, stopped: 'без золотой брони к пиглинам не иду' }
  const { look, foesOf, underThreat, skip } = traderView(bot, C, E, BM)
  // Злость от сломанного золота: PiglinAi.angerNearbyPiglins(player, false) — все праздные пиглины в ±16 без луча, ANGRY_AT 600 тиков
  // (30 с). Выйти к торговцам раньше — к злым (nbf52-5408: 31 слиток, удары пиглина 7.9 ×2). Ждать в своём закрытом штреке.
  const since = gameClock.now() - (bot._ndGoldBreakAt ?? -1e12)
  if (process.env.ND_BASTION_HYP_FOCUS !== '0' && since < 33000 && !underThreat(foesOf(look()))) {
    log('seek: пиглины злы от золота — жду в штреке', { s: Math.round((33000 - since) / 1000) })
    const calmAt = gameClock.now() + 33000 - since
    while (!ctl.aborted && gameClock.now() < calmAt && !underThreat(foesOf(look()))) await gameClock.sleep(Math.min(1000, calmAt - gameClock.now()))
  }
  // W18-1: распаковать gold_block → gold_ingot сразу в инвентаре (2×2 крафт без верстака),
  // чтобы при виде первого пиглина слитки уже были в руках (w17c-l2-bastion s1: gold_block×4 не распакованы за 1098с).
  if ((countOf(bot, 'gold_ingot') - keep) < 9 && countOf(bot, 'gold_block') > 0 && !ctl.aborted && !underThreat(foesOf(look()))) {
    const unpacked = await C.unpackGold(session, ctl, Math.min(36, gold(bot) - keep)).catch(() => 0)
    if (unpacked > 0) log('seek: распаковал блоки золота заранее', { unpacked, ingots: countOf(bot, 'gold_ingot') })
  }
  let stuck = 0, from = bot.entity.position.clone()
  const visited: Array<{ x: number, z: number }> = []
  const checkedTraders = new Set<number>()
  const missedLures = new Set<string>()
  let dirK = Math.floor(Math.random() * 8), blind = 0, seekBores = 0, returnedTradeSpot = false, heardFails = 0, failedDirRetries = 0
  const threatNear = () => { try { return foesOf(look()).some(f => f.dist <= 14) } catch { return false } }
  const visibleDanger = () => underThreat(foesOf(look()).filter(f => f.seen))
  const stopped = why => { out.stopped = why; return why }
  // Брутов не видно — ещё не значит, что их нет: бастион (место записи) и их дома (где впервые увидены) — не место для торга и обхода
  // (nbs37-5408: 27 слитков, поиск из-под бастиона вывел к бруту из-за угла — смерть). Бруты держатся дома (PiglinBruteAi).
  // W17B-1: торговцы бастиона по умолчанию включены (ND_SEEK_BASTION_PIGLINS !== '0'): при золотой броне они главные
  // торговцы спидраннера; бруты по-прежнему строго отсекаются через pickTrader (FOE_R=20) и память домов брутов (BM.spots r=12, |Δy|<=6).
  const near = process.env.ND_SEEK_BASTION_PIGLINS !== '0'
  const home0 = bot.entity.position.clone()
  // W59 (w58-l2-bastion s1@18м: погиб от Piglin Brute в (-108,62,30) в mode='barter' после 8м seek!):
  // 1) в 1.21.11 бруты НЕ деспаунятся и не уходят с поста — держим память домов брутов BM.spots 15 мин (900000 мс, r=16) вместо 60с;
  // 2) при p.strictAvoid (напр. фолбэк barterOnly после отказа укрытия) соблюдаем p.avoid даже при near=true!
  const zones = () => [...((!near || p.strictAvoid) && p.avoid && Number.isFinite(p.avoid.x) ? [{ x: p.avoid.x, z: p.avoid.z, r: p.avoid.r ?? 20 }] : []),
    ...BM.spots(bot).filter(s => gameClock.now() - s.seenAt < 900000).map(s => ({ x: s.assumedPatrolAnchor.x, y: s.assumedPatrolAnchor.y, z: s.assumedPatrolAnchor.z, r: 16 })),
    // ND_NE_BRUTE_POSTS: и посты брутов шаблона (у сундуков стен и валов) — не место для торга и обхода.
    ...(process.env.ND_NE_BRUTE_POSTS === '1' ? (require('../bastion/hyp-focus') as typeof import('../bastion/hyp-focus')).brutePosts(bot).map(v => ({ x: v.x, y: v.y, z: v.z, r: 10 })) : [])]
  const inZone = (q, zs = zones()) => inZone3d(q, zs, bot.entity.position.y)
  let zsNow = zones()
  const visible = look()
  const foesAtStart = foesOf(visible)
  let coverSound = null
  let revisit = null
  if (!underThreat(foesAtStart) && !tradeableTraders(visible, foesAtStart, skip)) {
    // W125/s16: возврат к входу стоил 30 с и 34–44 блока. За это время пропадал
    // услышанный у окна ориентир. Проверяем его один раз, торговца по-прежнему ищем глазами.
    if (p.fromBarterCover && process.env.ND_BARTER_TRADER_MEMORY === '1') {
      const TM: typeof import('../bastion/trader-memory') = require('../bastion/trader-memory')
      coverSound = TM.hints(bot).find(h => h.source === 'sound' && 'origin' in h && from.distanceTo(h.origin) <= 3 &&
        Math.hypot(h.position.x - from.x, h.position.z - from.z) > 3 && !inZone(h.position, zsNow))
    }
    const last = bot._ndLastTradeSpot
    if (!coverSound && process.env.ND_BARTER_TRADER_MEMORY === '1' && last?.world === bot.world &&
        last?.dry && last.dry.distanceTo(from) <= 12) {
      revisit = last.earlier?.find(pos => pos.distanceTo(from) > 12 && pos.distanceTo(from) <= 48 &&
        !inZone(pos, zsNow) && BM.riskNear(bot, pos).cost <= 2)
    }
    if (!coverSound && !revisit) await leaveTunnel(session, ctl, bot, deadline, p.avoid)
    from = bot.entity.position.clone()
  }
  const zoneCost = q => inZone(q, zsNow) ? 30 : 0 // A* зовёт на каждую клетку — зоны снимком на оборот, не пересчёт
  while (!ctl.aborted && gameClock.now() < deadline - 15000) {
    if (countOf(bot, 'ender_pearl') >= want) { stopped('жемчуга хватает'); break }
    if (gold(bot) <= keep) { stopped('золото кончилось'); break }
    if ((bot.health ?? 20) < 12) { stopped(`хп ${Math.round(bot.health ?? 0)} — лечиться`); break }
    if (C.inLava(bot)) { stopped('в лаве'); break }
    if (!threatNear() && !(await ensureSafeGoldArmor(session, ctl, bot, C, keep))) { stopped('без золотой брони к пиглинам не иду'); break }
    // Тело не сдвигается (ни шага, ни сделки за 4 захода) — не крутить те же цели: кампания решит другое.
    // W51 + W53 + W56 (w50/w52/w55-l2-bastion s1: замурован с 72 слитками в polished_blackstone_bricks при целой iron_pickaxe!):
    // берём лучшую кирку (каменную или железную с резервом >36 взмахов), сначала выбиваем 1-блочную пробку, иначе 1 шаг стены наружу.
    if (stuck >= 2 && (out.plugBreaks || 0) < 2 && !ctl.aborted) {
      out.plugBreaks = (out.plugBreaks || 0) + 1
      try {
        const inv = bot.inventory?.items?.() || []
        const pickToUse = inv.find((i: any) => /^(stone|wooden|golden)_pickaxe$/.test(i.name)) ||
          inv.find((i: any) => /^(iron|diamond|netherite)_pickaxe$/.test(i.name) && ((i.maxDurability || 250) - (i.durabilityUsed || 0)) > 36)
        if (pickToUse && bot.heldItem?.name !== pickToUse.name) await bot.equip(pickToUse, 'hand').catch(() => null)
        // Prefer an exit away from the last observed patrol, including while it is behind
        // the shelter wall. A new sighting during the opening takes priority over digging.
        const danger = ([dx, dz]: [number, number]) => BM.riskNear(bot, bot.entity.position.offset(dx, 0, dz))
        const plugDirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]
        plugDirs.sort((a, b) => {
          const left = danger(a), right = danger(b)
          return left.cost - right.cost || (right.nearest ?? Infinity) - (left.nearest ?? Infinity)
        })
        for (const [dx, dz] of plugDirs) {
          if (ctl.aborted || visibleDanger()) break
          if (await openTradingPocketWall(bot, ctl, dx, dz, !!pickToUse, E.seesNow, visibleDanger)) {
            log('seek: вскрыл видимую стенку кармана', { dir: [dx, dz], tool: pickToUse?.name || 'hand' })
            stuck = 0
            break
          }
        }
      } catch {}
    }
    if (bot.entity.position.distanceTo(from) < 1.5) {
      // W189 (w188-l25 s1@18..67м: с 0 кирок на (-125,60,0) seek бесконечно крутил «не сдвинуться с места»):
      // при 0 кирок даём 1 попытку вылезти подставкой блоков (stuck===2), на stuck>=3 выходим быстро с needPick:true!
      const noPickNow = pickSwingsLeft(bot) <= 0
      const stuckLimit = noPickNow ? 3 : 4
      if (++stuck > stuckLimit) {
        if (noPickNow) out.needPick = true
        stopped('не сдвинуться с места' + (out.lastWalk ? `: ${out.lastWalk}` : ''))
        break
      }
    } else { stuck = 0; from = bot.entity.position.clone() }
    BM.observe(bot, true)
    const all = look(), foes = foesOf(all), me = bot.entity.position
    const near = foes.filter(f => f.dist <= seekFoeRadius(f))
    if (near.length) {
      // Вплотную (< 10) уходить спиной поздно ТОЛЬКО при ВИДИМОМ по лучу враге (seen===true): брут догонял в штреке (nbs37-5408).
      // W185 (w184-l25 s1 seq 149/152: foes=0, запомненный за стеной брут в recentMemoryFoes <10 бл. рвал seek за 1.8с):
      // невидимая память брута за стеной НЕ должна мгновенно рвать seek — вместо этого уходим прочь (и вверх из ямы при 0 кирок)!
      const seenNear = near.filter(f => f.seen)
      const closestSeen = seenNear.length ? seenNear.reduce((a, b) => a.dist <= b.dist ? a : b) : null
      if (closestSeen && closestSeen.dist < 10) {
        out.threat = { name: closestSeen.name, pos: closestSeen.pos }
        stopped(`${closestSeen.name} вплотную — не отворачиваюсь`)
        break
      }
      // Прочь от врагов: точка в 24 бл. от их середины (по видимому — путь строит pathfinder по прогруженному миру).
      out.retreats++
      // W20-1: не кружить у брута 380с до TIMEOUT (w19-l2-bastion s1) — после 4 отходов подряд выходить из seek,
      // чтобы кампания отвела тело на 32 бл. к порталу/краю бастиона в чистую зону без брутов!
      if (out.retreats > 4) { stopped(`${near[0].name} мешает торговать здесь — нужно отойти дальше`); break }
      const cx = near.reduce((n, f) => n + f.pos.x, 0) / near.length, cz = near.reduce((n, f) => n + f.pos.z, 0) / near.length
      let dx = me.x - cx, dz = me.z - cz; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l
      log('seek: прочь от врагов', { foes: near.map(f => `${f.name} ${Math.round(f.dist)}${f.seen ? '' : '(mem)'}`) })
      const climbOut = pickSwingsLeft(bot) <= 15 && me.y <= 78
      const awayTarget = me.offset(dx * 24, climbOut ? 8 : 0, dz * 24).floored()
      const r = await walk(bot, ctl, awayTarget, 4, Math.min(15000, Math.max(3000, deadline - gameClock.now() - 20000)), null, !climbOut, null, climbOut, nav)
      out.lastWalk = r.ok ? null : `прочь от врагов: ${String(r.error || '').slice(0, 60)}`
      if (!nav && !r.ok && !ctl.aborted && process.env.ND_SEEK_OWN_EXIT !== '0' && seekBores < 2 && pickSwingsLeft(bot) > 12 && deadline - gameClock.now() > 25000) {
        seekBores++
        const NC: typeof import('../nether-cover') = require('../nether-cover')
        await NC.closedBore(session, ctl, { x: awayTarget.x, z: awayTarget.z }, {
          deadline: Math.min(deadline - 20000, gameClock.now() + 15000), maxSteps: 10, minY: 36
        }).catch(() => null)
      }
      continue
    }
    const zs = zsNow = zones()
    const seen = all.filter(e => e.seen && e.pos && !inZone(e.pos, zs))
    // W140: торговцы не отсекаются зоной avoid/strictAvoid (иначе PiglinBarter livelock: все пиглины в бастионе внутри r=20).
    const pg = tradeableTraders(all, foes, skip)
    if (pg) {
      revisit = null
      const PC: typeof import('./common') = require('./common')
      const cleanJunk = async () => {
        if (typeof PC?.barterFreeSlots === 'function' && typeof PC?.dropBarterJunk === 'function' && PC.barterFreeSlots(bot) < 6) {
          await PC.dropBarterJunk(bot, 6, { awayFrom: pg.pos })
        }
      }
      const confirmed = result => {
        rememberTradeSpot(bot, result.tradeSpot)
        missedLures.clear()
        stuck = 0; from = bot.entity.position.clone(); blind = 0
      }
      const visibleTarget = () => {
        const current = look(), dangers = foesOf(current)
        return underThreat(dangers) ? null : tradeableTraders(current.filter(e => e.id === pg.id), dangers, skip)
      }
      // A failed throw is evidence about this trader and these two cells. A fallback
      // can retry from a new ledge, after the trader moves, or after a confirmed trade.
      const offer = async (range: number, first = false) => {
        if (process.env.ND_SEEK_LURE === '0' || ctl.aborted || gold(bot) <= keep) return false
        const L: typeof import('./lure') = require('./lure')
        const SL: typeof import('../sealed') = require('../sealed')
        await cleanJunk()
        if (countOf(bot, 'gold_ingot') <= keep) await C.unpackGold(session, ctl, Math.min(27, gold(bot) - keep))
        const trader = visibleTarget()
        if (!trader || trader.dist > range || ctl.aborted) return false
        const me = bot.entity.position, to = trader.pos
        const cell = pos => [pos.x, pos.y, pos.z].map(Math.floor).join(',')
        const key = [pg.id, cell(to), cell(me)].join('/')
        if (missedLures.has(key)) return false
        const l = Math.hypot(to.x - me.x, to.z - me.z) || 1
        const forward = first ? 2.5 : Math.min(2.5, Math.max(1.2, l * 0.6))
        const drop = me.offset((to.x - me.x) / l * forward, 0, (to.z - me.z) / l * forward)
        const before = gold(bot)
        const until = Math.min(deadline - 15000, gameClock.now() + (first ? 60000 : 45000))
        const lt = await L.lureTrade(session, ctl, bot, drop, SL.bodyCells(bot)[0], until, keep, want, first ? 12000 : 10000)
        const realSpent = Math.max(0, before - gold(bot))
        const accepted = recordLure(lt, realSpent)
        if (!accepted && lt.tossed) missedLures.add(key)
        if (accepted) confirmed(lt)
        log('seek: приманка', { id: pg.id, dist: Math.round(trader.dist), tossed: lt.tossed, taken: lt.taken,
          realSpent, pearls: lt.pearls, stopped: lt.stopped, s: lt.seconds })
        return accepted > 0
      }
      // On an accessible floor a handover avoids the pickup delay and a failed
      // throw. Keep the lure for a ledge, a blocked path or a worn-out tool.
      const preferLure = !nav || pickSwingsLeft(bot) <= 15
      if (preferLure && pg.dist > 3.5 && pg.dist <= 12 && await offer(12, true)) continue
      out.walks++
      if (pg.dist > (nav ? 3 : 5)) {
        // W130/s5: без кирки проход к самому пиглину на другом уступе часто недоступен.
        // Доходим до дальности GoToWantedItem и заново выбираем торговца по лучу.
        const toLure = pg.dist > 12 && process.env.ND_SEEK_LURE !== '0' && pickSwingsLeft(bot) <= 15
        const stopApproach = toLure ? () => {
          const current = look(), dangers = foesOf(current)
          if (underThreat(dangers) || dangers.some(f => f.dist <= 14)) return true
          return !!tradeableTraders(current.filter(e => e.dist <= 9), dangers, skip)
        } : threatNear
        const r = await walk(bot, ctl, pg.pos.floored?.() || pg.pos, toLure ? 9 : nav ? 2 : 3, 20000, stopApproach, false, zoneCost, false, nav)
        if (toLure && r.ok) continue
        if (!r.ok && r.error !== 'опасность рядом') {
          // W49 (w48-l2-bastion s1: 50 слитков остались при No path через уступ к видимым пиглинам):
          // перед занесением в skip пробуем приманку (lureTrade) для видимого пиглина в <= 15 бл.
          if (await offer(15)) continue
          const trader = visibleTarget()
          log('seek: к пиглину не дошёл', { id: pg.id, fromDistance: pg.dist, nowDistance: trader?.dist, why: r.error })
          if (!trader || pg.dist - trader.dist < 3) skip.add(pg.id)
          continue
        }
        if (!r.ok) continue
      }
      const left = Math.round((deadline - gameClock.now()) / 1000) - 20
      if (left < 20) break
      await cleanJunk()
      await C.unpackGold(session, ctl, Math.min(64, gold(bot) - keep))
      const count = countOf(bot, 'gold_ingot') - keep
      if (count <= 0) { stopped('слитки не распаковались'); break }
      const r: any = await barter(session, ctl, { timeoutSeconds: Math.min(120, left), count,
        ...(nav && {
          adults: () => {
            const current = look(), dangers = foesOf(current)
            return current.filter(e => tradeableTraders([e], dangers, skip))
          },
          move: (to, range, ms) => walk(bot, ctl, to, range, ms, visibleDanger, false, zoneCost, false, nav)
        }),
        stop: visibleDanger, visible: () => look().filter(e => e.seen) })
      await cleanJunk()
      recordPayouts(r)
      out.rounds++
      const directAccepted = r.accepted ?? r.spent ?? 0
      out.spent += directAccepted
      out.unconfirmedGold = (out.unconfirmedGold || 0) + (r.unconfirmed || 0)
      for (const [k, v] of Object.entries<any>(r.gained || {})) out.gained[k] = (out.gained[k] || 0) + v
      log('seek: бартер', { spent: r.spent, pearls: r.pearls, stopped: r.stopped, seconds: r.seconds })
      if (directAccepted) confirmed(r)
      else if (!(await offer(12))) skip.add(pg.id)
      blind = 0
      continue
    }
    // W45 (w44-l2-bastion s1: 64 слитка в сумке, «пиглинов не нашёл» рядом с местом прошлого бартера):
    // 1) если все видимые спокойные пиглины просто в skip, после 2 промахов сбросить skip и попробовать снова;
    // 2) вернуться к последней удачной точке торга (_ndLastTradeSpot), прежде чем бродить вслепую;
    // 3) чередовать короткий шаг 10 бл. и 20 бл., чтобы без кирки (swings=0) не упираться в No path на дальних прыжках.
    if (blind >= 2 && seen.some(e => e.name === 'piglin' && !e.baby && !e.angry && skip.has(e.id))) {
      skipUntil.clear()
      continue
    }
    const retry = revisit && !inZone(revisit, zs) && BM.riskNear(bot, revisit).cost <= 2 ? revisit : null
    revisit = null
    if (retry) {
      // Одна попытка на старое место. Новое подтверждение снова добавит его в память.
      const last = bot._ndLastTradeSpot
      last.earlier = last.earlier.filter(pos => pos !== retry)
      returnedTradeSpot = true
      log('seek: проверяю место прежнего торга', { from: me, to: retry })
    }
    const heard = retry ? null : coverSound || (heardFails < 2 ? all.find(e => e.name === 'piglin' && !e.seen && e.heard) : null)
    let to = retry ?? coverSound?.position ?? (heard ? S.hearPoint(bot, heard.heard) : null)
    if (coverSound) {
      log('seek: проверяю звук у окна', { dir: coverSound.dir, band: coverSound.band })
      coverSound = null
    }
    if (to && inZone(to, zs)) to = null
    const spot = !to && !returnedTradeSpot ? bot._ndLastTradeSpot : null
    if (spot && spot.world === bot.world && gameClock.now() - spot.at < TRADE_SPOT_MS && !inZone(spot.pos, zs)) {
      const sd = me.distanceTo(spot.pos)
      if (sd > 3 && sd <= 48) { to = spot.pos; returnedTradeSpot = true }
    }
    // Сам в зоне бастиона/брутов — сперва прочь из неё (от ближайшей зоны на её радиус + 12).
    const z0 = zs.find(z => inZone(me, [z]))
    if (!to && z0) { const dx = me.x - z0.x, dz = me.z - z0.z, l = Math.hypot(dx, dz) || 1; to = { x: z0.x + dx / l * (z0.r + 12), y: me.y, z: z0.z + dz / l * (z0.r + 12) } }
    // W124/s4: старое наблюдение даёт точку для осмотра. Сделку по-прежнему начинает только pickTrader по лучу.
    let remembered = !!retry || (!!spot && to === spot.pos)
    if (!to && process.env.ND_BARTER_TRADER_MEMORY === '1') {
      const TM: typeof import('../bastion/trader-memory') = require('../bastion/trader-memory')
      const anchor = TM.traders(bot, 48).filter(t => !checkedTraders.has(t.id) && !skip.has(t.id) &&
        t.position.distanceTo(me) > 3 && !inZone(t.position, zs)).sort((a, b) => b.seenAt - a.seenAt)[0]
      if (anchor) { checkedTraders.add(anchor.id); to = anchor.position; remembered = true }
    }
    const pigSeen = () => {
      const current = look(), dangers = foesOf(current)
      return underThreat(dangers) || !!tradeableTraders(current, dangers, skip)
    }
    if (nav && !to) {
      // Пока нет ни цели в поле зрения, ни звука, ни места прежней
      // сделки, ищем новый обзор. Спуск, поворот и выход из кармана
      // входят в один маршрут. На первом контакте управление у торга.
      const { scoutNether } = require('../nether/scout') as typeof import('../nether/scout')
      const anchor = near && !p.strictAvoid && Number.isFinite(p.avoid?.x) && Number.isFinite(p.avoid?.z) ? p.avoid : null
      const r = await scoutNether(session, ctl, {
        block: 'piglin', stepDistance: 20, deadline: deadline - 15000, maxFallHp: 0,
        openView: pickSwingsLeft(bot) > 0 && pickSwingsLeft(bot) <= 15,
        remembered: () => null, scan: () => null, stopIf: pigSeen,
        zoneCost: q => zoneCost(q) + (anchor ? Math.hypot(q.x - anchor.x, q.z - anchor.z) / 48 : 0)
      })
      out.wander += r.legs.length
      if (ctl.aborted) break
      if (r.observed || pigSeen()) continue
      out.lastWalk = r.legs.at(-1)
      stopped('пиглинов не нашёл: ' + r.note)
      break
    }
    if (!to) {
      // W152-P3 + W164 + W193 (w192-l25 s4@27..75м: с 27 слитками ушёл в soul_sand_valley на 160 бл. от бастиона, где пиглины не спаунятся!):
      // по честному экрану F3 проверяем биом под ногами: в не-пиглиновых биомах (soul_sand_valley / basalt_deltas / warped_forest)
      // и при уходе > 48 бл. от известного бастиона тянемся ОБРАТНО к периметру бастиона (вне зон брута), а не глубже в пустой биом!
      const nonPiglinBiome = (() => {
        try {
          const bid = typeof bot.world?.getBiome === 'function' ? bot.world.getBiome(me.floored()) : null
          const bName = String((bid != null && bot.registry?.biomes?.[bid]?.name) || bot.biome || '')
          return /(soul_sand_valley|basalt_deltas|warped_forest)/.test(bName)
        } catch { return false }
      })()
      const distToAvoid = p.avoid && Number.isFinite(p.avoid.x) && Number.isFinite(p.avoid.z)
        ? Math.hypot(me.x - p.avoid.x, me.z - p.avoid.z)
        : 0
      // W198 (w197-l3 s1@64..121м: с 27 слитками ушёл за 230 бл. от бастиона):
      // с >=18 слитками у известного бастиона (!strictAvoid) держимся в продуктивном кольце 24..64 бл. от периметра!
      const holdBastionRing = !!(p.avoid && Number.isFinite(p.avoid.x) && Number.isFinite(p.avoid.z) &&
        !p.strictAvoid && gold(bot) - keep >= 18)
      const returnFromDeadBiome = !!(p.avoid && Number.isFinite(p.avoid.x) && Number.isFinite(p.avoid.z) &&
        ((distToAvoid > 48 && (nonPiglinBiome || blind === 0)) || (holdBastionRing && distToAvoid > 64)) && !p.strictAvoid)
      let startK = dirK
      if ((blind === 0 || returnFromDeadBiome) && p.avoid && Number.isFinite(p.avoid.x) && Number.isFinite(p.avoid.z)) {
        const bruteAtAvoid = BM.spots(bot).some(s => gameClock.now() - s.seenAt < 900000 &&
          Math.hypot(s.assumedPatrolAnchor.x - p.avoid.x, s.assumedPatrolAnchor.z - p.avoid.z) < 40)
        const awayFromAvoid = !returnFromDeadBiome && (!!p.strictAvoid || bruteAtAvoid)
        const dx = awayFromAvoid ? (me.x - p.avoid.x) : (p.avoid.x - me.x)
        const dz = awayFromAvoid ? (me.z - p.avoid.z) : (p.avoid.z - me.z)
        if (Math.hypot(dx, dz) > 4) {
          let best = -Infinity
          for (let k = 0; k < 8; k++) { const dot = DIRS[k][0] * dx + DIRS[k][1] * dz; if (dot > best) { best = dot; startK = k } }
        }
      }
      const pitClimbPre = stuck >= 1 && pickSwingsLeft(bot) <= 15 && me.y <= 78
      const stepLen = blind % 2 === 1 ? 10 : 20
      const wanderDist = nonPiglinBiome ? 32 : (blind >= 4 ? 32 : stepLen)
      const stepDist = pitClimbPre ? 12 : wanderDist
      for (let k = 0; k < 8 && !to; k++) {
        const d = DIRS[(startK + k) % 8], q = { x: me.x + d[0] * stepDist, y: me.y, z: me.z + d[1] * stepDist }
        if (visited.some(v => Math.hypot(v.x - q.x, v.z - q.z) < (stepDist < 15 ? 6 : 12)) || BM.riskNear(bot, q).cost > 2 || inZone(q, zs)) continue
        if (holdBastionRing) {
          const qBastDist = Math.hypot(q.x - p.avoid.x, q.z - p.avoid.z)
          if (qBastDist > 72 && qBastDist >= distToAvoid - 2) continue
        }
        if (near && !returnFromDeadBiome && Math.hypot(q.x - home0.x, q.z - home0.z) > 120) continue
        to = q; dirK = (startK + k + 1) % 8
      }
    }
    const blindLimit = (() => {
      try {
        const bid = typeof bot.world?.getBiome === 'function' ? bot.world.getBiome(me.floored()) : null
        const bName = String((bid != null && bot.registry?.biomes?.[bid]?.name) || bot.biome || '')
        return /(soul_sand_valley|basalt_deltas|warped_forest)/.test(bName) ? 8 : 6
      } catch { return 6 }
    })()
    if (!to || ++blind > blindLimit) { stopped('пиглинов не нашёл'); break }
    visited.push({ x: me.x, z: me.z })
    out.wander++
    // W185 + W189 + W199 (w198-l25 s1@43..46 чернитовая яма без кирки; s4@88..91 высокая крыша бастиона):
    // 1) при 0 кирок в яме (stuck>=1, y<=78) сразу разрешаем подъём подставкой + allow1by1towers на y+6;
    // 2) на высокой крыше (y>=82, где пиглинов нет) тянем цель вниз к y=64..70 (3D цель вместо плоского y=91)!
    const pitClimb = !remembered && stuck >= 1 && pickSwingsLeft(bot) <= 15 && me.y <= 78
    const highRoof = !remembered && !pitClimb && me.y >= 82
    const targetY = pitClimb
      ? Math.min(82, Math.floor(to.y) + 8)
      : (highRoof ? Math.max(64, Math.floor(me.y) - 14) : Math.floor(to.y))
    const walkTarget = { x: Math.floor(to.x), y: targetY, z: Math.floor(to.z) }
    const r = await walk(bot, ctl, walkTarget, 3, 15000, pigSeen, !remembered && !pitClimb && !highRoof, zoneCost, pitClimb, nav)
    if (nav) {
      if (heard) heardFails = r.ok ? 0 : heardFails + 1
      out.lastWalk = r.ok ? null : r.error
      continue
    }
    // W199 (w198-l25 s1@(-82,43..46,44) без кирки: walk вернул No path из 2–3-бл. ямы):
    // если при pitClimb без кирки и без угрозы рядом pathfinder не вышел из ямы — безопасно поднимаемся столбом на 2 бл.!
    if (!r.ok && pitClimb && me.y <= 74 && !threatNear() && !ctl.aborted && bot.entity.position.distanceTo(from) < 1.5) {
      try {
        const build: typeof import('../build') = require('../build')
        const pack: typeof import('../pack') = require('../pack')
        const haveBlocks = typeof pack?.buildCount === 'function' ? pack.buildCount(bot, 'the_nether') : 0
        if (haveBlocks >= 12 && typeof build?.towerUp === 'function') {
          const tu = await build.towerUp(bot, ctl, 2, { sneak: true, fast: true }).catch(() => ({ ok: false, placed: 0 }))
          if (tu?.placed > 0) log('seek: подъём из ямы без кирки (towerUp)', { y0: Math.floor(me.y), y1: Math.floor(bot.entity.position.y), placed: tu.placed })
        }
      } catch {}
    }
    if (heard) { if (r.ok) heardFails = 0; else heardFails++ }
    out.lastWalk = r.ok ? null : `${z0 ? 'из зоны' : heard ? 'на звук' : 'обход'} → ${Math.floor(to.x)},${Math.floor(to.z)}: ${String(r.error || '').slice(0, 60)}`
    // W18-1 + W42 + W49 + W164: короткий пробой closedBore — до 3 раз при запасе кирки > 12 взмахов (в т.ч. к слышимому пиглину за углом <= 14 бл.!).
    const heardCloseBlocked = !!heard && !r.ok && Math.hypot(to.x - me.x, to.z - me.z) <= 14
    if (!r.ok && r.error !== 'опасность рядом' && process.env.ND_SEEK_OWN_EXIT !== '0' && seekBores < 3 && pickSwingsLeft(bot) > 12 && (bot.entity.position.distanceTo(from) < 1.5 || heardCloseBlocked || retry) && !ctl.aborted) {
      seekBores++
      const NC: typeof import('../nether-cover') = require('../nether-cover')
      // Прежняя площадка бывает этажом выше. Учитываем высоту и оставляем запас на выход.
      const stepBudget = retry ? Math.max(0, Math.floor(((require('../tunnel') as typeof import('../tunnel')).lowUses(bot) - 12) / 2)) : 6
      if (retry && !stepBudget) continue
      const br: any = await NC.closedBore(session, ctl, retry ? retry.floored() : { x: Math.floor(to.x), z: Math.floor(to.z) }, {
        ...(retry ? { arrivalRadius: 3 } : {}),
        ...(me.y >= 82 && !retry ? { descendFirst: 4 } : {}),
        deadline: Math.min(deadline - 15000, gameClock.now() + (retry ? 30000 : 15000)), maxSteps: Math.min(48, stepBudget), minY: 36,
        onOpen: async () => {
          const current = look(), dangers = foesOf(current)
          return { seen: !!tradeableTraders(current, dangers, skip), threat: underThreat(dangers) }
        },
        stop: v => !!(v && (v.seen || v.threat))
      }).catch(e => ({ ok: false, why: e.message }))
      log('seek: пробой из стены (closedBore)', { to: { x: Math.floor(to.x), z: Math.floor(to.z) }, ok: br.ok, moved: br.moved, dug: br.dug, why: br.why })
      if (!br.ok) out.lastWalk += ` | пробой: ${String(br.why || '').slice(0, 40)}`
    }
    if (!r.ok && r.error !== 'опасность рядом') {
      dirK = (dirK + 1) % 8
      // W59 (w58-l2-bastion s1@9..17м): непроходимый обрыв/стена каньона (No path без сдвига) не должен сжигать лимит обхода blind за 20с!
      if (bot.entity.position.distanceTo(from) < 1.5 && failedDirRetries < 6 && deadline - gameClock.now() > 45000) {
        failedDirRetries++
        blind = Math.max(0, blind - 1)
      }
    }
  }
  // W20-1 + W59: учесть реальную убыль золота только если бот ЖИВ (при смерти пустой рюкзак не считается «слитков пиглинам 72»!).
  const bagSpent = (bot.health ?? 0) > 0 ? Math.max(0, gold0 - gold(bot)) : 0
  out.goldSpent = bagSpent
  const bagDiff = typeof countItems === 'function' && typeof diffItems === 'function' ? diffItems(bag0, countItems(bot)) : {}
  for (const [k, v] of Object.entries<any>(bagDiff)) {
    if (v > 0 && k !== 'gold_ingot' && k !== 'gold_block' && (out.gained[k] || 0) < v) out.gained[k] = v
  }
  out.pearls = countOf(bot, 'ender_pearl') - out.pearls0
  out.ingotsLeft = gold(bot)
  const last = bot._ndLastTradeSpot
  if (out.spent > 0 && last?.world === bot.world && last?.pos && last.at >= t0) {
    const { x, y, z } = last.pos
    out.tradeSpot = { x, y, z, at: last.at }
  }
  if (!ctl.aborted && !out.spent && out.wander && last?.earlier?.length && last.world === bot.world &&
      out.ingotsLeft > keep && (bot.health ?? 0) > 0) last.dry = bot.entity.position.clone()
  out.seconds = Math.round((gameClock.now() - t0) / 1000)
  out.note = `Поиск торговцев: сделок ${out.spent} слитков за ${out.rounds} раундов, жемчуга +${out.pearls}; ${out.stopped || 'время'}`
  return out
}

'use strict'
import * as gameClock from '../game-clock'
import { sleep } from '../movement'
import { itemNamed, countOf, countItems, diffItems } from '../items'
import * as worlds from '../worlds'
import * as BF from '../barter-flow'
import { clamp, meta, seesMob, walkTo, pickUp, log, barterFreeSlots, dropBarterJunk } from './common'
import { watchBarterLoot } from './receipts'

const GOLD_ARMOR = ['golden_helmet', 'golden_chestplate', 'golden_leggings', 'golden_boots']
const ARMOR_SLOT = { golden_helmet: 5, golden_chestplate: 6, golden_leggings: 7, golden_boots: 8 }
const DEST = { golden_helmet: 'head', golden_chestplate: 'torso', golden_leggings: 'legs', golden_boots: 'feet' }
const ADMIRE_MS = 119 * 50

// ------------------------------------------------------------------ barter

function wornGold (bot) {
  for (const n of GOLD_ARMOR) {
    const it = bot.inventory.slots[ARMOR_SLOT[n]]
    if (it && it.name === n) return n
  }
  return null
}

// Кто в бастионе опасен при любом золоте (исходники 1.21.11, 2026-09-26):
//   * piglin_brute — золото его не успокаивает, бьёт всегда (13 урона на normal);
//   * hoglin — враждебен всегда.
// И что злит самих пиглинов (PiglinAi.angerNearbyPiglins, ANGER_DURATION 600
// тиков = 30 с): открыть сундук/бочку — тех, кто ВИДИТ (canSee), в ±16;
// сломать блок из #guarded_by_piglins (gold_block, gilded_blackstone, сундук,
// бочка, золотая руда, raw_gold_block) — ВСЕХ в ±16 без проверки взгляда
// (Block.playerWillDestroy → angerNearbyPiglins(…, false)); ударить пиглина.
function bastionThreats (bot) {
  const me = bot.entity.position
  const out = []
  for (const e of ((Object.values(bot.entities) as any[]) as any)) {
    if (!e || !e.position || e.isValid === false) continue
    const d = e.position.distanceTo(me)
    if (e.name === 'piglin_brute' && d <= 20 && seesMob(bot, e)) out.push({ name: e.name, dist: Math.round(d) })
    else if (e.name === 'hoglin' && d <= 12 && seesMob(bot, e)) out.push({ name: e.name, dist: Math.round(d) })
  }
  return out
}

// Клетки, куда дойти ногами (radius 20), и «стоит ли пиглин на такой»: ±1 по
// горизонтали и высоте от его ног.
function reachCells (bot) {
  const { walkable }: typeof import('../walkable') = require('../walkable')
  const set = new Set()
  try { for (const n of walkable(bot, bot.entity.position, { radius: 20, maxNodes: 3000 })) set.add(`${n.pos.x},${n.pos.y},${n.pos.z}`) } catch {}
  return set
}
function reachable (set, pos) {
  const f = pos.floored()
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) {
    if (set.has(`${f.x + dx},${f.y + dy},${f.z + dz}`)) return true
  }
  return false
}

// A per-call override, restored even when an open-site round throws.
async function barter (session, ctl, p: any = {}) {
  const bot=session.bot, previous=bot._ndMobAvoidOnly
  if (p.neutralPath === true || process.env.ND_BARTER_NEUTRAL_PATH === '1') {
    const {DOCTRINE}: typeof import('../flee')=require('../flee')
    bot._ndMobAvoidOnly=new Set(Object.keys(DOCTRINE).filter(n=>n!=='piglin'))
  }
  try { return await barterBody(session,ctl,p) } finally {bot._ndMobAvoidOnly=previous}
}
async function barterBody (session, ctl, p: any = {}) {
  const bot = session.bot
  const move = (target, range, ms) => p.move ? p.move(target, range, ms) : walkTo(bot, ctl, target, range, ms)
  const collect = (radius, ms) => p.collect ? p.collect(radius, ms) : pickUp(bot, ctl, radius, ms, 'barter')
  const t0 = gameClock.now()
  const deadline = t0 + clamp(p.timeoutSeconds ?? 180, 20, 600) * 1000 - 4000
  // An accepted ingot continues to occupy the off hand for 119 ticks. Budget for
  // the return before committing another ingot, including after a long approach.
  const canFinish = () => gameClock.now() + ADMIRE_MS + 1500 <= deadline
  if (worlds.worldOf(bot) !== 'the_nether') {
    return { mode: 'barter', traded: 0, stopped: 'пиглины живут в Аду; в верхнем мире они через 15 с становятся зомби-пиглинами — бартер только там' }
  }
  // Золото на теле — иначе пиглин нападает сам, едва увидит.
  let gold = wornGold(bot)
  if (!gold) {
    const spare = GOLD_ARMOR.map(n => itemNamed(bot, n)).find(Boolean)
    if (!spare) {
      return {
        mode: 'barter',
        traded: 0,
        need: { what: 'golden_helmet', count: 1, have: 0 },
        stopped: 'без золотой брони пиглины нападают сами (PiglinAi.isWearingSafeArmor: хватит одной вещи). Шлем: 5 золотых слитков на верстаке'
      }
    }
    try { await bot.equip(spare, DEST[spare.name]) } catch (e) { return { mode: 'barter', traded: 0, stopped: `не надел ${spare.name}: ${e.message}` } }
    gold = spare.name
  }
  const threats0 = p.adults ? [] : bastionThreats(bot)
  if (threats0.length && !p.force) {
    return { mode: 'barter', traded: 0, threats: threats0, stopped: `рядом ${threats0.map(t => `${t.name} в ${t.dist}`).join(', ')} — эти бьют при любом золоте; отойти от них (или force:true)` }
  }
  const ingots0 = countOf(bot, 'gold_ingot')
  if (!ingots0) return { mode: 'barter', traded: 0, need: { what: 'gold_ingot', count: Math.max(1, p.count ?? 8), have: 0 }, stopped: 'слитков золота нет — меняют только gold_ingot' }
  const toTrade = Math.min(ingots0, Math.max(1, p.count ?? ingots0))
  const before = countItems(bot)
  const hp0 = Math.round(bot.health ?? 20)
  const busy = new Map() // пиглин -> когда вернётся к сделке
  let thrown = 0
  let handed = 0
  let picked = 0
  let stopped = null
  let nobodySince = 0
  let lastPickupAt = 0
  const rememberedDrops: Array<{ name: string; x: number; y: number; z: number }> = []
  const tosses = []
  const VALUABLE_DROP = /^(ender_pearl|potion|splash_potion|obsidian|fire_charge|string|spectral_arrow|arrow)$/
  const dropItemName = (e: any): string => { try { return String(e?.getDroppedItem?.()?.name || '') } catch { return '' } }
  const nearbyValuableDrops = (radius = 8) => {
    const pos = bot.entity.position
    const list = p.visible
      ? p.visible().filter(e => e.name === 'item' && e.dist <= radius).map(e => bot.entities[e.id] || e)
      : (Object.values(bot.entities) as any[]).filter((e: any) => e && e.name === 'item' && e.position && e.position.distanceTo(pos) <= radius)
    return list.filter(e => {
      const nm = dropItemName(e)
      return !nm || VALUABLE_DROP.test(nm)
    })
  }
  const noteDrops = () => {
    rememberedDrops.length = 0
    for (const e of nearbyValuableDrops(12)) {
      if (!e?.position) continue
      rememberedDrops.push({ name: dropItemName(e) || 'item', x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z) })
    }
  }
  if (BF.enabled()) { try { (require('../ne-guard') as typeof import('../ne-guard')).attach(session) } catch {} }
  const cleanBarterJunk = async (awayFrom?: any) => {
    if (typeof barterFreeSlots === 'function' && typeof dropBarterJunk === 'function' && barterFreeSlots(bot) < 6) {
      await dropBarterJunk(bot, 6, awayFrom ? { awayFrom } : {})
    }
  }
  // W32: освободить слоты до начала бартера, чтобы жемчуг и огнестойкость всегда влезали в рюкзак.
  await cleanBarterJunk()

  // Счёт по рюкзаку, а не по броскам: пиглин, занятый прошлым слитком, новый
  // не берёт, и подбор добычи возвращает его нам (первый прогон: брошено 6,
  // в рюкзаке снова 2). Такой слиток бросается ещё раз.
  const spent = () => ingots0 - countOf(bot, 'gold_ingot')
  const pending = new Set<number>()
  const acceptedAt = new Map<number, number>()
  let accepted = 0
  let tradeSpot = null
  const canOffer = pg => !pending.has(pg.id) && pg.equipment?.[1]?.name !== 'gold_ingot'
  const onEquip = pg => {
    if (pending.has(pg.id) && pg.equipment?.[1]?.name === 'gold_ingot' && seesMob(bot, pg)) {
      pending.delete(pg.id)
      acceptedAt.set(pg.id, gameClock.now())
      const { x, y, z } = bot.entity.position
      tradeSpot = { x, y, z, at: gameClock.now() }
      accepted++
    }
  }
  const receipts = watchBarterLoot(bot, acceptedAt, pg => seesMob(bot, pg))
  bot.on?.('entityEquip', onEquip)
  try {
  while (!ctl.aborted && !stopped && canFinish() && spent() < toTrade && thrown < toTrade * 3) {
    const me = bot.entity.position
    if (BF.enabled()) {
      const G: typeof import('../ne-guard') = require('../ne-guard')
      if (G.busy(bot) || G.hot(bot)) { noteDrops(); if (!p.openSite) await G.react(session, ctl); stopped = 'страж прервал бартер'; break }
    }
    // Безопасный периодический подбор ценного лута (жемчуг, огнестойкость, обсидиан) во время цикла, не теряя его при прерывании.
    await cleanBarterJunk()
    if (thrown > 0 && gameClock.now() - lastPickupAt >= 2000 && !p.stop?.() && (p.adults || !bastionThreats(bot).length)) {
      const valuable = nearbyValuableDrops(8)
      if (valuable.length) {
        await cleanBarterJunk()
        lastPickupAt = gameClock.now()
        picked += await collect(8, 2000)
        if (ctl.aborted || p.stop?.()) { noteDrops(); stopped = 'открытое место: угроза'; break }
      }
    }
    // Только те, до кого дойти ногами (заливка walkable): в бастионе пиглины
    // за стенами и на других этажах — к ним walkTo не доходил, слиток летел
    // броском, и его никто не брал (лаборатория бастиона, 2026-09-28: 188 с,
    // 20 бросков, 3 сделки). И не «рукой через стену»: пиглин в загоне за
    // стеной взял 17 слитков, а добыча легла у его ног в загоне (прогон 9).
    if (p.stop?.()) { noteDrops(); stopped = "открытое место: угроза"; break }
    if (spent() <= accepted) pending.clear() // every unaccepted offer was recovered
    const reach = p.adults ? null : reachCells(bot)
    const piglins = (p.adults ? p.adults().map(e=>bot.entities[e.id]).filter(Boolean) : Object.values(bot.entities) as any[]).filter((e : any) => e && e.name === 'piglin' && e.position && e.isValid !== false &&
      !meta(bot, e, 'baby') && canOffer(e) && e.position.distanceTo(me) <= 16 && seesMob(bot, e) && (busy.get(e.id) || 0) < gameClock.now() &&
      (p.adults || reachable(reach, e.position)) && (!BF.enabled() || BF.ready(bot, e, busy)))
      .sort((a: any, b: any) => a.position.distanceTo(me) - b.position.distanceTo(me))
    // W18-1: если ногами не дойти (уступ/разрыв пола 1 бл. в бастионе), но взрослый не злой пиглин виден в <= 7 бл.
    // и брутов рядом нет — бросить слиток к нему (PiglinAi.GoToWantedItem 9 бл.), а не вставать на 10с с 0 сделок.
    const tossFallback = !piglins.length && !p.adults && !bastionThreats(bot).length
      ? (Object.values(bot.entities) as any[]).filter((e: any) => e && e.name === 'piglin' && e.position && e.isValid !== false &&
          !meta(bot, e, 'baby') && canOffer(e) && e.position.distanceTo(me) <= 7 && seesMob(bot, e) && (busy.get(e.id) || 0) < gameClock.now() &&
          (!BF.enabled() || BF.ready(bot, e, busy)))
          .sort((a: any, b: any) => a.position.distanceTo(me) - b.position.distanceTo(me))[0] || null
      : null
    if (!piglins.length && !tossFallback) {
      const anyone = p.adults ? p.adults().length > 0 || [...busy.values()].some(t=>t>gameClock.now()) : (Object.values(bot.entities) as any[]).some((e : any) => e && e.name === 'piglin' && e.position && e.position.distanceTo(me) <= 16)
      if (!anyone) { stopped = 'взрослых пиглинов в 16 блоках не вижу'; break }
      // Есть, но ни до кого не дойти (за стеной, на другом этаже), а сделок в
      // работе нет — не ждать до конца срока (лаборатория: 176 с впустую).
      if (!nobodySince) nobodySince = gameClock.now()
      const trading = [...busy.values()].some(t => t > gameClock.now() && t - gameClock.now() < ADMIRE_MS + 1600)
      if (!trading && gameClock.now() - nobodySince > 10000) { stopped = 'пиглины рядом есть, но ни до одного не дойти (стены, другой этаж)'; break }
      // Все заняты разглядыванием — собрать ценную добычу, которую уже бросили к нам (и при BF.enabled()).
      const valuable = nearbyValuableDrops(8)
      if (valuable.length && (p.adults || !bastionThreats(bot).length)) {
        await cleanBarterJunk()
        lastPickupAt = gameClock.now()
        picked += await collect(8, 2500)
      }
      else await sleep(500)
      continue
    }
    nobodySince = 0
    const pg: any = piglins[0] || tossFallback
    const forceToss = !piglins.length && !!tossFallback
    const threats = p.adults ? [] : bastionThreats(bot)
    if (threats.length && !p.force) { stopped = `подошли ${threats.map(t => `${t.name} в ${t.dist}`).join(', ')} — бросаю сделки`; break }
    const ingot = itemNamed(bot, 'gold_ingot')
    if (!ingot) break
    // Вручить (по умолчанию): PiglinAi.mobInteract — правый клик слитком по
    // взрослому, который ничего не разглядывает (canAdmire), кладёт слиток
    // ему в левую руку сразу: без полёта, без 40 тиков задержки подбора
    // брошенного и без малыша, который перехватит слиток и оставит себе.
    // Досягаемость по сущности — 3 блока (entity_interaction_range).
    if (p.how !== 'toss' && !forceToss) {
      if (pg.position.distanceTo(bot.entity.position) > 2.6) {
        await move(pg.position.floored(), 1, Math.min(8000, deadline - gameClock.now()))
      }
      if (ctl.aborted || p.stop?.()) { stopped = "открытое место: угроза"; break }
      if (pg.isValid !== false && bot.entities[pg.id] && pg.position.distanceTo(bot.entity.position) <= 3.2) {
        const had = countOf(bot, 'gold_ingot')
        try {
          await bot.equip(ingot, 'hand')
          const needAim = BF.enabled() || p.openSite || p.adults
          const aim = needAim ? (require('../pick') as typeof import('../pick')).aim(bot, pg) : null
          if (needAim && !aim?.point) { busy.set(pg.id, gameClock.now() + 1000); continue }
          await bot.lookAt(aim ? aim.point : pg.position.offset(0, 1.2, 0), true)
          if (ctl.aborted || p.stop?.()) { stopped = 'открытое место: угроза'; break }
          if (!canFinish()) break
          pending.add(pg.id)
          await bot.activateEntity(pg)
        } catch (e) { stopped = `слиток не вручил: ${e.message}`; break }
        // The player slot and the piglin equipment are separate updates. Keep the
        // offer open until both arrive or a refusal is plausible. A bag delta
        // alone never confirms a trade.
        for (let tick = 0; tick < 30 && !ctl.aborted && pg.isValid !== false; tick++) {
          await sleep(50)
          onEquip(pg)
          if (!pending.has(pg.id) && countOf(bot, 'gold_ingot') < had) break
        }
        const used = had - countOf(bot, 'gold_ingot')
        if (used !== 1 || pending.has(pg.id)) {
          log('бартер: ответ на вручение', { id: pg.id, used, confirmed: !pending.has(pg.id), spent: spent(), accepted })
        }
        if (used > 0 || !pending.has(pg.id)) {
          thrown++
          handed++
          tosses.push({ piglin: pg.id, handed: true })
          busy.set(pg.id, gameClock.now() + ADMIRE_MS + (BF.enabled() ? 150 : 1500))
        } else {
          // Не взял: уже держит золото или злой — к следующему.
          pending.delete(pg.id)
          busy.set(pg.id, gameClock.now() + 4000)
        }
        if (BF.enabled() || piglins.length > 1) continue
        await sleep(ADMIRE_MS)
        await cleanBarterJunk(pg?.position)
        picked += await collect(8, 4000)
        continue
      }
    }
    if (BF.enabled() && p.how !== 'toss' && !forceToss) { busy.set(pg.id, gameClock.now() + 1000); continue }
    // Бросок: не подошёл на 3 блока (стена, лава) или how:'toss' или tossFallback (уступ/разрыв пола ≤7 бл.).
    // Пиглин идёт за предметом только ближе 9 — и только если дойдёт до него.
    if (p.how !== 'toss' && !forceToss && pg.position.distanceTo(bot.entity.position) > 6) { busy.set(pg.id, gameClock.now() + 8000); continue }
    if (!forceToss && pg.position.distanceTo(bot.entity.position) > 4) {
      await move(pg.position.floored(), 3, Math.min(10000, deadline - gameClock.now()))
    }
    if (ctl.aborted || p.stop?.()) { stopped = "открытое место: угроза"; break }
    try {
      await bot.lookAt(pg.position.offset(0, 0.2, 0), true)
      if (!canFinish()) break
      pending.add(pg.id)
      await bot.toss(ingot.type, null, 1)
      thrown++
      tosses.push({ piglin: pg.id, dist: Math.round(pg.position.distanceTo(bot.entity.position) * 10) / 10 })
      busy.set(pg.id, gameClock.now() + ADMIRE_MS + 1500)
    } catch (e) {
      stopped = `слиток не бросил: ${e.message}`
      break
    }
    await sleep(700)
    onEquip(pg)
    // Пиглинов несколько — следующему можно бросать, пока этот разглядывает.
    if (piglins.length > 1) continue
    // Один — ждать его сделки и подобрать то, что он бросил к нам.
    await sleep(ADMIRE_MS)
    await cleanBarterJunk(pg?.position)
    picked += await collect(8, 4000)
  }
  // Последние сделки ещё идут — дождаться и подобрать; при неопасном прерывании запомнить лежащий лут и быстро собрать.
  if (thrown && !ctl.aborted && !p.stop?.() && (p.adults || !bastionThreats(bot).length)) {
    const readyBy = pending.size ? deadline : Math.max(0, ...acceptedAt.values()) + ADMIRE_MS + 1500
    const remaining = Math.min(readyBy, deadline) - gameClock.now()
    if (remaining > 0) await sleep(Math.min(ADMIRE_MS + 1500, remaining))
    await cleanBarterJunk()
    picked += await collect(8, 6000)
  } else if (thrown) {
    noteDrops()
    if (!ctl.aborted && (bot.health ?? 0) >= 10 && !bastionThreats(bot).length && nearbyValuableDrops(6).length) {
      await cleanBarterJunk()
      picked += await collect(6, 1500)
      noteDrops()
    }
  }
  } finally {
    bot.removeListener?.('entityEquip', onEquip)
    receipts.close()
  }
  const got = diffItems(before, countItems(bot))
  const gained: any = {}
  for (const [k, v] of ((Object.entries(got) as [string, any][]) as any)) if (v > 0) gained[k] = v
  const pearls = gained.ender_pearl || 0
  const detail: any = {
    mode: 'barter',
    wearing: gold,
    thrown,
    handed,
    accepted,
    ...(tradeSpot ? { tradeSpot } : {}),
    ...receipts.result,
    unconfirmed: Math.max(0, spent() - accepted),
    picked,
    spent: spent(),
    ingotsLeft: countOf(bot, 'gold_ingot'),
    gained,
    pearls,
    hpLost: Math.max(0, hp0 - Math.round(bot.health ?? 0)),
    tosses: tosses.slice(-8),
    ...(rememberedDrops.length ? { strayDrops: rememberedDrops } : {}),
    seconds: Math.round((gameClock.now() - t0) / 1000)
  }
  if (thrown) log('бартер: учёт вручения и бросков', { offered: thrown, handed, accepted, ...receipts.result,
    unconfirmed: detail.unconfirmed, bagSpent: detail.spent })
  if (stopped) detail.stopped = stopped
  detail.note = `Отдал ${detail.spent} слитк(ов) (бросков ${thrown}), выменял: ${(Object.entries(gained) as [string, any][]).map(([k, v]) => `${k}×${v}`).join(', ') || 'ничего не подобрал'}. ` +
    `Жемчуга ${pearls} (бартер пиглинов ~2.1% на 2–4 шт.; добор эндерменами — только по цене).`
  return detail
}

export { barter }

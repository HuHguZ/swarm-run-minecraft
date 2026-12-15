'use strict'
// Торг приманкой (ND_SEEK_LURE, поток ne 21.10): слитки на пол у drop — пиглин видит золото в 9 бл. и идёт к нему (PiglinAi
// GoToWantedItem 9), берёт, любуется и бросает добычу к видимому игроку (throwItems → NEAREST_VISIBLE_PLAYER). На полу держать
// по одному слитку на свободного взрослого (до 5); подбор добычи — рамкой тела, не-золото в 4 бл. — раз в 8 с с возвратом на
// stand. Стоп: брут/хоглин в виду (20), жемчуг набран, золото кончилось, idleMs никто не берёт.
import * as gameClock from '../game-clock'
import { ADMIRE_MS } from '../barter-flow'
import { countOf } from '../items'
import { barterFreeSlots, isBarterJunkItem, dropBarterJunk } from './common'
import { watchBarterLoot } from './receipts'

const FOES = /^(piglin_brute|hoglin|zoglin)$/
const sleep = ms => new Promise<void>(r => gameClock.setTimeout(r, ms))

function look (bot) {
  const E: typeof import('../perception/eyes') = require('../perception/eyes')
  const C: typeof import('../bastion/take-gold-block') = require('../bastion/take-gold-block')
  const all = E.entities(bot, { radius: 24, rememberMs: 0, hearMs: 0 }).filter(e => e.seen)
  const foes = all.filter(e => (FOES.test(e.name) && e.dist <= 20) || (e.name === 'piglin' && e.dist <= 14 && bot.entities[e.id] && C.aggressive(bot, bot.entities[e.id])))
  const pigs = all.filter(e => e.name === 'piglin' && e.dist <= 16 && bot.entities[e.id] && !C.isBaby(bot, bot.entities[e.id]) && !C.aggressive(bot, bot.entities[e.id]))
  return { foes, pigs }
}

export async function lureTrade (session, ctl, bot, drop, stand, until, keep, wantPearls, idleMs = 30000) {
  const D: typeof import('../drops') = require('../drops')
  const SL: typeof import('../sealed') = require('../sealed')
  const C: typeof import('../bastion/take-gold-block') = require('../bastion/take-gold-block')
  const out: any = { tossed: 0, taken: 0, payouts: 0, delivered: 0, loot: {}, pearls: 0, stopped: null, seconds: 0 }
  const t0 = gameClock.now(), p0 = countOf(bot, 'ender_pearl')
  const gold = () => countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block') - keep
  const startGold = gold()
  const lyingGold = () => D.lying(bot, { radius: 6, from: drop, match: (e, st) => st?.name === 'gold_ingot' }).reduce((n, it) => n + (it.stack?.count || 1), 0)
  const floorBefore = lyingGold()
  const holdingGold = pg => C.offhand(bot.entities[pg.id]) === 'gold_ingot'
  let freeBefore = new Set(look(bot).pigs.filter(pg => !holdingGold(pg)).map(pg => pg.id))
  const acceptedAt = new Map<number, number>()
  let lastTake = gameClock.now(), lastCollect = lastTake
  const hasLighter = () => (bot.inventory?.items?.() || []).some((x: any) => /^(flint_and_steel|fire_charge|flint)$/.test(x.name || ''))
  const wantPickup = (_e: any, st: any) => !st?.name || (st.name !== 'gold_ingot' && (typeof isBarterJunkItem !== 'function' || !isBarterJunkItem(st.name, hasLighter(), bot)))
  const cleanLureJunk = async () => { if (typeof barterFreeSlots === 'function' && typeof dropBarterJunk === 'function' && barterFreeSlots(bot) < 6) await dropBarterJunk(bot, 6, { awayFrom: drop }) }
  // W32: освободить слоты до начала бартера приманкой (w31-l3-fullrun slot-4: 99 слитков → 36/36 мусора → 0 жемчуга).
  await cleanLureJunk()
  const receipts = watchBarterLoot(bot, acceptedAt, pg => look(bot).pigs.some(p => p.id === pg.id))
  try {
  while (!ctl.aborted && gameClock.now() < until) {
    if (countOf(bot, 'ender_pearl') >= wantPearls) { out.stopped = 'жемчуга хватает'; break }
    const v = look(bot)
    if (v.foes.length) { out.stopped = `${v.foes[0].name} ${Math.round(v.foes[0].dist)}`; break }
    await cleanLureJunk()
    const lying = lyingGold()
    const now = gameClock.now()
    const holding = new Set(v.pigs.filter(holdingGold).map(pg => pg.id))
    for (const id of holding) {
      if (freeBefore.has(id) && out.taken < Math.min(out.tossed, startGold - gold()) && now - (acceptedAt.get(id) ?? -Infinity) >= ADMIRE_MS) {
        out.taken++
        acceptedAt.set(id, now)
        const { x, y, z } = bot.entity.position
        out.tradeSpot = { x, y, z, at: now }
        lastTake = now
      }
    }
    freeBefore = new Set(v.pigs.filter(pg => !holding.has(pg.id)).map(pg => pg.id))
    // Missing from the bag or ground is no receipt. A named adult visibly takes the
    // gold into its off hand. Price outstanding offers against free adult hands.
    const outstanding = Math.max(0, startGold - gold() - out.taken)
    const ready = v.pigs.filter(pg => !holding.has(pg.id) && now - (acceptedAt.get(pg.id) ?? -Infinity) >= ADMIRE_MS)
    if (Math.max(lying, outstanding) < Math.min(5, ready.length) && gold() > 0) {
      if (countOf(bot, 'gold_ingot') - keep < 1 && countOf(bot, 'gold_block')) await C.unpackGold(session, ctl, keep + 27)
      const it = bot.inventory.items().find(x => x.name === 'gold_ingot')
      if (it) { try { await bot.lookAt(drop.offset(0, 0.3, 0), true); await bot.toss(it.type, null, 1); out.tossed++ } catch {} }
    }
    if (gold() <= 0 && out.taken >= startGold && now - lastTake >= ADMIRE_MS) { out.stopped = 'золото кончилось'; break }
    if (gameClock.now() - lastTake > idleMs) { out.stopped = `слитки не берут ${Math.round(idleMs / 1000)} с`; break }
    if (gameClock.now() - lastCollect > 8000) {
      lastCollect = gameClock.now()
      await cleanLureJunk()
      await D.collect(bot, ctl, { radius: 4, timeoutMs: 2500, match: wantPickup }).catch(() => null)
      if (!SL.bodyCells(bot)[0].equals(stand)) await C.walkGoal(session, ctl, new C.goals.GoalBlock(stand.x, stand.y, stand.z), 6000, { dig: false })
    }
    await sleep(500)
  }
  const reclaim = !ctl.aborted && !look(bot).foes.length
  if (reclaim) {
    await cleanLureJunk()
    await D.collect(bot, ctl, { radius: 4, timeoutMs: 3000,
      match: (e, st) => wantPickup(e, st) || st?.name === 'gold_ingot' }).catch(() => null)
  }
  } finally {
    receipts.close()
  }
  Object.assign(out, receipts.result)
  out.unconfirmed = Math.max(0, startGold - gold() - out.taken)
  out.floorAfter = lyingGold()
  out.missing = Math.max(0, out.unconfirmed - Math.max(0, out.floorAfter - floorBefore))
  out.pearls = countOf(bot, 'ender_pearl') - p0
  out.seconds = Math.round((gameClock.now() - t0) / 1000)
  return out
}

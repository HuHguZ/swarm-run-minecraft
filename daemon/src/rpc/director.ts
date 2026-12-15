'use strict'
// RPC демона — средний слой: обстановка, бегство от огня, директор.
// Фабрика методов над контекстом демона (rpc/context.ts); обработчики перенесены из src/index.ts.
import type { RpcContext } from './context'

function directorMethods ({ session, director }: RpcContext) {
  return {
    // Обстановка глазами директора (director.situation) — для мозга-автомата
    // campaign.js: под крышей ли (порода над головой, а не y<50 — в горах это
    // поверхность), ночь и сумерки, враги с вердиктом assess, кровать, кирка.
    // Только чтение: тело не двигается, текущее намерение не рвётся.
    situation: async (p: { priceHome?: import('../nav/types').Vec3Like } = {}) => session.immediate(async () => {
      const bot = session.require()
      if (process.env.ND_NE_NO_GIVEUP === '1') (require('../nether-no-giveup') as typeof import('../nether-no-giveup')).trackNetherBody(bot, session.journal)
      const s = require('../director').situation(director)
      const f = s.fight
      // Удары кирок: шапка состояния даёт штуки, а две стёртые кирки — это не
      // запас (кампания 2026-09-26: «кирок 2», а ударов 42 на обе, и штрек встал).
      const items = require('../items')
      const picks = items.toolStatus(bot, 'pickaxe')
      // Открытое небо — ещё не поверхность: на дне своего колодца небо над
      // головой видно до самого верха (director.situation смотрит только вверх), и
      // кампания на y=-10 считала себя «наверху» — toSurface не лез, а портал
      // строился бы на дне шахты. Стены — соседние столбы через клетку (±2) с
      // породой на 3..8 выше ног хотя бы с трёх сторон (листва и брёвна не в счёт
      // — лес не колодец).
      const feet = bot.entity.position.floored()
      let walls = 0
      for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
        for (let dy = 3; dy <= 8; dy++) {
          const b = bot.blockAt(feet.offset(dx, dy, dz))
          if (b && b.boundingBox === 'block' && !/leaves|log|wood/.test(b.name)) { walls++; break }
        }
      }
      const pit = s.surface && walls >= 3
      // Голова в блоке (гравий сверху): откапывает автопилот (freeIfBuried), и
      // любое копающее намерение поверх него рвёт его взмах («Digging aborted»,
      // mineflayer держит одну задачу копания). Кампания 2026-09-26 на урон
      // удушья звала shelter/dig_down одно за другим и задохнулась («suffocated
      // in a wall»). Мозгу — знать и ждать.
      let buried = false
      try { buried = !!(session.autopilot && session.autopilot.buriedBy(bot)) } catch {}
      return {
        ...s,
        surface: s.surface && !pit,
        pit,
        buried,
        fight: f ? {
          foes: typeof f.foes === 'number' ? f.foes : Array.isArray(f.order) ? f.order.length : 0,
          order: Array.isArray(f.order) ? f.order : [],
          first: f.order && f.order[0] ? f.order[0] : null,
          expectedDamage: typeof f.expectedDamage === 'number' ? f.expectedDamage : 0,
          effectiveHp: f.effectiveHp ?? null,
          ourArmor: f.ourArmor ?? 0,
          verdict: f.verdict || 'чисто',
          text: f.text || ''
        } : null,
        fightText: f ? f.text : null,
        first: f && f.order && f.order[0] ? f.order[0] : null,
        pickLeft: items.toolBudget(bot, 'pickaxe'),
        ...(p?.priceHome && s.dimension === 'the_nether' && process.env.ND_USE_NAV === '1' ? {
          homeRoute: (require('../nav/return-cost') as typeof import('../nav/return-cost')).returnCost(
            bot, p.priceHome, (require('../nether-no-giveup') as typeof import('../nether-no-giveup')).netherPaths(bot))
        } : {}),
        ...(s.dimension === 'the_nether' && (items.countOf(bot, 'gold_ingot') || items.countOf(bot, 'gold_block'))
          ? { traderDistance: (require('../pearls/seek') as typeof import('../pearls/seek')).visibleTraderDistance(bot) } : {}),
        // ND_GRAPH2_BEDS: овцы на виду (глаза, луч) в 32 бл. и не глубже/выше 6 — факт графа sheep_seen (кровати по пути).
        ...(process.env.ND_GRAPH2_BEDS === '1' ? { sheepSeen: (() => { try { return (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 32 })
          .filter(e => e.seen && e.name === 'sheep' && (!e.pos || Math.abs(e.pos.y - bot.entity.position.y) <= 6)).length } catch { return 0 } })() } : {}),
        picks: picks.tools || [],
        // Время суток в тиках (поток route, 03.10): кровать к ночи — заранее, по часам, а не по «сумеркам».
        tod: bot.time && typeof bot.time.timeOfDay === 'number' ? bot.time.timeOfDay : null
      }
    }),
    // Вон из лавы и огня (director.escapeFire): вода из ведра под ноги или прыжок
    // к ближайшему твёрдому полу без лавы. Мозгу-автомату: на урон от огня не
    // «зарываться» — нора в лаве это смерть («tried to swim in lava», 2026-09-26).
    escape_fire: async () => session.runIntent('escape_fire', async ctl => {
      session.require()
      const r = await director.escapeFire(ctl)
      if (r?.status === 'failed') throw new Error(String(r.detail?.why || r.detail?.how || 'не удалось выйти из огня'))
      return (r && r.detail) || r
    }, { timeoutMs: 8000, interruptOn: ['death', 'kicked', 'disconnected'] }),
    director: async (p: any = {}) => session.immediate(async () => {
      const mode = p.mode || 'status'
      if (mode === 'start') return director.start({ goal: p.goal, rules: p.rules })
      if (mode === 'stop') return director.stop()
      if (mode === 'rules') { Object.assign(director.rules, p.rules || {}); return director.status() }
      return director.status()
    })
  }
}

export { directorMethods }

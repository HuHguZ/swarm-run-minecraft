'use strict'
// Штрек к золоту бастиона (sealedGold) — шаги оборота до плана: тело, лава, удары, хп и еда, золотая броня, страж Ада,
// кирки; цели оборота (предсказанное золото и сундуки). Порядок — SG_STEPS в bastion/sealed-gold.ts.
import { foesNear, FOES_RE } from '../tower-scan'
import { log, mobs, seesMob, gameClock, inLava, lavaEscape, lavaEscapeDeep, inOwnTunnel, GOLD_PICK, makeIronPick, countOf, armGold } from '../take-gold-block'
import { eatIfHungry } from '../predict-gold'
import { targetsByBruteHome } from '../brute-risk'
import { hunker, answerAttack, bruteDefense, sealBody } from '../defense'
import { type SealedRun, type SealTick, type Turn, chestTargets } from './state'
import * as HF from '../hyp-focus'

const GOLD_ARMOR_RE = /\bgolden_(helmet|chestplate|leggings|boots)\b/
const BASTION_CLUTTER_RE = /^(polished_blackstone_bricks|cracked_polished_blackstone_bricks|chiseled_polished_blackstone|polished_blackstone|basalt|polished_basalt|smooth_basalt|soul_sand|soul_soil|crimson_roots|warped_roots|weeping_vines|twisting_vines|nether_wart_block|warped_wart_block|crimson_fungus|warped_fungus|quartz|wildflowers|lily_of_the_valley|leaf_litter|magma_block|nether_bricks|nether_brick_fence|nether_brick|bone_meal|rotten_flesh|string_unused)$/
const BASTION_FILLER_RE = /^(netherrack|cobblestone|cobbled_deepslate|blackstone)$/
// Обломки построек занимают отдельные ячейки и не служат сплошной стеной штрека.
const BASTION_TRIM_RE = /_(?:stairs|slab|wall|fence|fence_gate)$/

// W35 (w34-l3-fullrun slot-2@69m: добыл 3 gold_block при забитом 36/36 рюкзаке → 0 поднято; w34-l25-ne-run slot-2: 328 кирпича):
// освободить >= minFree слотов от строительного/пещерного хлама перед копкой золота и лутом сундуков, сохраняя >=64 блоков стройки и все ценности.
export async function freeBastionBag (bot: any, minFree = 3): Promise<number> {
  if (!bot?.inventory || typeof bot.inventory.emptySlotCount !== 'function' || typeof bot.tossStack !== 'function') return 0
  if (bot.inventory.emptySlotCount() >= minFree) return 0
  const items: any[] = bot.inventory.items() || []
  const hasLighter = items.some((i: any) => /^(flint_and_steel|fire_charge|flint)$/.test(i.name))
  const clutter = items.filter((i: any) => BASTION_CLUTTER_RE.test(i.name) || BASTION_TRIM_RE.test(i.name) || (hasLighter && i.name === 'gravel'))
  let dropped = 0
  for (const it of clutter) {
    if (bot.inventory.emptySlotCount() >= minFree) break
    try { await bot.tossStack(it); dropped++ } catch {}
  }
  if (bot.inventory.emptySlotCount() < minFree) {
    const fillers = (bot.inventory.items() || []).filter((i: any) => BASTION_FILLER_RE.test(i.name)).sort((a: any, b: any) => a.count - b.count)
    let totalFillers = fillers.reduce((n: number, i: any) => n + i.count, 0)
    for (const it of fillers) {
      if (bot.inventory.emptySlotCount() >= minFree) break
      if (totalFillers - it.count < 64) continue
      try { await bot.tossStack(it); totalFillers -= it.count; dropped++ } catch {}
    }
  }
  if (dropped > 0) log('штрек: освободил слоты в рюкзаке', { dropped, free: bot.inventory.emptySlotCount() })
  return dropped
}

export async function sgVitals (sg: SealedRun): Promise<Turn> {
  const { bot, session, ctl, st, S, dimension } = sg
  if (session.bot !== bot || !bot.entity || (bot.health ?? 0) <= 0 || bot.game?.dimension !== dimension || bot._ndGuard?.ended) return 'stop'
  if (st.fastSafe && st.stopMining && st.stopMining()) return 'stop'
  if (inLava(bot)) { if (!(await lavaEscape(bot))) await lavaEscapeDeep(bot); return 'next' }
  // Злые пиглины у вскрытого хода (золото касалось двора): сперва ответить — neF-map23-3 02.10: 4 удара и стрела
  // за 5 с, тело планировало следующий ход, 20 → 0 хп («slain by Piglin»). Брут — bruteDefense (столб).
  const ta = gameClock.now()
  // Ответ вернулся сразу (бой с недостижимым стрелком): не крутить тот же ответ без паузы — кольцо без хода часов (nbf55-3818).
  if (await answerAttack(session, ctl, st)) { if (gameClock.now() - ta < 50) await gameClock.sleep(250); return 'next' }
  // Штрек вскрыт, а брут/хоглин уже в 6 бл. (или злой/недавно раздражённый пиглин в 10 бл.: W46 w45-l2-bastion s1@2.3м
  // после 4 золотых блоков получил 15 урона от пиглинов в проломе!) — заложиться до удара.
  const angryPiglinAtBreach = S.exposed && mobs(bot, 'piglin', 10).some(e => seesMob(bot, e) &&
    ((st.lastBreak && gameClock.now() - st.lastBreak < 33000) || e.aggressive || (require('../take-gold-block') as typeof import('../take-gold-block')).aggressive(bot, e)))
  if (S.exposed && inOwnTunnel(bot, S) && (foesNear(bot, 6).some(e => FOES_RE.test(e.name || '') && seesMob(bot, e)) || angryPiglinAtBreach) && await hunker(session, ctl, st, angryPiglinAtBreach ? 'злой пиглин у пролома' : 'враг у пролома')) return 'next'
  // W50 (w49-l2-bastion s1@4.9м (-97,41,42): 4 злых пиглина снесли 15 хп за 1.5с при открытом проломе, пока sgVitals ждал hp<8):
  if (S.exposed && (bot.health ?? 20) < 14 && await hunker(session, ctl, st, 'урон в открытом штреке — закрываюсь')) return 'next'
  // ND_BASTION_HYP_FOCUS: на открытом (план и подход к входу штрека) брут идёт к нам — столб/коробка сейчас, а не после удара:
  // nbf52-5974 — брут виден 10 с, шёл с 12 бл., тело планировало штреки с поверхности конюшен; 12.9 + 9.1, смерть на 2.4 мин.
  // W120/s24: геометрически закрытый ход может делить карман с брутом.
  // Вблизи проверяем луч даже внутри своего хода (та же граница, что в bruteDefense).
  const bruteRange = HF.on() && (!inOwnTunnel(bot, S) || S.exposed) ? 16 : 3.5
  if (mobs(bot, 'piglin_brute', bruteRange).some(e => seesMob(bot, e)) && await bruteDefense(session, ctl, st)) return 'next'
  // W64 (w63-l25-ne-run s1@31.5м (-106,35,45): добыл 5 gold_block, но продолжил копать 6-й до hp4 → TACTICAL → 6 тиков смерть от пиглина в ne_burrow!):
  // при hp<13 во время копки золота/злости пиглинов сразу укрываемся и отхиливаемся; если hp<11 — закрываемся и выходим до нового вскрытия.
  const goldMiningActive = st.blocks > 0 || !!(st.lastBreak && gameClock.now() - st.lastBreak < 35000) || mobs(bot, 'piglin', 12).length > 0
  if ((bot.health ?? 20) < 13 && goldMiningActive) {
    if (S.exposed || mobs(bot, 'piglin', 10).length > 0) {
      await hunker(session, ctl, st, 'урон при копке золота — укрываюсь и отхиливаюсь').catch(() => false)
    }
    await eatIfHungry(session, ctl)
    if ((bot.health ?? 20) < 11) {
      if (S.exposed) await hunker(session, ctl, st, 'мало хп при копке золота — закрываюсь до выхода').catch(() => false)
      S.fails.push('хп')
      return 'stop'
    }
  }
  if ((bot.health ?? 20) < 8) {
    await eatIfHungry(session, ctl)
    if ((bot.health ?? 20) < 8) {
      // W41 (w40-l2-bastion s1@6.4м): при выходе по низкому хп сначала закрыть проём/укрыться, чтобы пиглин не добил на открытом.
      if (S.exposed) await hunker(session, ctl, st, 'мало хп в штреке — закрываюсь до выхода').catch(() => false)
      S.fails.push('хп')
      return 'stop'
    }
  }
  await eatIfHungry(session, ctl)
  if (typeof bot.inventory?.emptySlotCount === 'function' && bot.inventory.emptySlotCount() <= 1) {
    await freeBastionBag(bot, 3).catch(() => 0)
  }
  // Без золотой брони: первое золото (сундук, блок) — сразу в броню, пока тело в закрытом штреке (верстак встаёт внутри), а не
  // после всего захода (ревью Codex 14.10): дальше пиглины к нам нейтральны, и вскрытия/бартер не под их ударами.
  // W68: если 1-й золотой блок / >=4 слитка уже в сумке, но штрек открыт (S.exposed) — сначала немедленно запечатать проём
  // через sealBody и сразу скрафтить/надеть golden_boots!
  const hasGoldForBootsNow = !!st.goldless && (
    (typeof countOf === 'function' && countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block') + Math.floor(countOf(bot, 'gold_nugget') / 9) >= 4) ||
    GOLD_ARMOR_RE.test((bot.inventory?.items?.() || []).map(i => i.name).join(' '))
  )
  if (st.goldless && hasGoldForBootsNow && S.exposed && typeof sealBody === 'function' && !ctl.aborted) {
    await sealBody(bot, S).catch(() => null)
    S.exposed = sg.SL.exposure(bot, S.own).length > 0
  }
  if (st.goldless && !S.exposed && hasGoldForBootsNow && (inOwnTunnel(bot, S) || foesNear(bot, 10).length === 0)) {
    if (await armGold(session, ctl)) { st.goldless = false; log('штрек: золотая броня из первого золота', { ingots: countOf(bot, 'gold_ingot'), blocks: countOf(bot, 'gold_block') }) }
  }
}

export async function sgGuard (sg: SealedRun): Promise<Turn> {
  const { bot, session, ctl, st, S, SL } = sg
  // Кирки в штреке: каменные кончились — фильтр бастиона пускал железную на чернокамень и незерак, она стиралась, и
  if (process.env.ND_GUARD !== '0') {
    const G: typeof import('../../ne-guard') = require('../../ne-guard')
    const h = G.hot(bot, { near: 5 })
    if (h) {
      const rr = await G.react(session, ctl, { force: h, onOwn: cells => { for (const k of cells) S.own.add(k) } })
      if (rr.cancelled || ctl.aborted || session.bot !== bot) return 'stop'
      if (rr.acted !== false) {
        S.exposed = SL.exposure(bot, S.own).length > 0
        log('штрек: страж', { why: h.why, how: rr.how, hp: Math.round(bot.health ?? 0) })
        return 'next'
      }
    }
  }
  {
    const TN: typeof import('../../tunnel') = require('../../tunnel')
    if (TN.lowPicks(bot) === 0) {
      const made = await TN.restockPicks(session, ctl, 3, {
        onCraftError: (item, why) => log('штрек: не пополнил кирки', { item, why })
      }).catch(e => { log('штрек: не пополнил кирки', { why: e.message }); return 0 })
      log('штрек: каменные кирки', { made })
      // W31 (w30-l25-ne-run s1@21m: внутри бастиона с oak_planks×8 + crafting_table×1 и 0 булыжника сломалась последняя
      // stone_pickaxe → выход из бастиона без золота!): если камня в рюкзаке нет, но есть доски/палки, крафтим
      // 1 аварийную wooden_pickaxe — она добудет 3 blackstone прямо из стен бастиона под 3 каменные кирки!
      if (TN.lowPicks(bot) === 0 && !ctl.aborted) {
        try {
          const actions: typeof import('../../actions') = require('../../actions')
          const planks = bot.inventory.items().filter((i: any) => /_planks$/.test(i.name)).reduce((n: number, i: any) => n + i.count, 0)
          const sticks = countOf(bot, 'stick')
          const needStickPlanks = sticks >= 2 ? 0 : 2
          if (planks >= 3 + needStickPlanks) {
            if (sticks < 2) await actions.craft(session, ctl, { item: 'stick', count: 4 }).catch(() => null)
            const wRes: any = await actions.craft(session, ctl, { item: 'wooden_pickaxe', count: 1 }).catch(() => null)
            log('штрек: аварийная деревянная кирка', { ok: !!(wRes && !wRes.error && TN.lowPicks(bot) > 0), planks, sticks })
          }
        } catch {}
      }
    }
    // W23: если каменные кирки кончились (и не докрафтились) и штрек упёрся в резерв железной кирки ('no-pick:'),
    // просим пополнение кирок (st.supplyNeeded = true), чтобы кампания не считала это сухим заходом и не закрыла бастион!
    if (TN.lowPicks(bot) === 0 && (S.fails || []).some((f: any) => /no-pick:/.test(String(f)))) {
      st.supplyNeeded = true
      log('штрек: каменные кирки кончились, железная в резерве под золото — нужно пополнение', { highUses: TN.highPickUses(bot) })
      return 'stop'
    }
    // W47 (w46-l2-bastion s1@15..25м: добыл 8 золотых блоков = 72 сл., сломал обе кирки и замуровался в тоннеле!):
    // при >= 36 слитков (4+ блока золота) и суммарном остатке всех кирок <= 28 взмахов сразу завершаем копку золота
    // и выходим в бартер с целой киркой (резерв >= 20 взмахов на exitTunnel и будку/окно торга).
    const bagGoldTotal = typeof countOf === 'function'
      ? countOf(bot, 'gold_ingot') + 9 * countOf(bot, 'gold_block')
      : (bot?.inventory?.items?.() || []).reduce((n: number, i: any) => n + (i?.name === 'gold_ingot' ? (i.count || 0) : i?.name === 'gold_block' ? 9 * (i.count || 0) : 0), 0)
    const totalPickSwings = (typeof TN.lowUses === 'function' ? TN.lowUses(bot) : 0) + (typeof TN.highPickUses === 'function' ? TN.highPickUses(bot) : 0)
    if (bagGoldTotal >= 36 && totalPickSwings <= 28) {
      log('штрек: золота достаточно, берегу последние взмахи кирки на выход и бартер', { gold: bagGoldTotal, swings: totalPickSwings })
      st.sealedDone = true
      return 'stop'
    }
    if (!bot.inventory.items().some(i => GOLD_PICK.test(i.name)) && !st.chestsOnly) {
      const made = await makeIronPick(session, ctl).catch(() => false)
      log('штрек: железная кирка', { made, ingots: countOf(bot, 'iron_ingot'), nuggets: countOf(bot, 'iron_nugget') })
      if (!made) { S.fails.push('нет железной кирки'); return 'stop' }
    }
    // Свои клетки тела после крафта (верстак мог сдвинуть тело на клетку).
    const bc = [bot.entity.position.floored(), bot.entity.position.floored().offset(0, 1, 0)]
    if (bc.some(v => S.own.has(SL.keyV(v)))) for (const v of bc) { const b = bot.blockAt(v); if (b && b.boundingBox === 'empty') S.own.add(SL.keyV(v)) }
  }
}

export async function sgTargets (sg: SealedRun, tk: SealTick): Promise<Turn> {
  const { bot, session, st, S } = sg
  // Предсказания, уже выкопанные попутно (штрек прошёл сквозь них), — снять.
  for (const [k, v] of [...st.pred.entries()]) { const b = bot.blockAt(v.pos); if (b && b.boundingBox === 'empty' && S.own.has(k)) st.pred.delete(k) }
  for (const [k, g] of st.gold) if (!st.pred.has(k) && !S.own.has(k)) st.pred.set(k, { pos: g.pos, piece: 'видно', rank: 0 })
  // Без железной кирки (st.chestsOnly) — только сундуки: золото ей не взять, а железо в сундуках есть.
  // Цели в 6 бл. от дома брута копии — не трогать (S1d s1d-N-2: сундук у брута, 2 удара за секунду, смерть на 7-й мин).
  const BH6 = (require('../../nether-route') as typeof import('../../nether-route')).bruteSpots(session)
  // ND_NE_BRUTE_POSTS=1 (поток ne 21.10, выкл.): посты брутов, увиденные глазами (brute-memory: где видел и где увидел впервые), — тоже
  // дома брутов; цели в 10 бл. от них — последними (b86-int2-s21: брут на валу 36,74,22 виден с прибытия, штрек к целям рядом — 13 + 9).
  let postsFar = (list, _posOf) => list
  if (process.env.ND_NE_BRUTE_POSTS === '1') {
    const BM: typeof import('../../brute-memory') = require('../../brute-memory')
    const posts = BM.spots(bot).flatMap(b => [[b.x, b.y, b.z], [b.assumedPatrolAnchor.x, b.assumedPatrolAnchor.y, b.assumedPatrolAnchor.z]])
    // И посты шаблона (маркеры брутов кусков гипотезы в фокусе): b86-int1-s22 — сундук стены 35,35,28, маркер брута 35,35,30, брут не был виден
    // до удара (13 + 9). Без фокуса — всех гипотез.
    const bp: typeof import('../../bastion-pieces') = require('../../bastion-pieces')
    const fh = HF.on() ? HF.focus(st) : null
    for (const c of st.pieces || []) if (!fh || !c.hyp || c.hyp === fh) for (const v of bp.brutesOf(c)) posts.push([v.x, v.y, v.z])
    if (!(st.pieces || []).length) for (const v of HF.brutePosts(bot)) posts.push([v.x, v.y, v.z])
    const near = (p) => (require('../brute-risk') as typeof import('../brute-risk')).nearBruteHome(p, posts, 10)
    postsFar = (list, posOf) => { const f = list.filter(t => !near(posOf(t))); return f.length ? f : list }
  }
  const gear6 = (require('../../assess') as typeof import('../../assess')).gearOf((bot.inventory.slots || []).slice(5, 9))
  if (HF.on()) {
    HF.focus(st)
    // W40: если st.pred восстановлен из MEMO без wall/hyp, пересобираем гипотезы из HF.remember до фильтрации, иначе sgTargets отсеет 100% целей!
    if (!st.focusHyp && st.pred.size > 0) {
      ;(require('../sealed-gold') as typeof import('../sealed-gold')).rememberStarts(bot, st, [])
      HF.focus(st)
    }
  }
  const preds = st.chestsOnly ? [] : targetsByBruteHome(postsFar([...st.pred.entries()].filter(([k, v]) => (st.skip.get(k) || 0) < gameClock.now() && HF.predAllowed(st, v)), ([, v]) => v.pos), ([, v]) => v.pos, BH6, bot.health ?? 20, gear6)
  const chestsT = postsFar(chestTargets(st).filter(c => HF.chestAllowed(st, st.chestSeen.get(c.k))), c => c.pos)
  if (!preds.length && !chestsT.length) return 'stop'
  const chestsOk = targetsByBruteHome(chestsT, c => c.pos, BH6, bot.health ?? 20, gear6)
  if (!preds.length && !chestsOk.length) return 'stop'
  // W50 + W53 (treasure 0/30: entrance_0 на y=69 давал minTargetY=69, из-за чего tryAscendToGold НИ РАЗУ не поднимался
  // к 12 сухим блокам top_wall на y=86..93 над лавовыми водопадами mid_wall y=71..72!):
  // сначала планируем верхние сухие блоки treasure (y>=80: top_wall×12 + mid_wall×2 = 14 блоков без лавы!), потом entrance_0, потом centers.
  const hasTreasureCenter = preds.some(([, v]) => /^treasure\/bases\/centers\//.test(v?.piece || ''))
  const dryTreasurePreds = hasTreasureCenter ? preds.filter(([, v]) => !/^treasure\/bases\/centers\//.test(v?.piece || '')) : []
  const activePreds = dryTreasurePreds.length ? dryTreasurePreds : preds
  const upperTreasurePreds = dryTreasurePreds.filter(([, v]) => (v?.pos?.y ?? 0) >= 80)
  const finalPreds = upperTreasurePreds.length ? upperTreasurePreds : activePreds
  // W59 (w58-l2-bastion s2@y83: с железной киркой и золотой бронёй отвлёкся на открытый сундук стены → 2 слитка,
  // 5 злых пиглинов, TACTICAL hp10, flee и слив 46 взмахов вместо 12 сухих блоков золота top_wall рядом!):
  // когда уже есть top_wall (y>=80), железная кирка и золотая броня — идём сразу за 12 блоками золота, без обходных сундуков!
  const activeChests = upperTreasurePreds.length
    ? (st.chestsOnly || st.goldless ? chestsOk.filter(c => c.pos.y >= 78) : [])
    : (dryTreasurePreds.length ? chestsOk.filter(c => c.pos.y >= 55) : chestsOk)
  tk.minRank = finalPreds.length ? Math.min(...finalPreds.map(([, v]) => v.rank || 0)) : 0
  tk.tg = [...finalPreds.map(([k, v]) => ({ k, pos: v.pos, ...(process.env.ND_BASTION_GOLD_EVIDENCE === '1' ? { rank: v.rank || 0 } : {}) })), ...activeChests]
}

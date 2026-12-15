'use strict'
import * as gameClock from '../game-clock'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { travelXZ, gotoPath } from '../movement'
import * as worlds from '../worlds'
import { log, bastionNear } from './look'

// Крепость Ада стоит в полосе y 48..70 (NetherFortressStructure:
// moveInsideHeights(random, 48, 70)). Сверху её кирпич закрыт породой: прогон
// 2026-09-25 прошёл прямо над крепостью по y=115 — лучом проверено 473 места,
// видно 0. Поэтому, пока тело выше 80, отрезок целится на 12 ниже (до 64):
// pathfinder сам ищет спуск и копает — ломать блок у жидкости он не станет
// (Movements.dontCreateFlow). Не вышло вниз — тот же отрезок по горизонтали.
// W14-1a: когда каменных/деревянных кирок нет и скрафтить их прямо здесь не из чего (нет верстака/дерева —
// wave13-goal слот 3 держал полную iron_pickaxe 250 прочности и простоял 50 мин на BASTION_SEARCH_SUPPLY),
// разрешаем тратить iron/diamond/netherite кирку до безопасного резерва >= 40 прочности (хватит на золото бастиона).
function makeBastionSearchToolFilter (bot, mcData, filter0?: any) {
  const tunnelMod: typeof import('../tunnel') = require('../tunnel')
  const baseFilter = typeof tunnelMod?.makeToolFilter === 'function'
    ? tunnelMod.makeToolFilter(bot)
    : (item: any) => !item || !/^(iron|diamond|netherite)_pickaxe$/.test(item.name)
  const hasLowPick = () => (bot.inventory?.items?.() || []).some((it: any) => /^(wooden|stone|golden)_pickaxe$/.test(it.name))
  const canCraftLowPick = () => {
    try { return (tunnelMod.pickBudget(bot, mcData)?.craftable || 0) > 0 } catch { return false }
  }
  const envReserve = Number(process.env.ND_BAST_IRON_SPARE)
  // W19-1: 24 прочности железной кирки хватает на 24 блока золота (= 216 слитков),
  // давая +16 взмахов незерака для выхода к следующему бастиону до BASTION_SEARCH_SUPPLY.
  const ironReserve = envReserve > 0 ? envReserve : 24
  const allowHighSpare = (item: any) => {
    if (!item || !/^(iron|diamond|netherite)_pickaxe$/.test(item.name)) return false
    if (hasLowPick() || canCraftLowPick()) return false
    const maxD = item.maxDurability || (item.name === 'iron_pickaxe' ? 250 : item.name === 'diamond_pickaxe' ? 1561 : 2031)
    const rem = maxD - (item.durabilityUsed || 0)
    return rem >= ironReserve
  }
  return (item, block) => (!filter0 || filter0(item, block)) && (baseFilter(item, block) || allowHighSpare(item))
}

export function protectBastionTravelPick(bot, mcData, ctl) {
  const previous = bot._ndToolFilter
  const reserve = bot._ndBastionSearchReserve
  const filter = makeBastionSearchToolFilter(bot, mcData, previous)
  bot._ndToolFilter = filter
  bot._ndBastionSearchReserve = true
  const release = () => {
    if (bot._ndToolFilter === filter) {
      bot._ndToolFilter = previous
      bot._ndBastionSearchReserve = reserve
    }
  }
  ctl.onAbort?.push(release)
  return () => {
    release()
    const index = ctl.onAbort?.indexOf(release) ?? -1
    if (index >= 0) ctl.onAbort.splice(index, 1)
  }
}

// W188 (w187-l25 s3@24.6м: fortress(mode:'bastion') сгорел без FR с hp=20 до hp=4; w187-l3 s2@57.6м: смерть от пиглина
// через 15с после ne_gold_first — ломка nether_gold_ore злит пиглинов в ±16 на 600 тиков игнорируя golden_boots):
// 1) честная проверка горения своего тела без эффекта fire_resistance -> ранний выход при hp <= 12 (или критичном hp <= 10);
// 2) учёт 32с окна агра пиглинов после добычи золотой руды (_ndGoldAngerUntil).
function goldAngerActive (bot): boolean {
  return !!(bot && typeof bot._ndGoldAngerUntil === 'number' && gameClock.now() < bot._ndGoldAngerUntil)
}
function isBurningNoFireRes (bot): boolean {
  if (!bot?.entity) return false
  let burning = !!(bot.entity.onFire || bot.entity.isOnFire || (((bot.entity.metadata?.[0] ?? 0) & 0x01) !== 0))
  if (!burning && typeof bot.blockAt === 'function' && bot.entity.position) {
    try {
      const f = bot.entity.position.floored()
      const b0 = bot.blockAt(f)
      const b1 = bot.blockAt(f.offset(0, 1, 0))
      if ((b0 && /^(fire|soul_fire|lava|flowing_lava)$/.test(b0.name)) ||
          (b1 && /^(fire|soul_fire|lava|flowing_lava)$/.test(b1.name))) burning = true
    } catch {}
  }
  if (!burning) return false
  try {
    const pot = require('../blaze/potions') as typeof import('../blaze/potions')
    if (typeof pot?.hasEffect === 'function' && pot.hasEffect(bot, 'fire_resistance')) return false
  } catch {}
  return true
}
function needsBurnBail (bot): boolean {
  if (!bot) return false
  const hp = typeof bot.health === 'number' ? bot.health : 20
  if (hp <= 10) return true
  // W206 (w205-l25 s3@4.4м: fortress(mode:'bastion') прошёл по мосту крепости прямо на Wither Skeleton hp 20→5 → DIED):
  // немедленно прерываем отрезок при активном эффекте Wither ИЛИ при близком/видимом wither_skeleton (<=8 бл.) на hp<=15!
  // Инлайним проверку внутри needsBurnBail, чтобы declSource('needsBurnBail') оставался полностью самодостаточным (W195-5).
  try {
    const effs = bot?.entity?.effects
    if (effs && typeof effs === 'object') {
      const byName = bot?.registry?.effectsByName
      const regWither = byName && (byName.wither || byName.Wither)
      if (regWither && effs[regWither.id]) return true
      for (const ef of Object.values(effs) as any[]) {
        if (ef && (ef.id === 19 || ef.id === 20 || /wither/i.test(String(ef.name || '')))) return true
      }
    }
  } catch {}
  if (hp <= 15 && bot?.entity?.position && bot?.entities) {
    try {
      const me = bot.entity.position
      let seesMobFn: any = null
      try { seesMobFn = (require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).seesMob } catch {}
      for (const e of Object.values(bot.entities) as any[]) {
        if (!e || e === bot.entity || e.name !== 'wither_skeleton' || !e.position) continue
        const d = typeof me.distanceTo === 'function'
          ? me.distanceTo(e.position)
          : Math.hypot(e.position.x - me.x, e.position.y - me.y, e.position.z - me.z)
        if (d > 8) continue
        if (process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg'
          ? seesMobFn?.(bot, e)
          : d <= 4.5 || typeof seesMobFn !== 'function' || seesMobFn(bot, e)) return true
      }
    } catch {}
  }
  // W188 + W197 (w196-l25 s3@17.5м: fortress(mode:'bastion') сгорел до hp=3 под залпом ифрита):
  // ранний выход без Fire Resistance уже на hp <= 14 при горении (оставляет запас на 1–2 тика огня и выход в укрытие).
  if (hp <= 14 && isBurningNoFireRes(bot)) return true
  // W195 (w194-l3 s3@32.1м: без золотой брони fortress дошёл до hp=4 под 3 пиглинами → DIED):
  // без эффективной золотой брони при hp<=12 и видимых/слышимых пиглинах рядом — немедленный выход из разведки в укрытие!
  if (hp <= 12) {
    try {
      const goldWorn = (require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).goldWorn(bot) && !goldAngerActive(bot)
      if (!goldWorn && piglinsAround(bot)) return true
    } catch {}
  }
  return false
}

async function legTo (session, ctl, tx, tz, deadline, { onOpen = null, stop = null, cover = false, strictCover = false, preserveIron = true }: any = {}) {
  const nether: typeof import('../nether') = require('../nether')
  const bot = session.bot
  const rsgNav = process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg' && worlds.worldOf(bot) === 'the_nether'
  if (process.env.ND_USE_NAV === '1' && worlds.worldOf(bot) === 'the_nether') {
    // Защита может закончиться в полёте. Следующий участок, включая
    // закрытый штрек, выбираем от реальной опоры после возврата управления.
    const locks = require('../reflex-lock') as typeof import('../reflex-lock')
    while (!ctl.aborted && gameClock.now() < deadline) {
      if (session.reflex) await locks.wait(session, ctl)
      if (!bot.entity || bot.entity.onGround !== false || bot.entity.isInLava || bot.entity.isInWater) break
      await gameClock.sleep(50)
    }
    if (ctl.aborted || gameClock.now() >= deadline || !bot.entity || bot.entity.onGround === false) {
      return { ok: false, interrupted: true, error: 'нет опоры или управление прервано' }
    }
  }
  if (worlds.worldOf(bot) === 'the_nether' && needsBurnBail(bot)) {
    return { ok: false, burnAbort: true, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю отрезок` }
  }
  // W197 (w196-l25 s3@17.5м): единый 200мс burn-watch для ВСЕХ веток legTo (closedBore, detour, nether.bore, walkLeg),
  // чтобы ни один 40–60с подвызов внутри fortress(mode:'bastion') не мог сгореть без FR до hp=3!
  const withBurnWatch = async <T>(fn: (sub: any) => Promise<T>): Promise<{ burn: boolean; value: T }> => {
    if (worlds.worldOf(bot) !== 'the_nether') return { burn: false, value: await fn(ctl) }
    const sub: any = { aborted: !!ctl.aborted, onAbort: [] as (() => void)[] }
    const forwardAbort = () => {
      if (sub.aborted) return
      sub.aborted = true
      for (const cb of sub.onAbort) { try { cb() } catch {} }
    }
    ctl.onAbort?.push(forwardAbort)
    let burned = false
    const setInt = typeof gameClock.setInterval === 'function' ? gameClock.setInterval : setInterval
    const clrInt = typeof gameClock.clearInterval === 'function' ? gameClock.clearInterval : clearInterval
    const timer = setInt(() => {
      if (sub.aborted || ctl.aborted) return
      if (needsBurnBail(bot)) {
        burned = true
        forwardAbort()
        try { bot.pathfinder?.setGoal?.(null) } catch {}
      }
    }, 200)
    try {
      const value = await fn(sub)
      if (!burned && needsBurnBail(bot)) burned = true
      return { burn: burned, value }
    } finally {
      clrInt(timer)
      const idx = ctl.onAbort?.indexOf(forwardAbort) ?? -1
      if (idx >= 0) ctl.onAbort.splice(idx, 1)
    }
  }
  // С золотом — тоже штреком у бастиона (48 бл.: бруты бьют при любом золоте, g4-5-1: брут и хоглин у бастиона, смерть за 1.5 с;
  // дальше — к крепости — поверху: штрек над лавовым морем застревал, g7-6-1) и при
  // видимых брутах, хоглинах, гастах.
  // cover — отрезок явно штреком (вызывающий знает причину).
  // ND_GRAPH2_OPEN_WALK=1 (поток graph2 sr27, выкл.): «нет золотой вещи» само по себе — не причина штрека. Пиглины бьют только тех,
  // кого видят (сенсор с лучом, follow 16): штрек — когда они на виду в 24 или слышны ближе 16 (piglinsAround), иначе отрезок ногами,
  // как у спидраннера. Закрытый штрек — 2.3–2.8 взмаха и 1.1–1.4 блока заплат на блок хода (журналы демонов sr27), кирки входа — на 100–150 бл.
  const goldOn = (require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).goldWorn(bot) && !goldAngerActive(bot)
  const lowPick = lowPickWalk(bot)
  // W10-1a: на открытой просматриваемой местности Ада (>= 3 чистых луча >= 8 бл.) без угроз идём поверху первым делом даже при
  // pickBudget >= 260 (wave9-ab слот 1 сжёг 781 незерака закрытым штреком впустую), переходя на closedBore только если путь закрыт
  // породой/обрывом или появилась угроза (пиглины, бруты, хоглины, гасты, ифриты, бастион, крепость).
  const openTerrain = !cover && !strictCover && openTerrainWalkable(bot)
  const canOpen = openWalk() || lowPick || openTerrain
  const seenMobThreat = () => mobThreat(bot, openTerrain && !goldOn, rsgNav)
  const onLavaCliff = !rsgNav && bot?.entity?.position && lavaCliffEdge(bot, { x: tx, z: tz })
  // W165 (w164-l3-fullrun s2@90.8m, s3@37.4m): in dense Crimson Forest (Piglins + Hoglins) without gold armor
  // and with plenty of pick swings (!lowPick), keep closed cover instead of openTerrain walking into Piglin packs.
  const coverNeeded = () => cover || onLavaCliff || (!goldOn && (!canOpen || piglinsAround(bot) || fortressNear(session) || (!lowPick && crimsonForest(bot)) || (!lowPick && !openTerrain && piglinLand(bot)))) || bastionNear(session, bot.entity.position, 48) || seenMobThreat()
  const runCoveredLeg = async (target = { x: tx, z: tz }) => {
    const here = (() => { const p = bot.entity.position; return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` })()
    const stall = bot._ndCoverStall
    if (process.env.ND_GRAPH2_COVER_STALL === '1' && stall?.key === here && stall.n >= 2 && !strictCover) {
      // W60 (w59-l25-ne-run slot-2: trapped at (7,70,78) 4x7.2s because _ndCoverStall short-circuited fortress spawner legs):
      // on fortress/spawner traversal (preserveIron === false), fall through to open walkLeg / nether.bore instead of paralyzing!
      if (preserveIron === false) return null
      await new Promise(r => gameClock.setTimeout(r, 1000))
      return { ok: false, error: `закрытый штрек: ${stall.n} раз без шага с этой клетки — не копаю`, covered: true }
    }
    await keepPicks(session, ctl)
    const d0 = Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z)
    // ND_BASTION_SEARCH_RESERVE=1: preserve the gold-harvesting pick during covered search, as tunnelTo already does.
    const filter0 = bot._ndToolFilter
    const reserve0 = bot._ndBastionSearchReserve
    const rawDig = typeof bot.dig === 'function' ? bot.dig : null
    // W36 (w35-l25-ne-run slot-4@53m на y=88): если тело выше полосы крепости (y > 74), закрытый штрек
    // должен спускаться в полосу мостов крепости (y=48..70), а не идти по потолку на y=88.
    const highDescend = (bot.entity?.position?.y ?? 64) > 74 ? Math.min(12, Math.floor(bot.entity.position.y - 64)) : 0
    const descendFirst = Math.max(inSealedBox(bot) && (ghastHeardNear(bot) || seenMobThreat()) ? 3 : 0, highDescend)
    let c
    try {
      // W30 + W31 (w29-l25-ne-run s4: iron_pickaxe стёрлась о netherrack; w30-l3 s2: при 0 iron_pickaxe ложный BASTION_SEARCH_SUPPLY):
      // резерв железной кирки при разведке в Аду активен только пока в рюкзаке есть железная/алмазная/незеритовая кирка.
      if (process.env.ND_BASTION_SEARCH_RESERVE !== '0') {
        if (preserveIron !== false && !bot._ndPostBarterFortress) {
          const tunnelMod: typeof import('../tunnel') = require('../tunnel')
          // W78 (w77-l3 s4@116м): изношенная до <=4 взмахов iron_pickaxe не держит резерв BASTION_SEARCH_SUPPLY.
          const hasHighPick = () => (bot.inventory?.items?.() || []).some((i: any) => {
            if (!/^(iron|diamond|netherite)_pickaxe$/.test(i?.name || '')) return false
            const max = Number(i.maxDurability)
            const used = Number(i.durabilityUsed ?? 0)
            return !(Number.isFinite(max) && max > 0 && max - used <= 4)
          })
          bot._ndBastionSearchReserve = hasHighPick()
          bot._ndToolFilter = makeBastionSearchToolFilter(bot, session.mcData, filter0)
          // W17-1a + W31: не-кирочные блоки и отсутствие высокой кирки временно снимают флаг резерва, чтобы tools.ts не кидал ложный BASTION_SEARCH_SUPPLY.
          if (rawDig) {
            bot.dig = async function (block: any, ...rest: any[]) {
              const nonPick = typeof tunnelMod?.isNonPickaxeBlock === 'function' && tunnelMod.isNonPickaxeBlock(block, session.mcData)
              const prev = bot._ndBastionSearchReserve
              bot._ndBastionSearchReserve = !nonPick && hasHighPick()
              try { return await rawDig.call(this, block, ...rest) } finally { bot._ndBastionSearchReserve = prev }
            }
          }
        }
      }
      const bwCov = await withBurnWatch(sub => (require('../nether-cover') as typeof import('../nether-cover')).closedBore(session, sub, target, {
        deadline: Math.min(deadline, gameClock.now() + 60000), maxSteps: 24, onOpen, stop, goldOk: () => !piglinsAround(bot), minY: 40,
        ...(descendFirst ? { descendFirst } : {})
      }))
      c = bwCov.value
      if (bwCov.burn) {
        return { ok: false, burnAbort: true, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю штрек`, bored: c?.dug, covered: true, view: c?.view }
      }
    } finally {
      if (rawDig) bot.dig = rawDig
      bot._ndToolFilter = filter0
      bot._ndBastionSearchReserve = reserve0
    }
    if (c.why?.includes('BASTION_SEARCH_SUPPLY:')) {
      // W19-1: в золотой броне на открытой местности без видимых угроз не роняем поиск бастиона на BASTION_SEARCH_SUPPLY,
      // а переходим к открытому шагу поверху (гибкость по цене/риску вместо жёстких ворот).
      if (!strictCover && !cover && goldOn && !seenMobThreat() && (openTerrain || !piglinsAround(bot))) {
        log('закрытый штрек: BASTION_SEARCH_SUPPLY — перехожу на открытый шаг в золотой броне', { why: c.why })
        return null
      }
      // W36 (w35-l25-ne-run slot-2@36m): без золотой брони, но на просматриваемом открытом рельефе без угроз и пиглинов —
      // тоже переходим на открытый шаг поверху, не срываясь в BASTION_SEARCH_SUPPLY / ReturnHomeForSupply.
      if (!strictCover && !cover && !seenMobThreat() && openTerrain && !piglinsAround(bot)) {
        log('закрытый штрек: BASTION_SEARCH_SUPPLY — перехожу на открытый шаг (безопасный рельеф)', { why: c.why })
        return null
      }
      // W39 (w38-l25-ne-run slot-1@26m, slot-3@34/43m на мостах крепости): при походе к спавнеру/по крепости
      // (preserveIron === false) не роняем этап по BASTION_SEARCH_SUPPLY, а переходим к открытому шагу по мостам.
      if (preserveIron === false && !strictCover) {
        log('закрытый штрек: BASTION_SEARCH_SUPPLY у крепости — перехожу на открытый шаг по мостам', { why: c.why })
        return null
      }
      throw Object.assign(new Error(c.why), { code: 'BASTION_SEARCH_SUPPLY', supplyNeeded: true })
    }
    bot._ndCoverStall = c.moved ? null : { key: here, n: (stall?.key === here ? stall.n : 0) + 1 }
    const goldNow = (require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).goldWorn(bot)
    const cause = cover ? 'явно' : strictCover ? 'strict' : !goldNow && (!openWalk() || piglinsAround(bot) || fortressNear(session) || piglinLand(bot)) ? (openTerrain ? 'обход преграды' : !openWalk() ? 'без золота' : piglinsAround(bot) ? 'пиглины' : fortressNear(session) ? 'крепость' : 'биом пиглинов')
      : bastionNear(session, bot.entity.position, 48) ? 'бастион' : 'бруты/хоглины'
    log('закрытый штрек', { cause, to: target, ok: c.ok, moved: c.moved, dug: c.dug, placed: c.placed, mouths: c.mouths, corridor: c.corridor || undefined, gold: c.gold || undefined, down: c.down || undefined, unsealed: c.unsealed || undefined, why: c.why, at: c.at, view: c.view ? { seen: c.view.seen, bastion: !!c.view.bastion } : undefined })
    if (c.danger) return { ok: false, error: c.danger, bored: c.dug, covered: true, view: c.view }
    // Руда из стен штрека — «золото по пути»: как хватит на 4 слитка, сразу ботинки (верстак — из рюкзака, в штреке).
    if (c.gold && !ctl.aborted) { try { if (await (require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).armGold(session, ctl)) log('золото из стен штрека: броня надета', {}) } catch {} }
    // Успех — по пройденному к цели (Codex q9: шаги туда-сюда у устья — не продвижение).
    const gain = d0 - Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z)
    if (!c.ok && !c.moved && !c.dug && !ctl.aborted) await new Promise(r => gameClock.setTimeout(r, 1000))
    if (c.ok || gain >= 8 || (c.view && stop && stop(c.view))) return { ok: true, bored: c.dug, covered: true, view: c.view }
    if (ctl.aborted) {
      // W140: тактический срыв — не отказ штрека: не считаем простоя клетки (иначе closedBore блокирует повтор после
      // 2 срывов на одной клетке), сохраняем продуманный отрезок — следующий вызов повторяет ту же точку, а не дрейфует.
      bot._ndCoverStall = null
      return { ok: false, error: 'прервано', tactical: true, bored: c.dug, covered: true, moved: c.moved, view: c.view }
    }
    if (strictCover || process.env.ND_NE_COVER_WALK !== '1') return { ok: false, error: `закрытый штрек: ${c.why}`, bored: c.dug, covered: true, view: c.view }
    return null
  }
  const runNavLeg = async (target: { x: number; z: number }, detourRisk = false) => {
    // Укрытие с заделкой устьев — особая операция. В остальных случаях
    // путь, обход, ступени, мост и копка сравниваются в одном поиске.
    const NC = require('../nether-cover') as typeof import('../nether-cover')
    const bastion = !cover && !strictCover && bastionNear(session, bot.entity.position, 48)
    const protectCargo = bastion && !lowPick && !!bot.inventory?.items?.().some(i => /^(ender_pearl|ender_eye|blaze_rod|blaze_powder)$/.test(i.name))
    const threatened = () => detourRisk || navTravelThreat(bot, openTerrain && !goldOn) ||
      (protectCargo && NC.piglinsNearHonest(bot))
    const useCover = process.env.ND_NE_COVER !== '0'
    if (strictCover || (useCover && (cover || (!goldOn && process.env.ND_GRAPH2_OPEN_WALK === '0') || threatened()))) {
      const protectedLeg = await runCoveredLeg(target)
      if (protectedLeg) return protectedLeg
      if (strictCover || threatened()) return { ok: false, covered: true, error: 'не удалось закрыть опасный проход' }
    }
    const cautious = cover || bastion || fortressNear(session) || (!goldOn && (crimsonForest(bot) || piglinLand(bot)))
    const { scoutLeg } = require('./nav-leg') as typeof import('./nav-leg')
    const release = preserveIron !== false && !bot._ndPostBarterFortress && process.env.ND_BASTION_SEARCH_RESERVE !== '0'
      ? protectBastionTravelPick(bot, session.mcData, ctl) : null
    let w
    try {
      const watched = await withBurnWatch(sub => nether.guarded(session, sub, inner =>
        scoutLeg(session, inner, target.x, target.z, Math.min(deadline, gameClock.now() + 40000), { cautious, threatened, onOpen, stop })))
      w = watched.value
      if (watched.burn) return { ...w, ok: false, burnAbort: true, error: 'низкое хп или горение — прерываю разведку' }
    } finally { release?.() }
    if (!ctl.aborted && !w.interrupted && !w.fought && gameClock.now() < deadline) {
      if (useCover && (w.danger || (!w.ok && threatened()))) {
        const protectedLeg = await runCoveredLeg(target)
        if (protectedLeg) return protectedLeg
      } else if (!w.danger && (w.error === 'pick_reserve' || (!w.moved && w.error === 'unreachable'))) {
        await keepPicks(session, ctl)
      }
    }
    return w
  }
  // ND_BLZ_BASTION_DETOUR=1 (поток blz 21.10): бастион рядом — единственная причина штрека (золото надето, брутов/хоглинов не видно) — не
  // копать 1×2 (bz11-s18-1: 6 штреков у бастиона за минуту — 343 блока, кирки съедены, обвал на 22), а обойти: отрезок поверху с точкой,
  // отведённой от бастиона на 40+ бл. (брут видит на 16, пиглины в золоте нейтральны). Тело уже в 32 от бастиона — сперва прочь от него.
  const T0 = { x: tx, z: tz }
  if (process.env.ND_BLZ_BASTION_DETOUR === '1' && !cover && !strictCover && worlds.worldOf(bot) === 'the_nether' &&
      (require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).goldWorn(bot) && bastionNear(session, bot.entity.position, 48)) {
    const seenBrute = (() => { try { return (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 40 }).some(e => e.seen && /^(piglin_brute|hoglin|zoglin)$/.test(e.name)) } catch { return true } })()
    // W129/2: coordinate with brute-shelter.assessExit — live visible piglins (gap group ~20) with partial armor or low HP
    // make the open walk deadly even when no brute is seen and gold is worn (helmet only).
    const threat = (() => {
      let piglins = 0, brute = 0
      try {
        const eyes = require('../perception/eyes') as typeof import('../perception/eyes')
        for (const e of (eyes.entities(bot, { radius: 32 }) || [])) {
          if (!e || !e.seen) continue
          if (/^piglin_brute$/.test(e.name)) brute++
          else if (/^(piglin|hoglin|zoglin)$/.test(e.name)) piglins++
        }
      } catch {}
      const slots = bot.inventory && bot.inventory.slots
      let armor = 0
      if (slots) for (const s of [5, 6, 7, 8]) { const it = slots[s]; if (it && /^golden_(helmet|chestplate|leggings|boots)$/.test(it.name)) armor++ }
      return { piglins, brute, armor, hp: bot.health ?? 20 }
    })()
    const openUnsafe = threat.brute > 0 || threat.piglins >= 8 || (threat.piglins > 0 && (threat.armor < 4 || threat.hp <= 13))
    const places = (session.journal.state && session.journal.state.places) || {}
    const me = bot.entity.position
    const B = (Object.entries(places) as [string, any][]).filter(([k, v]: any) => /бастион/.test(k) && v && worlds.worldOfRecord(v) === 'the_nether')
      .map(([, v]) => v).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0]
    if (!seenBrute && B) {
      const dB = Math.hypot(me.x - B.x, me.z - B.z)
      let wx = tx, wz = tz
      if (dB < 32) { const ux = (me.x - B.x) / (dB || 1), uz = (me.z - B.z) / (dB || 1); wx = B.x + ux * 44; wz = B.z + uz * 44 }
      else {
        // Отрезок к цели, ближайшая к бастиону точка — ближе 40: конец отрезка поворачивается от бастиона, пока не отойдёт.
        const leg = Math.min(16, Math.hypot(tx - me.x, tz - me.z)) || 1
        let a = Math.atan2(tz - me.z, tx - me.x)
        const side = Math.sign((tx - me.x) * (B.z - me.z) - (tz - me.z) * (B.x - me.x)) || 1
        for (let k = 0; k < 6; k++) {
          const ex = me.x + Math.cos(a) * leg, ez = me.z + Math.sin(a) * leg
          if (Math.hypot(ex - B.x, ez - B.z) >= 40) { wx = ex; wz = ez; break }
          a -= side * Math.PI / 8
        }
      }
      // W129/s2: после бартера потеряли 14 жемчужин. Золотая броня не снимает уже начавшуюся атаку.
      // С грузом и запасом кирок проходим тот же обход в толще, если у бастиона слышны или видны пиглины.
      const via = { x: Math.round(wx), z: Math.round(wz) }
      if (rsgNav) return runNavLeg(via, openUnsafe)
      const protectDetour = async () => {
        if (process.env.ND_NE_COVER === '0') return null
        const NC = require('../nether-cover') as typeof import('../nether-cover')
        const carrying = bot.inventory?.items?.().some(i => /^(ender_pearl|ender_eye|blaze_rod|blaze_powder)$/.test(i.name))
        // W129/2: live piglin gap group / brute / low HP without full armor — covered detour first, not the open walk.
        if (openUnsafe) return runCoveredLeg(via)
        if (NC.mouthThreat(bot) || (carrying && !lowPick && NC.piglinsNearHonest(bot))) return runCoveredLeg(via)
        return null
      }
      const protectedFirst = await protectDetour()
      if (protectedFirst) return protectedFirst
      const bwDet = await withBurnWatch(sub => nether.guarded(session, sub, inner => walkLeg(session.bot, inner, via.x, via.z, deadline, session)))
      if (bwDet.burn) return { ok: false, burnAbort: true, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю обход` }
      const w = bwDet.value
      log('обход бастиона поверху', { bastion: { x: B.x, z: B.z }, dB: Math.round(dB), to: T0, via: { x: Math.round(wx), z: Math.round(wz) }, ok: w.ok, error: w.ok ? undefined : w.error })
      if (w.fought || w.interrupted || w.ok || w.advanced || ctl.aborted || gameClock.now() > deadline) return w
      const protectedAfterWalk = await protectDetour()
      if (protectedAfterWalk) return protectedAfterWalk
      // W129/2: open walk failed on a 0-length path with visible piglins — closed drift to the same detour point,
      // not another open attempt (stale brute memory understated the threat).
      if (threat.piglins > 0 || threat.brute > 0) {
        const cov = await runCoveredLeg(via)
        if (cov) return cov
      }
      // Поверху не прошёл (bz13-s18-1: «застрял … за 8 с» в 16 из 20 обходов) — прямым открытым штреком к той же точке обхода: 2 взмаха
      // на шаг и только в толще, без заделки устьев закрытого (closedBore там же копал 25–70 блоков на отрезок и кружил).
      const bwDetBore = await withBurnWatch(sub => nether.bore(session, sub, { x: Math.round(wx), z: Math.round(wz) }, { deadline: Math.min(deadline, gameClock.now() + 30000), maxSteps: 16, minY: 40 }))
      if (bwDetBore.burn) return { ok: false, burnAbort: true, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю обход штреком`, bored: bwDetBore.value?.dug }
      const b = bwDetBore.value
      log('обход бастиона штреком', { via: { x: Math.round(wx), z: Math.round(wz) }, ok: b.ok, moved: b.moved, dug: b.dug, why: b.why })
      if (b.ok || b.moved >= 6 || ctl.aborted) return { ok: !!(b.ok || b.moved >= 6), bored: b.dug, error: b.why }
    }
  }
  if (rsgNav) return runNavLeg(T0)
  if ((strictCover || process.env.ND_NE_COVER !== '0') && worlds.worldOf(bot) === 'the_nether' && (strictCover || coverNeeded()) && gameClock.now() < deadline) {
    const cr = await runCoveredLeg()
    if (cr) return cr
  }
  // Без нашего золота пиглины бьют всё, что видят (NEAREST_TARGETABLE_PLAYER_NOT_WEARING_GOLD — сенсор с лучом): видны в 24 бл.
  // или слышны ближе 16 — отрезок штреком, а не поверху (b11-6-2 14.10: поиск бастиона поверху, смерть через минуту). Штрек
  // медленнее — цена; не вышел — как прежде ногами.
  if (piglinsAround(session.bot) && process.env.ND_NE_PIGLIN_BORE !== '0' && gameClock.now() < deadline) {
    const bwPig = await withBurnWatch(sub => nether.bore(session, sub, { x: tx, z: tz }, { deadline: Math.min(deadline, gameClock.now() + 40000), maxSteps: 20, minY: 40 }))
    if (bwPig.burn) return { ok: false, burnAbort: true, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю штрек`, bored: bwPig.value?.dug }
    const b = bwPig.value
    if (b.ok || b.moved >= 8) return { ok: true, bored: b.dug, bricks: b.bricks }
    if (ctl.aborted) return { ok: false, error: 'прервано' }
  }
  // Отрезок под охраной: ударили — бой с обидчиком, а не следующий отрезок
  // (nether.js guarded: эндермен убил тело посреди разведки, 2026-09-25).
  // W165 + W188: during an open walkLeg in the Nether, watch every 200ms:
  // - ALWAYS abort immediately on burning without Fire Resistance at hp <= 12 or critical hp <= 10 (w187-l25 s3@24.6m);
  // - without effective gold armor (or during post-gold-mine Piglin anger), abort on newly visible/heard threats -> runCoveredLeg().
  let midLegThreat = false
  let midLegBurn = false
  let midLegLava = false
  const legStartY = bot.entity?.position?.y ?? 64
  const w = await nether.guarded(session, ctl, async sub => {
    let watch: any = null
    if (worlds.worldOf(bot) === 'the_nether') {
      const cutSub = (kind: 'burn' | 'lava' | 'threat') => {
        if (sub.aborted) return
        if (kind === 'burn') midLegBurn = true
        else if (kind === 'lava') midLegLava = true
        else midLegThreat = true
        sub.aborted = true
        for (const fn of (sub.onAbort || [])) { try { fn() } catch {} }
        try { bot.pathfinder?.setGoal?.(null) } catch {}
      }
      watch = gameClock.setInterval(() => {
        if (sub.aborted || ctl.aborted) return
        if (needsBurnBail(bot)) { cutSub('burn'); return }
        const curY = bot.entity?.position?.y ?? 64
        if (curY <= 31 || (curY <= 35 && curY < legStartY - 1)) { cutSub('lava'); return }
        if (!goldOn && (piglinsAround(bot) || seenMobThreat())) cutSub('threat')
      }, 200)
    }
    try {
      const res = await walkLeg(session.bot, sub, tx, tz, deadline, session)
      if (midLegBurn) return { ok: false, burnAbort: true, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю отрезок` }
      if (midLegLava) return { ok: false, error: `уровень лавового моря (y=${Math.round(bot.entity?.position?.y ?? 0)}<=34) — прерываю отрезок` }
      if (midLegThreat) return { ok: false, error: 'угроза на открытом без золота — ухожу в штрек' }
      return res
    } finally {
      if (watch) gameClock.clearInterval(watch)
    }
  })
  if (midLegBurn || w.burnAbort || (worlds.worldOf(bot) === 'the_nether' && needsBurnBail(bot))) {
    return { ok: false, burnAbort: true, error: w.error || `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю отрезок` }
  }
  if (w.fought) return w
  if (w.interrupted || w.ok || w.advanced || ctl.aborted || gameClock.now() > deadline) return w
  // W10-1a + W165: открытый ход поверху не прошёл (стена незерака, обрыв, или показались пиглины/враги на ходу) —
  // без золотой брони переходим в безопасный закрытый штрек (closedBore), а с золотом/ND_NE_COVER=0 — в прямой bore.
  if ((openTerrain || midLegThreat) && !goldOn && process.env.ND_NE_COVER !== '0' && worlds.worldOf(bot) === 'the_nether' && gameClock.now() < deadline) {
    const cr = await runCoveredLeg()
    if (cr) return cr
  }
  // Ногами не вышло (лавовое озеро, обрыв, «путь длиной 0») — штреком по
  // netherrack на высоту крепости (nether.js bore): забой сам не трогает лаву.
  const bwFallback = await withBurnWatch(sub => nether.bore(session, sub, { x: tx, z: tz }, {
    deadline: Math.min(deadline, gameClock.now() + 40000), maxSteps: 20, minY: 64
  }))
  if (bwFallback.burn) return { ok: false, burnAbort: true, error: `огонь без огнестойкости / низкое хп (${Math.round(bot.health ?? 0)}) — прерываю штрек`, bored: bwFallback.value?.dug }
  const b = bwFallback.value
  if (b.ok || b.moved >= 8) return { ok: true, bored: b.dug, bricks: b.bricks }
  return { ok: false, error: `${w.error}; штрек: ${b.why}`, bored: b.dug || undefined }
}

// Итог отрезка: подъём/спуск ступенями (up/down) или отчёт travelXZ.
interface LegResult { ok: boolean; up?: number; down?: number; error?: string; [key: string]: any }
// W24 (w23-l3-fullrun s1@87.9м: падение с (149,44,28) в лавовое море (150,31,31) на 1-й секунде walkLeg!):
// честная проверка обрыва прямо над лавой (видимый воздух вниз до видимой лавы в радиусе 2 бл. от ног).
function lavaCliffEdge (bot, toward?: { x: number; z: number }): boolean {
  if (typeof bot?.blockAt !== 'function' || !bot?.entity?.position) return false
  const f = bot.entity.position.floored()
  const eyes: typeof import('../perception/eyes') | null = (() => { try { return require('../perception/eyes') } catch { return null } })()
  const see = (p: any) => !eyes || typeof eyes.seesNow !== 'function' || eyes.seesNow(bot, p)
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (dx === 0 && dz === 0) continue
    // С моста можно уйти от кромки по твёрдой стороне. Открытый ход через
    // видимое море опасен и с высоты крепости, где до лавы больше 16 блоков.
    if (f.y > 48 && toward && dx * (toward.x - f.x) + dz * (toward.z - f.z) <= 0) continue
    const col = f.offset(dx, 0, dz)
    const b0 = bot.blockAt(col)
    if (!b0 || b0.boundingBox !== 'empty') continue
    for (let dy = -1; dy >= -64; dy--) {
      const q = col.offset(0, dy, 0)
      const b = bot.blockAt(q)
      if (!b) break
      if (b.name === 'lava' || b.name === 'flowing_lava') {
        if (see(q)) return true
        break
      }
      if (b.boundingBox === 'block') break
    }
  }
  // W198 (w197-l3 s3@73.7м: fortress(high:true) на y=37 шагнул в лавовое море y=28):
  // на низком берегу у лавового моря (y<=42) проверяем также 3–6 блоков ВПЕРЁД по курсу toward на обрыв в видимую лаву!
  if (f.y <= 42 && toward) {
    const tdx = toward.x - f.x, tdz = toward.z - f.z, tL = Math.hypot(tdx, tdz)
    if (tL >= 1) {
      const ux = tdx / tL, uz = tdz / tL
      for (const dist of [3, 4, 6]) {
        const col = f.offset(Math.round(ux * dist), 0, Math.round(uz * dist))
        const b0 = bot.blockAt(col)
        if (!b0 || b0.boundingBox !== 'empty') continue
        for (let dy = -1; dy >= -16; dy--) {
          const q = col.offset(0, dy, 0)
          const b = bot.blockAt(q)
          if (!b) break
          if (b.name === 'lava' || b.name === 'flowing_lava') {
            if (see(q)) return true
            break
          }
          if (b.boundingBox === 'block') break
        }
      }
    }
  }
  return false
}
// W53 (w52-l3-fullrun slot-2@119m fell from a high place): честная проверка узкого гребня/столба над сухим обрывом (>=14 бл. воздуха вниз с >=2 сторон).
function narrowCliffRidge (bot, minDrop = 14): boolean {
  if (typeof bot?.blockAt !== 'function' || !bot?.entity?.position) return false
  const f = bot.entity.position.floored()
  const eyes: typeof import('../perception/eyes') | null = (() => { try { return require('../perception/eyes') } catch { return null } })()
  const see = (p: any) => !eyes || typeof eyes.seesNow !== 'function' || eyes.seesNow(bot, p)
  let dropSides = 0
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const col = f.offset(dx, 0, dz)
    const b0 = bot.blockAt(col)
    if (!b0 || b0.boundingBox !== 'empty') continue
    let air = 0
    for (let dy = -1; dy >= -minDrop; dy--) {
      const q = col.offset(0, dy, 0)
      const b = bot.blockAt(q)
      if (!b || b.boundingBox === 'block') break
      if (see(q)) air++
      else break
    }
    if (air >= minDrop) dropSides++
  }
  return dropSides >= 2
}
function lavaNearFeet (bot): boolean {
  if (typeof bot?.blockAt !== 'function' || !bot?.entity?.position) return false
  const f = bot.entity.position.floored()
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -2; dy <= 1; dy++) {
    const b = bot.blockAt(f.offset(dx, dy, dz))
    if (b && (b.name === 'lava' || b.name === 'flowing_lava')) return true
  }
  return false
}
async function walkLeg (bot, ctl, tx, tz, deadline, session?: any): Promise<LegResult> {
  const y = bot.entity.position.floored().y
  // W196 (w195-l3 s1@106.3м: fortress(high:true) спрыгнул в лавовое море на y=28):
  // на уровне самого лавового моря (y<=31) или на y<=34 с лавой у ног пешком не идём (сразу штрек вверх;
  // сухой подъём с y=32 без лавы сохраняем для штатного ascent!), а в открытом walkLeg зажимаем maxDropDown<=2 без паркура/спринта.
  if (y <= 31 || (y <= 34 && lavaNearFeet(bot))) {
    return { ok: false, error: `уровень лавового моря (y=${y}<=34) — иду штреком вверх` }
  }
  if (lavaCliffEdge(bot, { x: tx, z: tz })) {
    return { ok: false, error: 'обрыв над лавой — иду штреком' }
  }
  if (narrowCliffRidge(bot, 14)) {
    return { ok: false, error: 'узкий гребень над обрывом — иду штреком' }
  }
  // S1f + W24 + W196: ниже/на y<=48 (уровень лавового моря y31) отрезок целится вверх (до 56) и всегда держит строгий обход лавы + maxDropDown<=2.
  const strict0 = bot._ndLavaStrict
  const floor0 = bot._ndNetherFloor
  const mv = bot.pathfinder?.movements
  const savedMv = mv ? { maxDropDown: mv.maxDropDown, allowParkour: mv.allowParkour, allowSprinting: mv.allowSprinting } : null
  bot._ndLavaStrict = true
  bot._ndNetherFloor = Math.max(floor0 ?? 36, Math.min(44, y - 3))
  if (mv) {
    // W196 + W198 + W204 (w203-l25 s3@32.8м: падение y=113→79 с высокой крыши):
    // вблизи лавового моря (y<=42) и на высоких крышах (y>=80) зажимаем maxDropDown<=1 (между ними <=2), всегда без паркура/спринта.
    const maxDrop = (y <= 42 || y >= 80) ? 1 : 2
    mv.maxDropDown = Math.min(typeof mv.maxDropDown === 'number' ? mv.maxDropDown : maxDrop, maxDrop)
    mv.allowParkour = false
    mv.allowSprinting = false
  }
  try {
  const low = y <= 48 && process.env.ND_NE_RISE !== '0'
  if (y > 80 || low) {
    const ty = low ? Math.min(56, y + 12) : Math.max(64, y - 12)
    const { goals }: typeof import('mineflayer-pathfinder') = require('mineflayer-pathfinder')
    const { stuckGuard }: typeof import('../movement') = require('../movement')
    const guard = stuckGuard(bot, ctl, 8000)
    const path = gotoPath(bot, new goals.GoalNear(tx, ty, tz, 4))
    let timer = null
    try {
      await Promise.race([
        path,
        guard.promise,
        new Promise<any>((_resolve, reject) => { timer = gameClock.setTimeout(() => reject(new Error('время вышло')), Math.max(1000, Math.min(15000, deadline - gameClock.now()))) })
      ])
      const p = bot.entity.position
      if (Math.hypot(p.x - tx, p.z - tz) <= 6 && (low ? p.y > y : p.y < y)) return { ok: true, ...(low ? { up: Math.round(p.y - y) } : { down: Math.round(y - p.y) }) }
    } catch {
      try { bot.pathfinder.setGoal(null) } catch {}
    } finally {
      path.cancel?.()
      guard.stop()
      if (timer) gameClock.clearTimeout(timer)
    }
  }
  // 20 с на отрезок в 16 блоков: дольше — это pathfinder, копающий путь с
  // перерасчётом на каждый сломанный блок («reset: block_updated», прогон 7:
  // минута на 8 блоков); штрек (bore) то же пройдёт за 15 с.
  const until = Math.min(deadline, gameClock.now() + 20000)
  if (process.env.ND_USE_NAV === '1' && session && worlds.worldOf(bot) === 'the_nether') {
    // Открытый отрезок разведки идём по полу. Если вышли из прохода,
    // даём обзору обновить цель до того, как запустится затратный штрек.
    const { walkWithMiniBaritone } = require('../nether/nav') as typeof import('../nether/nav')
    const { allowed } = require('../reflex-lock') as typeof import('../reflex-lock')
    const control = { get aborted() { return ctl.aborted || !allowed(session) } }
    const distance = () => Math.hypot(tx - bot.entity.position.x, tz - bot.entity.position.z)
    const before = distance(), started = gameClock.now()
    const result = await walkWithMiniBaritone(bot, control, { x: tx, z: tz }, {
      range: 3, maxMs: until - gameClock.now(), maxFallHp: 0, maxDrop: mv?.maxDropDown,
      allowDig: false, allowPlace: false, session
    })
    const gain = before - distance()
    if (process.env.ND_NAV_TRACE === '1') console.log('[nav-scout]', JSON.stringify({ ...result, gain, ms: gameClock.now() - started }))
    if (control.aborted || result.status === 'aborted') return { ok: false, interrupted: true, error: 'прервано' }
    return { ok: result.ok, advanced: gain >= 4, error: result.reason }
  }
  return await travelXZ(bot, ctl, tx, tz, { range: 3, retries: 0, deadline: until })
  } finally {
    bot._ndLavaStrict = strict0
    bot._ndNetherFloor = floor0
    if (mv && savedMv) {
      mv.maxDropDown = savedMv.maxDropDown
      mv.allowParkour = savedMv.allowParkour
      mv.allowSprinting = savedMv.allowSprinting
    }
  }
}

// S1f: блоки в Аду кончаются посреди разведки (мост, подмости, клатч на каждом прыжке через щель: s1f-C1-2 — «клатч молчит:
// блоков 0» над лавой, падение с y 49 в лаву; B0b-1 — «на коробку блоков нет»; G1-3 — то же с 12). Меньше 24 строительных — незерак рядом (видимый,
// actions.mine, радиус 12, до 56), не чаще раза в игровую минуту. ND_NE_KEEP_BLOCKS=0 — выкл.
async function keepBlocks (session, ctl, { min = 24, want = 56 }: any = {}) {
  const bot = session.bot
  if (process.env.ND_NE_KEEP_BLOCKS === '0' || worlds.worldOf(bot) !== 'the_nether' || ctl.aborted) return null
  // Закрытый штрек даёт незерак сам (два блока на шаг); копка вокруг — выход из укрытия.
  if (process.env.ND_NE_COVER !== '0' && !openWalk() && !(require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).goldWorn(bot)) return null
  const have = (require('../pack') as typeof import('../pack')).buildCount(bot, 'the_nether')
  if (have >= min || gameClock.now() < (bot._ndKeepBlocksAt || 0)) return null
  bot._ndKeepBlocksAt = gameClock.now() + 60000
  let r = null
  try { r = await (require('../actions') as typeof import('../actions')).mine(session, ctl, { block: 'netherrack', count: want - have, radius: 12 }) } catch (e) { r = { error: e.message } }
  const now = (require('../pack') as typeof import('../pack')).buildCount(bot, 'the_nether')
  log('блоки: добрал незерак', { was: have, now, error: r && r.error })
  return now - have
}

// Закрытый штрек ест кирки (1×2 — два блока на шаг; три кирки набора — ~256 бл. хода, Codex q9): запас каменных из булыжника
// рюкзака, 4 доски — на новый верстак (c19-7-3: верстак потерян, досок 2 — кирок нет). Не чаще раза в игровую минуту.
async function keepPicks (session, ctl) {
  const T: typeof import('../tunnel') = require('../tunnel')
  const bot = session.bot
  if (T.lowUses(bot) >= 100 || gameClock.now() < (bot._ndKeepPicksAt || 0) || ctl.aborted) return
  bot._ndKeepPicksAt = gameClock.now() + 60000
  // Верстак в рюкзаке — доски на запасной не держать: 4 доски = 4 кирки (g5-7-1: палок нет у крепости — «домой за недостающим»).
  const table = bot.inventory.items().some(i => i.name === 'crafting_table')
  try { log('кирки: запас', { made: await T.restockPicks(session, ctl, 2, { reservePlanks: table ? 0 : 4 }), uses: T.lowUses(bot) }) } catch (e) { log('кирки: запас', { error: e.message }) }
}

const openWalk = () => process.env.ND_GRAPH2_OPEN_WALK === '1'
// W10-1a: честная проверка открытого пространства Ада по 8 горизонтальным лучам глаз (look.openDirections):
// >= 3 лучей чище 8 бл. → мы в открытой пещере/долине Ада (видно бастионы/крепости за 64–120 бл.), не замурованы в стене.
function openTerrainWalkable (bot): boolean {
  if (process.env.ND_GRAPH2_OPEN_WALK === '0') return false
  if (typeof bot?.blockAt !== 'function') return false
  try {
    const lookMod = require('./look') as typeof import('./look')
    if (typeof lookMod.openDirections !== 'function') return false
    const dirs = lookMod.openDirections(bot)
    if (!Array.isArray(dirs) || !dirs.length) return false
    return dirs.filter(d => d && d.clear >= 8).length >= 3
  } catch { return false }
}
function ghastHeardNear (bot): boolean {
  try {
    return (require('../perception/senses') as typeof import('../perception/senses'))
      .heard(bot, { sinceMs: 15000, match: /ghast/ })
      .some(h => h.band !== 'далеко')
  } catch { return false }
}
// W12-1a: тело стоит внутри закрытой 1×2 коробки (4 стены на уровне головы + крыша над головой) —
// выходить вбок на уровне коробки под гастом бесполезно, нужно уходить вниз под линию огня.
function inSealedBox (bot): boolean {
  if (typeof bot?.blockAt !== 'function' || !bot?.entity?.position) return false
  try {
    const f = bot.entity.position.floored()
    const solid = (dx: number, dy: number, dz: number) => bot.blockAt(f.offset(dx, dy, dz))?.boundingBox === 'block'
    return solid(0, 2, 0) && solid(1, 1, 0) && solid(-1, 1, 0) && solid(0, 1, 1) && solid(0, 1, -1)
  } catch { return false }
}
// Сохраняем кирки при поиске (wave7-ab слот 3: FindBastions сжёг 5 кирок за 6 мин сплошным тоннелем 1×2):
// при остатке расходных кирок < 260 взмахов идём поверху, пока нет пиглинов/брутов/хоглинов/крепости/бастиона рядом.
function lowPickWalk (bot) {
  if (process.env.ND_GRAPH2_OPEN_WALK === '0') return false
  try { return (require('../tunnel') as typeof import('../tunnel')).pickBudget(bot).total < 260 } catch { return false }
}
// ND_GRAPH2_OPEN_WALK: у крепости — штрек, как прежде (иссушители и ифриты золоту не верят; sr27-graph2-B1 −2642: подход к спавнеру
// поверху — иссушение, смерть): известная крепость/спавнер в 48 бл. или иссушитель/ифрит на виду в 24.
// ND_GRAPH2_OPEN_WALK: пиглины родятся в пустошах и багровом лесу (nether_wastes, crimson_forest; 1.21.11 NetherBiomes spawners) — там
// пиглин выходит из-за угла посреди отрезка (sr27-graph2-B2: 3 смерти от пиглинов из 6 против 0 из 10 в A). Ногами — только там, где их не
// бывает (долина душ, искажённый лес, дельты); биом — под ногами, как F3. Неизвестный биом — как пустоши.
function crimsonForest (bot) {
  if (process.env.ND_GRAPH2_OPEN_WALK_ANY === '1') return false
  let biome = ''
  try { biome = String((require('../perception') as typeof import('../perception')).biomeName(bot, bot.entity.position.floored()) || '') } catch {}
  return /crimson_forest/.test(biome)
}
function piglinLand (bot) {
  if (process.env.ND_GRAPH2_OPEN_WALK_ANY === '1') return false
  let biome = ''
  try { biome = String((require('../perception') as typeof import('../perception')).biomeName(bot, bot.entity.position.floored()) || '') } catch {}
  if (/soul_sand_valley|warped_forest|basalt_deltas/.test(biome)) return false
  // Цена штрека от запаса кирок (координатор 27.10, итог bast): отрезок штреком — ~40 взмахов на 16 бл. (2.3–2.8 на блок хода). Расходных кирок
  // (каменных в рюкзаке и из камня с палками) меньше чем на два отрезка — штрек всё равно встанет посреди пути без инструмента: пустоши
  // ногами, пока пиглинов не видно и не слышно (это проверяет piglinsAround отдельно). Железная — под золото, в счёт не идёт.
  let budget = Infinity
  try { budget = (require('../tunnel') as typeof import('../tunnel')).pickBudget(bot).total } catch {}
  return budget >= 80
}
function mobThreat (bot, openWithoutGold: boolean, rsgNav: boolean) {
  try {
    const re = openWithoutGold
      ? /^(piglin_brute|hoglin|zoglin|ghast|blaze|wither_skeleton)$/
      : (process.env.ND_BLZ_WALK_LEGS === '1' ? /^(piglin_brute|hoglin|zoglin)$/ : /^(piglin_brute|hoglin|zoglin|ghast)$/)
    const seen = (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 40 })
    const bruteHeard = (() => { try { return (require('../perception/senses') as typeof import('../perception/senses')).heard(bot, { sinceMs: 8000, match: /piglin_brute/ }).length > 0 } catch { return false } })()
    return seen.some(e => e.seen && (re.test(e.name) || (e.name === 'magma_cube' && (e.dist ?? 99) <= 16) ||
      (rsgNav && /^(blaze|wither_skeleton)$/.test(e.name) && (e.dist ?? 99) <= 24))) ||
      bruteHeard || ghastHeardNear(bot)
  } catch { return false }
}

export function navTravelThreat (bot, openWithoutGold = true) {
  const NC = require('../nether-cover') as typeof import('../nether-cover')
  return !!NC.mouthThreat(bot) || piglinsAround(bot) || mobThreat(bot, openWithoutGold, true)
}

function fortressNear (session) {
  const bot = session.bot, p = bot.entity.position
  const places = (session.journal?.state && session.journal.state.places) || {}
  if ((Object.entries(places) as [string, any][]).some(([k, v]) => /^(крепость \(ад\)|спавнер блейзов)$/.test(k) && v && worlds.worldOfRecord(v) === 'the_nether' && Math.hypot(v.x - p.x, v.z - p.z) <= 48)) return true
  try { return (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 24 }).some(e => e.seen && /^(wither_skeleton|blaze)$/.test(e.name)) } catch { return false }
}

// Пиглины, которым мы враги (без нашей золотой вещи ИЛИ в 32с окне агра после ломки золотой руды):
// на виду в 24 бл. (или свежая память глаз <=15 с) или слышны ближе 16 за 10 с.
function piglinsAround (bot) {
  try {
    if (!bot.inventory) return false
    if ((require('../bastion/take-gold-block') as typeof import('../bastion/take-gold-block')).goldWorn(bot) && !goldAngerActive(bot)) return false
    const nav = process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg'
    const seen = (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot,
      { radius: 32, rememberMs: nav ? 15000 : undefined }).some(e => {
      if (e.name !== 'piglin') return false
      if (e.seen || !nav) return e.dist != null && e.dist <= 24 && (e.seen || (e.ageMs != null && e.ageMs <= 15000))
      // За стеной глаза возвращают только последнее видимое место и
      // возраст наблюдения в секундах. Свежего расстояния у них нет.
      const last = e.lastPos, here = bot.entity.position
      return !!last && e.ago <= 15 && Math.hypot(last.x - here.x, last.y - here.y, last.z - here.z) <= 24
    })
    return seen || (require('../perception/senses') as typeof import('../perception/senses')).heard(bot, { sinceMs: 10000 }).some(h => h.who === 'piglin' && h.band !== 'далеко')
  } catch { return false }
}

// Золото Ада по пути (пользователь 14.10: «можно по пути накопать, пока идёшь к нужным структурам в аду» — не отдельной фазой):
// руда Ада и позолоченный чернокамень на виду и рядом. Крюк — ценой против нужды: без золотой брони до 10 бл. (ботинки — 4 слитка,
// 36 самородков), с бронёй — до 5 бл. (остальное — на бартер). Не на глазах у пиглинов: Block.playerWillDestroy злит взрослых
// в коробке ±16 без луча (requireLineOfSight=false, 1.21.11) — пиглин на виду в 24 бл. или слышен ближе 16 — не копать.
// Самородки — в слитки, как наберётся 9; первая броня — как хватит на 4 слитка (armGold).
async function goldOnTheWay (session, ctl) {
  const bot = session.bot
  if (process.env.ND_GOLD_WAY === '0' || !bot.inventory || !bot.registry?.blocksByName || worlds.worldOf(bot) !== 'the_nether' || ctl.aborted ||
    gameClock.now() < (bot._ndGoldWayAt || 0)) return null
  const T: typeof import('../bastion/take-gold-block') = require('../bastion/take-gold-block')
  // Закрытый штрек сам копает руду в своих стенах; ходить к видимой руде поверху разрешено, если мы уже идём по открытому или в золоте.
  if (process.env.ND_NE_COVER !== '0' && !openWalk() && !lowPickWalk(bot) && !openTerrainWalkable(bot) && !T.goldWorn(bot)) return null
  const worn = T.goldWorn(bot)
  const R = worn ? 5 : 10
  const ids = ['nether_gold_ore', 'gilded_blackstone'].map(n => bot.registry.blocksByName[n]?.id).filter(Boolean)
  const seen = (require('../sight') as typeof import('../sight')).visibleOf(bot, ids, R, { max: 6 })
  if (!seen.length) return null
  bot._ndGoldWayAt = gameClock.now() + 15000
  const eyesSeen = (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 24 }).filter(e => e.seen && /^piglin(_brute)?$/.test(e.name))
  const earsNear = (require('../perception/senses') as typeof import('../perception/senses')).heard(bot, { sinceMs: 10000 }).filter(h => /^piglin(_brute)?$/.test(h.who || '') && h.band !== 'далеко')
  if (eyesSeen.length || earsNear.length) { log('золото по пути: пиглины рядом — не трогаю', { seen: eyesSeen.length, heard: earsNear.length }); return null }
  const count = (n: string) => bot.inventory.items().filter(i => i.name === n).reduce((s, i) => s + i.count, 0)
  const nug0 = count('gold_nugget') + 9 * count('gold_ingot')
  let r: any = null
  try { r = await (require('../actions') as typeof import('../actions')).mine(session, ctl, { block: 'nether_gold_ore,gilded_blackstone', count: Math.min(4, seen.length), radius: R, avoidPiglinAggro: true }) } catch (e) { r = { error: e.message } }
  if (r && r.dug > 0) bot._ndGoldAngerUntil = gameClock.now() + 32000
  if (!worn) { try { await T.armGold(session, ctl) } catch {} }
  else if (count('gold_nugget') >= 9) { try { await (require('../actions') as typeof import('../actions')).craft(session, ctl, { item: 'gold_ingot', count: Math.floor(count('gold_nugget') / 9) }) } catch {} }
  log('золото по пути', { dug: r && r.dug, stopped: (r && (r.stopped || r.error)) || undefined, nuggets: count('gold_nugget') + 9 * count('gold_ingot') - nug0, worn: T.goldWorn(bot) })
  return r
}

// ND_BLZ_WOOD_WAY=1 (blz 21.10): дерево Ада по пути — на палки к каменным киркам (булыжника в наборе 40–60, палок 4–8): поиск крепости
// стирает 600–900 взмахов за 10–25 мин (n53–n60: кирки кончились — БЛОКЕР «для ифритов не хватает кирки»). Стебель = 4 доски = 8 палок =
// 4 каменные кирки (524 взмаха). Палок с досками меньше 12, стебель виден в 10 бл., пиглинов и хоглинов в 24 не видно — срубить 2
// (рукой ~3 с), не чаще раза в игровую минуту. Распакует и скуёт keepPicks/restockPicks, когда кирки кончатся.
async function woodOnTheWay (session, ctl) {
  const bot = session.bot
  if (process.env.ND_BLZ_WOOD_WAY !== '1' || !bot.inventory || !bot.registry?.blocksByName || worlds.worldOf(bot) !== 'the_nether' || ctl.aborted ||
    gameClock.now() < (bot._ndWoodWayAt || 0)) return null
  const count = (re: RegExp) => bot.inventory.items().filter(i => re.test(i.name)).reduce((s, i) => s + i.count, 0)
  const sticks = count(/^stick$/) + 2 * count(/_planks$/) + 8 * count(/_(stem|hyphae|log)$/)
  if (sticks >= 12) return null
  const ids = ['warped_stem', 'crimson_stem'].map(n => bot.registry.blocksByName[n]?.id).filter(Boolean)
  const seen = (require('../sight') as typeof import('../sight')).visibleOf(bot, ids, 10, { max: 4 })
  if (!seen.length) return null
  bot._ndWoodWayAt = gameClock.now() + 60000
  const foes = (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 24 }).filter(e => e.seen && /^(hoglin|zoglin|piglin|piglin_brute)$/.test(e.name))
  if (foes.length) { log('дерево по пути: рядом ' + foes[0].name + ' — не рублю', { sticks }); return null }
  const before = count(/_(stem|hyphae)$/)
  let r: any = null
  try { r = await (require('../actions') as typeof import('../actions')).mine(session, ctl, { block: 'warped_stem,crimson_stem', count: 2, radius: 10 }) } catch (e) { r = { error: e.message } }
  log('дерево по пути', { sticks, got: count(/_(stem|hyphae)$/) - before, stopped: (r && (r.stopped || r.error)) || undefined })
  return r
}

// ND_GRAPH2_STONE_WAY=1 (поток graph2 sr27, выкл.): камень кирок по пути — чернокамень (дельты, глыбы у лавового моря) на виду в 8 бл.,
// пока булыжника/чернокамня меньше чем на две кирки, а палки (или доски) есть: 6 взмахов за 2 кирки (262 взмаха). sr27-graph2-A1 r0-s6:
// булыжник 0, палок 7, кирки стёрты к 20-й мин — скрафтить нечем. Пиглинов и хоглинов в 24 не видно, не чаще раза в игровую минуту.
async function stoneOnTheWay (session, ctl) {
  const bot = session.bot
  if (process.env.ND_GRAPH2_STONE_WAY !== '1' || !bot.inventory || !bot.registry?.blocksByName || worlds.worldOf(bot) !== 'the_nether' || ctl.aborted ||
    gameClock.now() < (bot._ndStoneWayAt || 0)) return null
  const count = (re: RegExp) => bot.inventory.items().filter(i => re.test(i.name)).reduce((s, i) => s + i.count, 0)
  const stone = count(/^(cobblestone|cobbled_deepslate|blackstone)$/)
  if (stone >= 6 || count(/^stick$/) + 2 * count(/_planks$/) + 8 * count(/_(stem|hyphae|log)$/) < 2 || !count(/_pickaxe$/)) return null
  const id = bot.registry.blocksByName.blackstone?.id
  if (!id || !(require('../sight') as typeof import('../sight')).visibleOf(bot, [id], 8, { max: 1 }).length) return null
  bot._ndStoneWayAt = gameClock.now() + 60000
  const foes = (require('../perception/eyes') as typeof import('../perception/eyes')).entities(bot, { radius: 24 }).filter(e => e.seen && /^(hoglin|zoglin|piglin|piglin_brute)$/.test(e.name))
  if (foes.length) { log('камень по пути: рядом ' + foes[0].name + ' — не копаю', { stone }); return null }
  let r: any = null
  try { r = await (require('../actions') as typeof import('../actions')).mine(session, ctl, { block: 'blackstone', count: 6 - stone, radius: 8 }) } catch (e) { r = { error: e.message } }
  log('камень по пути', { was: stone, now: count(/^(cobblestone|cobbled_deepslate|blackstone)$/), stopped: (r && (r.stopped || r.error)) || undefined })
  return r
}

// ND_BLZ_RETRACE=1 (blz 21.10): домой от трона — по своему следу (nether-no-giveup.netherTrail: клетки ног, петли сняты), как игрок
// идёт назад той же дорогой, а не закрытым штреком наугад (bzQ2-s18-1, 5730: 7 стержней на 7-й мин, 126 бл. до портала закрытым штреком —
// 30 игр. мин, «время вышло» ×3, кирки кончились на обратном пути). Точки — каждые 10 клеток следа назад от ближней к телу, ход обычным
// путём (guarded climbWalk: ударили — бой); на повороте пробуем более короткий отрезок того же следа.
async function retraceHome (session, ctl, { deadline = gameClock.now() + 180000, stopNear = 20 }: any = {}) {
  const bot = session.bot
  if (process.env.ND_BLZ_RETRACE !== '1' || worlds.worldOf(bot) !== 'the_nether' || ctl.aborted) return null
  const portal = ((session.journal?.state && session.journal.state.places) || {})[worlds.portalKey('the_nether')]
  if (!portal || worlds.worldOfRecord(portal) !== 'the_nether') return { ok: false, why: 'портала в памяти нет' }
  const body = require('../nether-no-giveup') as typeof import('../nether-no-giveup')
  const route = body.returnRoute(bot)
  if (!route) return { ok: false, why: 'следа нет' }
  const trail = route.steps
  const portalDistance = p => Math.hypot(portal.x - p.x, Number.isFinite(portal.y) ? portal.y - p.y : 0, portal.z - p.z)
  const far = () => portalDistance(bot.entity.position)
  const me = bot.entity.position
  const distanceToFeet = (c, p) => Math.hypot(c.x + .5 - p.x, c.y - p.y, c.z + .5 - p.z)
  let k = 0
  for (let i = 1; i <= route.cursor; i++) if (distanceToFeet(trail[i], me) < distanceToFeet(trail[k], me)) k = i
  const distToTrail = distanceToFeet(trail[k], me)
  if (distToTrail <= 1) route.cursor = k
  const out: any = { from: k, of: trail.length, legs: 0, fails: 0, far0: Math.round(far()) }
  // W166 (w165-l3 s3@117.1м: после серии goto бот сошёл со своего следа и retrace сорвал его на 26 бл. y=73→47):
  // если ближайшая клетка следа дальше 12 бл. — не прыгать через пропасть обратно к старому следу.
  if (distToTrail > 12) {
    out.far = out.far0
    out.ok = false
    out.why = `слишком далеко от своего следа (${Math.round(distToTrail)} бл.)`
    out.remaining = k
    out.followed = 0
    log('домой по следу', out)
    return out
  }
  const retraceThreatNear = () => {
    try {
      const eyes = require('../perception/eyes') as typeof import('../perception/eyes')
      if (!eyes || typeof eyes.entities !== 'function') return false
      const ents = eyes.entities(bot, { radius: 20 }) || []
      let closeHostiles = 0
      for (const e of ents) {
        if (!e || !e.seen) continue
        const d = e.dist ?? 99
        if (/^(piglin_brute|hoglin|zoglin|ghast)$/.test(e.name) && d <= 20) return true
        if (/^(piglin|blaze|wither_skeleton|skeleton|magma_cube|enderman)$/.test(e.name) && d <= 14) closeHostiles++
      }
      return closeHostiles >= 3
    } catch { return false }
  }
  // Петли уже сняты при записи. Хронологический путь может сначала отходить
  // от портала вокруг стены или возвращаться с крыши к лестнице.
  let homeIndex = 0
  for (let i = 1; i < k; i++) if (portalDistance(trail[i]) < portalDistance(trail[homeIndex])) homeIndex = i
  let stride = 10
  while (k > homeIndex && !ctl.aborted && worlds.worldOf(bot) === 'the_nether' && gameClock.now() < deadline && far() > stopNear) {
    let i = Math.max(homeIndex, k - stride)
    // Между двумя записями бывают прыжок жемчугом, лестница и перерыв связи. Десять точек
    // не всегда означают десять блоков. Доступную ближнюю ступень нельзя перескакивать дальним A*.
    const here = bot.entity.position
    while (i + 1 < k && (distanceToFeet(trail[i], here) > 14 || Math.abs(trail[i].y - here.y) > 5)) i++
    const c = trail[i]
    // Pathfinder прорубает выход из заведомо закрытой коробки и тут же попадает под залп.
    // В коробке уже есть безопасный забой: продолжить его к своему следу, пока хватает стены.
    if (bot.entity.onGround && Math.hypot(c.x + .5 - here.x, c.z + .5 - here.z) > 4 &&
        Math.abs(c.y - here.y) <= 4 && bot.inventory?.items?.().some(it => /_pickaxe$/.test(it.name))) {
      const cell = here.floored()
      const seen = (require('../endportal-descent') as typeof import('../endportal-descent')).seen
      const wall = (dx, dy, dz) => seen(bot, cell.offset(dx, dy, dz))?.boundingBox === 'block'
      if (wall(0, 2, 0) && [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => wall(dx, 1, dz)).length >= 3) {
        const cover = require('../nether-cover') as typeof import('../nether-cover')
        const bore = await cover.closedBore(session, ctl, c, { deadline: Math.min(deadline, gameClock.now() + 30000), maxSteps: 12, arrivalRadius: 2 })
        if (bore.moved) out.covered = (out.covered || 0) + bore.moved
        if (ctl.aborted) { out.why = 'закрытый отход прерван'; break }
        if (distanceToFeet(c, bot.entity.position) <= 3) { k = i; route.cursor = k; out.legs++; stride = 10; continue }
      }
    }
    // W166 (w165-l3 s3@117.1м: падение y=73→47 в retrace с 6 врагами на узком обрыве):
    // перед открытым шагом по следу проверяем обрыв над лавой/пропастью и толпу врагов, а climbWalk ограничиваем safeFall.
    if (typeof bot.blockAt === 'function' && (lavaCliffEdge(bot, { x: c.x, z: c.z }) || narrowCliffRidge(bot, 8))) {
      out.why = 'обрыв на пути по следу'
      break
    }
    if (retraceThreatNear()) {
      out.why = 'враги на пути по следу'
      break
    }
    const w = await climbWalk(session, ctl, new Vec3(c.x, c.y - 1, c.z), deadline, { safeFall: true })
    out.legs++
    if (w.ok) { k = i; route.cursor = k; stride = 10; out.fails = 0; continue }
    out.fails++
    if (ctl.aborted || w.fought || k - i === 1) { out.why = w.error || 'ход прерван'; break }
    stride = Math.max(1, Math.floor((k - i) / 2))
  }
  out.far = Math.round(far())
  out.ok = out.far <= stopNear + 4
  if (out.ok) body.clearReturnRoute(bot)
  out.remaining = k - homeIndex
  out.followed = out.from - k
  log('домой по следу', out)
  return out
}

// Тронный зал по видимому кирпичу: подойти к видимому кирпичу, оглядеться,
// следующий — самый далёкий от уже пройденных мест, пока не увиден спавнер
// или не кончились шаги. Для blaze.js, когда крепость найдена, а спавнера
// не видно ни глазами, ни в памяти.
async function climbTo (session, ctl, top, deadline) {
  const bot = session.bot
  // Точка бывает простым {x,y,z} (toSpawnerBody: клетка в 3.5 бл. от спавнера) — blockAt с ним падал «pos.floored is not a function» (c13-7-2).
  top = new Vec3(top.x, top.y, top.z)
  const floor = bot.blockAt(top)
  const exact = !!floor?.shapes?.some(s => s[0] === 0 && s[2] === 0 && s[3] === 1 && s[4] === 1 && s[5] === 1) &&
    (require('../pick') as typeof import('../pick')).blockSeen(bot, floor.position)
  const w = await climbWalk(session, ctl, top, deadline, { exact })
  if (w.ok || w.fought || ctl.aborted || gameClock.now() > deadline) return w
  if (!exact && top.y + 1 - bot.entity.position.y < 3) return w
  // Ногами наверх не вышло (в Аду pathfinder без столба 1x1, worlds.js) —
  // ступеньками штрека: вверх на 1 за шаг к точке, пустоту под ногами
  // закладывает наш placeBlockAt.
  const b = await (require('../nether') as typeof import('../nether')).bore(session, ctl, { x: top.x, z: top.z }, {
    deadline: Math.min(deadline, gameClock.now() + 60000), maxSteps: 40, maxY: top.y + 1, throughBricks: true
  })
  const p = bot.entity.position
  return (exact ? p.distanceTo(new Vec3(top.x + 0.5, top.y + 1, top.z + 0.5)) <= 0.8
    : p.y >= top.y - 1 && Math.hypot(p.x - top.x, p.z - top.z) <= 6)
    ? { ok: true, bored: b.dug, placed: b.placed }
    : { ok: false, error: `${w.error}; ступеньками: ${b.why || 'не дошёл'}`, bored: b.dug }
}

async function climbWalk (session, ctl, top, deadline, { exact = false, safeFall = false }: any = {}) {
  const bot = session.bot
  const { goals }: typeof import('mineflayer-pathfinder') = require('mineflayer-pathfinder')
  const { stuckGuard }: typeof import('../movement') = require('../movement')
  return (require('../nether') as typeof import('../nether')).guarded(session, ctl, async sub => {
    const guard = stuckGuard(bot, sub, 10000)
    let timer = null
    // Подъём на 20–30 блоков столбом — длинный поиск: 5 с по умолчанию
    // pathfinder'у не хватало («Took to long to decide path»).
    const think = bot.pathfinder.thinkTimeout
    bot.pathfinder.thinkTimeout = Math.max(think || 0, 12000)
    const mv = bot.pathfinder.movements
    const strict0 = bot._ndLavaStrict
    const savedMv = safeFall && mv ? { maxDropDown: mv.maxDropDown, allowParkour: mv.allowParkour, allowSprinting: mv.allowSprinting } : null
    if (safeFall) {
      bot._ndLavaStrict = true
      if (mv) {
        mv.maxDropDown = Math.min(typeof mv.maxDropDown === 'number' ? mv.maxDropDown : 3, 2)
        mv.allowParkour = false
        mv.allowSprinting = false
      }
    }
    const path = gotoPath(bot, exact ? new goals.GoalBlock(top.x, top.y + 1, top.z) : new goals.GoalNear(top.x, top.y + 1, top.z, 3))
    try {
      await Promise.race([
        path,
        guard.promise,
        new Promise<any>((_resolve, reject) => { timer = gameClock.setTimeout(() => reject(new Error('время вышло')), Math.max(1000, Math.min(40000, deadline - gameClock.now()))) })
      ])
      const p = bot.entity.position
      return p.distanceTo(new Vec3(top.x + 0.5, top.y + 1, top.z + 0.5)) <= (exact ? 0.8 : 5) ? { ok: true } : { ok: false, error: 'на мост не вышел' }
    } catch (e) {
      try { bot.pathfinder.setGoal(null) } catch {}
      return { ok: false, error: e.message }
    } finally {
      path.cancel?.()
      bot.pathfinder.thinkTimeout = think
      if (safeFall) {
        bot._ndLavaStrict = strict0
        if (mv && savedMv) {
          mv.maxDropDown = savedMv.maxDropDown
          mv.allowParkour = savedMv.allowParkour
          mv.allowSprinting = savedMv.allowSprinting
        }
      }
      guard.stop()
      if (timer) gameClock.clearTimeout(timer)
    }
  })
}

export { legTo, walkLeg, lavaCliffEdge, narrowCliffRidge, keepBlocks, goldOnTheWay, woodOnTheWay, stoneOnTheWay, retraceHome, climbTo, climbWalk, makeBastionSearchToolFilter, isBurningNoFireRes, needsBurnBail, goldAngerActive }

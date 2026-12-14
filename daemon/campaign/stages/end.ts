'use strict'
// Этапы Края: pearls, eyes, endkit, stronghold, dragon и готовность DONE поздних этапов.
import { EYES_NEED, BEDS_END, END_PREP_PRICE } from '../flags'
import { strategyInterrupted, state, sit, died, known, bastionDry, endkitRuns, setEndkitRuns, setHuntWool, setWantBeds } from '../state'
import { log } from '../log'
import { have, dim, LOGS, COBBLE, FOOD, foodUnits, planksFor, fillersNow, nearBastion, shieldOn, spawnAtPortal, lighter,
  pearlsNow, arrowsNow, goldOn } from '../queries'
import { sense, refresh, readMemory } from '../observe'
import { READY, DONE, defStage, FOOD_STOCK, entrySupplies, stageRun } from './table'
import { EXIT_KIT, obsShort, eyesWant, notePortalEyes, nextBastion, rodsWanted, PEARL_STYLE, pearlTrips, emptyForests,
  failedHuntSites, failedHuntSite, forestEmpty, forestToHunt, endermenSecondsPerPearl } from '../nether-plan'
import { call } from '../rpc'
import { act } from '../act'
import { nightGuard, recoverGuard } from '../guards'
import { goToward, returnFromNether } from '../travel'
import { craft, sticks, sticksReserve, spares, lumber, mineSeenAll, smeltAll } from '../kit'
import { makeBed } from '../food'
import { enterNether, goldUp } from '../nether-trip'
import { OBSIDIAN_END, obsidianEnd, ARROWS_END, BUCKETS_END, fillNow, fillWant, waterWant, ENDKIT_OFF, END_SEAM,
  endPrepRelevant, endPrepOffer, pricedEndPrep, canHurtEnd, checkEndEntry, endkitPending, SH_NETHER, SH_BLIND, SH_NETHER_MIN,
  shRouteChoice, canLink, viaNetherTo, resetEndgameState } from '../endgame'
import * as gameClock from '../../src/game-clock'
// W199 (w198-l25/slot-1@66..75m): временный кулдаун на недостижимый warped_forest (15× goto NO_PATH/ROUTE_BLOCKED
// и foxhole в 105 бл. от леса внутри чернитовой ямы без кирки); снимается при получении кирки или подходе <=24 бл.
const unreachableForests = new Map<string, { fails: number, until: number, picks: number }>()
const forestReachKey = (w: { x: number, z: number }) => `${Math.round(w.x / 16)},${Math.round(w.z / 16)}`
defStage('pearls', () => !!known.portal && have('ender_pearl') + have('ender_eye') < eyesWant(), async () => {
  if (dim() !== 'the_nether') {
    // W186 (w185-l3 s3@133..134м): после возврата из Ада с hp<=12, сытостью<18 и 0 еды legacy recovery
    // звал pearls, который сразу шагал обратно в портал (4× пинг-понг overworld↔the_nether!).
    if ((state.health ?? 20) <= 12 && foodUnits() === 0 && (state.food ?? 20) < 18) {
      log(`жемчуг: в Верхнем мире с хп ${Math.round(state.health ?? 0)}, сытость ${Math.round(state.food ?? 0)}, еды 0 — в Ад без еды и лечения не возвращаюсь`)
      return
    }
    if (known.portal && state.pos && Math.hypot(known.portal.x - state.pos.x, known.portal.z - state.pos.z) > 48) {
      for (let k = 0; k < 4 && !died; k++) { await nightGuard(); if (await goToward(known.portal, 6)) break }
    }
    await sticksReserve()
    await act('kit', { for: 'nether' })
    const e = await enterNether()
    if (!(e.detail && e.detail.went)) throw new Error('в Ад не прошёл')
  }
  // Эндермены в Аду живут в искажённом лесу (WarpedForest спавнит только их и страйдеров) — охота там, а не у портала (s1-SB-1/s1c-A-6
  // 06.10: «foxhole» у портала — 0 убийств за 5 заходов). S1e: лес — по видимости (nether-forest.js: видимый нилий + биом F3 под
  // ногами, решение пользователя 09:19/09:24), не по /locate biome (S1d: «лес» по locate на y 70 — 0 нилия в 24 бл., 34 окопа без
  // единого эндермена). Не видел леса — разведка обзором (глаза пишут лес сами), а не охота где попало.
  let warped = forestToHunt()
  const forestDistance = () => !warped || !state.pos ? Infinity :
    Math.hypot(warped.x - state.pos.x, (warped.y ?? state.pos.y) - state.pos.y, warped.z - state.pos.z)
  if (warped && dim() === 'the_nether' && state.pos && forestDistance() > 24) {
    const uRec = unreachableForests.get(forestReachKey(warped))
    if (uRec && uRec.until > gameClock.now() && have(/_pickaxe$/) <= uRec.picks) {
      if (have(/_pickaxe$/) === 0) {
        log(`эндермены: искажённый лес ${warped.x},${warped.y},${warped.z} (${Math.round(forestDistance())} бл.) недостижим без кирки — пропускаю петлю goto`)
        if (process.env.ND_EM_FAIL !== '0') throw new Error('эндермены: искажённый лес недостижим без кирки')
        return
      }
      warped = null
    }
  }
  if (!died && dim() === 'the_nether' && state.pos && !failedHuntSite(state.pos) && forestDistance() > 4) {
    const view: any = await call('perceive', { mode: 'entities', radius: 16 }).catch(() => null)
    if (view?.detail?.entities?.some(e => e.name === 'enderman' && e.seen && e.pos && Math.abs(e.pos.y - state.pos.y) <= 2)) {
      warped = { ...state.pos, note: 'вижу эндермена рядом на своём уровне' }
    }
  }
  if (!warped && dim() === 'the_nether' && !died && !strategyInterrupted) {
    // W170 + W202 (w169-l25 s1@21.8м, w201-l25 s4@18.2м на (101,80,10) в 52.5 бл. от бастиона → Piglin Brute):
    // открытый explore(warped_nylium, 96) и открытый goto в <=64 бл. от известного бастиона ведут прямо в брута.
    // Сначала уходим закрытым штреком на 68 бл. наружу от бастиона (при наличии кирки), а если выйти >64 бл. не удалось
    // или кирки нет — НИКОГДА не запускаем открытый explore/goto рядом с бастионом.
    const bastionAt = (maxR = 64): { x: number, z: number } | null => {
      if (!state.pos) return null
      const list = [...(Array.isArray(known.bastions) ? known.bastions : []), known.bastion]
        .filter((x): x is { x: number, z: number } => !!x && Number.isFinite(x.x) && Number.isFinite(x.z))
      let best: { x: number, z: number } | null = null
      let bestD = maxR
      for (const b of list) {
        const d = Math.hypot(state.pos.x - b.x, state.pos.z - b.z)
        if (d <= bestD) { bestD = d; best = b }
      }
      return best
    }
    const exitBastionTunnel = async (b: { x: number, z: number }) => {
      if (!state.pos || dim() !== 'the_nether' || died || strategyInterrupted) return
      const from = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
      const dx = from.x - b.x
      const dz = from.z - b.z
      const d = Math.hypot(dx, dz)
      const ux = d >= 2 ? dx / d : 1
      const uz = d >= 2 ? dz / d : 0
      // W185 + W202: ротация угла [0, ±60°, ±120°, 180°], подъём из подвала y<=52;
      // выходим строго закрытым штреком на 68 бл. наружу — без открытого goto в зоне брута (<=64 бл.).
      const attemptIdx = Number((known as any).bastionExitAngleIdx || 0)
      ;(known as any).bastionExitAngleIdx = attemptIdx + 1
      const deg = [0, 60, -60, 120, -120, 180][attemptIdx % 6]
      const rad = deg * Math.PI / 180
      const rx = ux * Math.cos(rad) - uz * Math.sin(rad)
      const rz = ux * Math.sin(rad) + uz * Math.cos(rad)
      const tx = Math.round(from.x + rx * 68)
      const tz = Math.round(from.z + rz * 68)
      const hasPick = have(/_pickaxe$/) > 0
      if (hasPick) {
        const liftY = from.y <= 52 && attemptIdx % 2 === 1 ? Math.min(78, Math.round(from.y) + 10) : null
        log(`эндермены: стою у бастиона (${Math.round(d)} бл.) — выхожу закрытым штреком наружу к ${tx},${liftY !== null ? `${liftY},` : ''}${tz} (угол ${deg}°)`)
        await act('nether_tunnel', { x: tx, ...(liftY !== null ? { y: liftY } : {}), z: tz, radius: 6, timeoutSeconds: 90 })
        await refresh()
      } else {
        log(`эндермены: стою у бастиона (${Math.round(d)} бл.) без кирки — открытый выход мимо бастиона не запускаю`)
      }
    }
    const nearB = bastionAt()
    if (nearB) await exitBastionTunnel(nearB)
    if (died || strategyInterrupted || dim() !== 'the_nether') return
    // W194 (w193-l3/slot-3@40.3m Piglin): без золотой брони в Аду открытый explore(warped_nylium, radius:96, stepDistance:64)
    // ведёт прямо в стаю пиглинов (DAMAGE hp16 → ne_burrow → flee: DIED). Сначала пробуем надеть/скрафтить золото (goldUp);
    // если всё ещё !goldOn() — никакого открытого explore/goto по Аду: только локальный обзор, при кирке — один закрытый штрек.
    if (!goldOn() && (have(/^golden_(helmet|chestplate|leggings|boots)$/) > 0 ||
        have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9) >= 4)) {
      await goldUp()
      if (died || strategyInterrupted || dim() !== 'the_nether') return
    }
    if (!goldOn()) {
      await readMemory()
      warped = forestToHunt()
      if (!warped) {
        const view: any = await call('perceive', { mode: 'entities', radius: 48 }).catch(() => null)
        const em = (view?.detail?.entities || []).find((e: any) => e && e.name === 'enderman' && e.seen && e.pos)
        if (em) warped = { x: em.pos.x, y: em.pos.y, z: em.pos.z, note: 'вижу эндермена — охота там' }
      }
      if (!warped && have(/_pickaxe$/) > 0 && state.pos) {
        const targetY = Math.min(84, Math.max(36, Math.round(state.pos.y)))
        log('эндермены: без золотой брони в Аду — открытый explore(96) не запускаю, смещаюсь закрытым штреком')
        try { await act('nether_tunnel', { x: Math.round(state.pos.x + 48), y: targetY, z: Math.round(state.pos.z + 48), radius: 6, timeoutSeconds: 60 }) } catch {}
        await refresh()
        if (died || strategyInterrupted || dim() !== 'the_nether') return
        await readMemory()
        warped = forestToHunt()
        if (!warped) {
          const view: any = await call('perceive', { mode: 'entities', radius: 48 }).catch(() => null)
          const em = (view?.detail?.entities || []).find((e: any) => e && e.name === 'enderman' && e.seen && e.pos)
          if (em) warped = { x: em.pos.x, y: em.pos.y, z: em.pos.z, note: 'вижу эндермена — охота там' }
        }
      }
      if (died || strategyInterrupted || dim() !== 'the_nether') return
      if (!warped) {
        pearlTrips.zero = 2
        log('эндермены: без золотой брони в Аду открытую разведку нилия (96 бл.) не запускаю — нужен золотой предмет или другой этап')
        if (process.env.ND_EM_FAIL !== '0') throw new Error('эндермены: без золотой брони открытую разведку нилия не запускаю')
        return
      }
    } else {
      log('эндермены: искажённого леса глазами не видел (или видел пустым) — разведка обзором до видимого нилия')
      // W139/9 (W130/5 «леса не нашёл — охоту не начинаю»): не сдаваться с первого захода — до 2 разведок с новой
      // точки обзора и проверка видимых эндерменов (окоп radius 48); бросаем только после исчерпания попыток.
      for (let attempt = 0; attempt < 2 && !warped && !died && !strategyInterrupted; attempt++) {
        if (attempt > 0 && state.pos) {
          const bStill = bastionAt()
          if (bStill) {
            await exitBastionTunnel(bStill)
          } else {
            // W162 + W189 (w188-l3 s3@55..56м: после explore «пути нет» в закрытой коробке 4/4
            // открытый goto(+48,+48) вывел прямо в свинозомби hp 20→4→DIED): из закрытого укрытия или под угрозой
            // уходим закрытым штреком (с киркой), а без кирки не вскрываем коробку открытым goto!
            const targetY = Math.min(84, Math.max(36, Math.round(state.pos.y)))
            const unsafeOpen = !!(sit.work?.sealed || (sit.foes ?? 0) > 0)
            if (unsafeOpen) {
              if (have(/_pickaxe$/) > 0) {
                log(`эндермены: в укрытии/под угрозой (врагов ${sit.foes ?? 0}, золото ${goldOn() ? 'да' : 'нет'}) — смещаюсь закрытым штреком вместо открытого goto`)
                try { await act('nether_tunnel', { x: Math.round(state.pos.x + 48), y: targetY, z: Math.round(state.pos.z + 48), radius: 6, timeoutSeconds: 60 }) } catch {}
                await refresh()
              } else {
                log('эндермены: в укрытии/под угрозой без кирки — открытый goto не запускаю')
                break
              }
            } else {
              try { await act('goto', { x: state.pos.x + 48, y: targetY, z: state.pos.z + 48, range: 6, timeoutSeconds: 40, maxFallHp: 0 }) } catch {}
              await refresh()
            }
          }
          if (died || strategyInterrupted || dim() !== 'the_nether') return
        }
        // W197 (w196-l3/slot-1@35..36m Wither Skeleton): не запускаем открытый explore(warped_nylium, 96)
        // при видимых wither_skeleton/blaze/piglin_brute рядом (<=24 бл.) — сначала уходим закрытым штреком
        // от угрозы (с киркой), а без кирки или если угроза осталась рядом — не лезем в открытый explore.
        const threatCheck: any = await call('perceive', { mode: 'entities', radius: 24 }).catch(() => null)
        const lethalNear = (threatCheck?.detail?.entities || []).find((e: any) =>
          e && e.seen && e.pos && /^(wither_skeleton|blaze|piglin_brute)$/.test(String(e.name || '')))
        if (lethalNear) {
          if (have(/_pickaxe$/) > 0 && state.pos) {
            const dx = state.pos.x - lethalNear.pos.x
            const dz = state.pos.z - lethalNear.pos.z
            const dn = Math.hypot(dx, dz) || 1
            const tx = Math.round(state.pos.x + (dx / dn) * 48)
            const tz = Math.round(state.pos.z + (dz / dn) * 48)
            const ty = Math.min(84, Math.max(36, Math.round(state.pos.y)))
            log(`эндермены: рядом ${lethalNear.name} — ухожу от крепости/угрозы закрытым штреком к ${tx},${ty},${tz} вместо открытого explore`)
            try { await act('nether_tunnel', { x: tx, y: ty, z: tz, radius: 6, timeoutSeconds: 60 }) } catch {}
            await refresh()
            if (died || strategyInterrupted || dim() !== 'the_nether') return
            const recheck: any = await call('perceive', { mode: 'entities', radius: 24 }).catch(() => null)
            const stillLethal = (recheck?.detail?.entities || []).some((e: any) =>
              e && e.seen && /^(wither_skeleton|blaze|piglin_brute)$/.test(String(e.name || '')))
            if (stillLethal) {
              log(`эндермены: ${lethalNear.name} всё ещё рядом после штрека — открытый explore(96) не запускаю`)
              break
            }
          } else {
            log(`эндермены: рядом ${lethalNear.name} без кирки — открытый explore(96) не запускаю`)
            break
          }
        }
        // W202 (w201-l25/slot-4@18.2м): жёсткий запрет открытого explore(warped_nylium, 96) в <=64 бл. от известного бастиона!
        // Если закрытый штрек не вывел за 64 бл. (или кирки нет) — отдаём ход графу без выхода в брута.
        const stillNearB = bastionAt(64)
        if (stillNearB) {
          const bd = state.pos ? Math.round(Math.hypot(state.pos.x - stillNearB.x, state.pos.z - stillNearB.z)) : 0
          log(`эндермены: всё ещё рядом с бастионом (${bd} бл. <= 64) — открытый explore(96) не запускаю`)
          break
        }
        const ex = await act('explore', { block: 'warped_nylium', radius: 96, stepDistance: 64, timeoutSeconds: 240 })
        if (died || strategyInterrupted || dim() !== 'the_nether') return
        await readMemory()
        warped = forestToHunt()
        const at = ex && ex.detail && ex.detail.found && ex.detail.at
        if (!warped && at && !forestEmpty(at)) warped = { x: at.x, y: at.y + 1, z: at.z, note: 'увидел нилий разведкой' }
        if (!warped) {
          const view: any = await call('perceive', { mode: 'entities', radius: 48 }).catch(() => null)
          const em = (view?.detail?.entities || []).find((e: any) => e && e.name === 'enderman' && e.seen && e.pos)
          if (em) warped = { x: em.pos.x, y: em.pos.y, z: em.pos.z, note: 'вижу эндермена — охота там' }
        }
      }
      if (died || strategyInterrupted) return
      // S1f: не нашёл — неудача стратегии (директор отступает по времени и берёт другие: стержни), а не «успех без прогресса»: s1f-H1-1 —
      // HuntEndermen выбран 17 раз подряд, 45 игр. мин разведки нилия без леса, крепость известна, к спавнеру не вернулся. ND_EM_FAIL=0 — прежнее.
      if (!warped) { pearlTrips.zero = 2; log('эндермены: леса не нашёл — охоту не начинаю'); if (process.env.ND_EM_FAIL !== '0') throw new Error('эндермены: искажённого леса не нашёл'); return }
    }
  }
  if (warped && dim() === 'the_nether' && state.pos && forestDistance() > 4) {
    const dBefore = forestDistance()
    log(`эндермены: к искажённому лесу ${warped.x},${warped.y},${warped.z} (${Math.round(dBefore)} бл., ${warped.note || ''})`)
    await goToward({ x: warped.x, y: warped.y, z: warped.z }, 16)
    await refresh()
    const dMid = forestDistance()
    const picklessStalledFar = have(/_pickaxe$/) === 0 && dMid > 48 && dMid > dBefore - 8
    // Штрек кончается в толще у леса — окопу нужен открытый пол леса (s1c-E-1 06.10: «эндерменов не вижу», 5 заходов по 400 с
    // из штрека, 0 убийств): на сам увиденный нилий (запись — видимый блок + 1).
    if (!died && !strategyInterrupted && dim() === 'the_nether' && !picklessStalledFar) {
      await act('goto', { x: warped.x, y: warped.y, z: warped.z, range: 2,
        ...(Number.isFinite(warped.y) ? { exactY: true, climb: true } : {}), timeoutSeconds: 60 })
      await refresh()
    }
    const dAfter = forestDistance()
    if (!died && !strategyInterrupted && dim() === 'the_nether' && dAfter > 24 && dAfter > dBefore - 16) {
      const fKey = forestReachKey(warped)
      const prev = unreachableForests.get(fKey)
      const fails = (prev?.fails || 0) + 1
      const picksNow = have(/_pickaxe$/)
      if (picksNow === 0 || fails >= 2) {
        unreachableForests.set(fKey, { fails, until: gameClock.now() + 300000, picks: picksNow })
      } else {
        unreachableForests.set(fKey, { fails, until: 0, picks: picksNow })
      }
      log(`эндермены: не дошёл до искажённого леса (${Math.round(dBefore)} → ${Math.round(dAfter)} бл., кирок ${picksNow}) — окоп вдали от леса не рою`)
      if (process.env.ND_EM_FAIL !== '0') throw new Error('эндермены: не дошёл до искажённого леса — окоп вдали от леса не рою')
      return
    }
    if (dAfter <= 24) unreachableForests.delete(forestReachKey(warped))
  }
  for (let i = 0; i < 8 && have('ender_pearl') + have('ender_eye') < eyesWant(); i++) {
    await recoverGuard()
    if (died || dim() !== 'the_nether') return
    if ((state.health ?? 20) < 14 && have(FOOD)) await act('eat')
    await spares(400)
    if (fillersNow() < 12 && !nearBastion(state.pos, 90)) {
      await act('mine', { block: 'netherrack', count: 24, radius: 8, timeoutSeconds: 90 })
      await refresh()
    }
    if (fillersNow() < 6) { log(`блоков на окоп нет (${fillersNow()}) — охоту не начинаю`); break }
    const p0 = have('ender_pearl')
    const startSite = state.pos && { ...state.pos }
    const tHunt = gameClock.now()
    const h = await act('pearls', { ...(process.env.ND_BASTION_PRICE === '1' ? { mode: 'hunt' } : {}), count: eyesWant() - have('ender_eye') - have('ender_pearl'), timeoutSeconds: 400, style: PEARL_STYLE })
    await refresh()
    const hd = (h && h.detail) || {}
    if (process.env.ND_EM_PRICE_RECEIPTS !== '1') {
      pearlTrips.seconds += (gameClock.now() - tHunt) / 1000
      pearlTrips.pearls += Math.max(0, have('ender_pearl') - p0)
      if (process.env.ND_NE_RECOVER !== '1' || hd.prepared !== false) pearlTrips.zero = (Number(hd.seenEndermen) || 0) > 0 ? 0 : pearlTrips.zero + 1
    }
    const outOfReach = hd.prepared && hd.style === 'окоп' && hd.seenEndermen > 0 && hd.moves > 0 &&
      hd.kills === 0 && !hd.stares && !hd.pokes && !hd.hits && !hd.openFights && /время вышло/.test(hd.stopped || '')
    if (process.env.ND_NE_RECOVER === '1' && (hd.prepared === false || outOfReach)) {
      if (outOfReach && startSite) failedHuntSites.push(startSite)
      if (state.pos) failedHuntSites.push({ ...state.pos })
      if (outOfReach) throw new Error('эндермены видны, но из проверенных укрытий их не достать — другой подход')
      throw new Error('эндермены: окоп не подготовлен — другой наблюдаемый участок, лес не объявляю пустым')
    }
    log(`жемчуг: ${have('ender_pearl')} (+очей ${have('ender_eye')}); эндерменов в виду за заход ${hd.seenEndermen ?? '?'}; цена ${Math.round(endermenSecondsPerPearl())} с/жемчуг`)
    // Два захода подряд без единого эндермена в виду — место пустое (S1d: 23–40 мин охоты без единого): лес помечен, охота кончена.
    if (pearlTrips.zero >= 2) {
      pearlTrips.zero = 0
      log('эндермены: 2 захода подряд без единого в виду — место пустое, охоту прекращаю')
      if (state.pos) emptyForests.push({ x: state.pos.x, z: state.pos.z })
      break
    }
  }
})

// Резерв 1–2 жемчужин на Энд (pearlApproach / pearl clutch) поверх обязательных очей (SPEEDRUN.md S1/E6).
function eyesCraftTarget () {
  const searchTarget = eyesWant()
  if (known.endPortal) return searchTarget
  // Цена ещё одного бартера может оправдать уход с 11, но ингредиенты в рюкзаке уже добыты.
  const available = have('ender_eye') + Math.min(have('ender_pearl'), have('blaze_powder') + 2 * have('blaze_rod'))
  const want = Math.max(searchTarget, Math.min(EYES_NEED, available))
  const reserve = Math.max(0, Number(process.env.ND_END_PEARL_RESERVE ?? 2))
  const minEyes = Math.min(want, EYES_NEED)
  const capByReserve = have('ender_eye') + Math.max(0, have('ender_pearl') - reserve)
  return Math.min(want, Math.max(minEyes, capByReserve))
}
defStage('eyes', () => have('ender_eye') < eyesCraftTarget() && have('ender_pearl') > 0 && (have('blaze_rod') + have('blaze_powder')) > 0, async () => {
  const want = Math.min(eyesCraftTarget() - have('ender_eye'), have('ender_pearl'))
  if (want <= 0) return
  const beforeEyes = have('ender_eye')
  if (have('blaze_powder') < want) await craft('blaze_powder', Math.min(2 * have('blaze_rod'), want - have('blaze_powder') + 1))
  await craft('ender_eye', Math.min(want, have('blaze_powder')))
  // W190: при забитом 36/36 рюкзаке (как в l25/s1 после бастиона+крепости) крафт может сорваться из-за нехватки слота —
  // чистим мусор один раз и повторяем крафт очей, не задерживая LeaveNether.
  if (have('ender_eye') < beforeEyes + want && !died && !strategyInterrupted && have('ender_pearl') > 0 && (have('blaze_rod') + have('blaze_powder')) > 0) {
    await act('pack', { mode: 'tidy' }).catch(() => null)
    await refresh()
    const rem = Math.min(eyesCraftTarget() - have('ender_eye'), have('ender_pearl'))
    if (rem > 0) {
      if (have('blaze_powder') < rem) await craft('blaze_powder', Math.min(2 * have('blaze_rod'), rem - have('blaze_powder') + 1))
      await craft('ender_eye', Math.min(rem, have('blaze_powder')))
    }
  }
})
defStage('endkit', () => endkitPending() && dim() === 'overworld', async () => {
  if (END_PREP_PRICE) { await pricedEndPrep(); return }
  setEndkitRuns(endkitRuns + 1)
  const beforeSnap = [have(/_bed$/), have('water_bucket'), have(/_boat$/), have('bow'), arrowsNow(), have('golden_apple'), obsidianEnd(), fillNow()].join(',')
  const farFromPortal = !!(known.portal && state.pos && Math.hypot(known.portal.x - state.pos.x, known.portal.z - state.pos.z) > 400)
  await nightGuard()
  await sense()
  if (!sit.surface && !sit.night) await act('shelter', { mode: 'exit' })
  const bucketsLack = () => Math.max(0, waterWant() - have('water_bucket') - have(/^bucket$/))
  if (bucketsLack() > 0) {
    await refresh()
    const ironWant = () => 3 * bucketsLack()
    for (let k = 0; k < 5 && have('iron_ingot') + have('raw_iron') < ironWant() && !died; k++) {
      await nightGuard()
      const m = await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: ironWant() - have('iron_ingot') - have('raw_iron'), radius: 48, timeoutSeconds: 150 })
      if (m.detail && m.detail.dug) continue
      await mineSeenAll('iron_ore,deepslate_iron_ore', 48)
      if (have('iron_ingot') + have('raw_iron') >= ironWant()) break
      const e = await act('explore', { block: 'iron_ore', radius: 48, stepDistance: 60, timeoutSeconds: 120 })
      if (!(e.detail && e.detail.found)) break
    }
    await smeltAll('raw_iron', 'iron_ingot')
    for (let k = 0; k < BUCKETS_END && bucketsLack() > 0 && have('iron_ingot') >= 3; k++) { await craft('bucket'); await refresh() }
  }
  for (let k = 0; k < BUCKETS_END && have(/^bucket$/) && have('water_bucket') < BUCKETS_END && !died; k++) {
    const n = have('water_bucket')
    await act('bucket', { fluid: 'water', radius: 48 })
    await refresh()
    if (have('water_bucket') <= n) break
  }
  if (fillNow() < fillWant()) {
    const m = await act('mine', { block: 'stone,deepslate,andesite,diorite,granite,tuff', count: Math.min(64, fillWant() - fillNow()), radius: 24, timeoutSeconds: 120 })
    await refresh()
    log(`блоки на Край: ${fillNow()} из ${fillWant()}${m.detail && m.detail.dug ? '' : ' (не добыл)'}`)
  }
  for (let k = 0; k < 2 && have('golden_apple') < 2 && have('apple') > 0 && have('gold_ingot') + 9 * have('gold_block') >= 8 && !died; k++) {
    if (have('gold_ingot') < 8 && have('gold_block')) await craft('gold_ingot', 9)
    const n = have('golden_apple')
    await craft('golden_apple')
    await refresh()
    if (have('golden_apple') <= n) break
  }
  if (have(/_bed$/) < BEDS_END) {
    const l = await act('structure', { mode: 'list' })
    const v = ((l.detail && l.detail.known) || []).filter(x => x.kind === 'village' && x.dist != null && x.dist < 300).sort((a, b) => a.dist - b.dist)[0]
    if (v) {
      log(`за кроватями — деревня ${v.at.x},${v.at.z} (${v.dist} бл.)`)
      for (let k = 0; k < 8 && !died; k++) { await nightGuard(); if (await goToward(v.at, 24)) break }
      await act('structure', { mode: 'explore', kind: 'village', x: v.at.x, z: v.at.z, beds: BEDS_END, timeoutSeconds: 240 })
      await refresh()
      log(`деревня: кроватей ${have(/_bed$/)}`)
    }
  }
  // Лук из string×3 крафтить ДО makeBed: иначе makeBed сжигал 4 нити из 6 в 1 бесполезную шерсть и оставлял бота без лука (w17c-l2-sh-dragon s1..s4).
  if (!have('bow') && have('string') >= 3) { await sticks(3); await craft('bow') }
  if (have(/_bed$/) < BEDS_END) {
    // Далеко от портала базы (например, уже у крепости на 1200+ бл. — w17c-l2-sh-dragon s1/s3): stageRun('food') звал
    // homeLeash() и уводил бота обратно к спавну! Охотимся за шерстью только рядом с базой или при острой нехватке еды.
    if (!farFromPortal && have(FOOD) < 6) {
      setWantBeds(BEDS_END)
      setHuntWool(true)
      try { await stageRun('food')() } finally { setHuntWool(false) }
    }
    for (let k = 0; k < BEDS_END && have(/_bed$/) < BEDS_END && have(/_wool$/) >= 3; k++) {
      const n = have(/_bed$/)
      if (have(/_planks$/) < 3 && !have(LOGS)) await lumber(2)
      await makeBed()
      await refresh()
      if (have(/_bed$/) <= n) break
    }
    setWantBeds(1)
  }
  for (let k = 0; k < 8 && arrowsNow() < ARROWS_END && have('feather') && !died; k++) {
    if (!have('flint')) {
      const g = await act('mine', { block: 'gravel', dry: true, count: 6, radius: 40, timeoutSeconds: 120 })
      if (!(g.detail && g.detail.dug)) break
      await refresh()
      if (!have('flint')) continue
    }
    await sticks(2)
    const c: any = await craft('arrow', 4)
    if (c && c.status !== 'done') break
  }
  if (!have(/_boat$/)) {
    const canCraftBoatLocally = have(/_planks$/) >= 5 || have(LOGS) >= 2
    if (!canCraftBoatLocally && !farFromPortal) await lumber(3)
    if (have(/_planks$/) < 5 && have(LOGS) > 0) { const p = planksFor(); if (p) await craft(p, 8) }
    if (have(/_planks$/) >= 5) {
      await act('ride', { kind: 'boat', mode: 'craft' })
      await refresh()
    }
  }
  if (obsidianEnd() < OBSIDIAN_END && have(/^(diamond|netherite)_pickaxe$/) && !died) {
    await act('obsidian', { count: OBSIDIAN_END - obsidianEnd(), radius: 24, timeoutSeconds: 300 })
  }
  const afterSnap = [have(/_bed$/), have('water_bucket'), have(/_boat$/), have('bow'), arrowsNow(), have('golden_apple'), obsidianEnd(), fillNow()].join(',')
  if (afterSnap === beforeSnap && canHurtEnd() && have('ender_eye') >= Math.min(10, EYES_NEED)) {
    setEndkitRuns(3)
    log('endkit: локального прогресса нет, базовый набор боя есть — не трачу время на поверхности, перехожу к крепости/Энду')
  }
  log(`набор на дракона: кроватей ${have(/_bed$/)}, обсидиана ${obsidianEnd()}, стрел ${arrowsNow()}, вёдер воды ${have('water_bucket')}, блоков ${fillNow()}, золотых яблок ${have('golden_apple')}, лук ${have('bow') ? 'есть' : 'нет'}, лодка ${have(/_boat$/) ? 'есть' : 'нет'}`)
})
const strongholdReliable = (sh: any) => !!(sh && (sh.refined === true || (typeof sh.p === 'number' && sh.p >= 0.8) || (sh.refined === undefined && sh.p === undefined)))
function syncStrongholdRouteState () {
  const k = known.stronghold && Number.isFinite(known.stronghold.x) && Number.isFinite(known.stronghold.z)
    ? `${Math.round(known.stronghold.x)},${Math.round(known.stronghold.z)}` : null
  if (k !== shRouteKey) { shRouteKey = k; altTried = false; detours = 0; shCliffShifts = 0 }
}
function resetEndStageState () {
  altTried = false
  detours = 0
  shRouteKey = null
  shRoomTacticalStreak = 0
  shCliffShifts = 0
  lastDragonHp = null
  lastCrystalsLeft = null
  resetEndgameState()
}
defStage('stronghold', () => dim() !== 'the_end' && (have('ender_eye') >= Math.min(10, EYES_NEED) || !!known.endPortal) && (!known.endPortal || process.env.ND_END_ENTRY !== '0') &&
  // ND_GRAPH_END_ORDER: крепость ищется и с несобранным набором на дракона; найден портал — набор (endkit), затем вход.
  (!endkitPending() || (process.env.ND_GRAPH_END_ORDER === '1' && !known.endPortal)), async () => {
  syncStrongholdRouteState()
  if (known.endPortal && process.env.ND_END_ENTRY !== '0') {
    await refresh()
    if (dim() !== 'overworld') return
    if (endkitPending()) { log('портал найден, но набор на дракона ещё не собран — сперва endkit'); return }
    notePortalEyes(await act('stronghold', { mode: 'room', timeoutSeconds: 120 }))
    if (!ENDKIT_OFF) await act('kit', { for: 'end' })
    await ensureEndPickaxe(100)
    await checkEndEntry()
    if (died || dim() !== 'overworld') return
    notePortalEyes(await act('stronghold', { mode: 'fill', enter: true, timeoutSeconds: 90 }))
    await refresh()
    return
  }
  if (dim() === 'the_nether') {
    const stay = process.env.ND_SH_STAY === '1' || process.env.ND_END_ENTRY !== '0'
    let out = false
    if (obsShort() && (EXIT_KIT || (nextBastion() && bastionDry < 3))) {
      log(`выход у крепости Края — нужно 10 обсидиана, есть ${have('obsidian')}: сперва бартер (ND_OBS_EXIT)`)
      return
    }
    if (SH_NETHER && known.stronghold && strongholdReliable(known.stronghold) && canLink()) {
      out = await viaNetherTo({ x: known.stronghold.x, z: known.stronghold.z }, 'к крепости Края')
      if (out && !stay) return
    } else if (SH_BLIND && !known.stronghold && canLink() && state.pos) {
      const b = await act('stronghold', { mode: 'blind' })
      const plan = (b.detail && b.detail.overworld) ? b.detail : null
      out = !!(plan && await viaNetherTo(plan.overworld, `слепой выход (в среднем ~${plan.expectThere} бл. до крепости)`))
      if (out && !stay) return
    }
    if (!out || dim() !== 'overworld') {
      if ((EXIT_KIT || canLink()) && SH_NETHER && known.stronghold && strongholdReliable(known.stronghold) && !died) {
        log('переход к крепости по Аду не закончен — продолжаю отсюда, путь домой не начинаю')
        return
      }
      if (dim() === 'the_nether') await returnFromNether()
      return
    }
    log('у крепости Края: дальше в этом же ходе (ND_SH_STAY)')
    if (END_SEAM && endkitPending()) { log('перед комнатой — сборы на дракона здесь, наверху'); return }
  }
  if (have(/_bed$/)) await act('sleep', { mode: 'take' })
  if (!known.stronghold) {
    for (let t = 0; t < 2 && !died && dim() === 'overworld'; t++) {
      const r = await act('stronghold', { mode: 'find', timeoutSeconds: 400 })
      const d = r.detail || {}
      const pt = d.at || d.estimate
      if (!pt) break
      const reliable = strongholdReliable(d)
      if (reliable) {
        known.stronghold = { ...pt, ...(d.refined !== undefined ? { refined: d.refined } : {}), ...(d.p !== undefined ? { p: d.p } : {}) }
        break
      }
      log(`триангуляция не точна (p=${d.p ?? '?'}, refined=${d.refined}) — без подтверждённого пересечения в Ад не иду`)
      if (t === 0 && have('ender_eye') > 0 && state.pos) {
        // Перпендикулярный шаг от луча первого броска (а не слепое +32,+32, которое может идти вдоль луча).
        const bDeg = d.throws && d.throws[0] && Number.isFinite(d.throws[0].bearingDeg) ? d.throws[0].bearingDeg : null
        const rayRad = bDeg !== null
          ? bDeg * Math.PI / 180
          : Math.atan2(pt.x - state.pos.x, pt.z - state.pos.z)
        const perp = rayRad + Math.PI / 2
        const stepX = Math.round(state.pos.x + Math.sin(perp) * 32)
        const stepZ = Math.round(state.pos.z + Math.cos(perp) * 32)
        await nightGuard()
        await goToward({ x: stepX, z: stepZ }, 6)
        await refresh()
        continue
      }
      known.stronghold = { ...pt, refined: false, p: d.p ?? 0 }
    }
    syncStrongholdRouteState()
  }
  if (SH_NETHER && known.stronghold && strongholdReliable(known.stronghold) && state.pos && dim() === 'overworld' && !died && canLink()) {
    await sense()
    const sticks = have('stick') + 4 * Math.floor((have(/_planks$/) + 4 * have(LOGS)) / 2)
    const spares = have('crafting_table') ? Math.min(3, Math.floor(have(COBBLE) / 3), Math.floor(sticks / 2)) : 0
    const choice = shRouteChoice({
      pos: state.pos,
      stronghold: known.stronghold,
      portal: known.portal,
      dimension: dim(),
      obsidian: have('obsidian'),
      hasDiamondPick: have(/^(diamond|netherite)_pickaxe$/) > 0,
      hasIgniter: !!lighter(),
      hasBoat: have(/_boat$/) > 0,
      pickSwings: (sit.pickLeft ?? 0) + spares * 131,
      shNether: SH_NETHER,
      canLinkNow: canLink()
    })
    if (choice.route === 'nether') {
      log(`маршрут к крепости: Ад 8:1 (${choice.netherS}с < пешком ${choice.walkS}с, ${choice.dist} бл.)`)
      await viaNetherTo({ x: known.stronghold.x, z: known.stronghold.z }, 'к крепости Края')
      await refresh()
      if (dim() === 'the_nether') {
        if (canLink() && !died) {
          log('путь к крепости по Аду ещё идёт — остаюсь в Аду, продолжу к цели')
          return
        }
        await returnFromNether()
        return
      }
    }
  }
  for (let k = 0; k < 6 && known.stronghold && state.pos && !died && dim() === 'overworld'; k++) {
    await refresh()
    await sense()
    const far = Math.hypot(known.stronghold.x - state.pos.x, known.stronghold.z - state.pos.z)
    if (far <= 160) break
    log(`к крепости ${known.stronghold.x},${known.stronghold.z}: ${Math.round(far)} блоков`)
    await nightGuard()
    await recoverGuard()
    if ((state.health ?? 20) < 12 && have(FOOD)) await act('eat')
    // В воде с лодкой — переплыть на лодке (~8 бл/с), а не буксовать в goto (w17a-l2-end s3: 8 мин «застрял (water)»).
    if (sit.inWater && have(/_boat$/) > 0 && !died) {
      const bBefore = state.pos ? { ...state.pos } : null
      await act('ride', { kind: 'boat', mode: 'go', x: known.stronghold.x, z: known.stronghold.z, timeoutSeconds: 180 })
      await refresh()
      if (bBefore && state.pos && Math.hypot(state.pos.x - bBefore.x, state.pos.z - bBefore.z) >= 24) continue
    }
    await goToward({ x: known.stronghold.x, z: known.stronghold.z }, 150)
  }
  if (!END_SEAM && known.stronghold && state.pos && dim() === 'overworld' && have(/_bed$/) >= 2) {
    await readMemory()
    const sb = known.spawnBed
    const nearS = Math.hypot(known.stronghold.x - state.pos.x, known.stronghold.z - state.pos.z) <= 200
    const sbNear = sb && Math.hypot(sb.x - known.stronghold.x, sb.z - known.stronghold.z) <= 220
    if (nearS && !sbNear) await act('sleep', { mode: 'spawn', why: 'у крепости Края' })
  }
  for (let i = 0; i < 6 && !known.endPortal; i++) {
    await recoverGuard()
    if (died) return
    if (dim() === 'overworld') {
      await sense()
      if (sit.surface) await nightGuard()
      else if (!have(/_pickaxe$/) && have(COBBLE) >= 3) await ensureEndPickaxe(1)
      else if (have('torch') < 4 && have(/^(coal|charcoal)$/) >= 1 && have('stick') >= 1) await act('craft', { item: 'torch', count: 4 })
    }
    const r = await act('stronghold', { mode: 'room', timeoutSeconds: 500 })
    notePortalEyes(r)
    const rd = r.detail || {}
    const roomProgressed = !!(rd.room || (Number(rd.bricksSeen) || 0) > 0 || (Number(rd.walked) || 0) >= 6 ||
      (rd.went && ((Number(rd.went.dug) || 0) >= 4 || !!rd.went.bricks || !!rd.went.inside)))
    if (roomProgressed) {
      shRoomTacticalStreak = 0
      if (known.stronghold && ((Number(rd.bricksSeen) || 0) > 0 || (rd.went && (rd.went.bricks || rd.went.inside)))) {
        known.stronghold.entered = true
      }
    }
    if (rd.room) { known.endPortal = rd.room.centre || rd.room; break }
    if (r.status === 'interrupted' || r.code === 'TACTICAL') {
      if (died) break
      if (strategyInterrupted) {
        if (roomProgressed || shRoomTacticalStreak < 2) {
          if (!roomProgressed) shRoomTacticalStreak++
          throw Object.assign(new Error('STRATEGY_INTERRUPTED: разведка крепости прервана тактикой — продолжаю'), { strategyInterrupted: true })
        }
        shRoomTacticalStreak = 0
        break
      }
      await recoverGuard()
      if ((state.health ?? 20) < 12 && have(FOOD) && !sit.foes) await act('eat')
      continue
    }
    if (r.detail && /спуск встал.*за ступенью обрыв/.test(String(r.detail.stopped || '')) && state.pos && !died && dim() === 'overworld') {
      // Персистентный счётчик поворота: после TACTICAL следующий вызов не повторяет ту же клетку обрыва (w26 s4: 3× -82,63,1414).
      const ang = (shCliffShifts++ % 4) * (Math.PI / 2)
      const sx = Math.round(state.pos.x + Math.cos(ang) * 8)
      const sz = Math.round(state.pos.z + Math.sin(ang) * 8)
      log(`спуск у обрыва — смещаюсь на 8 бл. к ${sx},${sz}`)
      await sense()
      if (sit.surface) await goToward({ x: sx, z: sz }, 2)
      else await act('goto', { x: sx, y: Math.round(state.pos.y), z: sz, range: 2, surface: false, timeoutSeconds: 45, maxFallHp: 0 })
      continue
    }
    if (process.env.ND_ROOM_MAP !== '0' && require('../../src/stronghold').mappedRoom(known.stronghold)) {
      log(`подход к комнате по карте остановлен: ${(r.detail || {}).stopped || r.error || 'нет прогресса'} — одинаковый вызов в этом ходе не повторяю`)
      break
    }
    const went = r.detail && r.detail.went
    const ocean = went && went.ocean
    if (ocean && ocean.onTheWay && detours < 2 && known.stronghold && state.pos) {
      const S = known.stronghold
      const me = state.pos
      const mx = (me.x + S.x) / 2; const mz = (me.z + S.z) / 2
      const d = Math.hypot(S.x - me.x, S.z - me.z) || 1
      const side = detours === 0 ? 1 : -1
      const P = { x: Math.round(mx - (S.z - me.z) / d * 150 * side), z: Math.round(mz + (S.x - me.x) / d * 150 * side) }
      detours++
      log(`на прямой к крепости море — крюк через ${P.x},${P.z}`)
      for (let k = 0; k < 6 && !died; k++) { if (dim() === 'overworld') await nightGuard(); if (await goToward(P, 12)) break }
      continue
    }
    if (ocean && !ocean.onTheWay && Array.isArray(ocean.alternatives) && ocean.alternatives.length && !altTried) {
      altTried = true
      const me = state.pos || { x: 0, z: 0 }
      const pts = ocean.alternatives.map(a => { const b = a.bearingDeg * Math.PI / 180; return { x: Math.round(1900 * Math.sin(b)), z: Math.round(1900 * Math.cos(b)) } })
        .sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))
      const P = pts[0]
      log(`крепость под морем — иду к другой крепости кольца: точка ${P.x},${P.z} (${Math.round(Math.hypot(P.x - me.x, P.z - me.z))} бл.)`)
      const originPos = state.pos ? { x: state.pos.x, z: state.pos.z } : null
      let travelStalls = 0
      if (canLink()) {
        await viaNetherTo(P, 'к другой крепости кольца')
        await refresh()
      } else {
        for (let k = 0; k < 8 && !died; k++) {
          if (dim() === 'overworld') await nightGuard()
          const p0 = state.pos ? { x: state.pos.x, z: state.pos.z } : null
          const t = await act('stronghold', { mode: 'travel', x: P.x, z: P.z, go: false, timeoutSeconds: 500 })
          if (t.detail && t.detail.arrived) break
          await recoverGuard()
          const moved = p0 && state.pos ? Math.hypot(state.pos.x - p0.x, state.pos.z - p0.z) : 0
          if (moved < 8) { if (++travelStalls >= 2) break } else travelStalls = 0
        }
      }
      const movedTotal = originPos && state.pos ? Math.hypot(state.pos.x - originPos.x, state.pos.z - originPos.z) : 0
      if (!died && dim() === 'overworld' && movedTotal >= 200) {
        const f = await act('stronghold', { mode: 'find', timeoutSeconds: 400 })
        if (f.detail && (f.detail.at || f.detail.estimate)) known.stronghold = f.detail.at || f.detail.estimate
        log(`новая крепость: ${JSON.stringify(known.stronghold)}`)
      }
    }
  }
  if (known.endPortal && process.env.ND_END_ENTRY !== '0' && !died && dim() === 'overworld') {
    if (endkitPending()) {
      log('портал найден, но набор на дракона ещё не собран — вход отложен до endkit')
      return
    }
    if (!ENDKIT_OFF) await act('kit', { for: 'end' })
    await ensureEndPickaxe(100)
    await checkEndEntry()
    if (died || dim() !== 'overworld') return
    const r = await act('stronghold', { mode: 'fill', enter: true, timeoutSeconds: 90 })
    notePortalEyes(r)
    await refresh()
    log(`вход в Энд после комнаты: ${(r.detail || {}).entered && dim() === 'the_end' ? 'подтверждён' : 'не завершён'}`)
  }
})
let altTried = false
let detours = 0
let shRouteKey: string | null = null
let shRoomTacticalStreak = 0
let shCliffShifts = 0
let lastDragonHp: number | null = null
let lastCrystalsLeft: number | null = null

// Перед входом в Энд с почти сломанной киркой (w19-l2-sh-dragon s4: 24 удара -> сломалась в стене острова на x=92)
// скрафтить запасную кирку прямо из карманных ресурсов без подъёма на поверхность и без рубки леса;
// также скрафтить лук из карманных нитей/палок при наличии стрел (w30 s3: string×7, stick×6, spectral_arrow×12, без лука).
async function ensureEndPickaxe (minSwings = 100) {
  if (died || dim() !== 'overworld') return false
  await sense()
  if (!have('bow') && arrowsNow() > 0 && have('string') >= 3 && have('crafting_table')) {
    const canBowStick = have('stick') >= 3 || have(/_planks$/) >= 2 || have(LOGS) >= 1
    if (canBowStick) {
      if (have('stick') < 3) {
        if (have(/_planks$/) < 2 && have(LOGS) >= 1) { const p = planksFor(); if (p) await act('craft', { item: p, count: 4 }) }
        await refresh()
        if (have(/_planks$/) >= 2) await act('craft', { item: 'stick', count: 4 })
        await refresh()
      }
      if (have('stick') >= 3) {
        const rb = await act('craft', { item: 'bow', count: 1 })
        await refresh()
        if (rb.status === 'done' && have('bow')) log('перед входом в Энд: скрафтил лук из карманных нитей и палок')
      }
    }
  }
  if ((sit.pickLeft ?? 0) >= minSwings) return false
  const pickItem = have('diamond') >= 3 ? 'diamond_pickaxe'
    : have('iron_ingot') >= 3 ? 'iron_pickaxe'
      : have(COBBLE) >= 3 ? 'stone_pickaxe'
        : null
  if (!pickItem) return false
  let canStick = have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1
  // Если в крепости сломали все кирки, а досок только 0–1 (w34 s1: oak_planks×1, 8/10 кристаллов и ступор на 2 клетках без кирки!) —
  // Доски пола или стеллажа дают палки; из заборов палки не крафтятся.
  const needPlanks = (have('crafting_table') ? 0 : 4) + (have('stick') >= 2 ? 0 : 2)
  if ((!canStick || !have('crafting_table')) && have(/_planks$/) < needPlanks && have(LOGS) < 1) {
    await act('mine', { block: 'any_planks', count: needPlanks - have(/_planks$/), radius: 16, timeoutSeconds: 25, fair: true, dry: true })
    await refresh()
    if (!have('crafting_table') && have(/_planks$/) >= 4) {
      await act('craft', { item: 'crafting_table', count: 1 })
      await refresh()
    }
    canStick = have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1
  }
  if (!have('crafting_table') || !canStick) return false
  if (have('stick') < 2) {
    if (have(/_planks$/) < 2) { const p = planksFor(); if (p) await act('craft', { item: p, count: 4 }) }
    await refresh()
    if (have(/_planks$/) >= 2) await act('craft', { item: 'stick', count: 4 })
    await refresh()
  }
  if (have('stick') < 2) return false
  const before = have(pickItem)
  const r = await act('craft', { item: pickItem, count: 1 })
  await refresh()
  if (r.status === 'done' && have(pickItem) > before) {
    log(`перед входом в Энд: скрафтил запасную ${pickItem} (было ${sit.pickLeft ?? 0} ударов)`)
    return true
  }
  return false
}

DONE.prep = () => entrySupplies() && known.portal ? READY.nether() && !!lighter() : shieldOn() && lighter() && foodUnits() >= FOOD_STOCK && (spawnAtPortal() || have(/_bed$/) > 0)
DONE.nether = () => !rodsWanted()
DONE.bastion = () => pearlsNow() >= eyesWant() && !obsShort()
DONE.pearls = () => have('ender_pearl') + have('ender_eye') >= eyesWant()
DONE.eyes = () => have('ender_eye') >= eyesWant()
DONE.endkit = () => END_PREP_PRICE ? endPrepRelevant() && (ENDKIT_OFF || !endPrepOffer())
  : (have(/_bed$/) >= BEDS_END && obsidianEnd() >= OBSIDIAN_END && have('water_bucket') >= waterWant() &&
    have(/_boat$/) > 0 && fillNow() >= fillWant()) ||
    (process.env.ND_END_GEAR_PRICE !== '0' && endkitRuns >= 3 && (!!known.endPortal || have('ender_eye') >= Math.min(10, EYES_NEED)) && canHurtEnd())
DONE.stronghold = () => process.env.ND_END_ENTRY !== '0' ? dim() === 'the_end' : !!known.endPortal

defStage('dragon', () => !known.dragonWon && (dim() === 'the_end' || !!known.endPortal), async () => {
  if (dim() !== 'the_end') {
    if (dim() === 'the_nether' && !(await returnFromNether())) return
    const E = known.endPortal
    const portalDist = () => {
      if (!E || !state.pos) return 0
      const horiz = Math.hypot(E.x - state.pos.x, E.z - state.pos.z)
      const vert = E.y != null ? Math.abs(E.y - state.pos.y) : 0
      return Math.max(horiz, vert)
    }
    for (let k = 0; k < 8 && E && state.pos && !died && portalDist() > 12; k++) {
      await nightGuard()
      if (Number.isFinite(E.y) && Math.hypot(E.x - state.pos.x, E.z - state.pos.z) <= 128) {
        const startDist = portalDist()
        await act('goto', { x: E.x, y: E.y, z: E.z, range: 3, exactY: true, timeoutSeconds: 90 })
        await refresh()
        if (died) return
        if (portalDist() >= startDist - 1) {
          notePortalEyes(await act('stronghold', { mode: 'room', timeoutSeconds: 120 }))
          break
        }
      } else {
        await goToward(E, 4)
      }
      await refresh()
    }
    await act('kit', { for: 'end' })
    await ensureEndPickaxe(100)
    if (!END_SEAM && have(/_bed$/) >= 2) await act('sleep', { mode: 'spawn', why: 'у портала в Энд' })
    await checkEndEntry()
    if (died) return
    const f = await act('stronghold', { mode: 'fill', enter: true, timeoutSeconds: 200 })
    notePortalEyes(f)
    if (!(f.detail && f.detail.entered)) throw new Error('в Энд не вошёл')
    await refresh()
  }
  let dragonHp = lastDragonHp
  const tDragonStage = gameClock.now()
  for (let i = 0; i < 6 && !known.dragonWon; i++) {
    if (died || dim() !== 'the_end') return
    if (i > 0 && gameClock.now() - tDragonStage >= 680000) break
    // В Энде с 0 кирок при живых кристаллах в клетках — скрафтить запасную кирку из карманных материалов прямо на острове.
    if (have(/_pickaxe$/) === 0 && (lastCrystalsLeft === null || lastCrystalsLeft > 0) && have('crafting_table') && have(COBBLE) >= 3) {
      const canEndStick = have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1
      if (canEndStick) {
        if (have('stick') < 2) {
          if (have(/_planks$/) < 2 && have(LOGS) >= 1) { const p = planksFor(); if (p) await act('craft', { item: p, count: 4 }); await refresh() }
          if (have(/_planks$/) >= 2) { await act('craft', { item: 'stick', count: 4 }); await refresh() }
        }
        if (have('stick') >= 2) {
          await act('craft', { item: 'stone_pickaxe', count: 1 })
          await refresh()
        }
      }
    }
    // Кровати кончились — бой не бросать: лук по кристаллам и меч по сидящему (режим full; S5d s5d-N-2 07.10: 5 кроватей мимо
    // головы, навык «ни шагу» без кроватей ×6, граф ушёл в legacy-этап nether прямо в Энде). ND_DRAGON_FALLBACK=0 — прежнее.
    const noBeds = !have(/_bed$/) && process.env.ND_DRAGON_FALLBACK !== '0'
    // S5e (07.10): без кроватей — оценка, а не безусловный бой (s5d-T-5: full с 20 хп дракона — «killed by Ender Dragon using magic»;
    // T-6: кровати сняли ~190, full с 11 стрелами 20 мин по кристаллам — время). Хп дракона (моба — можно точно): ≤ 40 — добить его
    // самого сразу (режим dragon: меч по сидящему, лук), пока кристаллы не вылечили; иначе — кристаллы и бой (full). Своё хп < 14 —
    // сперва поесть и отлежаться (ждать), потом бить. ND_DRAGON_FINISH=0 — всегда full.
    let mode = noBeds ? 'full' : null
    let recoverFirst = false
    if (noBeds && process.env.ND_DRAGON_FINISH !== '0') {
      if ((state.health ?? 20) < 14 && (have(FOOD) > 0 || (state.food ?? 0) >= 18)) {
        // Без голого wait 15 с в Энде (сторожа сняты): быстрый укус, если голоден, а отхил — внутри dragon под lookGuard/fallGuard/cloudReflex.
        // Если еды 0 и сытость < 18, recoverFirst не ставить — hideAndHeal не вылечит и сожжёт 400с (w23-l2-sh-dragon s2).
        log(`без кроватей, хп ${Math.round(state.health ?? 0)} — лечение под сторожами боя с драконом`)
        if (have(FOOD) && (state.food ?? 20) < 20) await act('eat')
        recoverFirst = true
        if (died || dim() !== 'the_end') return
      }
      // Пока известны живые кристаллы (> 0) и есть чем их сбить столбами (ведро + кирка/блоки), остаёмся в mode='full',
      // чтобы не отдавать 3–4 кристаллам отхил дракона обратно в 200 (w25-l2-sh-dragon s2); при неизвестном (null) и 0 стрел — mode='dragon' (P0-E1).
      const canTowerCrystals = (have('water_bucket') > 0 || have('bucket') > 0) && (have(/_pickaxe$/) > 0 || fillNow() >= 24)
      const crystalsNeedClear = lastCrystalsLeft !== null && lastCrystalsLeft > 0 && (dragonHp === null || dragonHp > 40) && canTowerCrystals
      if ((dragonHp !== null && dragonHp <= 40) || (!crystalsNeedClear && (!have('bow') || arrowsNow() < 1))) mode = 'dragon'
    }
    if (noBeds) log(`кроватей нет — бой с драконом (${mode}): хп дракона ${dragonHp ?? '?'}, стрел ${arrowsNow()}, меч ${have(/_sword$/) ? 'есть' : 'нет'}`)
    // Бюджет шага ≤ 740 с < 800 с таймаута стратегии KillDragon: не ловим CANCELLED посреди посадки (w20-l2-sh-dragon s2).
    const stepTimeout = Math.max(120, Math.min(380, Math.floor((740000 - (gameClock.now() - tDragonStage)) / 1000)))
    const r = await act('dragon', { timeoutSeconds: stepTimeout, flexible: true, egg: false, xp: false, ...(recoverFirst ? { recoverFirst: true } : {}), ...(mode ? { mode } : {}) })
    const dd = r.detail && r.detail.dragon
    if (dd && Number.isFinite(dd.hpNow)) { dragonHp = dd.hpNow; lastDragonHp = dd.hpNow }
    if (r.detail && r.detail.crystals && Number.isFinite(r.detail.crystals.left)) lastCrystalsLeft = r.detail.crystals.left
    if (dd && dd.won) { known.dragonWon = true; log('ДРАКОН УБИТ') }
    else if (dd && Number.isFinite(dd.hpNow)) log(`бой с драконом: хп дракона ${Math.round(dd.hpNow)}, кристаллов осталось ${r.detail?.crystals?.left ?? '?'}`)
    if (strategyInterrupted || r.status === 'interrupted') break
  }
})

export { resetEndStageState, ensureEndPickaxe }

'use strict'
// Ночь до портала (nightHold): работа внизу (night-work-step), литьё у лавы, за водой, в Ад через портал, нора и коробка
// поверху, ожидание в закрытом. Рассвет внизу — наверх своей лестницей.
import { died, state, sit, known, nightHeld, lavaSourceKnown, nearEmptySkySurvey, setDangerZone, setNightHeld, setStage, skyLavaSeen, setLavaSourceKnown, knownWater, setSkyLookAt, setSkyLavaSeen } from '../state'
import { log } from '../log'
import { have, dim, PICK_STONE, portalFar, portalBuckets, todNow, lighter, FOOD, RAW } from '../queries'
import { sense, refresh } from '../observe'
import { castNear, nightHold, nightDigWood, READY, stageProgress, stageRun, near3 } from '../stages/table'
import { act, setNightTrip } from '../act'
import { leaveWater, waitDugOut, answerThreat } from '../danger'
import { toSurface } from '../underground'
import { structureValue, lavaLookout } from '../scout'
import { enterNether } from '../nether-trip'
import { netherSupply, netherSupplyState } from '../nether-plan'
import { nightWorkEnabled, nightWorkHere, nightWorkStep } from '../night-work-step'
import type { CampaignTurn, TurnFlow } from './turn'
import * as gameClock from '../../src/game-clock'
let nightDigAt = 0
let nightCastAt = 0
let nightEnterAt = 0
let nightWaterAt = 0
let nightDeepAt = 0
let nightIronEmpty = 0
let nightKitEmpty = 0
const nightLooked = new Set<string>()
let nightSurfaceStall: { x: number; y: number; z: number; t: number } | null = null

async function tryNightSurface (loop: CampaignTurn): Promise<boolean> {
  const pos = state.pos
  const stall = (loop as any)?.surfaceStallAt || nightSurfaceStall
  if (stall && pos && (gameClock.now() - stall.t) < 60000 &&
      Math.hypot(pos.x - stall.x, pos.y - stall.y, pos.z - stall.z) < 4) {
    log('подъём здесь уже не дал прогресса — не повторяю surface с этой клетки')
    return false
  }
  const before = pos && { ...pos }
  const ok = await toSurface()
  const after = state.pos
  const noProgress = !ok && !sit.surface && before && after &&
    (after.y - before.y) <= 0 && Math.hypot(after.x - before.x, after.z - before.z) < 2
  if (noProgress) {
    const mark = { x: after.x, y: after.y, z: after.z, t: gameClock.now() }
    nightSurfaceStall = mark
    if (loop) (loop as any).surfaceStallAt = mark
  } else if (ok || sit.surface || (before && after && (after.y - before.y) >= 2)) {
    nightSurfaceStall = null
    if (loop) (loop as any).surfaceStallAt = null
  }
  return !!ok
}

async function loopNight (loop: CampaignTurn): Promise<TurnFlow> {
  const safeWaitDugOut = async () => {
    if (typeof waitDugOut !== 'function') return
    try { await waitDugOut() } catch (e: any) { if (e && e.stopCampaign) throw e; if (!died) log(`освобождение от завала ночью: ${String(e?.message || e).slice(0, 100)}`) }
  }
  // nightHold requires a pick. A real threat without one still permits an emergency hand shelter.
  // No untilDawn/wait: return control to useful planning once the refuge action settles.
  if (process.env.ND_OW_DESERT_HAND_SHELTER === '1' && !died && dim() === 'overworld' &&
      state.playPolicy?.mode === 'speedrun' && sit.night && sit.surface && sit.foes > 0 && !have(/_pickaxe$/)) {
    if (sit.inWater && !(await leaveWater())) return 'continue'
    const hole = await act('shelter', { mode: 'enter', depth: 3, torch: false })
    if (died) return 'continue'
    if (hole.detail?.sealed && hole.detail.depth >= 2) {
      await act('refuge', { minHp: 20, maxSeconds: 15, stayIn: true, why: 'night threat: hand shelter, then replan' })
    } else await act('flee', { timeoutSeconds: 8 })
    return 'continue'
  }
  // Критическое хп (≤ 4, ваншот любым мобом) ночью в Верхнем мире без еды (wave4-ab слот 2: hp=1, ночь, без еды и кирки пошёл на охоту поверху —
  // смерть от трезубца утопленника): любой удар смертелен, охота в темноте хуже укрытия до рассвета.
  const criticalNightNoFood = !died && dim() === 'overworld' && sit.night &&
    (state.health ?? 20) <= 4 && (state.food ?? 20) < 18 &&
    (!FOOD || !have(FOOD)) && (!RAW || !have(RAW))
  if (criticalNightNoFood) {
    setStage('-')
    await sense()
    if (died || !sit.night || (state.health ?? 20) > 4 || (state.food ?? 20) >= 18 ||
        (FOOD && have(FOOD)) || (RAW && have(RAW))) return 'continue'
    if (sit.inWater) { await leaveWater(); await sense() }
    if (died) return 'continue'
    if (state.playPolicy?.mode === 'speedrun') {
      if (sit.inWater || sit.buried) { if (sit.buried) await safeWaitDugOut(); return 'continue' }
      if ((sit.foes ?? 0) === 0) return
      await answerThreat('mob_attack')
      return 'continue'
    }
    // W76 (w75-l3-fullrun slot-1@130..150m): when hp<=4 with 0 food & 0 building blocks at night,
    // shelter enter ("под ногами пустота") + refuge returns NO_BLOCKS in 0ms every 20s all night!
    // Once NO_BLOCKS happened at this spot with 0 foes, skip repeating shelter/refuge and wait calmly until dawn.
    const posNow = state.pos
    const critSpotKey = posNow ? `${Math.round(posNow.x / 4)},${Math.round(posNow.y / 4)},${Math.round(posNow.z / 4)}` : 'none'
    const nowCrit = gameClock.now()
    if ((sit.foes ?? 0) === 0 && (loopNight as any)._critNoBlocksKey === critSpotKey &&
        nowCrit - ((loopNight as any)._critNoBlocksAt || 0) < 180000) {
      const t = todNow()
      const toDawn = t !== null && t >= 12542 && t < 23460 ? (23460 - t) / 20 : 60
      const waitSec = Math.min(60, Math.max(20, Math.ceil(toDawn)))
      log(`ночь, критическое хп (${Math.max(1, Math.round(state.health ?? 0))}) без блоков и врагов — не повторяю refuge NO_BLOCKS, жду рассвета (${waitSec} с)`)
      await act('wait', { seconds: waitSec })
      return 'continue'
    }
    log(`ночь, критическое хп (${Math.max(1, Math.round(state.health ?? 0))}) без еды — на поверхность на охоту не иду, укрываюсь до рассвета`)
    let refRes: any = null
    if (sit.surface) {
      // W39-2 (w38-l3-fullrun slot-1@95.7m): at critical HP<=4 on night surface with 0 pickaxes or active foes,
      // instant 0.4s shelter box beats a 10s bare-hand depth:3 hole (or crafting pickaxes in the open under fire!).
      if ((!have(/_pickaxe$/) || (sit.foes ?? 0) > 0) && !died) {
        await act('shelter', { mode: 'box' })
        await sense()
      }
      let hole: any = { detail: {} }
      if (sit.surface && !died && have(/_pickaxe$/) > 0) {
        hole = await act('shelter', { mode: 'enter', depth: 3, torch: have('torch') > 0 })
        await sense()
      }
      if (sit.inWater && !died) { await leaveWater(); await sense() }
      if (sit.surface && !died) {
        refRes = await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'ночь, критическое хп без еды — коробка до рассвета' })
      } else if (!died && !sit.surface && /ПОТОЛОК ОТКРЫТ/.test(String(hole.detail?.note || ''))) {
        refRes = await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'ночь, критическое хп — закрываю потолок' })
      }
    } else {
      refRes = await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'ночь, критическое хп без еды — жду рассвета в закрытом' })
    }
    const noBlocks = !!(refRes && (refRes.code === 'NO_BLOCKS' || /NO_BLOCKS/.test(String(refRes.detail?.stopped || refRes.error || ''))))
    if (noBlocks) {
      ;(loopNight as any)._critNoBlocksKey = critSpotKey
      ;(loopNight as any)._critNoBlocksAt = gameClock.now()
    } else if (refRes?.detail?.stayed || refRes?.detail?.how === 'pocket') {
      ;(loopNight as any)._critNoBlocksKey = ''
      ;(loopNight as any)._critNoBlocksAt = 0
    }
    if (!died) await act('wait', { seconds: noBlocks && (sit.foes ?? 0) === 0 ? 45 : 20 })
    return 'continue'
  }
  // W123/s8: сытость 13 сама по себе не даёт запаса на лечение. На спокойной поверхности
  // оставляем графу выбор между едой и первым входом. У глубокого портала сохраняем быстрый вход.
  const priceFirstEntry = () => !died && state.playPolicy?.mode === 'speedrun' && known.portal && !known.netherPortal &&
    !known.endPortal && dim() === 'overworld' && near3(known.portal, 24) && sit.surface && !sit.foes &&
    !sit.inWater && !sit.buried && !have(FOOD) && !have(RAW)
  if ((sit.night || sit.dusk || nightHeld) && priceFirstEntry()) {
    if (nightHeld) setNightHeld(false)
    return
  }
  // После возврата за припасами граф сравнивает рубку, еду и повторный вход до ночного сокращения пути.
  // В сумерках nightHold уже действует, а цена возврата за едой ещё нужна графу.
  if (!died && (sit.night || nightHeld || (sit.dusk && known.foodReturnSeconds)) && known.portal && known.netherPortal && !known.endPortal &&
      dim() === 'overworld' && !sit.foes && !sit.inWater && !sit.buried) {
    const supply = netherSupplyState()
    if (known.foodReturnSeconds || (!netherSupply.netherToolsReady(supply) && !netherSupply.hasWoodForNetherPick(supply))) {
      if (nightHeld) setNightHeld(false)
      return
    }
  }
  // Ночь до портала без брони (nightHold): работа под землёй той же цепочкой этапа iron (лесенкой к y 16, штреки: железо на
  // броню и щит, уголь, гравий); пережидать нельзя (правило пользователя), поверху — смерть (обе смерти cl-e 14.10 — ночью
  // поверху). Литьё у видимой лавы с готовым набором не прерываю (castNear).
  // Ночь кончилась, а тело внизу: наверх своей лестницей до наземных этапов — разведка поверху из глубины шла пещерами
  // (cl-t 14.10: с y 16 explore поднял в пещеру с тремя зомби, смерть на рассвете).
  if (nightHeld && !nightHold() && !died) {
    setNightHeld(false)
    nightIronEmpty = 0
    nightKitEmpty = 0
    ;(loopNight as any)._nwNoop = 0
    await sense()
    if (!sit.surface && !sit.night && dim() === 'overworld') {
      if (nightWorkHere(true)) {
        const worked = await nightWorkStep()
        if (worked?.progress) { loop.lastProgressAt = gameClock.now(); setNightHeld(true); return 'continue' }
      }
      // W7-3a / ND_OW_DAWN_STAY_DOWN=1: тело уже глубоко под землёй (y < 40) без портала — подъём на поверхность и новый спуск
      // (~50 уровней туда и обратно через тёмные пещеры) дороже, чем продолжить здесь:
      // 1) набор портала ещё не собран (этап iron работает под землёй), ИЛИ
      // 2) полный набор с водой уже готов и цель — подземная лава (DeepLavaPortal или увиденная пещерная лава, без озера под небом).
      // W33 (w32-l3-fullrun slot-2@79..150m): NEVER abandon a freshly lit portal right at our feet at dawn
      // to climb 116 blocks up to the surface! Enter the Nether on the spot when ready.
      // W37-1 (w36-l3-fullrun slot-2@56..57m): only enter immediately if fed (carried food/raw or hp>=16 & food>=13);
      // entering with 0 food and hunger<=10 triggers instant ReturnHomeForSupply back to y=-54!
      const fedForPortal = (typeof FOOD !== 'undefined' && have(FOOD) > 0) ||
        (typeof RAW !== 'undefined' && have(RAW) > 0) ||
        ((state.health ?? 20) >= 16 && (state.food ?? 20) >= 13)
      // W66 (w65-l3-fullrun slot-4@31..64m): at a deep y<=-20 portal with pickaxe + cobble + table + food
      // (missing only 1 stick for stone_pickaxe), enter Nether on the spot so AcquireNetherTools crafts stone picks
      // from crimson/warped stems instead of a 33-min bare-handed 118-block round-trip to y=64!
      const deepPortalWoodPickReady = !sit.surface && (state.pos?.y ?? 64) <= -20 &&
        have(/_pickaxe$/) > 0 && have('cobblestone') + have('cobbled_deepslate') >= 6 && have('crafting_table') > 0
      if (known.portal && near3(known.portal, 24) && !died && (READY.nether() || deepPortalWoodPickReady) && fedForPortal) {
        setStage('nether')
        log('рассвет: портал рядом и в Ад готов — не лезу наверх, вхожу в Ад на месте')
        try { await enterNether() } catch (e) { if (e.stopCampaign) throw e; log(`рассвет в Ад: ${e.message}`) }
        return 'continue'
      }
      const needKitDown = have(/bucket$/) < portalBuckets() || !lighter()
      const deepCastDown = have('water_bucket') > 0 && lighter() && !skyLavaSeen &&
        (process.env.ND_OW_DEEP_LAVA === '1' || (!!known.lava && near3(known.lava, 64)))
      const stayDown = process.env.ND_OW_DAWN_STAY_DOWN === '1' && !known.portal && (state.pos?.y ?? 64) < 40 && have(PICK_STONE) > 0 &&
        (needKitDown || deepCastDown) && (state.health ?? 20) >= 12 && (state.food ?? 20) >= 8
      if (stayDown) log(needKitDown
        ? 'рассвет: набор не собран, я на глубине железа — продолжаю здесь, наверх с набором'
        : 'рассвет: полный набор с водой уже на глубине — продолжаю спуск к глубокой лаве без подъёма')
      else { setStage('-'); log('рассвет — наверх своей лестницей'); await tryNightSurface(loop) }
    }
  }
  if (!died && nightHold()) {
    setNightHeld(true)
    if (known.water && sit.surface && process.env.ND_OW_NIGHT_TRIP === '1' &&
        await (require('../portal-kit') as typeof import('../portal-kit')).nightWaterLeg()) return 'continue'
    // ND_OW_NIGHT_IRON=1: под землёй ночь не отличается от дня (спавн там от темноты, не от времени суток) — с несобранным набором
    // портала этап iron целиком, как днём; поверху его шаги ночью и так не идут (sit.night). nightWork до вехи iron — 9 игр. мин на
    // прогон (90 прогонов C12/R32/R37/D0), отказы NIGHT_RISK 390 и «нет доступной работы» 1784 (C5–C12). Два пустых захода — прежний nightWork.
    if (process.env.ND_OW_NIGHT_IRON === '1') await sense()
    // Только глубоко (y < 50): у поверхности этап iron на мокром спуске уходил отходом поверху (owE2-06: −9170, ночь, «вода под дёрном —
    // отхожу на 24 бл.», зомби и паук — смерть на 13-й мин); там — прежний nightWork.
    if (process.env.ND_OW_NIGHT_IRON === '1' && !sit.surface && !sit.inWater && !known.portal && dim() === 'overworld' && have(PICK_STONE) > 0 &&
        (state.pos?.y ?? 64) < 50 &&
        (have(/bucket$/) < portalBuckets() || !lighter()) && (state.health ?? 20) >= 10 && (state.food ?? 20) >= 6 && nightIronEmpty < 2) {
      setStage('iron')
      log('ночь, набор не собран, я под землёй — штреки этапа iron, как днём; поверху — с рассветом')
      const before = stageProgress('iron')
      try { await stageRun('iron')(true) } catch (e) { if (e.stopCampaign) throw e; log(`ночная работа внизу: ${e.message}`) }
      await refresh()
      if (Object.entries(stageProgress('iron')).some(([key, value]) => Number(value) > (before[key] || 0))) { loop.lastProgressAt = gameClock.now(); nightIronEmpty = 0 } else nightIronEmpty++
      return 'continue'
    }
    // ND_OW_NIGHT_KIT=1: набор собран, я под землёй ночью — вода тем же подземным шагом, что днём (kitWaterHere: видимая в 48, увиденная
    // раньше — подходом под землёй, слух), затем литьё у увиденной лавы в 64 (пещерная лава ночью видна в штреках: «видел лаву на …»).
    // Поверху — с рассветом. Два пустых захода — прежний nightWork. owD0-07: 29 мин ночного пинг-понга к воде с готовым набором.
    if (process.env.ND_OW_NIGHT_KIT === '1') await sense()
    if (process.env.ND_OW_NIGHT_KIT === '1' && !sit.surface && !sit.inWater && !known.portal && dim() === 'overworld' &&
        have(/bucket$/) >= portalBuckets() && lighter() && (state.health ?? 20) >= 10 && nightKitEmpty < 2) {
      const hadWater = have('water_bucket') > 0
      if (!hadWater) {
        setStage('water')
        log('ночь, набор собран, я под землёй — вода под землёй (видимая, увиденная раньше, по слуху)')
        // Ленивый require: песочницы тестов loop/night (vm с заглушками require) без portal-kit.
        const kwPosBefore = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
        let kwRes: any = false
        try { kwRes = await (require('../portal-kit') as typeof import('../portal-kit')).kitWaterHere() } catch (e) { if (e.stopCampaign) throw e; log(`ночная вода внизу: ${e.message}`) }
        await refresh()
        await sense()
        // W65 (w64-l3-fullrun slot-4@13.4m suffocated in a wall): after TACTICAL-interrupted kitWaterHere()
        // (e.g. falling gravel / ceiling burial during goto), free burial immediately and yield instead of
        // re-launching goto into the same suffocating wall!
        if (sit.buried && !died && typeof waitDugOut === 'function') {
          await safeWaitDugOut()
          return 'continue'
        }
        // W78 (w77-l3-fullrun slot-2@11.9m: kitWaterHere goto climbed straight up y=39->56 in same 1x1 column,
        // hit TACTICAL, then nightWorkStep immediately ran shelter box on top of the 1x1 shaft -> buried -> DIED):
        // step 2 bl. sideways out of a fresh 1x1 vertical climb column before nightWorkStep can box on our head!
        if (!died && !sit.surface && kwPosBefore && state.pos &&
            (state.pos.y - kwPosBefore.y) >= 6 &&
            Math.hypot(state.pos.x - kwPosBefore.x, state.pos.z - kwPosBefore.z) <= 2 &&
            (sit.foes ?? 0) === 0 && have(/_pickaxe$/) > 0) {
          log(`ночная вода внизу: вертикальный подъём (${Math.round(kwPosBefore.y)} → ${Math.round(state.pos.y)}) в колодце 1×1 — отступаю на 2 бл. вбок перед укрытием`)
          await act('tunnel', { direction: 'east', length: 2, torchEvery: 0, timeoutSeconds: 15 })
          await sense()
          if (sit.buried && !died && typeof waitDugOut === 'function') {
            await safeWaitDugOut()
            return 'continue'
          }
        }
        if (kwRes === null && !died) {
          nightKitEmpty++
          return 'continue'
        }
      }
      // W25 (w24-l3-fullrun slot-4 +90..+135m): once >= 10 obsidian + lighter are already in bag,
      // build & light the portal immediately instead of running 45 min of cast/nightWork!
      if (have('obsidian') >= 10 && lighter() && !known.portal && !died) {
        setStage('portal')
        log('ночь, уже есть 10 обсидиана и огниво — строю и зажигаю портал вместо литья')
        try { await stageRun('portal')() } catch (e) { if (e.stopCampaign) throw e; log(`ночной портал: ${e.message}`) }
        await refresh()
      }
      if (!known.portal && have('water_bucket') && known.lava && near3(known.lava, 64) && !died) {
        setStage('cast')
        log(`ночь, набор и вода есть, лава видена у ${known.lava.x},${known.lava.y},${known.lava.z} — литьё`)
        try { await stageRun('cast')() } catch (e) { if (e.stopCampaign) throw e; log(`ночное литьё внизу: ${e.message}`) }
        await refresh()
        if (known.portal && !died) {
          await sense() // литьё могло вывести из норы на поверхность
          if (priceFirstEntry()) {
            setNightHeld(false)
            log('ночь: портал отлит на поверхности, запас еды пуст — граф оценит охоту и вход')
            return
          }
        }
        const fedNightCast = (typeof FOOD !== 'undefined' && have(FOOD) > 0) ||
          (typeof RAW !== 'undefined' && have(RAW) > 0) ||
          ((state.health ?? 20) >= 16 && (state.food ?? 20) >= 13)
        if (known.portal && near3(known.portal, 24) && !died && READY.nether()) {
          if (fedNightCast) {
            setStage('nether')
            log('ночь: портал только что отлит рядом — сразу вхожу в Ад на месте')
            try { await enterNether() } catch (e) { if (e.stopCampaign) throw e; log(`ночью в Ад после литья: ${e.message}`) }
            return 'continue'
          }
          log(`ночь: портал отлит рядом, но еды 0 (хп ${Math.round(state.health ?? 0)}, сытость ${Math.round(state.food ?? 0)}) — жду рассвета за едой вместо мгновенного возврата из Ада`)
        }
      }
      // ND_OW_NIGHT_SKY_CAST=1: набор и вода есть, внизу литьё не встало, а озеро под небом видено (skyLavaSeen) в 128 бл. — подъём своей
      // лестницей и литьё ночью, если до рассвета больше минуты (owE1-07: набор и вода к 11 мин на y14, озеро в 17 бл. от спавна с 0-й мин,
      // ждал рассвета 22-й мин и не отлил до 40-й). Цена — минута поверху ночью против ожидания до рассвета.
      // Воды нет, а поверху видел воду (knownWater y ≥ 55 в 96 бл.) — то же: наверх, вода, литьё (owG1-02/03: набор к 11–16 мин, внизу воды
      // не видно — 8–17 мин nightWork до рассвета).
      // ND_OW_NIGHT_LOOK=1: озера под небом не видел — наверх и вышка обзора ночью: лава и вода видны лучом так же, как днём
      // (ночью лава ещё и светится), минута на столбе против ночи внизу: nightWork после набора — 6 мин/прогон (66 полных прогонов),
      // owN0-owD0-10: озеро в 40 бл. известно, а ночная работа ушла лестницей к y −54. Один раз на место (32 бл.).
      const skyEmptyHere = () => typeof nearEmptySkySurvey === 'function' && nearEmptySkySurvey(state.pos, 96)
      // W12-2b (Slot 4 +53m): when already deep underground (y <= -20) at night with full portal kit
      // (water_bucket + lighter) and !skyLavaSeen, NEVER climb 60-120 blocks up into cave skeletons for a watchtower!
      const deepReadyNoSky = !!state.pos && state.pos.y <= -20 && have('water_bucket') > 0 && !!lighter() && !(skyLavaSeen && !skyLavaSeen.hint)
      if (process.env.ND_OW_NIGHT_LOOK === '1' && !known.portal && !died && state.pos && (state.health ?? 20) >= 14 &&
          !skyEmptyHere() && !deepReadyNoSky &&
          (!skyLavaSeen || skyLavaSeen.hint) && !(lavaSourceKnown && known.lava && (known.lava.y ?? 0) >= 50)) {
        const key = `${Math.round(state.pos.x / 32)},${Math.round(state.pos.z / 32)}`
        if (!nightLooked.has(key)) {
          nightLooked.add(key)
          log('ночь: набор есть, озера под небом не видел — наверх, вышка обзора (лава и вода видны и ночью)')
          const trip = process.env.ND_OW_NIGHT_TRIP !== '0'
          if (trip) setNightTrip(true)
          try {
            if (await tryNightSurface(loop) && !died && !skyEmptyHere()) { setSkyLookAt(null); await lavaLookout(); await refresh() }
          } catch (e) { if (e.stopCampaign) throw e; log(`ночной обзор: ${e.message}`) } finally { if (trip) setNightTrip(false) }
          if (!skyLavaSeen && lavaSourceKnown && known.lava && (known.lava.y ?? 0) >= 50) setSkyLavaSeen({ ...known.lava })
        }
      }
      const surfWater = !have('water_bucket') && knownWater && (knownWater.y ?? 0) >= 55 && state.pos &&
        Math.hypot(knownWater.x - state.pos.x, knownWater.z - state.pos.z) <= 96
      if (process.env.ND_OW_NIGHT_SKY_CAST === '1' && (have('water_bucket') || surfWater) && !known.portal && !died && skyLavaSeen && !skyLavaSeen.hint &&
          Number.isFinite(skyLavaSeen.x) && state.pos && Math.hypot(skyLavaSeen.x - state.pos.x, skyLavaSeen.z - state.pos.z) <= 128 &&
          (state.health ?? 20) >= 14) {
        const t = todNow()
        const toDawn = t !== null && t >= 11840 && t < 23460 ? (23460 - t) / 20 : 0
        if (toDawn > 60) {
          log(`ночь: набор и вода есть, озеро под небом ${skyLavaSeen.x},${skyLavaSeen.y},${skyLavaSeen.z} — наверх и литьё ночью (до рассвета ${Math.round(toDawn)} с)`)
          known.lava = { x: skyLavaSeen.x, y: skyLavaSeen.y, z: skyLavaSeen.z }
          setLavaSourceKnown(true)
          setStage('cast')
          const trip = process.env.ND_OW_NIGHT_TRIP !== '0'
          if (trip) setNightTrip(true)
          try {
            if (await tryNightSurface(loop) && !died) {
              if (!have('water_bucket')) { setStage('water'); await stageRun('water')(); await refresh() }
              if (have('water_bucket') && !died) { setStage('cast'); await stageRun('cast')() }
            }
          } catch (e) { if (e.stopCampaign) throw e; log(`ночное литьё у озера: ${e.message}`) } finally { if (trip) setNightTrip(false) }
          await refresh()
        }
      }
      // ND_OW_NIGHT_DEEP=1 (или ND_OW_DEEP_LAVA=1 при y < 50 без неба и без озера поверху — W17): набор и вода есть,
      // лавы для литья в 64 бл. не видно — сразу глубокая лава ночью (вниз к −54 + литьё), вместо 11–21 мин циклов cover ↔ down.
      const nightDeepEligible = process.env.ND_OW_NIGHT_DEEP === '1' ||
        (process.env.ND_OW_DEEP_LAVA === '1' && (deepReadyNoSky || (!!state.pos && state.pos.y < 50)))
      const deepCooldown = typeof nightDeepAt === 'number' ? nightDeepAt : 0
      if (nightDeepEligible && gameClock.now() >= deepCooldown && have('water_bucket') && !known.portal && !died && !sit.surface && state.pos &&
          (state.health ?? 20) >= 12 && !(known.lava && near3(known.lava, 64)) && !(skyLavaSeen && !skyLavaSeen.hint)) {
        const t = todNow()
        const toDawn = t !== null && t >= 11840 && t < 23460 ? (23460 - t) / 20 : 0
        if (toDawn > 90) {
          log(`ночь: набор и вода есть, лавы рядом не видно — глубокая лава ночью (до рассвета ${Math.round(toDawn)} с)`)
          setStage('cast')
          const deepT0 = gameClock.now()
          const deepPos0 = state.pos ? { ...state.pos } : null
          // Ленивые require: песочницы тестов loop/night без этих модулей.
          const deep = require('../../src/campaign/deep-lava') as typeof import('../../src/campaign/deep-lava')
          const kitMod = require('../kit') as typeof import('../kit'), pk = require('../portal-kit') as typeof import('../portal-kit')
          const st = require('../state') as typeof import('../state'), obs = require('../observe') as typeof import('../observe')
          let deepRes = ''
          try {
            const r = await deep.runDeepLava({ now: () => gameClock.now(), stopped: () => died || st.strategyInterrupted, position: () => state.pos,
              portal: () => !!known.portal, water: () => have('water_bucket') > 0,
              prepare: async swings => {
                if (!have(PICK_STONE) && have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3) {
                  if (have('stick') < 2 && typeof kitMod.sticks === 'function') await kitMod.sticks(4)
                  if (have('stick') >= 2 && typeof kitMod.craft === 'function') await kitMod.craft('stone_pickaxe')
                }
                return kitMod.spares(swings)
              },
              act, hear: process.env.ND_OW_HEAR !== '0',
              cast: async params => { const c = await pk.castForKit(params); await obs.readMemory(); return c } }, Math.min(600, toDawn - 30))
            deepRes = String(r || '')
            log(`ночная глубокая лава: ${deepRes}`)
          } catch (e) { if (e.stopCampaign) throw e; log(`ночная глубокая лава: ${e.message}`) }
          await refresh()
          if (known.portal) {
            ;(loopNight as any)._deepDry = 0
            const fedDeepCast = (typeof FOOD !== 'undefined' && have(FOOD) > 0) ||
              (typeof RAW !== 'undefined' && have(RAW) > 0) ||
              ((state.health ?? 20) >= 16 && (state.food ?? 20) >= 13)
            if (near3(known.portal, 24) && !died && READY.nether()) {
              if (fedDeepCast) {
                setStage('nether')
                log('ночная глубокая лава: портал отлит рядом — сразу вхожу в Ад')
                try { await enterNether() } catch (e) { if (e.stopCampaign) throw e; log(`ночью в Ад после глубокого литья: ${e.message}`) }
                return 'continue'
              }
              log(`ночная глубокая лава: портал отлит рядом, но еды 0 (хп ${Math.round(state.health ?? 0)}, сытость ${Math.round(state.food ?? 0)}) — жду рассвета за едой вместо мгновенного возврата из Ада`)
            }
          } else if (/бюджет глубокого пути исчерпан/.test(deepRes)) {
            // W33 (w32-l3-fullrun slot-3@139.1m WATCHDOG:cast): dry deep-lava aquifer exhausted its budget.
            // Cool down night deep-lava search, refresh watchdog if we actively dug >=24 bl., and surface to relocate after 2 dry runs!
            const dryN = ((loopNight as any)._deepDry || 0) + 1
            ;(loopNight as any)._deepDry = dryN
            if (typeof nightDeepAt === 'number') nightDeepAt = gameClock.now() + 10 * 60000
            if (deepPos0 && state.pos && Math.hypot(state.pos.x - deepPos0.x, state.pos.z - deepPos0.z) >= 24) {
              loop.lastProgressAt = gameClock.now()
            }
            if (dryN >= 2 && !died && !sit.surface && dim() === 'overworld' && toDawn > 180 && (state.health ?? 20) > 12) {
              ;(loopNight as any)._deepDry = 0
              log('ночная глубокая лава: 2 полных бюджета без лавы — поднимаюсь наверх для смены сектора')
              await tryNightSurface(loop)
            }
          } else if (!known.portal && gameClock.now() - deepT0 < 5000 && typeof nightDeepAt === 'number') {
            nightDeepAt = gameClock.now() + 60000
          }
        }
      }
      if (known.portal || (!hadWater && have('water_bucket'))) { loop.lastProgressAt = gameClock.now(); nightKitEmpty = 0 } else nightKitEmpty++
      return 'continue'
    }
    if (sit.buried && !died && typeof waitDugOut === 'function') { await safeWaitDugOut(); return 'continue' }
    // W29 + W30 + W35 + W38 (w37-l3-fullrun slot-2@11.2m suffocated in a wall):
    // NEVER slam shelter box on top of a bot that already has walls===4 and foes===0 (already enclosed / suffocating in a falling-gravel shaft)!
    // Re-sense first on low HP with 0 foes so sit.buried is escaped via waitDugOut before any sealing.
    if (!died && !sit.buried && (sit.foes ?? 0) === 0 && (state.health ?? 20) <= 10 && typeof sense === 'function') {
      await sense()
      if (sit.buried && !died && typeof waitDugOut === 'function') { await safeWaitDugOut(); return 'continue' }
    }
    const openCaveLowHp = (state.health ?? 20) <= 10 && (sit.work?.walls ?? 0) < 4
    const nightThreatOrLowHp = (sit.foes ?? 0) > 0 || openCaveLowHp
    // W70 (w69-l3-fullrun slot-3, 4 947 lines): when shelter box + enter both fail to seal with 0 foes
    // (e.g. "лава в стенке ямы" at y=-54), throttle & fall through to nightWorkStep instead of 0-ms spinning!
    const unsealedKey = state.pos ? `${Math.round(state.pos.x / 2)},${Math.round(state.pos.y / 2)},${Math.round(state.pos.z / 2)}` : ''
    const unsealedSkip = (sit.foes ?? 0) === 0 && (loopNight as any)._unsealedKey === unsealedKey &&
      ((loopNight as any)._unsealedStreak || 0) >= 3
    if (dim() === 'overworld' && !sit.surface && !sit.inWater && !sit.buried && !died && !sit.work?.sealed && nightThreatOrLowHp && !unsealedSkip) {
      log(`ночь под землёй: не закрыт (стен ${sit.work?.walls ?? 0}/4, хп ${Math.round(state.health ?? 0)}, врагов ${sit.foes ?? 0}) — закрываюсь до ночной работы`)
      const sealPos0 = state.pos && { x: state.pos.x, y: state.pos.y, z: state.pos.z }
      await act('shelter', { mode: 'box' })
      if (!died) await sense()
      if (sit.buried && !died && typeof waitDugOut === 'function') { await safeWaitDugOut(); return 'continue' }
      if (!died && !sit.work?.sealed && ((sit.foes ?? 0) > 0 || ((state.health ?? 20) <= 10 && (sit.work?.walls ?? 0) < 4)) &&
          (sit.work?.walls ?? 0) >= 2 && typeof have === 'function' && have(/_pickaxe$/) > 0) {
        await act('shelter', { mode: 'enter', depth: 2 })
        if (!died) await sense()
      }
      if (!died && !sit.work?.sealed && (sit.foes ?? 0) > 0 && typeof answerThreat === 'function') {
        await answerThreat('mob_attack')
      }
      const sealMoved = sealPos0 && state.pos ? Math.hypot(state.pos.x - sealPos0.x, state.pos.y - sealPos0.y, state.pos.z - sealPos0.z) : 0
      if (!died && !sit.work?.sealed && (sit.foes ?? 0) === 0 && sealMoved < 1) {
        const streak = (loopNight as any)._unsealedKey === unsealedKey ? ((loopNight as any)._unsealedStreak || 0) + 1 : 1
        ;(loopNight as any)._unsealedKey = unsealedKey
        ;(loopNight as any)._unsealedStreak = streak
        if (streak >= 2) {
          log(`ночь под землёй: укрытие не закрылось ${streak}× без врагов — пауза 15 с вместо пустого цикла`)
          await act('wait', { seconds: 15 })
        }
      } else {
        ;(loopNight as any)._unsealedKey = ''
        ;(loopNight as any)._unsealedStreak = 0
      }
      return 'continue'
    }
    // W66 (w65-l3-fullrun slot-4@31..39m): when a lit portal is ALREADY right here (<=24 bl.) at night,
    // enter Nether BEFORE nightWorkStep (which had no enter step and idled 8 min until dawn)!
    // Respects W37-1 (fed check) and W38-1 (no >24 bl. surface night march).
    if (known.portal && near3(known.portal, 24) && !died && gameClock.now() >= nightEnterAt) {
      const fedNightEnter = (typeof FOOD !== 'undefined' && have(FOOD) > 0) ||
        (typeof RAW !== 'undefined' && have(RAW) > 0) ||
        ((state.health ?? 20) >= 16 && (state.food ?? 20) >= 13)
      const deepPortalWoodPickReady = !sit.surface && (state.pos?.y ?? 64) <= -20 &&
        have(/_pickaxe$/) > 0 && have('cobblestone') + have('cobbled_deepslate') >= 6 && have('crafting_table') > 0
      const surfaceNightFar = (sit.surface || (state.pos?.y ?? 64) >= 50) && portalFar() > 24
      if (fedNightEnter && !surfaceNightFar && (READY.nether() || deepPortalWoodPickReady)) {
        nightEnterAt = gameClock.now() + 120000
        setStage('nether')
        log('ночь: портал рядом и в Ад готов — не жду рассвета в nightWork, вхожу в Ад на месте')
        try { await enterNether() } catch (e) { if (e.stopCampaign) throw e; log(`ночью в Ад у портала: ${e.message}`) }
        return 'continue'
      }
    }
    if (nightWorkEnabled) {
      const nwT0 = gameClock.now()
      const nwPos0 = state.pos && { x: state.pos.x, y: state.pos.y, z: state.pos.z }
      const worked = await nightWorkStep()
      if (worked) {
        if (worked.progress) {
          loop.lastProgressAt = gameClock.now()
          ;(loopNight as any)._nwNoop = 0
        } else {
          const nwElapsed = gameClock.now() - nwT0
          const nwMoved = nwPos0 && state.pos ? Math.hypot(state.pos.x - nwPos0.x, state.pos.y - nwPos0.y, state.pos.z - nwPos0.z) : 0
          // W60 (w59-l25-ne-run slot-3: 2,845 lines / 900x zero-ms spin) + W63 (w62-l3-fullrun slot-3@33..39m: 60x 5s sand-box spin):
          // throttle repeated zero-progress zero-movement nightWorkStep returns with a clean 15s wait!
          if (!died && dim() === 'overworld' && sit.night && nwMoved < 1 && nwElapsed < 8000) {
            const streak = ((loopNight as any)._nwNoop || 0) + 1
            ;(loopNight as any)._nwNoop = streak
            const threshold = nwElapsed < 1500 ? 2 : 3
            if (streak >= threshold) {
              // W78 (w77-l3-fullrun slot-1: 140m stuck at (16,58,0) with all 4 tunnels returning "не смог шагнуть"):
              // try one physical unstuck at this cell when foes===0 before sleeping 15s!
              const nwCellKey = state.pos ? `${Math.round(state.pos.x)},${Math.round(state.pos.y)},${Math.round(state.pos.z)}` : ''
              // W128/s30: отказы еды и крафта внутри укрытия не говорят о застревании в проходе.
              if (!worked.stationaryOnly && streak === threshold && (sit.foes ?? 0) === 0 && (state.health ?? 20) >= 12 &&
                  nwCellKey && (loopNight as any)._nwUnstuckKey !== nwCellKey) {
                ;(loopNight as any)._nwUnstuckKey = nwCellKey
                log(`ночная работа: ${streak} пустых шагов без сдвига на ${nwCellKey} — пробую unstuck`)
                await act('unstuck', {})
              }
              if (!sit.foes && state.playPolicy?.mode === 'speedrun') {
                log('ночная работа на месте исчерпана — выбираю следующий этап')
                return
              }
              log(`ночная работа: ${streak} пустых шагов подряд без сдвига — повторная оценка через 15 с`)
              await act('wait', { seconds: 15 })
            }
          } else {
            ;(loopNight as any)._nwNoop = 0
          }
        }
        return 'continue'
      }
      ;(loopNight as any)._nwNoop = 0
    }
    if (!nightWorkEnabled && !known.portal && castNear() && gameClock.now() >= nightCastAt) {
      nightCastAt = gameClock.now() + 120000
      setStage('cast')
      log('ночь, но лава рядом и набор литья готов — литьё')
      try { await stageRun('cast')() } catch (e) { if (e.stopCampaign) throw e; log(`ночное литьё: ${e.message}`) }
      return 'continue'
    }
    // Набор собран (ведро, огниво), лава-источник видена в 96 бл., нет только воды: ждать рассвета — N с впустую, заход за
    // водой и литьё ночью поверху — ~90 с по цене structure-value.NIGHT_SECONDS. Ждать дороже — иду (пользователь: «ночью не
    // пережидать»; g3-s2-1 14.10: ночь в коробке с готовым железом, на рассвете — смерть в деревне).
    if (!nightWorkEnabled && !known.portal && !have('water_bucket') && have(/^bucket$/) >= portalBuckets() && lighter() && lavaSourceKnown && known.lava && state.pos &&
        Math.hypot(known.lava.x - state.pos.x, known.lava.z - state.pos.z) <= 96 && gameClock.now() >= nightWaterAt && (state.health ?? 20) >= 12) {
      const t = todNow()
      const toDawn = t !== null && t >= 11840 && t < 23460 ? (23460 - t) / 20 : 0
      const risk = 90 * structureValue.NIGHT_SECONDS
      if (toDawn > risk) {
        nightWaterAt = gameClock.now() + 180000
        log(`ночь: набор литья готов, лава видена, нет воды — до рассвета ${Math.round(toDawn)} с ждать, ночь поверху ≈ ${risk} с: за водой и литьё`)
        setStage('water')
        try { await stageRun('water')() } catch (e) { if (e.stopCampaign) throw e; log(`ночью за водой: ${e.message}`) }
        if (have('water_bucket') && !died && !known.portal) {
          setStage('cast')
          try { await stageRun('cast')() } catch (e) { if (e.stopCampaign) throw e; log(`ночное литьё: ${e.message}`) }
        }
        return 'continue'
      }
    }
    // Портал есть и в Ад готов — ночь не пережидать, а уйти в Ад (там нет ночи); портал рядом (ночью поверху — не дальше 24 бл.).
    const nightSurfaceFar = sit.night && (sit.surface || (state.pos?.y ?? 64) >= 50) && portalFar() > 24
    if (!nightWorkEnabled && known.portal && READY.nether() && portalFar() < 96 && !nightSurfaceFar && gameClock.now() >= nightEnterAt) {
      nightEnterAt = gameClock.now() + 120000
      setStage('nether')
      log('ночь, портал рядом и в Ад готов — ухожу в Ад')
      try { await enterNether() } catch (e) { if (e.stopCampaign) throw e; log(`ночью в Ад: ${e.message}`) }
      return 'continue'
    }
    // Поверху ночью — сначала нора на месте (3 вниз, крыша), работа вниз — уже из неё: скелет бьёт за 15 бл., пока тело ищет
    // сухое место для лестницы (cl-u 14.10: смерть через минуту после темноты, у воды). Нора не копается — коробка.
    if (sit.surface) {
      setStage('-')
      const exposed = sit.foes > 0 && state.pos && { ...state.pos }
      const hole = await act('shelter', { mode: 'enter', depth: 3 })
      await sense()
      // W130/s6: крыша отрезала видимость, но выход прямо под мобом остался опасным.
      if (exposed && !died && !sit.surface && sit.work?.sealed && state.pos?.y < exposed.y) {
        setDangerZone({ ...exposed, until: gameClock.now() + 300000, why: 'враги над норой', exitAttempt: 0 })
      }
      // Нора с открытым боком у воды заливается: из воды — и коробку (cl-y 14.10).
      if (sit.inWater && !died) { await leaveWater(); await sense() }
      if (!sit.surface && !died && !sit.inWater && /ПОТОЛОК ОТКРЫТ/.test(String(hole.detail?.note || ''))) {
        await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'ночь: нора открыта — коробка' })
        return 'continue'
      }
      // Вниз не вышло (вода под дёрном, болото, берег — cl-p 14.10 / w20-l2-ow slot-1): сначала пробуем прямую коробку
      // shelter box (4 стены + крыша), если и refuge не закрылся — отходим на 4 с от мокрой ямы вместо 25 повторов на месте!
      if (sit.surface && !died) {
        const bx = await act('shelter', { mode: 'box' })
        await sense()
        if (bx?.detail?.sealed || !sit.surface || died) return 'continue'
        const r = await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'ночь: вниз здесь нельзя — коробка' })
        if (!(r && r.detail && r.detail.stayed) && !died) {
          if (/вода|прислонить|не удалось закрыться/.test(String(hole.detail?.stopped || hole.detail?.note || bx?.detail?.stopped || ''))) {
            const fleePos0 = state.pos && { x: state.pos.x, y: state.pos.y, z: state.pos.z }
            log('ночь: у воды нора/коробка не встала — смещаюсь с мокрой клетки')
            await act('flee', { timeoutSeconds: 4 })
            // W72 (w71-l3-fullrun slot-1, 9 555 lines): flee() is a 0-ms noop when foes===0!
            // If flee did not move >=1 bl., actually step 12 bl. off the wet tile (or wait 10s if blocked).
            const fleeMoved = fleePos0 && state.pos ? Math.hypot(state.pos.x - fleePos0.x, state.pos.z - fleePos0.z) : 0
            if (!died && fleeMoved < 1) {
              if ((sit.foes ?? 0) === 0 && fleePos0) {
                const rot = ((loopNight as any)._wetRot || 0) + Math.PI / 2
                ;(loopNight as any)._wetRot = rot
                await act('goto', { x: Math.round(fleePos0.x + Math.cos(rot) * 12), z: Math.round(fleePos0.z + Math.sin(rot) * 12), range: 2, surface: 'strict', timeoutSeconds: 15 })
              }
              const movedAfter = fleePos0 && state.pos ? Math.hypot(state.pos.x - fleePos0.x, state.pos.z - fleePos0.z) : 0
              if (!died && movedAfter < 1) await act('wait', { seconds: 10 })
            }
          } else {
            await act('wait', { seconds: 5 })
          }
        }
      }
      return 'continue'
    }
    if (gameClock.now() >= nightDigAt && nightDigWood()) {
      nightDigAt = gameClock.now() + 120000
      // Кирки по камню ещё нет — ночь на лестнице за камнем (этап stone копает вниз), есть — штреки этапа iron.
      const work = have(PICK_STONE) > 0 ? 'iron' : 'stone'
      setStage(work)
      log(work === 'iron' ? 'ночь, брони нет — работаю под землёй (железо на броню, уголь, гравий), поверху — с рассветом' : 'ночь, кирки по камню нет — камень под землёй, поверху — с рассветом')
      const before = stageProgress(work)
      try { await stageRun(work)(work === 'iron' && !known.portal) } catch (e) { if (e.stopCampaign) throw e; log(`ночная работа внизу: ${e.message}`) }
      // Железо, ведро, щит ночной работы — прогресс для сторожа (cl-k 14.10: 9 слитков и ведро за ночь, а сторож через 48 мин
      // «без прогресса» остановил кампанию: этапы вне хода не обновляли его отметку).
      await refresh()
      if (Object.entries(stageProgress(work)).some(([key, value]) => Number(value) > (before[key] || 0))) loop.lastProgressAt = gameClock.now()
      return 'continue'
    }
    // Работа внизу сделана или отказала — наземные этапы графа (вода, охота, разведка) ночью не зову (cl-k 14.10: вода ночью
    // вывела наверх, cl-h/cl-j: охота и берег ночью — смерть): короткое ожидание в выработке. Залило — сперва из воды
    // (cl-y 14.10: нора у воды с открытым боком залилась, ожидание по 20 с под водой — утонул).
    setStage('-')
    await sense()
    if (sit.inWater) await leaveWater()
    else if (state.playPolicy?.mode === 'speedrun' && !sit.foes) return
    else {
      // Ждать — в закрытом: на ступенях своей лестницы скелет из пещеры стрелял, а ожидание шло по 20 с под стрелами (cl-an2
      // 14.10: «wait 20» ×5 между боями со скелетом, смерть на 12-й мин). Замкнутый карман refuge признаёт сразу, коробка — 2–3 с.
      // W76: при повторном NO_BLOCKS на том же месте без врагов не спамим refuge каждые 5 с.
      const nbPos = state.pos
      const nbKey = nbPos ? `${Math.round(nbPos.x / 4)},${Math.round(nbPos.y / 4)},${Math.round(nbPos.z / 4)}` : 'none'
      if ((sit.foes ?? 0) === 0 && (loopNight as any)._nightNoBlocksKey === nbKey &&
          gameClock.now() - ((loopNight as any)._nightNoBlocksAt || 0) < 60000) {
        await act('wait', { seconds: 20 })
      } else {
        const r: any = await act('refuge', { minHp: 20, maxSeconds: 60, stayIn: true, why: 'ночь: жду внизу в закрытом' })
        const shut = !!(r && r.detail && (r.detail.stayed || r.detail.how === 'pocket'))
        const noBlocks = !!(r && (r.code === 'NO_BLOCKS' || /NO_BLOCKS/.test(String(r.detail?.stopped || r.error || ''))))
        if (noBlocks) {
          ;(loopNight as any)._nightNoBlocksKey = nbKey
          ;(loopNight as any)._nightNoBlocksAt = gameClock.now()
        } else if (shut) {
          ;(loopNight as any)._nightNoBlocksKey = ''
          ;(loopNight as any)._nightNoBlocksAt = 0
        }
        await act('wait', { seconds: shut || (noBlocks && (sit.foes ?? 0) === 0) ? 20 : 5 })
      }
    }
    return 'continue'
  }
}

export { loopNight }

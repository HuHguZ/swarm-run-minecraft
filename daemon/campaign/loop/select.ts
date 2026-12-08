'use strict'
// Выбор шага хода: нужные этапы, граф (intelligence.select), домой из Ада за недостающим, срочная еда, ожидание угрозы в Аду.
import { only, EYES_NEED, OW_DEEP } from '../flags'
import { state, sit, memorySnapshot, died, known, fightGearWanted, homeForGearState, blazeDugInAt, skyLavaSeen, setBlazeDugInAt,
  setHomeForGearState, setStage } from '../state'
import { log } from '../log'
import { refresh, sense } from '../observe'
import { have, y, dim, pearlsNow, foodUnits, goldOn, lighter, FOOD, fireResNow, fireResReady } from '../queries'
import { STAGES, OTHER_WORLD, weakAndHungry, READY, netherLack, fightReady, fightLack, stageRun } from '../stages/table'
import { eyesWant, bastionPearlsPending, rodsWanted, netherRetryState } from '../nether-plan'
import { act } from '../act'
import { leaveWater, boxAndDown, markSealedBurrow, inSealedBurrow } from '../danger'
import { returnFromNether, walkAway, carriedExitEyes, leaveBlazeFire } from '../travel'
import { ensurePick } from '../kit'
import { deepCast } from '../deep-cast'
import { continueFortressChoice, replenishNetherSupply, goldUp, ensureNearGoldBoots, shouldBurrowInNether, tryNetherPickRecovery } from '../nether-trip'
import { intelligence } from '../strategy-bridge'
import type { CampaignTurn, TurnFlow } from './turn'
import * as gameClock from '../../src/game-clock'

let homeWaits = 0
let goldUpAt = -Infinity
async function loopSelect (loop: CampaignTurn): Promise<TurnFlow | { need: any[], s: any }> {
  const { fails, failureKey, cooling } = loop
  const fireproof = state.fireResistance || state.tactics?.state?.fireResistance
  if ((sit.inLava || sit.onFire && !(dim() === 'the_nether' && fireproof)) && !died) {
    setStage('-')
    const nowMs = gameClock.now()
    const recentFireEsc = (loopSelect as any)._fireEscAt || 0
    // W61 (w60-l25-ne-run slot-3@32m: 8x escape_fire in open air on fortress bridge dropped y=83->71, hp20->0):
    // in Nether when NOT in lava (just burning from Blaze fireball), take cover in box/refuge whenever foes/threat
    // are present or escape_fire already ran within 12s; only run 1 quick escape_fire on calm fire-block burn (W55-1b).
    const netherBurnCover = dim() === 'the_nether' && !sit.inLava && sit.onFire &&
      ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1 || (nowMs - recentFireEsc < 12000))
    if (netherBurnCover) {
      // W111: горя под обстрелом с тремя зельями, строил коробку, затем возвращался на 53 блока домой лечиться.
      if (fireResNow() > 0 && !state.tactics?.state?.contact && ((sit.foes ?? 0) > 0 || (state.health ?? 20) < 16)) {
        await act('drink_buffs', { kinds: ['fire_resistance'] })
        await sense()
        if (died || state.fireResistance || state.tactics?.state?.fireResistance || !sit.onFire) return 'continue'
      }
      if (process.env.ND_BLZ_RETRACE === '1' && await leaveBlazeFire()) return 'continue'
      log('в Аду в огне под огнём/повторно — закрываюсь коробкой и лечусь вместо бега escape_fire по обрыву')
      await act('shelter', { mode: 'box' })
      if (!died) await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'в Аду в огне — коробка и отхил' })
      return 'continue'
    }
    if (!sit.inLava && sit.onFire) (loopSelect as any)._fireEscAt = nowMs
    log(`${sit.inLava ? 'в лаве' : 'в огне'} — уступаю выходу из огня/тактике, не запускаю pack/goto/ne_burrow`)
    await act('escape_fire')
    if (!died && !sit.inWater) await act('wait', { seconds: 1 })
    return 'continue'
  }
  if (only && dim() !== 'overworld' && !have(/_pickaxe$/)) { setStage('-'); await ensurePick() }
  // Золотая броня в Аду до выхода к пиглинам: >= 4 слитков (или 36 самородков) — сразу скрафтить/надеть;
  // >= 18 самородков без брони (wave8-ab слот 4: 35/36 самородков и поход к бастиону без брони → смерть от пиглинов) — короткий добор 1–2 руд.
  if (dim() === 'the_nether' && !goldOn() && !died && !sit.inLava && !sit.onFire && (state.tactics?.threatLevel ?? 0) < 2 && sit.foes === 0) {
    const goldNuggetsTotal = have('gold_nugget') + 9 * have('gold_ingot') + 81 * have('gold_block')
    if (have(/^golden_(helmet|chestplate|leggings|boots)$/)) {
      setStage('-'); await act('armor')
    } else if (process.env.ND_BAST_GOLD_ON !== '0' && goldNuggetsTotal >= 36 && gameClock.now() - goldUpAt > 60000) {
      goldUpAt = gameClock.now(); setStage('-'); await goldUp()
    } else if (!only && goldNuggetsTotal >= 18 && have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (state.health ?? 20) >= 12 &&
        (state.tactics?.threatLevel ?? 0) < 1 && (state.pos?.y ?? 64) > 40) {
      setStage('-'); await ensureNearGoldBoots()
    }
  }
  const need = STAGES.filter(s => !(only && !only.includes(s.name)) && s.needed() && (dim() === 'overworld' || OTHER_WORLD.has(s.name)))
  const selection = only ? null : await intelligence.select(need, cooling, name => cooling({ name }))
  if (selection) homeWaits = 0
  if (await continueFortressChoice(selection, fails.get(failureKey('nether')))) return 'continue'
  if (!selection && dim() === 'the_nether' && !bastionPearlsPending() && need.some(s => s.name === 'nether') && (!READY.nether() || (fightGearWanted && !fightReady())) &&
      homeForGearState?.observed !== netherRetryState(homeForGearState?.origin)) {
    setStage('-')
    // ND_NE_HOME_PRICE=1 (поток ne 21.10, выкл.): «домой за недостающим» — ход по цене, а не ворота (правило гибкости). 0 кирок — сперва
    // кирка в Аду (стебли → доски → палки, блэкстоун/булыжник: nether-supply); не хватает только еды «на ифритов» (порог 6 ед., не
    // физика), а жемчуг ещё нужен — дело в Аду по графу, наверх не идти (17 прогонов b86/c92/c94/d94 уходили наверх на 3–13-й мин,
    // наверху — смерть на этапе wood).
    if (process.env.ND_NE_HOME_PRICE === '1') {
      const PICK = /^(stone|iron|diamond|netherite)_pickaxe$/
      if (!have(PICK) && (state.health ?? 20) >= 12) {
        const quick = await tryNetherPickRecovery()
        if (died || dim() !== 'the_nether') return 'continue'
        if (quick.recovered || have(PICK)) { log(`кирка в Аду восстановлена (${quick.crafted || 'pickaxe'}) — домой не иду`); return 'continue' }
        log('кирок нет — сперва кирка из того, что есть в Аду (стебли, блэкстоун), домой — только если не выйдет')
        const supply = await replenishNetherSupply()
        await refresh()
        if (died || dim() !== 'the_nether') return 'continue'
        if (have(PICK)) { log(`кирка в Аду: ${supply.ready ? 'запас пополнен' : supply.reason || 'есть'} — домой не иду`); return 'continue' }
      }
      // Не вечно: 6 ожиданий подряд без выбора графа (≈ 30 с и больше) — прежний ход домой.
      if (have(PICK) && pearlsNow() < eyesWant() && (state.health ?? 20) >= 10 && foodUnits() >= 1 && homeWaits++ < 6) {
        log(`на ифритов не хватает ${netherLack()}, но жемчуг нужен (${pearlsNow()}/${eyesWant()}) и хп ${Math.round(state.health ?? 0)} — домой не иду, дело в Аду`)
        const burrow = shouldBurrowInNether({ why: 'граф молчит — жду смены причины в толще', requireThreat: true })
        if (burrow.allow) await act('ne_burrow', { why: 'граф молчит — жду смены причины в толще', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        await act('wait', { seconds: 5 })
        return 'continue'
      }
    }
    if ((state.health ?? 20) <= 6 && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1)) {
      log(`критически мало хп (${Math.round(state.health ?? 0)}) под угрозой — закрываюсь в укрытии вместо выхода домой`)
      await act('shelter', { mode: 'box' })
      if (!died) await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'критическое хп под огнём — укрытие перед возвратом' })
      return 'continue'
    }
    log(`для ифритов не хватает ${fightGearWanted ? fightLack() : netherLack()} — домой за недостающим`)
    await returnFromNether()
    if (dim() === 'the_nether') {
      const burrow = shouldBurrowInNether({ why: 'домой не вышло', requireThreat: true })
      if (burrow.allow) await act('ne_burrow', { why: 'домой не вышло', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
      else log(`домой не вышло — в коробку не закрываюсь (${burrow.reason === 'no-threat' ? 'угрозы нет' : 'нет мягкого блока/кирки для выхода'})`)
      setHomeForGearState({ observed: netherRetryState(), origin: state.pos && { ...state.pos } })
    }
    return 'continue'
  }
  if (!selection && !need.length && dim() === 'the_nether') {
    setStage('-')
    log('в Аду делать нечего (кирки нет или стержни есть) — домой через портал')
    await returnFromNether()
    return 'continue'
  }
  if (!selection && !need.length) {
    setStage('-')
    if (known.dragonWon) { log('все этапы готовы'); return 'break' }
    if (only) { log(`нужных этапов нет среди ${only.join(',')} — запуск окончен (дракон жив: жемчуга ${pearlsNow()} из ${EYES_NEED}, очей ${have('ender_eye')})`); return 'break' }
    log(`нужных этапов нет, а дракон жив (жемчуга ${pearlsNow()} из ${EYES_NEED}, очей ${have('ender_eye')}) — жду перемены, остановит сторож`)
    if (dim() === 'overworld') await leaveWater()
    await act('wait', { seconds: 60 })
    return 'continue'
  }
  const foodFail = fails.get('food')
  const urgentOk = x => !cooling(x) || ((process.env.ND_OW_PAUSE_CAUSE !== '1' || dim() !== 'overworld') &&
    (!foodFail || gameClock.now() - (foodFail.at || 0) > 90000))
  const urgent = weakAndHungry() ? need.find(x => x.name === 'food' && urgentOk(x) && x.ready() && !x.defer()) : null
  const legacy = only && (urgent || need.find(x => !cooling(x) && x.ready() && !x.defer()))
  let s = legacy ? (only ? legacy : intelligence.wrap(legacy)) : selection?.stage
  if (!s && dim() === 'the_nether' && (state.tactics?.threatLevel ?? 0) >= 2 && loop.netherThreatWaits < 20 && !died) {
    await loopNetherThreat(loop)
    return 'continue'
  }
  if (s || (state.tactics?.threatLevel ?? 0) < 2) loop.netherThreatWaits = 0
  // W21 (w20-l2-ow slot-3): под землёй (y<40) с водой и огнивом при OW_DEEP никогда не лезть наверх в ScoutLava — сразу deepCast к -54!
  // W24 (w23-l3-fullrun slot-3, WATCHDOG:food 45м / 1737× цикл): никогда не редиректить в deepCast без кирки и дерева на кирку,
  // и не повторять редирект с той же клетки после пустого захода без прогресса (<4 бл.).
  const chosenId = s?.pauseKey || selection?.strategy?.id || ''
  const hasPickOrWood = have(/_pickaxe$/) > 0 ||
    ((have('crafting_table') > 0 || have(/_planks$/) + 4 * have(/_(log|stem)$/) >= 4) &&
      (have('stick') >= 2 || have(/_planks$/) >= 2 || have(/_(log|stem)$/) >= 1))
  const deepStall = (loop as any).deepRedirectStall as { x: number; y: number; z: number } | null | undefined
  const deepStalledHere = !!(deepStall && state.pos &&
    Math.hypot(state.pos.x - deepStall.x, state.pos.y - deepStall.y, state.pos.z - deepStall.z) < 4)
  if (known.portal) (loop as any).deepRedirectCount = 0
  const deepRedirectExhausted = !sit.night && (((loop as any).deepRedirectCount || 0) >= 1)
  if (s && !only && dim() === 'overworld' && !died && !sit.surface && (state.pos?.y ?? 64) < 40 &&
      have('water_bucket') > 0 && lighter() && (OW_DEEP || process.env.ND_OW_DEEP_LAVA === '1') &&
      !(skyLavaSeen && !skyLavaSeen.hint) && chosenId === 'ScoutLava') {
    const woodStage = need.find(x => x.name === 'wood')
    if (!hasPickOrWood && woodStage) {
      if (!cooling(woodStage)) {
        log(`под землёй без кирки и дерева (y ${Math.round(state.pos?.y ?? 0)}) — вместо deepCast иду в wood наверх`)
        s = woodStage
      }
    } else if (!deepStalledHere && !deepRedirectExhausted) {
      const beforeDeep = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
      log(`под землёй с водой и огнивом (y ${Math.round(state.pos?.y ?? 0)}) — вместо подъёма в ScoutLava сразу иду в deepCast к -54`)
      fails.delete(failureKey('DeepLavaPortal'))
      setStage('cast')
      try {
        await deepCast()
      } catch (e: any) {
        if (e && e.stopCampaign) throw e
        log(`глубокое литьё из loopSelect прервалось (${String((e && e.message) || e).slice(0, 120)}) — продолжаю цикл`)
      }
      const afterDeep = state.pos
      const movedDeep = beforeDeep && afterDeep
        ? Math.hypot(afterDeep.x - beforeDeep.x, afterDeep.y - beforeDeep.y, afterDeep.z - beforeDeep.z) : 0
      if (!known.portal) (loop as any).deepRedirectCount = ((loop as any).deepRedirectCount || 0) + 1
      if (!known.portal && movedDeep < 4 && afterDeep) (loop as any).deepRedirectStall = { x: afterDeep.x, y: afterDeep.y, z: afterDeep.z }
      else if (movedDeep >= 4 || known.portal) (loop as any).deepRedirectStall = null
      return 'continue'
    }
  }
  // W21 (w20-l2-ow slot-4): не спускаться в DeepLavaPortal с пустым ведром — сначала набрать воду (GetWater)!
  if (s && !only && dim() === 'overworld' && !died && !have('water_bucket') && have(/^bucket$/) > 0 &&
      chosenId === 'DeepLavaPortal') {
    const waterStage = need.find(x => x.name === 'water')
    if (waterStage && !cooling(waterStage) && !cooling({ name: 'GetWater' })) {
      log('пустое ведро — сначала за водой (GetWater), не копаю DeepLavaPortal всухую')
      s = waterStage
    }
  }
  // W63 (w62-l3-fullrun s3@39m, s4@7..19m): on daytime surface with water_bucket+lighter and no known lava,
  // try 1 quick surface lava scan (90s) BEFORE diving 118 blocks down in DeepLavaPortal (which burned 50-80 min!).
  // W74 (w73-l3-fullrun slot-2@22.3m CRASH exit=1): skip when weakAndHungry/hp<=8, setStage('-'), and wrap in
  // try/catch so act() abort ("хп 7 и еды нет — бросаю ...") never escapes loopSelect uncaught!
  if (s && !only && dim() === 'overworld' && !died && !OW_DEEP && sit.surface && !sit.night && !sit.dusk &&
      (state.health ?? 20) > 8 && !(typeof weakAndHungry === 'function' && weakAndHungry()) &&
      have('water_bucket') > 0 && lighter() && !known.portal && !known.lava &&
      chosenId === 'DeepLavaPortal' && !(loop as any)._surfLavaScouted) {
    ;(loop as any)._surfLavaScouted = true
    setStage('-')
    log('днём поверху с готовым набором — сначала 1 быстрая наземная разведка лавы (90 с) перед спуском DeepLavaPortal')
    try {
      await act('observe', { radius: 64 })
      if (!died && !known.lava) {
        await act('explore', { block: 'lava', lavaSource: true, radius: 48, stepDistance: 80, surface: true, timeoutSeconds: 90 })
      }
    } catch (e: any) {
      if (e && e.stopCampaign) throw e
      log(`наземная разведка лавы перед DeepLavaPortal прервана (${String((e && e.message) || e).slice(0, 100)}) — продолжаю цикл`)
      return 'continue'
    }
    if (!died && known.lava) {
      log(`наземная разведка нашла лаву ${known.lava.x},${known.lava.y},${known.lava.z} — отменяю спуск DeepLavaPortal, лью поверху`)
      return 'continue'
    }
  }
  // W37-2 (w36-l3-fullrun slot-3@80..86m): when FindFood just paused empty at a surface portal
  // (ND_OW_PREP_NEAR=1 broke after observe(64) at hp<=15/hunger<=14 with 0 food) and the graph falls through
  // to EnterNether, walk 64 bl. away from the barren portal chunk and reopen FindFood instead of 17x portal ping-pong!
  if (s && !only && dim() === 'overworld' && !died && known.portal &&
      (s.name === 'nether' || chosenId === 'EnterNether') &&
      (cooling({ name: 'FindFood' }) || cooling({ name: 'food' })) &&
      sit.surface && !sit.night && !sit.dusk && !sit.foes &&
      typeof foodUnits === 'function' && foodUnits() === 0 &&
      ((state.health ?? 20) <= 15 || (state.food ?? 20) <= 14) &&
      typeof walkAway === 'function') {
    const nowMs = gameClock.now()
    const lastWalk = (loopSelect as any)._portalFoodWalkAt || 0
    if (nowMs - lastWalk >= 60000) {
      ;(loopSelect as any)._portalFoodWalkAt = nowMs
      const angle = (loopSelect as any)._portalFoodAngle || 0
      ;(loopSelect as any)._portalFoodAngle = angle + Math.PI / 2
      log(`у портала еды 0 (хп ${Math.round(state.health ?? 0)}, сытость ${Math.round(state.food ?? 0)}) и FindFood на паузе — ухожу на 64 бл. к новому сектору для охоты вместо пинг-понга портала`)
      await walkAway(64, angle)
      fails.delete(failureKey('FindFood'))
      fails.delete(failureKey('food'))
      return 'continue'
    }
  }
  // W61 (w60-l25-ne-run slot-4@38.9m: exited blaze at hp=3, 0 food after 7 kills -> immediately launched
  // ReturnHomeForSupply -> nether_tunnel into Blaze fireballs -> DIED):
  // at critical HP <= 6 in Nether under active foes/threat, seal in cover/refuge first before ReturnHomeForSupply!
  // W75 (w74-l3-fullrun slot-2@56m): when leaving Blazes with 0 food and no FR (hp<=12 or food<18) while exposed to
  // visible foes, seal in ne_burrow/box once before ReturnHomeForSupply starts tunneling.
  const hasFrSel = typeof fireResReady === 'function' && fireResReady()
  const hasFoodSel = typeof FOOD !== 'undefined' ? have(FOOD) > 0 : (typeof foodUnits === 'function' && foodUnits() > 0)
  const noFoodNoFrSel = !hasFrSel && !hasFoodSel && ((state.health ?? 20) <= 12 || (state.food ?? 20) < 18)
  const nowCoverMs = gameClock.now()
  const needNoFoodCover = noFoodNoFrSel && (state.health ?? 20) > 6 && !inSealedBurrow() && (sit.foes ?? 0) > 0 &&
    (nowCoverMs - ((loopSelect as any)._noFoodRetreatCoverAt || 0) >= 30000)
  if (s && dim() === 'the_nether' && !died &&
      (((state.health ?? 20) <= 6 && ((sit.foes ?? 0) > 0 || (state.tactics?.threatLevel ?? 0) >= 1)) || needNoFoodCover) &&
      (s.name === 'ReturnHomeForSupply' || chosenId === 'ReturnHomeForSupply')) {
    setStage('-')
    if (needNoFoodCover) {
      ;(loopSelect as any)._noFoodRetreatCoverAt = nowCoverMs
      log(`еды 0 и без огнестойкости (хп ${Math.round(state.health ?? 0)}, сытость ${Math.round(state.food ?? 0)}) под врагами — закрываюсь в укрытии перед ReturnHomeForSupply`)
      const burrow = shouldBurrowInNether({ why: 'нет еды без FR перед ReturnHomeForSupply', requireThreat: false })
      if (burrow.allow) {
        const br = await act('ne_burrow', { why: 'нет еды без FR перед ReturnHomeForSupply', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        if (br?.detail?.ok === true && br?.detail?.sealed !== false) markSealedBurrow()
      } else {
        await act('shelter', { mode: 'box' })
      }
      return 'continue'
    }
    log(`критически мало хп (${Math.round(state.health ?? 0)}) под угрозой в Аду — закрываюсь в укрытии вместо ReturnHomeForSupply`)
    const burrow = shouldBurrowInNether({ why: 'критическое хп перед ReturnHomeForSupply', requireThreat: false })
    if (burrow.allow) {
      await act('ne_burrow', { why: 'критическое хп перед ReturnHomeForSupply', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
    } else {
      await act('shelter', { mode: 'box' })
    }
    if (!died) await act('refuge', { minHp: 16, maxSeconds: 30, stayIn: true, why: 'критическое хп под огнём — укрытие перед возвратом' })
    if (!died && (state.health ?? 20) <= 6) await act('wait', { seconds: 5 })
    return 'continue'
  }
  return { need, s }
}

async function loopNetherThreat (loop: CampaignTurn): Promise<void> {
  // Граф молчит из-за угрозы (intelligence.select: threatLevel ≥ 2) — не повод идти домой: путь к порталу под
  // ифритами рвёт тактика и тело гибнет на ходу (s1-post01b 06.10). Ифриты, а стержни нужны — бой у спавнера;
  // иначе короткое ожидание, пока тактика не снимет угрозу.
  loop.netherThreatWaits++
  setStage('-')
  // У спавнера (в 24 бл. по памяти) угроза — это ифриты, даже если sit.fight их не перечислил: бой ведёт blaze, а не тактика
  // (s1-post21hole 06.10: навык вернулся по времени с 3 стержнями, кампания ждала тактику у спавнера — смерть).
  const spMem = memorySnapshot?.places?.['спавнер блейзов']
  const nearSpawner = !!(spMem && state.pos && dim() === 'the_nether' && Math.hypot(spMem.x - state.pos.x, spMem.z - state.pos.z) <= 24 && Math.abs(spMem.y - state.pos.y) <= 24)
  const blazes = (sit.fight?.order || []).some(o => o && o.name === 'blaze') || nearSpawner
  // W75 (w74-l3-fullrun slot-2@56m): blaze bailed on noRegenLowHpNoFr (hp=10, food=17, 0 food, !FR), then
  // loopNetherThreat re-invoked stageRun('nether') 19x in a row (instant return on <12hp/0 food) while standing
  // exposed in Blaze fire until ne_recover DIED. Never intercept into Blaze fight when !FR && 0 food && (hp<=12 || food<18).
  const hasFr = typeof fireResReady === 'function' && fireResReady()
  const hasFood = typeof FOOD !== 'undefined' ? have(FOOD) > 0 : (typeof foodUnits === 'function' && foodUnits() > 0)
  const noFoodNoFr = !hasFr && !hasFood && ((state.health ?? 20) <= 12 || (state.food ?? 20) < 18)
  if (blazes && rodsWanted() && !bastionPearlsPending() && known.fortress && fightReady() && !noFoodNoFr && !(require('../stages/nether') as typeof import('../stages/nether')).blazeFrPaused()) {
    log('ифриты рядом, стержни нужны — бой у спавнера, а не путь домой')
    setStage('nether')
    try { await stageRun('nether')() } catch (e) { if (e.stopCampaign) throw e; log(`бой у спавнера: ${e.message}`) }
  } else if (dim() === 'the_nether' && known.netherPortal && state.pos && Math.hypot(known.netherPortal.x - state.pos.x, known.netherPortal.z - state.pos.z) <= 6 &&
    !rodsWanted() && have('ender_eye') + have('ender_pearl') >= eyesWant()) {
    // У портала домой, всё собрано — угроза не повод ждать: вход в портал и есть уход (s1-LG-10 06.10: 5 стержней, 10 очей,
    // «прервано у портала», 7 мин ожидания тактики у рамы — смерть).
    log('у портала домой, всё собрано — ухожу через портал, не жду тактику')
    await act('portal', { mode: 'enter', timeoutSeconds: 60 })
  } else if (process.env.ND_BLZ_RETRACE === '1' && nearSpawner && known.netherPortal && !rodsWanted() && (state.health ?? 20) >= 10 &&
      carriedExitEyes() >= Math.min(eyesWant(), EYES_NEED)) {
    log('у спавнера всё собрано — отхожу к своему порталу')
    await returnFromNether()
  } else if (dim() === 'the_nether' && gameClock.now() - blazeDugInAt < 300000 && !rodsWanted()) {
    // В яме у спавнера после «набрал» граф молчит из-за угрозы (ифриты видны в открытый верх), а ожидание кончалось шарами
    // после конца FR (s1-LL-6 06.10: 5 стержней, яма без крышки, «жду её конца» — смерть). Очи — крафт в рюкзаке прямо в
    // яме; готово — домой ходом (у спавнера план идёт штреком, expoMul).
    const eyes = STAGES.find(s => s.name === 'eyes')
    if (eyes?.needed()) {
      log('в яме у спавнера: крафт очей, не жду тактику')
      await eyes.run()
    } else {
      log('в яме у спавнера, всё собрано — домой, не жду тактику')
      setBlazeDugInAt(-Infinity)
      await returnFromNether()
    }
  } else if (nearSpawner && !rodsWanted() && loop.netherThreatWaits <= 2 && gameClock.now() - blazeDugInAt > 60000) {
    // Стержни набраны, а у спавнера ифриты — в толщу, а не ждать тактику (s1-LE-4 06.10: 5 стержней на 5-й мин, затем LastStand/
    // BlockOff у спавнера — смерть через секунды).
    const burrow = shouldBurrowInNether({ why: 'стержни набраны — ухожу от ифритов', requireThreat: false })
    if (burrow.allow) {
      log('стержни набраны, у спавнера ифриты — закапываюсь')
      const cover = await act('ne_burrow', { why: 'стержни набраны — ухожу от ифритов', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
      if (cover.detail?.sealed) { setBlazeDugInAt(gameClock.now()); markSealedBurrow() }
    }
  } else {
    if (sit.inLava) {
      log('в Аду угроза в лаве — уступаю выходу из лавы')
      await act('escape_fire')
      return
    }
    const hpNow = state.health ?? 20
    if (loop.netherThreatWaits === 1) loop.threatHp0 = hpNow
    const tacticAction = String(state.tactics?.action || '')
    const tacticsHolding = state.tactics?.active === true && !!tacticAction && tacticAction !== 'None'
    const activeNetherFoe = (sit.fight?.order || []).some(o => o && /^(blaze|ghast|piglin|piglin_brute|hoglin|wither_skeleton)$/.test(o.name))
    const heavyNetherFoe = (sit.fight?.order || []).some(o => o && /^(piglin_brute|wither_skeleton|hoglin|blaze)$/.test(o.name))
    const unarmored = !goldOn()
    const losingHp = hpNow <= loop.threatHp0 - 2
    // W12-1b: уже закрыт в герметичной норе (shelter / ne_burrow) и видимых врагов нет — не вылезать наружу под пиглинов!
    // W75: при 0 еды без FR в закрытой норе (врагов 0, хп не падает) тоже не ломаем укрытие, ждём спада угрозы для отхода.
    if (inSealedBurrow() && (sit.foes ?? 0) === 0 && !losingHp && (hpNow >= 12 || noFoodNoFr)) {
      log('в Аду угроза, но я уже закрыт в норе (врагов 0) — укрытие не ломаю, жду 2 с')
      await act('wait', { seconds: 2 })
      return
    }
    const recentSafeBurrow = loop.netherThreatWaits > 1 && gameClock.now() < loop.threatBurrowAt && !losingHp && hpNow > 10
    // W9-1a: без золотой брони, при низком хп (<=12), потере хп или без активного рефлекса тактики НИКОГДА не замирать в wait 1с
    // (wave8-ab слоты 1 и 4: оба погибли от пиглинов прямо во время «короткий опрос 1 с» на первом же ожидании!).
    const mustActNow = !recentSafeBurrow && (
      unarmored ||
      hpNow <= 12 ||
      noFoodNoFr ||
      losingHp ||
      !tacticsHolding ||
      (loop.netherThreatWaits >= 2 && (gameClock.now() >= loop.threatBurrowAt || activeNetherFoe || sit.foes > 0))
    )
    if (mustActNow) {
      if (blazes && rodsWanted() && noFoodNoFr) {
        log(`ифриты рядом, но еды 0 и без огнестойкости (хп ${Math.round(hpNow)}, сытость ${Math.round(state.food ?? 0)}) — в бой у спавнера не иду, укрываюсь для отхода`)
      }
      const hpDisp = (h => h > 0 && h < 1 ? 1 : Math.round(h))(hpNow)
      const burrow = shouldBurrowInNether({ why: 'угроза в Аду — закрываюсь от ударов', requireThreat: false })
      if (burrow.allow) {
        loop.threatBurrowAt = gameClock.now() + 10000
        log(`в Аду угроза (${unarmored ? 'без золотой брони, ' : ''}тактика ${tacticAction || '?'}, ход ${loop.netherThreatWaits}, хп ${Math.round(loop.threatHp0)} → ${hpDisp}) — закрываюсь в толще`)
        const br = await act('ne_burrow', { why: 'угроза в Аду — закрываюсь от ударов', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        loop.threatHp0 = state.health ?? 20
        if (br?.detail?.ok === true && br?.detail?.sealed !== false) { markSealedBurrow(); return }
        if (died || dim() !== 'the_nether') return
        // W12-1b: во время ne_burrow рефлекс/answerThreat уже мог закрыть и вылечить тело через boxAndDown → shelter depth:3
        // (слот 3 L774–777: нора закрыта на y=30, hp=20, но старый код не переспросил sense() и вылез в fight на 3 пиглинов).
        await sense()
        if (died || dim() !== 'the_nether') return
        if (inSealedBurrow() || (sit.work && sit.work.sealed === true)) {
          loop.threatBurrowAt = gameClock.now() + 15000
          loop.threatHp0 = state.health ?? 20
          log('в Аду угроза: уже закрыт в норе — наружу на бой не вылезаю')
          return
        }
      }
      if (died || dim() !== 'the_nether') return
      const hpAfter = state.health ?? 20
      const hpAfterDisp = (h => h > 0 && h < 1 ? 1 : Math.round(h))(hpAfter)
      const orderAfter = sit.fight?.order || []
      const foesAfter = sit.foes ?? 0
      const activeAfter = orderAfter.some(o => o && /^(blaze|ghast|piglin|piglin_brute|hoglin|wither_skeleton)$/.test(o.name))
      const heavyAfter = orderAfter.some(o => o && /^(piglin_brute|wither_skeleton|hoglin|blaze)$/.test(o.name))
      const piglinsAfter = orderAfter.filter(o => o && o.name === 'piglin').length
      const rangedAfter = orderAfter.some(o => o && o.ranged)
      if (foesAfter === 0 && !activeAfter) {
        loop.threatHp0 = hpAfter
        log('в Аду угроза: видимых врагов больше нет — бой не начинаю')
        return
      }
      if (burrow.allow && !sit.inLava && y() >= 38 && (piglinsAfter >= 2 || rangedAfter || heavyAfter)) {
        if (await boxAndDown('в Аду угроза — коробка и вниз от толпы/стрелков')) {
          loop.threatBurrowAt = gameClock.now() + 15000
          loop.threatHp0 = state.health ?? 20
          return
        }
        if (died || dim() !== 'the_nether') return
      }
      if (sit.armed && hpAfter >= 12 && !heavyAfter && !noFoodNoFr && !(unarmored && (piglinsAfter >= 2 || rangedAfter)) && (activeAfter || foesAfter > 0)) {
        log(`в Аду угроза — укрыться не вышло, отбиваюсь (хп ${hpAfterDisp})`)
        await act('fight', { timeoutSeconds: 15, retreatAtHealth: 8 })
      } else {
        log(`в Аду угроза — укрыться не вышло, отступаю от ударов (хп ${hpAfterDisp})`)
        await act('flee', { timeoutSeconds: 10 })
      }
      loop.threatHp0 = state.health ?? 20
      return
    }
    log(`в Аду угроза (тактика ${tacticAction || '?'}) — домой не иду, короткий опрос 1 с`)
    await act('wait', { seconds: 1 })
  }
}

export { loopSelect }

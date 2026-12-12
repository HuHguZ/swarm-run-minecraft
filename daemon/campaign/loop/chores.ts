'use strict'
// Дела хода между этапами: щит в Аду, печь прерванной плавки, осмотр лавы вдаль, лут построек на виду, еда по пути.
import { died, state, sit, known, lavaSourceKnown, nearEmptySkySurvey, quickHuntAt, setQuickHuntAt, setStage } from '../state'
import { log } from '../log'
import { have, dim, LOGS, COBBLE, RAW, FOOD, foodUnits, planksFor, shieldOn } from '../queries'
import { sense, refresh } from '../observe'
import { STAGES, castNear, stageProgress, stageRun, owFastTrack, netherFoodNeed } from '../stages/table'
import { act } from '../act'
import { call } from '../rpc'
import { craft, sticks } from '../kit'
import { quickHunt, cook } from '../food'
import { routeCookedHunger } from '../route-wiring'
import { dayLavaActive, earlyLavaLookout, lavaLookout, skyLavaLook, lootSeenStructures } from '../scout'
import type { CampaignTurn } from './turn'
import * as gameClock from '../../src/game-clock'
let foodSearchAt = 0
let skyLookNext = 0
let structLootNext = 0
let foodChestNext = 0
let netherShieldAt = -Infinity
let ironPickSmeltAt = 0

async function loopChores (loop: CampaignTurn): Promise<void> {
  const { cooling } = loop
  // Use a calm stop before the next expedition or return leg. W106 carried six potatoes,
  // two coal and stone for a furnace while the planner priced its ready meals at zero.
  if (dim() === 'the_nether' && !died && have(RAW) && routeCookedHunger() < netherFoodNeed() * 6 &&
      !sit.onFire && !sit.inLava && !sit.foes && (state.tactics?.threatLevel ?? 0) < 1 &&
      (have('furnace') || have(COBBLE) >= 8) &&
      have(/^(coal|charcoal|lava_bucket)$|^(?!crimson_|warped_).*_(log|planks)$/)) {
    await cook({ reserveHunger: netherFoodNeed() * 6 })
    if (died) return
  }
  // W39-2 (w38-l3-fullrun slot-1@95m): after returning from Nether to Overworld with 0 pickaxes while carrying
  // stone + wood + crafting_table, craft a stone_pickaxe immediately in calm conditions instead of walking into dusk/night
  // without a pickaxe and trying to craft one at hp=4 under skeleton/zombie fire!
  // W76 (w75-l3-fullrun slot-3@79..149m: 69 min lost climbing y=-54 bare-handed while carrying raw_iron×3 + coal×3 + furnace×1 + stick×2):
  // also support crafting from logs->planks and smelting raw_iron->iron_pickaxe in place before any hand climb!
  if (dim() === 'overworld' && known.portal && !died && !have(/_pickaxe$/) &&
      (state.tactics?.threatLevel ?? 0) < 1 && (sit.foes ?? 0) === 0) {
    const canStonePick = have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3 &&
      (have('crafting_table') > 0 || have(/_planks$/) + 4 * have(LOGS) >= 6) &&
      (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1)
    if (canStonePick) {
      setStage('-')
      if (have('crafting_table') < 1 && have(/_planks$/) < 4 && have(LOGS) >= 1) {
        const p = planksFor(); if (p) await craft(p, 4)
      }
      if (have('crafting_table') < 1 && have(/_planks$/) >= 4) await craft('crafting_table')
      if (have('stick') < 2 && typeof sticks === 'function') await sticks(4)
      if (!died && have('stick') >= 2 && await craft('stone_pickaxe')) {
        await refresh()
        log('возврат из Ада без кирки — сразу скрафтил stone_pickaxe из переносимых ресурсов')
      }
    } else if (have('iron_ingot') + have('raw_iron') >= 3 &&
        (have('crafting_table') > 0 || have(/_planks$/) + 4 * have(LOGS) >= 4) &&
        (have('stick') >= 2 || have(/_planks$/) >= 2 || have(LOGS) >= 1) &&
        (have('iron_ingot') >= 3 || (
          gameClock.now() >= ironPickSmeltAt &&
          (have('furnace') > 0 || have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 8) &&
          (have('coal') + have('charcoal') >= 1 || have(/_(log|stem|planks)$/) >= 2)
        ))) {
      setStage('-')
      const needSmelt = Math.max(0, 3 - have('iron_ingot'))
      if (needSmelt > 0) {
        ironPickSmeltAt = gameClock.now() + 60000
        if (have('crafting_table') < 1 && have(/_planks$/) < 4 && have(LOGS) >= 1) {
          const p = planksFor(); if (p) await craft(p, 4)
        }
        if (have('crafting_table') < 1 && have(/_planks$/) >= 4) await craft('crafting_table')
        if (!have('furnace') && have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 8) await craft('furnace')
        if (!died && have('furnace') > 0) {
          log(`возврат из Ада без кирки, но есть руда железа (${have('raw_iron')}) и печь — плавлю ${needSmelt} слитк. для iron_pickaxe на месте`)
          await act('smelt', { input: 'raw_iron', count: needSmelt, timeoutSeconds: 120 })
        }
      }
      if (!died && have('iron_ingot') >= 3) {
        if (have('crafting_table') < 1 && have(/_planks$/) < 4 && have(LOGS) >= 1) {
          const p = planksFor(); if (p) await craft(p, 4)
        }
        if (have('crafting_table') < 1 && have(/_planks$/) >= 4) await craft('crafting_table')
        if (have('stick') < 2 && typeof sticks === 'function') await sticks(4)
        if (!died && have('stick') >= 2 && await craft('iron_pickaxe')) {
          await refresh()
          log('возврат из Ада без кирки — сплавил железо и скрафтил iron_pickaxe на месте (без подъёма рукой)')
        }
      }
    }
  }
  // Щит в Аду (слиток + 6 досок), если вошёл без него (после смерти, сломан): удар пиглина, залп гаста и ифрита он снимает.
  // Доски в Аду — это палки на кирки и верстак: щит — только из запаса сверх них (≥ 10 досок или стебли/брёвна), иначе кирки
  // кончались, а потерянный верстак не из чего сделать (b3-6-1 14.10: 2 доски после щита, верстак потерян — ни палок, ни кирок).
  if (dim() === 'the_nether' && !died && !shieldOn() && have('iron_ingot') >= 1 && (have(/_planks$/) >= 10 || have(LOGS) >= 2) &&
      gameClock.now() >= netherShieldAt && (state.tactics?.threatLevel ?? 0) < 2) {
    netherShieldAt = gameClock.now() + 120000
    setStage('-')
    if (have(/_planks$/) < 6) { const p = planksFor(); if (p) await craft(p, 8) }
    if (await craft('shield')) { await act('armor'); log('щит в Аду сделан из запаса') }
  }
  // Прерванная плавка оставила сырьё/слитки в своей печке — забрать, пока рядом (containers.takeFurnace; cl-a 14.10:
  // таймаут MineIron отменил плавку 13 железа, тело копало его заново).
  const furnaceLeft = state.furnaceLeft
  if (furnaceLeft && furnaceLeft.dimension === dim() && state.pos && (state.tactics?.threatLevel ?? 0) < 2 &&
      Math.hypot(furnaceLeft.at.x - state.pos.x, furnaceLeft.at.y - state.pos.y, furnaceLeft.at.z - state.pos.z) <= 48) {
    setStage('-')
    await act('furnace_take', {})
  }
  // Лава светится: осмотр вдаль с поверхности по ходу дела (не чаще раза в минуту, с нового места) — где озеро, знать
  // заранее, к литью идти туда (cl-o 14.10: озеро у руин в 26 бл. от спавна не заметил, литьё искал за 300 бл.).
  const skyEmptyHere = () => typeof nearEmptySkySurvey === 'function' && nearEmptySkySurvey(state.pos, 96)
  if (dim() === 'overworld' && !known.portal && !lavaSourceKnown && !died && sit.surface && !sit.night && gameClock.now() >= skyLookNext && !skyEmptyHere()) {
    skyLookNext = gameClock.now() + 60000
    try {
      await skyLavaLook()
      // С земли озеро часто закрыто рельефом и деревьями (замер слота 1 14.10: 5 открытых клеток озера в 54 бл., ни одна не видна
      // с земли): раз-два за прогон — столб на 10 вверх своими блоками, осмотр, спуск (как игрок с вышки). Блоки — после камня.
      // E: полный набор не отменяет дешёвый обзор с высоты; OFF сохраняет прежний порядок.
      if (!lavaSourceKnown && !skyEmptyHere()) {
        const early = await earlyLavaLookout()
        if (!early && !lavaSourceKnown && !skyEmptyHere() && (!dayLavaActive() || process.env.ND_OW_LAVA_LOOK === '1')) await lavaLookout()
      }
    } catch (e) { if (e.stopCampaign) throw e }
  }
  // Постройки на виду — раз в минуту днём поверху: лут, если выгода больше пути (lootSeenStructures, числа в журнале).
  // W20 (w19-l2-ow slot-1): не уводить бота в лут постройки при активной угрозе/враге рядом (напр. злой голем под столбом).
  // W70 (w69-l3-fullrun slot-1@24.5m drown): никогда не запускать лут (shipwreck!) находясь в воде (sit.inWater)!
  if (dim() === 'overworld' && !died && sit.surface && !sit.night && !sit.inWater && (state.tactics?.threatLevel ?? 0) < 1 && (sit.foes ?? 0) === 0 &&
      gameClock.now() >= structLootNext && process.env.ND_STRUCT_LOOT !== '0') {
    structLootNext = gameClock.now() + 60000
    try { await lootSeenStructures() } catch (e) { if (e.stopCampaign) throw e }
  }
  // Stronghold travel can keep the autopilot busy right past a dungeon chest.
  // Search only within a short detour while low on provisions and out of combat.
  if (known.stronghold && dim() === 'overworld' && !died && sit.surface === false && !sit.inWater && !sit.inLava && !sit.onFire &&
      !sit.foes && (state.tactics?.threatLevel ?? 0) < 1 && foodUnits() < 4 &&
      gameClock.now() >= foodChestNext && process.env.ND_STRUCT_LOOT !== '0') {
    foodChestNext = gameClock.now() + 5000
    const seen = await call('loot_seen', { radius: 12, visibleOnly: true }) as {
      detail?: { chests?: Array<{ lootable: boolean, at: { x: number, y: number, z: number }, entityId?: number }> }
    }
    const chest = seen.detail?.chests?.find(c => c.lootable)
    if (chest) {
      foodChestNext = gameClock.now() + 60000
      await act('loot', { ...chest.at, entityId: chest.entityId, visibleOnly: true, timeoutSeconds: 12 })
    }
  }
  // Еда по пути, как у игрока: днём, звери на виду, запас мал — добыть сейчас (quickHunt: только видимые в 24 бл., ≤ 60 с).
  // Граф ставит FindFood перед входом в Ад; cl-a/cl-c 14.10: первые 15–18 мин без еды, урон не лечится, смерть ночью.
  if (!owFastTrack() && dim() === 'overworld' && !died && foodUnits() < 4 && gameClock.now() >= quickHuntAt && (state.tactics?.threatLevel ?? 0) < 1 &&
      (state.health ?? 20) >= 8 && process.env.ND_QUICK_HUNT !== '0') {
    setQuickHuntAt(gameClock.now() + 90000)
    await sense()
    if (sit.surface && !sit.night) {
      setStage('food')
      try { await quickHunt() } catch (e) { if (e.stopCampaign) throw e; log(`охота по пути: ${e.message}`) }
      // Зверей на виду нет, а еды нет совсем и сытость уже не лечит (≤ 15): днём — охота с поиском (этап food, ≤ 2 мин),
      // пока светло, а не ночью с 4 хп (cl-g 14.10: обе смерти — ночью без единой еды за 13–23 мин).
      await refresh()
      // Лава с набором рядом (castNear) — сперва литьё (2–3 мин, портал не пропадёт), еда — после: kc6-fp1-s16-1-kit-202 16.10:
      // лава в 32 бл., вода и огниво в рюкзаке, «днём ищу зверей» увёл за 135 бл., ночь в норе, 25 мин без портала.
      // ND_CAST_BEFORE_FOOD=0 — прежний порядок.
      const castFirst = process.env.ND_CAST_BEFORE_FOOD !== '0' && !known.portal && castNear() && (state.food ?? 20) > 6
      if (!died && !castFirst && foodUnits() < 2 && (state.food ?? 20) <= 15 && gameClock.now() >= foodSearchAt && !cooling(STAGES.find(x => x.name === 'food'))) {
        foodSearchAt = gameClock.now() + 300000
        log(`еды ${foodUnits()}, сытость ${state.food} — днём ищу зверей, пока светло`)
        const before = stageProgress('food')
        try { await stageRun('food')() } catch (e) { if (e.stopCampaign) throw e; log(`поиск еды днём: ${e.message}`) }
        await refresh()
        if (Object.entries(stageProgress('food')).some(([key, value]) => Number(value) > (before[key] || 0))) loop.lastProgressAt = gameClock.now()
      }
    }
  }
}

export { loopChores }

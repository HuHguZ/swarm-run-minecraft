'use strict'
// Этапы Ада: prep, bastion, nether.
import { OW_DEEP } from '../flags'
import { strategyInterrupted, routeDeadline, state, sit, memorySnapshot, died, fighting, setFighting, known, bastionDry, bastionGoldDug,
  bastionIngotsTraded, ironChestTried, barterZero, bastionSearchRuns, bastionSearchSeconds, blazeDugInAt, netherSearchFailure,
  setBarterRetryPending, setBarterZero, setBastionDry, setBastionGoldDug, setBastionIngotsTraded,
  setBastionSearchRuns, setBastionSearchSeconds, setBlazeDugInAt, setBlazeDugInPos, setHuntWool, setIronChestTried,
  setLastBastionGoldLeft, lastBastionGoldLeft, setNetherSearchFailure, setSupplyBlockedAt, setSupplyBlockedState } from '../state'
import { log } from '../log'
import { have, y, dim, LOGS, FOOD, foodUnits, netherFoodHave, planksFor, portalFar, rodsNow, goldOn, shieldOn, shieldLow,
  spawnAtPortal, lighter, fireResNow, fireResReady, pearlsNow } from '../queries'
import { sense, refresh, readMemory, bState } from '../observe'
import { READY, netherFoodNeed, fightReady, fightLack, defStage, entrySupplies, foodShort, near3, stageRun, owFastTrack } from './table'
import { EXIT_KIT, obsShort, eyesWant, barterFlow, deferBastionMining, nextBastion, activeBastion, deferredBastionPositions, barterExhausted,
  BASTION_SEARCH_S, bastionSearchWanted, BASTION_FIRST, bastionPearlsPending, rodsShort, rodsWanted, netherRetryState,
  netherFailureState, bastionPriceChoice, netherSupply, netherSupplyState, chestApproachReady } from '../nether-plan'
import { act } from '../act'
import { answerThreat, hurtCause, hurtSource } from '../danger'
import { nightGuard, recoverGuard, baseDeposit, rest } from '../guards'
import { netherVia, goToward } from '../travel'
import { ensureTable, craft, sticks, sticksReserve, spares, netherFillers, lumber, mineSeenAll, smeltAll } from '../kit'
import { makeBed, cook } from '../food'
import { ensureFlint } from '../portal-kit'
import { enterNether, wearGold, netherGold, fedForBlazes, replenishNetherSupply, goldUp, ensureNearGoldBoots, shouldBurrowInNether, tryNetherPickRecovery } from '../nether-trip'
import * as gameClock from '../../src/game-clock'
import { isolatedRangedBlaze } from '../../src/blaze/targets'
let prepRuns = 0
defStage('prep', () => !!known.portal && dim() === 'overworld' && rodsNow() < 7 && (prepRuns < 1 || !lighter()) &&
  (!lighter() || foodShort() > 0 || (!shieldOn() && have('iron_ingot') > 0)), async () => {
  prepRuns++
  await sense()
  if (owFastTrack() && lighter()) { log('OW_FAST: портал готов; сборы >=90с + охота против входа ~30с — вхожу, запас пополню в укрытии Ада'); return }
  if (entrySupplies() && READY.nether() && lighter()) { log('сборы: еды на вход хватает — без охоты за шерстью и дальнего сбора щита'); return }
  if (OW_DEEP && known.portal && near3(known.portal, 48) && lighter() && netherFoodHave() >= netherFoodNeed()) {
    log(`сборы: портал в ${Math.round(portalFar())} бл., огниво есть, еды ${foodUnits()} — в Ад без сборов`)
    return
  }
  const deepLitPortal = !!known.portal && lighter() && (state.health ?? 0) >= 14 && have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 &&
    ((known.portal.y ?? 64) < 10 || (y() < 10 && near3(known.portal, 24)))
  if (deepLitPortal) {
    log(`сборы: подземный портал (y ${Math.round(known.portal.y ?? y())}, ${Math.round(portalFar())} бл.), хп ${Math.round(state.health ?? 0)}, кирка и огниво есть — наверх за едой не лезу, в Ад сразу`)
    return
  }
  await nightGuard()
  await sense()
  if (!sit.surface && !sit.night) await act('shelter', { mode: 'exit' })
  setHuntWool(!entrySupplies() && !spawnAtPortal())
  try {
    if (foodShort() > 0) await stageRun('food')()
  } finally { setHuntWool(false) }
  await cook()
  await makeBed()
  if (entrySupplies() && READY.nether() && lighter()) return
  const needIronPick = !have(/^(iron|diamond|netherite)_pickaxe$/) && (ironChestTried || (known.bastions?.length ?? 0) > 0)
  const ironWant = Math.max(lighter() ? 0 : 1, needIronPick ? 3 : 0)
  if (ironWant) {
    await refresh()
    for (let k = 0; k < 2 && have('iron_ingot') + have('raw_iron') < ironWant && have('iron_nugget') >= 9; k++) {
      const before = have('iron_ingot')
      await ensureTable()
      await act('craft', { item: 'iron_ingot', count: 1 })
      await refresh()
      if (have('iron_ingot') <= before) break
    }
    if (have('iron_ingot') + have('raw_iron') < ironWant) {
      for (let k = 0; k < 3 && have('iron_ingot') + have('raw_iron') < ironWant && !died; k++) {
        await nightGuard()
        const m = await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: ironWant, radius: 48, timeoutSeconds: 150 })
        if (m.detail && m.detail.dug) continue
        await mineSeenAll('iron_ore,deepslate_iron_ore', 48)
        if (have('iron_ingot') + have('raw_iron') >= ironWant) break
        const e = await act('explore', { block: 'iron_ore', radius: 48, stepDistance: 60, timeoutSeconds: 120 })
        if (!(e.detail && e.detail.found)) break
      }
    }
    await smeltAll('raw_iron', 'iron_ingot')
    await refresh()
    if (needIronPick && have('iron_ingot') >= 3 && !have(/^(iron|diamond|netherite)_pickaxe$/)) {
      await ensureTable()
      if (have('stick') < 2) await sticks(2)
      if (have('stick') >= 2 && await craft('iron_pickaxe')) {
        await refresh()
        log('сборы: скрафтил iron_pickaxe перед возвратом в бастион')
      }
    }
    if (!lighter()) { await nightGuard(); await ensureFlint() }
  }
  {
    await refresh()
    if (!shieldOn() && have('iron_ingot')) {
      if (have(/_planks$/) < 6 && !have(LOGS)) await lumber(2)
      if (have(/_planks$/) < 6) { const p = planksFor(); if (p) await craft(p, 8) }
      await craft('shield')
      await act('armor')
    }
  }
  await readMemory()
  if (have(/_bed$/) && !spawnAtPortal() && known.portal) {
    await goToward(known.portal, 6)
    await act('sleep', { mode: 'spawn', why: 'у портала в Ад' })
    await readMemory()
  }
})
const SCOUT_HIGH = process.env.ND_SCOUT_HIGH === '1'
let rodsFirstSkips = 0 // не больше 3 отказов бастиона ради стержней: путь к спавнеру тоже может не открыться
// Бастион сам отдал торг на открытое («торг — на открытом (seek)»: закрытый проход кончился, путей к остальному золоту нет) — следующий
// оборот торгует принесённым, даже если слитков < 90 и шаблон обещает ещё золото: иначе livelock bastion ↔ pearls без копки и торга
// (sG85-int3-s20: 32 слитка, ~40 вызовов «торг — на открытом» за минуту, потом explore — брут).
let bastionWantsSeek = false
let bastionTacStreak = 0
let bastionSearchPausedUntil = 0
let fortressTacPos = null
let fortressTacCount = 0
let fortressBreakDir = 0
let fortressExhaustResetAt = 0
const FORTRESS_BREAK_DIRS = ['north', 'east', 'south', 'west']
function resetFortressTacticalState () {
  fortressTacPos = null
  fortressTacCount = 0
  fortressBreakDir = 0
}
function noteFortressTactical (hit, beforePos) {
  if (hit && state.pos) {
    if (fortressTacPos && Math.hypot(state.pos.x - fortressTacPos.x, state.pos.y - fortressTacPos.y, state.pos.z - fortressTacPos.z) < 6) {
      fortressTacCount++
    } else {
      fortressTacPos = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
      fortressTacCount = 1
    }
  } else if (!hit && state.pos && (!beforePos || Math.hypot(state.pos.x - beforePos.x, state.pos.z - beforePos.z) >= 6)) {
    fortressTacCount = 0
    fortressTacPos = null
  }
}
async function callFortress (params) {
  // W12-1a: после 2+ тактических прерываний (BlockOff под гастом) в одной точке (dist < 6) не проламывать снова ту же стену
  // коробки (слот 1: 75× livelock на 44,65,16) — спуститься вниз на 3–4 бл. под линию огня и пробить штрек в сторону.
  if (fortressTacCount >= 2 && fortressTacPos && state.pos && dim() === 'the_nether' && !died && !sit.inLava &&
      Math.hypot(state.pos.x - fortressTacPos.x, state.pos.y - fortressTacPos.y, state.pos.z - fortressTacPos.z) < 6) {
    const count = fortressTacCount
    fortressTacCount = 0
    fortressTacPos = null
    const dir = FORTRESS_BREAK_DIRS[fortressBreakDir++ % FORTRESS_BREAK_DIRS.length]
    log(`fortress прерван тактикой ${count}× в одной точке — ухожу вниз под линию огня и вбок (${dir})`)
    const y0 = y()
    if (y0 >= 44) {
      const sh: any = await act('shelter', { mode: 'enter', depth: 3 }).catch(() => null)
      await refresh()
      if (died || dim() !== 'the_nether') return { status: 'interrupted', detail: {} }
      const emptyUnder = /под ногами пустота/.test(String(sh?.detail?.stopped || sh?.detail?.note || sh?.error || ''))
      // W39 (w38-l3-fullrun slot-2@97m): если под ногами пустота (тонкий уступ/мост) — не копать dig_down в обрыв/хоглина!
      if (!emptyUnder && y() > y0 - 2) {
        await act('dig_down', { mode: 'stairs', depth: 4, direction: dir, maxFallHp: 0, torchEvery: 0, timeoutSeconds: 40 })
        await refresh()
        if (died || dim() !== 'the_nether') return { status: 'interrupted', detail: {} }
      }
    }
    await act('tunnel', { direction: dir, length: 12, torchEvery: 0, timeoutSeconds: 45 })
    await refresh()
    if (died || dim() !== 'the_nether') return { status: 'interrupted', detail: {} }
  }
  const beforePos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
  try {
    const r = await act('fortress', params)
    const tac = !!(r && (r.status === 'interrupted' || r.code === 'TACTICAL' || r.by?.type === 'tactical'))
    noteFortressTactical(tac, beforePos)
    return r
  } catch (e) {
    if (e && e.strategyInterrupted) noteFortressTactical(true, beforePos)
    throw e
  }
}
// W67 (w66-l3-fullrun s1@11..16м: прибыл в Ад на парящий уступ портала (1,73,6) с 0 твёрдых блоков, но с oak_log×2+stripped_oak_log×1 →
// 8× FindBastions + 2× FindFortress стояли на месте с «нечем строить» → 12 циклов ne_recover → БЛОКЕР!):
// если в Аду <12 твёрдых строительных блоков и есть брёвна/стебли — перекрафтить в доски (твёрдые, не осыпаются над пустотой!).
async function ensureEmergencyNetherBlocks () {
  if (dim() !== 'the_nether' || died) return 0
  const solidNow = () => have(/^(netherrack|cobblestone|cobbled_deepslate|blackstone|basalt|dirt|stone|deepslate|polished_blackstone_bricks|soul_soil|nether_wart_block|warped_wart_block)$/) + have(/_planks$/)
  let made = 0
  for (let k = 0; k < 3 && solidNow() < 12 && have(LOGS) > 0 && !died && dim() === 'the_nether'; k++) {
    const p = planksFor()
    if (!p) break
    const before = have(/_planks$/)
    await craft(p, 4)
    await refresh()
    const delta = have(/_planks$/) - before
    if (delta <= 0) break
    made += delta
  }
  if (made > 0) log(`Ад: перекрафтил брёвна в ${made} досок для строительства/моста (твёрдых блоков ${solidNow()})`)
  return made
}
let netherLedgeDir = 0
let bastionLedgeRefunds = 0
async function escapeNetherLedge (label: string) {
  if (dim() !== 'the_nether' || died || !state.pos) return false
  await ensureEmergencyNetherBlocks()
  const p0 = { ...state.pos }
  const dirs = ['north', 'east', 'south', 'west']
  for (let k = 0; k < 2 && !died && dim() === 'the_nether'; k++) {
    const dir = dirs[netherLedgeDir++ % 4]
    log(`${label}: выход с уступа/кармана (${dir})`)
    await act('tunnel', { direction: dir, length: 12, torchEvery: 0, timeoutSeconds: 45 }).catch(() => null)
    await refresh()
    if (state.pos && Math.hypot(state.pos.x - p0.x, state.pos.y - p0.y, state.pos.z - p0.z) >= 2) return true
  }
  if (!died && dim() === 'the_nether' && state.pos && Math.hypot(state.pos.x - p0.x, state.pos.y - p0.y, state.pos.z - p0.z) < 2 && state.pos.y > 46) {
    const dir = dirs[netherLedgeDir++ % 4]
    log(`${label}: горизонтально с уступа не выйти — спускаюсь лестницей (${dir})`)
    await act('dig_down', { mode: 'stairs', depth: 6, direction: dir, maxFallHp: 0, timeoutSeconds: 45 }).catch(() => null)
    await refresh()
  }
  return !!(state.pos && Math.hypot(state.pos.x - p0.x, state.pos.y - p0.y, state.pos.z - p0.z) >= 2)
}
// W79 (w78-l3 s4@66..150м): кулдаун (5 мин в радиусе 32 бл.) после сухой попытки рубки crimson/warped_stem
// в craftNetherStonePick и tryNetherPickRecovery, чтобы биом без леса не зацикливал FindFortress на 84 мин!
let stemMineFailAt = 0
let stemMineFailPos: { x: number, y: number, z: number } | null = null
let pickRecoverFailAt = 0
let pickRecoverFailPos: { x: number, y: number, z: number } | null = null
// W36 (w35-l25-ne-run slot-2@36m): быстрый крафт запасной stone_pickaxe в Аду из blackstone/cobblestone/cobbled_deepslate +
// crimson/warped стеблей/досок/палок (в 1.21.11 blackstone входит в minecraft:stone_tool_materials), чтобы не уходить в ReturnHomeForSupply.
async function craftNetherStonePick () {
  if (dim() !== 'the_nether' || died) return false
  if (have(/^(stone|wooden)_pickaxe$/) > 0) return false
  const stoneMat = have('blackstone') + have('cobblestone') + have('cobbled_deepslate')
  if (stoneMat < 3) return false
  // W64 (w63-l3 s2@51м): учитывать 4 доски на верстак, если его нет — иначе ensureTable съест последние доски и на палки не хватит!
  const needPlanksForTable = have('crafting_table') ? 0 : 4
  const needPlanksForSticks = have('stick') >= 2 ? 0 : 2
  let hasWood = (have(/_planks$/) + 4 * have(/_(log|stem)$/)) >= (needPlanksForTable + needPlanksForSticks)
  // W39 + W60 (w59-l25-ne-run s1@46.5м: «was speared by Piglin» на открытой рубке crimson_stem без золотой брони!):
  // открытую рубку crimson_stem/warped_stem запускаем только при отсутствии врагов/огня/лавы, hp>=12 и в золотой броне (или без пиглинов/угроз).
  const safeForStemMine = !sit.onFire && !sit.inLava && (sit.foes ?? 0) === 0 && (state.health ?? 20) >= 12 &&
    (goldOn() || ((sit.threatLevel ?? 0) === 0 && !(sit.fight?.order || []).some((o: any) => o && /piglin|hoglin|blaze|ghast/i.test(String(o.name || '')))))
  const stemFailNear = !!stemMineFailPos && !!state.pos &&
    gameClock.now() - stemMineFailAt < 300000 &&
    Math.hypot(state.pos.x - stemMineFailPos.x, state.pos.z - stemMineFailPos.z) < 32
  if (!hasWood && safeForStemMine) {
    if (!stemFailNear) {
      await act('mine', { block: 'crimson_stem,warped_stem', count: 2, radius: 24, dry: true, timeoutSeconds: 20 }).catch(() => null)
      await refresh()
      if (died || dim() !== 'the_nether') return false
      hasWood = (have(/_planks$/) + 4 * have(/_(log|stem)$/)) >= ((have('crafting_table') ? 0 : 4) + (have('stick') >= 2 ? 0 : 2))
      if (!hasWood) {
        stemMineFailAt = gameClock.now()
        stemMineFailPos = state.pos ? { ...state.pos } : null
      }
    } else {
      await refresh()
    }
  }
  if (!hasWood) return false
  await ensureTable()
  if (have('stick') < 2) {
    if (have(/_planks$/) < 2) {
      const stem = ['crimson_stem', 'warped_stem', 'oak_log', 'spruce_log', 'birch_log', 'dark_oak_log', 'acacia_log', 'jungle_log'].find(k => have(k) >= 1)
      if (stem) {
        const plank = stem.replace(/_(log|stem)$/, '_planks')
        await craft(plank, 4)
        await refresh()
      }
    }
    if (have('stick') < 2 && have(/_planks$/) >= 2) {
      await sticks(4)
      await refresh()
    }
  }
  if (have('stick') < 2) return false
  const ok = await craft('stone_pickaxe', Math.min(2, Math.floor(stoneMat / 3), Math.floor(have('stick') / 2)))
  if (ok) {
    await refresh()
    log(`Ад: скрафтил stone_pickaxe из подручного камня/чернита (камень ${stoneMat})`)
  }
  return !!ok
}
async function descendBastionLedge(depth: number, timeoutSeconds: number, startDirection?: string) {
  const params = { mode: 'stairs', depth, maxFallHp: 0, timeoutSeconds, ...(startDirection ? { direction: startDirection } : {}) }
  const first = await act('dig_down', params).catch(() => null)
  const direction = first?.detail?.ledge?.other
  const left = depth - (Number(first?.detail?.steps) || 0)
  if (first?.status === 'done' && direction && left > 0 && !died && dim() === 'the_nether') {
    await act('dig_down', { ...params, direction, depth: left }).catch(() => null)
  }
}

async function defendInterruptedBastion(result, healthBefore: number) {
  if (died || fighting || dim() !== 'the_nether' || (state.health ?? 20) >= healthBefore) return
  // The mining/trading RPC has relinquished combat. Respond to the actual hit
  // before another turn can open a crafting or trading inventory.
  setFighting(true)
  try { await answerThreat(hurtCause(result), hurtSource(result)) }
  finally { setFighting(false) }
}

async function finishOpenTrade(result, spent: number, healthBefore: number, bs) {
  setBastionIngotsTraded(bastionIngotsTraded + spent)
  if (spent > 0) { bs.tradedHere = true; setBarterZero(0) }
  if ((spent > 0 || (state.health ?? 20) < healthBefore) && (result.status === 'interrupted' || result.code === 'TACTICAL' || result.by?.type === 'tactical')) {
    await defendInterruptedBastion(result, healthBefore)
    throw Object.assign(new Error('STRATEGY_INTERRUPTED: бартер прерван, сделки учтены'), { strategyInterrupted: true })
  }
}

// Searching for a new trader costs travel. At a proven trading site another
// ingot is already enough for one more item roll.
const tradeBatchMinimum = bs => bs?.tradedHere ? 1 : 8

// W26 (w25-l3-fullrun slot-1@110m): в Верхнем мире перед заходом в Ад под известный бастион
// обязательно добрать 3 железа и скрафтить iron_pickaxe, чтобы не возвращаться к 56 блокам золота с каменной киркой.
async function ensureOwIronPickaxeForBastion () {
  if (dim() !== 'overworld' || died || have(/^(iron|diamond|netherite)_pickaxe$/) > 0) return
  if (have('iron_ingot') < 3 && have('iron_nugget') >= 9) {
    await ensureTable()
    await craft('iron_ingot', Math.floor(have('iron_nugget') / 9))
    await refresh()
  }
  if ((ironChestTried || (known.bastions?.length ?? 0) > 0) && have('iron_ingot') + have('raw_iron') < 3 &&
      have(/^(stone|copper|iron|diamond|netherite)_pickaxe$/) > 0) {
    log(`перед бастионом: нет iron_pickaxe (железа ${have('iron_ingot') + have('raw_iron')}/3) — добираю руду в Верхнем мире`)
    for (let k = 0; k < 2 && have('iron_ingot') + have('raw_iron') < 3 && !died && dim() === 'overworld'; k++) {
      await nightGuard()
      const needOre = Math.max(1, 3 - (have('iron_ingot') + have('raw_iron')))
      const m = await act('mine', { block: 'iron_ore,deepslate_iron_ore', count: needOre, radius: 48, timeoutSeconds: 120 })
      await refresh()
      if (m.detail && m.detail.dug && have('iron_ingot') + have('raw_iron') >= 3) break
      await mineSeenAll('iron_ore,deepslate_iron_ore', 48)
      await refresh()
      if (have('iron_ingot') + have('raw_iron') >= 3) break
      const e = await act('explore', { block: 'iron_ore', radius: 48, stepDistance: 48, timeoutSeconds: 90 })
      if (!(e.detail && e.detail.found)) break
    }
  }
  if (have('iron_ingot') < 3 && have('iron_ingot') + have('raw_iron') >= 3 && !died && dim() === 'overworld') {
    await smeltAll('raw_iron', 'iron_ingot', { max: 3 - have('iron_ingot') })
    await refresh()
  }
  if (have('iron_ingot') >= 3 && !have(/^(iron|diamond|netherite)_pickaxe$/) && !died && dim() === 'overworld') {
    await ensureTable()
    if (have('stick') < 2) await sticks(2)
    if (have('stick') >= 2 && await craft('iron_pickaxe')) {
      await refresh()
      log('перед бастионом: скрафтил iron_pickaxe в Верхнем мире')
    }
  }
}
defStage('bastion', () => !!known.portal && (!!nextBastion() || bastionSearchWanted()) && bastionDry < 3 && !known.endPortal &&
  (BASTION_FIRST || rodsNow() >= 7) && (pearlsNow() < eyesWant() || obsShort()), async (searchOnly = false) => {
  if (dim() !== 'the_nether') {
    await refresh()
    if (!goldOn() && have('gold_ingot') >= 4) await wearGold()
    await ensureOwIronPickaxeForBastion()
    if (known.portal && state.pos && Math.hypot(known.portal.x - state.pos.x, known.portal.z - state.pos.z) > 48) {
      for (let k = 0; k < 4 && !died; k++) { await nightGuard(); if (await goToward(known.portal, 6)) break }
    }
    if (!lighter()) await ensureFlint()
    if (state.playPolicy?.mode !== 'speedrun') {
      await baseDeposit()
      await sticksReserve()
    }
    await act('kit', { for: 'bastion' })
    if (have(/_bed$/) && !spawnAtPortal()) await act('sleep', { mode: 'spawn', why: 'у портала в Ад' })
    const e = await enterNether()
    // W48 (w47-l25-ne-run s3: 1137× мгновенный спин «защита от пинг-понга портала»!): короткая пауза перед повтором, чтобы не крутить 1137 ходов.
    if (!(e.detail && e.detail.went)) {
      if (dim() === 'overworld' && !died) await act('wait', { seconds: 5 }).catch(() => null)
      throw new Error('в Ад не прошёл')
    }
  }
  // S1f: огнестойкость в рюкзаке (≥ 2 зелий — ~6 мин боя), жемчуга уже ≥ 6, крепость известна, стержней не хватает, золота на бартер
  // нет — сперва стержни: бой у спавнера под FR — риск 0.35 против 0.7 без неё (калибровка s1c), а дальнейшие заходы в бастион
  // уносили и FR, и жемчуг (s1f-G3-1: 10 жемч./6 FR — брут на 40 мин; S1-2: 11/9 — брут на 51; I1-3: 8/2 — куб магмы на 46; план всё
  // время «BastionBarter → GetBlazeRods»). Неудача этапа — директор берёт стержни. ND_RODS_FIRST_FR=0 — прежнее.
  if (!searchOnly && dim() === 'the_nether' && process.env.ND_RODS_FIRST_FR !== '0' && fireResNow() >= 2 && rodsShort() > 0 && pearlsNow() >= 6 && known.fortress &&
    have('gold_ingot') + 9 * have('gold_block') < 8 && rodsFirstSkips < 3 && !died) {
    rodsFirstSkips++
    log(`бастион подождёт: огнестойкость ×${fireResNow()}, жемчуг ${pearlsNow()}/${eyesWant()}, стержней не хватает ${rodsShort()} — сперва ифриты под FR`)
    throw new Error('сперва стержни под огнестойкостью')
  }
  // Если золотая броня или золото на ботинки уже в рюкзаке (или >= 18 самородков — почти ботинки) — надеть/добрать до поиска бастиона.
  if (!goldOn() && have(/^golden_(helmet|chestplate|leggings|boots)$/)) await act('armor')
  if (!goldOn() && have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9) >= 4) await goldUp()
  if (!goldOn() && !searchOnly && dim() === 'the_nether' && !died) await ensureNearGoldBoots()
  const nearTradeBastion = nextBastion()
  const canTradeCarriedNear = !searchOnly && barterFlow.enabled() && pearlsNow() < eyesWant() &&
    !!nearTradeBastion && have('gold_ingot') + 9 * have('gold_block') >= tradeBatchMinimum(bState(nearTradeBastion)) &&
    (!state.pos || Math.hypot(nearTradeBastion.x - state.pos.x, nearTradeBastion.z - state.pos.z) < 96)
  if (!activeBastion() && !canTradeCarriedNear && bastionSearchWanted() && dim() === 'the_nether' && !died) {
    // W34 (w33-l25-ne-run slot-2: ~25m STRATEGY_INTERRUPTED цикл в FindBastions при уже найденной крепости на 0.3м):
    // если поиск бастиона на паузе после серии тактических срывов и крепость ждёт — сразу отдать ход графу (GetBlazeRods).
    if (searchOnly && gameClock.now() < bastionSearchPausedUntil && known.fortress && rodsWanted()) {
      throw new Error('поиск бастиона на паузе после тактических срывов — переключаюсь на крепость')
    }
    if (!have(/^(stone|iron|diamond|netherite)_pickaxe$/) || (sit.pickLeft ?? 0) < 45) {
      await craftNetherStonePick()
      await tryNetherPickRecovery()
    }
    await spares(260)
    await netherFillers()
    await ensureEmergencyNetherBlocks()
    const beforeBastSearchPos = state.pos ? { ...state.pos } : null
    const skipSites = deferredBastionPositions()
    const searchStarted = gameClock.now()
    const f: any = await callFortress({ mode: 'bastion', timeoutSeconds: 420, ...(skipSites.length ? { skipSites } : {}), ...(SCOUT_HIGH ? { high: true } : {}) }).catch(e => ({
      status: (e?.strategyInterrupted || e?.code === 'STRATEGY_INTERRUPTED' || e?.code === 'CANCELLED') ? 'interrupted' : undefined,
      code: e?.code || 'ERROR', error: e?.message || String(e), detail: {}
    }))
    const fd = { ...f.detail, seconds: f.detail?.seconds ?? Math.max(0, Math.round((gameClock.now() - searchStarted) / 1000)) }
    const tacShort = (f.status === 'interrupted' || f.code === 'TACTICAL') && (Number(fd.seconds) || 0) < 25
    const bastMoved = beforeBastSearchPos && state.pos ? Math.hypot(state.pos.x - beforeBastSearchPos.x, state.pos.y - beforeBastSearchPos.y, state.pos.z - beforeBastSearchPos.z) : 99
    const bastLedgeStuck = !(fd.found || fd.bastion) && bastMoved < 2 && /дороги нет ни прямо|пол забоя не заложить|для obsidian нужна кирка|нечем строить/i.test(String(fd.stopped || f.error || ''))
    if (bastLedgeStuck && !died && dim() === 'the_nether') {
      const escaped = await escapeNetherLedge('поиск бастиона')
      if (escaped && bastionLedgeRefunds < 2) bastionLedgeRefunds++
      else if (!tacShort) setBastionSearchRuns(bastionSearchRuns + 1)
    } else if (!tacShort) {
      setBastionSearchRuns(bastionSearchRuns + 1)
    }
    bastionTacStreak = tacShort && !(fd.found || fd.bastion) ? bastionTacStreak + 1 : 0
    if (fd.found || fd.bastion) bastionSearchPausedUntil = 0
    if (fd.found || fd.bastion || fd.fortress?.seen) await readMemory()
    if (/обошёл регионы/.test(fd.stopped || '')) setBastionSearchRuns(99)
    setBastionSearchSeconds(bastionSearchSeconds + Math.max(tacShort ? 10 : 30, Number(fd.seconds) || 0))
    log(`поиск бастиона: ${fd.found ? `найден ${JSON.stringify((fd.bastion && fd.bastion.nearest) || {})}` : 'не найден' + (fd.stopped || f.error ? ' — ' + (fd.stopped || f.error) : '')} (заход ${Math.min(bastionSearchRuns, 8)}, ${fd.seconds ?? '?'} с, бюджет ${Math.round(bastionSearchSeconds)}/${BASTION_SEARCH_S} с)`)
    // W34 (w33-l25-ne-run slot-2): серия >=3 коротких тактических/STRATEGY_INTERRUPTED подряд при найденной крепости
    // (или >=5 без крепости) — не крутить FindBastions 25 минут, а отдать управление графу (GetBlazeRods / пауза 3 мин).
    const tacLimit = known.fortress && rodsWanted() ? 3 : 5
    if (tacShort && bastionTacStreak >= tacLimit) {
      const streak = bastionTacStreak
      bastionTacStreak = 0
      bastionSearchPausedUntil = gameClock.now() + 180000
      log(`поиск бастиона: ${streak} тактических прерываний подряд — пауза 3 мин, передаю ход графу`)
      throw new Error(`поиск бастиона заблокирован тактикой (${streak}× подряд)`)
    }
    if (f.code === 'BASTION_SEARCH_SUPPLY' || /BASTION_SEARCH_SUPPLY/.test(String(f.error || ''))) {
      // W19-1: при нехватке расходной кирки во время поиска 2-го бастиона сразу пополнить инструменты (стебли → каменные кирки),
      // а не молча возвращаться в 12 пустых циклов ne_recover (w18-l2-bastion s3/s4).
      const supply = await replenishNetherSupply()
      if (!supply.ready) {
        setSupplyBlockedAt(gameClock.now())
        setSupplyBlockedState({ observed: netherFailureState('netherTools'), origin: state.pos && { ...state.pos } })
        log(`поиск бастиона: пополнение кирки отложено (${supply.reason || 'нет ресурса'})`)
      }
      return
    }
    if (!nextBastion()) return
  }
  if (searchOnly) return
  if (!goldOn() && have(/^golden_(helmet|chestplate|leggings|boots)$/)) await act('armor')
  // W64 (w63-l3 s2@51м): не тратить последние 4 доски на верстак ради 1 слитка из 11 самородков — goldUp только при >=4 слитках!
  if (!goldOn() && (have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9)) >= 4) await goldUp()
  if (!goldOn()) await netherGold()
  // Золотой брони нет — не отказ (правило гибкости; b0 14.10: бастион в 28 и 55 бл., «в бастион не иду» → домой, 90 мин без
  // добычи): навык bastion идёт только закрытым штреком до первого золота (сундук, блок), из него — броня, торг — после неё.
  if (!goldOn()) log('РИСК: золотой брони нет — в бастион закрытым штреком: первое золото (сундук, блок) — на броню, торг — после неё')
  // W32 (w31-l3-fullrun slot-1@14..25m: пошёл в бастион за 95 бл. с wheat×27, 0 хлеба и 0 блоков → голод 5, хп 2, NO_BLOCKS!):
  // переработать пшеницу в хлеб и добрать строительные блоки до захода в бастион.
  if (have('wheat') >= 3 && have(FOOD) < 4 && dim() === 'the_nether' && !died) {
    await ensureTable()
    const loaves = Math.floor(have('wheat') / 3)
    if (loaves > 0) { await craft('bread', loaves); await refresh() }
  }
  await netherFillers()
  for (let i = 0; i < 4 && !died && dim() === 'the_nether'; i++) {
    await craftNetherStonePick()
    await recoverGuard()
    if (died || dim() !== 'the_nether') return
    if ((state.health ?? 20) < 12) { if (have(FOOD)) await act('eat'); if ((state.health ?? 20) < 10) break }
    const b = nextBastion()
    if (!b) { log('все известные бастионы выработаны'); break }
    const bs = bState(b)
    // Нести слитки к ДАЛЁКОМУ бастиону в режиме бартера — потерять его золото (S1d s1d-AB-1 слот 22: 9 слитков, бастион 2 в 170 бл.,
    // barter 540 с «подход к защищённому бартеру не завершён» → «два бартера без слитка» → бастион отложен, к ифритам с 0 жемчуга).
    // Далёкий бастион — обычным заходом: копка и торг всего, включая принесённое.
    // ND_BASTION_HYP_FOCUS: золото верной гипотезы ещё в стенах — добрать до ~90 слитков, торг потом (поток ne 21.10, nbf47/48).
    const carriedGold = have('gold_ingot') + 9 * have('gold_block')
    // W27 (w26-l2-bastion slot-1: добыл 4 блока = 36 слитков, но кирки сломались (pickSwings=0) → carriedTrade=false
    // и ушёл в бесконечный replenishNetherSupply без бартера!): если кирки под дальнейшее золото нет,
    // обязательно выторговать уже добытые >=8 слитков (бартер кирки не требует!).
    const noPickForMoreGold = !have(/^(iron|diamond|netherite)_pickaxe$/) || (netherSupplyState().pickSwings || 0) < 15
    const carriedTrade = barterFlow.enabled() && pearlsNow() < eyesWant() && carriedGold >= tradeBatchMinimum(bs) &&
      (noPickForMoreGold || process.env.ND_BASTION_HYP_FOCUS === '0' || carriedGold >= 90 || !lastBastionGoldLeft || bastionIngotsTraded > 0 || bastionWantsSeek) &&
      (noPickForMoreGold || !state.pos || Math.hypot(b.x - state.pos.x, b.z - state.pos.z) <= 64)
    const price = bastionPriceChoice(b)
    if (price) log(price.line)
    if (price?.action === 'endermen') { await stageRun('pearls')(); return }
    // ND_BARTER_SEEK (по умолчанию вкл., =0 — выкл.): золото на руках — сперва к видимым пиглинам на открытом без брутов рядом (pearls mode=seek), как спидраннер
    // в золотой броне; защищённое место бастиона (яма/окно) — только если так не вышло ни слитка (nbs32-5974: 27 слитков, «ни ямы, ни окна»).
    // Золото в рюкзаке — сперва скрафтить и надеть золотые ботинки до открытого seek/бартера, иначе пиглины бьют с первого взгляда.
    if (carriedTrade && process.env.ND_BAST_GOLD_ON !== '0' && !goldOn()) await goldUp()
    if (carriedTrade && have('gold_ingot') < 8 && have('gold_block') > 0 && !died && dim() === 'the_nether') {
      await craft('gold_ingot', 9 * have('gold_block'))
      await refresh()
    }
    if (carriedTrade && goldOn() && process.env.ND_BARTER_SEEK !== '0') {
      bastionWantsSeek = false
      const beforeSeekPos = state.pos ? { ...state.pos } : null
      const beforeSeekHp = state.health ?? 20
      const sk = await act('pearls', { mode: 'seek', pearls: Math.max(0, eyesWant() - have('ender_eye')), timeoutSeconds: 300, avoid: { x: b.x, z: b.z, r: 20 } })
      await refresh()
      const sd = sk.detail || {}
      const spentNow = Number(sd.spent) || 0
      log(`${b.key}: торг на открытом — слитков ${spentNow}, жемчуг +${sd.pearls ?? 0} (${pearlsNow()}/${eyesWant()}); ${sd.stopped || sk.error || sk.status}`)
      await finishOpenTrade(sk, spentNow, beforeSeekHp, bs)
      if (died || dim() !== 'the_nether') return
      if (pearlsNow() >= eyesWant() || have('gold_ingot') + 9 * have('gold_block') < tradeBatchMinimum(bs)) break
      if (spentNow > 0) { bs.seekStuck = 0; continue }
      // W20-1: если seek прерван брутом/тактикой/таймаутом/зажимом в одной точке бастиона (w19-l2-bastion s1: 20 мин у брута
      // с 36 слитками!), эвакуироваться на 32 бл. прочь от бастиона (в сторону портала или по румбам), где нет брутов, и торговать там!
      const seekWhy = String(sd.stopped || sk.error || sk.status || '')
      const bruteOrStuck = !!sd.threat || /piglin_brute|брут|хоглин|вплотную|от врагов|не сдвинуться|пиглинов не нашёл|время вышло|TIMEOUT/i.test(seekWhy) || sk.code === 'TIMEOUT'
      const tacRepeat = (sk.status === 'interrupted' || sk.code === 'TACTICAL') && beforeSeekPos && state.pos &&
        Math.hypot(state.pos.x - beforeSeekPos.x, state.pos.z - beforeSeekPos.z) < 8
      if (tacRepeat) bs.seekStuck = (bs.seekStuck || 0) + 1
      if ((sk.status === 'interrupted' || sk.code === 'TACTICAL') && (bs.seekStuck || 0) < 2) continue
      if ((bruteOrStuck || (bs.seekStuck || 0) >= 2) && state.pos && have('gold_ingot') + 9 * have('gold_block') >= tradeBatchMinimum(bs) && !died) {
        bs.seekStuck = 0
        bs.seekEscapes = (bs.seekEscapes || 0) + 1
        // W45 + W59 (w58-l2-bastion s1@14..18м: в каньоне на y=51 периметр ±16 бл. дал 0 пиглинов, после чего упали в bastion mode=barter к бруту!):
        // на 1-й попытке при «пиглинов не нашёл» проверяем периметр ±16 бл., а со 2-й попытки уходим на 36 бл. наружу (к порталу / открытому Аду, где спаунятся пиглины)!
        const onlyNoPiglins = /пиглинов не нашёл/i.test(seekWhy) && !/piglin_brute|брут|хоглин|от врагов|не сдвинуться/i.test(seekWhy)
        const P = known.netherPortal
        let ux = state.pos.x - b.x, uz = state.pos.z - b.z
        let tx = state.pos.x, tz = state.pos.z
        if (onlyNoPiglins && bs.seekEscapes <= 1) {
          const perim = [[16, 0], [0, 16], [-16, 0], [0, -16]]
          const d = perim[(bs.seekEscapes - 1) % 4]
          tx = Math.round(b.x + d[0]); tz = Math.round(b.z + d[1])
        } else {
          const threat = sd.threat?.pos
          if (threat && Number.isFinite(threat.x) && Number.isFinite(threat.z) && Math.hypot(state.pos.x - threat.x, state.pos.z - threat.z) > 0) {
            ux = state.pos.x - threat.x; uz = state.pos.z - threat.z
          } else if (bs.seekEscapes <= 2 && P && Number.isFinite(P.x) && Number.isFinite(P.z)) {
            ux = P.x - state.pos.x; uz = P.z - state.pos.z
          } else if (bs.seekEscapes > 2) {
            const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]]
            const d = dirs[(bs.seekEscapes - 3) % 4]
            ux = d[0]; uz = d[1]
          }
          const L = Math.hypot(ux, uz) || 1
          const escDist = onlyNoPiglins ? 36 : 32
          tx = Math.round(state.pos.x + (ux / L) * escDist)
          tz = Math.round(state.pos.z + (uz / L) * escDist)
        }
        log(`${b.key}: seek заблокирован (${seekWhy.slice(0, 70)}) — эвакуируюсь на 32 бл. от бастиона/брута (попытка ${bs.seekEscapes} → ${tx},${tz}) и повторяю бартер`)
        // W51 + W53 (w50/w52-l2-bastion s1: sit.pickLeft считал iron_pickaxe=242 при 0 каменных кирок, а nether_tunnel шёл с ironOk:false и замуровывал 72 слитка в чернокамне!):
        const canTunnelEscape = (sit.pickLeft ?? 0) >= 25 && process.env.ND_NE_SEALED_APPROACH !== '0'
        const hasLowPickEscape = have(/^(stone|wooden|golden)_pickaxe$/) > 0
        // W56 (w55-l2-bastion s1: при seek «не сдвинуться» и последних 2 взмахах каменной кирки nether_tunnel замуровал бота в polished_blackstone_bricks!):
        const stuckSeekNoTunnel = /не сдвинуться/.test(seekWhy)
        if (!hasLowPickEscape) {
          await goToward({ x: tx, y: state.pos.y, z: tz }, 8, 1, null).catch(() => null)
        } else if (stuckSeekNoTunnel) {
          await goToward({ x: tx, y: state.pos.y, z: tz }, 8, 1, null).catch(() => null)
        } else {
          await goToward({ x: tx, y: state.pos.y, z: tz }, 8, 1, canTunnelEscape ? 16 : null).catch(() => null)
        }
        await refresh()
        if (died || dim() !== 'the_nether') return
        const retryHp = state.health ?? 20
        const sk2 = await act('pearls', { mode: 'seek', pearls: Math.max(0, eyesWant() - have('ender_eye')), timeoutSeconds: 240 })
        await refresh()
        const sd2 = sk2.detail || {}
        const spent2 = Number(sd2.spent) || 0
        log(`${b.key}: повтор торга после эвакуации — слитков ${spent2}, жемчуг +${sd2.pearls ?? 0} (${pearlsNow()}/${eyesWant()}); ${sd2.stopped || sk2.error || sk2.status}`)
        await finishOpenTrade(sk2, spent2, retryHp, bs)
        if (died || dim() !== 'the_nether') return
        if (pearlsNow() >= eyesWant() || have('gold_ingot') + 9 * have('gold_block') < tradeBatchMinimum(bs)) break
        if (spent2 > 0) continue
        // W59: после первой периметр-эвакуации (±16 бл.) с «пиглинов не нашёл» делаем 2-й заход с уходом на 36 бл. в открытый Ад до падения в bastion mode=barter!
        if (onlyNoPiglins && bs.seekEscapes === 1 && /пиглинов не нашёл/i.test(String(sd2.stopped || ''))) continue
      }
      if (process.env.ND_SEEK_AGAIN === '1' && /пиглинов не нашёл/.test(String(sd.stopped || ''))) continue
    }
    const bastionDist = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : 64
    // W26 + W66 (w65-l3 s3@77м: носил raw_iron×4 + iron_ingot×1 + coal×1 + cobblestone×49, но не переплавил в iron_pickaxe!):
    // если есть raw_iron + iron_ingot >= 3 и камень/печь + топливо — переплавить в Аду и сразу скрафтить iron_pickaxe.
    if (!have(/^(iron|diamond|netherite)_pickaxe$/) && have('iron_ingot') < 3 && (have('iron_ingot') + have('raw_iron')) >= 3 &&
        (have('furnace') > 0 || have('cobblestone') + have('blackstone') + have('cobbled_deepslate') >= 8) &&
        (have('coal') + have('charcoal') + have(/_planks$/) + have(/_(log|stem)$/) >= 1) && dim() === 'the_nether' && !died) {
      log(`бастион: плавлю raw_iron (${have('raw_iron')}) в Аду для iron_pickaxe`)
      await smeltAll('raw_iron', 'iron_ingot', { max: Math.max(1, 3 - have('iron_ingot')) }).catch(() => null)
      await refresh()
    }
    if (!have(/^(iron|diamond|netherite)_pickaxe$/) && (have('iron_ingot') >= 3 || have('diamond') >= 3) && dim() === 'the_nether' && !died) {
      await tryNetherPickRecovery({ wantIron: true })
    }
    if (!carriedTrade && !netherSupply.netherToolsReady(netherSupplyState(), { taskDistance: bastionDist }) && !chestApproachReady(b)) {
      const supply = await replenishNetherSupply()
      // W17B-2: при наличии железной/алмазной кирки с ≥15 взмахами (хватит на 15 золотых блоков = 135 слитков!)
      // или рядом с бастионом с каменной киркой ≥25 — не стопорить работу из-за отсутствия дерева (w17a-l2-bastion с4: 35 взмахов).
      const bastionPick = process.env.ND_BASTION_TOOLS_PRICE !== '0' &&
        ((have(/^(iron|diamond|netherite)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 15) ||
          (bastionDist <= 32 && have(/^stone_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 25))
      if (!supply.ready && bastionPick) log(`РИСК: инструменты не пополнены (${supply.reason}), взмахов ${sit.pickLeft} — на золото/сундуки бастиона хватит, иду`)
      else if (!supply.ready) { setSupplyBlockedAt(gameClock.now()); setSupplyBlockedState({ observed: netherFailureState('netherTools'), origin: state.pos && { ...state.pos } }); log(`копку и путь к бастиону откладываю до пополнения инструментов: ${supply.reason}`); return }
    }
    bs.runs++
    const nearAny = !!state.pos && (known.bastions || []).some(x => Math.hypot(x.x - state.pos.x, x.z - state.pos.z) < 80)
    // W63 (w62-l25 s1@15м): не сжигать последние 8 досок на 2 деревянные кирки, если уже есть >=2 каменных кирок и >=220 взмахов.
    if (!nearAny && process.env.ND_NE_ROUTE !== '1' && (have(/^stone_pickaxe$/) < 2 || (sit.pickLeft ?? 0) < 220)) await spares(600)
    const via0 = dim() === 'the_nether' && state.pos ? netherVia(state.pos, b) : []
    if (via0.length && state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 100) {
      const end = via0[via0.length - 1]
      const t = await act('nether_tunnel', { x: end[0], y: end[1], z: end[2], radius: 5, via: via0, budgetCheck: true, noBreachNear: { x: b.x, z: b.z, r: 48 }, timeoutSeconds: 2700 })
      await refresh()
      if (died || dim() !== 'the_nether') return
      const td = t.detail || {}
      const why = td.why || t.error || ''
      if (/кирок на дорогу не хватит/.test(why)) { log(`${b.key}: ${why} — сначала пополнить кирки`); break }
      log(`${b.key}: штрек по маршруту — ${td.ok ? 'дошёл' : 'не дошёл: ' + why} (точек ${td.viaDone ?? '?'}/${via0.length}, копок ${td.dug ?? '?'})`)
      if (!td.ok && state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 100) { log(`${b.key}: до бартера не дошёл — бастион остаётся нужен`); break }
    }
    // S1e + W28 (вслепую): бастион узнан глазами издалека (80–118 бл., w27-l3-fullrun s3/s4), золото не известно — сперва
    // подойти к нему закрытым штреком на 20 бл. С золотой бронёй — goToward (закрытый штрек с фоллбеком при ND_NE_SEALED_APPROACH=0),
    // без золотой брони — строго закрытый nether_tunnel (без пешего выхода к пиглинам/брутам, ревью 14.10). До 3 подходов.
    const canBlindApproach = goldOn() || process.env.ND_NE_SEALED_APPROACH !== '0'
    // W63 (w62-l3 s1@93м, w62-l25 s1): если 3/3 подхода сгорели на 0-сдвиге от тактики, но до бастиона ещё >48 бл. — 1 раз сбросить счётчик, чтобы не идти по открытой лаве к гасту.
    if (!(b.gold && b.gold.length) && canBlindApproach && state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 48 &&
        (bs.blindApproach || 0) >= 3 && (bs.blindResets || 0) < 1 && dim() === 'the_nether') {
      bs.blindResets = (bs.blindResets || 0) + 1
      bs.blindApproach = 0
      log(`${b.key}: до бастиона ещё ${Math.round(Math.hypot(b.x - state.pos.x, b.z - state.pos.z))} бл. — сбрасываю счётчик закрытых подходов (${bs.blindResets}/1)`)
    }
    if (!(b.gold && b.gold.length) && canBlindApproach && state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 28 && (bs.blindApproach || 0) < 3 && dim() === 'the_nether') {
      const distBefore = Math.hypot(b.x - state.pos.x, b.z - state.pos.z)
      const posBeforeBlind = { ...state.pos }
      let blindTac = false
      bs.blindApproach = (bs.blindApproach || 0) + 1
      log(`${b.key}: золото не известно, до него ${Math.round(distBefore)} бл. — сперва подхожу${goldOn() ? '' : ' закрытым штреком без золота'} (${bs.blindApproach}/3)`)
      if (goldOn()) {
        await goToward({ x: b.x, y: b.y ?? 64, z: b.z }, 20, 1, process.env.ND_NE_SEALED_APPROACH === '0' ? null : 16)
        await refresh()
        // W74 (w73-l3 s1@31..51м: 3× goToward к hoglin_stable (99,55,32) с открытого уступа y=65 вставал на «устье в пещеру»):
        // если goToward с золотой бронёй не приблизил к бастиону (>36 бл., сближение <6 бл.), спускаемся лестницей в толщу
        // ниже уровня проёмов пещеры и идём закрытым штреком на горизонте бастиона!
        const distAfterGold = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : 0
        if (!died && dim() === 'the_nether' && state.pos && distAfterGold > 36 && distBefore - distAfterGold < 6 &&
            have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 40) {
          const targetFloor = Math.max(44, (b.y ?? 58) - 4)
          if (state.pos.y > targetFloor + 2) {
            const dropDepth = Math.min(10, Math.max(6, Math.round(state.pos.y - targetFloor)))
            log(`${b.key}: подход встал на открытом уступе (до цели ${Math.round(distAfterGold)} бл., y=${Math.round(state.pos.y)}) — спускаюсь в толщу на ${dropDepth} бл.`)
            await descendBastionLedge(dropDepth, 60)
            await refresh()
          }
          if (!died && dim() === 'the_nether' && state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 28) {
            const tunY = Math.max(42, Math.min(Math.round(state.pos.y), b.y ?? 58))
            log(`${b.key}: иду подземным закрытым штреком к бастиону на y=${tunY}`)
            await act('nether_tunnel', { x: b.x, y: tunY, z: b.z, radius: 20, ironOk: false, timeoutSeconds: Math.min(240, Math.max(120, Math.round(distAfterGold * 2.5))) }).catch(() => null)
          }
        }
      } else {
        const nt: any = await act('nether_tunnel', { x: b.x, y: b.y ?? 64, z: b.z, radius: 20, ironOk: false, approachWall: true, timeoutSeconds: Math.min(300, Math.max(120, Math.round(distBefore * 2.5))) }).catch(() => null)
        if (nt?.status === 'interrupted') blindTac = true
        await refresh()
        // W35 (w34-l25-ne-run slot-1: hoglin_stable в 71 бл., nether_tunnel встал на шаге 1 «устье в пещеру» → «до бастиона не дошёл: 71 блоков»):
        // при обрыве закрытого штрека на проёме/открытом вдалеке (>36 бл.) — сделать касательный обход ниже на 6 бл. и повторить подход.
        const ntWhy = String(nt?.detail?.why || nt?.detail?.note || nt?.error || '')
        const distMid = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : 0
        // W43 (w42-l25-ne-run s2@39м): при «nether_portal в забое» у своего портала — шагнуть вбок на 4 бл. от рамки и повторить штрек.
        if (!died && dim() === 'the_nether' && state.pos && /nether_portal в забое/.test(ntWhy)) {
          const dx = b.x - state.pos.x, dz = b.z - state.pos.z, L = Math.hypot(dx, dz) || 1
          const sideX = Math.round(state.pos.x + (-dz / L) * 4), sideZ = Math.round(state.pos.z + (dx / L) * 4)
          log(`${b.key}: nether_portal в забое — обхожу рамку вбок на ${sideX},${Math.round(state.pos.y)},${sideZ}`)
          await act('goto', { x: sideX, y: Math.round(state.pos.y), z: sideZ, range: 2, timeoutSeconds: 20, descent: false }).catch(() => null)
          await refresh()
          if (!died && dim() === 'the_nether' && state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 28) {
            await act('nether_tunnel', { x: b.x, y: b.y ?? 64, z: b.z, radius: 20, ironOk: false, timeoutSeconds: 200 }).catch(() => null)
          }
        }
        if (!died && dim() === 'the_nether' && state.pos && (distMid > 36 && /устье в пещеру|на открытом/.test(ntWhy) || distMid > 36 && /piglin|hoglin|newly visible opening|проём/i.test(ntWhy))) {
          // W68 (w67-l3 s4@26м): при остановке штрека без золота на «piglin: stopped at a newly visible opening» сначала уходим
          // на 6 бл. ниже в толщу незерака (dig_down stairs), чтобы пройти ПОД открытым полом пиглинов к бастиону!
          if (!goldOn() && state.pos.y > 46) {
            const opening = /piglin|hoglin|newly visible opening/i.test(ntWhy) ? 'проём с пиглином/хоглином' : 'открытая пещера'
            log(`${b.key}: ${opening} без золота — спускаюсь лестницей в толщу перед обходом`)
            await descendBastionLedge(6, 45)
            await refresh()
          }
          if (!died && dim() === 'the_nether' && state.pos) {
            const dx = b.x - state.pos.x, dz = b.z - state.pos.z, L = Math.hypot(dx, dz) || 1
            const sign = (bs.blindApproach || 1) % 2 === 1 ? 1 : -1
            const detX = Math.round(state.pos.x + (-dz / L) * 20 * sign)
            const detZ = Math.round(state.pos.z + (dx / L) * 20 * sign)
            const detY = Math.max(42, Math.round(state.pos.y) - 6)
            log(`${b.key}: подход без золота упёрся (${ntWhy.slice(0, 60)}) — обхожу закрытым штреком на ${detX},${detY},${detZ}`)
            await act('nether_tunnel', { x: detX, y: detY, z: detZ, radius: 6, ironOk: false, timeoutSeconds: 150 }).catch(() => null)
            await refresh()
            if (!died && dim() === 'the_nether' && state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 28) {
              await act('nether_tunnel', { x: b.x, y: Math.min(detY, b.y ?? 58), z: b.z, radius: 20, ironOk: false, timeoutSeconds: 200 }).catch(() => null)
            }
          }
        }
      }
      await refresh()
      if (died || dim() !== 'the_nether') return
      const blindMoved = state.pos ? Math.hypot(state.pos.x - posBeforeBlind.x, state.pos.y - posBeforeBlind.y, state.pos.z - posBeforeBlind.z) : 0
      if ((blindTac || strategyInterrupted) && blindMoved < 4 && (bs.blindTacRefunds || 0) < 2) {
        bs.blindTacRefunds = (bs.blindTacRefunds || 0) + 1
        bs.blindApproach = Math.max(0, (bs.blindApproach || 1) - 1)
        log(`${b.key}: подход прерван тактикой без сдвига (${blindMoved.toFixed(1)} бл.) — попытку не сжигаю (возврат ${bs.blindTacRefunds}/2)`)
      }
    }
    // W62 (w61-l25-ne-run s4@18..37м: 6× подряд «до бастиона не дошёл: 51 блоков» с потолка (42,121,36) над бастионом (43,70,35)!):
    // если горизонтально уже у бастиона (<=28 бл.), но тело высоко над ним (Δy > 20) — сначала безопасный ступенчатый спуск dig_down.
    if (!carriedTrade && state.pos && dim() === 'the_nether' && !died &&
        Math.hypot(b.x - state.pos.x, b.z - state.pos.z) <= 28 &&
        state.pos.y - (b.y ?? 64) > 20 &&
        have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 30 &&
        (bs.ceilingDescends || 0) < 3) {
      bs.ceilingDescends = (bs.ceilingDescends || 0) + 1
      const dyAbove = Math.round(state.pos.y - (b.y ?? 64))
      const stepDepth = Math.min(24, Math.max(8, dyAbove - 10))
      const stairDirs = ['north', 'east', 'south', 'west']
      const dir = stairDirs[(bs.ceilingDescends - 1) % 4]
      log(`${b.key}: высоко над бастионом (y=${Math.round(state.pos.y)} против ${Math.round(b.y ?? 64)}, Δy=${dyAbove}) — спускаюсь лестницей на ${stepDepth} бл. (${dir}, ${bs.ceilingDescends}/3)`)
      await descendBastionLedge(stepDepth, 120, dir)
      await refresh()
      if (died || dim() !== 'the_nether') return
    }
    const far = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : 0
    const beforeApproach = state.pos ? { ...state.pos } : null
    const beforeApproachHp = state.health ?? 20
    const goldBefore = have('gold_ingot') + 9 * have('gold_block')
    const r = await act('bastion', { x: b.x, y: b.y, z: b.z, vantage: b.vantage, knownGold: b.gold, knownChests: b.chests, starts: b.starts,
      ...(carriedTrade ? { mode: 'barter' } : {}), timeoutSeconds: carriedTrade ? 540 : process.env.ND_GOLD_FAST_SAFE === '1' ? 720 : 1200 + Math.min(600, Math.round(far)), tripSeconds: far > 200 ? Math.min(480, Math.round(far / 1.3)) : 0, pearls: Math.max(0, eyesWant() - have('ender_eye')), fireRes: process.env.ND_BASTION_PRICE === '1' ? 0 : 3, ...(process.env.ND_SH_NETHER === '1' ? { obsidian: 10 } : {}), ...(EXIT_KIT ? { exit: false } : {}), sealed: !bs.openNext, ...(process.env.ND_SEALED_BREACH === '1' ? { breach: true } : {}), ...(process.env.ND_GOLD_FAST_SAFE === '1' ? { fastSafe: true } : {}) })
    const d = r.detail || {}
    if (/торг — на открытом \(seek\)/.test(String(d.stopped || ''))) bastionWantsSeek = true
    setLastBastionGoldLeft(Math.max(0, Number(d.knownGoldLeft ?? d.predLeft) || 0))
    // W129/s2: восемь разбитых блоков остались на полу. В граф идёт только
    // подтверждённая добыча, включая слитки, уже переданные в том же заходе.
    const dugGold = Number(d.goldBlocksDug) || 0
    const recoveredGold = Number.isFinite(d.bag?.gold_ingot) && Number.isFinite(d.bag?.gold_block)
      ? Math.max(0, d.bag.gold_ingot + 9 * d.bag.gold_block + (Number(d.ingotsTraded) || 0) - goldBefore)
      : 9 * dugGold
    const retainedBlocks = Math.min(dugGold, Math.floor(recoveredGold / 9))
    setBastionGoldDug(bastionGoldDug + retainedBlocks)
    if (retainedBlocks < dugGold) log(`${b.key}: подтверждено золотых блоков ${retainedBlocks}/${dugGold} с учётом обмена`)
    setBastionIngotsTraded(bastionIngotsTraded + (Number(d.ingotsTraded) || 0))
    if ((Number(d.ingotsTraded) || 0) > 0) { bs.tradedHere = true; setBarterZero(0) }
    if (d.supplyNeeded) await sense()
    if (strategyInterrupted || r.status === 'interrupted' || r.code === 'TACTICAL' || r.by?.type === 'tactical') {
      await defendInterruptedBastion(r, beforeApproachHp)
      // W35 (w34-l25-ne-run slot-2: 5× подряд «обзор бастиона прерван | TACTICAL» на крыше y=80 → 29 мин на одном месте):
      // после 4 прерываний подряд с 0 добычи — сдвинуться/спуститься закрытым штреком (y<=56) или отдать ход графу.
      if (typeof bs === 'object' && bs && !recoveredGold && (Number(d.ingotsTraded) || 0) === 0) {
        bs.tacStreak = (bs.tacStreak || 0) + 1
        // W49 (w48-l25-ne-run s3@34..60м: 3× срыва подряд на (-77,68,22) жгли 26 мин без перехода к FindFortress!):
        if (bs.tacStreak >= 3 && !known.fortress && typeof deferBastionMining === 'function' && typeof rodsWanted === 'function' && rodsWanted()) {
          bs.tacStreak = 0
          deferBastionMining(b)
          log(`${b.key}: 3 тактических срыва подряд без добычи — откладываю бастион и уступаю графу к крепости`)
          throw new Error('бастион прерывается тактикой — уступаю графу к крепости')
        }
        if (bs.tacStreak >= 4 && state.pos && dim() === 'the_nether' && !died) {
          bs.tacStreak = 0
          const dx = state.pos.x - b.x, dz = state.pos.z - b.z, L = Math.hypot(dx, dz) || 1
          const tx = Math.round(b.x + (dx / L) * 16 + (-dz / L) * 16)
          const tz = Math.round(b.z + (dz / L) * 16 + (dx / L) * 16)
          const ty = Math.min(Math.round(state.pos.y), 54)
          log(`${b.key}: 4 тактических срыва подряд без добычи — ухожу штреком на ${tx},${ty},${tz}`)
          await act('nether_tunnel', { x: tx, y: ty, z: tz, radius: 6, ironOk: false, timeoutSeconds: 120 }).catch(() => null)
          await refresh()
          if (typeof deferBastionMining === 'function') deferBastionMining(b)
          if (known.fortress && rodsWanted()) throw new Error('бастион прерывается тактикой — уступаю графу к крепости')
          return
        }
      } else if (typeof bs === 'object' && bs) {
        bs.tacStreak = 0
      }
      throw Object.assign(new Error('STRATEGY_INTERRUPTED: бастион прерван, исчерпание не подтверждено'), { strategyInterrupted: true })
    }
    if (typeof bs === 'object' && bs) bs.tacStreak = 0
    // W23 + W24: при supplyNeeded пополняем кирки без засчёта сухого захода ТОЛЬКО если есть чем скрафтить кирки
    // (доски/брёвна/палки) либо нет железной/алмазной кирки — иначе без дерева (KIT=cg) кампания уходила в supplyBlockedAt → 12 циклов ne_recover.
    if (d.supplyNeeded) {
      // W64 (w63-l3 s2@52м): если каменные кирки кончились у бастиона — сразу пробуем безопасный крафт stone_pickaxe на месте в Аду
      // (без ухода в ReturnHomeForSupply через открытый crimson_forest к хоглинам!). VM-safe (без continue).
      if (typeof craftNetherStonePick === 'function' && typeof have === 'function' && typeof dim === 'function' &&
          !have(/^(stone|wooden)_pickaxe$/) && !died && dim() === 'the_nether') {
        await sense()
        const madeLocalPick = await craftNetherStonePick()
        if (madeLocalPick && have(/^stone_pickaxe$/) > 0) {
          log(`${b.key}: пополнил каменные кирки на месте в Аду — продолжаю бастион без возврата домой`)
          throw Object.assign(new Error('STRATEGY_INTERRUPTED: пополнил каменные кирки в Аду — повторяю бастион'), { strategyInterrupted: true })
        }
      }
      const ns = netherSupplyState()
      const inv = (ns.inventory || {}) as Record<string, number>
      const canCraftNetherPick = Object.entries(inv).some(([k, n]) => (n || 0) >= 1 && (/_(log|stem|wood|hyphae)$/.test(k) || (/_planks$|^stick$/.test(k) && (n || 0) >= 2)))
      const hasGoldPickNow = Object.entries(inv).some(([k, n]) => (n || 0) > 0 && /^(iron|diamond|netherite)_pickaxe$/.test(k))
      // W43 (w42-l25-ne-run s2@24м): если бастиону не хватает каменных кирок, а крепость уже известна и нужны стержни —
      // сначала откладываем бастион и идём фармить стержни у крепости вместо 15-минутного рейса в OW!
      if (ns.pickSwings < 260 && !canCraftNetherPick && typeof known === 'object' && known?.fortress &&
          typeof rodsWanted === 'function' && rodsWanted() && typeof deferBastionMining === 'function') {
        log(`${b.key}: каменных кирок мало (${ns.pickSwings}/260), но крепость уже известна — откладываю бастион и иду за стержнями`)
        deferBastionMining(b)
        return
      }
      // W49 (w48-l25-ne-run s1@47..59м: 30 мин цикла BastionBarter↔ReturnHomeForSupply с 1 бревном и известной крепостью!):
      // если крепость уже известна, стержни нужны, а взмахов хватает на дорогу к крепости (>=60) — идём за стержнями вместо OW!
      if (ns.pickSwings < 260 && ns.pickSwings >= 60 && typeof known === 'object' && known?.fortress &&
          typeof rodsWanted === 'function' && rodsWanted() && typeof deferBastionMining === 'function') {
        log(`${b.key}: для бастиона мало кирок (${ns.pickSwings}/260), но для известной крепости хватит — откладываю бастион ради стержней`)
        deferBastionMining(b)
        return
      }
      if (ns.pickSwings < 260 && (canCraftNetherPick || !hasGoldPickNow)) {
        log(`${b.key}: ресурсный запас ${ns.pickSwings}/260 — пополнение и новый план; сухой заход не засчитываю`)
        throw Object.assign(new Error('STRATEGY_INTERRUPTED: ресурсный запас требует пополнения и перепланирования'), { strategyInterrupted: true })
      }
    }
    const approached = dim() === 'the_nether' && require('../../src/campaign/nether-progress')
      .bastionApproachProgress(beforeApproach, state.pos, b)
    if (carriedTrade) {
      setBastionDry(0); bs.dry = 0
      setBarterZero((Number(d.ingotsTraded) || 0) > 0 ? 0 : barterZero + 1)
      // W49 (w48-l2-bastion s1: уже выторговал 22 слитка и носит ещё 50 — не откладывать бастион после 2 отказов защищённой будки!):
      const keepTradingBigGold = bastionIngotsTraded > 0 && have('gold_ingot') + 9 * have('gold_block') >= 18 && barterZero < 4
      if (barterExhausted() && pearlsNow() < eyesWant() && !keepTradingBigGold) {
        if ((bs.miningDeferredUntil || 0) <= gameClock.now()) log(`${b.key}: два бартера подряд без единого слитка (${String(d.stopped || r.error || '').slice(0, 100)}) — бартер исчерпан, бастион отложен`)
        deferBastionMining(b)
      }
      if (pearlsNow() < eyesWant() && have('gold_ingot') + 9 * have('gold_block') >= tradeBatchMinimum(bs)) {
        setBarterRetryPending(true)
        bs.barterUntil = approached ? 0 : gameClock.now() + 60000
      }
      log(`${b.key}: бартер с сохранённым золотом — слитков ${d.ingotsTraded ?? 0}, жемчуг ${pearlsNow()}/${eyesWant()}; добыча другого бастиона отложена`)
      break
    }
    if (barterFlow.enabled() && barterFlow.retry(d, state.inventory || {})) {
      setBarterRetryPending(true); setBastionDry(0); bs.dry = 0
      // Подход продвинулся — то же место без минутной паузы (как у бартера с принесённым золотом выше).
      bs.barterUntil = approached ? 0 : gameClock.now() + 60000
      log(`${b.key}: золото сохранено, нужен другой этаж/торговцы — повтор без многоминутной паузы`)
      break
    }
    if (d.need && d.need.what === 'iron_pickaxe') {
      // W66 (w65-l3 s3@77м): перед отказом от бастиона проверить raw_iron в рюкзаке — переплавить и скрафтить iron_pickaxe прямо в Аду!
      if (!have(/^(iron|diamond|netherite)_pickaxe$/) && (have('iron_ingot') + have('raw_iron')) >= 3 &&
          (have('furnace') > 0 || have('cobblestone') + have('blackstone') + have('cobbled_deepslate') >= 8) &&
          (have('coal') + have('charcoal') + have(/_planks$/) + have(/_(log|stem)$/) >= 1) && dim() === 'the_nether' && !died) {
        if (have('iron_ingot') < 3) {
          log(`бастион: не хватило iron_pickaxe, но есть raw_iron×${have('raw_iron')} — плавлю и крафчу в Аду`)
          await smeltAll('raw_iron', 'iron_ingot', { max: Math.max(1, 3 - have('iron_ingot')) }).catch(() => null)
          await refresh()
        }
        if (have('iron_ingot') >= 3 && !died && dim() === 'the_nether') {
          await tryNetherPickRecovery({ wantIron: true })
          await refresh()
          if (have(/^(iron|diamond|netherite)_pickaxe$/) > 0) {
            log(`${b.key}: скрафтил iron_pickaxe из raw_iron в Аду — продолжаю бастион`)
            continue
          }
        }
      }
      // W73 (w72-l3 s1@35м, s2@70м): не вешать ironChestTried=true после первой неудачной попытки с 0 открытых сундуков
      // (например, упёрлись в «вскрою чужой воздух» или стёрли каменные кирки по пути к сундуку) — даём 2-ю попытку к сундукам.
      const openedIronChests = Array.isArray(d.chests) ? d.chests.filter((c: any) => c && !c.error && !c.stopped).length : 0
      if (openedIronChests === 0 && !d.notRecognized && typeof bs === 'object' && bs && (bs.ironChestZeroOpens || 0) < 1) {
        bs.ironChestZeroOpens = (bs.ironChestZeroOpens || 0) + 1
        log(`${b.key}: в бастионе ещё 0 открытых сундуков (попытка ${bs.ironChestZeroOpens}/2) — не закрываю сундуки бастиона, повторяю заход`)
        break
      }
      setIronChestTried(true)
      // W38 (w37-l25-ne-run slot-1: fortressSeen@7.1m, 60м жив hp20, но 53м не шёл за стержнями):
      // если крепость уже известна и стержни нужны — откладываем бастион на 5 мин, чтобы граф сразу забрал 7 стержней.
      if (known.fortress && rodsWanted()) {
        deferBastionMining(b)
        log('в сундуках бастиона железа на кирку не хватило — крепость уже известна, откладываю бастион ради стержней')
      } else {
        log('в сундуках бастиона железа на кирку не хватило — за железом наверх')
      }
      break
    }
    log(`${b.key}: золотых блоков ${d.goldBlocksDug ?? '?'}, слитков пиглинам ${d.ingotsTraded ?? '?'}, в рюкзаке ${JSON.stringify(d.bag || {})}${d.stopped ? ' — ' + d.stopped : ''}`)
    // Случайная добыча из сундука (например, магмовый крем) не компенсирует потерю всей жилы.
    const got = recoveredGold > 0 || d.ingotsTraded > 0 || (!dugGold && Array.isArray(d.chests) && d.chests.some(c => c && Object.values(c.took || {}).some((n : any) => n > 0)))
    if (got) bs.anyGain = true
    const prevBastionDry = bastionDry
    const prevBsDry = bs.dry || 0
    if (!got && !approached) { setBastionDry(bastionDry + 1); bs.dry++ } else { setBastionDry(0); bs.dry = 0; bs.miningDeferredUntil = 0 }
    // Заходы без золота и сделок, где «подход» — лишь шаги внутри бастиона: 3 подряд — отложить (S1d s1d-M-1).
    // W19-1: НЕ закрывать перспективный бастион с оставшимся золотом шаблона (d.predLeft > 0 / «золото по шаблону осталось»)
    // после 3 коротких отказов (w18-l2-bastion s1: 19 золотых блоков закрыты за 3 мин на «жидкость»/«пол хода ненадёжен»!).
    // Сначала обойти бастион с другой стороны (сдвиг по касательной на 16 бл.), и закрывать только после исчерпания подходов
    // (>= 6 сухих при предсказанном золоте, либо >= 3 после смены стороны при «не узнан»).
    const hasPredGold = /золото по шаблону осталось/.test(String(d.stopped || '')) || (Number(d.predLeft) || 0) > 0
    // W24 (w23-l2-bastion s1: ходы 1,2,4,5 активно копали штрек 22/7/16/15 блоков к 36 золотым, но bs.noGain всё равно дошёл
    // до 4 и вытащил бота из рабочего штрека на обрыв!): если заход реально прокопал штрек (dug >= 6) или сдвинулся >= 3 бл.
    // к предсказанному золоту — штрек НЕ застрял, bs.noGain сбрасывается и бот продолжает копать к золоту!
    const dugInTunnel = Number(d.sealed?.dug) || 0
    const movedInBastion = beforeApproach && state.pos
      ? Math.hypot(state.pos.x - beforeApproach.x, state.pos.y - beforeApproach.y, state.pos.z - beforeApproach.z)
      : 0
    const prevNoGain = bs.noGain || 0
    const prevTotalNoGain = bs.totalNoGain || 0
    // Движение по штреку имеет смысл до жилы. Если её уже сломали, результат определяет подбор.
    const tunnelProgress = got || (!dugGold && hasPredGold && (approached || dugInTunnel >= 6 || movedInBastion >= 3))
    bs.noGain = tunnelProgress ? 0 : (bs.noGain || 0) + 1
    bs.totalNoGain = got ? 0 : (bs.totalNoGain || 0) + (tunnelProgress ? 0 : 1)
    // W68 (w67-l3 s4@26м): реальное сближение издалека (>40 бл., +23 бл. к units score:17) вслепую — не засчитывать в bs.noGain.
    if (!got && approached && far > 40 && !(b.gold && b.gold.length) && /до бастиона не дошёл/.test(String(d.stopped || ''))) {
      bs.noGain = 0
      bs.totalNoGain = prevTotalNoGain
    }
    const barterLowStall = !got && dugInTunnel === 0 && /золота на торг мало|бартер встал/.test(String(d.stopped || ''))
    if (barterLowStall && tunnelProgress) { bs.noGain = prevNoGain + 1; bs.totalNoGain = prevTotalNoGain + 1 }
    // W50 (w49-l2-bastion s3@12м: 17 золота по шаблону и sw:139, но approached=false 3× → bastionDry=3 навсегда отключил bastion и выгнал из Ада!):
    if (!got && !approached && tunnelProgress && !barterLowStall) { setBastionDry(prevBastionDry); bs.dry = prevBsDry }
    // W44 (w43-l25-ne-run s4@37..60м: 7× подряд 0 золота при 1 остаточном слитке и копании штрека):
    // если 4+ захода подряд без золота/лута/сделок всё равно кончаются «золота на торг мало» или 6+ подряд без добычи —
    // засчитываем сухой заход, чтобы сработала смена грани или откладывание бастиона.
    bs.zeroGoldStreak = got ? 0 : (bs.zeroGoldStreak || 0) + 1
    if (!got && ((bs.zeroGoldStreak >= 4 && /золота на торг мало|бартер встал/.test(String(d.stopped || ''))) || bs.zeroGoldStreak >= 6)) {
      bs.noGain = Math.max(bs.noGain || 0, prevNoGain + 1)
      bs.totalNoGain = Math.max(bs.totalNoGain || 0, prevTotalNoGain + 1)
    }
    // W21 + W23 + W24 + W25: при заблокированной грани (0 прогресса 4× подряд с hasPredGold или 2× без, либо 2× «золото кончилось»
    // с 0 копок и <2 сдвига как в w24-l2-bastion slot-4) обходим бастион с другой грани.
    const emptyGoldDone = !got && /золото кончилось/.test(String(d.stopped || '')) && dugInTunnel === 0 && movedInBastion < 2
    const sideEvery = hasPredGold ? 4 : 2
    const effectiveSideEvery = emptyGoldDone ? 2 : sideEvery
    // W55 (w54-l2-bastion s2: 8 заходов = 650с простоял под лавовым водопадом mid_wall на (-3,69,99) с dug=0, moved<2,
    // и сразу после обхода на (5,72,104) за 59с поднялся до y=81!): при полном застое (0 копок и <2 сдвига) меняем грань на 2-м заходе!
    const stalledAtSpot = !got && dugInTunnel === 0 && movedInBastion < 2
    const sideTriggerAt = stalledAtSpot ? Math.min(effectiveSideEvery, 2) : effectiveSideEvery
    const minPickForSide = hasPredGold ? 100 : 120
    if (!got && !bs.anyGain && !(b.gold && b.gold.length) && bs.noGain >= sideTriggerAt && (bs.sidesTried || 0) < 2 &&
        (sit.pickLeft ?? 0) >= minPickForSide && state.pos && dim() === 'the_nether' && !died) {
      bs.sidesTried = (bs.sidesTried || 0) + 1
      bs.noGain = 0
      bs.totalNoGain = 0
      const dx = state.pos.x - b.x, dz = state.pos.z - b.z
      const len = Math.hypot(dx, dz) || 1
      const sign = bs.sidesTried % 2 === 1 ? 1 : -1
      // Касательный шаг вокруг бастиона на 16 бл. — зайти с другой грани стены / другого ракурса обзора.
      const tx = Math.round(b.x + (dx / len) * 18 + (-dz / len) * 16 * sign)
      const tz = Math.round(b.z + (dz / len) * 18 + (dx / len) * 16 * sign)
      // W26 (w25-l2-bastion slot-4@7.9m): обход грани бастиона — ТОЛЬКО закрытым штреком (nether_tunnel), БЕЗ пешего goto-фоллбека
      // из goToward прямо в piglin_brute после остановки штрека на «piglin_brute: stopped at a newly visible opening»!
      // W35 + W45 (w44-l2-bastion s3/s4 Treasure: на y=54..65 золото на y=33..45 не видно):
      // при обходе грани с крыши опускаемся в тело бастиона (y<=56), а на 2-й грани / в ядро Treasure — до y<=44..50.
      const sideY = Math.min(Math.round(state.pos.y), Math.max(48, Math.min(56, Math.round(b.y ?? 56))))
      const targetSideY = bs.sidesTried >= 2 ? Math.min(sideY, 44) : Math.min(sideY, 50)
      const sideStartPos = { ...state.pos }
      log(`${b.key}: ${sideEvery} сухих заходов с этой стороны (${String(d.stopped || '').slice(0, 60)}) — обхожу бастион закрытым штреком (${bs.sidesTried}/2 → ${tx},${targetSideY},${tz})`)
      const stNt: any = await act('nether_tunnel', { x: tx, y: targetSideY, z: tz, radius: 6, ironOk: false, timeoutSeconds: 150 }).catch(() => null)
      await refresh()
      const stNtWhy = String(stNt?.detail?.why || stNt?.detail?.note || '')
      const sideMoved = state.pos ? Math.hypot(state.pos.x - sideStartPos.x, state.pos.y - sideStartPos.y, state.pos.z - sideStartPos.z) : 0
      // W68 (w67-l3 s4@26м): если обходной штрек упёрся в проём с пиглином — уйти вниз на 6 бл. в толщу и повторить штрек!
      if (!died && dim() === 'the_nether' && state.pos && sideMoved < 2 && state.pos.y > 46 && /piglin|hoglin|newly visible opening|на открытом|устье в пещеру/i.test(stNtWhy)) {
        log(`${b.key}: обходной штрек упёрся в проём (${stNtWhy.slice(0, 50)}) — ухожу ниже лестницей и повторяю`)
        await descendBastionLedge(6, 45)
        await refresh()
        if (!died && dim() === 'the_nether') {
          await act('nether_tunnel', { x: tx, y: Math.min(targetSideY, Math.round((state.pos?.y ?? targetSideY) - 2)), z: tz, radius: 6, ironOk: false, timeoutSeconds: 150 }).catch(() => null)
          await refresh()
        }
      }
      if (!died && dim() === 'the_nether' && state.pos && Math.hypot(tx - state.pos.x, tz - state.pos.z) <= 7) {
        bs.reachedOtherSide = true
        bs.dry = 0
      }
      break
    }
    const closeThreshold = hasPredGold ? 6 : 3
    const emptyGoldSpent = emptyGoldDone && (bs.sidesTried || 0) >= 2 && bs.totalNoGain >= 2
    if ((bs.totalNoGain >= closeThreshold || emptyGoldSpent) && !bs.anyGain && !(b.gold && b.gold.length)) {
      if (!bs.reachedOtherSide && /не узнан/.test(String(d.stopped || ''))) {
        bs.sidesTried = 0
        bs.noGain = bs.totalNoGain = bs.dry = 0
        deferBastionMining(b)
        break
      }
      bs.spent = true
      bs.noGain = 0
      log(`${b.key}: ${bs.totalNoGain} заходов подряд без золота и сделок (сторон ${bs.sidesTried || 0}, вслепую) — закрываю и ищу другой бастион`)
      await act('remember', { kind: 'прогресс', place: `выработан: ${b.key}`, text: `Бастион вслепую: ${bs.totalNoGain} заходов без добычи — нужен другой бастион` }).catch(() => null)
      if (bastionSearchWanted() && dim() === 'the_nether' && !died) {
        if ((sit.pickLeft ?? 0) < 45) await tryNetherPickRecovery().catch(() => null)
        const skipSites = deferredBastionPositions()
        const f2: any = await callFortress({ mode: 'bastion', timeoutSeconds: 420, ...(skipSites.length ? { skipSites } : {}), ...(SCOUT_HIGH ? { high: true } : {}) }).catch(e => ({ code: e?.code || 'ERROR', error: e?.message || String(e), detail: {} }))
        const fd2 = f2.detail || {}
        const tacShort2 = (f2.status === 'interrupted' || f2.code === 'TACTICAL') && (Number(fd2.seconds) || 0) < 25
        if (!tacShort2) setBastionSearchRuns(bastionSearchRuns + 1)
        if (fd2.found || fd2.bastion || fd2.fortress?.seen) await readMemory()
        setBastionSearchSeconds(bastionSearchSeconds + Math.max(tacShort2 ? 10 : 30, Number(fd2.seconds) || 0))
        if (f2.code === 'BASTION_SEARCH_SUPPLY' || /BASTION_SEARCH_SUPPLY/.test(String(f2.error || ''))) {
          log(`${b.key}: поиск 2-го бастиона требует кирки (${f2.error || f2.code}) — пополняю инструменты`)
          await replenishNetherSupply().catch(() => null)
        }
      }
      break
    }
    // W25: не обнулять bs.noGain на 3-м заходе, если для hasPredGold ждём sideEvery=4 (иначе обход грани не запускался никогда!).
    const deferNoGainAt = hasPredGold && !emptyGoldDone && !bs.anyGain && !(b.gold && b.gold.length) && (bs.sidesTried || 0) < 2 && (sit.pickLeft ?? 0) >= minPickForSide ? sideEvery + 1 : 3
    if (bs.noGain >= deferNoGainAt && (bs.miningDeferredUntil || 0) <= gameClock.now()) { log(`${b.key}: ${bs.noGain} захода подряд без золота и сделок`); deferBastionMining(b); bs.noGain = 0; break }
    if (approached && !got) log(`${b.key}: приблизился к известному золоту/сундуку — сухой заход не засчитываю`)
    const mappedLeft = process.env.ND_GOLD_FAST_SAFE === '1' &&
      ((d.knownGoldLeft ?? d.predLeft ?? b.gold?.length ?? 0) > 0 || /золото по памяти осталось|пути.*нет|не дошёл|время вышло|заплатка/.test(d.stopped || ''))
    if (mappedLeft) {
      // Два сухих захода — отложить и без второго бастиона: дальше граф берёт стержни/эндерменов, а не крутит тот же бастион
      // (s1c-B-1 06.10: 4 захода по 4–10 мин с нулём золота, 27→57 мин; по std раунда 1 «пути нет»/«золото кончилось» — 85
      // вызовов, 362 мин).
      if (!got && !approached && bs.dry >= 2) {
        deferBastionMining(b)
      }
      log(`${b.key}: не выработан — осталось золото или путь не закончен`)
      break
    }
    // S1e: вслепую два сухих захода издалека (> 28 бл. до бастиона на старте захода) — не «выработан», а ближе и снова (до 3 подходов).
    if (!got && bs.dry >= 2 && far > 28 && !(b.gold && b.gold.length) && (bs.blindApproach || 0) < 3) {
      log(`${b.key}: два сухих захода с ${Math.round(far)} бл. — не выработан, подойду ближе`)
      bs.dry = 0
      break
    }
    // S1f: вслепую (золото бастиона не известно) закрытый штрек по шаблону ничего не дал (шаблон не попал: s1f-B0-2 сокровищница,
    // s1f-A2-3 мост — «не золото» по всем целям, 0 блоков ×2 → «выработан» на 5-й мин; S1e M4/M5 — то же в 9 из 21) — прежде чем
    // бросить бастион, один заход открытым обзором, как игрок в золотой броне: видимое золото и сундуки с точек обзора. Риск обзора
    // меньше потери единственного источника жемчуга. По умолчанию ВЫКЛ. (ND_BASTION_OPEN=1 — вкл.): нативно 3 открытых захода (s1f-FA-1,
    // G1-2, D1-1) — 2 смерти (брут; лава у y 25), 0 золота в рюкзак — цена риска выше выгоды.
    if (!got && far <= 48 && !/не дош/.test(String(d.stopped || '')) && !(b.gold && b.gold.length) && !bs.openTried && !bs.openNext && process.env.ND_BASTION_OPEN === '1' && dim() === 'the_nether' && !died) {
      bs.openNext = true
      log(`${b.key}: закрытый штрек по шаблону ничего не дал — следующий заход открытым обзором (видимое золото, сундуки)`)
      bs.dry = 0
      continue
    }
    if (bs.openNext) { bs.openNext = false; bs.openTried = true }
    const unfinished = /не узнан|не дош|пути.*нет|время вышло|заход кончился|не закрылась|закладка/.test(d.stopped || '') || (d.predLeft || 0) > 0 || (d.goldSeenLeft || 0) > 0
    if (unfinished) {
      // W17B-2 + W19-1: если вслепую бастион «не узнан» с 0 добычи — сперва попробовать другой ракурс (sidesTried >= 1),
      // и закрывать только после смены грани (>= 2 сухих после обхода), чтобы не бросать treasure/hoglin_stable с одной глухой стенки.
      if (/не узнан/.test(String(d.stopped || '')) && !got && !(b.gold && b.gold.length) && bs.reachedOtherSide && (bs.dry >= 2 || bs.totalNoGain >= 3)) {
        bs.spent = true
        log(`${b.key}: не узнан после обхода сторон (0 добычи) — закрываю и ищу другой бастион`)
        await act('remember', { kind: 'прогресс', place: `выработан: ${b.key}`, text: 'Бастион не узнан (0 золота/сундуков) — нужен другой бастион' }).catch(() => null)
        if (bastionSearchWanted() && dim() === 'the_nether' && !died) {
          if ((sit.pickLeft ?? 0) < 45) await tryNetherPickRecovery().catch(() => null)
          const skipSites = deferredBastionPositions()
          const f2: any = await callFortress({ mode: 'bastion', timeoutSeconds: 420, ...(skipSites.length ? { skipSites } : {}), ...(SCOUT_HIGH ? { high: true } : {}) }).catch(e => ({ code: e?.code || 'ERROR', error: e?.message || String(e), detail: {} }))
          const fd2 = f2.detail || {}
          const tacShort2 = (f2.status === 'interrupted' || f2.code === 'TACTICAL') && (Number(fd2.seconds) || 0) < 25
          if (!tacShort2) setBastionSearchRuns(bastionSearchRuns + 1)
          if (fd2.found || fd2.bastion || fd2.fortress?.seen) await readMemory()
          setBastionSearchSeconds(bastionSearchSeconds + Math.max(tacShort2 ? 10 : 30, Number(fd2.seconds) || 0))
          if (f2.code === 'BASTION_SEARCH_SUPPLY' || /BASTION_SEARCH_SUPPLY/.test(String(f2.error || ''))) {
            log(`${b.key}: поиск 2-го бастиона требует кирки (${f2.error || f2.code}) — пополняю инструменты`)
            await replenishNetherSupply().catch(() => null)
          }
        }
        break
      }
      // W31 (w30-l25-ne-run s4@8m): при реальном продвижении штрека к предсказанному золоту не откладывать бастион
      // на первом же сухом заходе (иначе граф уводит в HuntEndermen/explore за 100 бл. и стирает iron_pickaxe).
      if (!(tunnelProgress && hasPredGold && !barterLowStall)) deferBastionMining(b)
      break
    }
    if (got && /золото кончилось/.test(d.stopped || '')) {
      if (!b.gold?.length && !d.goldBlocksDug && !d.ingotsTraded) {
        log(`${b.key}: сундук обыскан, залежь золота пока не найдена — продолжаю обзор`)
        break
      }
      bs.spent = true
      log(`${b.key} выработан`)
      await act('remember', { kind: 'прогресс', place: `выработан: ${b.key}`, text: 'Бартер завершён: золото выработано или два сухих захода подряд' })
    }
    if (!got && !bs.spent) break
    if (!(pearlsNow() < eyesWant() || fireResNow() < 1 || obsShort())) break
    await refresh()
  }
})
defStage('nether', () => !!known.portal && rodsWanted() && !blazeFrPaused(), async (searchOnly = false) => {
  if (bastionPearlsPending()) {
    log(`к крепости пока не иду: жемчуга ${pearlsNow()}/${eyesWant()}, сперва бартер имеющегося золота и известные бастионы`)
    return
  }
  if (dim() !== 'the_nether') {
    await refresh()
    if (!goldOn() && have('gold_ingot') >= 4) await wearGold()
    await ensureOwIronPickaxeForBastion()
    if (known.portal && state.pos && Math.hypot(known.portal.x - state.pos.x, known.portal.z - state.pos.z) > 48) {
      for (let k = 0; k < 4 && !died; k++) {
        await nightGuard()
        if (await goToward(known.portal, 6)) break
      }
    }
    if (!lighter()) await ensureFlint()
    await baseDeposit()
    await sticksReserve()
    if (shieldLow() && !have('shield') && have('iron_ingot')) {
      if (have(/_planks$/) < 6) { const p = planksFor(); if (p) await craft(p, 8) }
      await craft('shield')
      log(`запасной щит: ${have('shield') ? 'есть' : 'не вышел'}`)
    }
    await act('kit', { for: 'nether' })
    if (have(/_bed$/) && !spawnAtPortal()) await act('sleep', { mode: 'spawn', why: 'у портала в Ад' })
    const e = await enterNether()
    // W48 (w47-l25-ne-run s3: 1137× мгновенный спин «защита от пинг-понга портала»!): короткая пауза перед повтором, чтобы не крутить 1137 ходов.
    if (!(e.detail && e.detail.went)) {
      if (dim() === 'overworld' && !died) await act('wait', { seconds: 5 }).catch(() => null)
      throw new Error('в Ад не прошёл')
    }
  }
  // W63 (w62-l3-fullrun s3@114..123м: пошёл в fortress mode=spawner с 0 еды, без золотой брони и hp6 → 3× прервано пиглином у портала → DIED):
  // Если есть золото на ботинки — надеть сразу. При малом здоровье сначала восстановиться.
  if (!goldOn() && dim() === 'the_nether' && !died && (have('gold_ingot') + Math.floor(have('gold_nugget') / 9)) >= 4) {
    await goldUp()
    await refresh()
  }
  if (have(FOOD) === 0 && (state.health ?? 20) < 12 && dim() === 'the_nether' && !died) {
    log(`крепость: 0 готовой еды и хп ${Math.round(state.health ?? 0)} — восстановление перед подходом`)
    await rest()
    await refresh()
    if (died || strategyInterrupted || dim() !== 'the_nether' || (state.health ?? 20) < 12) return
  }
  let zeroMoveFortress = 0
  for (let i = 0; i < 6 && !known.fortress; i++) {
    await recoverGuard()
    if (died || dim() !== 'the_nether') return
    if (!goldOn() && dim() === 'the_nether' && !died) await ensureNearGoldBoots()
    // W78 (w77-l3 s4@116м): при 0 расходных каменных кирок (или <45 взмахов) с 1-взмаховой iron_pickaxe —
    // сначала пробуем локально докрафтить каменную кирку до callFortress (как в FindBastions), а не роняем FindFortress за 0.3с!
    if (!have(/^(stone|wooden)_pickaxe$/) || (sit.pickLeft ?? 0) < 45) {
      await craftNetherStonePick()
    }
    if (!have(/^(stone|iron|diamond|netherite)_pickaxe$/)) {
      const recoverFailNear = !!pickRecoverFailPos && !!state.pos &&
        gameClock.now() - pickRecoverFailAt < 300000 &&
        Math.hypot(state.pos.x - pickRecoverFailPos.x, state.pos.z - pickRecoverFailPos.z) < 32
      if (!recoverFailNear) {
        await tryNetherPickRecovery()
        await refresh()
        if (!have(/^(stone|iron|diamond|netherite)_pickaxe$/)) {
          pickRecoverFailAt = gameClock.now()
          pickRecoverFailPos = state.pos ? { ...state.pos } : null
        }
      }
    }
    await spares(260)
    await netherFillers()
    await ensureEmergencyNetherBlocks()
    const beforeFortPos = state.pos ? { ...state.pos } : null
    const f = await callFortress({ timeoutSeconds: 300, ...(SCOUT_HIGH ? { high: true } : {}) })
    if (f.detail && f.detail.found) { known.fortress = f.detail.fortress || true; break }
    // W125/s17: act('fortress') требует минимум 20 с. Если ещё один поиск уже не помещается,
    // отдаём графу пройденный участок до сортировки рюкзака и крафта запасной кирки.
    if (routeDeadline && routeDeadline - gameClock.now() < 20000) return
    if (f.code === 'BASTION_SEARCH_SUPPLY' || /BASTION_SEARCH_SUPPLY/.test(String(f.error || ''))) {
      if (await craftNetherStonePick()) continue
      break
    }
    // W30 + W47 (w46-l25-ne-run s3@54..60м: 6× подряд «2 раз без шага с этой клетки — не копаю» за 45с на (-10,44,45)!):
    // учитываем не только мгновенный возврат <= 2с, но и реальный нулевой сдвиг тела (< 2 бл.) с отказом закрытого штрека!
    const fStop = String(f.detail?.stopped || f.error || '')
    const ringsExhausted = !!(f.detail?.search?.exhausted) || /обошёл регионы в (трёх|четырёх) кольцах/.test(fStop)
    const fortMoved = beforeFortPos && state.pos ? Math.hypot(state.pos.x - beforeFortPos.x, state.pos.y - beforeFortPos.y, state.pos.z - beforeFortPos.z) : 99
    const stuckBoreLoop = !f.detail?.found && fortMoved < 2 && /2 раз без шага с этой клетки|дороги нет ни прямо/i.test(fStop)
    const instantEmpty = !f.detail?.found && (Number(f.detail?.seconds) || 0) <= 2 && (Number(f.detail?.walked) || 0) < 2
    zeroMoveFortress = (instantEmpty || stuckBoreLoop) ? zeroMoveFortress + 1 : 0
    if (ringsExhausted || zeroMoveFortress >= 2) {
      const nowMs = gameClock.now()
      if (nowMs - fortressExhaustResetAt >= 300000 && !died && dim() === 'the_nether') {
        fortressExhaustResetAt = nowMs
        const dir = FORTRESS_BREAK_DIRS[fortressBreakDir++ % FORTRESS_BREAK_DIRS.length]
        log(`поиск крепости встал (${fStop.slice(0, 80)}) — выхожу из кармана (${dir}) и сбрасываю обход`)
        if (state.pos && state.pos.y < 54) {
          await act('dig_up', { blocks: 10, timeoutSeconds: 45 }).catch(() => null)
          await refresh()
        }
        await ensureEmergencyNetherBlocks()
        await act('tunnel', { direction: dir, length: 12, torchEvery: 0, timeoutSeconds: 45 }).catch(() => null)
        await refresh()
        if (beforeFortPos && state.pos && Math.hypot(state.pos.x - beforeFortPos.x, state.pos.y - beforeFortPos.y, state.pos.z - beforeFortPos.z) < 2) {
          await escapeNetherLedge('поиск крепости')
        }
        await act('fortress', { mode: 'forget' }).catch(() => null)
        await refresh()
        break
      }
      throw new Error(`крепость: поиск исчерпан на месте (${fStop.slice(0, 80) || 'нет продвижения'}) — пауза до смены обстановки`)
    }
  }
  if (searchOnly) return
  for (let i = 0; i < 3 && rodsWanted() && known.fortress; i++) {
    await recoverGuard()
    if (died || dim() !== 'the_nether') return
    // W12-1b: перед обходом крепости (mode=spawner) при >= 18 самородков (слот 3: 25/36) добрать 1–2 руды и надеть золотые ботинки,
    // чтобы пиглины у крепости были нейтральны и не рвали подход к спавнеру.
    if (!goldOn() && dim() === 'the_nether' && !died) await ensureNearGoldBoots()
    // Без огнестойкости — не жёсткий запрет и не принудительный уход домой (AGENTS.md: гибкость вместо жёстких правил):
    // бой ведётся из укрытия, щитом, уклонением и ямой отдыха; возврат — только при критическом хп без еды или по цене графа.
    if (fireResNow() === 0 && !state.fireResistance) {
      log(`бой у спавнера без огнестойкости (стержней ${have('blaze_rod')}, хп ${Math.round(state.health ?? 0)}) — укрытие, щит, уклонение`)
    }
    if (!have(/^(stone|iron|diamond|netherite)_pickaxe$/)) await spares(200)
    if (!fightReady()) {
      log(`бой у спавнера: не хватает ${fightLack()} — сохраняю добытые стержни`)
      return
    }
    if (!(await fedForBlazes())) { log('сытость не восстановилась — путь к спавнеру не начинаю'); return }
    {
      const sw = netherSupplyState().pickSwings || 0
      const P = known.netherPortal
      const fortFar = known.fortress && known.fortress.x != null && state.pos ? Math.hypot(known.fortress.x - state.pos.x, known.fortress.z - state.pos.z) : 64
      const homeFar = P && known.fortress && known.fortress.x != null ? Math.hypot(known.fortress.x - P.x, known.fortress.z - P.z) : fortFar
      const spSeen = memorySnapshot?.places?.['спавнер блейзов']
      const spDist = spSeen && state.pos ? Math.hypot(spSeen.x - state.pos.x, spSeen.z - state.pos.z) : Infinity
      const taskDistance = spDist <= 48 ? 20 : fortFar + homeFar
      if (!netherSupply.netherToolsReady(netherSupplyState(), { taskDistance })) {
        const swNeed = process.env.ND_BLZ_TOOLS_NEAR !== '0'
          ? (spDist <= 48 ? 30 : Math.min(260, Math.round(20 + 0.5 * (fortFar + homeFar))))
          : Math.min(260, Math.round(40 + fortFar + homeFar))
        if (process.env.ND_BLZ_TOOLS_PRICE !== '0' && sw >= swNeed) log(`инструменты Ада: ${sw} взмахов при цене пути ${swNeed} (к крепости ${Math.round(fortFar)} + домой ${Math.round(homeFar)}) — к спавнеру без пополнения`)
        else {
          const supply = await replenishNetherSupply()
          // W33 (w32-l25-ne-run slot-1@55..59m: крепость найдена на 6.2м, hp20, меч+еда+446 блоков, но 0 кирок →
          // бесконечный цикл GetBlazeRods↔pearls↔mine crimson_stem FAILED!): при известной крепости и готовом бое (fightReady)
          // не бросать фарм стержней из-за отсутствия кирки — идти к спавнеру поверху с мечом и блоками (AGENTS.md: гибкость).
          if (!supply.ready) {
            if (known.fortress && fightReady() && (state.health ?? 20) >= 12) {
              log(`путь к спавнеру: кирок мало (${sw}), пополнение не вышло (${supply.reason}) — иду к известной крепости с мечом и блоками`)
            } else {
              log(`путь к спавнеру отложен: ${supply.reason}`)
              return
            }
          }
        }
      }
    }
    // W69 (w68-l3 s4@109м): не ставить верстак прямо у входа крепости перед визер-скелетом ради 4-й каменной кирки, когда уже >=2 кирок!
    if ((have(/^(stone|iron|diamond|netherite)_pickaxe$/) < 2 || (sit.pickLeft ?? 0) < 80) && (sit.foes ?? 0) === 0) await spares(200)
    await netherFillers()
    const spFar = known.fortress && known.fortress.x != null && state.pos ? Math.hypot(known.fortress.x - state.pos.x, known.fortress.z - state.pos.z) : 0
    if (!have('bow') && have('string') >= 3) { await sticks(3); await craft('bow'); await refresh() }
    // Уже у спавнера (в яме у помоста или в 8 бл. на его уровне) — подход не нужен: fortress уводил из ямы под ифритов.
    const spHere = memorySnapshot?.places?.['спавнер блейзов']
    // В 40 бл. от спавнера подход ведёт сам blaze (ход по сетке под защитой навыка, с огнестойкостью и отбоем), а не fortress:
    // последний отрезок fortress рвала тактика, тело доходило с 6–10 хп (s1-LC-1/LD-1 06.10, крепость в 2–24 бл. от входа).
    const atSpawner = !!(spHere && state.pos && Math.hypot(spHere.x - state.pos.x, spHere.z - state.pos.z) <= 40 && Math.abs(spHere.y - state.pos.y) <= 24)
    // Спавнер известен (карта копии), а до него > 40 бл. — сперва ходом по сетке до 36 бл., дальше — blaze (см. выше).
    if (!atSpawner && spHere && state.pos && process.env.ND_NE_ROUTE === '1' && Math.hypot(spHere.x - state.pos.x, spHere.z - state.pos.z) > 40) {
      // Огнестойкость — бою у спавнера: ход не пьёт зелья (frKeep 3, как fortress), s1-LE-3 06.10 — 2 зелья ушли на ход, на бой одно.
      await goToward({ x: spHere.x, y: spHere.y, z: spHere.z }, 36, 3)
      await refresh()
      if (died || dim() !== 'the_nether') return
      if (state.pos && Math.hypot(spHere.x - state.pos.x, spHere.z - state.pos.z) <= 40) { i--; continue }
    }
    const needsView = process.env.ND_FORTRESS_FRONTIER !== '0' && netherSearchFailure && netherSearchFailure.observed === netherRetryState(netherSearchFailure.origin)
    if (!atSpawner && needsView && netherSearchFailure.exhausted) throw new Error('крепость: видимые выходы исчерпаны, нужен новый путь или обзор')
    // W47 (w46-l25-ne-run s1@13.5м: 2× fortress mode=advance → TACTICAL при hp 14→10 → сгорел в огне!):
    // не начинать открытый advance по крепости при низком хп (< 14) — сначала укрыться и отлечиться.
    if (!atSpawner && needsView && (state.health ?? 20) < 14) {
      log(`крепость advance отложен: хп ${Math.round(state.health ?? 0)} < 14 — сначала отлечиться`)
      return
    }
    // Ифриты уже видны рядом (2+ в 20 бл. или один в 12) — бой отсюда сразу, без обхода крепости под их шарами.
    if (process.env.ND_BLZ_SEEN_FIGHT !== '0' && !atSpawner && !needsView) await sense()
    const seenBz = process.env.ND_BLZ_SEEN_FIGHT !== '0' && !atSpawner && !needsView ? (sit.fight?.order || []).filter(o => o && o.name === 'blaze' && o.dist <= 20) : []
    const seenNearest = seenBz.length ? Math.round(Math.min(...seenBz.map(o => o.dist))) : 99
    // W46 (w45-l25-ne-run s3@39м: 4× TACTICAL на мосту (39,66,66) при видимом ифрите в 13..20 бл.):
    // если уже видим ифрита в <= 20 бл. и есть FR или >= 2 еды, сразу вступаем в бой, не рвясь в fortress mode=spawner под огнём.
    const seenBlazeFight = seenBz.length >= 2 || seenNearest <= 12 || (seenBz.length >= 1 && seenNearest <= 20 && (fireResReady() || have(FOOD) >= 2))
    // W73 (w72-l3 s2@74м: 100+ спинов «ифриты рядом → к спавнеру не дошёл: » при 0 еды в рюкзаке и hp20/food20):
    // согласуем seenBlazeFight с blazesNear: при hp>=16 && food>=16 (полное хп и реген) бьёмся из коробки (AGENTS.md гибкость),
    // а при низком хп/сытости без еды и FR не подменяем callFortress фальшивым s без ближнего боя!
    const seenBlazeCanFight = fireResReady() || have(FOOD) >= 2 || ((state.health ?? 20) >= 16 && (state.food ?? 20) >= 16)
    const seenBlazeEngage = seenBlazeFight && seenBlazeCanFight && !isolatedRangedBlaze(state.fireResistance, seenBz.length, seenNearest)
    const s = atSpawner ? { detail: { approachByBlaze: true, spawner: { x: spHere.x, y: spHere.y, z: spHere.z }, dist: Math.round(Math.hypot(spHere.x - state.pos.x, spHere.y - state.pos.y, spHere.z - state.pos.z)) } } as any
      : seenBlazeEngage ? { detail: { blazes: { seen: seenBz.length, nearest: seenNearest }, stopped: 'ифриты видны рядом' }, stopped: 'ифриты видны рядом' } as any
      : await callFortress(needsView ? { mode: 'advance', timeoutSeconds: 90 }
        : { mode: 'spawner', timeoutSeconds: Math.min(600, 300 + Math.round(spFar / 2)), ...(process.env.ND_SPAWNER_TUNNEL === '1' ? { tunnel: true } : {}) })
    // W25 (w24-l3-fullrun slot-3@80m): если known.fortress устарел, а демон отвечает «крепости в памяти нет» —
    // сбросить known.fortress и сразу запустить поиск крепости (fortress без mode), иначе кампания застревает в 12 циклах ne_recover!
    const spErr = String((s.detail && s.detail.stopped) || s.error || (s.detail && s.detail.why) || '')
    if (!atSpawner && !needsView && /крепости в памяти нет/.test(spErr)) {
      log('память крепости пуста (fortress mode=spawner) — сбрасываю known.fortress и ищу крепость заново')
      known.fortress = null
      setNetherSearchFailure(null)
      const f = await callFortress({ timeoutSeconds: 300, ...(SCOUT_HIGH ? { high: true } : {}) })
      await refresh(); await readMemory()
      if (f.detail && f.detail.found) { known.fortress = f.detail.fortress || true; i--; continue }
      break
    }
    if (died || dim() !== 'the_nether') return
    // advance тоже вызывает tour: спавнер попадает в память, а видимые ифриты — только в этот ответ.
    if (!atSpawner && needsView) await readMemory()
    // Не «дошёл», но спавнер в 24 бл. (ифриты уже бьют: s1-post01b 06.10 — 15 бл. над спавнером, подход рвала тактика,
    // кампания шла домой и умерла) — бой отсюда: blaze сам ищет точку боя и стреляет из лука.
    const spAt = (s.detail && s.detail.spawner) || memorySnapshot?.places?.['спавнер блейзов'] || null
    const spNear = !!(spAt && state.pos && Math.hypot(spAt.x - state.pos.x, spAt.z - state.pos.z) <= 24 && Math.abs(spAt.y - state.pos.y) <= 24)
    // S1f (вслепую): спавнер не увиден, но обход крепости видел ифритов рядом (≤ 24 бл.) — бой с ними отсюда: ифриты держатся у спавнера,
    // навык blaze бьёт видимых и сам ищет спавнер (s1f-A2-3: тело под тронным залом, ифриты били — смерть без боя на 19-й мин).
    // ND_BLAZE_SEEN=0 — прежнее (только у спавнера).
    // ND_BLZ_FR_BUDGET: последнее зелье FR — бою у трона: 1–2 дальних бродячих ифрита без спавнера — не бой отсюда (di-s19-2: «ифриты
    // видны (1, в 22 бл.)» у портала — зелье выпито, иссушитель и шары, смерть), а дальше к спавнеру; ближний (≤ 16) или 2+ — бой (nA11-s17-1:
    // ифриты в 12–16 бл. били с трона, а бой не начинался — 5 мин под шарами).
    const bzSeen = s.detail?.blazes
    const budget = process.env.ND_BLZ_FR_BUDGET === '1' && fireResNow() <= 1 && !state.fireResistance
    // W35 + W36 (w34-l3-fullrun slot-2@102m; w35-l25-ne-run slot-4): без найденного спавнера вступать в бой
    // с бродячими ифритами только при наличии FR или >=2 еды; при >=4 еды расширяем дистанцию до 32 бл., чтобы не уходить с 0 стержней.
    // Если еда кончилась в пути, применяем к ближней группе тот же вариант боя из коробки,
    // что и перед обходом. Хп и сытость берём после хода.
    const closeGroup = bzSeen?.nearest <= 12 || (bzSeen?.seen >= 2 && bzSeen.nearest <= 20)
    const strayFoodOrFr = fireResReady() || have(FOOD) >= 2 || (closeGroup && (state.health ?? 20) >= 16 && (state.food ?? 20) >= 16)
    const strayMaxDist = fireResReady() || have(FOOD) >= 4 ? 32 : 24
    const blazesNear = process.env.ND_BLAZE_SEEN !== '0' && (strayFoodOrFr || seenBlazeEngage) && !!(bzSeen && bzSeen.seen > 0 && bzSeen.nearest <= strayMaxDist && !isolatedRangedBlaze(state.fireResistance, bzSeen.seen, bzSeen.nearest) && (!budget || bzSeen.nearest <= 16 || bzSeen.seen >= 2))
    if (!atSpawner && needsView && ((!spNear && !blazesNear) || s.status === 'interrupted' || s.code === 'TACTICAL')) {
      if (netherSearchFailure.observed !== netherRetryState(netherSearchFailure.origin)) { i--; continue }
      const advHops = Array.isArray(s.detail?.hops) ? s.detail.hops : []
      const handover = advHops.some((h: any) => h && h.handover)
      netherSearchFailure.advanceFails = (netherSearchFailure.advanceFails || 0) + 1
      if (s.detail?.frontierExhausted === true) {
        netherSearchFailure.exhausted = true
      } else if (handover || netherSearchFailure.advanceFails >= 2) {
        // W40 (w39-l25-ne-run slot-4 seq 67..91: 23× advance по 0.1с при hp12 handover): сбрасываем needsView, чтобы не крутиться!
        setNetherSearchFailure(null)
      } else if (s.status === 'interrupted' || s.code === 'TACTICAL') {
        // W47: при тактическом срыве advance под огнём сразу сбрасываем needsView!
        setNetherSearchFailure(null)
      }
      return
    }
    if (!(s.detail && (s.detail.reached || s.detail.approachByBlaze)) && !spNear && !blazesNear) {
      if (process.env.ND_FORTRESS_FRONTIER !== '0') setNetherSearchFailure({ observed: netherRetryState(), origin: state.pos && { ...state.pos }, exhausted: false })
      log(`к спавнеру не дошёл: ${String((s.detail && s.detail.stopped) || s.error || '').slice(0, 120)}`); break
    }
    setNetherSearchFailure(null)
    if (s.detail?.approachByBlaze) log(`до знакомого спавнера ${s.detail.dist} бл., последние блоки проходит боевой навык`)
    else if (!(s.detail && s.detail.reached)) log(`к спавнеру не дошёл (${String((s.detail && s.detail.stopped) || s.error || '').slice(0, 80)}), но ${spNear ? 'он в 24 бл.' : `ифриты видны (${s.detail.blazes.seen}, ближний в ${s.detail.blazes.nearest} бл.)`} — бой отсюда`)
    else log(`у спавнера ${JSON.stringify(s.detail.spawner)} (${s.detail.dist} бл.)`)
    // W77: под огнестойкостью (fireResReady) с хорошим хп (>=16) и сытостью (>=12) не срываем бой за 7 стержней из-за неполной сытости <18.
    if (!(await fedForBlazes()) && !(fireResReady() && (state.health ?? 20) >= 16 && (state.food ?? 20) >= 12)) { log('сытость не восстановилась — бой с блейзами не начинаю'); return }
    if (!have('bow') && have('string') >= 3) { await sticks(3); await craft('bow'); await refresh() }
    // Коробка с окном — укрытие боя без огнестойкости (ифрит стреляет только по лучу); под огнестойкостью — открытый бой.
    // Вне известного зала можно рассчитывать только на видимых ифритов.
    // W95: два на мосту в 16 блоках, 400 с ожидания подкреплений, 0 убийств.
    const roaming = !spNear && !s.detail?.reached && bzSeen?.seen > 0
    const remaining = rodsShort()
    const goalRods = roaming ? Math.min(remaining, bzSeen.seen) : remaining
    const fightSeconds = roaming ? Math.min(400, 25 * bzSeen.seen + Math.ceil(bzSeen.nearest)) : 400
    const bz = await act('blaze', { rods: Math.max(1, have('blaze_rod') + goalRods), ...(goalRods < remaining ? { homeRods: have('blaze_rod') + remaining } : {}), timeoutSeconds: fightSeconds, ...(fireResReady() ? { box: false } : {}), ...(have('bow') ? { allowRanged: true } : {}) })
    // blaze закопался на месте (яма 2 вниз с крышкой) — ne_burrow уже не нужен: он уводил тело из ямы под ифритов.
    if (bz && bz.detail && bz.detail.dugIn) { setBlazeDugInAt(gameClock.now()); setBlazeDugInPos(bz.detail.dugIn.at || null) }
    await refresh()
    log(`стержней: ${have('blaze_rod')}`)
    // S1e: «ифриты за стеной, доступной точки обзора нет» раз за разом (s1e-B0-4: 20+ игр. мин вызовов blaze по 1–3 мин, 0 стержней,
    // тело на 4 бл. ниже помоста) — после двух таких подряд заново к спавнеру штреком со вскрытием стены зала (fortress tunnel+breach),
    // а не тот же вызов с того же места.
    const bzd = (bz && bz.detail) || {}
    if (fireResNow() === 0 && (/огнестойкость (на исходе|кончилась)/.test(String(bzd.stopped || bz?.error || '')) || state.fireResistance || Number(bzd.kills) > 0)) blazeFrSpentAt = gameClock.now()
    if (bzd.clearing?.length) log(`расчистка спавнера: ${bzd.clearing.filter(r => r.ok).length}/${bzd.clearing.length}, прогноз экономии ${Math.round(bzd.clearing.reduce((s, r) => s + (r.ok ? r.savedSeconds - r.costSeconds : 0), 0))}с; результат — по стержням и урону`)
    blazeNoView = /доступной точки обзора нет/.test(String(bzd.stopped || '')) && !(Number(bzd.kills) > 0) ? blazeNoView + 1 : 0
    if (blazeNoView >= 2 && rodsWanted() && dim() === 'the_nether' && !died) {
      log(`ифриты за стеной ${blazeNoView}-й вызов подряд — к спавнеру штреком со вскрытием зала`)
      await act('fortress', { mode: 'spawner', tunnel: true, breach: true, timeoutSeconds: 300 })
      await refresh()
      if (blazeNoView >= 4) { log('за стеной и после штрека — этап ифритов отдаю графу'); blazeNoView = 0; return }
    }
    // Без огнестойкости бой продолжается (навык blaze сам держит щит на залп, коробку с окном, отход и возврат) — решение
    // пользователя 06.10 22:33. Закопаться — только когда навык вернул тело с малым хп и сам не ушёл в толщу.
    if (rodsWanted() && (state.health ?? 20) < 10 && !(bz && bz.detail && bz.detail.dugIn) && dim() === 'the_nether' && !died) {
      const burrow = shouldBurrowInNether({ why: 'мало хп у спавнера', requireThreat: false })
      if (burrow.allow) {
        log(`хп ${Math.round(state.health ?? 0)} у спавнера — закапываюсь лечиться`)
        await act('ne_burrow', { why: 'мало хп у спавнера', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        await refresh()
      }
      break
    }
    // Огнестойкость кончилась, а её можно добыть (бастион в работе или золото на руках) — решает граф по цене: купить FR
    // (AcquireFireResistance) или бой без неё; не крутить вызовы blaze без FR внутри этапа (s1c-I-6 06.10: 12 жемчуга к 11.5 мин,
    // FR кончилась после 1 стержня, 4 вызова без FR — 3 стержня и смерть на 30.9 мин).
    if (rodsWanted() && !fireResReady() && bz && (activeBastion() || have('gold_ingot') + 9 * have('gold_block') >= 8) && dim() === 'the_nether' && !died) {
      log('огнестойкость кончилась — решает граф: купить её или бой без неё')
      if (!(bz.detail && bz.detail.dugIn)) {
        const burrow = shouldBurrowInNether({ why: 'FR кончилась — к решению графа', requireThreat: false })
        if (burrow.allow) await act('ne_burrow', { why: 'FR кончилась — к решению графа', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
      }
      await refresh()
      break
    }
    // Набрал — в толщу только при активной угрозе (ифриты рядом); при чистом небе не запираться, сразу выходить.
    if (!rodsWanted() && dim() === 'the_nether' && !died && gameClock.now() - blazeDugInAt > 60000) {
      const burrow = shouldBurrowInNether({ why: 'стержни набраны — ухожу от ифритов', requireThreat: true })
      if (burrow.allow) {
        log('стержни набраны — закапываюсь от ифритов')
        const cover = await act('ne_burrow', { why: 'стержни набраны — ухожу от ифритов', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
        if (cover.detail?.sealed) { setBlazeDugInAt(gameClock.now()); setBlazeDugInPos(cover.detail.at || state.pos) }
        await refresh()
      }
      break
    }
    if ((state.health ?? 20) < 10) break
  }
})
let blazeNoView = 0
let blazeFrSpentAt = 0
// Жёсткой паузы «без FR к ифритам нельзя» нет (AGENTS.md: гибкость, бой из укрытия/щитом/уклонением).
export function blazeFrPaused () {
  return process.env.ND_BLZ_FR_HARD_GATE === '1' && !!blazeFrSpentAt && fireResNow() === 0 && (!state.fireResistance || (state.fireResistanceSec ?? 999) < 60)
}
export { callFortress, resetFortressTacticalState }

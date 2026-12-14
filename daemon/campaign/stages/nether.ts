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
import { netherVia, goToward, returnFromNether } from '../travel'
import { ensureTable, craft, sticks, sticksReserve, spares, netherFillers, lumber, mineSeenAll, smeltAll } from '../kit'
import { makeBed, cook } from '../food'
import { ensureFlint } from '../portal-kit'
import { enterNether, wearGold, netherGold, fedForBlazes, replenishNetherSupply, goldUp, ensureNearGoldBoots, shouldBurrowInNether, tryNetherPickRecovery } from '../nether-trip'
import * as gameClock from '../../src/game-clock'
import { isolatedRangedBlaze } from '../../src/blaze/targets'
import { bastionEntryFace } from '../../src/fortress/grid'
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
let nearBastBreakStalls = 0
let spawnerTacStreak = 0
let fortressExhaustResetAt = 0
// W139/6: exhausted empty fortress sites — the next fortress search skips these regions/points (skipSites for the
// fortress, not only bastions), so a emptied site is not blindly re-swept after a reset.
const fortressEmptySites: Array<{ x: number; z: number }> = []
let supplySupplyFails = 0
// W150 P4: подряд неупешных пополнений при тупике «кирки нет вовсе» — после капа возврат домой за снабжением,
// а не бесконечное «откладываю до пополнения» (стопор W150 r1/s3: вход без кирки/дерева → все этапы «нечем»).
let netherSupplyDeadEndRuns = 0
const FORTRESS_BREAK_DIRS = ['north', 'east', 'south', 'west']
function resetFortressTacticalState () {
  fortressTacPos = null
  fortressTacCount = 0
  fortressBreakDir = 0
  nearBastBreakStalls = 0
  spawnerTacStreak = 0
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
  // W178 + W179 (w177-l25 s1@46..55м: 4× FindFortress:TACTICAL в 44 бл. от бастиона; w178-l3 s4@88..100м: 10× штрек
  // в один заблокированный проём 157,40,26 без смены угла): при TACTICAL рядом с бастионом (<=64 бл.) уходим закрытым
  // штреком на 36 бл. прочь с ротацией угла [0, +60°, -60°, +110°, -110°] и подъёмом y+6 при y<=44; сбрасываем
  // fortressTacCount после попытки и ограничиваем серию пустых пробоев до 2, чтобы не биться в одного брута 10× подряд.
  const knownBastList = typeof known === 'object' && known
    ? [...(Array.isArray(known.bastions) ? known.bastions : []), ...(known.bastion && typeof known.bastion === 'object' ? [known.bastion] : [])]
      .filter((b: any) => b && Number.isFinite(b.x) && Number.isFinite(b.z))
    : []
  const nearBastForFort = !params?.mode && state.pos && knownBastList.length
    ? knownBastList.map((b: any) => ({ b, d: Math.hypot(state.pos.x - b.x, state.pos.z - b.z) })).sort((a, c) => a.d - c.d)[0]
    : null
  // W178 + W179 + W198 (w197-l25 s1@12..19м: с 7 жемчуга + 2× FR в 20 бл. от бастиона 2× 60с штрек на 36 бл. не вышел из чернита
  // → граф откатил в тот же бастион на брута!):
  // 1) при FR>=1 или >=6 жемчуга в <=40 бл. от известного бастиона уходим СРАЗУ (до первого TACTICAL) длинным закрытым
  //    штреком на 64 бл. прочь с бюджетом 120с и подъёмом +8 (до y=72) поверх чернитных стен;
  // 2) после TACTICAL рядом с бастионом (<=64 бл.) также уходим на 64 бл. с лимитом 4 углов (при FR/жемчуге) вместо 2.
  const postBastionEvac = !params?.mode && !!nearBastForFort && nearBastForFort.d <= 40 && (fireResReady() || pearlsNow() >= 6)
  const nearBastStallCap = (fireResReady() || pearlsNow() >= 6) ? 4 : 2
  if (!params?.mode && (postBastionEvac || fortressTacCount >= 1) && nearBastBreakStalls < nearBastStallCap && nearBastForFort && nearBastForFort.d <= 64 && state.pos &&
      dim() === 'the_nether' && !died && !sit.inLava && have(/_pickaxe$/) > 0) {
    const startBreak = { x: state.pos.x, z: state.pos.z }
    const baseAng = Math.atan2(state.pos.z - nearBastForFort.b.z, state.pos.x - nearBastForFort.b.x)
    const angOffsets = [0, Math.PI / 3, -Math.PI / 3, (2 * Math.PI) / 3, -(2 * Math.PI) / 3]
    const rotIdx = fortressBreakDir++ % angOffsets.length
    const ang = baseAng + angOffsets[rotIdx]
    const evacDist = (postBastionEvac || fireResReady() || pearlsNow() >= 6) ? 64 : 44
    const tx = Math.round(state.pos.x + Math.cos(ang) * evacDist), tz = Math.round(state.pos.z + Math.sin(ang) * evacDist)
    const liftY = (state.pos.y <= 58 || nearBastBreakStalls > 0) ? Math.min(72, Math.round(state.pos.y) + 8) : Math.round(state.pos.y)
    const ty = state.pos.y <= 44 ? Math.round(state.pos.y) + 8 : liftY
    fortressTacCount = 0
    fortressTacPos = null
    log(`fortress ${postBastionEvac ? 'после бастиона (FR/жемчуг)' : 'прерван тактикой'} рядом с бастионом (${Math.round(nearBastForFort.d)} бл.) — ухожу закрытым штреком на ${evacDist} бл. прочь к ${tx},${ty},${tz}`)
    await act('nether_tunnel', { x: tx, y: ty, z: tz, radius: 6, ironOk: false, timeoutSeconds: 120 }).catch(() => null)
    await refresh()
    if (died || dim() !== 'the_nether') return { status: 'interrupted', detail: {} }
    if (state.pos && Math.hypot(state.pos.x - startBreak.x, state.pos.z - startBreak.z) >= 8) {
      nearBastBreakStalls = 0
    } else {
      nearBastBreakStalls++
    }
  }
  // W12-1a + W182 (w181-l3 s2@45.3м: без золотой брони 2× открытый fortress:TACTICAL на одной клетке (5,41,-3) → Piglin DIED):
  // без золотой брони уходим под землю уже после 1-го тактического прерывания (с золотой — после 2-го, сохраняя W12-1a).
  const tacBreakLimit = typeof goldOn === 'function' && !goldOn() ? 1 : 2
  if (!(params?.mode === 'spawner' && params?.tunnel) && fortressTacCount >= tacBreakLimit && fortressTacPos && state.pos && dim() === 'the_nether' && !died && !sit.inLava &&
      Math.hypot(state.pos.x - fortressTacPos.x, state.pos.y - fortressTacPos.y, state.pos.z - fortressTacPos.z) < 6) {
    const count = fortressTacCount
    const prevTacPos = { ...fortressTacPos }
    fortressTacCount = 0
    fortressTacPos = null
    const dirIdx = fortressBreakDir++
    const dir = FORTRESS_BREAK_DIRS[dirIdx % FORTRESS_BREAK_DIRS.length]
    const breakStartPos = { ...state.pos }
    log(`fortress прерван тактикой ${count}× в одной точке — ухожу вниз под линию огня и вбок (${dir})`)
    const y0 = y()
    try {
      if (y0 >= 44) {
        const sh: any = await act('shelter', { mode: 'enter', depth: 3 }).catch(() => null)
        await refresh()
        if (died || dim() !== 'the_nether') return { status: 'interrupted', detail: {} }
        if (sh && (sh.status === 'interrupted' || sh.code === 'TACTICAL')) {
          fortressTacCount = count
          fortressTacPos = prevTacPos
        }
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
      // W186 (w185-l25 s1@7..16м: на узком хребте (14,75,-52) shelter+dig_down+tunnel дали 0 сдвига из-за обрыва → 9× TACTICAL подряд!):
      // если подземный уход на хребте не сдвинул тело (<3 бл.), сходим с хребта боковым goto (с ротацией румба) или flee!
      const movedBreak = state.pos ? Math.hypot(state.pos.x - breakStartPos.x, state.pos.y - breakStartPos.y, state.pos.z - breakStartPos.z) : 0
      if (movedBreak < 3 && state.pos && !died && !sit.inLava && !sit.onFire) {
        const ridgeDirs: Array<[number, number]> = [[0, -1], [1, 0], [0, 1], [-1, 0]]
        const [rx, rz] = ridgeDirs[(dirIdx + 1) % 4]
        const gx = Math.round(state.pos.x + rx * 20), gz = Math.round(state.pos.z + rz * 20)
        log(`fortress-отход встал на узком хребте (${movedBreak.toFixed(1)} бл.) — ухожу боковым ходом к ${gx},${gz}`)
        await act('goto', { x: gx, y: Math.round(state.pos.y), z: gz, range: 4, timeoutSeconds: 20, descent: false }).catch(() => null)
        await refresh()
        if (died || dim() !== 'the_nether') return { status: 'interrupted', detail: {} }
        const movedAfterGoto = state.pos ? Math.hypot(state.pos.x - breakStartPos.x, state.pos.z - breakStartPos.z) : 0
        if (movedAfterGoto < 3 && !died && !sit.inLava) {
          await act('flee', { timeoutSeconds: 8, safeDist: 16, reason: 'сход с узкого хребта после TACTICAL-серии fortress' }).catch(() => null)
          await refresh()
          if (died || dim() !== 'the_nether') return { status: 'interrupted', detail: {} }
        }
      }
    } catch (e: any) {
      if (e && e.strategyInterrupted) {
        fortressTacCount = count
        fortressTacPos = prevTacPos
      }
      throw e
    }
  }
  const beforePos = state.pos ? { x: state.pos.x, y: state.pos.y, z: state.pos.z } : null
  try {
    const r = await act('fortress', params)
    const tac = !!(r && (r.status === 'interrupted' || r.code === 'TACTICAL' || r.by?.type === 'tactical'))
    noteFortressTactical(tac, beforePos)
    if (params?.mode === 'spawner') {
      const moved = beforePos && state.pos ? Math.hypot(state.pos.x - beforePos.x, state.pos.z - beforePos.z) : 0
      if (tac && moved < 16) spawnerTacStreak++
      else if (!tac && (r?.detail?.reached || moved >= 16)) spawnerTacStreak = 0
      // W175 (w174-l25 s3@26..33м): если fortress(spawner) нашёл «спавнер блейзов» и был прерван TACTICAL,
      // сразу перечитываем память, чтобы на следующем ходе atSpawner увидел спавнер в <=40 бл. и запустил blaze!
      if (tac || r?.detail?.spawner) await readMemory().catch(() => null)
    }
    return r
  } catch (e) {
    if (e && e.strategyInterrupted) {
      noteFortressTactical(true, beforePos)
      if (params?.mode === 'spawner') {
        spawnerTacStreak++
        await readMemory().catch(() => null)
      }
    }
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
  // W197 (w196-l25 s4@22..24.1м): при тактическом срыве (Piglin Brute / удар / огонь) немедленно прекращаем спуск!
  if (!first || first.status === 'interrupted' || first.code === 'TACTICAL') {
    return { lava: /лава|lava/i.test(String(first?.detail?.stopped || '')), interrupted: true }
  }
  const tried = new Set<string>(startDirection ? [startDirection] : [])
  let left = depth - (Number(first?.detail?.steps) || 0)
  let last = first
  for (let k = 0; k < 2 && left > 0 && !died && dim() === 'the_nether'; k++) {
    const dir = last?.detail?.ledge?.other
    if (!dir || tried.has(dir)) break
    tried.add(dir)
    last = await act('dig_down', { ...params, direction: dir, depth: left }).catch(() => null)
    if (!last || last.status === 'interrupted' || last.code === 'TACTICAL') {
      return { lava: /лава|lava/i.test(`${first?.detail?.stopped || ''} ${last?.detail?.stopped || ''}`), interrupted: true }
    }
    left -= Number(last?.detail?.steps) || 0
  }
  // W162 (w161-l25 s2@8м: stairs на узком карнизе ответил «подо мной твёрдый пол: mc_dig_down mode=shaft копает вниз без подпорок»):
  // если лесенка не прошла, но под ногами подтверждённый твёрдый пол — пробуем короткий безопасный shaft (maxFallHp:0).
  const stoppedTxt = `${first?.detail?.stopped || ''} ${last?.detail?.stopped || ''}`
  if (left > 0 && !died && dim() === 'the_nether' && /mode=shaft/.test(stoppedTxt)) {
    const sh = await act('dig_down', { mode: 'shaft', depth: Math.min(left, 6), maxFallHp: 0, timeoutSeconds }).catch(() => null)
    return { lava: /лава|lava/i.test(`${stoppedTxt} ${sh?.detail?.stopped || ''}`), interrupted: !!(sh && (sh.status === 'interrupted' || sh.code === 'TACTICAL')) }
  }
  return { lava: /лава|lava/i.test(stoppedTxt), interrupted: false }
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
    // W34 + W158: если поиск бастиона на паузе после серии тактических срывов и крепость ждёт — отдать ход графу (GetBlazeRods).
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
    // W201 (w200-l25 s3@1.2..20м: крепость известна в 53 бл., но 3 прохода FindBastions увели на 145 бл. прочь):
    // при уже известной крепости и нужных стержнях 1 полный сухой проход (>=330 с) — пауза 6 мин, забираем стержни рядом!
    if (searchOnly && known.fortress && rodsWanted() && !nextBastion() && !(fd.found || fd.bastion) && bastionSearchSeconds >= 330) {
      bastionSearchPausedUntil = gameClock.now() + 360000
      log(`поиск бастиона: 1× сухой проход (${Math.round(bastionSearchSeconds)} с) при известной крепости — пауза 6 мин, сначала забираю стержни`)
      throw new Error('поиск бастиона 1× сухой при известной крепости — сначала забираю стержни')
    }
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
      // W140/B1: сначала докрафтить расходную кирку на месте (если есть материал: булыжник×3 + палки/доски, pickSwings<45
      // до копки незерака) — не reliance на replenishNetherSupply, который в Аду не выходит (start 3: тупик → смерть от огня).
      if (!have(/^(stone|wooden)_pickaxe$/) || (sit.pickLeft ?? 0) < 45) {
        await craftNetherStonePick().catch(() => null)
        await tryNetherPickRecovery().catch(() => null)
      }
      const supply = await replenishNetherSupply()
      if (!supply.ready) {
        setSupplyBlockedAt(gameClock.now())
        setSupplyBlockedState({ observed: netherFailureState('netherTools'), origin: state.pos && { ...state.pos } })
        log(`поиск бастиона: пополнение кирки отложено (${supply.reason || 'нет ресурса'})`)
        // W132/8 plan B: no dead end at the bastion — when the fortress is known and fightReady with rods needed,
        // hand off to the graph (GetBlazeRods) instead of stalling the bastion search without an expendable pick.
        if (known.fortress && fightReady() && rodsWanted() && (state.health ?? 20) >= 12) {
          throw new Error('поиск бастиона встал без кирки — крепость известна и fightReady: иду за стержнями (план B)')
        }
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
          // W163 (w162-l2 s1@25м: портал оказался за спиной бастиона, поэтому вектор к порталу повёл из (-111,47) в (-92,21) —
          // в 5 бл. от центра бастиона (-97,24)!): цель эвакуации обязана уводить НЕ БЛИЖЕ 28 бл. от центра бастиона b.
          if (Math.hypot(tx - b.x, tz - b.z) < 28) {
            let ax = state.pos.x - b.x, az = state.pos.z - b.z
            const aL = Math.hypot(ax, az) || 1
            ax /= aL; az /= aL
            const rotDeg = bs.seekEscapes <= 1 ? 0 : (bs.seekEscapes % 2 === 0 ? 35 : -35)
            const rad = (rotDeg * Math.PI) / 180
            const rx = ax * Math.cos(rad) - az * Math.sin(rad)
            const rz = ax * Math.sin(rad) + az * Math.cos(rad)
            tx = Math.round(state.pos.x + rx * escDist)
            tz = Math.round(state.pos.z + rz * escDist)
          }
        }
        log(`${b.key}: seek заблокирован (${seekWhy.slice(0, 70)}) — эвакуируюсь на 32 бл. от бастиона/брута (попытка ${bs.seekEscapes} → ${tx},${tz}) и повторяю бартер`)
        // W162 (w161-l2-bastion s1@13м: 45 слитков, iron_sword, hp20 — hoglin вплотную блокировал seek 5× подряд без сделок):
        // если дорогу к торгу перекрыл hoglin (не брут!) при хорошем хп (>=15) и мече/топоре — сначала убираем hoglin боем.
        const bruteVisibleSeek = (sit.fight?.order || []).some((o: any) => o && o.name === 'piglin_brute')
        if (/hoglin вплотную/i.test(seekWhy) && !bruteVisibleSeek && (state.health ?? 20) >= 15 && have(/_(sword|axe)$/) > 0) {
          log(`${b.key}: расчищаю hoglin перед эвакуацией на торг (хп ${Math.round(state.health ?? 0)})`)
          await act('fight', { target: 'hoglin', timeoutSeconds: 20, retreatAtHealth: 12 }).catch(() => null)
          await refresh()
          if (died || dim() !== 'the_nether') return
        }
        const evacBeforePos = state.pos ? { ...state.pos } : null
        // W185 + W199 (w184-l3 s1@y=46, w198-l25 s4@y=88..91):
        // из подвала бастиона (y<=54) поднимаемся на +8, с высокой крыши (y>=84, где нет пиглинов) спускаемся к y=64..70!
        const evacY = state.pos.y <= 54
          ? Math.min(82, Math.round(state.pos.y) + 8)
          : (state.pos.y >= 84 ? Math.max(64, Math.round(state.pos.y) - 16) : Math.round(state.pos.y))
        if (bs.seekEscapes >= 2) {
          const rotAngles = [0, Math.PI / 3, -Math.PI / 3, (2 * Math.PI) / 3, -(2 * Math.PI) / 3]
          const ang = rotAngles[(bs.seekEscapes - 1) % rotAngles.length]
          const rx0 = tx - state.pos.x, rz0 = tz - state.pos.z
          tx = Math.round(state.pos.x + rx0 * Math.cos(ang) - rz0 * Math.sin(ang))
          tz = Math.round(state.pos.z + rx0 * Math.sin(ang) + rz0 * Math.cos(ang))
        }
        // W51 + W53 (w50/w52-l2-bastion s1: sit.pickLeft считал iron_pickaxe=242 при 0 каменных кирок, а nether_tunnel шёл с ironOk:false и замуровывал 72 слитка в чернокамне!):
        const canTunnelEscape = (sit.pickLeft ?? 0) >= 25 && process.env.ND_NE_SEALED_APPROACH !== '0'
        const hasLowPickEscape = have(/^(stone|wooden|golden)_pickaxe$/) > 0
        // W56 (w55-l2-bastion s1: при seek «не сдвинуться» и последних 2 взмахах каменной кирки nether_tunnel замуровал бота в polished_blackstone_bricks!):
        const stuckSeekNoTunnel = /не сдвинуться/.test(seekWhy)
        if (state.pos.y >= 84) {
          await goToward({ x: tx, y: evacY, z: tz }, 8, 1, hasLowPickEscape && !stuckSeekNoTunnel && canTunnelEscape ? 16 : null).catch(() => null)
        } else if (!hasLowPickEscape) {
          await goToward({ x: tx, y: state.pos.y, z: tz }, 8, 1, null).catch(() => null)
        } else if (stuckSeekNoTunnel) {
          await goToward({ x: tx, y: state.pos.y, z: tz }, 8, 1, null).catch(() => null)
        } else {
          await goToward({ x: tx, y: state.pos.y, z: tz }, 8, 1, canTunnelEscape ? 16 : null).catch(() => null)
        }
        await refresh()
        if (died || dim() !== 'the_nether') return
        // W163 + W185: если эвакуация не сдвинула тело (<4 бл.) — при видимом хоглине/магме (без брута) убираем боем,
        // при 0 кирок в яме поднимаемся подставкой (goto descent:true к evacY), иначе пробиваем короткий закрытый штрек на y+6!
        const evacMoved = evacBeforePos && state.pos ? Math.hypot(state.pos.x - evacBeforePos.x, state.pos.z - evacBeforePos.z) : 99
        if (evacMoved < 4 && !died && dim() === 'the_nether' && state.pos && (state.health ?? 20) >= 14) {
          const bruteHere = (sit.fight?.order || []).some((o: any) => o && o.name === 'piglin_brute')
          const meleeBlocker = !bruteHere && (sit.fight?.order || []).find((o: any) => o && /^(hoglin|magma_cube)$/.test(String(o.name || '')))
          if (meleeBlocker && (state.health ?? 20) >= 15 && have(/_(sword|axe)$/) > 0) {
            log(`${b.key}: эвакуация встала из-за ${meleeBlocker.name} — расчищаю боем`)
            await act('fight', { target: meleeBlocker.name, timeoutSeconds: 20, retreatAtHealth: 12 }).catch(() => null)
            await refresh()
            if (died || dim() !== 'the_nether') return
          } else if (have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 20) {
            const tunEvacY = Math.max(40, evacY)
            log(`${b.key}: эвакуация пешком не сдвинула тело (${evacMoved.toFixed(1)} бл.) — ухожу коротким штреком к ${tx},${tunEvacY},${tz}`)
            await act('nether_tunnel', { x: tx, y: tunEvacY, z: tz, radius: 8, ironOk: !hasLowPickEscape && (sit.pickLeft ?? 0) > 40, timeoutSeconds: 60 }).catch(() => null)
            await refresh()
            if (died || dim() !== 'the_nether') return
          } else if (!have(/^(stone|iron|diamond|netherite)_pickaxe$/)) {
            log(`${b.key}: эвакуация без кирки не сдвинула тело — выбираюсь подставкой вверх к ${tx},${evacY},${tz}`)
            await act('goto', { x: tx, y: evacY, z: tz, range: 6, timeoutSeconds: 30, descent: true }).catch(() => null)
            await refresh()
            if (died || dim() !== 'the_nether') return
          }
        }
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
      else if (!supply.ready) {
        setSupplyBlockedAt(gameClock.now())
        setSupplyBlockedState({ observed: netherFailureState('netherTools'), origin: state.pos && { ...state.pos } })
        // W150 P4: вместо бесконечного «откладываю до пополнения» — явный фолбэк. Тупик (кирки нет вовсе —
        // в Аду нечем ни копать, ни крафтить: головка/палки неRecovered, дерева безопасно нет) после 2 подряд
        // неупешных пополнений → возврат домой за снабжением (дерево/кирка в верхнем мире), а не тихое ожидание
        // «изменения обстановки» (стопор W150 r1/s3: вход без кирки/дерева → все этапы «нечем»). Число — явное.
        const noPickAtAll = !have(/^(stone|wooden|golden|iron|diamond|netherite)_pickaxe$/)
        netherSupplyDeadEndRuns = noPickAtAll ? netherSupplyDeadEndRuns + 1 : 0
        if (noPickAtAll && netherSupplyDeadEndRuns >= 2 && !died && dim() === 'the_nether') {
          log(`пополнение не вышло (${supply.reason}) — кирки нет вовсе, в Аду нечем копать/крафтить: возврат домой за снабжением (попытка ${netherSupplyDeadEndRuns}/2)`)
          const back = await returnFromNether().catch(() => null)
          if (back) { log('возврат домой выполнен — supply-пополнение в верхнем мире'); netherSupplyDeadEndRuns = 0; return }
          log(`возврат домой не вышел — копку и путь к бастиону откладываю до пополнения инструментов: ${supply.reason}`)
          return
        }
        log(`копку и путь к бастиону откладываю до пополнения инструментов: ${supply.reason}`)
        return
      }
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
      // W162 (w161-l25 s2@22..31м: бот на потолке Ада y=107..121 пытался идти горизонтально на y=107 к бастиону на y=72):
      // если тело высоко под потолком (y >= 92 и Δy > 20 над бастионом) — сначала спуститься лестницей/колодцем ниже потолка!
      if (state.pos && state.pos.y >= 92 && state.pos.y - (b.y ?? 64) > 20 &&
          have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 30 &&
          (bs.ceilingDescends || 0) < 3) {
        bs.ceilingDescends = (bs.ceilingDescends || 0) + 1
        const stepDepth = Math.min(24, Math.max(10, Math.round(state.pos.y - Math.max(52, (b.y ?? 64)))))
        const stairDirs = ['north', 'east', 'south', 'west']
        const dir = stairDirs[(bs.ceilingDescends - 1) % 4]
        log(`${b.key}: под потолком Ада (y=${Math.round(state.pos.y)} против ${Math.round(b.y ?? 64)}) — спускаюсь перед штреком на ${stepDepth} бл. (${dir}, ${bs.ceilingDescends}/3)`)
        const descRes = await descendBastionLedge(stepDepth, 120, dir)
        await refresh()
        if (died || dim() !== 'the_nether') return
        // W175 (w174-l25 s2@31.3м: dig_down встал на «лава у -38,92,25», но следом запустился nether_tunnel прямо в лаву → DIED):
        // если спуск с потолка упёрся в лаву — НЕ запускаем следом штрек с этой же клетки, перепланируем с другого направления!
        if (descRes?.lava) {
          log(`${b.key}: спуск с потолка упёрся в лаву — не пускаю штрек в эту же клетку, меняю заход`)
          break
        }
      }
      // W158: единый владелец подхода к доступной грани тела бастиона через fortress/grid.bastionEntryFace
      // (y зажат в [32, b.y], не лезем на крышу y=73 и не падаем под y=32); закрытый штрек сохранён и в золотой броне.
      const face = bastionEntryFace({ x: b.x, y: b.y ?? 64, z: b.z }, { x: state.pos.x, y: state.pos.y, z: state.pos.z })
      const bodyY = Math.round(face.y)
      log(`${b.key}: золото не известно, до него ${Math.round(distBefore)} бл. — подхожу${goldOn() ? '' : ' закрытым штреком без золота'} к грани ${face.side} (y=${bodyY}, не вершина ${Math.round(b.y ?? 64)}) (${bs.blindApproach}/3)`)
      try {
      if (goldOn()) {
        await goToward({ x: b.x, y: bodyY, z: b.z }, 20, 1, process.env.ND_NE_SEALED_APPROACH === '0' ? null : 16)
        await refresh()
        // W173 (w172-l3 s1@51..56м, w172-l25 s2@37м): если расходные каменные кирки стёрлись на подходе
        // (BASTION_SEARCH_SUPPLY) — сразу докрафчиваем stone_pickaxe из носимого камня+дерева ДО следующих штреков!
        if (!died && dim() === 'the_nether' && !have(/^(stone|wooden)_pickaxe$/)) {
          await craftNetherStonePick()
          await refresh()
        }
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
            const ntGold: any = await act('nether_tunnel', { x: b.x, y: tunY, z: b.z, radius: 20, ironOk: false, timeoutSeconds: Math.min(240, Math.max(120, Math.round(distAfterGold * 2.5))) }).catch(() => null)
            await refresh()
            // W186 (w185-l25 s2@4м): если штрек сломал последнюю каменную кирку (BASTION_SEARCH_SUPPLY) —
            // сразу докрафтить каменную кирку ДО следующих штреков доводки!
            if (!died && dim() === 'the_nether' && (!have(/^(stone|wooden)_pickaxe$/) || /BASTION_SEARCH_SUPPLY/.test(String(ntGold?.detail?.why || ntGold?.detail?.note || ntGold?.error || '')))) {
              await craftNetherStonePick()
              await refresh()
            }
          }
        }
        // W167 (w166-l25 s2@3..29м): если после подхода тело осталось в мёртвой зоне 30..44 бл. (sealedSurvey рвёт >32 бл.),
        // доводим закрытым штреком вплотную к стене (radius: 16, approachWall: true) до <=28 бл.
        await refresh()
        if (!died && dim() === 'the_nether' && !have(/^(stone|wooden)_pickaxe$/)) {
          await craftNetherStonePick()
          await refresh()
        }
        const distClose = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : 0
        if (!died && dim() === 'the_nether' && state.pos && distClose > 30 && distClose <= 44 &&
            have(/^(stone|wooden)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 40) {
          const closeY = Math.max(42, Math.min(Math.round(state.pos.y), b.y ?? 58))
          log(`${b.key}: доводка с ${Math.round(distClose)} бл. (зона 30..44) к стене бастиона штреком на y=${closeY}`)
          await act('nether_tunnel', { x: b.x, y: closeY, z: b.z, radius: 16, approachWall: true, ironOk: false, timeoutSeconds: Math.min(180, Math.max(90, Math.round(distClose * 2.5))) }).catch(() => null)
        }
      } else {
        // W158: закрытый штрек к доступной грани тела бастиона (уровень бота clamp [32, b.y]), а не к вершине y=73.
        let nt: any = await act('nether_tunnel', { x: b.x, y: bodyY, z: b.z, radius: 20, ironOk: false, approachWall: true, timeoutSeconds: Math.min(300, Math.max(120, Math.round(distBefore * 2.5))) }).catch(() => null)
        if (nt?.status === 'interrupted') blindTac = true
        await refresh()
        // W173: если штрек без золота встал на BASTION_SEARCH_SUPPLY — сразу докрафтить каменную кирку и повторить штрек.
        if (!died && dim() === 'the_nether' && /BASTION_SEARCH_SUPPLY/.test(String(nt?.detail?.why || nt?.detail?.note || nt?.error || ''))) {
          if (await craftNetherStonePick()) {
            await refresh()
            nt = await act('nether_tunnel', { x: b.x, y: bodyY, z: b.z, radius: 20, ironOk: false, approachWall: true, timeoutSeconds: Math.min(300, Math.max(120, Math.round(distBefore * 2.5))) }).catch(() => null)
            if (nt?.status === 'interrupted') blindTac = true
            await refresh()
          }
        }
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
            await act('nether_tunnel', { x: b.x, y: bodyY, z: b.z, radius: 20, ironOk: false, timeoutSeconds: 200 }).catch(() => null)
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
      } catch (e: any) {
        if (e && e.strategyInterrupted) {
          const movedErr = state.pos ? Math.hypot(state.pos.x - posBeforeBlind.x, state.pos.y - posBeforeBlind.y, state.pos.z - posBeforeBlind.z) : 0
          if (movedErr < 4) {
            bs.approachTacStreak = (bs.approachTacStreak || 0) + 1
            if (bs.approachTacStreak >= 3) {
              bs.approachTacStreak = 0
              log(`${b.key}: подход прерван тактикой 3× на одном месте (брут/угроза у стенки) — откладываю бастион, не проламываюсь в брута`)
              if (typeof deferBastionMining === 'function') deferBastionMining(b)
            }
          } else {
            bs.approachTacStreak = 0
          }
        }
        throw e
      }
      await refresh()
      if (died || dim() !== 'the_nether') return
      const blindMoved = state.pos ? Math.hypot(state.pos.x - posBeforeBlind.x, state.pos.y - posBeforeBlind.y, state.pos.z - posBeforeBlind.z) : 0
      if ((blindTac || strategyInterrupted) && blindMoved < 4) {
        bs.approachTacStreak = (bs.approachTacStreak || 0) + 1
        if (bs.approachTacStreak >= 3) {
          bs.approachTacStreak = 0
          log(`${b.key}: подход прерван тактикой 3× на одном месте (брут/угроза у стенки) — откладываю бастион, не проламываюсь в брута`)
          if (typeof deferBastionMining === 'function') deferBastionMining(b)
          return
        }
        if ((bs.blindTacRefunds || 0) < 2) {
          bs.blindTacRefunds = (bs.blindTacRefunds || 0) + 1
          bs.blindApproach = Math.max(0, (bs.blindApproach || 1) - 1)
          log(`${b.key}: подход прерван тактикой без сдвига (${blindMoved.toFixed(1)} бл.) — попытку не сжигаю (возврат ${bs.blindTacRefunds}/2)`)
        }
      } else if (blindMoved >= 4) {
        bs.approachTacStreak = 0
      }
    }
    // W62 + W176 + W197 (w196-l25 s4@22..24.1м: незащищённая лестница dig_down(24) прямо над бастионом <=28 бл.
    // вскрыла двор на Piglin Brute!): над бастионом (<=28 бл.) спускаемся сначала ЗАКРЫТЫМ штреком nether_tunnel
    // (с mouthThreat/closeThreat против брута на каждом шаге), а короткую лестницу (<=8 бл.) пробуем только 1 раз
    // при полном отсутствии угроз, если закрытый штрек не сдвинул тело!
    if (!carriedTrade && state.pos && dim() === 'the_nether' && !died &&
        Math.hypot(b.x - state.pos.x, b.z - state.pos.z) <= 28 &&
        (state.pos.y - (b.y ?? 64) > 20 || (state.pos.y >= 78 && state.pos.y - (b.y ?? 64) > 5)) &&
        have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 30 &&
        (bs.ceilingDescends || 0) < 3) {
      bs.ceilingDescends = (bs.ceilingDescends || 0) + 1
      const dyAbove = Math.round(state.pos.y - (b.y ?? 64))
      const targetDescY = Math.max(42, Math.min(Math.round(state.pos.y) - 6, Math.round((b.y ?? 58) + 4)))
      const yBeforeDesc = state.pos.y
      log(`${b.key}: высоко над бастионом (y=${Math.round(state.pos.y)} против ${Math.round(b.y ?? 64)}, Δy=${dyAbove}) — спускаюсь закрытым штреком к y=${targetDescY} (${bs.ceilingDescends}/3)`)
      const ntDesc: any = await act('nether_tunnel', { x: b.x, y: targetDescY, z: b.z, radius: 12, matchY: true, approachWall: true, ironOk: false, timeoutSeconds: 120 }).catch(() => null)
      await refresh()
      if (died || dim() !== 'the_nether') return
      const ntDescWhy = String(ntDesc?.detail?.note || ntDesc?.detail?.stopped || ntDesc?.error || '')
      const bruteInDesc = /piglin_brute|hoglin|TACTICAL|tactical/i.test(ntDescWhy) || ntDesc?.code === 'TACTICAL' || ntDesc?.status === 'interrupted'
      if (!bruteInDesc && state.pos && yBeforeDesc - state.pos.y < 2 && bs.ceilingDescends <= 1 &&
          (sit.foes ?? 0) === 0 && (state.tactics?.threatLevel ?? 0) < 2 && !sit.onFire && !sit.inLava) {
        // Высоко под потолком Ада (y>=96, напр. y=111 над бастионом y=79) спуск на dyAbove-10 остаётся в потолочной породе
        // выше крыши бастиона; на уровне самих валов бастиона (y<96, w196-l25 s4@y=81) ограничиваем открытую лестницу <=8 бл.!
        const stepDepth = state.pos.y >= 96
          ? Math.min(24, Math.max(8, dyAbove > 20 ? dyAbove - 10 : dyAbove + 6))
          : Math.min(8, Math.max(4, dyAbove > 20 ? 8 : dyAbove))
        const stairDirs = ['north', 'east', 'south', 'west']
        const dir = stairDirs[(bs.ceilingDescends - 1) % 4]
        log(`${b.key}: закрытый спуск не сдвинулся — ступень (${stepDepth} бл., ${dir})`)
        await descendBastionLedge(stepDepth, 90, dir)
        await refresh()
        if (died || dim() !== 'the_nether') return
      }
    }
    let far = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : 0
    // W174 (w173-l25 s1@19..36м 71/68 бл., w173-l3 s1 97/103 бл.): если после закрытых подходов бот всё ещё
    // за 52+ бл. на уступе/обрыве в золотой броне — делаем ограниченный пеший марш ДО внешнего периметра (40 бл.
    // от центра, не заходя к брутам!) с обходом обрыва на 2–3-й попытке, чтобы не сжигать 10–15 мин в bastion() издалека.
    if (!carriedTrade && !(b.gold && b.gold.length) && state.pos && far > 52 && goldOn() &&
        have(/^(iron|diamond|netherite)_pickaxe$/) > 0 && have(/^(stone|wooden)_pickaxe$/) > 0 &&
        (state.health ?? 20) >= 16 && !sit.onFire && !sit.inLava && (sit.foes ?? 0) === 0 &&
        (bs.ridgeLegs || 0) < 3 && dim() === 'the_nether' && !died) {
      bs.ridgeLegs = (bs.ridgeLegs || 0) + 1
      const ux = (state.pos.x - b.x) / (far || 1)
      const uz = (state.pos.z - b.z) / (far || 1)
      let wpX = Math.round(b.x + ux * 40)
      let wpZ = Math.round(b.z + uz * 40)
      if (bs.ridgeLegs >= 2) {
        const sign = bs.ridgeLegs % 2 === 0 ? 1 : -1
        const px = -uz * sign, pz = ux * sign
        wpX = Math.round(state.pos.x + (-ux * 0.55 + px * 0.83) * 28)
        wpZ = Math.round(state.pos.z + (-uz * 0.55 + pz * 0.83) * 28)
      }
      log(`${b.key}: внешний подход по хребту с ${Math.round(far)} бл. к периметру ${wpX},${wpZ} (${bs.ridgeLegs}/3)`)
      await act('goto', { x: wpX, y: Math.round(state.pos.y), z: wpZ, range: 10, timeoutSeconds: 60, descent: false }).catch(() => null)
      await refresh()
      if (died || dim() !== 'the_nether') return
      far = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : far
    }
    // W174 + W186 (w173-l25 s2; w185-l25 s2@4..23м: 3× BASTION_SEARCH_SUPPLY + 4× «бастион не узнан» на 29..30 бл.
    // после «на открытом: ни вниз (лава слышна ниже), ни в стену»):
    // докрафчиваем каменную кирку до доводки, а при отказе штрека «на открытом» в золотой броне на 24..56 бл. —
    // делаем безопасный короткий шаг goto к стене бастиона, чтобы sealedSurvey видел стену ближе 24 бл.!
    if (!carriedTrade && !(b.gold && b.gold.length) && state.pos && far > 24 && far <= 56 && dim() === 'the_nether' && !died) {
      if (!have(/^(stone|wooden)_pickaxe$/)) {
        await craftNetherStonePick()
        await refresh()
        if (died || dim() !== 'the_nether') return
      }
    }
    if (!carriedTrade && !(b.gold && b.gold.length) && state.pos && far > 24 && far <= 56 &&
        have(/^(stone|iron|diamond|netherite)_pickaxe$/) > 0 && (sit.pickLeft ?? 0) >= 35 &&
        (bs.closeInTries || 0) < 3 && dim() === 'the_nether' && !died) {
      bs.closeInTries = (bs.closeInTries || 0) + 1
      const closeFace = bastionEntryFace({ x: b.x, y: b.y ?? 64, z: b.z }, { x: state.pos.x, y: state.pos.y, z: state.pos.z })
      // W176 (w175-l25 s4@5м: уход на y=34 к лаве; w175-l3 s2: 8× bastion с 36 бл. после piglin opening):
      // держим высоту доводки >=40 (над лавой), а при обрыве на проёме с пиглином — боковой закрытый обход 20 бл. + повтор!
      const closeY = Math.max(40, Math.round(closeFace.y))
      const closeStartPos = { ...state.pos }
      log(`${b.key}: доводка с ${Math.round(far)} бл. к стене бастиона (грань ${closeFace.side}, y=${closeY}, попытка ${bs.closeInTries}/3)`)
      let ciRes: any = await act('nether_tunnel', { x: b.x, y: closeY, z: b.z, radius: 16, matchY: true, approachWall: true, ironOk: false, timeoutSeconds: Math.min(180, Math.max(90, Math.round(far * 2.5))) }).catch(() => null)
      await refresh()
      if (died || dim() !== 'the_nether') return
      let ciWhy = String(ciRes?.detail?.why || ciRes?.detail?.note || ciRes?.error || '')
      if (/BASTION_SEARCH_SUPPLY/.test(ciWhy) && await craftNetherStonePick()) {
        await refresh()
        if (died || dim() !== 'the_nether') return
        ciRes = await act('nether_tunnel', { x: b.x, y: closeY, z: b.z, radius: 16, matchY: true, approachWall: true, ironOk: false, timeoutSeconds: Math.min(180, Math.max(90, Math.round(far * 2.5))) }).catch(() => null)
        await refresh()
        if (died || dim() !== 'the_nether') return
        ciWhy = String(ciRes?.detail?.why || ciRes?.detail?.note || ciRes?.error || '')
      }
      const ciMoved = state.pos ? Math.hypot(state.pos.x - closeStartPos.x, state.pos.z - closeStartPos.z) : 0
      if (state.pos && ciMoved < 6 && /piglin|hoglin|newly visible opening|устье в пещеру/i.test(ciWhy)) {
        const dxC = b.x - state.pos.x, dzC = b.z - state.pos.z, Lc = Math.hypot(dxC, dzC) || 1
        const signC = (bs.closeInTries % 2 === 1) ? 1 : -1
        const detX = Math.round(state.pos.x + (-dzC / Lc) * 20 * signC)
        const detZ = Math.round(state.pos.z + (dxC / Lc) * 20 * signC)
        // W200 (w199-l3 s1@37..44.7м: 6× «устье в пещеру» без золотой брони на y=50 → в итоге Брут):
        // на повторном проёме без брони меняем высоту обхода (+6 вверх до 76), а не бьёмся в тот же проём пещеры!
        const detY = !goldOn() && /устье в пещеру/i.test(ciWhy) && closeY <= 62 ? Math.min(76, closeY + 6) : closeY
        log(`${b.key}: доводка встала на проёме (${ciWhy.slice(0, 50)}) — боковой закрытый обход к ${detX},${detY},${detZ}`)
        await act('nether_tunnel', { x: detX, y: detY, z: detZ, radius: 6, ironOk: false, timeoutSeconds: 120 }).catch(() => null)
        await refresh()
        if (died || dim() !== 'the_nether') return
        if (state.pos && Math.hypot(b.x - state.pos.x, b.z - state.pos.z) > 28) {
          await act('nether_tunnel', { x: b.x, y: detY, z: b.z, radius: 16, matchY: true, approachWall: true, ironOk: false, timeoutSeconds: 150 }).catch(() => null)
          await refresh()
          if (died || dim() !== 'the_nether') return
        }
      } else if (state.pos && ciMoved < 6 && /на открытом/i.test(ciWhy) && goldOn() &&
          (sit.foes ?? 0) === 0 && !sit.inLava && !sit.onFire && (state.health ?? 20) >= 16) {
        const dxO = b.x - state.pos.x, dzO = b.z - state.pos.z, Lo = Math.hypot(dxO, dzO) || 1
        const stepO = Math.min(16, Math.max(8, Lo - 18))
        const ox = Math.round(state.pos.x + (dxO / Lo) * stepO)
        const oz = Math.round(state.pos.z + (dzO / Lo) * stepO)
        log(`${b.key}: доводка встала на открытом уступе (${Math.round(Lo)} бл.) — подхожу к стене ${ox},${Math.round(state.pos.y)},${oz}`)
        await act('goto', { x: ox, y: Math.round(state.pos.y), z: oz, range: 4, timeoutSeconds: 30, descent: false }).catch(() => null)
        await refresh()
        if (died || dim() !== 'the_nether') return
      }
      far = state.pos ? Math.hypot(b.x - state.pos.x, b.z - state.pos.z) : far
    }
    // W174: не сжигать ещё 10–15 мин внутри bastion() с >60 бл. после 2 подряд «до бастиона не дошёл».
    if (!carriedTrade && !(b.gold && b.gold.length) && far > 60 && (bs.farBastionFails || 0) >= 2) {
      log(`${b.key}: всё ещё далеко (${Math.round(far)} бл.) после ${bs.farBastionFails}× «до бастиона не дошёл» — не жгу 10 мин в bastion(), перепланирую подход`)
      break
    }
    // W163 + W186 (w185-l25 s4@24м: перед bastion() было 0 каменных кирок при целой iron_pickaxe → сразу ушёл в пополнение):
    // докрафчиваем расходную каменную кирку заранее, а если кирок нет вовсе — выходим на пополнение!
    if (!carriedTrade && !have(/^(stone|wooden)_pickaxe$/) && dim() === 'the_nether' && !died) {
      await craftNetherStonePick()
      await refresh()
      if (!have(/_pickaxe$/)) {
        log(`${b.key}: подход к бастиону сломал последнюю кирку (осталось ${Math.round(far)} бл.) — сначала пополняю инструменты, в бастион без кирки не иду`)
        break
      }
    }
    const beforeApproach = state.pos ? { ...state.pos } : null
    const beforeApproachHp = state.health ?? 20
    const goldBefore = have('gold_ingot') + 9 * have('gold_block')
    // W160 (w159-l3-fullrun s4@146.7м: bastion(sealed:true, breach:true) без золотой брони вскрыл стену прямо в пиглинов -> DIED):
    // без золотой брони (goldOn()===false) передаём явный breach:false — строго закрытый штрек до первой брони!
    const allowBreach = process.env.ND_SEALED_BREACH === '1' && goldOn() && (bs.approachTacStreak || 0) < 2
    const r = await act('bastion', { x: b.x, y: b.y, z: b.z, vantage: b.vantage, knownGold: b.gold, knownChests: b.chests, starts: b.starts,
      ...(carriedTrade ? { mode: 'barter' } : {}), timeoutSeconds: carriedTrade ? 540 : process.env.ND_GOLD_FAST_SAFE === '1' ? 720 : 1200 + Math.min(600, Math.round(far)), tripSeconds: far > 200 ? Math.min(480, Math.round(far / 1.3)) : 0, pearls: Math.max(0, eyesWant() - have('ender_eye')), fireRes: process.env.ND_BASTION_PRICE === '1' ? 0 : 3, ...(process.env.ND_SH_NETHER === '1' ? { obsidian: 10 } : {}), ...(EXIT_KIT ? { exit: false } : {}), sealed: !bs.openNext, breach: allowBreach, ...(process.env.ND_GOLD_FAST_SAFE === '1' ? { fastSafe: true } : {}) })
    const d = r.detail || {}
    if (typeof bs === 'object' && bs) {
      if (/до бастиона не дошёл/.test(String(d.stopped || ''))) bs.farBastionFails = (bs.farBastionFails || 0) + 1
      else if (typeof far === 'number' && far <= 48) bs.farBastionFails = 0
    }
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
    // W189 (w188-l25 s1@15м: bastion() вышел по таймауту с 0 каменных кирок и 1 изношенной iron_pickaxe при досках+черните в рюкзаке,
    // после чего следующий штрек сломал единственную iron_pickaxe!): при 0 каменных кирок безопасно докрафчиваем stone_pickaxe на месте.
    if (!d.supplyNeeded && typeof carriedTrade !== 'undefined' && !carriedTrade &&
        typeof died !== 'undefined' && !died && typeof dim === 'function' && dim() === 'the_nether' &&
        typeof craftNetherStonePick === 'function' && typeof have === 'function' && !have(/^(stone|wooden)_pickaxe$/) &&
        typeof sit === 'object' && sit && (sit.foes ?? 0) === 0 && !sit.onFire && !sit.inLava &&
        typeof state === 'object' && state && (state.health ?? 20) >= 14) {
      await craftNetherStonePick().catch(() => false)
      await refresh()
    }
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
    // W44 + W177 (w43-l25 s4; w176-l3 s1@90..134м: 4× bastion с 0 золота за 40 мин при approached=true):
    // 4 захода подряд с 0 золота и сделок принудительно засчитывают сухой заход для смены грани / FindFortress!
    bs.zeroGoldStreak = got ? 0 : (bs.zeroGoldStreak || 0) + 1
    if (!got && ((bs.zeroGoldStreak >= 4 && /золота на торг мало|бартер встал/.test(String(d.stopped || ''))) || bs.zeroGoldStreak >= 4)) {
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
    // W203 (w202-l25 s2@17..36м: крепость уже известна с 17.1м, но бастион 3× подряд дал «не узнан» на 1 клетке, сжёг кирки и 30 мин!):
    // если крепость уже известна и нужны стержни, а бастион 2× подряд не узнался без единого золота/сундука — сразу откладываем
    // бастион и отдаём ход графу к GetBlazeRods (ДО side-switch и 3-го захода), пока кирки и еда ещё целы!
    if (!got && !bs.anyGain && !(b.gold && b.gold.length) && /не узнан/.test(String(d.stopped || '')) &&
        bs.totalNoGain >= 2 && typeof known === 'object' && known?.fortress &&
        typeof rodsWanted === 'function' && rodsWanted() && typeof deferBastionMining === 'function') {
      log(`${b.key}: ${bs.totalNoGain}× «бастион не узнан» при известной крепости — откладываю бастион и иду за стержнями`)
      const deferUntil = gameClock.now() + 600000
      bs.miningDeferredUntil = Math.max(bs.miningDeferredUntil || 0, deferUntil)
      bs.bridgeDeferredUntil = Math.max(bs.bridgeDeferredUntil || 0, deferUntil)
      deferBastionMining(b)
      break
    }
    if (!got && !bs.anyGain && !(b.gold && b.gold.length) && bs.noGain >= sideTriggerAt && (bs.sidesTried || 0) < 2 &&
        (sit.pickLeft ?? 0) >= minPickForSide && state.pos && dim() === 'the_nether' && !died) {
      bs.sidesTried = (bs.sidesTried || 0) + 1
      bs.noGain = 0
      bs.closeInTries = 0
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
      // W68 + W169 (w168-l25 s2@(11,62,56) на краю пропасти над лавой в 35 бл. от бастиона):
      // если обходной штрек упёрся в проём или на краю пропасти («на открытом: ни вниз, ни в стену»):
      // сначала пробуем спуск, а если он не сдвинул (под ногами пропасть над лавой) в золотой броне без угроз —
      // уходим 16 бл. вдоль кромки пешком на массив (descent:false, maxFallHp:0) и повторяем штрек!
      if (!died && dim() === 'the_nether' && state.pos && sideMoved < 2 && /piglin|hoglin|newly visible opening|на открытом|устье в пещеру/i.test(stNtWhy)) {
        if (state.pos.y > 46) {
          log(`${b.key}: обходной штрек упёрся в проём (${stNtWhy.slice(0, 50)}) — ухожу ниже лестницей и повторяю`)
          await descendBastionLedge(6, 45)
          await refresh()
        }
        const movedAfterDesc = state.pos ? Math.hypot(state.pos.x - sideStartPos.x, state.pos.y - sideStartPos.y, state.pos.z - sideStartPos.z) : 0
        if (!died && dim() === 'the_nether' && state.pos && movedAfterDesc < 2 && goldOn() &&
            /на открытом/.test(stNtWhy) && (sit.foes ?? 0) === 0 && (state.health ?? 20) >= 14 && !sit.onFire && !sit.inLava) {
          const rimX = Math.round(state.pos.x + (-dz / len) * 16 * sign)
          const rimZ = Math.round(state.pos.z + (dx / len) * 16 * sign)
          log(`${b.key}: край пропасти без спуска — ухожу 16 бл. вдоль кромки на массив (${rimX},${Math.round(state.pos.y)},${rimZ})`)
          await act('goto', { x: rimX, y: Math.round(state.pos.y), z: rimZ, range: 4, descent: false, maxFallHp: 0, timeoutSeconds: 25 }).catch(() => null)
          await refresh()
        }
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
      if (!bs.reachedOtherSide && /не узнан/.test(String(d.stopped || '')) && (bs.unrecognizedDefers || 0) < 1) {
        // W195 (w194-l25 s2@20..75м: 4× по 10 мин «бастион не узнан» с вечным сбросом totalNoGain=0 → 0 жемчуга и 0 стержней):
        // разрешаем максимум 1 отсрочку неузнанного бастиона; на 2-м пустом цикле закрываем (bs.spent=true) и идём к крепости/другому бастиону!
        bs.unrecognizedDefers = (bs.unrecognizedDefers || 0) + 1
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
          // W132/8 plan B: fortress known + fightReady + rods needed — hand off instead of dead-ending without a pick.
          if (known.fortress && fightReady() && rodsWanted() && (state.health ?? 20) >= 12) {
            throw new Error('поиск бастиона встал без кирки — крепость известна и fightReady: иду за стержнями (план B)')
          }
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
    // S1f + W158: открытый обзор двора — только по явному флагу ND_BASTION_OPEN=1 (без авто-openNext под брутов).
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
        log(`${b.key}: не узнан после обхода стороны (0 добычи) — закрываю и ищу другой бастион`)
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
            // W132/8 plan B: fortress known + fightReady + rods needed — hand off instead of dead-ending without a pick.
            if (known.fortress && fightReady() && rodsWanted() && (state.health ?? 20) >= 12) {
              throw new Error('поиск бастиона встал без кирки — крепость известна и fightReady: иду за стержнями (план B)')
            }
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
  supplySupplyFails = 0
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
    // W141: заход не рвёт LOW_HP — при малом хп поесть/отлечиться на месте до callFortress, иначе fortress
    // intent прерывается на hp<=8 (low_health, cfg.lowHealth) и поиск смывается домой вместо продолжения.
    if (dim() === 'the_nether' && !died && (state.health ?? 20) < 12) {
      log(`поиск крепости: хп ${Math.round(state.health ?? 0)} мал — восстанавливаюсь перед заходом`)
      if (have(FOOD) > 0 && (state.food ?? 20) < 20) await act('eat').catch(() => null)
      if ((state.health ?? 20) < 10) { await rest().catch(() => null); await refresh() }
    }
    // W139/6: skip already-exhausted empty fortress sites (skipSites for the fortress, not only bastions).
    // W140: бюджет захода под реальную ходьбу полос 1–2 регионов (полоса региона ~1200+ бл. ≈ 20–24 мин при ~0.85 бл/с):
    // 6 × 480 с ≈ 48 мин минус обход overhead — бот покрывает ~2 региона, а не ≤1 (крепость 202–226 бл. достижима ходьбой).
    let f
    try {
      f = await callFortress({ timeoutSeconds: 480, ...(fortressEmptySites.length ? { skipSites: fortressEmptySites } : {}), ...(SCOUT_HIGH ? { high: true } : {}) })
    } catch (e) {
      // W159 (w158 s4@145м): strategyInterrupted — внешний стоп стратегии от директора (флаг остаётся true),
      // глотать его через continue нельзя (давал 6× мгновенный спин с провалом shelter без кирки).
      if (e && e.strategyInterrupted) throw e
      throw e
    }
    if (f.detail && f.detail.found) { supplySupplyFails = 0; known.fortress = f.detail.fortress || true; break }
    // W141: заход оборвался низким хп (LOW_HP) — не обрыв поиска: восстановиться и продолжить с сохранённого плана.
    if (f.code === 'LOW_HP' || (f.status === 'interrupted' && f.by && f.by.type === 'low_health')) {
      log(`поиск крепости прерван низким хп (${Math.round(state.health ?? 0)}) — лечусь и продолжаю с плана`)
      if (have(FOOD) > 0 && (state.food ?? 20) < 20) await act('eat').catch(() => null)
      if ((state.health ?? 20) < 10) { await rest().catch(() => null); await refresh() }
      await refresh()
      if (!died && dim() === 'the_nether') continue
    }
    // W125/s17: act('fortress') требует минимум 20 с. Если ещё один поиск уже не помещается,
    // отдаём графу пройденный участок до сортировки рюкзака и крафта запасной кирки.
    if (routeDeadline && routeDeadline - gameClock.now() < 20000) return
    if (f.code === 'BASTION_SEARCH_SUPPLY' || /BASTION_SEARCH_SUPPLY/.test(String(f.error || ''))) {
      if (await craftNetherStonePick()) continue
      // W132/8: no dead end at the fortress — try pick recovery first; if still no pick, plan B (fortress known and
      // fightReady — go for blaze rods instead of stalling), otherwise continue the search: tools.ts spends the
      // reserved pick when no expendable one exists instead of dead-ending.
      const rec = await tryNetherPickRecovery().catch(() => ({ recovered: false }))
      if (rec && rec.recovered) { supplySupplyFails = 0; await refresh(); continue }
      supplySupplyFails++
      if (known.fortress && fightReady() && rodsWanted() && (state.health ?? 20) >= 12) {
        log('поиск крепости встал без расходной кирки — крепость известна и fightReady: иду за стержнями (план B)')
        throw new Error('крепость известна — стержни вместо поиска крепости')
      }
      if (supplySupplyFails >= 2) { supplySupplyFails = 0; log('поиск крепости повторяется без кирки — отдаю этап графу'); break }
      continue
    }
    supplySupplyFails = 0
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
        // W140: писать пройденные точки обхода (не позицию сбоя): sweep помечает пройденные точки в плане (search.passed);
        // reset привязан к порталу и пропускает их через skipSites — непройденные точки не отсекаются.
        const passed = (f.detail && f.detail.search && Array.isArray(f.detail.search.passed)) ? f.detail.search.passed : []
        for (const q of passed) fortressEmptySites.push({ x: q.x, z: q.z })
        if (fortressEmptySites.length > 12) fortressEmptySites.splice(0, fortressEmptySites.length - 12)
        await act('fortress', { mode: 'reset', ...(fortressEmptySites.length ? { skipSites: fortressEmptySites } : {}) }).catch(() => null)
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
    // W175 (w174-l25 s3@26..33м): подтягиваем память перед проверкой spHere/atSpawner, чтобы спавнер,
    // записанный прерванным TACTICAL-вызовом fortress(spawner), сразу запускал blaze без повторных TACTICAL!
    if (!memorySnapshot?.places?.['спавнер блейзов']) await readMemory().catch(() => null)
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
      // W193 (w192-l25 s2@25м): уже в <=24 бл. от спавнера с мечом и едой — не уходим на replenishNetherSupply за стеблями, сразу в бой!
      const fightAtKnownSpawnerNoPick = spDist <= 24 && fightReady() && (state.health ?? 20) >= 12
      if (!fightAtKnownSpawnerNoPick && !netherSupply.netherToolsReady(netherSupplyState(), { taskDistance })) {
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
    const canCraftBowNow = () => (have('stick') >= 3 || have(/_planks$/) >= 4 || have(/_(log|stem|wood|hyphae)$/) >= 1) &&
      (have('crafting_table') >= 1 || have(/_planks$/) >= 6 || have(/_(log|stem|wood|hyphae)$/) >= 2)
    if (!have('bow') && have('string') >= 3 && canCraftBowNow()) { await sticks(3); await craft('bow'); await refresh() }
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
    // Ифриты уже видны рядом (2+ в 20 бл. или один в 12; с FR — любой видимый в 32 бл., W178 w177-l25 s1@60м) — бой отсюда сразу.
    if (process.env.ND_BLZ_SEEN_FIGHT !== '0' && !atSpawner && !needsView) await sense()
    const seenMaxDist = fireResReady() ? 32 : 20
    const seenBz = process.env.ND_BLZ_SEEN_FIGHT !== '0' && !atSpawner && !needsView ? (sit.fight?.order || []).filter(o => o && o.name === 'blaze' && o.dist <= seenMaxDist) : []
    const seenNearest = seenBz.length ? Math.round(Math.min(...seenBz.map(o => o.dist))) : 99
    // W46 + W178 (w45-l25 s3@39м, w177-l25 s1@60м с 5× FR и ифритом в 29 бл.):
    // если уже видим ифрита в <= 20 бл. (или <= 32 бл. при FR), сразу вступаем в бой, не рвясь в fortress mode=spawner под огнём.
    const seenBlazeFight = seenBz.length >= 2 || seenNearest <= 12 || (seenBz.length >= 1 && seenNearest <= 20 && (fireResReady() || have(FOOD) >= 2))
    // W73 (w72-l3 s2@74м: 100+ спинов «ифриты рядом → к спавнеру не дошёл: » при 0 еды в рюкзаке и hp20/food20):
    // согласуем seenBlazeFight с blazesNear: при hp>=16 && food>=16 (полное хп и реген) бьёмся из коробки (AGENTS.md гибкость),
    // а при низком хп/сытости без еды и FR не подменяем callFortress фальшивым s без ближнего боя!
    const seenBlazeCanFight = fireResReady() || have(FOOD) >= 2 || ((state.health ?? 20) >= 16 && (state.food ?? 20) >= 16)
    const seenBlazeEngage = seenBlazeFight && seenBlazeCanFight && !isolatedRangedBlaze(state.fireResistance, seenBz.length, seenNearest) ||
      (fireResReady() && seenBz.length >= 1 && seenNearest <= 32 && !isolatedRangedBlaze(state.fireResistance, seenBz.length, seenNearest))
    // W160 (w159-l3-fullrun s3@127..133м: 6× подряд fortress(mode=spawner) прерван TACTICAL от пиглинов без золотой брони):
    // после первого тактического срыва без брони (или 2× в броне) переходим на закрытый штрек к спавнеру (tunnel:true).
    const useSpawnerTunnel = process.env.ND_SPAWNER_TUNNEL === '1' || (!goldOn() && spawnerTacStreak >= 1) || spawnerTacStreak >= 2
    const s = atSpawner ? { detail: { approachByBlaze: true, spawner: { x: spHere.x, y: spHere.y, z: spHere.z }, dist: Math.round(Math.hypot(spHere.x - state.pos.x, spHere.y - state.pos.y, spHere.z - state.pos.z)) } } as any
      : seenBlazeEngage ? { detail: { blazes: { seen: seenBz.length, nearest: seenNearest }, stopped: 'ифриты видны рядом' }, stopped: 'ифриты видны рядом' } as any
      : await callFortress(needsView ? { mode: 'advance', timeoutSeconds: 90 }
        : { mode: 'spawner', timeoutSeconds: Math.min(600, 300 + Math.round(spFar / 2)), ...(useSpawnerTunnel ? { tunnel: true } : {}) })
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
    // W178 (w177-l3 s1@88м: 2-й заход в blaze без FR начался с hp=14 в 3 бл. от ифрита → hp=3 → escape_fire:DIED):
    // без огнестойкости не заходим в открытый бой с ифритами ранеными (hp < 16) — сначала прячемся и отлечиваемся!
    if (!fireResReady() && (state.health ?? 20) < 16 && !died && dim() === 'the_nether') {
      log(`бой с ифритами без FR отложен: хп ${Math.round(state.health ?? 0)} < 16 — сначала в укрытие лечиться`)
      const burrow = shouldBurrowInNether({ why: 'мало хп перед боем без FR', requireThreat: false })
      if (burrow.allow) {
        await act('ne_burrow', { why: 'мало хп перед боем без FR', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) }).catch(() => null)
        await refresh()
      }
      break
    }
    // W77: под огнестойкостью (fireResReady) с хорошим хп (>=16) и сытостью (>=12) не срываем бой за 7 стержней из-за неполной сытости <18.
    if (!(await fedForBlazes()) && !(fireResReady() && (state.health ?? 20) >= 16 && (state.food ?? 20) >= 12)) { log('сытость не восстановилась — бой с блейзами не начинаю'); return }
    if (!have('bow') && have('string') >= 3 && canCraftBowNow()) { await sticks(3); await craft('bow'); await refresh() }
    // Коробка с окном — укрытие боя без огнестойкости (ифрит стреляет только по лучу); под огнестойкостью — открытый бой.
    // Вне известного зала можно рассчитывать только на видимых ифритов (без FR); с FR остаёмся на полный набор стержней,
    // чтобы не прерывать активное зелье FR после 1 стержня повторным обходом крепости (W178 w177-l25 s1@60м).
    const roaming = !spNear && !s.detail?.reached && bzSeen?.seen > 0
    const remaining = rodsShort()
    const goalRods = roaming && !fireResReady() ? Math.min(remaining, bzSeen.seen) : remaining
    // W171 + W190: у спавнера или под огнестойкостью даём 540с (9 игр. мин), чтобы за 1 заход набить все 6–7 стержней
    // (в w189-l25 s1 400с оборвали живой спавнер на 3/6 при hp=20 и 3/3 дропе!).
    const fightSeconds = roaming && !fireResReady() ? Math.max(120, Math.min(400, 50 * bzSeen.seen + Math.ceil(bzSeen.nearest))) : 540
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
    // пользователя 06.10 22:33. Закопаться — когда навык вернул тело с малым хп (<10, или <12 без FR — W178) и сам не ушёл в толщу.
    const postBlazeLowHp = fireResReady() ? 10 : 12
    if (rodsWanted() && (state.health ?? 20) < postBlazeLowHp && !(bz && bz.detail && bz.detail.dugIn) && dim() === 'the_nether' && !died) {
      // W193 (w192-l25 s3@23.3м): после отхода из blaze в огне без FR (hp=10 <= 12) ne_burrow отказывает/горит —
      // сначала доедаем (если голод < 20), а при активном огне без FR ставим быструю коробку shelter(box) вместо открытого ne_burrow!
      if ((state.food ?? 20) < 20 && have(FOOD) > 0) { await act('eat').catch(() => null); await refresh() }
      if (!died && dim() === 'the_nether') {
        if (sit.onFire && !fireResReady() && (state.health ?? 20) <= 12) {
          log(`хп ${Math.round(state.health ?? 0)} в огне после blaze — закрываюсь коробкой shelter(box)`)
          await act('shelter', { mode: 'box' }).catch(() => null)
          await refresh()
        } else {
          const burrow = shouldBurrowInNether({ why: 'мало хп у спавнера', requireThreat: false })
          if (burrow.allow) {
            log(`хп ${Math.round(state.health ?? 0)} у спавнера — закапываюсь лечиться`)
            await act('ne_burrow', { why: 'мало хп у спавнера', ...(burrow.sealBlock ? { item: burrow.sealBlock, preferSoft: true } : {}) })
            await refresh()
          }
        }
      }
      break
    }
    // Огнестойкость кончилась, а её можно добыть (бастион в работе или золото на руках) — решает граф по цене: купить FR
    // (AcquireFireResistance) или бой без неё; не крутить вызовы blaze без FR внутри этапа (s1c-I-6 06.10: 12 жемчуга к 11.5 мин,
    // FR кончилась после 1 стержня, 4 вызова без FR — 3 стержня и смерть на 30.9 мин).
    // W190 (w189-l25 s1@54м: 3/6 стержней, hp=20, бастион в 210 бл. и gold<8 — оборвал живой спавнер и пошёл 210 бл. в бастион!):
    // если золота на руках <8, уже выбито >=2 стержней, hp>=16 и бастион далеко (>80 бл.), не бросаем живой спавнер ради 210-бл. рейса!
    const carriedGoldNow = have('gold_ingot') + 9 * have('gold_block')
    const bast = activeBastion()
    const farBastionOnly = !!(bast && carriedGoldNow < 8 && state.pos && Math.hypot(bast.x - state.pos.x, bast.z - state.pos.z) > 80)
    const keepFinishingRodsHere = farBastionOnly && have('blaze_rod') >= 2 && (state.health ?? 20) >= 16 && (have(FOOD) >= 2 || (state.food ?? 20) >= 16)
    if (rodsWanted() && !fireResReady() && bz && (bast || carriedGoldNow >= 8) && !keepFinishingRodsHere && dim() === 'the_nether' && !died) {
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

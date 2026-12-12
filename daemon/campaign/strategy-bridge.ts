'use strict'
// Мост к стратегии (src/campaign/intelligence): наблюдение для графа и исполнение его команд.
import { EYES_NEED, BEDS_END, END_PREP_PRICE } from './flags'
import { call, sleep } from './rpc'
import { T0, stage, strategyInterrupted, state, sit, died, known, netherExplored, quickHuntAt, lavaSourceKnown, nearEmptySkySurvey,
  routeDeadline, routeStructureSeconds, bastionGoldDug, bastionIngotsTraded, barterZero, setBarterZero, setBastionIngotsTraded,
  setQuickHuntAt, setRouteDeadline, setRouteStructureSeconds, setStage, setStrategyExecuting, setStrategyInterrupted,
  setStrategyTail } from './state'
import { telemetry, log } from './log'
import { have, dim, foodUnits, lighter, fireResNow, fireResReady } from './queries'
import { sense, refresh, readMemory } from './observe'
import { STAGES, READY, DONE, stageRun } from './stages/table'
import { EXIT_KIT, pendingExitFrame, obsShort, eyesWant, notePortalEyes, nextBastion, activeBastion, barterExhausted, barterSite,
  bastionSearchWanted, bastionPearlsPending, netherRetryState, endermenSecondsPerPearl, bastionPriceChoice, netherSupply,
  netherSupplyState, chestApproachReady } from './nether-plan'
import { act } from './act'
import { rest } from './guards'
import { returnFromNether, walkAway } from './travel'
import { eatTo, craft } from './kit'
import { spendIron } from './gear'
import { quickHunt } from './food'
import { ensureFlint, castForKit } from './portal-kit'
import { spares } from './kit'
import { runDeepLava } from '../src/campaign/deep-lava'
import { dayLavaStep, lavaLookout, skyLavaLook, lavaAtSeenRuins, structureValue, dayLeft } from './scout'
import { routeMod, routeStep } from './route-wiring'
import { enterNether, replenishNetherSupply, goldUp } from './nether-trip'
import { ENDKIT_OFF, checkEndEntry, SH_NETHER, canLink } from './endgame'
import * as gameClock from '../src/game-clock'
import { createCampaignIntelligence } from '../src/campaign/intelligence'
import { foodReturnNeeded } from '../src/campaign/nether-supply'
import type { ExecutionResult } from '../src/core/environment'
const graphFacts: Record<string, import('../src/core/world-state').Fact> = {}
const graphFact = (name: string, value: import('../src/core/world-state').FactValue | null, source: import('../src/core/world-state').FactSource = 'observed') => { graphFacts[name] = { status: value === null ? 'unknown' : 'known', value, source, at: gameClock.now(), confidence: value === null ? 0 : 1 } }
let strategyMap
function campaignMap () {
  // ND_MAP=0 — вслепую (S8b 07.10): сид идёт в телеметрию, но постройки копии графу не даются.
  if (strategyMap === undefined) strategyMap = routeMod && process.env.ND_WORLD_SEED && process.env.ND_MAP !== '0' ? routeMod.routeInfo(process.env.ND_WORLD_SEED) : null
  return strategyMap
}
async function intelligenceObservation () {
  await refresh()
  await sense()
  await readMemory()
  graphFact('nether_ready', READY.nether())
  if (known.foodReturnSeconds || graphFacts.food_return_seconds) graphFact('food_return_seconds', known.foodReturnSeconds || 0)
  if (Number.isFinite(sit.tod)) graphFact('tod', sit.tod)
  graphFact('nether_portal', !!known.netherPortal)
  if (known.netherPortal && Number.isFinite(known.netherPortal.x) && Number.isFinite(known.netherPortal.z)) {
    graphFact('nether_portal_position', { x: known.netherPortal.x, y: known.netherPortal.y ?? 64, z: known.netherPortal.z })
  }
  if (process.env.ND_OW_DEEP_LAVA === '1') graphFact('deep_lava_pick_swings', sit.pickLeft ?? 0)
  graphFact('nether_tools_ready', netherSupply.netherToolsReady(netherSupplyState()))
  graphFact('nether_wood_seen', !!netherSupplyState().woodAt)
  graphFact('nether_pick_swings', sit.pickLeft ?? 0)
  graphFact('fortress_explored', netherExplored)
  if (process.env.ND_NE_RECOVER === '1' || process.env.ND_NE_NO_GIVEUP === '1') graphFact('nether_search_state', netherRetryState())
  graphFact('fire_resistance_count', fireResNow())
  graphFact('fire_resistance_active', state.fireResistance === true || state.tactics?.state?.fireResistance === true)
  graphFact('bastion_gold_dug', bastionGoldDug)
  graphFact('bastion_traded', bastionIngotsTraded)
  graphFact('barter_exhausted', barterExhausted())
  // Огнестойкость — не допуск к ифритам, а риск/цена GetBlazeRods в графе (speedrun.ts, решение пользователя 06.10 22:33).
  graphFact('blaze_allowed', !bastionPearlsPending())
  graphFact('end_ready', DONE.endkit())
  graphFact('endermen_seconds_per_pearl', Math.round(endermenSecondsPerPearl()))
  graphFact('bastions_exhausted', !activeBastion() && !bastionSearchWanted())
  const next = nextBastion()
  graphFact('bastion_chest_tools_ready', chestApproachReady(next))
  if (next) {
    graphFact('bastion', true, 'map')
    graphFact('bastion_position', { x: next.x, y: next.y ?? 64, z: next.z }, 'map')
  }
  if (!nextBastion() && !bastionSearchWanted()) graphFact('bastion', false)
  return { state, situation: sit, known, facts: graphFacts, map: campaignMap(), elapsedMs: gameClock.now() - T0, structureSearchMs: routeStructureSeconds * 1000 }
}
const lavaScoutCells = new Set<string>()
let lavaScoutViews = 0
let lavaEmptySearches = 0
const structureEmptyFails = new Map()
async function executeStrategy (command, signal) {
  if (signal.aborted) return { outcome: 'INTERRUPTED', reason: String(signal.reason), events: [] }
  setStrategyExecuting(true)
  setStrategyInterrupted(false)
  const onAbort = () => { setStrategyInterrupted(true) }
  signal.addEventListener('abort', onAbort, { once: true })
  let previousDeadline = null
  try {
    const skill = command.skill
    // У бастиона 60% времени уходит на золото. Если не передать срок графа, он отменит навык ещё до бартера.
    if (command.strategy && /^(findBastions|bastion|bastionGold|bastionMove|piglinBarter|findFortress|nether)$/.test(skill)) {
      const budget = intelligence.registry.get(command.strategy)?.timeoutMs
      if (budget) {
        previousDeadline = routeDeadline
        setRouteDeadline(gameClock.now() + budget - 5000)
      }
    }
    if (skill === 'structureIron') {
      const place = String(command.params.kind)
      const mapKey = { village: 'village', shipwreck: 'ship', treasure: 'treasure' }[place]
      const at = campaignMap()?.[mapKey] || graphFacts[`${place}_position`]?.value
      if (!at) return { outcome: 'FAILURE', reason: 'постройка без известного места', events: [] }
      const left = Math.max(0, 180 - routeStructureSeconds)
      log(`граф ${command.strategy}: постройки ${Math.round(routeStructureSeconds)}/180 с, осталось ${Math.floor(left)} с; затем руда`)
      const t0 = gameClock.now()
      setRouteDeadline(t0 + left * 1000)
      const oldStage = stage
      setStage('route')
      let visited = false
      try { visited = await routeStep({ kind: mapKey, at, id: command.strategy, budget: left }) }
      finally {
        setRouteStructureSeconds(routeStructureSeconds + ((gameClock.now() - t0) / 1000))
        setRouteDeadline(0)
        setStage(oldStage)
      }
      if (!visited && !strategyInterrupted) {
        const sk = `${place}:${Math.round(Number(at.x) / 16)},${Math.round(Number(at.z) / 16)}`
        const n = (structureEmptyFails.get(sk) || 0) + 1
        structureEmptyFails.set(sk, n)
        if (!died && n >= 2) graphFact(`${place}_exhausted`, true)
        return { outcome: 'FAILURE', reason: 'подход или посещение постройки не завершены', events: [] }
      }
      if (visited && !strategyInterrupted) graphFact(`${place}_exhausted`, true)
    } else if (skill === 'scoutStructures') {
      // Хвост шага разведки за сумерками (11840) — секунды поверху ночью по цене structure-value.NIGHT_SECONDS (в воде — вдвое)
      // против выгоды шага вслепую (находка в одном шаге — редкость: 99 «бюджет исчерпан» из ~160 разведок фермы): дороже —
      // разведка встаёт, дальше работа внизу. g1-1 14.10: шаг на 10857, урон от скелета на 11473; g2-s2-1: сундук под водой
      // на 11528 (40 с, «не дотянуться»), сумерки в воде — утопленники.
      let dusk = false
      const lateBy = (seconds, wet = false) => Math.max(0, seconds - dayLeft()) * structureValue.NIGHT_SECONDS * (wet ? 2 : 1)
      const scoutStart = gameClock.now()
      const search = await require('../src/campaign/structure-search').scoutStructures({
        now: () => gameClock.now(), position: () => state.pos,
        scan: async () => { await act('structure', { mode: 'scan', radius: 96 }) },
        list: async () => ((await act('structure', { mode: 'list' })).detail?.known || []).map(entry => ({ ...entry,
          done: entry.done || graphFacts[`${entry.kind === 'buried_treasure' ? 'treasure' : entry.kind}_exhausted`]?.value === true })),
        explore: async (direction, timeoutSeconds) => {
          // Звери на виду по пути разведки — как спидраннер: еда сейчас, а не после голода (g3-s1-2 14.10: разведка 4 × 30 с
          // поверху, сытость 20 → 13, еды 0 — ночью NO_FOOD, хп не лечится; свиньи — только на 20-й мин).
          if (foodUnits() < 4 && gameClock.now() >= quickHuntAt) { setQuickHuntAt(gameClock.now() + 90000); await quickHunt() }
          await sense()
          const risk = lateBy(timeoutSeconds)
          if (risk > 10) { dusk = true; log(`разведка построек: шаг ${direction} кончится в сумерках — ночь поверху ≈ ${Math.round(risk)} с дороже шага вслепую, дальше внизу`); return undefined }
          return (await act('explore', { block: 'bell,chest,barrel', radius: 48, stepDistance: 60, direction, timeoutSeconds, dry: true, surface: true, unlootedContainers: true })).detail
        },
        loot: async (at, timeoutSeconds) => {
          await sense()
          // Сундук, увиденный поверху ниже уровня моря (62) на 2+, — почти всегда под водой (корабль, руины): нырок.
          const wet = Number.isFinite(at.y) && at.y < 60
          const risk = lateBy(Math.min(timeoutSeconds, wet ? 40 : 20), wet)
          if (risk > 30) { dusk = true; log(`разведка построек: сундук ${at.x},${at.y},${at.z}${wet ? ' под водой' : ''} — заход кончится в сумерках (≈ ${Math.round(risk)} с риска), мимо`); return false }
          return Object.values((await act('loot', { ...at, visibleOnly: true, timeoutSeconds })).detail?.took || {}).some(n => Number(n) > 0)
        },
        move: async (at, timeoutSeconds) => { await act('goto', { ...at, range: 6, surface: 'strict', timeoutSeconds }) },
        interrupted: () => signal.aborted || strategyInterrupted || died || dusk, fact: graphFact, log
      }, routeStructureSeconds * 1000, process.env.ND_OW_SCOUT_MS ? Number(process.env.ND_OW_SCOUT_MS) : 180000).catch(error => {
        // W129/s1: прерывание от урона выбросило 43,6 с поиска из бюджета перед MineIron.
        setRouteStructureSeconds(routeStructureSeconds + Math.max(0, gameClock.now() - scoutStart) / 1000)
        throw error
      })
      setRouteStructureSeconds(search.spentMs / 1000)
      if (search.blocked) return { outcome: 'FAILURE', reason: 'путь поиска построек заблокирован до исчерпания бюджета', events: [] }
    } else if (skill === 'netherTools') {
      const supply = await replenishNetherSupply()
      if (!supply.ready) return { outcome: supply.interrupted ? 'INTERRUPTED' : 'FAILURE', reason: supply.reason, events: [] }
    } else if (skill === 'bastionSupply') {
      // ND_BAST_GOLD_ON: ботинки до торга — граф ведёт шаги плана подряд, мимо loopSelect (R2-P слот 14: 27 слитков → seek без брони).
      if (process.env.ND_BAST_GOLD_ON === '1' && dim() === 'the_nether') await goldUp()
      if (have('gold_block') && have('gold_ingot') < 8) await craft('gold_ingot', 9 * have('gold_block'))
      if (have('gold_ingot') >= 8) {
        const barter = await act('bastion', { ...barterSite(), mode: 'barter', pearls: have('ender_pearl'), fireRes: 1, timeoutSeconds: 540, sealed: true })
        setBastionIngotsTraded(bastionIngotsTraded + (Number(barter.detail?.ingotsTraded) || 0))
      }
      await refresh()
      if (!fireResReady() && nextBastion()) await stageRun('bastion')()
    } else if (skill === 'portalKit') {
      await spendIron()
      if (!have(/bucket$/) && have('iron_ingot') >= 3) await craft('bucket')
      if (!lighter()) await ensureFlint()
    } else if (skill === 'deepLavaCast' && process.env.ND_OW_DEEP_LAVA === '1') {
      const s = await intelligence.environment.observe()
      const deep = intelligence.registry.get('DeepLavaPortal'), scout = intelligence.registry.get('ScoutLava')
      log(`глубокая лава: путь ≈ ${Math.round(deep.estimateCost(s) / 20)} с против поиска+литья ≈ ${Math.round(scout.estimateCost(s) / 20 + 120)} с; лестница к −54, вода ${have('water_bucket') ? 'с собой' : 'по виду/слуху'}`)
      const previous = routeDeadline, previousStage = stage, budget = Math.min(900, Math.max(1, Number(command.params?.budgetSeconds) || 600))
      setStage('cast')
      setRouteDeadline(gameClock.now() + budget * 1000)
      try {
        const result = await runDeepLava({ now: () => gameClock.now(), stopped: () => died || strategyInterrupted || signal.aborted,
          position: () => state.pos, portal: () => !!known.portal, water: () => have('water_bucket') > 0, prepare: spares, act, hear: process.env.ND_OW_HEAR !== '0',
          cast: async params => { const r = await castForKit(params); await readMemory(); return r } }, budget)
        log(`глубокая лава: ${result}`)
      } finally { setRouteDeadline(previous); setStage(previousStage) }
    } else if (skill === 'scoutLava') {
      const scoutViewsBefore = lavaScoutViews
      const alreadyEmptyHere = typeof nearEmptySkySurvey === 'function' && nearEmptySkySurvey(state.pos, 96)
      const cell = () => state.pos && [dim(), ...['x', 'y', 'z'].map(axis => Math.floor(state.pos[axis] / 16))].join(':')
      if (cell()) lavaScoutCells.add(cell())
      if (alreadyEmptyHere) {
        log('поиск лавы: обзор 128 бл. здесь уже пуст — не строю вышку на месте, смещаюсь в сторону')
        if (!lavaSourceKnown) await lavaAtSeenRuins()
        if (!known.lava && !died && !strategyInterrupted) {
          const from = state.pos && { ...state.pos }
          await act('explore', { block: 'lava', lavaSource: true, radius: 48, stepDistance: 96, timeoutSeconds: 90, surface: true })
          const moved = from && state.pos ? Math.hypot(state.pos.x - from.x, state.pos.z - from.z) : 0
          if (!known.lava && !died && !strategyInterrupted && moved < 64 && typeof walkAway === 'function') await walkAway(100, Math.PI / 3)
        }
      } else if (!(await dayLavaStep())) {
        await skyLavaLook()
        if (!known.lava && !(typeof nearEmptySkySurvey === 'function' && nearEmptySkySurvey(state.pos, 96))) await lavaLookout()
        if (!lavaSourceKnown) await lavaAtSeenRuins()
        await act('observe', { radius: 64 })
        if (!known.lava) await act('explore', { block: 'lava', lavaSource: true, radius: 48, stepDistance: 60, timeoutSeconds: 90, surface: true })
      }
      const viewed = cell()
      if (viewed && !lavaScoutCells.has(viewed)) { lavaScoutCells.add(viewed); lavaScoutViews++ }
      graphFact('lava_scout_views', lavaScoutViews)
      if (process.env.ND_OW_DEEP_LAVA === '1' && (lavaScoutViews > scoutViewsBefore || alreadyEmptyHere) && !known.lava && !died && !strategyInterrupted) {
        lavaEmptySearches++
        graphFact('lava_empty_searches', lavaEmptySearches)
      }
    } else if (skill === 'ruinedPortal') {
      const at = campaignMap()?.rp || graphFacts.ruined_portal_position?.value
      if (!at || typeof at !== 'object') {
        graphFact('ruined_portal_exhausted', true)
        return { outcome: 'FAILURE', reason: 'руины без известного места', events: [] }
      }
      const visited = await routeStep({ kind: 'ruin', at })
      if (have('obsidian') >= 10) await stageRun('portal')()
      else if (!known.portal && have('water_bucket') > 0 && lighter()) await stageRun('cast')()
      if (!strategyInterrupted && !died) graphFact('ruined_portal_exhausted', true)
      if (!visited && !known.portal && !strategyInterrupted) return { outcome: 'FAILURE', reason: 'руины не дали портал', events: [] }
    } else if (skill === 'bedsNear') {
      // ND_GRAPH2_BEDS: овцы на виду — шерсть сейчас (fauna.wool: стадо одного цвета, убой или стрижка); кровати скуёт набор на дракона.
      const w0 = have(/_wool$/)
      const r = await act('wool', { count: Math.max(3, Number(command.params?.wool) || 3), radius: 32, timeoutSeconds: 90 })
      await refresh()
      log(`кровати по пути: шерсти ${w0} → ${have(/_wool$/)}; овец на виду ${r.detail?.seen ?? 0}, убито ${r.detail?.killed ?? 0}, острижено ${r.detail?.sheared ?? 0}`)
      if (have(/_wool$/) <= w0 && !strategyInterrupted) return { outcome: 'FAILURE', reason: 'шерсти не прибавилось', events: [] }
    } else if (skill === 'enterNether') {
      delete known.foodReturnLegMs
      await enterNether(true)
    }
    // LeaveNether к точке выхода у крепости Края, а не домой (COORD 00:55 S5c: s5c-f3-1 — граф уводил к порталу дома, 12 мин
    // впустую, дальше пешком): при ND_SH_NETHER и известной крепости выход ведёт этап stronghold (viaNetherTo; не вышло — он сам домой).
    else if (skill === 'leaveNether') {
      const foodTrip = command.strategy === 'ReturnHomeForSupply' && dim() === 'the_nether' &&
        foodReturnNeeded(foodUnits(), state.health ?? 20, state.food ?? 20)
      const left = gameClock.now()
      try {
        if (SH_NETHER && known.stronghold && !known.endPortal && canLink() && !obsShort()) { await stageRun('stronghold')(); await refresh() }
        if (dim() === 'the_nether' && !died && !pendingExitFrame()) await returnFromNether()
      } finally {
        // W130/s5, W132/s8: после прерываний последний участок занимает меньше минуты.
        // Суммируем сами попытки, без пауз между ними. Переход мог успеть до отмены действия.
        if (foodTrip && !died && state.health > 0) {
          known.foodReturnLegMs = (known.foodReturnLegMs || 0) + Math.max(0, gameClock.now() - left)
          if (dim() === 'overworld') {
            known.foodReturnSeconds = 2 * known.foodReturnLegMs / 1000
            delete known.foodReturnLegMs
            log(`возврат за едой: ${foodUnits()} порц., ещё один путь туда и обратно ≈ ${Math.round(known.foodReturnSeconds)} с`)
          }
        } else delete known.foodReturnLegMs
      }
    }
    else if (skill === 'enterEnd') {
      if (!ENDKIT_OFF) await act('kit', { for: 'end' })
      // Загружаем после регистрации этапов, чтобы не менять их порядок при старте кампании.
      await require('./stages/end').ensureEndPickaxe(100)
      await checkEndEntry()
      if (!died && dim() === 'overworld') {
        notePortalEyes(await act('stronghold', { mode: 'fill', enter: true, timeoutSeconds: 120 }))
        await refresh()
      }
    }
    else if (skill === 'heal') await rest(18)
    else if (skill === 'eatFood') await eatTo(20, () => signal.aborted || strategyInterrupted)
    else if (skill === 'prepareBread') {
      const bread = require('../src/campaign/bread').carriedBread(state.inventory || {})
      if (!bread || !(await craft('bread', bread.count))) return { outcome: 'FAILURE', reason: 'хлеб из принесённых ингредиентов не подтверждён', events: [] }
    }
    else if (skill === 'piglinBarter') {
      const price = bastionPriceChoice()
      if (price) log(price.line)
      if (price?.action === 'endermen') await stageRun('pearls')()
      else {
      if (process.env.ND_BAST_GOLD_ON === '1' && dim() === 'the_nether') await goldUp()
      if (have('gold_block') && have('gold_ingot') < 8) await craft('gold_ingot', 9 * have('gold_block'))
      if (have('gold_ingot') < 8) return { outcome: 'FAILURE', reason: 'сервер не подтвердил восемь слитков для бартера', events: [] }
      // ND_BARTER_SEEK (по умолчанию): торг принесённым — сперва у видимых пиглинов на открытом (pearls seek), как этап bastion. Граф звал
      // только защищённый бартер бастиона, а он при фокусе отвечает «торг — на открытом (seek)» и не торгует: b86-int5-s20 — 36 слитков,
      // ~17 вызовов bastion↔explore за 38 мин, 0 сделок.
      if (process.env.ND_BARTER_SEEK !== '0' && dim() === 'the_nether') {
        const b = nextBastion() || activeBastion()
        const sk = await act('pearls', { mode: 'seek', pearls: Math.max(0, eyesWant() - have('ender_eye')), timeoutSeconds: 360, ...(b ? { avoid: { x: b.x, z: b.z, r: 20 } } : {}) })
        await refresh()
        setBastionIngotsTraded(bastionIngotsTraded + (Number(sk.detail?.spent) || 0))
        log(`бартер графа: торг на открытом — слитков ${sk.detail?.spent ?? 0}, жемчуг +${sk.detail?.pearls ?? 0}; ${sk.detail?.stopped || sk.error || sk.status}`)
        if ((Number(sk.detail?.spent) || 0) > 0 || sk.status === 'interrupted' || died || dim() !== 'the_nether' || have('gold_ingot') + 9 * have('gold_block') < 8) {
          setBarterZero((Number(sk.detail?.spent) || 0) > 0 ? 0 : barterZero + 1)
          return { outcome: strategyInterrupted ? 'INTERRUPTED' : 'SUCCESS', events: [] }
        }
      }
      const barter = await act('bastion', { ...barterSite(), mode: 'barter', pearls: Math.max(0, eyesWant() - have('ender_eye')), fireRes: process.env.ND_BASTION_PRICE === '1' ? 0 : 1,
        ...(process.env.ND_SH_NETHER === '1' ? { obsidian: 10 } : {}), ...(EXIT_KIT ? { exit: false } : {}), sealed: true, timeoutSeconds: 540 })
      setBastionIngotsTraded(bastionIngotsTraded + (Number(barter.detail?.ingotsTraded) || 0))
      setBarterZero((Number(barter.detail?.ingotsTraded) || 0) > 0 ? 0 : barterZero + 1)
      }
    }
    else if (skill === 'findBastions') {
      const r = await act('structure', { mode: 'scan', radius: 96 })
      await stageRun('bastion')(true)
      await readMemory()
      if (!nextBastion() && !bastionSearchWanted()) graphFact('bastion', false)
    } else if (skill === 'findFortress') await stageRun('nether')(true)
    else if (skill === 'bastionGold') await stageRun('bastion')()
    else if (skill === 'bastionMove') await stageRun('bastion')(true)
    else {
      const executor = STAGES.find(entry => entry.name === skill)
      if (!executor) return { outcome: 'FAILURE', reason: `нет навыка ${skill}`, events: [] }
      await executor.run(command.strategy === 'AcquireWood' ? 5 : command.strategy === 'MineIron' || command.strategy === 'MineBastionIron' ? true : undefined)
    }
    return { outcome: strategyInterrupted ? 'INTERRUPTED' : 'SUCCESS', events: strategyInterrupted ? [{ type: 'tactical_released' }] : [] }
  } catch (error) {
    if (error.stopCampaign) throw error
    return { outcome: error.strategyInterrupted || strategyInterrupted ? 'INTERRUPTED' : 'FAILURE', reason: error.message, events: [] }
  } finally {
    if (previousDeadline !== null) setRouteDeadline(previousDeadline)
    signal.removeEventListener('abort', onAbort)
    setStrategyExecuting(false)
    setStrategyInterrupted(false)
  }
}
const intelligence = createCampaignIntelligence({
  observe: intelligenceObservation, call, now: () => gameClock.now(), sleep,
  execute: (command, signal) => { const run = executeStrategy(command, signal); setStrategyTail(run.catch(() => undefined)); return run as Promise<ExecutionResult> },
  eyes: EYES_NEED, beds: BEDS_END, endPrepPrice: END_PREP_PRICE,
  record: decision => {
    telemetry.record({ ...decision, sec: decision.seconds, stage, sinceStart: Math.round((gameClock.now() - T0) / 1000) })
    if (decision.level === 'decision') log(`ГРАФ ${decision.reason}: ${(decision.plan || []).join(' → ')}`)
  }
})

export { graphFact, intelligence }

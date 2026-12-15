'use strict'
// Мост к стратегии (src/campaign/intelligence): наблюдение для графа и исполнение его команд.
import { EYES_NEED, BEDS_END, END_PREP_PRICE } from './flags'
import { call, sleep } from './rpc'
import { T0, stage, strategyInterrupted, state, sit, died, known, netherExplored, quickHuntAt, lavaSourceKnown, nearEmptySkySurvey, emptySkySurveys,
  routeDeadline, routeStructureSeconds, bastionGoldDug, bastionIngotsTraded, barterZero, setBarterZero, setBastionIngotsTraded,
  setQuickHuntAt, setRouteDeadline, setRouteStructureSeconds, setStage, setStrategyExecuting, setStrategyInterrupted,
  setStrategyTail } from './state'
import { telemetry, log } from './log'
import { have, dim, foodUnits, lighter, fireResNow, fireResReady } from './queries'
import { sense, refresh, readMemory, bState } from './observe'
import { STAGES, READY, DONE, stageRun } from './stages/table'
import { EXIT_KIT, pendingExitFrame, obsShort, eyesWant, notePortalEyes, nextBastion, activeBastion, barterExhausted, barterSite,
  bastionSearchWanted, bastionPearlsPending, netherRetryState, endermenSecondsPerPearl, bastionPriceChoice, traderAccess, barterReserve, noteTrade, netherSupply,
  netherSupplyState, chestApproachReady, barterFlow } from './nether-plan'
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
import { enterNether, replenishNetherSupply, goldUp, tryNetherPickRecovery } from './nether-trip'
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
  graphFact('lava_source', known.lava ? lavaSourceKnown === true : null)
  if (known.foodReturnSeconds || graphFacts.food_return_seconds) graphFact('food_return_seconds', known.foodReturnSeconds || 0)
  if (Number.isFinite(sit.tod)) graphFact('tod', sit.tod)
  graphFact('nether_portal', !!known.netherPortal)
  if (known.netherPortal && Number.isFinite(known.netherPortal.x) && Number.isFinite(known.netherPortal.z)) {
    graphFact('nether_portal_position', { x: known.netherPortal.x, y: known.netherPortal.y ?? 64, z: known.netherPortal.z })
  }
  if (process.env.ND_OW_DEEP_LAVA === '1') {
    graphFact('deep_lava_pick_swings', sit.pickLeft ?? 0)
    // Обзор со старта и во время других навыков тоже оплачен. Обзор и
    // переход разведки могут совпадать, не суммируем их как независимые.
    graphFact('lava_empty_searches', Math.max(lavaEmptySearches, emptySkySurveys.length))
  }
  if (died || dim() !== 'the_nether') {
    if (typeof netherToolsDryStreak === 'number') netherToolsDryStreak = 0
    if (typeof netherToolsDeferredUntil === 'number') netherToolsDeferredUntil = 0
    if (typeof fortressDryBeforeBastion === 'number') fortressDryBeforeBastion = 0
  }
  const toolsDeferred = dim() === 'the_nether' && !died && have(/_pickaxe$/) > 0 &&
    typeof netherToolsDeferredUntil === 'number' && gameClock.now() < netherToolsDeferredUntil
  graphFact('nether_tools_ready', netherSupply.netherToolsReady(netherSupplyState()) || toolsDeferred)
  graphFact('nether_wood_seen', !!netherSupplyState().woodAt)
  graphFact('nether_pick_swings', sit.pickLeft ?? 0)
  graphFact('fortress_explored', netherExplored)
  if (!known.fortress && graphFacts.fortress?.value === true) {
    graphFact('fortress', null)
    graphFact('fortress_position', null)
  }
  if (process.env.ND_NE_RECOVER === '1' || process.env.ND_NE_NO_GIVEUP === '1') graphFact('nether_search_state', netherRetryState())
  graphFact('fire_resistance_count', fireResNow())
  graphFact('fire_resistance_active', state.fireResistance === true || state.tactics?.state?.fireResistance === true)
  graphFact('bastion_gold_dug', bastionGoldDug)
  graphFact('bastion_traded', bastionIngotsTraded)
  graphFact('barter_exhausted', barterExhausted())
  if (died || dim() !== 'the_nether') { lastBlazeFarmPos = null; lastBlazeFarmAt = 0 }
  else if (lastBlazeFarmPos && gameClock.now() - lastBlazeFarmAt > 600000) { lastBlazeFarmPos = null; lastBlazeFarmAt = 0 }
  const liveSpawner = known.spawner && Number.isFinite(known.spawner.x) && Number.isFinite(known.spawner.z)
    ? { x: known.spawner.x, y: known.spawner.y ?? 64, z: known.spawner.z }
    : (lastBlazeFarmPos ? { x: lastBlazeFarmPos.x, y: lastBlazeFarmPos.y ?? 64, z: lastBlazeFarmPos.z } : null)
  const rodsNeedNow = Math.max(0, Math.ceil((eyesWant() - have('ender_eye') - have('blaze_powder')) / 2) - have('blaze_rod'))
  const blazeFarmDist = liveSpawner && state.pos && dim() === 'the_nether'
    ? Math.hypot(state.pos.x - liveSpawner.x, state.pos.z - liveSpawner.z)
    : Infinity
  const blazeFarmHot = !!(dim() === 'the_nether' && !died && liveSpawner && blazeFarmDist <= 32 && have('blaze_rod') > 0 && rodsNeedNow > 0)
  graphFact('spawner', !!liveSpawner)
  if (liveSpawner) {
    graphFact('spawner_position', { x: liveSpawner.x, y: liveSpawner.y ?? 64, z: liveSpawner.z })
    if (Number.isFinite(blazeFarmDist)) graphFact('spawner_distance', Math.round(blazeFarmDist))
  } else {
    if (graphFacts.spawner_position) graphFact('spawner_position', null)
    if (graphFacts.spawner_distance) graphFact('spawner_distance', null)
  }
  graphFact('blaze_farm_hot', blazeFarmHot)
  // Огнестойкость — не допуск к ифритам, а риск/цена GetBlazeRods в графе (speedrun.ts, решение пользователя 06.10 22:33).
  graphFact('blaze_allowed', !bastionPearlsPending() || blazeFarmHot)
  graphFact('end_ready', DONE.endkit())
  graphFact('endermen_seconds_per_pearl', Math.round(endermenSecondsPerPearl()))
  const activeB = activeBastion()
  const traderSeen = dim() === 'the_nether' && Number.isFinite(sit.traderDistance)
  graphFact('barter_trader_seen', traderSeen)
  const reservedGold = dim() === 'the_nether' ? barterReserve() : 0
  graphFact('barter_armor_reserve', reservedGold, 'inferred')
  const carriedGoldReady = have('gold_ingot') + 9 * have('gold_block') > reservedGold && (traderSeen || !barterExhausted())
  // W201 (w200-l25/slot-3@1.2..47m: крепость в 53 бл., но FindBastions увёл на 159 бл. на 45 мин):
  // если при известной крепости и нехватке стержней поиск бастиона уже дал сухой проход, временно откладываем
  // поиск бастиона на 6 мин (bastions_exhausted=true, bastion=false), чтобы граф сразу забрал стержни в крепости.
  const candidateNext = nextBastion()
  const searchDeferredForFortress = !activeB && !candidateNext && dim() === 'the_nether' &&
    !!known.fortress && rodsNeedNow > 0 &&
    typeof bastionSearchWithFortressDeferUntil === 'number' && gameClock.now() < bastionSearchWithFortressDeferUntil
  graphFact('bastions_exhausted', (!activeB && !bastionSearchWanted()) || searchDeferredForFortress)
  // W195 (w194-l25/slot-2: 40 мин 4x BastionBarter на отложенный/выработанный бастион):
  // если активного бастиона нет и <8 слитков, а единственный nextBastion() уже дважды подряд пуст (bridgeDeferredUntil)
  // или все бастионы spent (nextBastion() === null) — не держим устаревший fact bastion=true (оставляем unknown при поиске или false).
  const bridgeDeferred = !!(candidateNext && (bState(candidateNext).bridgeDeferredUntil || 0) > gameClock.now())
  const next = activeB || (carriedGoldReady ? candidateNext : (bridgeDeferred ? null : candidateNext))
  graphFact('barter_setup_seconds', traderAccess(next).setupSeconds, 'inferred')
  const history = next && bState(next)
  graphFact('barter_delivery', history?.payouts ? barterFlow.deliveryEstimate(history.delivered, history.payouts) : null, 'inferred')
  graphFact('bastion_chest_tools_ready', chestApproachReady(next))
  if (next) {
    graphFact('bastion', true, 'map')
    graphFact('bastion_position', { x: next.x, y: next.y ?? 64, z: next.z }, 'map')
  } else {
    graphFact('bastion', (!searchDeferredForFortress && bastionSearchWanted()) ? null : false)
    if (graphFacts.bastion_position) graphFact('bastion_position', null)
  }
  const obsKnown = next ? known : { ...known, bastion: null, bastions: [] }
  return { state, situation: sit, known: obsKnown, facts: graphFacts, map: campaignMap(), elapsedMs: gameClock.now() - T0, structureSearchMs: routeStructureSeconds * 1000 }
}
const lavaScoutCells = new Set<string>()
let lavaScoutViews = 0
let lavaEmptySearches = 0
const structureEmptyFails = new Map()
let barterRelocateAttempt = 0
let barterHomeAttempt = 0
let barterPearlsFallbackFails = 0
let barterSmallCooldownUntil = 0
let barterSmallCooldownPos = null
let seekTacPos = null
let seekTacCount = 0
let lastBlazeFarmPos = null
let lastBlazeFarmAt = 0
let homeStall: {
  pos: { x: number; y: number; z: number }
  key: string
  bestDist: number
  count: number
  until: number
} | null = null
let homeStallSupplyTriedAt = 0
const bastionEmptyHits = new Map()
const bastionDryTotal = new Map()
let bastionSearchWithFortressDry = 0
let bastionSearchWithFortressDeferUntil = 0
let fortressExitAngleIdx = 0
let fortressBastionEscapeStreak = 0
let fortressDryBeforeBastion = 0
let netherToolsDryStreak = 0
let netherToolsDeferredUntil = 0
let peakDescentAttempt = 0
// W164 + W185 + W193 (w163-l3 s1@57..90м, w184-l3 s1@148м gold×72, w184-l25 s1@52м gold×14, w192-l25 s4@32..75м gold×27):
// при застревании seek на piglin_brute / «пиглинов не нашёл» реально смещаемся на 40 бл.:
// - по умолчанию ('away'): наружу от бастиона/брута по 6 углам (±65°/±120°/180°);
// - при «пиглинов не нашёл» вдали от бастиона (>56 бл., напр. soul_sand_valley) ('toward_perimeter'):
//   обратно к периметру бастиона (~32 бл., вне зоны брута r=20), не уходя глубже в пустыню без пиглинов!
async function relocateForBarter (b: { x: number, z: number } | null, mode = 'away'): Promise<number> {
  if (!state.pos || dim() !== 'the_nether' || died) return 0
  const from = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
  let ux = 1
  let uz = 0
  let distToB = Infinity
  if (b && Number.isFinite(b.x) && Number.isFinite(b.z)) {
    const dx = from.x - b.x
    const dz = from.z - b.z
    distToB = Math.hypot(dx, dz)
    if (distToB >= 2) { ux = dx / distToB; uz = dz / distToB }
  }
  // W198 (w197-l3/slot-1@64..121m): без брута (mode !== 'away_brute') при удалении >56 бл. от известного бастиона
  // всегда возвращаемся к 32-бл. периметру бастиона (toward_perimeter), не уводя торг на 230+ бл. в пустоту!
  const homing = (mode === 'toward_perimeter' || (mode !== 'away_brute' && distToB > 56)) && b && Number.isFinite(distToB) && distToB > 56
  let tx
  let tz
  let attemptNum
  if (homing) {
    const deg = [0, 35, -35, 70, -70, 110][barterHomeAttempt % 6]
    barterHomeAttempt++
    attemptNum = barterHomeAttempt
    const rad = deg * Math.PI / 180
    // Vector pointing back toward the 32-bl perimeter ring around bastion b (outside avoid.r=20 brute zone)
    const bx = ux * Math.cos(rad) - uz * Math.sin(rad)
    const bz = ux * Math.sin(rad) + uz * Math.cos(rad)
    const ringX = b.x + bx * 32
    const ringZ = b.z + bz * 32
    const stepX = ringX - from.x
    const stepZ = ringZ - from.z
    const stepDist = Math.hypot(stepX, stepZ) || 1
    const moveLen = Math.min(48, stepDist)
    tx = Math.round(from.x + (stepX / stepDist) * moveLen)
    tz = Math.round(from.z + (stepZ / stepDist) * moveLen)
  } else {
    const deg = [0, 65, -65, 120, -120, 180][barterRelocateAttempt % 6]
    barterRelocateAttempt++
    attemptNum = barterRelocateAttempt
    const rad = deg * Math.PI / 180
    const rx = ux * Math.cos(rad) - uz * Math.sin(rad)
    const rz = ux * Math.sin(rad) + uz * Math.cos(rad)
    tx = Math.round(from.x + rx * 40)
    tz = Math.round(from.z + rz * 40)
  }
  const hasPick = have(/_pickaxe$/) > 0
  const liftY = from.y <= 52 && attemptNum % 2 === 0 ? Math.min(78, Math.round(from.y) + 14) : null
  // W199 (w198-l25/slot-4@27..66m: 39 мин на крыше бастиона y=88..91 под скелетом без единого пиглина;
  // после спуска на y=63 сразу обменял все 17 слитков): с высоких уступов y>=84 уходим штреком/шагом ВНИЗ к y=58..74.
  const descendY = liftY === null && from.y >= 84 ? Math.max(58, Math.round(from.y) - 18) : null
  const targetY = liftY !== null ? liftY : descendY
  if (hasPick) {
    log(`бартер графа: ${homing ? 'пиглинов здесь нет — возвращаюсь закрытым штреком к периметру бастиона' : 'ухожу закрытым штреком на 40 бл. от бастиона/угрозы'} → ${tx},${targetY !== null ? `${targetY},` : ''}${tz} (попытка ${attemptNum})`)
    await act('nether_tunnel', { x: tx, ...(targetY !== null ? { y: targetY, ...(descendY !== null ? { matchY: true } : {}) } : {}), z: tz, radius: 5, timeoutSeconds: 90 })
    await refresh()
  }
  let moved = state.pos ? Math.hypot(state.pos.x - from.x, state.pos.z - from.z) : 0
  if (moved < 16 && !died && !strategyInterrupted && dim() === 'the_nether') {
    log(`бартер графа: ${hasPick ? `штрек не вывел (${Math.round(moved)} бл.)` : 'без кирки'} — ${homing ? 'иду пешком к периметру бастиона' : 'выхожу пешком наружу'} → ${tx},${descendY !== null ? `${descendY},` : ''}${tz} (попытка ${attemptNum})`)
    await act('goto', {
      x: tx,
      ...(descendY !== null ? { y: descendY, descent: true, maxFallHp: 0 } : { descent: false }),
      z: tz,
      range: 6,
      timeoutSeconds: 45
    })
    await refresh()
    moved = state.pos ? Math.hypot(state.pos.x - from.x, state.pos.z - from.z) : 0
  }
  return moved
}
// W141 fix 7 (stallGate wiring): K подряд пустых бартер-раундов (золото в рюкзаке stock>=18, ingotsTraded==0) —
// крутить тот же бастион бесполезно. Примитив stallGate из barter-flow.ts → смена места/цены, снять livelock графа
// PiglinBarter↔BastionBarter↔HuntEndermen. null → продолжить текущий бастион; иначе решение (move/repiece).
function barterStallWiring (emptyRounds: number, bag: Record<string, number>) {
  if (!barterFlow.enabled() || !barterFlow.stallGate(emptyRounds, bag)) return null
  return { stall: true, emptyRounds, stock: barterFlow.stock(bag) }
}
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
      // W207 (w206-l3/slot-4@79..101m: 22 мин цикла AcquireNetherTools с oak_planks×3 + stick×1 / stick×5 + камнем):
      // если в рюкзаке УЖЕ есть камень/чернит (>=3) и палки/доски (>=2), сразу крафтим stone_pickaxe на месте,
      // а после 2 сухих отказов replenishNetherSupply при наличии хоть 1 кирки откладываем на 5 мин вместо 20× цикла.
      const picksBefore = have(/_pickaxe$/)
      const stoneCount = () => have('cobblestone') + have('cobbled_deepslate') + have('blackstone')
      const canTable = () => have('crafting_table') > 0 || have(/_planks$/) >= 4
      if (!died && !strategyInterrupted && dim() === 'the_nether' && stoneCount() >= 3 && canTable()) {
        if (have('stick') < 2 && have(/_planks$/) >= 2) {
          await craft('stick', 4)
          await refresh()
        }
        while (!died && !strategyInterrupted && have('stone_pickaxe') < 2 && have('stick') >= 2 && stoneCount() >= 3 && canTable()) {
          const beforeSp = have('stone_pickaxe')
          await craft('stone_pickaxe', 1)
          await refresh()
          if (have('stone_pickaxe') <= beforeSp) break
        }
        if (have('stone_pickaxe') > 0 && netherSupply.netherToolsReady(netherSupplyState())) {
          if (typeof netherToolsDryStreak === 'number') netherToolsDryStreak = 0
          if (typeof netherToolsDeferredUntil === 'number') netherToolsDeferredUntil = 0
          return { outcome: 'SUCCESS', events: [] }
        }
      }
      const supply = await replenishNetherSupply()
      await refresh()
      const picksGained = have(/_pickaxe$/) > picksBefore
      if (supply.ready || picksGained) {
        if (typeof netherToolsDryStreak === 'number') netherToolsDryStreak = 0
        if (typeof netherToolsDeferredUntil === 'number') netherToolsDeferredUntil = 0
      } else if (!supply.interrupted && !died && dim() === 'the_nether') {
        if (typeof netherToolsDryStreak === 'number') netherToolsDryStreak++
        if (typeof netherToolsDryStreak === 'number' && netherToolsDryStreak >= 2) {
          if (typeof netherToolsDeferredUntil === 'number') netherToolsDeferredUntil = gameClock.now() + 300000
          netherToolsDryStreak = 0
          log(`инструменты Ада: 2× сухой отказ пополнения (кирок ${have(/_pickaxe$/)}) — откладываю AcquireNetherTools на 5 мин`)
        }
      }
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
        const result = await runDeepLava({ survey: known.tunnelSurvey, now: () => gameClock.now(), stopped: () => died || strategyInterrupted || signal.aborted,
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
      if (process.env.ND_OW_DEEP_LAVA === '1' && lavaScoutViews > scoutViewsBefore && !known.lava && !died && !strategyInterrupted) {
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
      const isSupplyReturn = command.strategy === 'ReturnHomeForSupply'
      const invHomeKey = () => [have(/^(wooden|stone)_pickaxe$/), have(/^(iron|diamond|netherite)_pickaxe$/),
        have(/_(log|stem|wood|hyphae)$/), have(/_planks$/), have('obsidian'), lighter() ? 1 : 0].join(':')
      const portalDistOf = p => (known.netherPortal && p && Number.isFinite(known.netherPortal.x) && Number.isFinite(known.netherPortal.z))
        ? Math.hypot(p.x - known.netherPortal.x, p.z - known.netherPortal.z,
          Number.isFinite(p.y) && Number.isFinite(known.netherPortal.y) ? p.y - known.netherPortal.y : 0) : null
      const curPortalDist = portalDistOf(state.pos)
      if (homeStall) {
        const { pos, key, bestDist } = homeStall
        const closer = curPortalDist !== null ? curPortalDist <= bestDist - 12
          : state.pos && Math.hypot(state.pos.x - pos.x, state.pos.y - pos.y, state.pos.z - pos.z) >= 8
        if (dim() !== 'the_nether' || closer || invHomeKey() !== key) homeStall = null
      }
      // После двух попыток без продвижения пересматриваем снабжение на месте.
      if (isSupplyReturn && homeStall && homeStall.until > gameClock.now()) {
        if (typeof barterSmallCooldownUntil === 'number' && barterSmallCooldownUntil > 0) {
          barterSmallCooldownUntil = 0
          barterSmallCooldownPos = null
        }
        const canRecoverPickHere = !died && !strategyInterrupted && have(/_pickaxe$/) === 0 &&
          (have('iron_ingot') >= 3 || have(/^(cobblestone|cobbled_deepslate|blackstone)$/) >= 3) &&
          typeof replenishNetherSupply === 'function' &&
          (typeof homeStallSupplyTriedAt !== 'number' || gameClock.now() >= homeStallSupplyTriedAt + 120000)
        if (canRecoverPickHere) {
          if (typeof homeStallSupplyTriedAt === 'number') homeStallSupplyTriedAt = gameClock.now()
          log('возврат домой встал без кирки при наличии железа/камня — пробую собрать кирку на месте в Аду (AcquireNetherTools)')
          try {
            await replenishNetherSupply()
            await refresh()
          } catch {}
          if (have(/_pickaxe$/) > 0) {
            homeStall = null
            return { outcome: 'INTERRUPTED', reason: 'кирка восстановлена на месте в Аду — перепланирую без возврата домой', events: [] }
          }
        }
        log('возврат домой: 2× отказ без приближения к порталу — кулдаун 90с без пустого цикла')
        return { outcome: 'FAILURE', reason: 'возврат домой на паузе после отказов без приближения к порталу', events: [] }
      }
      // W192 (w191-l3 s3@49.7м): на критически малом хп (<=8) перед выходом из норы к порталу доедаем переносимую еду,
      // если не в лаве и не в огне, чтобы запустить регенерацию до вскрытия укрытия.
      if (isSupplyReturn && dim() === 'the_nether' && !died && !strategyInterrupted &&
          !sit.inLava && !sit.onFire && (state.health ?? 20) <= 8 && foodUnits() > 0 && (state.food ?? 20) < 20) {
        await eatTo(20, () => signal.aborted || strategyInterrupted)
        await refresh()
      }
      const foodTrip = isSupplyReturn && dim() === 'the_nether' &&
        foodReturnNeeded(foodUnits(), state.health ?? 20, state.food ?? 20)
      const left = gameClock.now()
      let startPos = null
      try {
        if (SH_NETHER && known.stronghold && !known.endPortal && canLink() && !obsShort()) { await stageRun('stronghold')(); await refresh() }
        if (dim() === 'the_nether' && !died && !pendingExitFrame()) {
          startPos = state.pos && { ...state.pos }
          await returnFromNether()
        }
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

        // Дистанция меняется и при перехвате тактикой. Исключение из навыка
        // должно дойти до арбитра, а результат перемещения — остаться в памяти.
        if (dim() !== 'the_nether' || died) homeStall = null
        else if (startPos && state.pos) {
          const { x, y, z } = state.pos
          const before = portalDistOf(startPos), after = portalDistOf(state.pos)
          const progressed = before !== null && after !== null ? after <= before - 8
            : Math.hypot(x - startPos.x, y - startPos.y, z - startPos.z) >= 4
          if (progressed) homeStall = null
          else if (isSupplyReturn) {
            const count = (homeStall?.count ?? 0) + 1
            homeStall = { pos: { x, y, z }, key: invHomeKey(), count,
              bestDist: Math.min(homeStall?.bestDist ?? Infinity, after ?? Infinity),
              until: count >= 2 ? gameClock.now() + 90000 : 0 }
          }
        }
      }
      if (dim() === 'the_nether' && !died && !strategyInterrupted) {
        return { outcome: 'FAILURE', reason: 'выход из Ада не завершён', events: [] }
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
      if (process.env.ND_USE_NAV === '1' && process.env.ND_KNOWLEDGE === 'rsg' && process.env.ND_BARTER_SEEK !== '0') {
        // The graph already compared mining, trading and hunting. A dry search
        // returns its measured price instead of opening a second path planner.
        if (dim() !== 'the_nether' || died) return { outcome: 'FAILURE', reason: 'нет доступа к пиглинам', events: [] }
        if (process.env.ND_BAST_GOLD_ON === '1') await goldUp()
        if (strategyInterrupted) return { outcome: 'INTERRUPTED', events: [] }
        if (died || dim() !== 'the_nether' || barterFlow.stock(state.inventory || {}) <= 0) {
          return { outcome: 'FAILURE', reason: 'нет золота на обмен в Аду', events: [] }
        }
        const { result, spent } = await require('./stages/nether').seekOpenTrade(nextBastion() || activeBastion(), 360)
        if (strategyInterrupted) return { outcome: 'INTERRUPTED', events: [] }
        if (!spent) return { outcome: 'FAILURE', reason: result.detail?.stopped || result.error || 'нет подтверждённых сделок', events: [] }
        return { outcome: 'SUCCESS', events: [] }
      }
      // W189 (w188-l25 s1@15..67м: 49 мин бартера на 1 зол.бл. = 9 слитков при пустых seek):
      // при малом запасе золота (8..17 сл.) и >=2 пустых раундах подряд — 3-мин кулдаун на месте (<32 бл.),
      // чтобы граф сразу докопал остаток золота бастиона или пошёл в крепость; при росте золота >=18 или сдвиге >=32 бл. снимается.
      const totalGoldNow = have('gold_ingot') + 9 * have('gold_block')
      const traderSeen = Number.isFinite(sit.traderDistance)
      const movedSinceSmallCooldown = !!(barterSmallCooldownPos && state.pos &&
        Math.hypot(state.pos.x - barterSmallCooldownPos.x, state.pos.z - barterSmallCooldownPos.z) >= 32)
      if (traderSeen || totalGoldNow >= 18 || movedSinceSmallCooldown) {
        barterSmallCooldownUntil = 0
        barterSmallCooldownPos = null
      }
      if (totalGoldNow > 0 && totalGoldNow < 18 && gameClock.now() < barterSmallCooldownUntil) {
        log(`бартер графа: кулдаун малого запаса (${totalGoldNow} сл.) активен — отдаю ход графу (добор золота/крепость)`)
        return { outcome: 'FAILURE', reason: 'бартер с малым золотом на кулдауне — добор золота/крепость', events: [] }
      }
      if (!traderSeen && totalGoldNow > 0 && totalGoldNow < 18 && barterZero >= 2) {
        barterSmallCooldownUntil = gameClock.now() + 180000
        barterSmallCooldownPos = state.pos ? { x: state.pos.x, z: state.pos.z } : null
        setBarterZero(0)
        log(`бартер графа: ${totalGoldNow} сл. без сделок 2× подряд — пауза 3 мин, возвращаю ход графу`)
        return { outcome: 'FAILURE', reason: 'бартер с малым золотом без торговцев — пауза 3 мин', events: [] }
      }
      // W141 fix 7 + W164 (w163-l3 s1@57..90м): K пустых бартер-раундов подряд (stock>=18, ingotsTraded==0) —
      // меняем место РЕАЛЬНО (другой бастион или закрытый штрек на 40 бл. от бастиона/брута); bastion_site++ только
      // при подтверждённом сдвиге >=20 бл. или переключении бастиона, иначе не ломаем backoff графа.
      const stall = !traderSeen && barterStallWiring(barterZero, state.inventory || {})
      if (stall) {
        const b = nextBastion() || activeBastion()
        graphFact('barter_stall', true)
        if (b) bState(b).barterUntil = Math.max(bState(b).barterUntil || 0, gameClock.now() + 600000)
        const other = nextBastion()
        const switched = !!(b && other && (other.x !== b.x || other.z !== b.z))
        const stallPrice = bastionPriceChoice()
        const maxRelocateForStock = stall.stock >= 24 ? 6 : 2
        const stallDist = b && state.pos && Number.isFinite(b.x) && Number.isFinite(b.z)
          ? Math.hypot(state.pos.x - b.x, state.pos.z - b.z) : 0
        const canHomeBack = stallDist > 56 && barterHomeAttempt < 6
        if (stallPrice?.action === 'endermen' || (!switched && !canHomeBack && barterRelocateAttempt >= maxRelocateForStock)) {
          // Смена цены (repiece): добор жемчуга эндерменами (правило 07.10), а не спин на месте у брута.
          // W185 (w184-l3 s1@148..150м: gold×72 зациклился в PiglinBarter→pearls→nether_tunnel:TACTICAL):
          // при 2 пустых/заблокированных заходах pearls() без жемчуга и без сдвига сбрасываем цикл и возвращаем FAILURE.
          const pearlsBefore = have('ender_pearl')
          const p0 = state.pos ? { x: state.pos.x, z: state.pos.z } : null
          log(`бартер-сталл: ${stall.emptyRounds} пустых раундов подряд, ${stall.stock} слитков — смена цены (добор эндерменами)`)
          let fallbackInterrupted = false
          try {
            await stageRun('pearls')()
          } catch (err) {
            if (err?.strategyInterrupted || strategyInterrupted) fallbackInterrupted = true
            else throw err
          }
          if (!fallbackInterrupted) await refresh()
          const gainedPearls = have('ender_pearl') - pearlsBefore
          const movedOut = p0 && state.pos ? Math.hypot(state.pos.x - p0.x, state.pos.z - p0.z) : 0
          if (gainedPearls > 0 || movedOut >= 16) {
            barterPearlsFallbackFails = 0
            return { outcome: fallbackInterrupted || strategyInterrupted ? 'INTERRUPTED' : 'SUCCESS', events: [] }
          }
          barterPearlsFallbackFails++
          if (barterPearlsFallbackFails >= 2) {
            barterRelocateAttempt = 0
            barterPearlsFallbackFails = 0
            setBarterZero(0)
            log(`бартер-сталл: добор эндерменами не сдвинулся (${Math.round(movedOut)} бл., жемчуг +0) — выхожу из петли по графу`)
            return { outcome: 'FAILURE', reason: 'бартер-сталл: добор эндерменами не сдвинулся', events: [] }
          }
          return { outcome: fallbackInterrupted || strategyInterrupted ? 'INTERRUPTED' : 'FAILURE', reason: 'бартер-сталл: эндермены без прогресса', events: [] }
        }
        let moved = 0
        if (!switched) moved = await relocateForBarter(b, stallDist > 56 ? 'toward_perimeter' : 'away')
        if (switched || moved >= 16) {
          setBarterZero(0)
          barterPearlsFallbackFails = 0
          graphFact('bastion_site', (Number(graphFacts.bastion_site?.value) || 0) + 1)
          log(`бартер-сталл: ${stall.emptyRounds} пустых раундов подряд, ${stall.stock} слитков — сменил место (${switched ? 'другой бастион' : `отход ${Math.round(moved)} бл.`})`)
        } else {
          log(`бартер-сталл: ${stall.emptyRounds} пустых раундов, сдвиг ${Math.round(moved)} бл. — отступаю по графу без цикла на месте`)
          return { outcome: strategyInterrupted ? 'INTERRUPTED' : 'FAILURE', reason: 'бартер-сталл: сменить место не удалось', events: [] }
        }
      }
      const price = bastionPriceChoice()
      if (price) log(price.line)
      if (price?.action === 'endermen') await stageRun('pearls')()
      else {
      if (process.env.ND_BAST_GOLD_ON === '1' && dim() === 'the_nether') await goldUp()
      // W163: распаковываем все gold_block сразу до seek/barter, чтобы сливать всю добытую партию золота за 1 сессию без лишнего обхода.
      if (have('gold_block')) await craft('gold_ingot', 9 * have('gold_block'))
      if (have('gold_ingot') <= 0) return { outcome: 'FAILURE', reason: 'сервер не подтвердил слитки для бартера', events: [] }
      // W199 (w198-l25/slot-4@37..55m: 18 мин без кирки с cobblestone×39 + stick×2 + crafting_table×1, т.к.
      // AcquireNetherTools выключен графом при gold>=8): восстанавливаем кирку до релокации и бартера.
      if (!traderSeen && dim() === 'the_nether' && !died && !strategyInterrupted && have(/_pickaxe$/) === 0 && typeof tryNetherPickRecovery === 'function') {
        await tryNetherPickRecovery()
        await refresh()
        if (died || strategyInterrupted || dim() !== 'the_nether') {
          return { outcome: strategyInterrupted ? 'INTERRUPTED' : 'FAILURE', events: [] }
        }
      }
      // ND_BARTER_SEEK (по умолчанию): торг принесённым — сперва у видимых пиглинов на открытом (pearls seek), как этап bastion.
      let bruteBlockedHere = false
      let relocateFailedHere = false
      if (process.env.ND_BARTER_SEEK !== '0' && dim() === 'the_nether') {
        const b = nextBastion() || activeBastion()
        const recordSeekTac = () => {
          if (!state.pos) return
          const sameSpot = !!(seekTacPos && Math.hypot(state.pos.x - seekTacPos.x, state.pos.z - seekTacPos.z) <= 16)
          seekTacCount = sameSpot ? seekTacCount + 1 : 1
          seekTacPos = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
        }
        // W173 (w172-l3 s1@77..78м): 3× TACTICAL на pearls(seek) в (138..141,40..43,35..36) без релокации — act() кидал
        // strategyInterrupted до блока relocateForBarter, и бот крутился на месте до паузы bastion.
        // Если прошлый seek оборвался TACTICAL с 0 сделок в этой точке (<=16 бл.) или у раскопанного бастиона (<=44 бл.),
        // сначала уходим закрытым штреком на 40 бл. наружу (relocateForBarter), затем торгуем в безопасном месте.
        const nearPrevTac = !!(seekTacCount >= 1 && seekTacPos && state.pos &&
          Math.hypot(state.pos.x - seekTacPos.x, state.pos.z - seekTacPos.z) <= 16)
        const nearDugBastionAfterTac = !!(seekTacCount >= 1 && b && state.pos &&
          Number.isFinite(b.x) && Number.isFinite(b.z) &&
          Math.hypot(state.pos.x - b.x, state.pos.z - b.z) <= 44)
        if (!traderSeen && (nearPrevTac || nearDugBastionAfterTac)) {
          if (barterRelocateAttempt < 6 && !died && !strategyInterrupted && dim() === 'the_nether') {
            log(`бартер графа: прошлый seek прерван тактикой (${seekTacCount}× у ${seekTacPos ? `${Math.round(seekTacPos.x)},${Math.round(seekTacPos.z)}` : '?'}) — сначала ухожу закрытым штреком на 40 бл. наружу`)
            const moved = await relocateForBarter(b)
            if (moved >= 16) {
              graphFact('bastion_site', (Number(graphFacts.bastion_site?.value) || 0) + 1)
              seekTacCount = 0
              seekTacPos = null
            }
            if (died || strategyInterrupted || dim() !== 'the_nether') {
              return { outcome: strategyInterrupted ? 'INTERRUPTED' : 'FAILURE', events: [] }
            }
            // W199 (w198-l25/slot-1@35..48m & @66..75m): если релокация после TACTICAL не вывела с заблокированной точки (<16 бл.),
            // при повторном TACTICAL (seekTacCount>=2) или без кирки не повторяем бесполезный runSeek() на той же яме/бруте.
            if (moved < 16 && (seekTacCount >= 2 || have(/_pickaxe$/) === 0)) {
              setBarterZero(barterZero + 1)
              return { outcome: 'FAILURE', reason: 'релокация бартера после TACTICAL не вывела с заблокированной точки', events: [] }
            }
          }
        } else if (seekTacCount > 0 && seekTacPos && state.pos &&
            Math.hypot(state.pos.x - seekTacPos.x, state.pos.z - seekTacPos.z) > 16) {
          seekTacCount = 0
          seekTacPos = null
        }
        const runSeek = async () => {
          const r = await act('pearls', { mode: 'seek', pearls: Math.max(0, eyesWant() - have('ender_eye')), timeoutSeconds: 360, ...(b ? { avoid: { x: b.x, z: b.z, r: 20 } } : {}) })
          await refresh()
          setBastionIngotsTraded(bastionIngotsTraded + (Number(r.detail?.spent) || 0))
          if (b) noteTrade(bState(b), Number(r.detail?.spent) || 0, r.detail)
          log(`бартер графа: торг на открытом — слитков ${r.detail?.spent ?? 0}, жемчуг +${r.detail?.pearls ?? 0}; ${r.detail?.stopped || r.error || r.status}`)
          return r
        }
        let sk
        const tradedBeforeSeek = bastionIngotsTraded
        try {
          sk = await runSeek()
        } catch (err) {
          if ((err?.strategyInterrupted || strategyInterrupted) && bastionIngotsTraded === tradedBeforeSeek) {
            recordSeekTac()
          } else if (bastionIngotsTraded > tradedBeforeSeek) {
            seekTacCount = 0
            seekTacPos = null
          }
          throw err
        }
        let spent = Number(sk.detail?.spent) || 0
        let wasInterrupted = sk.status === 'interrupted' || strategyInterrupted
        let why = String(sk.detail?.stopped || sk.error || '')
        if (wasInterrupted && spent === 0) recordSeekTac()
        // W164 + W189 + W193 (w163-l3 s1@57..90м, w188-l25 s1@23..67м, w192-l25 s4@32..75м):
        // если seek встал на piglin_brute / «не сдвинуться с места» — уходим наружу от бастиона;
        // если «пиглинов не нашёл» (без брута) вдали от известного бастиона (>56 бл., напр. soul_sand_valley) —
        // возвращаемся к 32-бл. периметру бастиона (вне зоны брута r=20), где спавнятся пиглины!
        if (spent === 0 && !wasInterrupted && !died && dim() === 'the_nether' &&
            /piglin_brute|пиглинов не нашёл|вплотную|не сдвинуться с места|No path/i.test(why)) {
          const hadBrute = /piglin_brute/i.test(why)
          const farFromBastion = !hadBrute && b && state.pos &&
            Number.isFinite(b.x) && Number.isFinite(b.z) &&
            Math.hypot(state.pos.x - b.x, state.pos.z - b.z) > 56
          const moved = farFromBastion
            ? (barterHomeAttempt < 6 ? await relocateForBarter(b, 'toward_perimeter') : 0)
            : (barterRelocateAttempt < 6 ? await relocateForBarter(b, hadBrute ? 'away_brute' : 'away') : 0)
          if (moved >= 16 && !died && !strategyInterrupted && dim() === 'the_nether') {
            graphFact('bastion_site', (Number(graphFacts.bastion_site?.value) || 0) + 1)
            sk = await runSeek()
            spent = Number(sk.detail?.spent) || 0
            wasInterrupted = sk.status === 'interrupted' || strategyInterrupted
            why = String(sk.detail?.stopped || sk.error || '')
            bruteBlockedHere = /piglin_brute/i.test(why)
          } else {
            bruteBlockedHere = hadBrute
            relocateFailedHere = true
          }
        }
        if (spent > 0 || wasInterrupted || died || dim() !== 'the_nether' || have('gold_ingot') + 9 * have('gold_block') <= 0) {
          // W163/W164/W173: прерывание TACTICAL — не пустой раунд бартера; при успехе сбрасываем barterZero, seekTac и счётчик смещений.
          if (spent > 0) { setBarterZero(0); barterRelocateAttempt = 0; barterHomeAttempt = 0; barterPearlsFallbackFails = 0; barterSmallCooldownUntil = 0; barterSmallCooldownPos = null; seekTacCount = 0; seekTacPos = null }
          else if (!wasInterrupted && !died) setBarterZero(barterZero + 1)
          return { outcome: wasInterrupted ? 'INTERRUPTED' : 'SUCCESS', events: [] }
        }
        if (bruteBlockedHere) {
          setBarterZero(barterZero + 1)
          return { outcome: 'FAILURE', reason: 'рядом пиглин-брут — не открываю торг на месте', events: [] }
        }
        if (relocateFailedHere) {
          setBarterZero(barterZero + 1)
          return { outcome: 'FAILURE', reason: 'релокация бартера не вывела наружу — не открываю торг в бастионе', events: [] }
        }
        if (have(/_pickaxe$/) === 0) {
          setBarterZero(barterZero + 1)
          return { outcome: 'FAILURE', reason: 'нет кирки для укрытия бартера в бастионе', events: [] }
        }
      }
      const barter = await act('bastion', { ...barterSite(), mode: 'barter', pearls: Math.max(0, eyesWant() - have('ender_eye')), fireRes: process.env.ND_BASTION_PRICE === '1' ? 0 : 1,
        ...(process.env.ND_SH_NETHER === '1' ? { obsidian: 10 } : {}), ...(EXIT_KIT ? { exit: false } : {}), sealed: true, timeoutSeconds: 540 })
      const traded = Number(barter.detail?.ingotsTraded) || 0
      const barterInterrupted = barter.status === 'interrupted' || strategyInterrupted
      setBastionIngotsTraded(bastionIngotsTraded + traded)
      if (traded > 0) { setBarterZero(0); barterRelocateAttempt = 0; barterHomeAttempt = 0; barterSmallCooldownUntil = 0; barterSmallCooldownPos = null }
      else if (!barterInterrupted && !died) setBarterZero(barterZero + 1)
      if (barterInterrupted) return { outcome: 'INTERRUPTED', events: [] }
      if (traded === 0 && !died && (barter.detail?.barterRetry || barter.status === 'failed' || barter.status === 'timeout')) return { outcome: 'FAILURE', reason: 'бартер в бастионе не обменял слитки', events: [] }
      }
    }
    else if (skill === 'findBastions') {
      const r = await act('structure', { mode: 'scan', radius: 96 })
      // W203 (w202-l25/slot-3@7..61m & w202-l3/slot-3@51m): stageRun('bastion')(true) может бросить исключение
      // при паузе bastionSearchPausedUntil или оборваться TACTICAL после 350с поиска при известной крепости.
      // Ловим ошибку, чтобы гарантированно выставить bastionSearchWithFortressDeferUntil (6 мин) и сразу переключить граф на GetBlazeRods!
      let findBastionErr = null
      try {
        await stageRun('bastion')(true)
      } catch (err) {
        if (err && err.stopCampaign) throw err
        findBastionErr = err
      }
      await readMemory()
      const foundB = typeof nextBastion === 'function' ? nextBastion() : null
      const rodsNeedF = typeof eyesWant === 'function' && typeof have === 'function'
        ? Math.max(0, Math.ceil((eyesWant() - have('ender_eye') - have('blaze_powder')) / 2) - have('blaze_rod')) : 0
      const searchPaused = typeof bastionSearchWanted === 'function' && !bastionSearchWanted()
      const errMsg = findBastionErr ? String(findBastionErr.message || '') : ''
      const pauseThrown = /пауза|не найден|при известной крепости|бастиона не видно|время вышло/i.test(errMsg)
      if (foundB) {
        if (typeof bastionSearchWithFortressDry === 'number') bastionSearchWithFortressDry = 0
        if (typeof bastionSearchWithFortressDeferUntil === 'number') bastionSearchWithFortressDeferUntil = 0
      } else if (!died && dim() === 'the_nether' && !!known.fortress && rodsNeedF > 0 && (!strategyInterrupted || searchPaused || pauseThrown)) {
        if (typeof bastionSearchWithFortressDry === 'number') bastionSearchWithFortressDry++
        if (typeof bastionSearchWithFortressDry !== 'number' || bastionSearchWithFortressDry >= 1) {
          if (typeof bastionSearchWithFortressDeferUntil === 'number') bastionSearchWithFortressDeferUntil = gameClock.now() + 360000
          if (typeof bastionSearchWithFortressDry === 'number') bastionSearchWithFortressDry = 0
          graphFact('bastion', false)
          graphFact('bastions_exhausted', true)
          log('поиск бастиона: при известной крепости бастион не найден — откладываю поиск на 6 мин и иду за стержнями ифрита')
          return { outcome: 'FAILURE', reason: 'бастион не найден при известной крепости — сначала забираю стержни', events: [] }
        }
      } else if (!foundB && searchPaused) {
        graphFact('bastion', false)
      }
      if (findBastionErr) throw findBastionErr
    } else if (skill === 'findFortress') {
      // W198 (w197-l25/slot-1@12..19m: 7 жемчуга + 2× FR → 3× TACTICAL на FindFortress в 20 бл. от бастиона →
      // карантин FindFortress и откат в BastionBarter прямо на брута): пока бот в <48 бл. от бастиона с FR>=1 (или >=6 жемчуга),
      // не даём FindFortress уйти в карантин/FAILURE — выходим 64-бл. закрытым штреком прочь и возвращаем INTERRUPTED.
      const nearestKnownBastion = maxR => {
        if (!state.pos) return null
        const list = [...(Array.isArray(known.bastions) ? known.bastions : []), known.bastion]
          .filter(x => !!x && Number.isFinite(x.x) && Number.isFinite(x.z))
        let best = null
        let bestD = maxR
        for (const item of list) {
          const d = Math.hypot(state.pos.x - item.x, state.pos.z - item.z)
          if (d <= bestD) { bestD = d; best = item }
        }
        return best
      }
      await stageRun('nether')(true)
      const hasFrOrPearls = (typeof fireResNow === 'function' && fireResNow() >= 1) ||
        (typeof have === 'function' && have('ender_pearl') + have('ender_eye') >= 6)
      const stillNearB = !died && dim() === 'the_nether' && !known.fortress && hasFrOrPearls ? nearestKnownBastion(48) : null
      if (!stillNearB || known.fortress || dim() !== 'the_nether') {
        if (typeof fortressBastionEscapeStreak === 'number') fortressBastionEscapeStreak = 0
      } else if (typeof fortressBastionEscapeStreak === 'number' && fortressBastionEscapeStreak < 4) {
        fortressBastionEscapeStreak++
        // W205 (w204-l3/slot-4@148m: fortress(354s) съел весь бюджет FindFortress, затем nether_tunnel(90s) сорвался
        // таймаутом стратегии CANCELLED → FindFortress ушёл в unreachable → HuntEndermen при 2× FR):
        // ограничиваем nether_tunnel остатком routeDeadline (или сразу выходим INTERRUPTED без просрочки бюджета).
        const leftMs = typeof routeDeadline === 'number' && routeDeadline > 0 ? routeDeadline - gameClock.now() : 90000
        if (!strategyInterrupted && leftMs >= 25000 && have(/_pickaxe$/) > 0 && state.pos) {
          const from = { x: state.pos.x, y: state.pos.y, z: state.pos.z }
          const dx = from.x - stillNearB.x
          const dz = from.z - stillNearB.z
          const dn = Math.hypot(dx, dz)
          const ux = dn >= 2 ? dx / dn : 1
          const uz = dn >= 2 ? dz / dn : 0
          const deg = [0, 60, -60, 120, -120, 180][fortressExitAngleIdx % 6]
          fortressExitAngleIdx++
          const rad = deg * Math.PI / 180
          const rx = ux * Math.cos(rad) - uz * Math.sin(rad)
          const rz = ux * Math.sin(rad) + uz * Math.cos(rad)
          const tx = Math.round(from.x + rx * 64)
          const tz = Math.round(from.z + rz * 64)
          const ty = Math.min(82, Math.max(40, Math.round(from.y)))
          const tunnelSec = Math.min(90, Math.max(15, Math.floor((leftMs - 8000) / 1000)))
          log(`поиск крепости с FR/жемчугом у бастиона (${Math.round(dn)} бл.) — ухожу 64-бл. закрытым штреком прочь к ${tx},${ty},${tz} (угол ${deg}°, ${tunnelSec} с)`)
          try { await act('nether_tunnel', { x: tx, y: ty, z: tz, radius: 6, ironOk: false, timeoutSeconds: tunnelSec }) } catch {}
          await refresh()
        }
        return { outcome: 'INTERRUPTED', reason: 'выход из зоны бастиона к крепости при FR/жемчуге — без карантина FindFortress', events: [] }
      }
      // W207 (w206-l3/slot-4@30..67m: 37 мин 9× FindFortress подряд при !known.bastion, каждый раз возвращая SUCCESS):
      // после 2 подряд сухих проходов FindFortress без найденной крепости и без известного бастиона возвращаем FAILURE,
      // чтобы граф переключился на FindBastions → BastionBarter, а не стачивал все кирки в одном регионе.
      if (known.fortress || known.bastion || dim() !== 'the_nether' || died) {
        if (typeof fortressDryBeforeBastion === 'number') fortressDryBeforeBastion = 0
      } else if (!strategyInterrupted && !hasFrOrPearls && bastionSearchWanted()) {
        if (typeof fortressDryBeforeBastion === 'number') fortressDryBeforeBastion++
        if (typeof fortressDryBeforeBastion === 'number' && fortressDryBeforeBastion >= 2) {
          fortressDryBeforeBastion = 0
          log('поиск крепости: 2× сухой проход без известного бастиона — отдаю ход FindBastions')
          return { outcome: 'FAILURE', reason: 'крепость не найдена за 2 сухих прохода — переключение на FindBastions', events: [] }
        }
      }
    }
    else if (skill === 'nether') {
      const executor = STAGES.find(entry => entry.name === 'nether')
      if (!executor) return { outcome: 'FAILURE', reason: 'нет навыка nether', events: [] }
      const rodsBefore = have('blaze_rod') + have('blaze_powder') / 2 + have('ender_eye') / 2
      const spawnerBefore = known.spawner && Number.isFinite(known.spawner.x) && Number.isFinite(known.spawner.z)
        ? { ...known.spawner } : null
      let netherErr = null
      try {
        await executor.run()
      } catch (err) {
        if (err && err.stopCampaign) throw err
        netherErr = err
      }
      const rodsAfter = have('blaze_rod') + have('blaze_powder') / 2 + have('ender_eye') / 2
      const rodsGained = rodsAfter - rodsBefore
      if (rodsGained > 0 && !died && dim() === 'the_nether') {
        if (!known.spawner && spawnerBefore) known.spawner = spawnerBefore
        if (state.pos && Number.isFinite(state.pos.x) && Number.isFinite(state.pos.z)) {
          lastBlazeFarmPos = { x: state.pos.x, y: state.pos.y ?? 64, z: state.pos.z }
          lastBlazeFarmAt = gameClock.now()
        }
        const rodsLeft = Math.max(0, Math.ceil((eyesWant() - have('ender_eye') - have('blaze_powder')) / 2) - have('blaze_rod'))
        log(`стержни ифритов: прогресс +${Math.round(rodsGained * 2) / 2} (осталось ${rodsLeft}) — сохраняю точку спавнера без штрафа`)
        if (rodsLeft <= 0) return { outcome: 'SUCCESS', events: [] }
        return { outcome: 'PARTIAL', events: [] }
      }
      if (netherErr) throw netherErr
    }
    else if (skill === 'bastionGold') {
      const canTrackBastion = typeof activeBastion === 'function' && typeof nextBastion === 'function' &&
        typeof have === 'function' && typeof bState === 'function' && typeof fireResNow === 'function'
      const targetB = canTrackBastion ? (activeBastion() || nextBastion()) : null
      const bKey = targetB && Number.isFinite(targetB.x) && Number.isFinite(targetB.z) ? `${Math.round(targetB.x)},${Math.round(targetB.z)}` : ''
      const goldBefore = canTrackBastion ? have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9) : 0
      const pearlsBefore = canTrackBastion ? have('ender_pearl') + have('ender_eye') : 0
      const frBefore = canTrackBastion ? fireResNow() : 0
      const obsBefore = canTrackBastion ? have('obsidian') : 0
      const tradedBefore = typeof bastionIngotsTraded === 'number' ? bastionIngotsTraded : 0
      const dugBefore = typeof bastionGoldDug === 'number' ? bastionGoldDug : 0
      const distBefore = targetB && state.pos && Number.isFinite(targetB.x) && Number.isFinite(targetB.z)
        ? Math.hypot(state.pos.x - targetB.x, state.pos.z - targetB.z) : Infinity
      const posBefore = targetB && state.pos && Number.isFinite(state.pos.x) && Number.isFinite(state.pos.z)
        ? { x: state.pos.x, z: state.pos.z } : null
      await stageRun('bastion')()
      if (canTrackBastion && !died && !strategyInterrupted && dim() === 'the_nether' && targetB && bKey) {
        const distAfter = state.pos ? Math.hypot(state.pos.x - targetB.x, state.pos.z - targetB.z) : Infinity
        const movedXZ = posBefore && state.pos ? Math.hypot(state.pos.x - posBefore.x, state.pos.z - posBefore.z) : 0
        const materialGain =
          (have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9)) > goldBefore ||
          (have('ender_pearl') + have('ender_eye')) > pearlsBefore ||
          fireResNow() > frBefore || have('obsidian') > obsBefore ||
          bastionIngotsTraded > tradedBefore || bastionGoldDug > dugBefore
        // W200 (w199-l25/slot-4@6..17m): подход -17 бл. (37→20 бл.) и проходка 25 бл. внутри бастиона
        // не считаются «застреванием на месте» — жёсткий откат по-прежнему на 2 стоячих или 4 сухих заходах внутри.
        const approachedCloser = Number.isFinite(distBefore) && Number.isFinite(distAfter) && distAfter <= distBefore - 12
        const exploredInside = movedXZ >= 14 && Number.isFinite(distAfter) && distAfter <= 48
        if (materialGain) {
          if (typeof bastionEmptyHits !== 'undefined') bastionEmptyHits.delete(bKey)
          if (typeof bastionDryTotal !== 'undefined') bastionDryTotal.delete(bKey)
        } else if (typeof bastionEmptyHits !== 'undefined') {
          const totalDry = typeof bastionDryTotal !== 'undefined' && Number.isFinite(distAfter) && distAfter <= 48
            ? (bastionDryTotal.get(bKey) || 0) + 1 : 0
          if (typeof bastionDryTotal !== 'undefined' && totalDry > 0) bastionDryTotal.set(bKey, totalDry)
          let hits = 0
          if (approachedCloser || exploredInside) {
            bastionEmptyHits.delete(bKey)
          } else {
            hits = (bastionEmptyHits.get(bKey) || 0) + 1
            bastionEmptyHits.set(bKey, hits)
          }
          if (hits >= 2 || totalDry >= 4) {
            bState(targetB).miningDeferredUntil = Math.max(bState(targetB).miningDeferredUntil || 0, gameClock.now() + 600000)
            bState(targetB).bridgeDeferredUntil = Math.max(bState(targetB).bridgeDeferredUntil || 0, gameClock.now() + 600000)
            bastionEmptyHits.delete(bKey)
            if (typeof bastionDryTotal !== 'undefined') bastionDryTotal.delete(bKey)
            log(`бастион ${bKey}: ${hits >= 2 ? `${hits}× подряд на месте` : `${totalDry}× подряд внутри`} 0 золота/бартера — откладываю на 10 мин, переключаюсь на крепость/другой бастион`)
            return { outcome: 'FAILURE', reason: 'бастион без золота/бартера — отложен на 10 мин', events: [] }
          }
        }
      }
    }
    else if (skill === 'bastionMove') await stageRun('bastion')(true)
    else {
      const executor = STAGES.find(entry => entry.name === skill)
      if (!executor) return { outcome: 'FAILURE', reason: `нет навыка ${skill}`, events: [] }
      const trackBastion = skill === 'bastion' && typeof activeBastion === 'function' && typeof nextBastion === 'function' &&
        typeof have === 'function' && typeof bState === 'function' && typeof fireResNow === 'function'
      const bastionTarget = trackBastion ? (activeBastion() || nextBastion()) : null
      const bastionKey = bastionTarget && Number.isFinite(bastionTarget.x) && Number.isFinite(bastionTarget.z)
        ? `${Math.round(bastionTarget.x)},${Math.round(bastionTarget.z)}` : ''
      const bGold0 = trackBastion ? have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9) : 0
      const bPearls0 = trackBastion ? have('ender_pearl') + have('ender_eye') : 0
      const bFr0 = trackBastion ? fireResNow() : 0
      const bObs0 = trackBastion ? have('obsidian') : 0
      const bTraded0 = typeof bastionIngotsTraded === 'number' ? bastionIngotsTraded : 0
      const bDug0 = typeof bastionGoldDug === 'number' ? bastionGoldDug : 0
      const bDist0 = bastionTarget && state.pos && Number.isFinite(bastionTarget.x) && Number.isFinite(bastionTarget.z)
        ? Math.hypot(state.pos.x - bastionTarget.x, state.pos.z - bastionTarget.z) : Infinity
      const bPos0 = bastionTarget && state.pos && Number.isFinite(state.pos.x) && Number.isFinite(state.pos.z)
        ? { x: state.pos.x, z: state.pos.z } : null
      const peakStart = (skill === 'food' || skill === 'wood') && typeof dim === 'function' && dim() === 'overworld' &&
        typeof foodUnits === 'function' && state.pos && state.pos.y >= 95 &&
        (state.health ?? 20) <= 4 && (state.food ?? 20) <= 2 && foodUnits() === 0
        ? { x: state.pos.x, y: state.pos.y, z: state.pos.z, wood: have(/_(log|planks)$/) } : null
      await executor.run(command.strategy === 'AcquireWood' ? 5 : command.strategy === 'MineIron' || command.strategy === 'MineBastionIron' ? true : undefined)
      // W195 + W196 + W200 (w194-l25/slot-2 стоячие «не узнан», w199-l25/slot-4 активный подход -17 бл. и проходка 25 бл. внутри):
      // 2 стоячих пустых захода или 4 подряд пустых захода внутри бастиона (<=48 бл.) откладывают его на 10 мин.
      if (trackBastion && !died && !strategyInterrupted && dim() === 'the_nether' && bastionTarget && bastionKey) {
        const bDistAfter = state.pos ? Math.hypot(state.pos.x - bastionTarget.x, state.pos.z - bastionTarget.z) : Infinity
        const bMovedXZ = bPos0 && state.pos ? Math.hypot(state.pos.x - bPos0.x, state.pos.z - bPos0.z) : 0
        const bMaterialGain =
          (have('gold_ingot') + 9 * have('gold_block') + Math.floor(have('gold_nugget') / 9)) > bGold0 ||
          (have('ender_pearl') + have('ender_eye')) > bPearls0 ||
          fireResNow() > bFr0 || have('obsidian') > bObs0 ||
          bastionIngotsTraded > bTraded0 || bastionGoldDug > bDug0
        const approachedCloser = Number.isFinite(bDist0) && Number.isFinite(bDistAfter) && bDistAfter <= bDist0 - 12
        const exploredInside = bMovedXZ >= 14 && Number.isFinite(bDistAfter) && bDistAfter <= 48
        if (bMaterialGain) {
          if (typeof bastionEmptyHits !== 'undefined') bastionEmptyHits.delete(bastionKey)
          if (typeof bastionDryTotal !== 'undefined') bastionDryTotal.delete(bastionKey)
        } else if (typeof bastionEmptyHits !== 'undefined') {
          const totalDry = typeof bastionDryTotal !== 'undefined' && Number.isFinite(bDistAfter) && bDistAfter <= 48
            ? (bastionDryTotal.get(bastionKey) || 0) + 1 : 0
          if (typeof bastionDryTotal !== 'undefined' && totalDry > 0) bastionDryTotal.set(bastionKey, totalDry)
          let hits = 0
          if (approachedCloser || exploredInside) {
            bastionEmptyHits.delete(bastionKey)
          } else {
            hits = (bastionEmptyHits.get(bastionKey) || 0) + 1
            bastionEmptyHits.set(bastionKey, hits)
          }
          if (hits >= 2 || totalDry >= 4) {
            bState(bastionTarget).miningDeferredUntil = Math.max(bState(bastionTarget).miningDeferredUntil || 0, gameClock.now() + 600000)
            bState(bastionTarget).bridgeDeferredUntil = Math.max(bState(bastionTarget).bridgeDeferredUntil || 0, gameClock.now() + 600000)
            bastionEmptyHits.delete(bastionKey)
            if (typeof bastionDryTotal !== 'undefined') bastionDryTotal.delete(bastionKey)
            log(`бастион ${bastionKey}: ${hits >= 2 ? `${hits}× подряд на месте` : `${totalDry}× подряд внутри`} 0 золота/бартера — откладываю на 10 мин, переключаюсь на крепость/другой бастион`)
            return { outcome: 'FAILURE', reason: 'бастион без золота/бартера — отложен на 10 мин', events: [] }
          }
        }
      }
      // W192 (w191-l3 s2@88..90м: hp=1, food=0 на пике горы y=121 — FindFood/AcquireWood дают 0 прогресса и уходят в unreachable):
      // если на вершине y>=95 при голоде (hp<=4, food<=2, 0 еды) этап не сдвинулся, делаем контролируемый спуск с пика (descent:true),
      // чтобы сойти с изолированной вершины к деревьям/еде/воде.
      if (peakStart && !died && !strategyInterrupted && dim() === 'overworld' && state.pos &&
          foodUnits() === 0 && have(/_(log|planks)$/) <= peakStart.wood && !sit.night && (sit.foes ?? 0) === 0) {
        const moved = Math.hypot(state.pos.x - peakStart.x, state.pos.y - peakStart.y, state.pos.z - peakStart.z)
        if (moved < 4) {
          const dirs = [[12, 0], [-12, 0], [0, 12], [0, -12], [10, 10], [-10, -10]]
          const idx = typeof peakDescentAttempt === 'number' ? peakDescentAttempt : 0
          if (typeof peakDescentAttempt === 'number') peakDescentAttempt++
          const d = dirs[idx % dirs.length]
          const tx = Math.round(state.pos.x + d[0])
          const tz = Math.round(state.pos.z + d[1])
          log(`пик горы y=${Math.round(state.pos.y)} (хп ${Math.round(state.health ?? 0)}, голод ${state.food ?? 0}) — контролируемый спуск к ${tx},${tz}`)
          await act('goto', { x: tx, z: tz, range: 4, descent: true, sprint: false, sprintJump: false, timeoutSeconds: 20 }).catch(() => null)
          await refresh()
        }
      }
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

export { graphFact, intelligence, barterStallWiring }

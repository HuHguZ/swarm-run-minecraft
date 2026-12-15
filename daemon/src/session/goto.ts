'use strict'
// goto сессии: проверка арены, затем ход по фазам — границы арены (gotoArenaBounds), подготовка цели (gotoPrepare),
// ходы до pathfinder'а (gotoPreMoves: жемчуг, спуск, лодка), попытка pathfinder'а (gotoAttempt) и план с повторами
// (gotoLoop). Общее состояние хода — объект GotoRun; поля, которые фазы меняют (failDescent), читаются через него.
import type { Session } from '../session'
import * as gameClock from '../game-clock'
const Vec3: typeof import('vec3').Vec3 = require('vec3')
import { goals } from 'mineflayer-pathfinder'
import { xyz, standableY, stuckGuard, unstick, escapeWater, inWater, gotoGoal, gotoWaitOn } from '../movement'
import { escapePit } from '../build'
export const bruteExitAgain = (m: any, moves: { n: number }): boolean => m?.mode === 'hold' ||
  process.env.ND_BAST_BRUTE_EXIT === '1' && m?.mode === 'covered' && m.moved >= 1 && moves.n++ < 3
import * as blockmoves from '../blockmoves'
import * as hopgoto from '../hopgoto'
import { skyLightAt, HOLDING } from './shared'
import { surfaceWalkOn, startSurfaceWalk, stopSurfaceWalk, surfaceDropGuard, recoverSurface } from './surface-walk'
import { startWaterRoute, stopWaterRoute, recordWaterRouteFailure, waterRouteRefusal } from './water-route'
import { bodyClear, groundedHazardClear, supportAt } from '../navigation/geometry'
import { navFeet } from '../nav/trail'

// Ленивые модули (загрузка при первом вызове, как было), запомненные: require из папки части не попадает в быстрый кеш
// Node по (папка, spec), и в горячем цикле (клетка A*, физический тик) каждый вызов разбирал бы путь заново.
let parkourLoaded: typeof import('../navigation/parkour') | undefined
const lazyParkour = (): typeof import('../navigation/parkour') => (parkourLoaded ??= require('../navigation/parkour'))
let unstuckLoaded: typeof import('../unstuck') | undefined
const lazyUnstuck = (): typeof import('../unstuck') => (unstuckLoaded ??= require('../unstuck'))
let fortifyLoaded: typeof import('../fortify') | undefined
const lazyFortify = (): typeof import('../fortify') => (fortifyLoaded ??= require('../fortify'))
let boatMovesLoaded: typeof import('../navigation/boat-moves') | undefined
const lazyBoatMoves = (): typeof import('../navigation/boat-moves') => (boatMovesLoaded ??= require('../navigation/boat-moves'))
let descentLoaded: typeof import('../navigation/descent') | undefined
const lazyDescent = (): typeof import('../navigation/descent') => (descentLoaded ??= require('../navigation/descent'))

type Pit = { wasInPit: boolean; climbed?: number; stopped?: string; memory?: unknown }

// Граница арены на время goto: проверка следующего физического шага каждый тик и возврат прежних настроек пути.
interface GotoBounds {
  error: any
  failure: Promise<unknown>
  check: () => void
  restore: () => void
}

interface GotoRun {
  bot: any
  ctl: any
  // параметры goto
  x: any; y: any; z: any; range: number; surface: any; bridge: any; pathWait: any; pearl: any; sprint: any; sprintJump: any
  descent: any; unstuckWanted: any; climb: any; exactY: any; walkOnly: boolean; arenaFloor: boolean
  secs: number
  maxFallHp?: number
  viaTrail?: boolean
  boundedArena: any
  avoiding: boolean
  bounds: GotoBounds
  // gotoPrepare
  deadline?: number
  strict?: boolean
  waitPartial?: boolean
  un?: any
  goalBelow?: () => boolean
  pit?: Pit
  bx?: number
  bz?: number
  goal?: any
  arrival?: () => boolean
  support?: import('../navigation/geometry').Point
  resolvedTo?: any
  surfaceWalk?: boolean
  waterRoute?: ReturnType<typeof startWaterRoute>
  // gotoPreMoves
  nav?: boolean
  pearlRun?: any
  descentRuns?: any[]
  descentOpt?: any
  descentWatch?: any
  // попытка ставит, сторож спуска зовёт
  failDescent?: ((err: any) => void) | null
}

// Native A* uses the cell above a fractional solid in the feet cell (index.js:80–85),
// then postProcessPath mutates that same node to the physical shape top.
function supportedNearGoal(bot, x: number, y: number, z: number, range: number, exactHeight = false) {
  const physical = new goals.GoalNear(x, y, z, range)
  const empty = bot.pathfinder.movements.emptyBlocks
  const nodeAt = (at, grounded: boolean) => {
    const p = at.floored(), block = bot.blockAt(p, false)
    if (at.y - p.y > .001 && grounded && block && !empty.has(block.type)) p.y++
    return p
  }
  const target = nodeAt(new Vec3(x + .5, y, z + .5), true)
  const goal = new goals.GoalNear(x, target.y, z, range), end = goal.isEnd.bind(goal)
  if (goal.y !== physical.y) {
    // gotoGoal floors postprocessed nodes. Recover only an actual sub-block solid;
    // an air cell or a full block never gains a level through this bridge.
    goal.isEnd = node => {
      const p = new Vec3(node.x, node.y, node.z).floored()
      if (p.y === physical.y) {
        const block = bot.blockAt(p, false)
        const h = Math.max(0, ...(block?.shapes ?? []).map(shape => shape[4]))
        if (block && !empty.has(block.type) && h > 0 && h < 1) p.y++
      }
      return end(p)
    }
  }
  const support = exactHeight && supportAt(bot, new Vec3(x + .5, y, z + .5), .01)
  return { goal, support: support ? support.block.position : undefined, arrival: () => physical.isEnd(bot.entity.position.floored()) &&
    end(nodeAt(bot.entity.position, !!bot.entity.onGround)) && (!exactHeight || bot.entity.onGround &&
      Math.abs(bot.entity.position.y - y) < 1e-3 && Math.abs((supportAt(bot, bot.entity.position, .01)?.top ?? -Infinity) - y) < 1e-3) }
}

// runIntent's clock ran out, and on an abort it throws — so the report was
function goto (this: Session, { x, y, z, range = 2, timeoutSeconds = 90, surface, bridge, pathWait, pearl, sprint, sprintJump, descent, unstuck: unstuckWanted, arena, climb, exactY, walkOnly = false, arenaFloor = false, ironOk, maxFallHp, viaTrail }: any): Promise<any> {
  // Validate before runIntent can cancel another action or change its movement settings.
  if (arenaFloor && (!Number.isInteger(y) || y !== arena?.y)) throw Object.assign(new Error('arena floor height required'), { code: 'ARENA_BOUNDARY' })
  let boundedArena
  if (arena !== undefined) {
    const bot = this.require(), target = { x: Number(x), y: y == null ? bot.entity.position.y : Number(y), z: Number(z) }
    if (!arena || typeof arena !== 'object' || ![target.x, target.y, target.z].every(Number.isFinite)) throw Object.assign(new Error('invalid arena goto'), { code: 'ARENA_BOUNDARY' })
    if (arena.avoid !== undefined && (!Array.isArray(arena.avoid) || !arena.avoid.every(e => e && [e.x, e.y, e.z, e.r].every(Number.isFinite) && e.r >= 0))) throw Object.assign(new Error('invalid arena avoid'), { code: 'ARENA_BOUNDARY' })
    const start = bot.entity.position
    // A bot already near a threat may stand or leave, but must not get any closer.
    const avoid = arena.avoid?.map(e => Object.freeze({ ...e, r: Math.min(e.r, Math.hypot(start.x - e.x, start.y - e.y, start.z - e.z)) }))
    boundedArena = Object.freeze({ ...arena, ...(avoid ? { avoid: Object.freeze(avoid) } : {}) })
    const within = lazyParkour().withinArena
    if (!within(bot, target, boundedArena) || !within(bot, { ...target, x: Math.floor(target.x) + .5, z: Math.floor(target.z) + .5 }, boundedArena)) throw Object.assign(new Error('goto target is outside arena bounds'), { code: 'ARENA_BOUNDARY', notStarted: true })
  }
  const avoiding = !!boundedArena?.avoid?.length
  const secs = Math.max(5, Math.min(600, timeoutSeconds))
  return this.runIntent('goto', async (ctl) => {
    const bot = this.require()
    const bounds = gotoArenaBounds.call(this, bot, ctl, boundedArena, avoiding, climb)
    const run: GotoRun = { bot, ctl, x, y, z, range, surface, bridge, pathWait, pearl, sprint, sprintJump, descent, unstuckWanted, climb, exactY, walkOnly,
      secs, boundedArena, avoiding, bounds, arenaFloor, maxFallHp, viaTrail }
    const previousSupport = this.gotoSupport
    const restoreSupport = () => {
      if (this.gotoSupport !== run) return
      this.gotoSupport = previousSupport?.ctl.aborted ? undefined : previousSupport
      this.updateMovements(true)
    }
    let surfaceScope
    const stopSurface = () => stopSurfaceWalk(bot, surfaceScope)
    ctl.onAbort.push(stopSurface)
    let recordedWaterFailure = false
    let stoppedWaterRoute = false
    const rememberWaterFailure = () => {
      if (recordedWaterFailure || !run.waterRoute || !ctl.aborted || ctl.interruptedBy?.type !== 'tactical' || !inWater(bot)) return
      recordedWaterFailure = true
      recordWaterRouteFailure(bot, run.waterRoute, ctl.interruptedBy)
    }
    const stopWater = () => {
      if (stoppedWaterRoute || !run.waterRoute) return
      stoppedWaterRoute = true
      stopWaterRoute(bot, run.waterRoute)
    }
    const abortWater = () => { rememberWaterFailure(); stopWater() }
    // Тактика ставит причину до abort(). Сохранить мокрую трассу синхронно,
    // пока остальные onAbort/finally ещё не сняли текущие настройки пути.
    ctl.onAbort.unshift(abortWater)
    const restorePick = ironOk === false && /^(minecraft:)?the_nether$/.test(bot.game?.dimension)
      ? (require('../fortress/legs') as typeof import('../fortress/legs')).protectBastionTravelPick(bot, this.mcData, ctl)
      : null
    try {
      bounds.check()
      if (bounds.error) throw bounds.error
      if (!boundedArena) run.waterRoute = startWaterRoute(bot, { x, y, z, range })
      await gotoPrepare.call(this, run)
      if (run.support) { this.gotoSupport = run; ctl.onAbort.push(restoreSupport); this.updateMovements(true) }
      // Явная цель ниже тела — намеренный спуск; контекст разведки ему не навязываем.
      if (run.surfaceWalk && !boundedArena && (y == null || Number(y) >= bot.entity.position.y - 2)) surfaceScope = startSurfaceWalk(bot)
      await gotoPreMoves.call(this, run)
      return await gotoLoop.call(this, run)
    } finally {
      if (!stoppedWaterRoute) rememberWaterFailure()
      stopWater()
      restorePick?.()
      const waterOff = ctl.onAbort.indexOf(abortWater); if (waterOff >= 0) ctl.onAbort.splice(waterOff, 1)
      stopSurface()
      const off = ctl.onAbort.indexOf(stopSurface); if (off >= 0) ctl.onAbort.splice(off, 1)
      const supportOff = ctl.onAbort.indexOf(restoreSupport); if (supportOff >= 0) ctl.onAbort.splice(supportOff, 1)
      restoreSupport()
      bounds.restore()
    }
  }, { timeoutMs: (secs + 15) * 1000, params: { climb: !!climb, arena: boundedArena }, ...(climb ? { interruptOn: HOLDING } : {}) })
}

function gotoArenaBounds (this: Session, bot, ctl, boundedArena, avoiding: boolean, climb): GotoBounds {
  const previousArena = this.gotoArena, previousStrict = this.surfaceStrict
  const previousSurface = this.surfaceWalk, previousY = this.pathGoalY
  const previousThinkTimeout = bot.pathfinder.thinkTimeout
  const arenaThinkMs = Number(process.env.ND_ARENA_THINK_MS ?? 2000)
  let thinkAdjusted = false
  let rejectBounds, restored = false
  const boundsFailure = new Promise((resolve, reject) => { rejectBounds = reject })
  boundsFailure.catch(() => {})
  const restoreBounds = () => {
    if (!boundedArena || restored) return
    restored = true; bot.removeListener('physicsTick', checkBounds)
    if (this.gotoArena !== boundedArena) return
    this.gotoArena = previousArena; this.surfaceStrict = previousStrict
    this.surfaceWalk = previousSurface; this.pathGoalY = previousY
    if (avoiding || thinkAdjusted) bot.pathfinder.thinkTimeout = previousThinkTimeout
    this.updateMovements(true)
  }
  const checkBounds = () => {
    if (!boundedArena || ctl.aborted || bounds.error || this.gotoArena !== boundedArena) return
    const parkour = lazyParkour()
    let next = bot.entity.position
    try {
      if (bot.physics?.simulatePlayer && bot.entity.velocity) next = parkour.simulatePlan(bot, [{ yaw: bot.entity.yaw ?? 0, control: { ...parkour.IDLE, ...bot.controlState } }]).pos
      const around = parkour.arenaAround(bot, boundedArena, bot.entity.position)
      if (parkour.withinArena(bot, bot.entity.position, around) && parkour.withinArena(bot, next, around, bot.entity.position)) return
      bounds.error = Object.assign(new Error('next physical step leaves arena bounds'), { code: 'ARENA_BOUNDARY' })
    } catch (err) { bounds.error = Object.assign(new Error('cannot verify next arena step: ' + err.message), { code: 'ARENA_BOUNDARY' }) }
    rejectBounds(bounds.error)
    try { bot.pathfinder.setGoal(null); bot.clearControlStates() } catch {}
  }
  const bounds: GotoBounds = { error: undefined, failure: boundsFailure, check: checkBounds, restore: restoreBounds }
  if (boundedArena) {
    // В границах арены — по поверхности (без копания и столбов), кроме подъёма к цели (climb, пользователь 14.10: «залез
    // наверх — не строятся»): столбы из своих блоков и прокоп разрешены, границы те же.
    this.gotoArena = boundedArena; this.surfaceStrict = !climb
    // В ограниченной арене 99%+ достижимых маршрутов находятся за < 2 с; полный 5-секундный A* на недостижимых
    // крышах/галереях жжёт 10k+ узлов впустую, пока бот уже идёт по частичному пути (timeoutWalkOn доведёт и перепланирует).
    if (arenaThinkMs > 0 && Number.isFinite(arenaThinkMs) && typeof previousThinkTimeout === 'number' && previousThinkTimeout > arenaThinkMs) {
      bot.pathfinder.thinkTimeout = arenaThinkMs
      thinkAdjusted = true
    }
    ctl.onAbort.push(restoreBounds); bot.on('physicsTick', checkBounds)
  }
  return bounds
}

// Настройки пути на этот переход, выход из воды и ямы, цель (с высотой или без), ходьба поверху.
async function gotoPrepare (this: Session, run: GotoRun): Promise<void> {
  const { bot, ctl, x, y, z, range, surface, bridge, pathWait, pearl, sprint, sprintJump, unstuckWanted, climb, exactY, secs, boundedArena, avoiding, walkOnly } = run
  const deadline = gameClock.now() + secs * 1000
  const strict = walkOnly || surface === 'strict' || !!boundedArena && !climb
  // Мост на ходу на этот переход (сцены A/B на одном демоне): bridge true/false поверх ND_BRIDGE; не задан —
  // как в окружении. Держится до следующего goto.
  this.bridgeWanted = walkOnly ? false : typeof bridge === 'boolean' ? bridge : undefined
  this.sprintWanted = typeof sprint === 'boolean' ? sprint : undefined
  // Бег вприпрыжку на этот переход (A/B в одном сеансе, try-parkour-sprint): поверх ND_SPRINT_JUMP.
  bot._ndSprintJumpWanted = typeof sprintJump === 'boolean' ? sprintJump : undefined
  // Цель — для выбора бега (болото у цели — шагом), высота — тела, если не задана.
  this.gotoTarget = run.arenaFloor ? null : bot.entity ? new Vec3(Math.floor(x) + 0.5, y == null ? bot.entity.position.y : Number(y), Math.floor(z) + 0.5) : null
  // Пустой частичный результат поиска — ждать продолжения, а не «дошёл» (movement.gotoGoal): ND_GOTO_WAIT=1,
  // pathWait:true или мост на ходу (обход и мост ищутся дольше 40 мс первого тика).
  const waitPartial = avoiding || (typeof pathWait === 'boolean' ? pathWait : (gotoWaitOn() || !!(this.bridgeWanted ?? blockmoves.on())))
  if (this.bridgeWanted) blockmoves.install(this)
  this.updateMovements()
  // Nav получает конечную цель до подбора высоты по скрытой колонне,
  // выхода из ямы, спуска и обработчиков срыва старого pathfinder.
  run.nav = process.env.ND_USE_NAV === '1' && (y == null || Number.isFinite(y)) &&
    !boundedArena && !exactY && !climb && !surface && !run.descent && !pearl && sprint !== true && sprintJump !== true &&
    /^(minecraft:)?the_nether$/.test(bot.game?.dimension) && [x, z, range, deadline].every(Number.isFinite)
  if (run.nav) {
    const bx = Math.floor(x), bz = Math.floor(z), by = y == null ? null : Math.floor(y)
    // У обычной цели с Y радиус измеряется в трёх координатах. Возврат
    // по следу сохраняет отдельные допуски для XZ и этажа портала.
    const mode = by == null ? 'xz' : run.viaTrail ? 'trail' : 'near'
    const goal = mode === 'near' ? new goals.GoalNear(bx, by, bz, range) : new goals.GoalNearXZ(bx, bz, Math.max(1, range))
    Object.assign(run, { deadline, strict, bx, bz, goal, pit: { wasInPit: false },
      resolvedTo: { x: bx, y: by, z: bz, mode } })
    return
  }
  // Native A* misses a fractional floor held only by the side of the body's footprint.
  const from = bot.entity.position.clone(), feet = bot.blockAt(from.floored(), false)
  if (bot.entity.onGround && from.y - Math.floor(from.y) > .001 && feet && bot.pathfinder.movements.emptyBlocks.has(feet.type)) {
    const geometry: typeof import('../navigation/geometry') = require('../navigation/geometry')
    const support = geometry.supportAt(bot, from, .04), maxTicks = Math.min(24, Math.floor((deadline - gameClock.now()) / 50) - 6)
    if (support && Math.abs(support.top - from.y) < .04 && maxTicks > 0) {
      const parkour = lazyParkour(), { PlayerState } = (require('../tick-plugins') as typeof import('../tick-plugins')).getPhysics()
      const nativeKey = () => JSON.stringify([new PlayerState(bot, { ...parkour.IDLE }), bot.health, bot.food])
      const before = nativeKey(), target = new Vec3((support.box.minX + support.box.maxX) / 2, support.top, (support.box.minZ + support.box.maxZ) / 2)
      const planningBot = Object.assign(Object.create(bot), { entity: { ...bot.entity, attributes: structuredClone(bot.entity.attributes) } })
      const plan = await parkour.planJumpAsync(planningBot, ctl, target, { allowWalk: true, sprint: false, maxFallDamage: 0,
        arena: boundedArena, tolerance: .12, maxTicks, maxFrames: parkour.ROUTE_FRAMES })
      if (ctl.aborted) throw new Error('прервано')
      if (run.bounds.error) throw run.bounds.error
      if (plan && before === nativeKey() && plan.steps.length * 50 <= deadline - gameClock.now() && !plan.fall && !plan.allowDamage &&
          plan.steps.every(step => !step.control.jump) && plan.states.every((st, i) => st.onGround && Math.abs(st.pos.y - from.y) < .04 &&
            geometry.supportAt(bot, st.pos, .04) && geometry.bodyClear(bot, st.pos) && geometry.groundedHazardClear(bot, st.pos, st.vel.y, st.onGround) &&
            parkour.withinArena(bot, st.pos, boundedArena, i ? plan.states[i - 1].pos : from))) {
        bot.pathfinder.setGoal(null)
        const centered = await parkour.executePlan(bot, ctl, { ...plan, arena: boundedArena }, st => parkour.settledLanding(bot, st, target, .12))
        console.log('[goto-center]', JSON.stringify({ from, to: target, ok: centered.ok, ticks: centered.ticks }))
        if (ctl.aborted) throw new Error('прервано')
        if (run.bounds.error) throw run.bounds.error
      }
    }
  }
  // Лестница выхода из застреваний (unstuck.js): ND_UNSTUCK или goto { unstuck }; только в новом goto (gotoGoal).
  const un = !strict && waitPartial && lazyUnstuck().on(unstuckWanted) ? lazyUnstuck().watch(this, ctl, { deadline }) : null
  console.log('[goto]', JSON.stringify({ to: [x, y ?? null, z], from: bot.entity ? [Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y), Math.floor(bot.entity.position.z)] : null,
    bridge: !!(this.movements && this.movements.bridge), wait: waitPartial, unstuck: !!un, sprint: !!(bot.pathfinder.movements && bot.pathfinder.movements.allowSprinting), pearl: hopgoto.on(pearl) }))
  // С лестницей выхода к берегу плыть, только если он вплавь есть: пруд в яме (берег выше воды на 2+) escapeWater
  // обходил по 25 с впустую (try-lab-stuck pond, us-pilot1) — оттуда выводит ступенька/лесенка лестницы.
  if (!strict && inWater(bot) && !(un && !lazyUnstuck().landBySwim(bot))) await escapeWater(bot, ctl)
  const goalBelow = () => waitPartial && y != null && Number.isFinite(Number(y)) && Number(y) < bot.entity.position.y - 2
  let pit: Pit = strict || run.arenaFloor || goalBelow() ? { wasInPit: false } : await escapePit(bot, ctl, { mcData: this.mcData, maxClimb: 24, session: this, toward: this.gotoTarget })
  // ND_BRUTE_MEMORY: «hold» — по цене сейчас дешевле переждать (8 с за вызов, цена ожидания растёт со временем), а не отказ goto:
  // без этого каждый goto бросал BRUTE_MEMORY_REPLAN, вызывающие не переспрашивали (nbt24a 21.10: 7 отказов за 2 с, БЛОКЕР).
  // ND_BAST_BRUTE_EXIT=1 (поток bast 27.10, просьба end): закрытый выход (covered) сдвинул тело — заново оценить выход, а не бросать
  // BRUTE_MEMORY_REPLAN: вызывающий снова звал goto, тот снова копал 6 клеток прочь от брута — круг до конца хода (−2642, путь Адом).
  const exitMoves = { n: 0 }
  while (bruteExitAgain(pit.memory, exitMoves) && !ctl.aborted && gameClock.now() < deadline - 2000) {
    pit = await escapePit(bot, ctl, { mcData: this.mcData, maxClimb: 24, session: this, toward: this.gotoTarget })
  }
  if (pit.memory) throw Object.assign(new Error('brute memory: covered exit requires replan'), { code: 'BRUTE_MEMORY_REPLAN', bruteMemory: pit.memory })
  const bx = Math.floor(x)
  const bz = Math.floor(z)
  if (strict && !boundedArena && !walkOnly) await lazyFortify().leaveSealedCell(this, ctl, { x: bx + 0.5, z: bz + 0.5 })
  let goal
  let arrival: (() => boolean) | undefined
  let resolvedTo
  if (run.arenaFloor) {
    goal = new goals.GoalY(y)
    resolvedTo = { y, mode: 'arenaFloor' }
    arrival = () => {
      const e = bot.entity, at = e.position
      return e.onGround && Math.abs(at.y - y) < .001 && lazyParkour().withinArena(bot, at, boundedArena) &&
        Math.abs((supportAt(bot, at, .04)?.top ?? -Infinity) - at.y) < .04 && bodyClear(bot, at) && groundedHazardClear(bot, at, e.velocity.y, true)
    }
  } else if (y === undefined || y === null) {
    goal = new goals.GoalNearXZ(bx, bz, Math.max(1, range))
    resolvedTo = { x: bx, y: null, z: bz, mode: 'xz' }
  } else {
    // exactY — ровно на эту высоту, хоть в воздух (столбик к цели на краю крыши): standableY нашёл бы пол ниже, и «дошёл»
    // засчитывался внизу (Codex 15.10, паузы стенда «-2.5 по высоте»).
    const fractional = exactY && climb && Number(y) % 1 ? supportAt(bot, new Vec3(bx + .5, Number(y), bz + .5), 1e-3) : null
    const supportedHeight = fractional && Math.abs(fractional.top - Number(y)) < 1e-3
    const yy = exactY && climb ? (supportedHeight ? Number(y) : Math.floor(y)) : standableY(bot, bx, Math.floor(y), bz) ?? (strict ? Math.floor(y) : null)
    if (yy === null) {
      goal = new goals.GoalNearXZ(bx, bz, Math.max(2, range))
      resolvedTo = { x: bx, y: null, z: bz, mode: 'xz (нет места встать на заданной высоте)' }
    } else {
      ;({ goal, arrival, support: run.support } = supportedNearGoal(bot, bx, yy, bz, range, !!supportedHeight))
      resolvedTo = { x: bx, y: yy, z: bz, mode: 'near' }
    }
  }

  if (boundedArena && resolvedTo.y != null && !lazyParkour().withinArena(bot, { x: bx + .5, y: resolvedTo.y, z: bz + .5 }, boundedArena)) throw Object.assign(new Error('resolved goto support is outside arena bounds'), { code: 'ARENA_BOUNDARY' })
  // Цель под крышей (небо ≤ 7 в клетке ног цели): поверху к ней не дойти, а штраф крыши раздувает A* у самой цели
  // (s6b 06.10, арена S7: комнаты под перекрытием; над западом висит кусок рельефа, небо там на 1 темнее — A* запад
  // 62 узла против 9 зеркально, на 750 TPS «partial» по кругу; try-parkour-path-mirror.js). Только для цели с высотой:
  // у цели без y клетка «на высоте тела» в колонне горы — внутри камня (небо 0), и strict снимался — штрек сквозь гору
  // (замечание проверки S6c 07.10).
  // Снимается только штраф крыши; запрет копки strict остаётся как до правки.
  const goalSky = run.arenaFloor || resolvedTo.y == null ? null : skyLightAt(bot, new Vec3(bx, Math.floor(resolvedTo.y), bz))
  const overSurface = surface !== false && (surface === true || this.underSky())
  const surfaceWalk = !walkOnly && ((overSurface && !(goalSky !== null && goalSky <= 7)) ||
    (surfaceWalkOn(bot) && surface === 'strict' && !boundedArena))

  ctl.onAbort.push(() => { try { bot.pathfinder.setGoal(null) } catch {} })
  Object.assign(run, { deadline, strict, waitPartial, un, goalBelow, pit, bx, bz, goal, arrival, resolvedTo, surfaceWalk })
}

// Ходы до pathfinder'а: жемчуг, быстрый спуск, подъём на лодке; сторож края обрыва на время попыток.
async function gotoPreMoves (this: Session, run: GotoRun): Promise<void> {
  const { bot, ctl, pearl, descent, boundedArena, bx, bz, goal, resolvedTo, walkOnly } = run
  // An existing stair route is a walk; do not replace it with a new shaft or a boat.
  if (walkOnly || run.nav) { run.pearlRun = null; run.descentRuns = []; run.descentWatch = null; return }
  // Жемчуг как ход (hopgoto.js): пеший путь по A* долгий (обход) — бросок к цели, дальше пешком.
  // pearl: true | { reserve, … } или ND_PEARL_GOTO=1; резерв по умолчанию 12 (очи Края).
  let pearlRun = null
  if (!boundedArena && hopgoto.on(pearl)) {
    try { pearlRun = await hopgoto.maybeHop(this, ctl, { x: bx, y: resolvedTo.y, z: bz }, goal, pearl) } catch (err) { pearlRun = { hopped: false, why: 'ошибка: ' + err.message } }
    if (ctl.aborted) throw new Error('прервано')
  }
  run.pearlRun = pearlRun

  // Быстрый спуск со скалы (navigation/descent.ts, S6c): цель ниже на 6+ — прыжок в воду, уступы или блоки вдоль
  // стены, если быстрее пешего пути pathfinder'а. descent: false | { minGain, maxFallDamage, … }; ND_DESCENT=0 — выкл.
  // На ходу — сторож (descent.watch): у края с готовым вариантом попытка pathfinder'а обрывается, решает maybeDescend.
  run.descentRuns = []
  const descentMod = lazyDescent()
  run.descentOpt = typeof descent === 'object' && descent ? descent : {}
  const descentOpt = run.descentOpt
  const firstDescent = !boundedArena && descentMod.on(descent) ? await gotoDescendNow.call(this, run) : null
  // Подъём на лодке по уступам (navigation/boat-moves.ts): цель выше на 4+ — сравнить с пешим путём. ND_ASCENT_BOAT=0 — выкл.
  if (!boundedArena && descentMod.on(descent) && !(firstDescent && firstDescent.used)) {
    try { await lazyBoatMoves().maybeAscend(this, ctl, { x: bx, y: resolvedTo.y, z: bz }, goal, descentOpt) } catch (err) { console.log('[ascent] ошибка: ' + err.message) }
    if (ctl.aborted) throw new Error('прервано')
  }
  run.failDescent = null
  run.descentWatch = !boundedArena && descentMod.on(descent) && !(firstDescent && firstDescent.efficient) ? descentMod.watch(bot, { x: bx, y: resolvedTo.y, z: bz }, () => { if (!run.failDescent) return false; run.failDescent(Object.assign(new Error('край обрыва — спуск'), { descent: true })); return true }) : null
}

// Спуск у края сейчас (descent.maybeDescend); удачный — в отчёт goto.
async function gotoDescendNow (this: Session, run: GotoRun): Promise<any> {
  const { ctl, bx, bz, goal, resolvedTo, descentOpt } = run
  const descentMod = lazyDescent()
  let r
  try { r = await descentMod.maybeDescend(this, ctl, { x: bx, y: resolvedTo.y, z: bz }, goal, descentOpt) } catch (err) { r = { used: null, why: 'ошибка: ' + err.message } }
  if (ctl.aborted) throw new Error('прервано')
  if (r && r.used) run.descentRuns.push(r)
  return r
}

// Одна попытка pathfinder'а к цели g: сторож застревания, отказы установки, сторож спуска и границы арены.
async function gotoAttempt (this: Session, run: GotoRun, g): Promise<void> {
  const { bot, ctl, un, strict, surfaceWalk, avoiding, waitPartial, boundedArena, climb, bounds } = run
  // С лестницей выхода сторож — последняя страховка: застревание раньше ловит и лечит unstuck.
  const dropGuard = surfaceDropGuard(bot)
  const guard = stuckGuard(bot, ctl, un && !un.exhausted() ? 45000 : 8000)
  const mv = bot.pathfinder.movements
  const dug = mv ? mv.canDig : undefined
  const scaffold = mv ? mv.scafoldingBlocks : undefined
  const keepWaterScaffold = !!mv?._ndBridge?.waterOnly
  if (strict && mv) { mv.canDig = false; if (!keepWaterScaffold) mv.scafoldingBlocks = [] }
  this.surfaceWalk = surfaceWalk
  this.pathGoalY = typeof g.y === 'number' ? g.y : null
  this.surfaceStrict = strict
  let failPlace
  const placeGuard = new Promise((resolve, reject) => { failPlace = reject })
  const descentGuard = new Promise((resolve, reject) => { run.failDescent = reject })
  let placeErrors = 0
  const onReset = (reason) => {
    if (reason === 'place_error' && ++placeErrors >= 6) failPlace(new Error('блок под ноги не ставится — шесть отказов подряд, этот путь не работает'))
  }
  // A strict arena retry has no dig, shake or equipment change between searches.
  // Only reuse exhaustion within this attempt and with the same client inputs.
  const fixedStart = strict && boundedArena && !avoiding && bot.entity.onGround && bot._client?.once
    ? bot.entity.position.clone() : null
  const terrainVersion = () => bot._ndFastBlocks?.live ? bot._ndFastBlocks.ver : undefined
  const firstTerrain = terrainVersion()
  let changed = false
  const invalidate = () => { changed = true }
  if (fixedStart) {
    bot._client.once('packet', invalidate)
    bot.once('blockUpdate', invalidate)
  }
  let noPath = false
  const onPath = r => {
    noPath = r?.status === 'noPath'
    // Исчерпан поиск — нет пути в обход; «timeout» с частичным путём — идти по нему (соседи уже вне зоны врага): со срезом
    // 250 мс и отказом на timeout лутающие стояли — путь по колизею в 40 бл. не находился (стенд 15.10: 11–18 сбросов сторожа).
    if (avoiding && (r?.status === 'noPath' || r?.status === 'timeout' && !r.path?.length)) failPlace(Object.assign(new Error('no route outside enemy clearance: ' + r.status), { code: 'AVOID_NO_PATH' }))
    // Частичный префикс ещё может ответвиться: память оценивает только
    // законченный маршрут после того, как A* уже получил новые цены клеток.
    if (run.waterRoute && r?.status === 'success' && r.path?.length) {
      const refusal = waterRouteRefusal(bot, run.waterRoute, r.path)
      if (refusal) failPlace(Object.assign(new Error(refusal), { code: 'WATER_ROUTE_UNCHANGED' }))
    }
  }
  bot.on('path_reset', onReset)
  if (boundedArena || run.waterRoute) bot.on('path_update', onPath)
  let pathRequest
  const cancelPath = () => pathRequest?.cancel?.()
  ctl.onAbort.push(cancelPath)
  try {
    pathRequest = waitPartial ? gotoGoal(bot, g, { unstuck: un, boundedArena: !!boundedArena }) : bot.pathfinder.goto(g)
    if (ctl.aborted) cancelPath()
    await Promise.race([pathRequest, guard.promise, dropGuard.promise, placeGuard, descentGuard, ...(boundedArena ? [bounds.failure] : [])])
    if (bounds.error) throw bounds.error
    // goto резолвит и пустой partial-путь. Достигнутая цель определяется
    // координатами тела, включая высоту для 3D-плана.
    if (!(g === run.goal && run.arrival ? run.arrival() : g.isEnd(bot.entity.position.floored()))) {
      throw Object.assign(new Error('pathfinder закончил путь, но не достиг цели — не дошёл'), { noStep: true, code: noPath ? 'NO_PATH' : undefined })
    }
  } catch (err) {
    if (fixedStart && noPath && err.name === 'NoPath' && !changed && bot.entity.onGround && !this.stuckCells?.size &&
        terrainVersion() === firstTerrain && bot.pathfinder.movements === mv && fixedStart.equals(bot.entity.position)) err.exhaustedHere = true
    throw err
  } finally {
    if (fixedStart) {
      bot._client.removeListener('packet', invalidate)
      bot.removeListener('blockUpdate', invalidate)
    }
    // An Emergency can fence setGoal(null); closing our waiter also cancels its queued lease resume.
    cancelPath()
    const index = ctl.onAbort.indexOf(cancelPath)
    if (index >= 0) ctl.onAbort.splice(index, 1)
    run.failDescent = null
    bot.removeListener('path_reset', onReset)
    if (boundedArena || run.waterRoute) bot.removeListener('path_update', onPath)
    this.surfaceWalk = false
    this.pathGoalY = null
    this.surfaceStrict = !!boundedArena && !climb
    if (strict && mv) { mv.canDig = dug; if (!keepWaterScaffold) mv.scafoldingBlocks = scaffold }
    dropGuard.stop(); guard.stop()
  }
}

// План (цель с высотой, затем по XZ) и повторы попыток: спуск у края, прогресс, пустой маршрут, яма, встряска.
async function gotoLoop (this: Session, run: GotoRun): Promise<any> {
  const { bot, ctl, y, range, secs, boundedArena, avoiding, climb, exactY, bounds, deadline, strict, waitPartial, un, goalBelow, pit, bx, bz, goal, resolvedTo, surfaceWalk, pearlRun, descentRuns, descentWatch, walkOnly } = run
  const plan = [{ goal, mode: resolvedTo.mode }]
  if (!run.nav && resolvedTo.mode === 'near' && !strict && !(exactY && climb)) {
    plan.push({ goal: new goals.GoalNearXZ(bx, bz, Math.max(2, range)), mode: 'xz' })
  }

  const tried = []
  const arrivalPosition = () => ({ arrived: xyz(bot.entity.position), ...(exactY ? { arrivedY: bot.entity.position.y } : {}) })
  const arrived = (mode: string) => ({
    ...arrivalPosition(),
    target: run.arenaFloor ? resolvedTo : { x: bx, y: resolvedTo.y, z: bz, mode },
    attempts: tried.length + 1,
    climbedOut: pit.wasInPit ? pit.climbed : undefined,
    surface: surfaceWalk || undefined,
    pearl: pearlRun || undefined,
    descent: descentRuns.length ? (descentRuns.length === 1 ? descentRuns[0] : descentRuns) : undefined,
    unstuck: un && (un.stats.detected || un.stats.refusals) ? un.report() : undefined
  })
  let settledRetry = false
  let lastError = null
  const outOfTime = () => gameClock.now() >= deadline
  const exactPoint = (exactY || run.nav) && resolvedTo.y != null ? new Vec3(bx + .5, resolvedTo.y, bz + .5) : null
  const away = () => {
    const p = bot.entity.position
    if (run.arenaFloor) return Math.round(Math.abs(p.y - y))
    if (exactPoint) return Math.round(p.distanceTo(exactPoint))
    return Math.round(Math.hypot(p.x - bx, p.z - bz))
  }
  const report = why => ({
    at: xyz(bot.entity.position),
    target: { x: bx, y: resolvedTo.y, z: bz, mode: resolvedTo.mode },
    attempts: tried.length,
    tried: tried.length ? tried : undefined,
    awayBlocks: away(),
    stopped: why,
    ...(walkOnly ? { code: 'ROUTE_BLOCKED' } : {}),
    climbedOut: pit.wasInPit ? pit.climbed : undefined
  })
  const ranOut = () => report(
    `время вышло за ${secs}с — не дошёл, до цели ещё ${away()} блоков по ${run.arenaFloor ? 'высоте' : exactPoint ? 'прямой' : 'горизонтали'}` +
    (lastError ? `: ${lastError.message}` : ''))

  let progressRetries = 0
  let descentChecks = 0
  let stuckOut = false
  let strictEscaped = false
  let arenaDropTried = false
  ctl.onAbort.push(() => descentWatch && descentWatch.stop())
  try {
  if (run.nav) {
    if (outOfTime()) return ranOut()
    const { gotoNether } = require('../nether/nav') as typeof import('../nether/nav')
    const sphere = resolvedTo.mode === 'near'
    const radius = Math.max(sphere ? 0 : 1, range)
    // updateMovements запрещает обычную копку, когда инструментов нет.
    // Трудоёмкое вскрытие рукой оценивает только обратный маршрут Nav.
    const allowHandDig = !!run.viaTrail && !strict && !this.surfaceStrict && !this.gotoArena &&
      typeof bot.inventory?.items === 'function' && !bot.inventory.items().some(i => /_pickaxe$/.test(i.name))
    const result = await gotoNether(this, ctl, { x: bx, y: resolvedTo.y ?? undefined, z: bz }, deadline, {
      range: radius, maxFallHp: run.maxFallHp, viaTrail: run.viaTrail, sphere, allowHandDig,
      allowDig: !strict && bot.pathfinder.movements?.canDig !== false,
      allowPlace: !strict && run.bridge !== false
    })
    if (ctl.aborted) throw new Error('прервано')
    const at = navFeet(bot)
    if (result.ok && goal.isEnd(at) && (resolvedTo.y == null || Math.abs(at.y - resolvedTo.y) <= radius)) return arrived(resolvedTo.mode)
    const why = 'не дошёл до цели — ' + (result.reason ?? result.status)
    tried.push(why)
    if (outOfTime() || result.status === 'timeout') return ranOut()
    if (walkOnly) return report(why)
    throw Object.assign(new Error(why), { code: result.reason === 'unreachable' ? 'NO_PATH' : 'FAILED' })
  }
  for (const step of plan) {
    if (stuckOut) break
    for (let retry = 0; retry < 2; retry++) {
      const landedOnField = run.arenaFloor && run.arrival()
      if (!landedOnField && outOfTime()) return ranOut()
      const away0 = away()
      try {
        if (landedOnField) {
          if (ctl.aborted || bounds.error) throw bounds.error || new Error('прервано')
        } else await gotoAttempt.call(this, run, step.goal)
        return arrived(step.mode)
      } catch (err) {
        if (bounds.error) throw bounds.error
        if (ctl.aborted) throw err
        if (err.code === 'WATER_ROUTE_UNCHANGED') {
          try { bot.pathfinder.setGoal(null); bot.clearControlStates() } catch {}
          tried.push(`${step.mode}: ${err.message}`)
          return { ...report(err.message), code: err.code }
        }
        if (avoiding) {
          try { bot.pathfinder.setGoal(null); bot.clearControlStates() } catch {}
          throw Object.assign(err, { code: err.code || 'AVOID_NO_PATH' })
        }
        if (err.descent) {
          // Сторож спуска: решить у края; «пешком» — сюда не возвращаться. Попытка не в счёт.
          try { bot.pathfinder.setGoal(null) } catch {}
          const r = await gotoDescendNow.call(this, run)
          if (descentWatch) descentWatch.skip(bot.entity.position)
          if (descentWatch && r && r.efficient) descentWatch.stop()
          tried.push(`спуск: ${r && r.used ? r.used + (r.why ? ' (' + r.why + ')' : '') : 'пешком'}`)
          if (++descentChecks >= 6 && descentWatch) descentWatch.stop()
          retry--
          continue
        }
        if (err.surfaceDrop && !boundedArena) {
          try { bot.pathfinder.setGoal(null); bot.clearControlStates() } catch {}
          const recovered = await recoverSurface(this, ctl, deadline)
          tried.push('выход к видимому берегу: ' + (recovered ? 'поднялся' : 'не вышел'))
          if (recovered) { retry--; continue }
          return report(err.message)
        }
        lastError = err
        tried.push(`${step.mode}#${retry + 1}: ${err.message}`)
        if (err.exhaustedHere) break
        const gained = away0 - away()
        if (waitPartial && progressRetries < 12 && gained >= 8 && away() > Math.max(4, range + 2)) {
          progressRetries++
          retry--
          tried[tried.length - 1] += ` (ближе на ${gained} бл. — ещё раз)`
          try { bot.pathfinder.setGoal(null) } catch {}
          continue
        }
        // Пустой маршрут — не физическое застревание. Для 3D ещё есть
        // отдельный план XZ; последнюю такую попытку прекращаем сразу.
        if (err.noStep) {
          try { bot.pathfinder.setGoal(null) } catch {}
          // Изолированный насест: A* не видит шаг, но q12 уже умеет оплаченный нативный спуск к дальнейшей цели.
          const lowerY = resolvedTo.y ?? y
          if (boundedArena && !walkOnly && y != null && !outOfTime() && !arenaDropTried && lazyDescent().on(run.descent) && lowerY != null && Number.isFinite(Number(lowerY)) && Number(lowerY) < bot.entity.position.y - 3) {
            arenaDropTried = true
            const drops: typeof import('../flee-drop') = require('../flee-drop')
            const hp = (bot.health ?? 0) + (require('../read') as typeof import('../read')).absorptionOf(bot, bot.entity)
            const to = new Vec3(bx + .5, Number(lowerY), bz + .5)
            const options = drops.dropOptions(bot, boundedArena, (end, hurt, ticks) =>
              (run.arenaFloor ? Math.abs(end.y - lowerY) : end.distanceTo(to)) / 5.6 + ticks / 20 + 60 * hurt / (hp - hurt))
              .filter(o => !o.drop.inspect && !o.drop.exit && o.end.y < bot.entity.position.y - 3 &&
                (!run.arenaFloor || o.drop.hurt <= (run.descentOpt.maxFallDamage ?? Infinity))).sort((a, b) => a.cost - b.cost)
            if (options.length) {
              const guard = (require('../edges') as typeof import('../edges')).guard(bot)
              let landed
              try { landed = await drops.runDrop(bot, ctl, options[0], guard, boundedArena) } finally { guard.stop() }
              if (ctl.aborted) throw new Error('прервано')
              if (bounds.error) throw bounds.error
              if (landed) { tried.push(`спуск с яруса: ${options[0].drop.technique || 'шаг'} → ${bot.entity.position.y}`); retry--; continue }
            }
          }
          // Поверху без копки из кармана ни шагу (своя лестница под крышей, верх своего столба — cl-l/cl-n 14.10: 5–35 мин
          // «pathfinder закончил путь» на месте, потом смерть): один короткий отрезок к цели с копкой, дальше снова поверху.
          if (strict && !boundedArena && !walkOnly && !strictEscaped && away0 - away() < 1 && !outOfTime()) {
            strictEscaped = true
            const was = bot.entity.position.clone()
            const ex = bx + .5 - was.x, ez = bz + .5 - was.z, n = Math.hypot(ex, ez) || 1
            const leg = Math.min(12, n)
            let timer
            try {
              await Promise.race([bot.pathfinder.goto(new goals.GoalNearXZ(Math.floor(was.x + ex / n * leg), Math.floor(was.z + ez / n * leg), 2)),
                new Promise(resolve => { timer = gameClock.setTimeout(resolve, 20000) })])
            } catch {} finally { gameClock.clearTimeout(timer); try { bot.pathfinder.setGoal(null) } catch {} }
            if (ctl.aborted) throw new Error('прервано')
            const moved = bot.entity.position.distanceTo(was)
            tried.push(`выход с копкой: ${Math.round(moved)} бл.`)
            if (moved >= 3) { retry--; continue }
          }
          if (!run.arenaFloor && y != null && resolvedTo.y != null && !outOfTime()) {
            const parkour = lazyParkour()
            const local = boundedArena ? await parkour.executeJump(bot, ctl, { x: bx + .5, y: resolvedTo.y, z: bz + .5 }, { arena: boundedArena }) : await parkour.tryLocal(bot, ctl, { x: bx + .5, y: resolvedTo.y, z: bz + .5 })
            if (ctl.aborted) throw new Error('прервано')
            if (local.ok) return { ...arrivalPosition(), target: { x: bx, y: resolvedTo.y, z: bz, mode: 'parkour' }, attempts: tried.length + 1, parkour: { ticks: local.ticks } }
          }
          if (waitPartial && !settledRetry && (!bot.entity.onGround || bot.entity.isInWater)) {
            settledRetry = true
            const t0 = gameClock.now()
            while (gameClock.now() - t0 < 1500 && !ctl.aborted && (!bot.entity.onGround || bot.entity.isInWater)) await new Promise(resolve => gameClock.setTimeout(resolve, 50))
            tried.push('ждал посадки')
            continue
          }
          break
        }
        // exactly how the answer used to turn into a bare clock: the abort
        if (outOfTime()) return ranOut()
        let out: Pit = strict || goalBelow() ? { wasInPit: false } : await escapePit(bot, ctl, { mcData: this.mcData, maxClimb: 24, session: this, toward: this.gotoTarget })
        const outMoves = { n: 0 }
        while (bruteExitAgain(out.memory, outMoves) && !ctl.aborted && !outOfTime()) out = await escapePit(bot, ctl, { mcData: this.mcData, maxClimb: 24, session: this, toward: this.gotoTarget })
        if (out.memory) throw Object.assign(new Error('brute memory: covered exit requires replan'), { code: 'BRUTE_MEMORY_REPLAN', bruteMemory: out.memory })
        if (out.wasInPit) tried.push(`вылез из ямы на ${out.climbed}${out.stopped ? ' (' + out.stopped + ')' : ''}`)
        if (!strict) await unstick(bot)
      }
    }
  }
  } finally { if (descentWatch) descentWatch.stop() }
  if (un) console.log('[unstuck] goto', JSON.stringify(un.report()))
  if (walkOnly) return report(lastError?.message || 'existing route is blocked')
  const failure = new Error(
    `не дошёл (${tried.length} попытки)${pit.wasInPit ? `, из ямы вылез на ${pit.climbed}${pit.stopped ? ' — ' + pit.stopped : ''}` : ''}. ` +
    `Последняя: ${lastError.message}`)
  throw lastError.name === 'NoPath' || lastError.code === 'NO_PATH' ? Object.assign(failure, { code: 'NO_PATH' }) : failure
}

export { goto }
